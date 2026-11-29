import { expect, test } from 'bun:test'
import { score, type Line } from '../hooks/score'

const L = (t: string, event: string, x: Record<string, unknown> = {}): Line => ({ t: `2026-11-29T20:${t}Z`, event, step: 1, ...x })
test('a cause-era run: faults per cause count the critic numbers placed; same_as causes count as work', () => {
  const s = score([
    L('00:00', 'run.start', { run: 'r', ask: 'a', steps: [{}, {}] }),
    L('01:00', 'trigger.image', { fired: 'self-critic' }),
    L('02:00', 'critique', { causes: [{ faults: ['a', 'b'], critic: [1] }, { faults: ['c'], critic: [2, 3], same_as: 'q1' }], rejected: [{ n: 4, why: 'no' }], theirs: ['1', '2', '3', '4'], queued: ['q2'], critic: 'seen' }),
    L('04:00', 'trigger.image', { fired: 'self-critic' }),
    L('05:00', 'step.done'), L('05:00', 'run.done'),
  ])
  expect(s).toMatchObject({ ended: 'done', looks: 2, critiques: 1, causes: 2, faults: 6, faultsPerItem: 3, itemsQueued: 1, minutesPerLook: 3, form: 'causes' })
  expect(s.critic).toEqual({ listed: 4, placed: 3, rejected: 1, unseen: 0 })
})
test('older runs: a fault list scores one fault per item; queue-add runs count their adds', () => {
  expect(score([L('00:00', 'run.start'), L('01:00', 'critique', { mine: ['a', 'b'], queued: ['q1', 'q2'] })]).faultsPerItem).toBe(1)
  const q = score([L('00:00', 'run.start'), L('01:00', 'trigger.image'), L('02:00', 'trigger.queue'), L('03:00', 'trigger.queue')])
  expect(q).toMatchObject({ form: 'queue-add', itemsQueued: 2, looks: 1, faultsPerItem: null })
})
