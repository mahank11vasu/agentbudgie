# 07 · Vitals plan (next project, not started)

Vitals is a separate tool, planned after agentbudgie launches. This page is the plan only. Nothing is built yet, and the name may change.

## The problem

People keep saying "the agent got worse this week", and they can rarely prove it. Vendor evals have missed real regressions before. The best-known complaint thread (claude-code issue #42796, about 2,000 👍) was backed by numbers that its author worked out by hand from their own session logs:
- how much the agent read before it edited;
- how often it gave up with stock phrases;
- how often it was interrupted;
- how often it looped.

Those logs are already on every developer's machine. Nothing turns them into a baseline and says "this is unusual for you".

## What Vitals is

A small local tool that reads the session logs your agents already write and shows how their behaviour changes over time.
- No proxy, no account, and nothing leaves the machine.
- Scope is **quality**: is the agent doing the work as well as it used to?
- Cost and stopping waste stay with agentbudgie.

## Signals (first set)

All of these come from the logs, with no extra model calls:

| Signal | What it shows |
| --- | --- |
| Read:edit ratio | Files and lines read before each edit. A drop means the agent edits without looking first. |
| Stop phrases | Replies that give up, ask to "simplify the approach" or claim to be done when nothing changed. A fixed, public list of phrases. |
| Interrupts | How often the user stops the agent or says it got something wrong. |
| Loops and repeat failures | The same call, or the same failing command, several times in a row. This uses agentbudgie's matching code. |
| Edits undone | Edits that are reverted or rewritten within the same session. |
| Cost per task | Tokens and turns per finished task, to give context only. Vitals never stops anything over cost. |
| Thinking/effort used | Where the log records it. |

## Baselines

- Each session is tagged with a fingerprint: agent, model, CLI version and effort level.
- The baseline is your own rolling history for that fingerprint, compared week over week or against the previous version.
- A change is flagged only when it is clear against the normal spread, with a minimum number of sessions. Small samples say "not enough data yet" rather than guess.
- When a flag shows up, Vitals points at what changed at the same time, such as "CLI 2.4 → 2.5" or "effort high → medium".

## What it reuses from agentbudgie

- The log readers for Claude Code, Codex, Gemini CLI and Antigravity CLI (`usage.ts`, and the adapters' tool-name mapping).
- The loop and repeat-failure matching (`callKey`).
- The report layout and the "numbers only, no prompts or file names" rule for anything shown or shared.

The shared parts may move into a small internal package once both tools exist. Until then, each tool keeps its own copy.

## How it's different

- **livenerf** (about 2.2k stars): runs a fixed public question set through Claude Code every day. Useful, but it measures a test panel rather than your work, and covers Claude only.
- **Usage trackers** (the ccusage family): show cost only.
- **Observability tools** (clawmetry and others): some loop signals, but mostly paid and not built for drift over time.
- **Vitals**: your own work, across four agents, local, and each change tied to a version or setting.

## Risks

- **Noise.** Workloads vary from week to week. Mitigations: paired windows, minimum sample sizes, and showing the spread instead of a single score.
- **Overlap with agentbudgie.** Loop detection appears in both. In Vitals it is a trend line only; stopping stays in agentbudgie.
- **Vendors shipping their own insights.** The cross-agent, local view is the part they're unlikely to build.
- **Log formats changing.** Each reader gets fixture tests, as in agentbudgie.

## Steps

0. **Planning docs**: this page, plus overview, ground rules and roadmap pages like agentbudgie's.
1. **Read and tag.** Read the past sessions of one agent (Claude Code first), tag each with its fingerprint, and print the raw signals per session.
2. **Signals.** Add read:edit, stop phrases, interrupts, loops and undone edits, each with tests on fixture logs.
3. **Baselines and flags.** Rolling baselines per fingerprint, the "not enough data" rule, and a weekly `vitals report`.
4. **More agents.** Codex, Gemini CLI and Antigravity CLI.
5. **Optional canary.** Re-run 5–10 of your own past tasks on demand, to confirm a flag. Off by default, because it costs tokens.
6. **Package and launch.** Same path as agentbudgie: npm, a week of daily use, and public only after a yes.

**Done when:** on a month of real history, Vitals flags a known version change and stays quiet on weeks where nothing changed.
