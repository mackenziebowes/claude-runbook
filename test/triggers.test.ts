import { expect, test } from 'bun:test'
import { gate, parseTriggers, bashWrites, matches, type GateEvent, type Pending, type Trigger } from '../hooks/triggers'

const T: Trigger[] = parseTriggers(`
[[trigger]]
on = "image"
skill = "self-critic"
then = "critique"
from_step = 2
[[trigger]]
on = "edit"   # comment
skill = "the-ladder"
`)
const owed = (p: Pending) => !!(p.critic || p.critique || p.ladder)
const call = (tool: string, writes = false): GateEvent => ({ kind: 'call', tool, writes })
const run = (step: number, evs: GateEvent[], p: Pending = {}) => evs.reduce((s, ev) => gate(T, step, s, ev).pending, p)

test('parseTriggers reads both triggers, comments and defaults', () => {
  expect(T).toEqual([
    { on: 'image', skill: 'self-critic', then: 'critique', fromStep: 2 },
    { on: 'edit', skill: 'the-ladder', then: undefined, fromStep: 1 },
  ])
  expect(parseTriggers('[[trigger]]\non = "bogus"\nskill = "x"')).toEqual([])
})
test('the whole loop: image, critic, queue, ladder, then writes are allowed', () => {
  let p = run(2, [{ kind: 'image' }])
  expect(p.critic).toBe('self-critic')
  expect(gate(T, 2, p, call('Bash')).decision.allow).toBe(false)
  p = run(2, [{ kind: 'skill', name: 'runbook:self-critic' }], p)
  expect(p).toMatchObject({ critic: undefined, critique: true })
  expect(gate(T, 2, p, call('Edit', true)).decision.allow).toBe(false)
  expect(gate(T, 2, p, call('Bash', false)).decision.allow).toBe(true)
  p = run(2, [{ kind: 'critiqued', queued: 2 }], p)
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
  let p = run(2, [{ kind: 'image', hash: 'a' }, { kind: 'skill', name: 'runbook:self-critic' }, { kind: 'critiqued', queued: 2 }, { kind: 'skill', name: 'runbook:the-ladder' }])
  expect(run(2, [{ kind: 'image', hash: 'a' }], p).critic).toBeUndefined()
  expect(run(2, [{ kind: 'image', hash: 'b' }], p).critic).toBe('self-critic')
})
test('a critique that queued nothing clears the hold without arming a ladder', () => {
  const p = run(2, [{ kind: 'image' }, { kind: 'skill', name: 'runbook:self-critic' }, { kind: 'critiqued', queued: 0 }])
  expect(p.critique).toBe(false)
  expect(p.ladder).toBeUndefined()
})
test('a queue add in Bash is not a critique: only the critique lifts the hold', () => {
  const p = run(2, [{ kind: 'image' }, { kind: 'skill', name: 'runbook:self-critic' }, { kind: 'next-item' }])
  expect(p.critique).toBe(true)
  expect(gate(T, 2, p, call('Edit', true)).decision.allow).toBe(false)
})

// Every reachable state, not a sample: breadth-first from nothing owed, over every event at every step, checking on
// each state that (1) while anything is owed no write is allowed, and (2) the allowed moves alone clear it.
const T2: Trigger[] = parseTriggers('[[trigger]]\non = "image"\nskill = "self-critic"\nthen = "critique"\n[[trigger]]\non = "image"\nskill = "the-ladder"\n')
test('two image triggers: critic first, then the critique, then the second skill before a write', () => {
  let p = gate(T2, 1, {}, { kind: 'image', path: '/a.png', hash: 'h' }).pending
  expect(p).toMatchObject({ critic: 'self-critic', ladder: 'the-ladder' })
  p = gate(T2, 1, p, { kind: 'skill', name: 'runbook:self-critic' }).pending
  expect(gate(T2, 1, p, call('Edit', true)).decision).toMatchObject({ allow: false })
  p = gate(T2, 1, p, { kind: 'critiqued', queued: 2 }).pending
  expect(p.ladder).toBe('the-ladder')
  expect(gate(T2, 1, p, call('Edit', true)).decision.allow).toBe(false)
  p = gate(T2, 1, p, { kind: 'skill', name: 'runbook:the-ladder' }).pending
  expect(gate(T2, 1, p, call('Edit', true)).decision.allow).toBe(true)
})

