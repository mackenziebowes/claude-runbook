// Triggers: skills that fire on events in the work, not at a step (Mackenzie 2026-11-29 12:35). A runbook folder
// may hold triggers.toml:
//   [[trigger]]
//   on = "image"          # the agent saw an image of its work
//   skill = "self-critic"
//   then = "queue-add"    # after the skill, writes wait until its items are queued
//   from_step = 4         # active from this step on (default 1)
//   [[trigger]]
//   on = "edit"           # a new queue item begins (the critic's items are queued, or queue start/release)
//   skill = "the-ladder"
// The gate below is the whole state machine, pure, so every transition is tested (triggers.test.ts).

export type Trigger = { on: 'image' | 'edit'; skill: string; then?: 'queue-add'; fromStep: number }
/** What the agent still owes: the skill to call after an image, the queue adds after it, the ladder before writing. */
export type Pending = { critic?: string; queue?: boolean; ladder?: string; seen?: string }
export type GateEvent =
  | { kind: 'image'; hash?: string }         // an image of the work was seen (hash: its content, when known)
  | { kind: 'no-new-items' }                // the critique found nothing not already queued (runbook_no_new_items)
  | { kind: 'skill'; name: string }          // a Skill call succeeded
  | { kind: 'queued' }                       // `queue add` succeeded (printed a q-number)
  | { kind: 'next-item' }                    // `queue start` or `queue release` succeeded
  | { kind: 'call'; tool: string; writes: boolean } // a tool is about to run
export type Decision = { allow: true } | { allow: false; reason: string }
export type GateResult = { pending: Pending; decision: Decision; fired?: string }

export function parseTriggers(text: string): Trigger[] {
  const out: Trigger[] = []
  let cur: Record<string, string> | null = null
  const flush = () => {
    if (cur && (cur.on === 'image' || cur.on === 'edit') && cur.skill)
      out.push({ on: cur.on, skill: cur.skill, then: cur.then === 'queue-add' ? 'queue-add' : undefined, fromStep: Math.max(1, Number(cur.from_step ?? 1) || 1) })
    cur = null
  }
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim()
    if (!line) continue
    if (line === '[[trigger]]') { flush(); cur = {}; continue }
    const kv = line.match(/^(\w+)\s*=\s*"?([^"]*)"?$/)
    if (kv && cur) cur[kv[1]!] = kv[2]!.trim()
  }
  flush()
  return out
}

export const IMAGE = /\.(png|jpe?g|webp|gif)$/i
export const EDIT_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit'])
export const skillMatches = (called: string, want: string) => called === want || called.endsWith(`:${want}`)

/** True when a shell command writes files: a redirect into a file, sed -i, tee, cp, mv, rm, an inline script… */
export function bashWrites(cmd: string): boolean {
  // Quoted text can't write (a `queue add "fix the > arrow"` must stay allowed), and output thrown away isn't a write.
  const c = cmd.replace(/'[^']*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\d?>>?\s*\/dev\/null/g, '').replace(/\d?>&\d/g, '')
  return /(^|[^<>\d&])>>?\s*[^\s&|]/.test(c) ||
    /\b(sed|perl)\s+(-\w*\s+)*-\w*i\b|\btee\b|\bcp\b|\bmv\b|\brm\b|\bdd\b|\btruncate\b|\bpatch\b|\bln\b/.test(c) ||
    /\b(python3?|node|bun|deno|ruby)\s+(-\w+\s+)*-(c|e)\b/.test(c)
}

const active = (ts: Trigger[], on: Trigger['on'], step: number) => ts.find(t => t.on === on && step >= t.fromStep)

export function gate(triggers: Trigger[], step: number, p: Pending, ev: GateEvent): GateResult {
  const allow: Decision = { allow: true }
  switch (ev.kind) {
    case 'image': {
      const t = active(triggers, 'image', step)
      if (!t || (ev.hash && ev.hash === p.seen)) return { pending: p, decision: allow }   // the same picture again isn't new work to critique
      return { pending: { ...p, critic: t.skill, seen: ev.hash ?? p.seen }, decision: allow, fired: t.skill }
    }
    case 'no-new-items':
      return { pending: { ...p, queue: false }, decision: allow }
    case 'skill': {
      if (p.critic && skillMatches(ev.name, p.critic)) {
        const t = triggers.find(t => t.on === 'image' && t.skill === p.critic)
        return { pending: { ...p, critic: undefined, queue: t?.then === 'queue-add' ? true : p.queue }, decision: allow }
      }
      if (p.ladder && skillMatches(ev.name, p.ladder)) return { pending: { ...p, ladder: undefined }, decision: allow }
      return { pending: p, decision: allow }
    }
    case 'queued': {
      if (!p.queue) return { pending: p, decision: allow }
      const t = active(triggers, 'edit', step)
      return { pending: { ...p, queue: false, ladder: t ? t.skill : p.ladder }, decision: allow, fired: t?.skill }
    }
    case 'next-item': {
      const t = active(triggers, 'edit', step)
      return t ? { pending: { ...p, ladder: t.skill }, decision: allow, fired: t.skill } : { pending: p, decision: allow }
    }
    case 'call': {
      if (ev.tool === 'Skill' || ev.tool.startsWith('mcp__runbook__')) return { pending: p, decision: allow }
      if (p.critic) return { pending: p, decision: { allow: false, reason: `Runbook trigger: you looked at an image of your work. Call the Skill \`runbook:${p.critic}\` first, then go on.` } }
      if (!ev.writes) return { pending: p, decision: allow }
      if (p.queue) return { pending: p, decision: { allow: false, reason: 'Runbook trigger: put each of the critic\'s items in your queue first (`queue add "<the fix>" --from <you>`, one per item), then change the work.' } }
      if (p.ladder) return { pending: p, decision: { allow: false, reason: `Runbook trigger: a new item starts here. Call the Skill \`runbook:${p.ladder}\` on the problem this item solves, then change the work.` } }
      return { pending: p, decision: allow }
    }
  }
}
