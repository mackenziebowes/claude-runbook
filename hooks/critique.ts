// The critique, as a tool call, and a second critic who isn't the worker.
// Maquette 11-29 13:26: with one `queue add` enough to pass the gate, the critic became a toll gate (9 items over 8
// images: the one fault that justified the edit already chosen). Here the hold lifts on the whole critique, written
// as a list, which this tool queues itself; and a fresh Haiku that sees only the image and the ask lists faults too.
// The faults it found that the worker didn't are queued beside the worker's, and the trace keeps both lists.
import type { EngineInterface } from 'claude-code'
import type { Run } from './steps'
import { queueArgs, type Config } from './config'

type $ = EngineInterface
const SCHEMA = JSON.stringify({ type: 'object', properties: { saw_image: { type: 'boolean', description: 'true only if you read the image and can see it' }, items: { type: 'array', items: { type: 'string' } } }, required: ['saw_image', 'items'] })
export type Critic = { items: string[]; seen: boolean; why: string }

/** Pending critiques by image path: started when the image is seen, read when the worker writes its own. */
const independent = new Map<string, Promise<Critic>>()

export function startIndependent($: $, run: Run, image: string): void {
  if (independent.has(image)) return
  const prompt = `You are a senior art director at a top studio, and you did not make this. Read the image at ${image}. ` +
    `It is the current state of: ${run.ask}. List every reason it is not yet professional quality: each one specific and ` +
    `visible, where it is, and what a professional piece does there instead. No praise, no hedges. If you could not read ` +
    `the image, set saw_image to false and list nothing.`
  // The critic reads the image's folder and nothing else; without --add-dir a headless session is refused the Read and
  // answers with the refusal, which must never be queued as faults (it was, on every run before 11-29 14:17).
  const dir = image.replace(/\/[^/]*$/, '') || '/'
  independent.set(image, $.process.run(['claude', '-p', '--settings', '{"disableAllHooks":true}', '--disable-slash-commands',
    '--model', 'haiku', '--tools', 'Read', '--allowedTools', 'Read', '--add-dir', dir, '--json-schema', SCHEMA,
    '--output-format', 'json', prompt], { timeoutMs: 180_000 })
    .then(r => parseCritic(r.stdout))
    .catch(() => ({ items: [], seen: false, why: 'the critic did not run' })))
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

/** The independent critic's faults the worker's list doesn't cover, judged by a second, text-only Haiku. */
async function missed($: $, mine: string[], theirs: string[]): Promise<string[]> {
  if (!theirs.length) return []
  const r = await $.model.complete({ model: 'haiku', effort: 'low', timeoutMs: 60_000, prompt:
    `List A is one critic's faults in an image; list B is another critic's. Return, as a JSON array of strings and nothing ` +
    `else, the items of B whose fault no item of A names (same place and same problem). Copy them word for word.\n\n` +
    `A:\n${mine.map((x, i) => `${i + 1}. ${x}`).join('\n') || '(none)'}\n\nB:\n${theirs.map((x, i) => `${i + 1}. ${x}`).join('\n')}` })
  if (!r.isAnswered) return theirs
  const m = r.text.match(/\[[\s\S]*\]/)
  try { const xs = JSON.parse(m?.[0] ?? '[]') as unknown; return Array.isArray(xs) ? xs.filter((x): x is string => typeof x === 'string') : theirs } catch { return theirs }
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

export type CritiqueResult = { queued: string[]; theirs: string[]; missed: string[]; text: string; critic: string }

/** Queue the worker's faults, wait for the independent critic, queue what it found that the worker missed. */
export async function critique($: $, c: Config, run: Run | null, mine: string[]): Promise<CritiqueResult> {
  const image = run?.pending.image, agent = c.agent
  const queued: string[] = []
  for (const it of mine) { const q = await queueAdd($, c, run, it, agent); if (q) queued.push(q) }
  const got: Critic = image ? await (independent.get(image) ?? Promise.resolve({ items: [], seen: false, why: 'no critique started for this image' })) : { items: [], seen: false, why: 'no image' }
  const theirs = got.items
  if (image) independent.delete(image)
  const miss = await missed($, mine, theirs)
  const extra: string[] = []
  for (const it of miss) { const q = await queueAdd($, c, run, `${it} (second critic)`, 'critic'); if (q) extra.push(q) }
  const where = c.queue ? '' : ` in ~/.local/state/runbook/${run?.id ?? 'no-run'}.todo.md`
  const text = `Queued your ${queued.length}${where} (${queued.join(', ') || 'none'}).` +
    (got.seen ? ` A second critic listed ${theirs.length} faults; ${miss.length} weren't on your list and are queued as ${extra.join(', ') || 'none (queue add failed)'}:\n${miss.map(x => `- ${x}`).join('\n')}` : ' No second critique for this image.')
  return { queued: [...queued, ...extra], theirs, missed: miss, text, critic: got.seen ? 'seen' : got.why }
}
