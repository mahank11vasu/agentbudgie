# 00 · Overview

> vitals began as its own tool (sessionvitals) and is now part of agentbudgie: `budgie vitals`. These are its design docs, kept up to date with the commands and paths.

## The problem

People who use coding agents every day keep saying the same thing: "it got worse this week". It edits files it hasn't looked at, it gives up sooner, it says "done" when it isn't, it needs more correcting. Sometimes they're right, and a model, a CLI release or a default setting really did change. Sometimes it's their own work that changed. Today almost nobody can tell which.

- **Vendor evals don't see it.** They run fixed test sets. A change that only shows up on real, messy work can slip through, and has before.
- **Public trackers test someone else's work.** A daily panel of fixed questions says whether the model changed on those questions. It doesn't say whether your agent got worse on your code.
- **The evidence is already on your machine.** Every agent keeps a log of each session: what it read, what it edited, what failed, when you stopped it, which model and version ran it. When people do prove a regression, they work it out by hand from these logs. Nothing does that for them.

## What Vitals is

A small local tool that reads those logs, measures a handful of plain signals for each session, and compares this week with your own normal.

- **Signals, not opinions:** counts and ratios from the logs (read before edit, give-up phrases, interrupts, corrections, loops, tool errors, edits undone). No model judges anything.
- **Your own baseline:** compared with your own past sessions, per agent, model, CLI version and effort level, so like is compared with like.
- **What changed with it:** when a signal moves, Vitals lists what changed at the same time ("CLI 2.1.329 → 2.1.336", "effort high → medium").
- **Honest about noise:** with too few sessions it says "not enough data yet" instead of guessing. It shows the spread, not one magic score.

## Who it's for

1. **Developers who use a coding agent daily** and want to know whether "it got worse" is real, before they spend a week working around it or switch tools.
2. **People who want to report a regression** with numbers that hold up, not a feeling.
3. **Teams** choosing between agents, models or effort levels on their own work.

## What v1 does

- Reads Claude Code's session logs first; then Codex, Gemini CLI and Antigravity CLI.
- `budgie vitals report`: this week against your normal, per signal, with what changed.
- `budgie vitals compare`: two versions, models or effort levels side by side.
- `budgie vitals card`: a short summary with numbers only (no prompts, code, file names or project names), safe to paste into an issue or a post.
- Everything stays on the machine.

## What v1 does not do

- Stop or change anything the agent does. It only reads logs.
- Send anything anywhere, or compare you with other people.
- Judge answers with a model, or run anything that costs tokens on its own. (The optional canary re-runs a few small tasks of your own, and only when you ask with `--yes`.)
- Track cost. Cost appears only as context next to quality signals.

## How we'll know it works

- On a month of real history, it flags a known CLI or model change, and stays quiet on weeks where nothing changed.
- The signals for a session match what a person reading that session would say (checked on a sample by hand).
- `budgie vitals card` output is something people actually paste into issues.
