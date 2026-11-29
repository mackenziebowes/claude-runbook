// The critique, by cause, and a second critic who isn't the worker.
// Maquette 11-29: one queue add passed the gate, so the critic became a toll gate; and one fault per item meant one fix
// per turn, when the fixes that paid closed 3-8 faults by giving the work what the real craft has. So the hold lifts
// on the whole critique written as causes, each with the faults it explains, and one item is queued per cause. A fresh
// Haiku that sees only the image and the ask lists faults too; its list arrives with the critic skill, and the worker
// places each of them under a cause or rejects it with a reason. Nothing of its is queued on its own word.
import type { EngineInterface } from 'claude-code'
import type { Run } from './steps'
import { queueArgs, type Config } from './config'
import { trace } from './run'

type $ = EngineInterface
const SCHEMA = JSON.stringify({ type: 'object', properties: { saw_image: { type: 'boolean', description: 'true only if you read the image and can see it' }, items: { type: 'array', items: { type: 'string' } } }, required: ['saw_image', 'items'] })
export type Critic = { items: string[]; seen: boolean; why: string }

/** Pending critiques by image content (path and hash): a new render at the same path is a new look. */
const independent = new Map<string, Promise<Critic>>()

export function startIndependent($: $, run: Run, image: string, hash: string): void {
  const key = `${image}#${hash}`
  if (independent.has(key)) return
  const prompt = `You are a senior art director at a top studio, and you did not make this. Read the image at ${image}. ` +
    `It is the current state of: ${run.ask}. List every reason it is not yet professional quality: each one specific and ` +
    `visible, where it is, and what a professional piece does there instead. No praise, no hedges. If you could not read ` +
    `the image, set saw_image to false and list nothing.`
  // The critic reads the image's folder and nothing else; without --add-dir a headless session is refused the Read and
  // answers with the refusal, which must never be queued as faults (it was, on every run before 11-29 14:17).
  const dir = image.replace(/\/[^/]*$/, '') || '/'
  const ask = () => $.process.run(['claude', '-p', '--settings', '{"disableAllHooks":true}', '--disable-slash-commands',
    '--model', 'haiku', '--tools', 'Read', '--allowedTools', 'Read', '--add-dir', dir, '--json-schema', SCHEMA,
    '--output-format', 'json', prompt], { timeoutMs: 180_000 }).then(r => parseCritic(r.stdout))
  // A critic that didn't see the image gets one more try: on 11-29 one look came back unseen with no reason.
  independent.set(key, ask().then(c => (c.seen ? c : ask())).catch((): Critic => ({ items: [], seen: false, why: 'the critic did not run' }))
    .then(async c => { await trace($, run, { event: 'critic.list', image, seen: c.seen, why: c.why || undefined, items: c.items }); return c }))
}

/** The critic's reply: its items when it saw the image; nothing, with the reason, when it didn't. Pure. */
export function parseCritic(stdout: string): Critic {
  let d: { structured_output?: { items?: unknown; saw_image?: unknown }; is_error?: boolean; result?: string }
  try { d = JSON.parse(stdout) } catch { return { items: [], seen: false, why: 'unreadable reply' } }
  const out = d.structured_output
  const items = Array.isArray(out?.items) ? out.items.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []
  if (d.is_error || out?.saw_image !== true) return { items: [], seen: false, why: `did not see the image: ${(items[0] ?? d.result ?? '').slice(0, 160)}` }
  return { items, seen: true, why: '' }
}

/** The second critic's reply for this image, when it has come (it started when the image was seen). */
export async function secondOpinion(image: string | undefined, hash: string | undefined): Promise<Critic> {
  if (!image) return { items: [], seen: false, why: 'no image path' }
  return (await independent.get(`${image}#${hash ?? ''}`)) ?? { items: [], seen: false, why: 'no critique started for this image' }
}

/** The text that arrives with the critic skill: the second critic's list, to place or reject. */
export const FIND_CAUSES = `To find the causes, for each cluster of faults ask: which step of the real craft would make these faults impossible? ` +
  `Name the cause in the craft's own words, not as a description of the fault. Keep a cause only if it explains at least 3 faults ` +
  `and would become one parameter or stage of the work; a cause that explains one fault is a symptom. (Maquette, 11-29: 19 open items became 3 causes this way.)`

export function opinionText(got: Critic): string {
  if (!got.seen) return `Runbook: the second critic didn't see this image (${got.why}). Write your critique on your own. ${FIND_CAUSES}`
  return `Runbook: a second critic, who saw only this image and the ask, found ${got.items.length} faults. In runbook_critique, put each one's number under the cause it belongs to (\`critic\`), or reject it by number with your reason; it can be wrong. Every number must be placed or rejected. ${FIND_CAUSES}\n${got.items.map((x, i) => `${i + 1}. ${x}`).join('\n')}`
}

/** One item into the queue: RUNBOOK_QUEUE's command, or with none set, a line in the run's todo file. */
async function queueAdd($: $, c: Config, run: Run | null, title: string, from: string): Promise<string | null> {
  if (c.queue) {
    const r = await $.process.run(queueArgs(c.queue, title, from))
    return r.exitCode === 0 ? (r.stdout.match(/\bq\d+\b/i)?.[0] ?? 'queued') : null
  }
  const h = String(await $.env.get('HOME'))
  const r = await $.process.run(['sh', '-c', 'mkdir -p "$1" && printf -- "- [ ] %s (%s)\\n" "$3" "$4" >> "$1/$2.todo.md"', '_', `${h}/.local/state/runbook`, run?.id ?? 'no-run', title, from])
  return r.exitCode === 0 ? 'todo' : null
}

export type Cause = { cause: string; faults: string[]; same_as?: string; critic?: number[] }
export type Rejected = { n: number; why: string }

/** Every one of the second critic's faults (1..n) is placed under a cause or rejected with a reason; null when so,
 *  else what is missing. Pure. Without it the worker can ignore the list, the toll gate one level up (11-29). */
export function unplaced(n: number, causes: Cause[], rejected: Rejected[]): string | null {
  const placed = new Set<number>()
  for (const k of causes) for (const i of k.critic ?? []) placed.add(i)
  for (const r of rejected) if (r.why.trim()) placed.add(r.n)
  const missing = Array.from({ length: n }, (_, i) => i + 1).filter(i => !placed.has(i))
  return missing.length ? `The second critic's faults ${missing.join(', ')} are neither under a cause (its \`critic\` numbers) nor rejected with a reason. Place or reject every one, then call runbook_critique again.` : null
}
export type CritiqueResult = { queued: string[]; text: string }

/** One queue item per cause, its faults named in it. */
export async function critique($: $, c: Config, run: Run | null, causes: Cause[]): Promise<CritiqueResult> {
  const queued: string[] = []
  const open: string[] = []
  for (const k of causes) {
    if (k.same_as) { open.push(k.same_as); continue }   // still open from an earlier look: not queued again
    const q = await queueAdd($, c, run, `${k.cause} (fixes: ${k.faults.join('; ')})`, c.agent)
    if (q) queued.push(q)
  }
  const where = c.queue ? '' : ` in ~/.local/state/runbook/${run?.id ?? 'no-run'}.todo.md`
  const faults = causes.reduce((n, k) => n + k.faults.length, 0)
  return { queued, text: `Queued ${queued.length} causes${where} (${queued.join(', ') || 'none'}), covering ${faults} faults${open.length ? `; ${open.length} still open (${open.join(', ')}), not queued again` : ''}.` }
}
