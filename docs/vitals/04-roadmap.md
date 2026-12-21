# 04 · Roadmap

One branch per step; each step merges only after review.

## Step 0: Planning docs (this)

- These docs, a check of what each agent's logs record, name candidates.
- **Done when:** the docs are reviewed and the first signals are agreed.

## Step 1: Read and tag (Claude Code)

- Reader for Claude Code logs, session records, fingerprints, the cache.
- `vitals sessions` prints each session's fingerprint and raw counts.
- **Done when:** a month of real history reads in under a minute the first time and a few seconds after, and the counts match a hand check of five sessions.

**So far:**
- A month of real history (248 log files, 5.4 GB) reads in 5.6 seconds the first time and 0.2 seconds from the cache, using under 200 MB of memory.
- Six real sessions, from 2 to 5,139 replies, recounted with a separate simple script: replies, prompts, tool calls, tool errors, interrupts, compactions, failed requests and output tokens all match.
- Nine tests on made-up logs: what counts as a prompt and a reply, reading on from where it stopped (also halfway through a line), long lines, the cache, subagents, and that no prompt text ends up in a record or the cache.

**Found on the way:**
- One reply is spread over several lines, so counting lines would triple the replies and the tokens.
- Most "user" lines aren't the user: tool results, notifications and summaries outnumber typed prompts about ten to one.
- About 0.1% of lines appear in two files (a session continued in a new file). They're counted in both for now; too few to move a signal.

## Step 2: Signals

- Read before edit, blind edits, give-up phrases, done without proof, interrupts, corrections, tool errors, loops, edits undone, work per prompt.
- Each with tests on made-up logs, and the phrase lists in the repo.
- **Done when:** on twenty real sessions, the signals match what a person reading them would say.

## Step 3: Baselines, flags and the report

- Fingerprints, baselines, the flag rule, "not enough data", "what changed", the project check.
- `vitals report`, `vitals compare`.
- **Done when:** on real history it flags at least one known version or model change and stays quiet on quiet weeks; thresholds adjusted and written down.

## Step 4: More agents

- Codex, Gemini CLI, Antigravity CLI readers.
- **Done when:** each agent's report works on real or test logs, and the docs say which signals each agent can't give.

## Step 5: The card, and an optional canary

- `vitals card`: numbers only, made to paste into an issue or a post.
- Optional canary: re-run 5 to 10 of your own past small tasks on demand, to confirm a flag. Off by default, because it costs tokens.
- **Done when:** the card has no prompt, code, path or project name in it (checked by a test), and the canary is clearly opt-in.

## Step 6: Package and launch

- npm package, README with a sample report, a week of daily use.
- Public only after a yes.
- **Done when:** `npx <name> report` works on a clean Mac, Linux and Windows machine.

## Later ideas (not planned)

- A team view from several people's cards (numbers only).
- A weekly reminder: "your agent's read-before-edit fell 30% since Tuesday".
- Show signals in agentbudgie's report.
