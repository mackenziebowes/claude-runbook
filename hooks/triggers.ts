// Triggers: skills that fire on events in the work, not at a step (Mackenzie 2026-11-29 12:35). A runbook folder
// may hold triggers.toml:
//   [[trigger]]
//   on = "image"          # the agent saw an image of its work
//   skill = "self-critic"
//   then = "critique"     # after the skill, writes wait for the full critique (runbook_critique)
//   from_step = 4         # active from this step on (default 1)
//   match = "looks/*.png" # only images whose path ends with this glob: the looks that judge the work
//   [[trigger]]
//   on = "edit"           # a new queue item begins (a critique queued items, or queue start/release)
//   skill = "the-ladder"
//   [[trigger]]
//   on = "unfixed"        # a critique says an item worked on since the last look still isn't fixed
//   skill = "dig-apc"     # owed before the next write: find the false belief, don't push harder on it
// The gate below is the whole state machine, pure, so every transition is tested (triggers.test.ts).

export type Trigger = { on: 'image' | 'edit' | 'unfixed'; skill: string; then?: 'critique'; fromStep: number; match?: string }
/** What the agent still owes: the skill to call after an image, the written critique after it, the ladder before writing.
 *  seen: the last image's hash; image: its path, for the independent critic. */
export type Pending = { critic?: string; critique?: boolean; dig?: string; ladder?: string; seen?: string; image?: string }
export type GateEvent =
  | { kind: 'image'; hash?: string; path?: string } // an image of the work was seen (hash: its content, when known)
  | { kind: 'skill'; name: string }          // a Skill call succeeded
  | { kind: 'critiqued'; queued: number; unfixed?: number }   // runbook_critique took the whole critique and queued its causes; unfixed: items it says are still broken
  | { kind: 'next-item' }                    // `queue start` succeeded: work on an item begins
  | { kind: 'call'; tool: string; writes: boolean } // a tool is about to run
export type Decision = { allow: true } | { allow: false; reason: string }
export type GateResult = { pending: Pending; decision: Decision; fired?: string }

export function parseTriggers(text: string): Trigger[] {
  const out: Trigger[] = []
  let cur: Record<string, string> | null = null
  const flush = () => {
    if (cur && (cur.on === 'image' || cur.on === 'edit' || cur.on === 'unfixed') && cur.skill)
      out.push({ on: cur.on, skill: cur.skill, then: cur.then === 'critique' ? 'critique' : undefined, fromStep: Math.max(1, Number(cur.from_step ?? 1) || 1), ...(cur.match ? { match: cur.match } : {}) })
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

/** True when the path ends with the glob (* within a folder, ** across folders). No glob matches every path. */
export function matches(glob: string | undefined, path: string | undefined): boolean {
  if (!glob) return true
  if (!path) return false
  const re = glob.split('**').map(part => part.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*')
  return new RegExp(`(^|/)${re}$`).test(path)
}

export function gate(triggers: Trigger[], step: number, p: Pending, ev: GateEvent): GateResult {
  const allow: Decision = { allow: true }
  switch (ev.kind) {
    case 'image': {
      // The first matching image trigger is the critic; any other matching one (Diorama's ladder once per look) is
      // owed after the critique, before the next write.
      const ts = triggers.filter(t => t.on === 'image' && step >= t.fromStep && matches(t.match, ev.path))
      const t = ts[0]
      if (!t || (ev.hash && ev.hash === p.seen)) return { pending: p, decision: allow }   // the same picture again isn't new work to critique
      const also = ts[1]
      return { pending: { ...p, critic: t.skill, seen: ev.hash ?? p.seen, image: ev.path ?? p.image, ...(also ? { ladder: also.skill } : {}) }, decision: allow, fired: t.skill }
    }
    case 'skill': {
      if (p.critic && skillMatches(ev.name, p.critic)) {
        const t = triggers.find(t => t.on === 'image' && t.skill === p.critic)
        return { pending: { ...p, critic: undefined, critique: t?.then === 'critique' ? true : p.critique }, decision: allow }
      }
      if (p.dig && skillMatches(ev.name, p.dig)) return { pending: { ...p, dig: undefined }, decision: allow }
      if (p.ladder && skillMatches(ev.name, p.ladder)) return { pending: { ...p, ladder: undefined }, decision: allow }
      return { pending: p, decision: allow }
    }
    case 'critiqued': {
      if (!p.critique) return { pending: p, decision: allow }
      const t = ev.queued > 0 ? active(triggers, 'edit', step) : undefined
      const d = (ev.unfixed ?? 0) > 0 ? active(triggers, 'unfixed', step) : undefined
      return { pending: { ...p, critique: false, ladder: t ? t.skill : p.ladder, ...(d ? { dig: d.skill } : {}) }, decision: allow, fired: d?.skill ?? t?.skill }
    }
    case 'next-item': {
      const t = active(triggers, 'edit', step)
      return t ? { pending: { ...p, ladder: t.skill }, decision: allow, fired: t.skill } : { pending: p, decision: allow }
    }
    case 'call': {
      if (ev.tool === 'Skill' || ev.tool.startsWith('mcp__runbook__')) return { pending: p, decision: allow }
      if (p.critic) return { pending: p, decision: { allow: false, reason: `Runbook trigger: you looked at an image of your work. Call the Skill \`runbook:${p.critic}\` first, then go on.` } }
      if (!ev.writes) return { pending: p, decision: allow }
      if (p.critique) return { pending: p, decision: { allow: false, reason: 'Runbook trigger: write the whole critique first, with runbook_critique, grouped by cause, and place or reject every fault on the second critic\'s list. It queues one item per cause; then change the work.' } }
      if (p.dig) return { pending: p, decision: { allow: false, reason: `Runbook trigger: you looked, and something you worked on isn't fixed. Trying harder on the same belief fails again: call the Skill \`${p.dig}\` (find the belief that is false, test it, start again from the true one), then change the work.` } }
      if (p.ladder) return { pending: p, decision: { allow: false, reason: `Runbook trigger: a new item starts here. Call the Skill \`runbook:${p.ladder}\` on the problem this item solves, then change the work.` } }
      return { pending: p, decision: allow }
    }
  }
}
