// Starting a run, from /runbook or the runbook_start tool: find the folder, read its steps and triggers, stage every
// skill once, save the run, and open step 1.
import type { EngineInterface } from 'claude-code'
import { parseTriggers, type Trigger } from './triggers'
import { parseStep, stepPrompt, type Step, type Run } from './steps'
import { home, load, change, trace, stage, open, cfg } from './run'

type $ = EngineInterface

export async function startRun($: $, verb: string, ask: string, from: 'command' | 'tool'): Promise<string> {
  const existing = await load($)
  if (existing) return `A runbook is already running here: ${existing.name}, step ${existing.at + 1} of ${existing.steps.length}. Finish it, or stop it with runbook_stop or /runbook stop, before starting another.`
  const h = await home($), c = await cfg($)
  let dir = verb.replace(/^~(?=\/)/, h)
  if (!verb.includes('/')) {
    const found = await $.process.run(['bash', '-c', 'for d in "$@"; do [ -d "$d" ] && { echo "$d"; exit 0; }; done; exit 1', '_', ...c.runbookDirs.map(d => `${d.dir}/${verb}`)])
    if (found.exitCode !== 0) return `No runbook "${verb}" in ${c.runbookDirs.map(d => d.dir).join(', ')} (set RUNBOOK_PATH, or give a path).`
    dir = found.stdout.trim()
  }
  const name = dir.replace(/\/+$/, '').split('/').pop() ?? verb
  const ls = await $.process.run(['bash', '-c', 'ls -1 "$1"/[0-9]*.md 2>/dev/null', '_', dir])
  const files = ls.stdout.split('\n').filter(Boolean).sort()
  if (files.length === 0) return `No runbook "${verb}": ${dir} has no numbered step files (01-*.md).`
  const steps: Step[] = []
  for (const f of files) steps.push(parseStep(f.split('/').pop() ?? f, String(await $.fs.read(f))))
  let triggers: Trigger[] = []
  try { triggers = parseTriggers(String(await $.fs.read(`${dir}/triggers.toml`))) } catch { /* none */ }
  const id = `${name}-${new Date(await $.clock.now()).toISOString().replace(/[:.]/g, '').slice(0, 15)}`
  const run: Run = { id, name, ask: ask || '(no ask given)', dir, steps, at: 0, tries: 0, loading: true, triggers, pending: {}, staged: {} }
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
  // A command.run started inside a hook never runs, and a prompt sent while a turn runs can be lost: so a step with
  // no skills comes back in a tool's result, and one with skills opens once this hook has returned (from a tool:
  // once the turn ends).
  const first = steps[0]!
  if (from === 'tool' && first.skills.length === 0) {
    run.loading = false
    await change($, () => ({ run, out: null }))
    await trace($, run, { event: 'step.open', title: first.title, file: first.file, skills: [], check: first.check ?? null })
    return `Runbook ${name}: ${steps.length} steps. Trace: ~/.local/state/runbook/${id}.jsonl\n\n${stepPrompt(run)}`
  }
  void $.clock.sleep(500).then(async () => {
    if (Object.keys(run.staged).length) await $.command.run({ command: 'reload-plugins' })
    await open($, run)
  })
  const tail = from === 'tool' ? ' Step 1 needs its skills: end your turn now, and it opens with them.' : ''
  return `Runbook ${name}: ${steps.length} steps. Trace: ~/.local/state/runbook/${id}.jsonl.${tail}`
}
