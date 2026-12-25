import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { ASK } from '../hooks/critique'

const run = async (file: string, critic: string) => new Response(Bun.spawn(['bash', '-c', ASK, '_', file, 'bash', critic], { stdout: 'pipe' }).stdout).text()
const setup = (reply: string) => {
  const dir = mkdtempSync(`${homedir()}/.cache/runbook-ask-`), critic = `${dir}/critic.sh`
  writeFileSync(critic, `echo x >> ${dir}/calls; sleep 0.4; echo '${reply}'`)
  return { file: `${dir}/new/a.json`, critic, calls: () => readFileSync(`${dir}/calls`, 'utf8').length / 2 }
}

test('two who ask about one image wait for one critic and read the same words', async () => {
  const s = setup('{"saw_image":true,"items":["a"]}')
  const [a, b] = await Promise.all([run(s.file, s.critic), run(s.file, s.critic)])
  expect(a).toContain('"items":["a"]'); expect(b).toBe(a); expect(s.calls()).toBe(1)
})
test('a critic that did not see the image is asked once more', async () => {
  const s = setup('{"saw_image":false,"items":[]}')
  expect(await run(s.file, s.critic)).toContain('false'); expect(s.calls()).toBe(2)
})
