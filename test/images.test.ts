import { expect, test } from 'bun:test'
import { fnv, imagesIn } from '../hooks/images'

test('finds image blocks anywhere in a result, with a fingerprint of their data', () => {
  const r = { content: [{ type: 'text', text: 'shot' }, { type: 'image', source: { type: 'base64', data: 'AAAA' } }], extra: { nested: [{ type: 'image', data: 'BBBB' }] } }
  expect(imagesIn(r)).toEqual([fnv('AAAA'), fnv('BBBB')])
})
test('the same data gives the same print, different data a different one; text that mentions images is not one', () => {
  expect(fnv('abc')).toBe(fnv('abc'))
  expect(fnv('abc')).not.toBe(fnv('abd'))
  expect(imagesIn({ stdout: '{"type":"image"}' })).toEqual([])
})
