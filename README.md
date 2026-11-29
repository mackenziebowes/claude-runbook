# runbook

Walks a runbook one step at a time. Each step loads its own skills when it opens, ends on its check, and leaves a trace.

Mackenzie, 2026-11-29 11:01: "a plugin that 1) causes the model to follow a specific sequence of tasks 2) loads the correctly indicated skill at the right moment in sequence 3) produces a trace that is evaluateable."

## Use

- `/runbook <name> <ask>` runs `~/dev/agent-spaces/runbooks/<name>/`. A path works too: `/runbook ~/some/folder <ask>`.
- `/runbook status` and `/runbook stop` show or end the current run.
- The model calls `runbook_done` with its evidence when a step is done, or `runbook_stop` with its reason when it can't honestly finish one.

## A runbook

It's a folder of step files, run in name order (`01-*.md`, `02-*.md` …). A step file can start with a header:

```
---
skills: [prove-it, mbsi-fact-find]
check: bash run from ~/dev that exits 0 when the step is done
---
# The step's title
What to do.
```

- A step with no `check` passes on its evidence, and the trace holds that evidence for a reviewer.
- A failed check returns its output to the model, which tries again.
- If a turn ends with a step still open, the model gets a nudge, at most 3 per step.

## How skills arrive

When a step opens, the mod copies that step's skills into this plugin's `skills/`, which links to `~/.local/state/runbook/skills`. It searches the agent's home `skills/`, then mbsi-skills, then `~/.claude/skills`, and marks each copy `disable-model-invocation: true` so it stays out of the skill listing. It then runs `/reload-plugins` and `/runbook:<skill>`, with the step's prompt as the last skill's arguments. The skill arrives as a skill, which outranks chat history and rules.

## Triggers

A runbook folder may hold `triggers.toml`: skills that fire on events in the work, not at a step.

```
[[trigger]]
on = "image"          # the agent read an image of its work
skill = "self-critic"
then = "queue-add"    # the next edit waits until the critic's items are in the queue
from_step = 4

[[trigger]]
on = "edit"           # the first edit after a queue item is added or started
skill = "the-ladder"
```

A trigger holds the agent's next action until it calls the skill. The queue becomes the recursion: critique breaks the work into items, each item gets its ladder, and every new render brings new critique. A runbook in an agent's own `runbooks/` folder comes ahead of a shared one with the same name.

## Trace

`~/.local/state/runbook/<run>.jsonl` has one JSON line per event: `run.start`, `step.open`, `skill.load` / `skill.missing`, `check` (the command, exit code, output and evidence), `step.done`, `nudge`, `run.stop` (with its reason) and `run.done`.

## Try it

`/runbook ~/dev/agent-spaces/mods/runbook/example/smoke prove it` runs 3 steps. Steps 1 and 3 load `prove-it`, and each step has a check.

## Today's limits

- A plugin can't set `/goal`, so the turn-end nudge does that job.
- The trace has no token counts yet.
