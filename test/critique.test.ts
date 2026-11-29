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
