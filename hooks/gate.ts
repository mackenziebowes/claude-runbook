// The trigger hooks: the gate (triggers.ts) decides before a tool runs and learns what happened after it, and
// runbook_critique takes the whole critique (critique.ts). Registered from register.ts.
import type { On } from 'claude-code'
import { gate, bashWrites, EDIT_TOOLS, IMAGE, type GateEvent } from './triggers'
import { load, change, trace, cfg, mayHaveRun } from './run'
import { imagesIn } from './images'
import type { Run } from './steps'
import { startIndependent, critique, secondOpinion, opinionText, unplaced, type Cause, type Rejected } from './critique'

const CRITIQUE = 'mcp__runbook__runbook_critique'
type Input = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')

export function registerGate(on: On): void {
  on('tool.run', { tool: CRITIQUE }, async ($, e) => {
    const input = e as Input
    const causes: Cause[] = (Array.isArray(input.causes) ? input.causes : []).flatMap((k: unknown) => {
      const o = k as Input, same = str(o.same_as).trim(), faults = Array.isArray(o.faults) ? o.faults.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []
      const critic = Array.isArray(o.critic) ? o.critic.filter((x): x is number => typeof x === 'number') : []
      return str(o.cause).trim() ? [{ cause: str(o.cause).trim(), faults, critic, ...(same ? { same_as: same } : {}) }] : []
    })
    const unfixed = (Array.isArray(input.unfixed) ? input.unfixed : []).filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    const rejected: Rejected[] = (Array.isArray(input.rejected) ? input.rejected : []).map((k: unknown) => ({ n: Number((k as Input).n), why: str((k as Input).why) }))
    const run = await load($)
    // optional in the schema; a runbook with an "unfixed" trigger needs it on every critique (Harbor 17:20)
    if (run?.triggers.some(t => t.on === 'unfixed') && !Array.isArray(input.unfixed))
      return { result: 'This runbook digs when a fix didn\'t hold: add `unfixed`, every item you changed the work for since the last look that this look shows is still not fixed ([] when each held), then call runbook_critique again.', isError: true }
    const theirs = await secondOpinion($, run, run?.pending.image, run?.pending.seen)
    const gap = unplaced(theirs.seen ? theirs.items.length : 0, causes, rejected)
    if (gap) return { result: `${gap}\n\n${opinionText(theirs)}`, isError: true }
    const res = await critique($, await cfg($), run, causes)
    return change($, async cur => {
      if (!cur) return { run: undefined, out: { result: res.text } }
      const g = gate(cur.triggers, cur.at + 1, cur.pending, { kind: 'critiqued', queued: res.queued.length, unfixed: unfixed.length })
      cur.pending = g.pending
      await trace($, cur, { event: 'critique', image: run?.pending.image, causes, rejected, rechecked: str(input.rechecked), unfixed, theirs: theirs.items, critic: theirs.seen ? 'seen' : theirs.why, queued: res.queued, fired: g.fired })
      const ladder = g.pending.dig ? `\n\nNot fixed: ${unfixed.join('; ')}. Before you change the work, call the Skill \`${g.pending.dig}\`: the belief behind that fix is false.` : g.fired ? `\n\nBefore you change the work for the top cause, call the Skill \`runbook:${g.fired}\` on it. Fix several causes per look where you can, then look again.` : ''
      return { run: cur, out: { result: res.text + ladder } }
    })
  })

  // The trigger gate: the machine (triggers.ts) decides before a tool runs, and learns what happened after it.
  on('tool.call', async ($, e, next) => {
    if ((e as Input).agentId !== undefined) return next(e)
    if (!mayHaveRun()) return next(e)
    const run0 = await load($)
    if (!run0?.triggers.length) return next(e)
    const input = e as Input, tool = str(input.tool), cmd = str(input.command)
    const writes = EDIT_TOOLS.has(tool) || (tool === 'Bash' && bashWrites(cmd))
    const before = await change($, async run => {
      if (!run) return { run: undefined, out: null }
      const g = gate(run.triggers, run.at + 1, run.pending, { kind: 'call', tool, writes })
      if (!g.decision.allow) await trace($, run, { event: 'trigger.hold', tool, reason: g.decision.reason })
      return { run: undefined, out: g.decision.allow ? null : g.decision.reason }
    })
    if (before) {
      // While the critique is owed, the hold carries the second critic's list, so it's in front of the worker whatever
      // else arrived (a Skill result's extra context didn't reach Maquette, 11-29 14:43).
      const run = await load($), p = run?.pending
      return { deny: p?.critique ? `${before}\n\n${opinionText(await secondOpinion($, run, p.image, p.seen))}` : before }
    }
    const r = await next(e)
    if (r.deny !== undefined) return r
    const events: GateEvent[] = []
    if (tool === 'Skill') events.push({ kind: 'skill', name: str(input.skill) })
    if (tool === 'Read' && IMAGE.test(str(input.file_path))) {
      const h = await $.process.run(['sha256sum', str(input.file_path)])
      events.push({ kind: 'image', hash: h.exitCode === 0 ? h.stdout.split(' ')[0] : undefined, path: str(input.file_path) })
    }
    else if (tool !== 'Read') for (const hash of imagesIn(r.result)) events.push({ kind: 'image', hash })
    if (tool === 'Bash') {
      if (/\bqueue\s+start\b/.test(cmd) && !(r as Input).isError) events.push({ kind: 'next-item' })
    }
    if (!events.length) return r
    const { say: notes, asked } = await change($, async run => {
      const say: string[] = []
      let asked: Run | null = null
      if (!run) return { run: undefined, out: { say, asked } }
      for (const ev of events) {
        const owedCritic = run.pending.critic
        const g = gate(run.triggers, run.at + 1, run.pending, ev)
        run.pending = g.pending
        if (ev.kind === 'skill' && owedCritic && !g.pending.critic && g.pending.critique) asked = { ...run }
        await trace($, run, { event: `trigger.${ev.kind}`, tool, fired: g.fired, pending: g.pending })
        if (ev.kind === 'image' && g.fired) {
          if (ev.path) startIndependent($, run, ev.path, ev.hash ?? '')
          say.push(`Runbook trigger: you just looked at an image of your work. Call the Skill \`runbook:${g.fired}\` now, before anything else.`)
        }
        if (ev.kind === 'next-item' && g.fired) say.push(`Runbook trigger: before you change the work for this cause, call the Skill \`runbook:${g.fired}\` on it.`)
      }
      return { run, out: { say, asked } }
    })
    // Waited for outside the lock: every other tool call's hook queues on it, and that queueing is their own time.
    if (asked) notes.unshift(opinionText(await secondOpinion($, asked, asked.pending.image, asked.pending.seen)))
    return notes.length ? { ...r, context: [...(r.context ?? []), ...notes] } : r
  })

}
