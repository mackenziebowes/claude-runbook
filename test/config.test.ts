import { expect, test } from 'bun:test'
import { config, expand, queueArgs, words } from '../hooks/config'

const env = (o: Record<string, string>) => (n: string) => o[n]

test('defaults work on any machine', () => {
  const c = config(env({}), '/h')
  expect(c.runbookDirs.map(d => d.dir)).toEqual(['./runbooks', '/h/.claude/runbooks'])
  expect(c.skillDirs.map(d => d.dir)).toEqual(['/h/.claude/skills'])
  expect(c.queue).toBeNull()
  expect(c.agent).toBe('agent')
})
test('{env:NAME} fills in, tags the folder, and an empty variable drops it', () => {
  const e = env({ RUNBOOK_SKILLS: '~/a/{env:WHO}/skills:~/.claude/skills', WHO: 'Harbor' })
  expect(config(e, '/h').skillDirs).toEqual([{ dir: '/h/a/Harbor/skills', tag: 'harbor' }, { dir: '/h/.claude/skills', tag: '' }])
  expect(expand('~/a/{env:NOPE}/x', env({}), '/h')).toBeNull()
})
test('the queue command keeps quoted words and fills {item} and {from}', () => {
  const c = config(env({ RUNBOOK_QUEUE: `queue add {item} --from '{from}'`, RUNBOOK_AGENT: '{env:AGENT_BROWSER_SESSION}', AGENT_BROWSER_SESSION: 'maquette' }), '/h')
  expect(c.agent).toBe('maquette')
  expect(queueArgs(c.queue!, 'fix the "bob" top', c.agent)).toEqual(['queue', 'add', 'fix the "bob" top', '--from', 'maquette'])
  expect(words(`a "b c" 'd e' f`)).toEqual(['a', 'b c', 'd e', 'f'])
})
