// Where runbooks and skills live, and how a critique's items reach a queue: all from the environment, so the mod
// runs on any machine. Pure; config.test.ts covers it.
//   RUNBOOK_PATH    folders that hold runbooks (<dir>/<name>/01-*.md), ':'-separated, searched in order.
//                   Default: ./runbooks:~/.claude/runbooks
//   RUNBOOK_SKILLS  folders that hold skills (<dir>/<skill>/SKILL.md), ':'-separated. Default: ~/.claude/skills
//   RUNBOOK_QUEUE   the command that adds one item to the agent's queue: {item} is the item, {from} who found it.
//                   Unset: items go to ~/.local/state/runbook/<run>.todo.md.
//   RUNBOOK_AGENT   the name {from} takes for the agent's own items. Default: agent.
// Any of them may name another variable as {env:NAME}; a folder whose variable is empty is skipped.
// Set them in a settings.json env block, or the shell that starts Claude Code.

export type Dir = { dir: string; tag: string }
export type Config = { runbookDirs: Dir[]; skillDirs: Dir[]; queue: string[] | null; agent: string }
type Env = (name: string) => string | undefined

const ENV = /\{env:(\w+)\}/g

/** Expand ~ and {env:NAME}; null when a named variable is empty. tag: the values substituted, for naming copies. */
export function expand(t: string, env: Env, home: string): Dir | null {
  let empty = false
  const tags: string[] = []
  const dir = t.trim().replace(/^~(?=\/|$)/, home).replace(ENV, (_, n: string) => {
    const v = (env(n) ?? '').trim()
    if (!v) empty = true
    tags.push(v.toLowerCase())
    return v
  })
  return empty || !dir ? null : { dir, tag: tags.join('-') }
}

const dirs = (spec: string, env: Env, home: string) =>
  spec.split(/:(?![^{]*\})/).map(t => expand(t, env, home)).filter((d): d is Dir => d !== null)

/** Split a command template into words, honouring single and double quotes. */
export function words(cmd: string): string[] {
  const out: string[] = []
  for (const m of cmd.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3] ?? '')
  return out
}

export function config(env: Env, home: string): Config {
  const q = (env('RUNBOOK_QUEUE') ?? '').trim()
  return {
    runbookDirs: dirs(env('RUNBOOK_PATH') || './runbooks:~/.claude/runbooks', env, home),
    skillDirs: dirs(env('RUNBOOK_SKILLS') || '~/.claude/skills', env, home),
    queue: q ? words(q.replace(ENV, (_, n: string) => env(n) ?? '')) : null,
    agent: (env('RUNBOOK_AGENT') ?? '').replace(ENV, (_, n: string) => env(n) ?? '').trim() || 'agent',
  }
}

/** The queue command for one item: {item} and {from} filled in. */
export const queueArgs = (tmpl: string[], item: string, from: string) => tmpl.map(w => w.replaceAll('{item}', item).replaceAll('{from}', from))
