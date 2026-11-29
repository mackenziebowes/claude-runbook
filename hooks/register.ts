import type { Register } from 'claude-code'

// runbook: a task is a sequence of steps, and each step is done best with its own skills loaded at that moment
// (a skill's text arrives privileged, above chat, rules and CLAUDE.md). Mackenzie 2026-11-29 11:01: "a plugin that
// 1) causes the model to follow a specific sequence of tasks 2) loads the correctly indicated skill at the right
// moment in sequence 3) produces a trace that is evaluateable."
//
// A runbook is a folder ~/dev/agent-spaces/runbooks/<name>/ of step files, run in name order (01-*.md, 02-*.md).
// A step file may open with a header:
//   ---
//   skills: [prove-it, mbsi-fact-find]
//   check: bash command run from ~/dev that exits 0 when the step is done
//   ---
// /runbook <name> <ask> starts a run; the model sets the goal, works the step, and calls runbook_done with its
// evidence. The check runs; pass opens the next step with its skills, fail returns the output. The trace is
// ~/.local/state/runbook/<run>.jsonl, one line per event.

type Step = { file: string; title: string; skills: string[]; check?: string; body: string }
type Run = { id: string; name: string; ask: string; dir: string; steps: Step[]; at: number; tries: number; loading?: boolean; nudges?: number }

const TOOL = 'mcp__runbook__runbook_done'

