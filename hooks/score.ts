// Scoring a run from its trace (/runbook trace, bin/trace.ts): what an evaluator wants to know without reading every
// line. Pure: lines in, numbers out. Each critique generation is read as it was written: one queue add per look
// (before 11-29 13:40), a list of faults (to 14:30), causes with their faults (after).
export type Line = Record<string, unknown> & { t: string; event: string; step: number }
export type Score = {
  run: string; ask: string; steps: number; stepsDone: number; ended: 'done' | 'stopped' | 'open'
  minutes: number; looks: number; critiques: number; itemsQueued: number; faults: number
  faultsPerItem: number | null; causes: number; minutesPerLook: number | null; holds: number; nudges: number
  critic: { listed: number; placed: number; rejected: number; unseen: number }
  form: 'queue-add' | 'fault-list' | 'mixed' | 'causes' | 'none'
}

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const mins = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 60000
const round = (x: number) => Math.round(x * 10) / 10

export function score(lines: Line[]): Score {
  const start = lines.find(l => l.event === 'run.start'), end = lines[lines.length - 1]
  // A look is an image that fired the critic; traces before 11-29 13:40 wrote no `fired` and logged only firing images.
  const looks = lines.filter(l => l.event === 'trigger.image' && (l.fired || !('fired' in l)))
  const crits = lines.filter(l => l.event === 'critique')
  const causes = crits.flatMap(c => arr(c.causes) as { faults?: unknown[]; critic?: unknown[]; same_as?: string }[])
  const form: Score['form'] = crits.length && crits.every(c => Array.isArray(c.causes)) ? 'causes'
    : crits.some(c => Array.isArray(c.causes)) ? 'mixed'
    : crits.length ? 'fault-list' : lines.some(l => l.event === 'trigger.queue' || l.event === 'trigger.queued') ? 'queue-add' : 'none'
  const itemsQueued = form === 'queue-add'
    ? lines.filter(l => l.event === 'trigger.queue' || l.event === 'trigger.queued').length
    : crits.reduce((n, c) => n + arr(c.queued).length, 0)
  // Per critique, as it was written: causes (their faults and the critic's placed numbers) or a plain list.
  const faults = crits.reduce((n, c) => n + (Array.isArray(c.causes)
    ? (c.causes as { faults?: unknown[]; critic?: unknown[] }[]).reduce((m, k) => m + arr(k.faults).length + arr(k.critic).length, 0)
    : arr(c.mine).length), 0)
  // The unit of work: a cause (queued or continuing an open item) where critiques were by cause, else a queued item.
  const units = causes.length + crits.filter(c => !Array.isArray(c.causes)).reduce((n, c) => n + arr(c.mine).length, 0)
  const span = looks.length > 1 ? mins(looks[0]!.t, looks[looks.length - 1]!.t) : 0
  return {
    run: String(start?.run ?? end?.run ?? ''), ask: String(start?.ask ?? ''),
    steps: arr(start?.steps).length, stepsDone: lines.filter(l => l.event === 'step.done').length,
    ended: lines.some(l => l.event === 'run.done') ? 'done' : lines.some(l => l.event === 'run.stop') ? 'stopped' : 'open',
    minutes: start && end ? round(mins(start.t, end.t)) : 0,
    looks: looks.length, critiques: crits.length, itemsQueued, faults, causes: causes.length,
    faultsPerItem: units && form !== 'queue-add' ? round(faults / units) : null,
    minutesPerLook: looks.length > 1 ? round(span / (looks.length - 1)) : null,
    holds: lines.filter(l => l.event === 'trigger.hold').length, nudges: lines.filter(l => l.event === 'nudge').length,
    critic: {
      listed: crits.reduce((n, c) => n + arr(c.theirs).length, 0),
      placed: causes.reduce((n, k) => n + arr(k.critic).length, 0),
      rejected: crits.reduce((n, c) => n + arr(c.rejected).length, 0),
      unseen: crits.filter(c => typeof c.critic === 'string' && c.critic !== 'seen').length,
    },
    form,
  }
}

export function scoreText(s: Score): string {
  const c = s.critic
  return [
    `${s.run}: ${s.ended}, ${s.stepsDone} of ${s.steps} steps in ${s.minutes} min. ${s.ask.slice(0, 80)}`,
    `  looks ${s.looks}, critiques ${s.critiques} (${s.form}), items queued ${s.itemsQueued}, faults ${s.faults}` +
      (s.causes ? ` in ${s.causes} causes` : '') + (s.faultsPerItem !== null ? `, ${s.faultsPerItem} faults per unit of work` : '') + (s.minutesPerLook !== null ? `, ${s.minutesPerLook} min per look` : ''),
    `  second critic: listed ${c.listed}, placed ${c.placed}, rejected ${c.rejected}, unseen looks ${c.unseen}; holds ${s.holds}, nudges ${s.nudges}`,
  ].join('\n')
}

/** Each step's path through the run, one line per step: when it opened, its checks (exit codes, in order), nudges,
 *  and how it ended; a stop's reason in full, since that is what a reader came for. Pure. */
export function timeline(lines: Line[]): string {
  const at = (l: Line) => l.t.slice(11, 16)
  const steps = new Map<number, { open?: string; checks: string[]; nudges: number; end?: string }>()
  const get = (n: number) => steps.get(n) ?? (steps.set(n, { checks: [], nudges: 0 }), steps.get(n)!)
  let stop = ''
  for (const l of lines) {
    const s = get(l.step)
    if (l.event === 'step.open') s.open ??= at(l)
    else if (l.event === 'check') s.checks.push(String(l.exit ?? '?'))
    else if (l.event === 'nudge') s.nudges++
    else if (l.event === 'step.done') s.end = `done ${at(l)}`
    else if (l.event === 'check.escalate') s.end = `escalated ${at(l)}`
    else if (l.event === 'run.stop') { s.end = `stopped ${at(l)}`; stop = String(l.why ?? '') }
  }
  const rows = [...steps].filter(([, s]) => s.open).sort(([a], [b]) => a - b).map(([n, s]) =>
    `  ${n}. opened ${s.open}, checks [${s.checks.join(' ')}]${s.nudges ? `, ${s.nudges} nudge${s.nudges > 1 ? 's' : ''}` : ''}, ${s.end ?? 'open'}`)
  return [...rows, ...(stop ? ['  why it stopped: ' + stop] : [])].join('\n')
}
