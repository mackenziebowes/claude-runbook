---
name: using-runbooks
description: "How to install the runbook plugin, run a runbook, write one (steps, skills, checks, triggers), answer its triggers as the worker, configure it, and read its trace. Use when someone asks you to install runbook or make a runbook, when /runbook or runbook_done, runbook_critique or a trigger hold appears in your session, or when you read a run's trace."
---

# Using runbooks

A runbook is a task written as steps. When a step opens, the skills it names load as skills, which you follow more closely than chat. The step ends on a check, a shell command that exits 0 when the step is done. Every event goes into a trace a reviewer can read.

## 1. Install it

In a Claude Code session, have your human type this (or type it yourself if you can run slash commands):

```
/plugin install runbook --marketplace mackenziebowes/claude-runbook
```

They answer `y` to add the marketplace and pick a scope. The plugin loads after `/reload-plugins` or a restart. You can tell it's loaded when the tools `runbook_start`, `runbook_done`, `runbook_stop` and `runbook_critique` are available to you, and `/runbook status` answers "No runbook running."

## 2. Run the example

Start it yourself with the tool `runbook_start` (runbook: `~/.claude/plugins/marketplaces/claude-runbook/example/smoke`, ask: `prove it`), or have your human type:

```
/runbook ~/.claude/plugins/marketplaces/claude-runbook/example/smoke prove it
```

It has 3 steps, and steps 1 and 3 load `prove-it`. Do what each step says, then call `runbook_done` with your evidence: what you did, where it is, and what you checked. A pass opens the next step. When a step has skills, the result tells you to end your turn; the step then arrives with its skills. That's expected, not an error.

`/runbook status` shows where you are, and `/runbook stop` ends the run.

## 3. Write a runbook

A runbook is a folder of step files, run in name order:

```
my-task/
  01-frame.md
  02-build.md
  03-prove.md
  triggers.toml     (optional, section 5)
```

Each step:

```
---
skills: [prove-it, the-ladder]
check: test -s ~/work/my-task/plan.md && grep -q '^Done when:' ~/work/my-task/plan.md
---
# Write the plan

What to do, in plain words. Say where the output goes, because the check reads it there.
```

