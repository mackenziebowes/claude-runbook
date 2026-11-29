import { expect, test } from 'bun:test'
import { parseCritic } from '../hooks/critique'

test('a critic that saw the image gives its items', () => {
  expect(parseCritic(JSON.stringify({ structured_output: { saw_image: true, items: ['a', ' ', 'b'] } }))).toEqual({ items: ['a', 'b'], seen: true, why: '' })
})
test('a refused or unseen image queues nothing, whatever the critic wrote', () => {
  const blocked = parseCritic(JSON.stringify({ structured_output: { saw_image: false, items: ['Blocked: I could not read a.png'] } }))
  expect(blocked.items).toEqual([])
  expect(blocked.seen).toBe(false)
  expect(parseCritic(JSON.stringify({ structured_output: { items: ['x'] } })).items).toEqual([])
  expect(parseCritic('not json').seen).toBe(false)
  expect(parseCritic(JSON.stringify({ is_error: true, result: 'Not logged in' })).why).toContain('Not logged in')
})

import { opinionText } from '../hooks/critique'
test('the second opinion arrives as a numbered list to place or reject, or says it saw nothing', () => {
  expect(opinionText({ items: ['a', 'b'], seen: true, why: '' })).toContain('1. a\n2. b')
  expect(opinionText({ items: [], seen: false, why: 'refused' })).toContain("didn't see this image (refused)")
})

import { unplaced } from '../hooks/critique'
test('every second-critic fault must be placed or rejected with a reason', () => {
  expect(unplaced(3, [{ cause: 'c', faults: [], critic: [1, 3] }], [{ n: 2, why: 'wrong: the tail is there' }])).toBeNull()
  expect(unplaced(3, [{ cause: 'c', faults: [], critic: [1] }], [{ n: 2, why: ' ' }])).toContain('faults 2, 3')
  expect(unplaced(0, [], [])).toBeNull()
})
