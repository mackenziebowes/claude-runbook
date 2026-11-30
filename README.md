# runbook

A Claude Code plugin that walks a model through a task one step at a time. Each step loads the skills it needs at the moment it opens, ends on a check, and leaves a trace you can read afterwards.

Skills are the strongest way to tell a model how to do one kind of work: their text arrives above the chat, the rules and CLAUDE.md, and a model follows it closely. But a real task has many steps, each wanting different skills, and a pile of skills loaded all at once is mostly noise. A runbook puts the right skill in front of the model at the right step.

## Install

```
/plugin install runbook --marketplace mackenziebowes/claude-runbook
```

Answer `y` to add the marketplace, then pick a scope. The plugin ships a skill, `runbook:using-runbooks`, that teaches a Claude everything below: tell yours to load it. Try it:

```
/runbook ~/.claude/plugins/marketplaces/claude-runbook/example/smoke prove it
```

## A runbook

A folder of step files, run in name order (`01-*.md`, `02-*.md`, ...). Each can start with a header:

```
---
skills: [prove-it]
check: test -s ~/work/plan.md
---
# Write the plan
What to do in this step.
```

- `skills` load when the step opens, as skills, with the step's text as their arguments.
- `check` is a shell command that exits 0 when the step is done. A step without one passes on the evidence the model gives, which goes in the trace.
- The model calls `runbook_done` with its evidence to finish a step. A failed check returns its output; after 3 failures the model is told to stop with `runbook_stop` and say why, not to game the check.
- A turn that ends with a step still open gets a nudge, at most 3 per step, and only when the runbook started that turn.

`/runbook <name> <ask>` finds `<name>` in `RUNBOOK_PATH`; a path works too. A Claude can start one itself with the tool `runbook_start`. `/runbook status` and `/runbook stop` show or end the run.

## Triggers

A runbook can also load skills on events in the work, from a `triggers.toml` beside its steps:

```
[[trigger]]
on = "image"          # the model looked at an image of its work
skill = "self-critic"
then = "critique"     # writes wait for the whole critique
from_step = 2

[[trigger]]
on = "edit"           # a new piece of work begins
skill = "the-ladder"

[[trigger]]
on = "unfixed"        # the critique says an item worked on since the last look is still not fixed
skill = "dig-apc"     # owed before the next write: find the false belief, don't push harder on it
```

`match` (optional) limits the critic to the images that judge the work, such as `match = "looks/*.png"` for renders in the product's own camera; other renders trigger nothing.

When the model looks at such an image, it must call the critic skill before anything else. A second critic, a fresh Haiku that sees only the image and the ask, has already started; its list arrives with the skill. The model then writes the whole critique with `runbook_critique`, grouped by cause: what the work lacks, each cause with every fault it explains, and each of the second critic's faults placed under a cause or rejected with a reason. One item is queued per cause, so a fix that closes several faults is one item. Edits wait until the critique is in, and starting a cause's item (`queue start`) loads `the-ladder`. The same image twice doesn't re-arm the critic.

`example/critic` shows it on a picture the model draws and improves.

## Config

All from environment variables, so a team can point it at its own folders:

| Variable | Default | What it is |
|---|---|---|
| `RUNBOOK_PATH` | `./runbooks:~/.claude/runbooks` | folders that hold runbooks |
| `RUNBOOK_SKILLS` | `~/.claude/skills` | folders to find skills in; the plugin's own `pool/` comes last |
| `RUNBOOK_QUEUE` | unset: items go to `~/.local/state/runbook/<run>.todo.md` | command that adds one item: `{item}` and `{from}` are filled in |
| `RUNBOOK_AGENT` | `agent` | the name the model's own items are filed under |

Any value can name another variable as `{env:NAME}`; a folder whose variable is empty is skipped. With one folder per agent, `RUNBOOK_SKILLS=~/agents/{env:AGENT}/skills:~/.claude/skills` gives each agent its own versions of a skill.

## Trace

Every run writes `~/.local/state/runbook/<run>.jsonl`, one JSON line per event: steps opened, skills loaded, checks with their output, critiques with both critics' lists, triggers held and answered, nudges.

## Code

- `hooks/steps.ts`, `hooks/triggers.ts`, `hooks/config.ts`: pure. The trigger gate is one state machine.
- `hooks/run.ts`: state, trace, staging. `hooks/gate.ts`, `hooks/critique.ts`, `hooks/register.ts`: the hooks.
- `bun test test/`: the pure parts, and every reachable state of the gate, checked for two things: while anything is owed no write gets through, and the allowed moves always clear it.

## Cost

The second critic is two Haiku calls per image looked at, about US$0.004 on our runs.

## Licence

MIT. `pool/prove-it` is adapted from Lauren Tan's pstack (MIT, see its `credits.md`).
