# 04 · Roadmap

One branch per step; each step merges only after review.

## Step 0: Planning docs (this)

- These docs, a check of what each agent's logs record, name candidates.
- **Done when:** the docs are reviewed and the first signals are agreed.

## Step 1: Read and tag (Claude Code)

- Reader for Claude Code logs, session records, fingerprints, the cache.
- `vitals sessions` prints each session's fingerprint and raw counts.
- **Done when:** a month of real history reads in under a minute the first time and a few seconds after, and the counts match a hand check of five sessions.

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
