import { expect, test } from 'bun:test'
import { parseStep, stepPrompt, failText, MAX_TRIES } from '../hooks/steps'

test('a header gives skills and check; the title comes from the first heading', () => {
  const s = parseStep('01-a.md', '---\nskills: [prove-it, claims]\ncheck: test -f x\n---\n# Write it\n\nBody.')
  expect(s).toEqual({ file: '01-a.md', title: 'Write it', skills: ['prove-it', 'claims'], check: 'test -f x', body: '# Write it\n\nBody.' })
})
test('an empty header and no header both parse', () => {
  expect(parseStep('a.md', '---\n---\n# T\nx').skills).toEqual([])
  expect(parseStep('a.md', '---\n---\n# T\nx').body).toBe('# T\nx')
  expect(parseStep('b.md', 'no heading').title).toBe('b.md')
})
test('the first step names the ask; later steps do not', () => {
  const steps = [parseStep('1.md', '# One\nx'), parseStep('2.md', '---\ncheck: true\n---\n# Two\ny')]
  expect(stepPrompt({ name: 'r', ask: 'do it', steps, at: 0, tries: 0 })).toStartWith('Runbook "r" for: do it')
  const second = stepPrompt({ name: 'r', ask: 'do it', steps, at: 1, tries: 0 })
  expect(second).toStartWith('Step 2 of 2: Two')
  expect(second).toContain('`true`')
})
test('the last allowed failure points at runbook_stop and forbids gaming the check', () => {
  expect(failText(1, 1, 'out')).toContain('call runbook_done again')
  const last = failText(1, MAX_TRIES, 'out')
  expect(last).toContain('runbook_stop')
  expect(last).toContain("Don't make the check pass")
})

test('a check that holds --- keeps all of it (the closing fence is its own line)', () => {
  const check = "for n in $(sed -n '/^---$/,/^---$/!p' post.md); do echo $n; done"
  const s = parseStep('04-claims.md', `---\nskills: [claims]\ncheck: ${check}\n---\n# Check it\n`)
  expect(s.check).toBe(check)
  expect(s.title).toBe('Check it')
})
