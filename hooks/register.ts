// runbook: a task is a sequence of steps, each done best with its own skills loaded at that moment (a skill's text
// arrives privileged, above chat, rules and CLAUDE.md), plus triggers that load skills on events in the work.
// Mackenzie 2026-11-29 11:01: "a plugin that 1) causes the model to follow a specific sequence of tasks 2) loads the
// correctly indicated skill at the right moment in sequence 3) produces a trace that is evaluateable."
// The pieces: steps.ts (pure: steps, prompts), triggers.ts (pure: the gate), run.ts (state, trace, staging).
import type { Register } from 'claude-code'
import { parseTriggers, gate, bashWrites, EDIT_TOOLS, IMAGE, type GateEvent, type Trigger } from './triggers'
import { parseStep, stepPrompt, failText, type Step, type Run } from './steps'
import { home, load, change, trace, stage, open } from './run'

const DONE = 'mcp__runbook__runbook_done', STOP = 'mcp__runbook__runbook_stop', NONE = 'mcp__runbook__runbook_no_new_items'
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
      name: 'runbook_no_new_items', isDeferred: false,
      description: 'After a self-critique, say that it found nothing that is not already in your queue, with the reason. Use it only when that is true; it goes in the trace.',
      inputSchema: { type: 'object', properties: { why: { type: 'string' } }, required: ['why'] },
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
    // The agent's own runbooks/<name> comes ahead of the shared one; a path is used as it is.
    const h = await home($)
    const agent = str(await $.env.get('AGENT_BROWSER_SESSION')).toLowerCase()
    const own = agent ? `${h}/dev/agent-spaces/${agent}/runbooks/${verb}` : ''
    const hasOwn = own ? (await $.process.run(['test', '-d', own])).exitCode === 0 : false
    const dir = verb.includes('/') ? verb.replace(/^~/, h) : hasOwn ? own : `${h}/dev/agent-spaces/runbooks/${verb}`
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
      const r = await stage($, sk, false)
      if (r.name) run.staged[`step:${sk}`] = r.name
      await trace($, run, { event: r.name ? 'skill.load' : 'skill.missing', skill: sk, as: r.name, from: r.from, err: r.err || undefined })
    }
    for (const t of triggers) {
      const r = await stage($, t.skill, true)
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
      const r = await $.process.run(['bash', '-lc', `cd ~/dev && ${s.check}`], { timeoutMs: 600_000 })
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

  on('tool.run', { tool: NONE }, async ($, e) => change($, async run => {
    if (!run) return { run: undefined, out: { result: 'No runbook is running.' } }
    const g = gate(run.triggers, run.at + 1, run.pending, { kind: 'no-new-items' })
    run.pending = g.pending
    await trace($, run, { event: 'trigger.no-new-items', why: str((e as Input).why) })
    return { run, out: { result: 'Noted: nothing new to queue from this critique. Go on with the item you are on.' } }
  }))

  on('tool.run', { tool: STOP }, async ($, e) => change($, async run => {
    if (!run) return { run: undefined, out: { result: 'No runbook is running.' } }
    await trace($, run, { event: 'run.stop', why: str((e as Input).why) })
    return { run: null, out: { result: `Stopped ${run.name} at step ${run.at + 1}. Trace: ~/.local/state/runbook/${run.id}.jsonl` } }
  }))

  // The trigger gate: the machine (triggers.ts) decides before a tool runs, and learns what happened after it.
  on('tool.call', async ($, e, next) => {
    if ((e as Input).agentId !== undefined) return next(e)
    const run0 = await load($)
    if (!run0?.triggers.length) return next(e)
    const input = e as Input, tool = str(input.tool), cmd = str(input.command)
    const writes = EDIT_TOOLS.has(tool) || (tool === 'Bash' && bashWrites(cmd))
    const before = await change($, async run => {
      if (!run) return { run: undefined, out: null }
      const g = gate(run.triggers, run.at + 1, run.pending, { kind: 'call', tool, writes })
      if (!g.decision.allow) await trace($, run, { event: 'trigger.hold', tool, reason: g.decision.reason })
      return { run: undefined, out: g.decision.allow ? null : g.decision.reason }
    })
    if (before) return { deny: before }
    const r = await next(e)
    if (r.deny !== undefined) return r
    const events: GateEvent[] = []
    if (tool === 'Skill') events.push({ kind: 'skill', name: str(input.skill) })
    if (tool === 'Read' && IMAGE.test(str(input.file_path))) {
      const h = await $.process.run(['sha256sum', str(input.file_path)])
      events.push({ kind: 'image', hash: h.exitCode === 0 ? h.stdout.split(' ')[0] : undefined })
    }
    else if (tool !== 'Read' && JSON.stringify(r.result ?? '').includes('"type":"image"')) events.push({ kind: 'image' })
    if (tool === 'Bash') {
      const stdout = str((r.result as Input | undefined)?.stdout)
      if (/\bqueue\s+add\b/.test(cmd) && /\bq\d+\b/i.test(stdout)) events.push({ kind: 'queued' })
      if (/\bqueue\s+(start|release)\b/.test(cmd) && !(r as Input).isError) events.push({ kind: 'next-item' })
    }
    if (!events.length) return r
    const notes = await change($, async run => {
      if (!run) return { run: undefined, out: [] as string[] }
      const say: string[] = []
      for (const ev of events) {
        const g = gate(run.triggers, run.at + 1, run.pending, ev)
        run.pending = g.pending
        await trace($, run, { event: `trigger.${ev.kind}`, tool, fired: g.fired, pending: g.pending })
        if (ev.kind === 'image' && g.fired) say.push(`Runbook trigger: you just looked at an image of your work. Call the Skill \`runbook:${g.fired}\` now, before anything else.`)
        if ((ev.kind === 'queued' || ev.kind === 'next-item') && g.fired) say.push(`Runbook trigger: before you change the work for this item, call the Skill \`runbook:${g.fired}\` on the problem it solves.`)
      }
      return { run, out: say }
    })
    return notes.length ? { ...r, context: [...(r.context ?? []), ...notes] } : r
  })

  // A turn that ends with a step still open gets a nudge back, at most 3 a step; none while its skills are on their
  // way, which ends when the turn carrying the step's text starts.
  on('turn.start', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    await change($, async run => {
      if (!run?.loading || !e.text.includes(`Step ${run.at + 1} of ${run.steps.length}`)) return { run: undefined, out: null }
      run.loading = false
      return { run, out: null }
    })
    return r
  })
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if ((e as Input).agentId !== undefined || e.reason !== 'answer') return r
    const nudge = await change($, async run => {
      if (!run || run.loading || (run.nudges ?? 0) >= 3) return { run: undefined, out: null }
      run.nudges = (run.nudges ?? 0) + 1
      await trace($, run, { event: 'nudge', n: run.nudges })
      return { run, out: `Runbook ${run.name}, step ${run.at + 1} of ${run.steps.length} (${run.steps[run.at]?.title ?? ''}) is still open. Finish it and call runbook_done with your evidence, or, if it can't honestly be done, call runbook_stop with the reason.` }
    })
    if (nudge) void $.prompt.submit({ text: nudge })
    return r
  })
}
