# 02 · How it works

```
agent logs  ->  readers  ->  session records  ->  signals  ->  baselines  ->  report / compare / card
(read-only)     (per agent)  (one shape)          (per session)  (per fingerprint)
```

## Readers

One small reader per agent turns its log into the same **session record**: the prompts, each tool call (canonical name: Read, Edit, Write, Bash, Grep, ...; its input; whether it failed), each reply's text, interrupts, and the **fingerprint**.

| | Where | Fingerprint fields (checked in Step 0) |
|---|---|---|
| Claude Code | `~/.claude/projects/*/*.jsonl` | model per reply, CLI version per line, effort per reply; tool errors (`is_error`) and interrupts are recorded |
| Codex | `~/.codex/sessions/YYYY/MM/DD/*.jsonl` | `cli_version` (session), `model` and `effort` (each turn) |
| Gemini CLI | `~/.gemini/tmp/*/chats/` | to check in Step 4 |
| Antigravity CLI | `~/.gemini/antigravity-cli/brain/*/` transcript | to check in Step 4 |

The tool-name mapping and much of the reading code already exist in agentbudgie and are copied, not shared, until both tools are stable.

### Claude Code, as read in Step 1

- One JSON object per line. Lines that start with `{"type":"..."}` and aren't `user`, `assistant` or `system` are bookkeeping (request copies, titles, snapshots: about a fifth of the bytes) and are skipped before parsing.
- A model reply is written as several `assistant` lines, one per block (thinking, text, tool call), sharing `message.id`. It counts as one reply; its token usage is the last line's.
- Every reply carries the model, the CLI version and the effort level. Placeholder replies written on errors have the model `<synthetic>` and are left out.
- `user` lines are prompts, but also tool results, background-task notifications, pictures and the summary written after a compaction. A typed prompt has `origin.kind` `"human"`; older lines have no `origin`, and there a system-written line starts with a tag such as `<task-notification>`. Slash commands count as prompts.
- An interrupt is a `user` line whose text starts with `[Request interrupted by user` (with or without "for tool use").
- Compactions and failed model requests are `system` lines (`compact_boundary`, `api_error`).
- Subagents write their own files under `<session>/subagents/`; they're read as separate runs that point to their session.
- Active time is the time between lines, leaving out gaps longer than 5 minutes.

## Signals (first set)

Per session, then summed per day and week. Each has a short, fixed definition; the phrase and command lists are in [src/phrases.ts](../src/phrases.ts), in plain sight.

| Signal | Definition | Why it matters |
|---|---|---|
| **Read before edit** | read calls per edit call. Reads: Read, Grep, Glob, and shell commands that show or search files (cat, head, grep, sed -n, git diff, ...), anywhere in a shell line but not after a pipe. Edits: Edit, MultiEdit, Write, NotebookEdit | the best-known sign of an agent that stopped looking before it changes code |
| **Blind edits** | share of edits (not new-file writes) to a file the session hadn't read or written before. A file counts as read by its full path (following `cd` in shell lines) or by its name | the same, per file. Near zero for Claude Code, which refuses to edit a file it hasn't read; it matters more for other agents |
| **Give-up phrases** | replies with a phrase from the list ("for now I'll skip", "let me simplify", "skip this failing test", "as a workaround", ...) per 100 replies. Only the agent's own words: quotes, code and `>` lines are taken out first | an agent that settles for less |
| **Done without proof** | of the turns that changed project code and ended by saying the work is done, the share where no test, build, type check or lint ran after the last code edit, or the last one failed. Running the edited file itself (`node fix.js`) counts as a check. Docs, notes and scratch folders don't count as code. "I'll tell you when it's done" isn't a claim | "all done" that isn't |
| **Interrupts** | times the user stopped the agent, per hour of active time | the user saw it going wrong |
| **Corrections** | prompts that open with a clear correction ("you didn't", "I said", "why did you", "that's wrong", "nope", "revert") per 10 prompts. A plain "no" or "stop" isn't counted: it's usually an answer or a pause | the user had to fix its course |
| **Tool errors** | failed tool calls per 100 calls | sloppier calls |
| **Loops** | runs of the same call 3 or more times in a row (each run counted once), per 100 calls. Waiting and looking (sleep, polling, screenshots) don't count | stuck |
| **Edits undone** | share of edits that put back what an earlier edit took out, plus `git checkout --`, `git restore` and `git reset --hard`. Not `git stash` (agents stash to check a clean tree) | wasted work |
| **Work per prompt** | tool calls per prompt | context for the rest, never flagged on its own |

## Baselines and flags

- **The unit is the session-day:** one session's work on one local day with one fingerprint (model, CLI version, effort). Sessions are few and long (a month here had 58, some running for days), so whole sessions are too few to compare; a session that runs over several days or changes model, version or effort becomes several session-days.
- **Like with like:** sides are compared within one model. Version and effort are what the report checks as "what changed".
- **Window and baseline:** `vitals report` takes the last 7 days against the 28 before them (`--days`, `--baseline`, `--until`). `vitals compare` takes two versions, models or effort levels over the last 90 days; versions and effort levels are compared within each model.
- **Value:** each side's pooled rate: the signal's count over what it's a rate of (reads over edits, errors over calls, ...), so a long day weighs more than a short one.
- **Usual range:** the middle 95% of the baseline's value in typical samples of the same number of session-days: the baseline's session-days are drawn at random 2,000 times (seeded, so the answer repeats). A small week gets a wider range than a big one. This replaces the plan's "median outside the 10th to 90th percentile": most signals are rare events, so the median of session-days is 0 almost every week.
- **A flag needs all of these:**
  - at least 5 session-days on the side checked and 15 on the baseline, and enough of what the signal is a rate of on both (for example 200 tool calls, 20 edits, 120 active minutes);
  - the value outside the usual range, and at least 25% away from the usual value;
  - at least 3 events behind it: seen this week for "higher", expected at the usual rate for "lower" (one stray loop isn't a change);
  - not one session: with the session that moves the value most left out, the change must still be 25% or more. Otherwise the report says "one session stood out" and names it.
- **Same projects:** a flag is checked again on the projects both sides worked on. If it doesn't hold there, the report says it may be the work, not the agent.
- **What changed:** versions and effort levels that make up at least 25 points more of the work (by tool calls) on the side checked than on the baseline.
- Work per prompt is shown for context and never flagged.

## Commands

```
vitals report [--days 7]                 this week against your normal, per signal
vitals compare --version 2.1.329 2.1.336 two slices side by side (also --model, --effort, --since)
vitals sessions [--signal blind-edits]   the sessions behind a number, to check by hand
vitals card                              numbers only, safe to share (Step 5)
```

## Privacy

Session records stay in memory or in a cache under `~/.vitals/`. The cache holds, per log file, its path, how far it was read, the session's working folder, its counts and fingerprints, and short hashes of the files and calls it has seen (to tell a read file from an unread one, and a repeated call from a new one): not prompts, replies, file names or code. `vitals card` prints numbers and fingerprint fields only.
