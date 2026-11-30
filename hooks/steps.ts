// A runbook's steps: the run's shape, each step file's header, and the prompt a step opens with. Pure.
import type { Trigger, Pending } from './triggers'

export type Step = { file: string; title: string; skills: string[]; check?: string; body: string }
export type Run = {
  id: string; name: string; ask: string; dir: string; steps: Step[]; at: number; tries: number
  loading?: boolean; nudges?: number; ownTurn?: boolean; triggers: Trigger[]; pending: Pending
  /** the name each skill was staged under: steps' hidden copies and triggers' visible ones never share a name */
  staged: Record<string, string>
}
export const MAX_TRIES = 3

export function parseStep(file: string, text: string): Step {
  let body = text, skills: string[] = [], check: string | undefined
  const m = text.match(/^---\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/)   // the closing fence is a line of its own: a check may hold '---'
  if (m) {
    body = text.slice(m[0].length)
    for (const line of (m[1] ?? '').split('\n')) {
      const kv = line.match(/^(\w+):\s*(.*)$/)
      if (!kv) continue
      if (kv[1] === 'skills') skills = (kv[2] ?? '').replace(/[[\]]/g, '').split(',').map(s => s.trim()).filter(Boolean)
      if (kv[1] === 'check') check = (kv[2] ?? '').trim() || undefined
    }
  }
  const title = (body.match(/^#\s+(.+)$/m)?.[1] ?? file).trim()
  return { file, title, skills, check, body: body.trim() }
}

export function stepPrompt(run: Pick<Run, 'name' | 'ask' | 'steps' | 'at' | 'tries'>): string {
  const s = run.steps[run.at]
  if (!s) return `Runbook ${run.name} has no step ${run.at + 1}.`
  const n = run.at + 1, of = run.steps.length
  const first = run.at === 0 && run.tries === 0 ? `Runbook "${run.name}" for: ${run.ask}\n\n` : ''
  const check = s.check ? `Its check, run when you call runbook_done: \`${s.check}\`` : 'It has no command check: your evidence is the record a reviewer will judge.'
  return `${first}Step ${n} of ${of}: ${s.title}\n${check}\nWork this step only. When it is done, call runbook_done with your evidence (what you did, where it is, what you checked).\n\n${s.body}`
}

/** The text the model reads after a failed check: the output, and past MAX_TRIES, the way out. */
export function failText(step: number, tries: number, out: string): string {
  const head = `Step ${step} is not done: its check failed (try ${tries} of ${MAX_TRIES}).\n${out}`
  return tries >= MAX_TRIES
    ? `${head}\nThat's ${MAX_TRIES} failures. Stop and look at why: if the work can't pass honestly, or the check itself is wrong, call runbook_stop with the reason. Don't make the check pass without doing the work.`
    : `${head}\nFix it, then call runbook_done again.`
}
