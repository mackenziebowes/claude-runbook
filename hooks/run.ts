// A run's state (one per session, in $.store), its trace, and opening a step with its skills.
import { stepPrompt, type Run } from './steps'

export async function home($: any) { return (await $.env.get('HOME')) as string }

// One run per session: $.store outlives the session (a resumed session picks its run back up) and is shared by
// every session, so the key carries the session's id; one shared key let two sessions overwrite each other's run.
export async function key($: any) {
  try { const env = await $.process.hookEnv(); if (env.CLAUDE_CODE_SESSION_ID) return `run:${env.CLAUDE_CODE_SESSION_ID}` } catch { /* below */ }
  return 'run'
}
export async function load($: any) {
  const k = await key($)
  const run = (await $.store.get(k)) as Run | null | undefined
  if (run || k === 'run') return run ?? null
  const legacy = (await $.store.get('run')) as Run | null | undefined   // a run started before keys carried the session
  if (legacy) { await $.store.set(k, legacy); await $.store.set('run', null) }
  return legacy ?? null
}
export async function save($: any, run: Run | null) { await $.store.set(await key($), run) }
export async function trace($: any, run: Run, event: Record<string, unknown>) {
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
export async function stage($: any, skill: string, visible = false): Promise<{ from: string | null; err: string }> {
  const h = await home($)
  const script = `
set -e
name="$1"; dst="$2/$name"
for src in "$3/$name" "$4/$name" "$5/$name"; do
  if [ -f "$src/SKILL.md" ]; then
    mkdir -p "$dst"; cp -rLT "$src" "$dst"
    [ "$6" = visible ] || grep -q '^disable-model-invocation:' "$dst/SKILL.md" || sed -i '0,/^---$/s//---\\ndisable-model-invocation: true/' "$dst/SKILL.md"
    echo "$src"; exit 0
  fi
done
exit 3`
  const agent = (await $.env.get('AGENT_BROWSER_SESSION')) as string | undefined
  const r = await $.process.run(['bash', '-c', script, '_', skill, `${h}/.local/state/runbook/skills`,
    agent ? `${h}/dev/agent-spaces/${agent.toLowerCase()}/skills` : '/nonexistent', `${h}/dev/products/mbsi/mbsi-skills/skills`, `${h}/.claude/skills`, visible ? 'visible' : 'hidden'])
  return { from: r.exitCode === 0 ? r.stdout.trim() : null, err: r.exitCode === 0 ? '' : `exit ${r.exitCode}: ${r.stderr.slice(-400)}` }
}

export async function open($: any, run: Run) {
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
