// A runbook's steps: the run's shape, each step file's header, and the prompt a step opens with.
import type { Trigger, Pending } from './triggers'

export type Step = { file: string; title: string; skills: string[]; check?: string; body: string }
export type Run = { id: string; name: string; ask: string; dir: string; steps: Step[]; at: number; tries: number; loading?: boolean; nudges?: number; triggers?: Trigger[]; pending?: Pending }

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