export function parseStep(file: string, text: string): Step {
  let body = text, skills: string[] = [], check: string | undefined
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/)
  if (m) {
    body = text.slice(m[0].length)
    for (const line of m[1].split('\n')) {
      const kv = line.match(/^(\w+):\s*(.*)$/)
      if (!kv) continue
      if (kv[1] === 'skills') skills = kv[2].replace(/[\[\]]/g, '').split(',').map(s => s.trim()).filter(Boolean)
      if (kv[1] === 'check') check = kv[2].trim() || undefined
    }
  }
  const title = (body.match(/^#\s+(.+)$/m)?.[1] ?? file).trim()
  return { file, title, skills, check, body: body.trim() }
}

export function goalOf(run: Run): string {
  return `runbook ${run.name} (${run.id}) is finished: runbook_done passed on all ${run.steps.length} steps`
}

export function stepPrompt(run: Run): string {
  const s = run.steps[run.at], n = run.at + 1, of = run.steps.length
  const first = run.at === 0 && run.tries === 0
    ? `Runbook "${run.name}" for: ${run.ask}\n\n`
    : ''
  const check = s.check ? `Its check, run when you call runbook_done: \`${s.check}\`` : 'It has no command check: your evidence is the record a reviewer will judge.'
  return `${first}Step ${n} of ${of}: ${s.title}\n${check}\nWork this step only. When it is done, call runbook_done with your evidence (what you did, where it is, what you checked).\n\n${s.body}`
}

async function home($: any) { return (await $.env.get('HOME')) as string }
// One run per session: $.store outlives the session (a resumed session picks its run back up) and is shared by
// every session, so the key carries the session's id; one shared key let two sessions overwrite each other's run.
async function key($: any) {
  try { const env = await $.process.hookEnv(); if (env.CLAUDE_CODE_SESSION_ID) return `run:${env.CLAUDE_CODE_SESSION_ID}` } catch { /* below */ }
  return 'run'
}
async function load($: any) {
  const k = await key($)
  const run = (await $.store.get(k)) as Run | null | undefined
  if (run || k === 'run') return run ?? null
  const legacy = (await $.store.get('run')) as Run | null | undefined   // a run started before keys carried the session
  if (legacy) { await $.store.set(k, legacy); await $.store.set('run', null) }
  return legacy ?? null
}
async function save($: any, run: Run | null) { await $.store.set(await key($), run) }
async function trace($: any, run: Run, event: Record<string, unknown>) {
  const dir = `${await home($)}/.local/state/runbook`
  const line = JSON.stringify({ t: new Date(await $.clock.now()).toISOString(), run: run.id, runbook: run.name, step: run.at + 1, ...event })
  await $.process.run(['mkdir', '-p', dir])
  await $.process.run(['bash', '-c', 'printf "%s\\n" "$1" >> "$2"', '_', line, `${dir}/${run.id}.jsonl`])
}
// Each skill loads through its own slash command, so it arrives the way a skill does; the last one carries the
// step's prompt as its arguments, so the skills and the step land together.
// The step's skills are copied from the pool into this plugin's skills/ (a link to ~/.local/state/runbook/skills),
// marked disable-model-invocation so they stay out of the skill listing, then run as /runbook:<skill>. A skill
// arrives because the sequence reached it, not because it sat in a pile.
async function stage($: any, skill: string): Promise<{ from: string | null; err: string }> {
  const h = await home($)
  const script = `
set -e
name="$1"; dst="$2/$name"
for src in "$3/$name" "$4/$name" "$5/$name"; do
  if [ -f "$src/SKILL.md" ]; then
    mkdir -p "$dst"; cp -rLT "$src" "$dst"
    grep -q '^disable-model-invocation:' "$dst/SKILL.md" || sed -i '0,/^---$/s//---\\ndisable-model-invocation: true/' "$dst/SKILL.md"
    echo "$src"; exit 0
  fi
done
exit 3`
  const agent = (await $.env.get('AGENT_BROWSER_SESSION')) as string | undefined
  const r = await $.process.run(['bash', '-c', script, '_', skill, `${h}/.local/state/runbook/skills`,
    agent ? `${h}/dev/agent-spaces/${agent.toLowerCase()}/skills` : '/nonexistent', `${h}/dev/products/mbsi/mbsi-skills/skills`, `${h}/.claude/skills`])
  return { from: r.exitCode === 0 ? r.stdout.trim() : null, err: r.exitCode === 0 ? '' : `exit ${r.exitCode}: ${r.stderr.slice(-400)}` }
}

async function open($: any, run: Run) {
  const s = run.steps[run.at], text = stepPrompt(run)
  await trace($, run, { event: 'step.open', title: s.title, file: s.file, skills: s.skills, check: s.check ?? null })
  const staged: string[] = []
  for (const sk of s.skills) {
    const { from, err } = await stage($, sk)
    await trace($, run, { event: from ? 'skill.load' : 'skill.missing', skill: sk, from, err: err || undefined })
    if (from) staged.push(sk)
  }
  run.nudges = 0; await save($, run)
  if (staged.length === 0) { void $.prompt.submit({ text }); return }
  await $.command.run({ command: 'reload-plugins' })
  for (const [i, sk] of staged.entries()) {
    const last = i === staged.length - 1
    void $.command.run({ command: `runbook:${sk}`, args: last ? text : `(runbook ${run.name}, step ${run.at + 1}: keep this skill for the step that follows)` })
      .catch((err: unknown) => trace($, run, { event: 'skill.error', skill: sk, error: String(err) }))
  }
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.command.register({ name: 'runbook', description: 'Walk a runbook: /runbook <name> <ask> | status | stop', argumentHint: '<name> <ask>' })
    await $.tool.register({
      name: 'runbook_done', isDeferred: false,
      description: 'Finish the current runbook step: give your evidence; the step\'s check runs, and a pass opens the next step with its skills.',
      inputSchema: { type: 'object', properties: { evidence: { type: 'string' } }, required: ['evidence'] },
    })
    await $.tool.register({
      name: 'runbook_stop', isDeferred: false,
      description: 'Stop the running runbook when the current step cannot honestly be finished (a check that cannot pass, a missing input). Give the reason; it goes in the trace.',
      inputSchema: { type: 'object', properties: { why: { type: 'string' } }, required: ['why'] },
    })
    return r
  })

  on('command.run', { command: 'runbook' }, async ($, e) => {
    const [verb, ...rest] = e.args.trim().split(/\s+/)
    const run = await load($)
    if (!verb || verb === 'status') {
      if (!run) return { text: 'No runbook running. Start one: /runbook <name> <ask>' }
      return { text: `${run.name} (${run.id}): step ${run.at + 1} of ${run.steps.length}, ${run.steps[run.at].title}; tries ${run.tries}` }
    }
    if (verb === 'stop') {
      if (run) { await trace($, run, { event: 'run.stop' }); await save($, null) }
      return { text: run ? `Stopped ${run.name} at step ${run.at + 1}. Trace: ~/.local/state/runbook/${run.id}.jsonl` : 'No runbook running.' }
    }
    const dir = verb.includes('/') ? verb.replace(/^~/, await home($)) : `${await home($)}/dev/agent-spaces/runbooks/${verb}`
    const name = dir.replace(/\/+$/, '').split('/').pop()!
    const ls = await $.process.run(['bash', '-c', 'ls -1 "$1"/[0-9]*.md 2>/dev/null', '_', dir])
    const files = ls.stdout.split('\n').filter(Boolean).sort()
    if (files.length === 0) return { text: `No runbook "${verb}": ${dir} has no numbered step files (01-*.md).` }
    const steps: Step[] = []
    for (const f of files) steps.push(parseStep(f.split('/').pop()!, (await $.fs.read(f)) as string))
    const id = `${name}-${new Date(await $.clock.now()).toISOString().replace(/[:.]/g, '').slice(0, 15)}`
    const fresh: Run = { id, name, ask: rest.join(' ') || '(no ask given)', dir, steps, at: 0, tries: 0, loading: true }
    await save($, fresh)
    await trace($, fresh, { event: 'run.start', ask: fresh.ask, steps: steps.map(s => ({ file: s.file, skills: s.skills, check: s.check ?? null })) })
    // A command.run started inside this command's own hook never runs: open the step once it has returned.
    void $.clock.sleep(500).then(async () => {
      await open($, fresh)
    })
    return { text: `Runbook ${name}: ${steps.length} steps. Trace: ~/.local/state/runbook/${id}.jsonl` }
  })

  on('tool.run', { tool: TOOL }, async ($, e) => {
    const run = await load($)
    const evidence = String((e as any).evidence ?? '')
    if (!run) return { result: 'No runbook is running; nothing to finish.' }
    const s = run.steps[run.at]
    let pass = true, out = ''
    if (s.check) {
      const r = await $.process.run(['bash', '-lc', `cd ~/dev && ${s.check}`], { timeoutMs: 600_000 })
      pass = r.exitCode === 0
      out = `${r.stdout}${r.stderr}`.slice(-2000)
      await trace($, run, { event: 'check', command: s.check, exit: r.exitCode, output: out, evidence })
    } else {
      await trace($, run, { event: 'check', command: null, exit: null, evidence })
    }
    if (!pass) {
      run.tries += 1; await save($, run)
      return { result: `Step ${run.at + 1} is not done: its check failed.\n${out}\nFix it, then call runbook_done again.` }
    }
    await trace($, run, { event: 'step.done', tries: run.tries })
    if (run.at + 1 >= run.steps.length) {
      await trace($, run, { event: 'run.done' }); await save($, null)
      return { result: `Runbook ${run.name} finished: all ${run.steps.length} steps passed. The goal is met. Trace: ~/.local/state/runbook/${run.id}.jsonl` }
    }
    run.at += 1; run.tries = 0; await save($, run)
    const nx = run.steps[run.at]
    // A prompt sent while this turn runs can be lost, so a step with no skills comes back in this result and the
    // model goes straight on; a step with skills loads them when this turn ends, carrying the step with them.
    if (nx.skills.length === 0) {
      await trace($, run, { event: 'step.open', title: nx.title, file: nx.file, skills: [], check: nx.check ?? null })
      return { result: `Step ${run.at} passed.\n\n${stepPrompt(run)}` }
    }
    run.loading = true; await save($, run)
    void $.clock.sleep(500).then(() => open($, run))
    return { result: `Step ${run.at} passed. Step ${run.at + 1} of ${run.steps.length} (${nx.title}) needs its skills (${nx.skills.join(', ')}): end your turn now, and it opens with them.` }
  })

  // The run keeps going without /goal (a plugin can't set one): a turn that ends with a step still open gets one
  // nudge back, at most 3 a step, unless the next step's skills are loading.
  on('tool.run', { tool: 'mcp__runbook__runbook_stop' }, async ($, e) => {
    const run = await load($)
    if (!run) return { result: 'No runbook is running.' }
    await trace($, run, { event: 'run.stop', why: String((e as any).why ?? '') })
    await save($, null)
    return { result: `Stopped ${run.name} at step ${run.at + 1}. Trace: ~/.local/state/runbook/${run.id}.jsonl` }
  })

  // The step is loading until the turn that carries its text starts: only then can a turn end with the step open.
  on('turn.start', async ($, e, next) => {
    const r = await next(e)
    if ((e as any).agentId !== undefined) return r
    const run = await load($)
    if (run?.loading && String((e as any).text ?? '').includes(`Step ${run.at + 1} of ${run.steps.length}`)) { run.loading = false; await save($, run) }
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if ((e as any).agentId !== undefined || (e as any).reason !== 'answer') return r
    const run = await load($)
    if (!run) return r
    if (run.loading) return r // the step's skills are still on their way: no nudge until the step's own turn starts
    const n = (run.nudges ?? 0) + 1
    if (n > 3) return r
    run.nudges = n; await save($, run)
    await trace($, run, { event: 'nudge', n })
    void $.prompt.submit({ text: `Runbook ${run.name}, step ${run.at + 1} of ${run.steps.length} (${run.steps[run.at].title}) is still open. Finish it and call runbook_done with your evidence, or, if it can't honestly be done, call runbook_stop with the reason.` })
    return r
  })
}
