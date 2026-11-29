// Everything that touches $: the run's state (one per session, in $.store, changed only under the lock), its
// trace, and staging skills into this plugin's skills/ (a link to ~/.local/state/runbook/skills).
import type { EngineInterface } from 'claude-code'
import { stepPrompt, type Run } from './steps'

type $ = EngineInterface

export async function home($: $): Promise<string> { return String(await $.env.get('HOME')) }

// One run per session: $.store outlives the session and is shared by every session, so the key carries the
// session's id (one shared key let two sessions overwrite each other's run).
async function key($: $): Promise<string> {
  try { const env = await $.process.hookEnv(); if (env.CLAUDE_CODE_SESSION_ID) return `run:${env.CLAUDE_CODE_SESSION_ID}` } catch { /* below */ }
  return 'run'
}
export async function load($: $): Promise<Run | null> { return ((await $.store.get(await key($))) ?? null) as Run | null }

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
    if (run !== undefined) await $.store.set(await key($), run)
    return out
  })
}

export async function trace($: $, run: Run, event: Record<string, unknown>): Promise<void> {
  const dir = `${await home($)}/.local/state/runbook`
  const line = JSON.stringify({ v: 1, t: new Date(await $.clock.now()).toISOString(), run: run.id, runbook: run.name, step: run.at + 1, ...event })
  await $.process.run(['sh', '-c', 'mkdir -p "$1" && printf "%s\\n" "$2" >> "$1/$3.jsonl"', '_', dir, line, run.id])
}

/** Copy a skill from the pool into this plugin under a name of its own: `step-` for a step's hidden copy (no
 *  model invocation, out of the listing), `<agent>-` when it came from the agent's home. Returns the staged name. */
export async function stage($: $, skill: string, visible: boolean): Promise<{ name: string | null; from: string | null; err: string }> {
  const h = await home($)
  const agent = String((await $.env.get('AGENT_BROWSER_SESSION')) ?? '').toLowerCase()
  const script = `
set -e
skill="$1"; dir="$2"; vis="$6"; agent="$7"
for src in "$3/$skill" "$4/$skill" "$5/$skill"; do
  [ -f "$src/SKILL.md" ] || continue
  name="$skill"; [ "$src" = "$3/$skill" ] && [ -n "$agent" ] && name="$agent-$name"; [ "$vis" = visible ] || name="step-$name"
  dst="$dir/$name"; mkdir -p "$dst"; cp -rLT "$src" "$dst"
  sed -i "0,/^name:.*/s//name: $name/" "$dst/SKILL.md"
  [ "$vis" = visible ] || grep -q '^disable-model-invocation:' "$dst/SKILL.md" || sed -i '0,/^---$/s//---\\ndisable-model-invocation: true/' "$dst/SKILL.md"
  printf '%s\\n%s\\n' "$name" "$src"; exit 0
done
exit 3`
  const r = await $.process.run(['bash', '-c', script, '_', skill, `${h}/.local/state/runbook/skills`,
    agent ? `${h}/dev/agent-spaces/${agent}/skills` : '/nonexistent', `${h}/dev/products/mbsi/mbsi-skills/skills`, `${h}/.claude/skills`, visible ? 'visible' : 'hidden', agent])
  if (r.exitCode !== 0) return { name: null, from: null, err: `exit ${r.exitCode}: ${r.stderr.slice(-400)}` }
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
