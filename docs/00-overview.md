# 00 · Overview

## The problem

Coding agents (Claude Code, Codex, Gemini CLI) run on plans with 5-hour and weekly limits, or on pay-per-token keys. People keep losing their limits to waste they only notice afterwards:

- An agent gets stuck repeating the same failing command or tool call.
- It reads the same unchanged file again and again.
- One huge command output (a full log, a big JSON file) fills the context, and every later turn pays for it again.
- A long task runs past what it was worth, with no stop point and nothing saved.

The rules people write in a prompt ("ask before starting agents", "keep it short") are requests, not limits. After a resume or a compaction, they can be summarised away.

Usage trackers already exist (codeburn, tokscale, token-monitor). They show where the tokens went **after** the session. Nothing small and local stops the waste **while it happens**.

## What agentbudgie is

A small local tool that sits on the agent's shoulder through the agent's own hooks. It has no proxy, no API key and no account.

- **Budgets:** each session or task gets a limit (tokens, turns, minutes, estimated dollars, or, on Claude Code plans, a share of the 5-hour or weekly limit). There's a heads-up at 50% and 80%. At 100% it stops cleanly.
- **Loop stop:** the same tool call with the same input, or the same failing command, several times in a row means stop and ask.
- **Re-read stop:** reading a file that hasn't changed since the last read gets a reminder instead of another full read.
- **Big output trim:** an oversized command output is cut to its start and end before the agent reads it. The full output is saved to a file, in case it's needed.
- **Save point:** when it stops a session, it writes a short note: what was asked, which files were touched, what's left. The next session can start from there.
- **Report:** `budgie report` shows where a session's tokens went and how much was waste.
- **Vitals:** `budgie vitals` looks back over the logs your agents already keep and says, with numbers, whether the agent has been working differently this week than your usual, and what changed at the same time (CLI version, model, effort level). It only reads. See [vitals](vitals/README.md).

## Who it's for

1. **Developers on Claude Code, Codex or Gemini CLI plans** who keep hitting their 5-hour or weekly limits.
2. **People paying per token** who want a hard cap per task.
3. **Daily use first.** It runs in daily use for a while before anyone else sees it.

## What v1 does

- Works with Claude Code first, through its hooks.
- One command to install: `npx agentbudgie init`. One small config file.
- Budgets, loop stop, re-read stop, big output trim, save points, report.
- Everything stays on the machine.

## What v1 does not do

- Proxy or intercept API traffic.
- Track usage across many machines, or show a cloud dashboard.
- Change which model the agent uses.
- Guess a plan's limits. On Claude Code (Pro, Max, Ultra), Claude Code itself reports how much of the 5-hour and weekly limit is used, and we use that. For other agents we count the session's own tokens only.

## Also in v1

- **Secrets guard (Step 7, part of 0.1.0).** Hide secret values in what the agent reads, refuse key files and environment dumps, and refuse commits that contain a key. Same hooks, same install. See [02](02-how-it-works.md#secrets-guard) and [04](04-roadmap.md).

## How we'll know it works

- In testing, a set budget stops the agent cleanly every time. Work isn't lost, and a save point is written.
- Loop stop catches a real stuck loop within 4 repeats, with no false stops in a normal day of work.
- Each hook adds under 100 ms to a tool call.
- 5 outside developers use it for a week and keep it installed.