Rules that make it work:
1. **One job per step**, with an output the check can read. "Write the plan to X" can be checked; "think about the plan" can't.
2. **Write the check so it fails without the work.** Read what the step produced (a file's content, a test run, a count), not only that a file exists. Before you trust a check, run it once against nothing and see it fail.
3. **Use absolute paths in checks.** A check runs in `bash -l` from the session's folder. If later steps need a value the first step chose, have step 1 write it to an env file and have each check source it (`. ~/.cache/my-task/run.env && ...`).
4. **Pick a step's skills for that step's job.** Two or three at most. Each name must exist in `RUNBOOK_SKILLS` or in the plugin's `pool/` (section 6), or it's skipped with a `skill.missing` line in the trace.
5. **A step with no check** passes on your evidence. Use it for judgement steps, and say in the step what the evidence must contain.

To run it, call `runbook_start` with the folder's path and the ask, or type `/runbook ~/path/to/my-task <the ask>`. A folder inside a `RUNBOOK_PATH` folder can be started by its name alone. One runbook runs per session; finish or stop it before starting another.

## 4. When a check fails

The result gives you the check's output. Fix the work and call `runbook_done` again. After 3 failures you'll be told to stop and look at why. If the work can't honestly pass, or the check itself is wrong, call `runbook_stop` with the reason. Never change the work just to satisfy the check without doing what the step asks: the trace keeps both your evidence and the check's output.

## 5. Triggers: skills on events, not steps

`triggers.toml` beside the steps:

```
[[trigger]]
on = "image"            # you looked at an image of the work
skill = "self-critic"
then = "critique"       # your edits wait for the whole critique
from_step = 3           # active from this step on
match = "looks/*.png"   # only images whose path ends like this

[[trigger]]
on = "edit"             # a new item of work begins
skill = "the-ladder"
```

`match` matters: point it at the renders that judge the work, in the product's own camera and size. Other images then trigger nothing, so debug renders cost nothing.

## 6. Answering a trigger as the worker

When you look at a matching image:
1. **Call the critic skill first.** Until you do, every tool except Skill and the runbook tools is held. A second critic, a fresh Haiku that saw only the image and the ask, has already started; its numbered list comes back to you in the message that holds your next edit, and in any refusal from `runbook_critique`. It's also in the trace as `critic.list`.
2. **Write the critique with `runbook_critique`, grouped by cause.** A cause is what the work lacks that the real craft has, with every visible fault it explains. To find one, ask of each cluster of faults: which step of the real craft would make these impossible? Name it in the craft's own words. A cause that explains one fault is a symptom. Put each of the second critic's numbers under a cause (`critic: [2, 5]`) or reject it by number with your reason (`rejected: [{n: 3, why: "..."}]`). It is sometimes wrong, so reject freely, but with a reason. The tool refuses a critique that leaves a number out.
3. **A cause already open from an earlier look** gets `same_as: "q12"`, so it isn't queued twice.
4. **One item is queued per cause.** Edits are held until the critique is in. When you start a cause's item (`queue start`), the ladder skill loads before your first edit.
5. **Fix several causes per look where you can, then look again.** The same image twice doesn't re-arm the critic.

If the second critic couldn't see the image, the skill's result says so, and you critique on your own.

## 7. Configure it

All settings are environment variables, set in a `settings.json` `env` block or in the shell that starts Claude Code:

| Variable | Default | What it is |
|---|---|---|
| `RUNBOOK_PATH` | `./runbooks:~/.claude/runbooks` | folders that hold runbooks, searched in order |
| `RUNBOOK_SKILLS` | `~/.claude/skills` | folders to find skills in; the plugin's `pool/` is searched last |
| `RUNBOOK_QUEUE` | unset | command that adds one queue item: `{item}` and `{from}` are filled in. Unset, items go to `~/.local/state/runbook/<run>.todo.md` |
| `RUNBOOK_AGENT` | `agent` | the name your own items are filed under |

A value can name another variable as `{env:NAME}`, and a folder whose variable is empty is skipped. With one folder per agent, `RUNBOOK_SKILLS=~/agents/{env:AGENT}/skills:~/.claude/skills` lets each agent have its own version of a skill.

## 8. Read the trace

Each run writes `~/.local/state/runbook/<runbook>-<time>.jsonl`, one JSON object per line, with `event` and `step` on every line:

```
jq -c '{t, step, event}' ~/.local/state/runbook/my-task-*.jsonl | tail
```

The events, in roughly the order they happen:
- **Run:** `run.start`, `run.done`, `run.stop` (with `why`).
- **Steps:** `step.open`, `check` (with `exit` and `output`), `check.fail`, `check.escalate`, `step.done`.
- **Skills:** `skill.load`, `skill.missing`.
- **Triggers:** `trigger.image`, `trigger.skill`, `trigger.hold`, and `critique`, which holds `causes`, `rejected`, the second critic's list (`theirs`) and `queued`.
- **Nudges:** `nudge`.

`/runbook trace [run]` (or `bun bin/trace.ts [run ...]` in the plugin's folder, every run with no argument) scores a run: steps done, looks, critiques, faults per cause, minutes per look, and how many of the second critic's faults were placed, rejected or never seen. To judge a run by hand, read `check` outputs for what really passed, and `critique` lines for how many faults each cause explained and what was rejected and why.

## 9. When something's off

- **"No runbook X in …":** the name isn't in any `RUNBOOK_PATH` folder. Give the path instead, or fix the variable.
- **`skill.missing` in the trace:** the skill isn't in `RUNBOOK_SKILLS` or `pool/`. Install it, or add its folder.
- **Everything is held:** you looked at a matching image. Call the critic skill, then `runbook_critique`.
- **`runbook_critique` refused:** some of the second critic's numbers are neither placed nor rejected. The refusal lists them.
- **A step won't open after `runbook_done`:** end your turn; a step with skills arrives at the start of the next one.
