// Triggers: skills that fire on events in the work, not at a step. A runbook folder may hold triggers.toml:
//   [[trigger]]
//   on = "image"          # the agent read an image (.png .jpg .jpeg .webp .gif)
//   skill = "self-critic"
//   then = "queue-add"    # after the skill, the next edit waits for a `queue add`
//   from_step = 4         # active from this step on (default 1)
//
//   [[trigger]]
//   on = "edit"           # the first Edit/Write after a queue item is added or started
//   skill = "the-ladder"
// Each trigger holds the agent's next action until it calls the skill: that is what makes the queue the recursion
// (critique fills it, every item gets its ladder, every render opens new critique). Mackenzie 2026-11-29 12:35.

export type Trigger = { on: 'image' | 'edit'; skill: string; then?: 'queue-add'; fromStep: number }
export type Pending = { critic?: string; queue?: boolean; ladder?: string }

export function parseTriggers(text: string): Trigger[] {
  const out: Trigger[] = []
  let cur: Record<string, string> | null = null
  const flush = () => {
    if (!cur) return
    if ((cur.on === 'image' || cur.on === 'edit') && cur.skill)
      out.push({ on: cur.on, skill: cur.skill, then: cur.then === 'queue-add' ? 'queue-add' : undefined, fromStep: Number(cur.from_step ?? 1) || 1 })
    cur = null
  }
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim()
    if (!line) continue
    if (line === '[[trigger]]') { flush(); cur = {}; continue }
    const kv = line.match(/^(\w+)\s*=\s*"?([^"]*)"?$/)
    if (kv && cur) cur[kv[1]] = kv[2].trim()
  }
  flush()
  return out
}

export const IMAGE = /\.(png|jpe?g|webp|gif)$/i
export const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit'])
export const skillMatches = (called: string, want: string) => called === want || called.endsWith(`:${want}`)
