// runbook: a task is a sequence of steps, each done best with its own skills loaded at that moment (a skill's text
// arrives privileged, above chat, rules and CLAUDE.md), plus triggers that load skills on events in the work.
// Mackenzie 2026-11-29 11:01: "a plugin that 1) causes the model to follow a specific sequence of tasks 2) loads the
// correctly indicated skill at the right moment in sequence 3) produces a trace that is evaluateable."
// The pieces: steps.ts (pure: steps, prompts), triggers.ts (pure: the gate), run.ts (state, trace, staging).
import type { Register } from 'claude-code'
import { parseTriggers, type Trigger } from './triggers'
import { parseStep, stepPrompt, failText, type Step, type Run } from './steps'
import { home, load, change, trace, stage, open, cfg } from './run'
import { registerGate } from './gate'

const DONE = 'mcp__runbook__runbook_done', STOP = 'mcp__runbook__runbook_stop'
type Input = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')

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
    await $.tool.register({
      name: 'runbook_critique', isDeferred: false,
      description: 'Write your whole critique of the look you just saw, as a critic from your field, grouped by cause: each cause is what the work lacks that the real craft has, with every visible fault it explains. Place each of the second critic\'s faults under a cause, or reject it with your reason. Recheck the open items this look touches. One item is queued per cause.',
      inputSchema: { type: 'object', properties: {
        causes: { type: 'array', items: { type: 'object', properties: { cause: { type: 'string' }, faults: { type: 'array', items: { type: 'string' } }, same_as: { type: 'string', description: 'the open queue item this cause already is, if any; it is not queued again' }, critic: { type: 'array', items: { type: 'number' }, description: 'the numbers of the second critic\'s faults this cause explains' } }, required: ['cause', 'faults'] } },
        rejected: { type: 'array', items: { type: 'object', properties: { n: { type: 'number' }, why: { type: 'string' } }, required: ['n', 'why'] }, description: 'the second critic\'s faults you reject, by number, each with your reason' },
        rechecked: { type: 'string', description: 'the open items this look touches, each with what you see now' },
      }, required: ['causes', 'rejected', 'rechecked'] },
    })
    return r
  })

  on('command.run', { command: 'runbook' }, async ($, e) => {
    const [verb = '', ...rest] = e.args.trim().split(/\s+/)
    if (!verb || verb === 'status') {
      const run = await load($)
      return { text: run ? `${run.name} (${run.id}): step ${run.at + 1} of ${run.steps.length}, ${run.steps[run.at]?.title ?? ''}; tries ${run.tries}` : 'No runbook running. Start one: /runbook <name> <ask>' }
    }
    if (verb === 'stop') {
      return change($, async run => {
        if (run) await trace($, run, { event: 'run.stop', why: 'stopped by /runbook stop' })
        return { run: run ? null : undefined, out: { text: run ? `Stopped ${run.name} at step ${run.at + 1}. Trace: ~/.local/state/runbook/${run.id}.jsonl` : 'No runbook running.' } }
      })
    }
    // A name is looked up in RUNBOOK_PATH's folders, in order (config.ts); a path is used as it is.
    const h = await home($), c = await cfg($)
    let dir = verb.replace(/^~(?=\/)/, h)
    if (!verb.includes('/')) {
      const found = await $.process.run(['bash', '-c', 'for d in "$@"; do [ -d "$d" ] && { echo "$d"; exit 0; }; done; exit 1', '_', ...c.runbookDirs.map(d => `${d.dir}/${verb}`)])
      if (found.exitCode !== 0) return { text: `No runbook "${verb}" in ${c.runbookDirs.map(d => d.dir).join(', ')} (set RUNBOOK_PATH, or give a path).` }
      dir = found.stdout.trim()
    }
    const name = dir.replace(/\/+$/, '').split('/').pop() ?? verb
    const ls = await $.process.run(['bash', '-c', 'ls -1 "$1"/[0-9]*.md 2>/dev/null', '_', dir])
    const files = ls.stdout.split('\n').filter(Boolean).sort()
    if (files.length === 0) return { text: `No runbook "${verb}": ${dir} has no numbered step files (01-*.md).` }
    const steps: Step[] = []
    for (const f of files) steps.push(parseStep(f.split('/').pop() ?? f, String(await $.fs.read(f))))
    let triggers: Trigger[] = []
    try { triggers = parseTriggers(String(await $.fs.read(`${dir}/triggers.toml`))) } catch { /* none */ }
    const id = `${name}-${new Date(await $.clock.now()).toISOString().replace(/[:.]/g, '').slice(0, 15)}`
    const run: Run = { id, name, ask: rest.join(' ') || '(no ask given)', dir, steps, at: 0, tries: 0, loading: true, triggers, pending: {}, staged: {} }
    // Every skill the run will need is staged now, with one reload, so steps don't reload the session's plugins.
    for (const sk of new Set(steps.flatMap(s => s.skills))) {
      const r = await stage($, c, sk, false)
      if (r.name) run.staged[`step:${sk}`] = r.name
      await trace($, run, { event: r.name ? 'skill.load' : 'skill.missing', skill: sk, as: r.name, from: r.from, err: r.err || undefined })
    }
    for (const t of triggers) {
      const r = await stage($, c, t.skill, true)
      if (r.name) { run.staged[`trigger:${t.skill}`] = r.name; t.skill = r.name }
      await trace($, run, { event: r.name ? 'trigger.ready' : 'trigger.missing', on: t.on, skill: t.skill, from: r.from, err: r.err || undefined })
    }
    await change($, () => ({ run, out: null }))
    await trace($, run, { event: 'run.start', ask: run.ask, steps: steps.map(s => ({ file: s.file, skills: s.skills, check: s.check ?? null })) })
    // A command.run started inside this command's own hook never runs: open the step once it has returned.
    void $.clock.sleep(500).then(async () => {
      if (Object.keys(run.staged).length) await $.command.run({ command: 'reload-plugins' })
      await open($, run)
    })
    return { text: `Runbook ${name}: ${steps.length} steps. Trace: ~/.local/state/runbook/${id}.jsonl` }
  })

  on('tool.run', { tool: DONE }, async ($, e) => {
    const evidence = str((e as Input).evidence)
    const run = await load($)
    if (!run) return { result: 'No runbook is running; nothing to finish.' }
    const s = run.steps[run.at]
    let pass = true, out = '', exit: number | null = null
    if (s?.check) {
      const r = await $.process.run(['bash', '-lc', s.check], { timeoutMs: 600_000 })
      pass = r.exitCode === 0; exit = r.exitCode
      out = `${r.stdout}${r.stderr}`.slice(-2000)
    }
    await trace($, run, { event: 'check', command: s?.check ?? null, exit, output: out, evidence })
    return change($, async cur => {
      const now = cur ?? run
      if (!pass) {
        now.tries += 1
        await trace($, now, { event: now.tries >= 3 ? 'check.escalate' : 'check.fail', tries: now.tries })
        return { run: now, out: { result: failText(now.at + 1, now.tries, out) } }
      }
      await trace($, now, { event: 'step.done', tries: now.tries })
      if (now.at + 1 >= now.steps.length) {
        await trace($, now, { event: 'run.done' })
        return { run: null, out: { result: `Runbook ${now.name} finished: all ${now.steps.length} steps passed. Trace: ~/.local/state/runbook/${now.id}.jsonl` } }
      }
      now.at += 1; now.tries = 0; now.nudges = 0
      const nx = now.steps[now.at]
      // A prompt sent while this turn runs can be lost, so a step with no skills comes back in this result; a step
      // with skills loads them when this turn ends, carrying the step with them.
      if (!nx || nx.skills.length === 0) {
        await trace($, now, { event: 'step.open', title: nx?.title, file: nx?.file, skills: [], check: nx?.check ?? null })
        return { run: now, out: { result: `Step ${now.at} passed.\n\n${stepPrompt(now)}` } }
      }
      now.loading = true
      void $.clock.sleep(500).then(() => open($, now))
      return { run: now, out: { result: `Step ${now.at} passed. Step ${now.at + 1} of ${now.steps.length} (${nx.title}) needs its skills (${nx.skills.join(', ')}): end your turn now, and it opens with them.` } }
    })
  })

  on('tool.run', { tool: STOP }, async ($, e) => change($, async run => {
    if (!run) return { run: undefined, out: { result: 'No runbook is running.' } }
    await trace($, run, { event: 'run.stop', why: str((e as Input).why) })
    return { run: null, out: { result: `Stopped ${run.name} at step ${run.at + 1}. Trace: ~/.local/state/runbook/${run.id}.jsonl` } }
  }))

  registerGate(on)

  // A turn that ends with a step still open gets a nudge back, at most 3 a step; none while its skills are on their
  // way, which ends when the turn carrying the step's text starts.
  on('turn.start', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    await change($, async run => {
      if (!run) return { run: undefined, out: null }
      // A turn the runbook started (a step's opening or its own nudge) may be nudged when it ends; a turn someone else
      // started (Mackenzie talking, a heartbeat) is theirs, and isn't.
      const own = e.text.includes(`Step ${run.at + 1} of ${run.steps.length}`) || e.text.startsWith(`Runbook ${run.name}`)
      if (run.loading && own) run.loading = false
      run.ownTurn = own
      return { run, out: null }
    })
    return r
  })
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if ((e as Input).agentId !== undefined || e.reason !== 'answer') return r
    const nudge = await change($, async run => {
      if (!run || run.loading || !run.ownTurn || (run.nudges ?? 0) >= 3) return { run: undefined, out: null }
      run.nudges = (run.nudges ?? 0) + 1
      await trace($, run, { event: 'nudge', n: run.nudges })
      return { run, out: `Runbook ${run.name}, step ${run.at + 1} of ${run.steps.length} (${run.steps[run.at]?.title ?? ''}) is still open. Finish it and call runbook_done with your evidence, or, if it can't honestly be done, call runbook_stop with the reason.` }
    })
    if (nudge) void $.prompt.submit({ text: nudge })
    return r
  })
}
