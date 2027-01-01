# 02 · How it works

```
agent logs  ->  readers  ->  session records  ->  signals  ->  baselines  ->  report / compare / card
(read-only)     (per agent)  (one shape)          (per session)  (per fingerprint)
```

## Readers

One small reader per agent works out what each log line means (a prompt, a reply, a tool call and its result, an interrupt) and hands it to one shared builder ([src/builder.ts](../../src/vitals/builder.ts)), which keeps the clock, the session-days, the counts and the signals the same for every agent. Each tool call is given a kind (read, edit, write, shell or other) so the signals don't need to know the agent's own tool names.

| | Where | Moved by | Fingerprint |
|---|---|---|---|
| Claude Code | `~/.claude/projects/*/*.jsonl` | `CLAUDE_CONFIG_DIR` | model, CLI version and effort, per reply |
| Codex | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` and `.jsonl.zst` | `CODEX_HOME` | CLI version per session; model and effort per turn |
| Gemini CLI | `~/.gemini/tmp/<project>/chats/session-*.json` | `GEMINI_CLI_HOME` | model per reply; no version or effort |
| Antigravity CLI | `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl` | `ANTIGRAVITY_CLI_HOME` | model per reply, with the effort as the end of its name; no version |

### What each agent's log can't give

| | Claude Code | Codex | Gemini CLI | Antigravity CLI |
|---|---|---|---|---|
| CLI version (for "what changed") | yes | yes | **no** | **no** |
| Effort level | yes | yes | **no** | from the model name |
| Project folder (for the same-projects check) | yes | yes | yes | **no**: the check can't run |
| Interrupts | yes | yes | yes | **no**: always 0 |
| Compactions | yes | yes | **no** | **no** |
| Failed model requests | yes | yes | yes | **no** |
| Subagent runs, kept apart | yes | yes (the approval reviewer) | **no** | **no** |
| Reads before edits | read tools and shell reads | shell reads and image views only: Codex has no read tool | read tools and shell reads | read tools and shell reads |
| Checked on real logs | a month, 5 GB | 21 sessions, Sep to Dec | **no**: made-up logs only | 5 sessions |

The other signals (give-up phrases, done without proof, corrections, tool errors, loops, edits undone, work per prompt) come from every agent. A signal an agent can't give shows as 0 or "not enough data", never as a change.

### Claude Code, as read in Step 1

### Claude Code, as read in Step 1

- One JSON object per line. Lines that start with `{"type":"..."}` and aren't `user`, `assistant` or `system` are bookkeeping (request copies, titles, snapshots: about a fifth of the bytes) and are skipped before parsing.
- A model reply is written as several `assistant` lines, one per block (thinking, text, tool call), sharing `message.id`. It counts as one reply; its token usage is the last line's.
- Every reply carries the model, the CLI version and the effort level. Placeholder replies written on errors have the model `<synthetic>` and are left out.
- `user` lines are prompts, but also tool results, background-task notifications, pictures and the summary written after a compaction. A typed prompt has `origin.kind` `"human"`; older lines have no `origin`, and there a system-written line starts with a tag such as `<task-notification>`. Slash commands count as prompts.
- An interrupt is a `user` line whose text starts with `[Request interrupted by user` (with or without "for tool use").
- Compactions and failed model requests are `system` lines (`compact_boundary`, `api_error`).
- Subagents write their own files under `<session>/subagents/`; they're read as separate runs that point to their session.
- Active time is the time between lines, leaving out gaps longer than 5 minutes.

### Codex, as read in Step 4

- One JSON object per line: `{timestamp, type, payload}`. `session_meta` has the CLI version and the folder; `turn_context` the model and effort for the turn.
- Finished sessions are compressed (`.jsonl.zst`): most of the history. They're unpacked with the `zstd` command into a temporary file that is read line by line and deleted, or by Node itself from 22.15. Without either they're left unread and the scan says so.
- What happened is read from `item_completed` events: `UserMessage` (a prompt, unless it starts with a tag Codex writes, like `<timestamp>`), `AgentMessage` (text blocks typed `Text`), `CommandExecution` (the command, its folder, `exit_code`, `status`), `FileChange` (each path added, updated with a diff, or deleted), `ImageView`, `McpToolCall`, web searches and `ContextCompaction`. The raw tool calls say the same less plainly and are skipped.
- A reply is everything up to a `token_count` event; its `input_tokens` include the cached part.
- `turn_aborted` with reason `interrupted` is an interrupt. The approval reviewer runs as its own session with `parent_thread_id`: a subagent.
- Sessions imported from another agent are listed in `external_agent_session_imports.json` and left out: they're the other agent's work.

### Antigravity CLI, as read in Step 4

- One step per line. `USER_INPUT` holds the prompt inside `<USER_REQUEST>`, then metadata Antigravity adds. `PLANNER_RESPONSE` is one reply: model, tokens (input without the cached part), text and tool calls. `GENERIC` steps are the calls' results, in order; `status` `ERROR` or a non-zero `exit_code` is a failure.
- The transcript is read again whole when it changes: steps are small, and this stays right if a step is ever rewritten.

### Gemini CLI, from its documented format

- There were no Gemini CLI chats to check against, so this reader follows the format Gemini CLI documents and is tested on made-up chats only: one JSON file per chat, written again whole as the chat goes on (the same records one per line are read too). `user` messages are prompts; `gemini` messages are replies with model, tokens and tool calls (each with `status` success, error or cancelled); an `info` "Request cancelled." is an interrupt; `error` is a failed request. The folder comes from `.project_root` next to `chats/`.

## Signals (first set)

Per session, then summed per day and week. Each has a short, fixed definition; the phrase and command lists are in [src/phrases.ts](../../src/vitals/phrases.ts), in plain sight.

| Signal | Definition | Why it matters |
|---|---|---|
| **Read before edit** | read calls per edit call. Reads: Read, Grep, Glob, and shell commands that show or search files (cat, head, grep, sed -n, git diff, ...), anywhere in a shell line but not after a pipe. Edits: Edit, MultiEdit, Write, NotebookEdit | the best-known sign of an agent that stopped looking before it changes code |
| **Blind edits** | share of edits (not new-file writes) to a file the session hadn't read or written before. A file counts as read by its full path (following `cd` in shell lines) or by its name | the same, per file. Near zero for Claude Code, which refuses to edit a file it hasn't read; it matters more for other agents A search (grep, rg, ag, ack, git grep, the Grep tool) counts as looking at the files at the start of its output lines, so search-then-edit isn't blind; Glob and LS list names only and don't count. |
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
- **Like with like:** sides are compared within one agent and model. Version and effort are what the report checks as "what changed".
- **Window and baseline:** `budgie vitals report` takes the last 7 days against the 28 before them (`--days`, `--baseline`, `--until`). `budgie vitals compare` takes two versions, models, effort levels or agents over the last 90 days; versions and effort levels are compared within each agent and model. `--agent` shows one agent in `report` and `sessions`.
- **Value:** each side's pooled rate: the signal's count over what it's a rate of (reads over edits, errors over calls, ...), so a long day weighs more than a short one.
- **Usual range:** the usual value plus the middle 99.5% of how far a made-up week lands from a made-up baseline, both drawn at random from the baseline's session-days (2,000 times, seeded, so the answer repeats). The made-up week has as many session-days as the real one, so a small week gets a wider range. Drawing the baseline too counts its own wobble: 28 days are a sample, not the truth, and leaving that out made false flags 2 to 4 times too common. 99.5% rather than 95% because ten signals are checked every week (see [04](04-roadmap.md#accuracy)). This replaces the plan's "median outside the 10th to 90th percentile": most signals are rare events, so the median of session-days is 0 almost every week.
- **A flag needs all of these:**
  - at least 5 session-days on the side checked and 15 on the baseline, and enough of what the signal is a rate of on both (for example 200 tool calls, 20 edits, 120 active minutes);
  - the value outside the usual range, and at least 25% away from the usual value;
  - at least 5 events behind it: seen this week for "higher", expected at the usual rate for "lower" (a few stray loops aren't a change);
  - not one session: with the session that moves the value most left out, the change must still be 25% or more. Otherwise the report says "one session stood out" and names it.
- **Same projects:** a flag is checked again on the projects both sides worked on. If it doesn't hold there, the report says it may be the work, not the agent.
- **What changed:** versions and effort levels that make up at least 25 points more of the work (by tool calls) on the side checked than on the baseline.
- Work per prompt and read before edit are shown for context and never flagged. A model that reads only what it needs reads less per edit, and that isn't worse; an edit to a file it never looked at is, and that's blind edits.

## Commands

```
budgie vitals report [--days 7]                 this week against your normal, per signal
budgie vitals compare --version 2.1.329 2.1.336 two slices side by side (also --model, --effort, --agent)
budgie vitals sessions [--signal blind-edits]   the sessions behind a number, to check by hand
budgie vitals card [--version A B]              the report or a comparison as a Markdown card, numbers only
budgie vitals canary add|run|list|remove        optional: re-run small tasks of your own (uses tokens)
```

## The card

`budgie vitals card` takes the same options as `report`, or a comparison (`--version`, `--model`, `--effort`, `--agent`, each with two values), and prints a short Markdown card for an issue or a post: per agent and model, the CLI versions and effort levels behind it (with their share of the work), the signal table, the flags, what changed, and canary results if there are any. `--json` gives the same numbers as JSON.

What it never holds: prompts, replies, code, file or project names, paths, session ids. The only text from the logs is the agent, model, version and effort, and each goes through a filter that lets only a short plain name through: anything with a slash, or longer than 64 characters, shows as "other". A test builds a month of sessions full of private-looking project names, paths, prompts, code and session ids, and checks that none of them reach any form of the card.

## The canary (optional)

The logs show that something changed; the canary checks whether the agent still does a known job. It's off until you use it, because it runs your agent and so uses your tokens or quota.

- `budgie vitals canary add NAME --dir FOLDER --prompt TEXT --check COMMAND`: a small task of your own. The folder is copied under `~/.agentbudgie/vitals/canary/` (without `.git`, `node_modules` and build folders; at most 20 MB and 2,000 files), so later runs start from the same state. The check is a command that exits 0 when the task was done right, like `npm test`.
- `budgie vitals canary run [--agent NAME] [--task NAME] [--times N] --yes`: without `--yes` it only says what it would run. Each run copies the task to a throwaway folder (`vitals-canary-*`), runs the agent there without asking anything, runs the check, reads the agent's own log of that session for its model, version, effort and signals, and deletes the folder. Canary sessions are left out of `report`, `compare`, `sessions` and the card's main numbers.
- The commands it runs (`{prompt}` is replaced): `claude -p {prompt} --permission-mode acceptEdits`, `codex exec --full-auto {prompt}`, `gemini -p {prompt} --approval-mode auto_edit`. They can be changed, or one added for another agent, in `~/.agentbudgie/vitals/canary/agents.json`. Agents that can run commands on their own can do that outside the throwaway folder too: pick tasks you'd be happy for the agent to work on unattended.
- Results go to `~/.agentbudgie/vitals/canary/runs.jsonl`: when, the task's name, the agent, pass or fail, seconds, the fingerprint and the counts. Not the prompt.

## Privacy

Session records stay in memory or in a cache under `~/.agentbudgie/vitals/` (one file per agent). The cache holds, per log file, its path, how far it was read, the session's working folder, its counts and fingerprints, and short hashes of the files and calls it has seen (to tell a read file from an unread one, and a repeated call from a new one): not prompts, replies, file names or code. `budgie vitals card` prints numbers and fingerprint fields only. Canary tasks (their prompts and folder copies) stay in `~/.agentbudgie/vitals/canary/`; their run history holds numbers and fingerprints.
