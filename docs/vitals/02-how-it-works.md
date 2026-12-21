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

Per session, then summed per day and week. Each has a short, fixed definition:

| Signal | Definition | Why it matters |
|---|---|---|
| **Read before edit** | read calls (Read, Grep, Glob, and shell reads such as cat, head, grep, sed -n) per edit call | the best-known sign of an agent that stopped looking before it changes code |
| **Blind edits** | share of edits to a file the session never read first | the same, per file |
| **Give-up phrases** | replies with a phrase from a public list ("for now, I'll simplify", "skip this test", "beyond the scope", "you may need to") per 100 replies | an agent that settles for less |
| **Done without proof** | final replies that claim success while the last test or build command after the last edit failed, or none ran | "all done" that isn't |
| **Interrupts** | times the user stopped the agent, per hour of work | the user saw it going wrong |
| **Corrections** | prompts that open with a correction ("no,", "that's wrong", "you didn't", "revert") per 10 prompts | the user had to fix its course |
| **Tool errors** | failed tool calls per 100 calls | sloppier calls |
| **Loops** | the same call, or the same failing command, 3+ times in a row (agentbudgie's matching) | stuck |
| **Edits undone** | edits reverted or rewritten within the same session | wasted work |
| **Work per prompt** | tool calls and tokens per prompt | context for the rest, never flagged on its own |

## Baselines and flags

- **Fingerprint:** agent + model + CLI version + effort level. A signal's baseline is built from sessions with the same agent, by default the last 28 days before the window being checked.
- **Window:** the last 7 days, or `--since` / `--version` / `--model` / `--effort` for a chosen slice.
- **Flag:** the window's median is outside the baseline's 10th to 90th percentile band, there are at least 15 sessions on each side, and the change holds within the projects worked on in both (so a new kind of work doesn't look like a worse agent).
- **What changed:** for each flag, the fingerprint fields that differ between the two sides, ranked by how much of the window they cover.

The thresholds are a starting point and are checked in Step 3 against real history: a known version change should be flagged, quiet weeks shouldn't.

## Commands (planned)

```
vitals report [--days 7]                 this week against your normal, per signal
vitals compare --version 2.1.329 2.1.336 two slices side by side (also --model, --effort, --since)
vitals sessions [--signal blind-edits]   the sessions behind a number, to check by hand
vitals card                              numbers only, safe to share
```

## Privacy

Session records stay in memory or in a cache under `~/.vitals/`. The cache holds, per log file, its path, how far it was read, the session's working folder, and its counts and fingerprints: not prompts, replies or code. `vitals card` prints numbers and fingerprint fields only.
