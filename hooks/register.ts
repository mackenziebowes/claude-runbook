import type { Register } from 'claude-code'
import { parseTriggers, IMAGE, EDIT_TOOLS, skillMatches, type Trigger, type Pending } from './triggers'
import { parseStep, stepPrompt, goalOf, type Step, type Run } from './steps'
import { home, load, save, trace, stage, open } from './run'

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

const TOOL = 'mcp__runbook__runbook_done'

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
    const agent = (await $.env.get('AGENT_BROWSER_SESSION')) as string | undefined
    const own = agent ? `${await home($)}/dev/agent-spaces/${agent.toLowerCase()}/runbooks/${verb}` : ''
    const hasOwn = own ? (await $.process.run(['test', '-d', own])).exitCode === 0 : false
    const dir = verb.includes('/') ? verb.replace(/^~/, await home($)) : hasOwn ? own : `${await home($)}/dev/agent-spaces/runbooks/${verb}`
    const name = dir.replace(/\/+$/, '').split('/').pop()!
    const ls = await $.process.run(['bash', '-c', 'ls -1 "$1"/[0-9]*.md 2>/dev/null', '_', dir])
    const files = ls.stdout.split('\n').filter(Boolean).sort()
    if (files.length === 0) return { text: `No runbook "${verb}": ${dir} has no numbered step files (01-*.md).` }
    const steps: Step[] = []
    for (const f of files) steps.push(parseStep(f.split('/').pop()!, (await $.fs.read(f)) as string))
    const id = `${name}-${new Date(await $.clock.now()).toISOString().replace(/[:.]/g, '').slice(0, 15)}`
    let triggers: Trigger[] = []
    try { triggers = parseTriggers((await $.fs.read(`${dir}/triggers.toml`)) as string) } catch { /* none */ }
    const fresh: Run = { id, name, ask: rest.join(' ') || '(no ask given)', dir, steps, at: 0, tries: 0, loading: true, triggers, pending: {} }
    await save($, fresh)
    for (const t of triggers) { const { from } = await stage($, t.skill, true); await trace($, fresh, { event: from ? 'trigger.ready' : 'trigger.missing', on: t.on, skill: t.skill, from }) }
    await trace($, fresh, { event: 'run.start', ask: fresh.ask, steps: steps.map(s => ({ file: s.file, skills: s.skills, check: s.check ?? null })) })
    // A command.run started inside this command's own hook never runs: open the step once it has returned.
    void $.clock.sleep(500).then(async () => {
      if (triggers.length) await $.command.run({ command: 'reload-plugins' })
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

  // Triggers, 1: after an image is read, the model is told to call the critic, and is held until it does.
  on('tool.run', { tool: 'Read' }, async ($, e, next) => {
    const r: any = await next(e)
    const run = await load($)
    const path = String((e as any).file_path ?? '')
    const t = run?.triggers?.find(t => t.on === 'image' && run.at + 1 >= t.fromStep)
    if (!run || !t || !IMAGE.test(path) || r?.deny) return r
    run.pending = { ...(run.pending ?? {}), critic: t.skill }; await save($, run)
    await trace($, run, { event: 'trigger.image', path, skill: t.skill })
    return { ...r, context: [...(r.context ?? []), `Runbook trigger: you just looked at an image of your work. Call the Skill \`runbook:${t.skill}\` now, before anything else.`] }
  })

  // Triggers, 2: the gate. Skill calls clear what they answer; queue add clears the queue hold and arms the ladder;
  // an edit waits for what is still owed.
  on('tool.call', async ($, e, next) => {
    const run = await load($)
    if (!run?.triggers?.length || (e as any).agentId !== undefined) return next(e)
    const p: Pending = run.pending ?? {}
    const tool = String((e as any).tool)
    const step = run.at + 1
    if (tool === 'Skill') {
      const called = String((e as any).skill ?? '')
      const r: any = await next(e)
      if (r?.deny || r?.isError) return r
      const now = (await load($)) ?? run, q: Pending = now.pending ?? {}
      if (q.critic && skillMatches(called, q.critic)) {
        const t = now.triggers?.find(t => t.on === 'image')
        now.pending = { ...q, critic: undefined, queue: t?.then === 'queue-add' ? true : q.queue }
        await save($, now); await trace($, now, { event: 'trigger.skill', skill: called })
      } else if (q.ladder && skillMatches(called, q.ladder)) {
        now.pending = { ...q, ladder: undefined }; await save($, now); await trace($, now, { event: 'trigger.skill', skill: called })
      }
      return r
    }
    if (tool.startsWith('mcp__runbook__')) return next(e)
    if (p.critic) return { deny: `Runbook trigger: you looked at an image of your work. Call the Skill \`runbook:${p.critic}\` first, then go on.` }
    if (tool === 'Bash') {
      const cmd = String((e as any).command ?? '')
      if (/\bqueue\s+(add|start)\b/.test(cmd)) {
        const lt = run.triggers.find(t => t.on === 'edit' && step >= t.fromStep)
        run.pending = { ...p, queue: false, ladder: lt ? lt.skill : p.ladder }
        await save($, run); await trace($, run, { event: 'trigger.queue', command: cmd.slice(0, 200) })
      }
      return next(e)
    }
    if (EDIT_TOOLS.has(tool)) {
      if (p.queue) return { deny: 'Runbook trigger: put each of the critic\'s items in your queue first (`queue add "<the fix>" --from <you>`, one per item), then edit.' }
      if (p.ladder) return { deny: `Runbook trigger: before you edit, call the Skill \`runbook:${p.ladder}\` on the problem this edit solves, then edit.` }
    }
    return next(e)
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
