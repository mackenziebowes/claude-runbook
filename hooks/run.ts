// Everything that touches $: the run's state (one per session, in $.store, changed only under the lock), its
// trace, the config (config.ts) and staging skills into this plugin's own skills/.
import type { EngineInterface } from 'claude-code'
import { stepPrompt, type Run } from './steps'
import { config, type Config } from './config'

type $ = EngineInterface

export async function home($: $): Promise<string> { return String(await $.env.get('HOME')) }

/** The config from this session's environment. $.env.get takes literal names only, and RUNBOOK_ values may name any
 *  variable as {env:NAME}, so the whole environment is read once. */
export async function cfg($: $): Promise<Config> {
  const r = await $.process.run(['env', '-0'])
  const vals: Record<string, string> = {}
  for (const kv of r.stdout.split('\0')) { const i = kv.indexOf('='); if (i > 0) vals[kv.slice(0, i)] = kv.slice(i + 1) }
  const c = config(n => vals[n], await home($))
  // The skills this plugin ships (pool/) come last, so its examples run on a machine with none of them installed.
  return { ...c, skillDirs: [...c.skillDirs, { dir: `${$.plugin.root}/pool`, tag: '' }] }
}

// One run per session: $.store outlives the session and is shared by every session, so the key carries the
// session's id (one shared key let two sessions overwrite each other's run).
// The key and whether this session has a run are kept in the module (one per session's process), so a session with
// no run pays nothing per tool call (it paid a hookEnv and a store read on every call before 11-29 15:20).
let cachedKey: string | undefined
let hasRun: boolean | undefined
async function key($: $): Promise<string> {
  // Each session's run lives under its own id. There is no shared fallback: a shared key let one session's
  // /runbook stop end another session's run (11-29 18:13, Maquette's stop ended Harbor's make-a-post run).
  if (cachedKey) return cachedKey
  const id = await $.session.id()
  return (cachedKey = `run:${id}`)
}
export async function load($: $): Promise<Run | null> {
  const run = ((await $.store.get(await key($))) ?? null) as Run | null
  hasRun = run !== null
  return run
}
/** False only when this session is known to have no run: the tool.call hook's early way out. */
export const mayHaveRun = () => hasRun !== false

// Parallel tool calls each run these hooks; every read-change-write of the run goes through one chain so none is
// lost. The chain is the module's, so it covers this session's process.
let chain: Promise<unknown> = Promise.resolve()
export function locked<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn, fn)
  chain = p.catch(() => undefined)
  return p
}
/** Change the run under the lock: fn returns the new run (or null to end it) and what the caller needs back. */
export function change<T>($: $, fn: (run: Run | null) => Promise<{ run: Run | null | undefined; out: T }> | { run: Run | null | undefined; out: T }): Promise<T> {
  return locked(async () => {
    const before = await load($)
    const { run, out } = await fn(before)
    if (run !== undefined) { await $.store.set(await key($), run); hasRun = run !== null }
    return out
  })
}

export async function trace($: $, run: Run, event: Record<string, unknown>): Promise<void> {
  const dir = `${await home($)}/.local/state/runbook`
  const line = JSON.stringify({ v: 1, t: new Date(await $.clock.now()).toISOString(), run: run.id, runbook: run.name, step: run.at + 1, ...event })
  await $.process.run(['sh', '-c', 'mkdir -p "$1" && printf "%s\\n" "$2" >> "$1/$3.jsonl"', '_', dir, line, run.id])
}

/** Copy a skill from the first skill folder that has it into this plugin's skills/, under a name of its own: `step-`
 *  for a step's hidden copy (no model invocation, out of the listing), and the folder's tag (the {env:} values in its
 *  path, such as the agent's name) ahead of it, so two agents' versions of one skill never share a copy. */
export async function stage($: $, c: Config, skill: string, visible: boolean): Promise<{ name: string | null; from: string | null; err: string }> {
  const script = `
set -e
skill="$1"; dst_root="$2"; vis="$3"; shift 3
while [ $# -gt 0 ]; do
  src="$1/$skill"; tag="$2"; shift 2
  [ -f "$src/SKILL.md" ] || continue
  name="$skill"; [ -n "$tag" ] && name="$tag-$name"; [ "$vis" = visible ] || name="step-$name"
  dst="$dst_root/$name"; mkdir -p "$dst"; cp -rLT "$src" "$dst"
  sed -i "0,/^name:.*/s//name: $name/" "$dst/SKILL.md"
  [ "$vis" = visible ] || grep -q '^disable-model-invocation:' "$dst/SKILL.md" || sed -i '0,/^---$/s//---\\ndisable-model-invocation: true/' "$dst/SKILL.md"
  printf '%s\\n%s\\n' "$name" "$src"; exit 0
done
exit 3`
  const r = await $.process.run(['bash', '-c', script, '_', skill, `${$.plugin.root}/skills`, visible ? 'visible' : 'hidden',
    ...c.skillDirs.flatMap(d => [d.dir, d.tag])])
  if (r.exitCode !== 0) return { name: null, from: null, err: r.exitCode === 3 ? `not in ${c.skillDirs.map(d => d.dir).join(', ')}` : `exit ${r.exitCode}: ${r.stderr.slice(-400)}` }
  const [name = null, from = null] = r.stdout.trim().split('\n')
  return { name, from, err: '' }
}

/** Open the current step: its skills (staged at the start) load as slash commands, the last carrying the step's
 *  text, so the skills and the step arrive together; a step with no skills arrives as a prompt. */
export async function open($: $, run: Run): Promise<void> {
  const s = run.steps[run.at]
  if (!s) return
  const text = stepPrompt(run)
  await trace($, run, { event: 'step.open', title: s.title, file: s.file, skills: s.skills, check: s.check ?? null })
  const names = s.skills.map(sk => run.staged[`step:${sk}`]).filter((n): n is string => !!n)
  if (names.length === 0) { void $.prompt.submit({ text }); return }
  names.forEach((n, i) => {
    const last = i === names.length - 1
    void $.command.run({ command: `runbook:${n}`, args: last ? text : `(runbook ${run.name}, step ${run.at + 1}: keep this skill for the step that follows)` })
      .catch((err: unknown) => trace($, run, { event: 'skill.error', skill: n, error: String(err) }))
  })
}
