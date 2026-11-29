import { expect, test } from 'bun:test'
import { gate, parseTriggers, bashWrites, type GateEvent, type Pending, type Trigger } from '../hooks/triggers'

const T: Trigger[] = parseTriggers(`
[[trigger]]
on = "image"
skill = "self-critic"
then = "queue-add"
from_step = 2
[[trigger]]
on = "edit"   # comment
skill = "the-ladder"
`)
const owed = (p: Pending) => !!(p.critic || p.queue || p.ladder)
const call = (tool: string, writes = false): GateEvent => ({ kind: 'call', tool, writes })
const run = (step: number, evs: GateEvent[], p: Pending = {}) => evs.reduce((s, ev) => gate(T, step, s, ev).pending, p)

test('parseTriggers reads both triggers, comments and defaults', () => {
  expect(T).toEqual([
    { on: 'image', skill: 'self-critic', then: 'queue-add', fromStep: 2 },
    { on: 'edit', skill: 'the-ladder', then: undefined, fromStep: 1 },
  ])
  expect(parseTriggers('[[trigger]]\non = "bogus"\nskill = "x"')).toEqual([])
})
test('the whole loop: image, critic, queue, ladder, then writes are allowed', () => {
  let p = run(2, [{ kind: 'image' }])
  expect(p.critic).toBe('self-critic')
  expect(gate(T, 2, p, call('Bash')).decision.allow).toBe(false)
  p = run(2, [{ kind: 'skill', name: 'runbook:self-critic' }], p)
  expect(p).toEqual({ critic: undefined, queue: true })
  expect(gate(T, 2, p, call('Edit', true)).decision.allow).toBe(false)
  expect(gate(T, 2, p, call('Bash', false)).decision.allow).toBe(true)
  p = run(2, [{ kind: 'queued' }], p)
  expect(p.ladder).toBe('the-ladder')
  expect(gate(T, 2, p, call('Write', true)).decision.allow).toBe(false)
  p = run(2, [{ kind: 'skill', name: 'runbook:the-ladder' }], p)
  expect(owed(p)).toBe(false)
  expect(gate(T, 2, p, call('Write', true)).decision.allow).toBe(true)
})
test('a trigger before its from_step does nothing', () => {
  expect(run(1, [{ kind: 'image' }])).toEqual({})
})
test('each new item (queue start/release) owes its own ladder', () => {
  const p = run(2, [{ kind: 'next-item' }])
  expect(p.ladder).toBe('the-ladder')
  expect(gate(T, 2, p, call('Edit', true)).decision.allow).toBe(false)
})
test('the wrong skill clears nothing; Skill and runbook tools are always allowed', () => {
  const p = run(2, [{ kind: 'image' }, { kind: 'skill', name: 'other' }])
  expect(p.critic).toBe('self-critic')
  expect(gate(T, 2, p, call('Skill')).decision.allow).toBe(true)
  expect(gate(T, 2, p, call('mcp__runbook__runbook_stop')).decision.allow).toBe(true)
})
test('bashWrites: real writes yes; quoted text, reads and thrown-away output no', () => {
  for (const c of ['echo x > f', 'cat a >> b', 'sed -i s/a/b/ f', 'cp a b', 'mv a b', 'rm f', 'tee f', "python3 -c 'open(1)'", 'cat > f <<E\nx\nE'])
    expect([c, bashWrites(c)]).toEqual([c, true])
  for (const c of ['queue add "fix the > arrow" --from me', 'ls 2>/dev/null', 'grep a b >/dev/null 2>&1', 'cat f', 'magick a.png info:', "echo 'a > b'"])
    expect([c, bashWrites(c)]).toEqual([c, false])
})

test('the same picture again does not re-arm the critic; a new one does', () => {
  let p = run(2, [{ kind: 'image', hash: 'a' }, { kind: 'skill', name: 'runbook:self-critic' }, { kind: 'queued' }, { kind: 'skill', name: 'runbook:the-ladder' }])
  expect(run(2, [{ kind: 'image', hash: 'a' }], p).critic).toBeUndefined()
  expect(run(2, [{ kind: 'image', hash: 'b' }], p).critic).toBe('self-critic')
})
test('a critique with nothing new clears the queue hold without arming a ladder', () => {
  const p = run(2, [{ kind: 'image' }, { kind: 'skill', name: 'runbook:self-critic' }, { kind: 'no-new-items' }])
  expect(p.queue).toBe(false)
  expect(p.ladder).toBeUndefined()
})

// Property: over random event orders, (1) while anything is owed, no write is allowed; (2) from every state
// reached, the allowed moves alone (call the owed skill, queue add) always reach nothing owed: no deadlock.
test('random event orders: owed means no writes, and there is always a way out', () => {
  const pick = <X>(xs: X[], r: () => number) => xs[Math.floor(r() * xs.length)]!
  let seed = 42
  const r = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
  const evs: GateEvent[] = [{ kind: 'image' }, { kind: 'image', hash: 'x' }, { kind: 'no-new-items' }, { kind: 'queued' }, { kind: 'next-item' }, { kind: 'skill', name: 'runbook:self-critic' },
    { kind: 'skill', name: 'runbook:the-ladder' }, { kind: 'skill', name: 'nope' }]
  for (let i = 0; i < 5000; i++) {
    let p: Pending = {}
    const step = 1 + Math.floor(r() * 3)
    for (let j = 0; j < 12; j++) {
      p = gate(T, step, p, pick(evs, r)).pending
      if (owed(p)) expect(gate(T, step, p, call(pick(['Edit', 'Write', 'Bash'], r), true)).decision.allow).toBe(false)
      let q = p
      for (let k = 0; k < 4 && owed(q); k++) {
        const ev: GateEvent = q.critic ? { kind: 'skill', name: `runbook:${q.critic}` } : q.queue ? { kind: 'queued' } : { kind: 'skill', name: `runbook:${q.ladder}` }
        expect(gate(T, step, q, call(ev.kind === 'queued' ? 'Bash' : 'Skill')).decision.allow).toBe(true)
        q = gate(T, step, q, ev).pending
      }
      expect(owed(q)).toBe(false)
    }
  }
})
