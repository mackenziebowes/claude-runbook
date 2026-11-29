#!/usr/bin/env bun
// trace.ts [run-or-file ...]: score runs, then each step's checks and how it ended, from their traces (~/.local/state/runbook/<run>.jsonl). No argument: every run.
import { readFileSync, readdirSync } from 'node:fs'
import { score, scoreText, timeline, type Line } from '../hooks/score'
const dir = `${process.env.HOME}/.local/state/runbook`
const args = process.argv.slice(2)
const files = args.length ? args.map(a => (a.includes('/') ? a : `${dir}/${a.replace(/\.jsonl$/, '')}.jsonl`))
  : readdirSync(dir).filter(f => f.endsWith('.jsonl') && !f.endsWith('.todo.md')).sort().map(f => `${dir}/${f}`)
for (const f of files) {
  const lines = readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Line)
  if (lines.length) console.log(scoreText(score(lines)) + '\n' + timeline(lines))
}