test('every reachable state: owed means no writes, and there is always a way out', () => {
  const evs: GateEvent[] = [{ kind: 'image' }, { kind: 'image', hash: 'a' }, { kind: 'image', hash: 'b' }, { kind: 'critiqued', queued: 2 },
    { kind: 'next-item' }, { kind: 'critiqued', queued: 0 }, { kind: 'skill', name: 'runbook:self-critic' }, { kind: 'skill', name: 'runbook:the-ladder' }, { kind: 'skill', name: 'nope' }]
  const writes = ['Edit', 'Write', 'Bash']
  let states = 0
  for (const TT of [T, T2]) for (const step of [1, 2, 3]) {
    const seen = new Set<string>(), todo: Pending[] = [{}]
    while (todo.length) {
      const p = todo.pop()!
      const k = JSON.stringify(p, Object.keys(p).sort())
      if (seen.has(k)) continue
      seen.add(k); states++
      if (owed(p)) for (const w of writes) if (gate(TT, step, p, call(w, true)).decision.allow) throw new Error(`write allowed while owed: ${k} ${w}`)
      let q = p
      for (let n = 0; n < 3 && owed(q); n++) {
        const ev: GateEvent = q.critic ? { kind: 'skill', name: `runbook:${q.critic}` } : q.critique ? { kind: 'critiqued', queued: 1 } : { kind: 'skill', name: `runbook:${q.ladder}` }
        if (!gate(TT, step, q, call(ev.kind === 'critiqued' ? 'mcp__runbook__runbook_critique' : 'Skill')).decision.allow) throw new Error(`way out refused: ${k}`)
        q = gate(TT, step, q, ev).pending
      }
      if (owed(q)) throw new Error(`stuck: ${k}`)
      for (const ev of evs) todo.push(gate(TT, step, p, ev).pending)
    }
  }
  expect(states).toBeGreaterThan(0)
  console.log(`gate: ${states} reachable states checked across steps 1-3, two trigger sets`)
})

test('match: only looks whose path ends with the glob fire the critic', () => {
  const L = parseTriggers('[[trigger]]\non = "image"\nskill = "self-critic"\nthen = "critique"\nmatch = "looks/*.png"\n')
  expect(L[0]!.match).toBe('looks/*.png')
  expect(gate(L, 1, {}, { kind: 'image', path: '/w/hair/looks/r3.png' }).fired).toBe('self-critic')
  expect(gate(L, 1, {}, { kind: 'image', path: '/w/hair/debug/r3.png' }).fired).toBeUndefined()
  expect(gate(L, 1, {}, { kind: 'image', path: '/w/hair/looks/a/r3.png' }).fired).toBeUndefined()
  expect(gate(L, 1, {}, { kind: 'image' }).fired).toBeUndefined()
})
test('matches: ** crosses folders, no glob matches all', () => {
  expect(matches('looks/**/*.png', '/w/looks/a/b.png')).toBe(true)
  expect(matches(undefined, '/anything.jpg')).toBe(true)
  expect(matches('*.png', '/w/x.jpg')).toBe(false)
})

// A look shows that something worked on isn't fixed: dig for the false belief before the next edit (Mackenzie
// 2026-11-29 17:03: "as soon as you try to fix something, look, realize it's not fixed, you gotta do dig apc immediately")
const TD: Trigger[] = parseTriggers(`
[[trigger]]
on = "image"
skill = "self-critic"
then = "critique"
[[trigger]]
on = "edit"
skill = "the-ladder"
[[trigger]]
on = "unfixed"
skill = "dig-apc"
`)
test('an unfixed recheck owes the dig before any write, and the dig comes before the ladder', () => {
  let p = [{ kind: 'image' }, { kind: 'skill', name: 'runbook:self-critic' }, { kind: 'critiqued', queued: 1, unfixed: 1 }]
    .reduce((s, ev) => gate(TD, 1, s, ev as GateEvent).pending, {} as Pending)
  expect(p.dig).toBe('dig-apc')
  const held = gate(TD, 1, p, call('Edit', true))
  expect(held.decision.allow).toBe(false)
  expect(held.decision.allow === false && held.decision.reason).toContain('dig-apc')
  expect(gate(TD, 1, p, call('Read')).decision.allow).toBe(true)   // reading to dig is allowed
  p = gate(TD, 1, p, { kind: 'skill', name: 'dig-apc' }).pending
  expect(p.dig).toBeUndefined()
  const ladder = gate(TD, 1, p, call('Edit', true))
  expect(ladder.decision.allow === false && ladder.decision.reason).toContain('the-ladder')
})
test('everything rechecked held: no dig owed; and a runbook without the trigger never owes one', () => {
  const ok = gate(TD, 1, { critique: true }, { kind: 'critiqued', queued: 0, unfixed: 0 }).pending
  expect(ok.dig).toBeUndefined()
  expect(gate(T, 1, { critique: true }, { kind: 'critiqued', queued: 0, unfixed: 2 }).pending.dig).toBeUndefined()
})
