// The trigger hooks: the gate (triggers.ts) decides before a tool runs and learns what happened after it, and
// runbook_critique takes the whole critique (critique.ts). Registered from register.ts.
import type { On } from 'claude-code'
import { gate, bashWrites, EDIT_TOOLS, IMAGE, type GateEvent } from './triggers'
import { load, change, trace } from './run'
import { startIndependent, critique } from './critique'

const CRITIQUE = 'mcp__runbook__runbook_critique'
type Input = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')

export function registerGate(on: On): void {
  on('tool.run', { tool: CRITIQUE }, async ($, e) => {
    const input = e as Input
    const faults = Array.isArray(input.faults) ? input.faults.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []
    const run = await load($)
    const agent = str(await $.env.get('AGENT_BROWSER_SESSION')) || 'agent'
    const res = await critique($, run?.pending.image, faults, agent)
    return change($, async cur => {
      if (!cur) return { run: undefined, out: { result: res.text } }
      const g = gate(cur.triggers, cur.at + 1, cur.pending, { kind: 'critiqued', queued: res.queued.length })
      cur.pending = g.pending
      await trace($, cur, { event: 'critique', image: run?.pending.image, mine: faults, rechecked: str(input.rechecked), theirs: res.theirs, missed: res.missed, queued: res.queued, fired: g.fired })
      const ladder = g.fired ? `\n\nBefore you change the work for the top item, call the Skill \`runbook:${g.fired}\` on the problem it solves.` : ''
      return { run: cur, out: { result: res.text + ladder } }
    })
  })

  // The trigger gate: the machine (triggers.ts) decides before a tool runs, and learns what happened after it.
  on('tool.call', async ($, e, next) => {
    if ((e as Input).agentId !== undefined) return next(e)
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
    if (before) return { deny: before }
    const r = await next(e)
    if (r.deny !== undefined) return r
    const events: GateEvent[] = []
    if (tool === 'Skill') events.push({ kind: 'skill', name: str(input.skill) })
    if (tool === 'Read' && IMAGE.test(str(input.file_path))) {
      const h = await $.process.run(['sha256sum', str(input.file_path)])
      events.push({ kind: 'image', hash: h.exitCode === 0 ? h.stdout.split(' ')[0] : undefined, path: str(input.file_path) })
    }
    else if (tool !== 'Read' && JSON.stringify(r.result ?? '').includes('"type":"image"')) events.push({ kind: 'image' })
    if (tool === 'Bash') {
      if (/\bqueue\s+(start|release)\b/.test(cmd) && !(r as Input).isError) events.push({ kind: 'next-item' })
    }
    if (!events.length) return r
    const notes = await change($, async run => {
      if (!run) return { run: undefined, out: [] as string[] }
      const say: string[] = []
      for (const ev of events) {
        const g = gate(run.triggers, run.at + 1, run.pending, ev)
        run.pending = g.pending
        await trace($, run, { event: `trigger.${ev.kind}`, tool, fired: g.fired, pending: g.pending })
        if (ev.kind === 'image' && g.fired) {
          if (ev.path) startIndependent($, run, ev.path)
          say.push(`Runbook trigger: you just looked at an image of your work. Call the Skill \`runbook:${g.fired}\` now, before anything else.`)
        }
        if (ev.kind === 'next-item' && g.fired) say.push(`Runbook trigger: before you change the work for this item, call the Skill \`runbook:${g.fired}\` on the problem it solves.`)
      }
      return { run, out: say }
    })
    return notes.length ? { ...r, context: [...(r.context ?? []), ...notes] } : r
  })

}
