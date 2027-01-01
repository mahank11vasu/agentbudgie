# 04 · Roadmap

One branch per step; each step merges only after review.

## Step 0: Planning docs (this)

- These docs, a check of what each agent's logs record, name candidates.
- **Done when:** the docs are reviewed and the first signals are agreed.

## Step 1: Read and tag (Claude Code)

- Reader for Claude Code logs, session records, fingerprints, the cache.
- `budgie vitals sessions` prints each session's fingerprint and raw counts.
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

**So far:**
- All ten signals, `budgie vitals sessions --signal <name>` (the sessions behind a number, worst first, with the counts it comes from), and 19 tests on made-up logs.
- Checked against a month of real history (58 sessions, 187 subagent runs, 41,000 tool calls): every match of every signal was traced back to the lines that caused it and read. Each rule below was changed until what's left reads right.
- Reading the whole month with the signals still takes about 6 seconds.

**Found on the way** (first count → after the fixes, on the same month):
- **Corrections, 106 → 40.** Many prompts open with "no" or "stop" as an answer or a pause ("no, hold it", "stop, we'll go on tomorrow"). Only clear forms count now. Some real corrections are missed (one that opens with "stop as the current one..."): fewer, surer counts are better for spotting a change.
- **Give-up phrases, 11 → 1.** Most matches were quoted text (an email, this project's own docs) or fair hand-offs ("you'll need to sign in yourself"). The agent's own words only, and only giving up on the code.
- **Done without proof, 108 of 132 → 10 of 25.** "I'll tell you when it's done" was read as a claim; a note written after the tests reset the proof; throwaway scripts in temp folders counted as project code; running the edited script wasn't seen as a check.
- **Blind edits, 32 → 1.** Only the first command of a shell line was read, and relative paths used the session's first folder instead of the one the agent had moved to.
- **Reads** first counted `npm test | tail` as reading a file. A command after a pipe reads output now, not a file.
- **Edits undone, 44 → 36; loops, 18 → 15.** `git stash` (to check a clean tree) and waiting (sleep, polling, screenshots) were counted.
- **Weakest signals on this history:** done without proof and give-up phrases happen a few times a month here, so they'll rarely have enough data to flag on their own. They may matter more for heavier coding use.

## Step 3: Baselines, flags and the report

- Fingerprints, baselines, the flag rule, "not enough data", "what changed", the project check.
- `budgie vitals report`, `budgie vitals compare`.
- **Done when:** on real history it flags at least one known version or model change and stays quiet on quiet weeks; thresholds adjusted and written down.

**So far:**
- `budgie vitals report` and `budgie vitals compare`, the flag rule and its thresholds (written down in [02 · How it works](02-how-it-works.md#baselines-and-flags)), and 9 more tests (28 in all).
- Run on every week of real history (16 model-weeks, Oct to Dec) as if it were "this week":
  - **The known change is flagged.** The week the effort level went from medium to high (97% of the work that week, 4% before), tool errors were 93% higher, and the report names the effort change as what changed. `budgie vitals compare --effort high medium` over the whole history agrees (51% more tool errors on high), and says the high-effort days were all on two CLI versions, so the version may be part of it.
  - **Quiet weeks stay quiet:** 13 of 16 model-weeks have no flag. The other two flags are "better" (fewer tool errors), each in a week a new CLI version arrived.

**Found on the way:**
- **Whole sessions are too few to compare** (58 a month, some lasting days), so the unit became the session-day, which also splits a session when the model or effort changes partway.
- **Most signals are rare events,** so a median of session-days is 0 almost every week. The value is the pooled rate, and the usual range comes from resampling the baseline at this week's size.
- **First run: 9 flags in 16 model-weeks,** most "+∞%" against a baseline of zero (one loop, one give-up). A flag now needs 3 events behind it: 6 flags.
- **Several of those came from one session** (a run of loops, a batch of undone edits). Leaving out the session that moves the value most now has to keep the change: 3 flags, and the single sessions are named instead.

## Step 4: More agents

- Codex, Gemini CLI, Antigravity CLI readers.
- **Done when:** each agent's report works on real or test logs, and the docs say which signals each agent can't give.

**So far:**
- One shared session builder; the Claude Code reader now runs on it and gives the same numbers as before on all 278 finished sessions.
- Codex and Antigravity CLI readers, checked on all the real logs here; a Gemini CLI reader from its documented format, on made-up chats. What each can't give is in [02 · How it works](02-how-it-works.md#what-each-agents-log-cant-give).
- Reports group by agent and model; `budgie vitals compare --agent A B` puts two agents side by side; `--agent` shows one. 8 more tests (36 in all).
- The whole history (4 agents, 6.2 GB) reads in 8.5 s the first time and 0.1 s from the cache, under 300 MB of memory.

**Found on the way:**
- **Most Codex history is compressed** (46 of 54 files). Unpacking each file in memory took 770 MB; unpacking to a temporary file and reading it line by line takes 330 MB.
- **33 of the 54 Codex files were sessions imported from another agent.** Counted as Codex's, they would have added 33 one-prompt sessions with no model; Codex lists them, so they're left out.
- **Codex's text blocks are typed `Text`, not `text`,** so at first no reply text was seen and "done" was never claimed.
- **Codex ends with a bare verb** ("Fixed the header.", "Implemented in ...", "Corrected."). Those openings now count as a done claim: Codex 21 → 42 of 72 code-edit turns; Claude Code unchanged at 32 of 232.
- **Antigravity doesn't log the folder, the CLI version or interrupts.** Its 5 sessions match the raw steps exactly (prompts, replies, calls, failures).
- **Comparing two agents is easy to over-read:** here Codex shows more blind edits (3.4% of edits against 0.1%), tool errors (8.9 against 2.9 per 100 calls) and interrupts than Claude Code, but on different work in different months. `compare --agent` says so under its header.

## Step 5: The card, and an optional canary

- `budgie vitals card`: numbers only, made to paste into an issue or a post.
- Optional canary: re-run 5 to 10 of your own past small tasks on demand, to confirm a flag. Off by default, because it costs tokens.
- **Done when:** the card has no prompt, code, path or project name in it (checked by a test), and the canary is clearly opt-in.

**So far:**
- `budgie vitals card`, for the report or any comparison, as Markdown or JSON. On this machine's history it shows one card group per agent and model, with the CLI versions and effort levels behind each.
- The test: a month of made-up sessions full of private-looking project names, paths, prompts, code, replies and session ids; none reach any of five forms of the card. A model name that is really a path shows as "other".
- `budgie vitals canary add / run / list / remove`. `run` does nothing without `--yes` and says what it would run and that it uses tokens. Tested with a fake agent only: no real agent was run.
- 3 more tests (39 in all).

**Found on the way:**
- **The report names the session that stood out by its id;** the card says "one session stood out" without it.
- **A canary session would land in the normal history** and count as real work, so canary runs use folders named `vitals-canary-*` and those sessions are left out of everything but the canary.

## Step 6: Package and launch

- npm package, README with a sample report, a week of daily use.
- Public only after a yes.
- **Done when:** `npx <name> report` works on a clean Mac, Linux and Windows machine.

**So far:**
- Version 0.1.0, still private: 20 files, 38 kB packed, no runtime dependencies.
- Made-up sample logs (`scripts/sample-logs.mjs`): a month of Claude Code and Codex sessions where one CLI version reads less and fails more. The README's sample report comes from them, not from real sessions.
- A smoke test (`npm run smoke`): packs the package, runs it with `npx` from the tarball in a throwaway home folder, and checks help, sessions, report (the planted change is flagged and its version named; Codex stays quiet), card, compare and the canary's guard. CI runs it on macOS, Linux and Windows, Node 18 and 22.
- The README rewritten for launch: what it shows, the agents, the commands, what it can't tell you, privacy.
- The launch checklist is in [05 · Licence and launch](05-licence-and-launch.md#launch-checklist).

**What happened instead:** vitals never launched on its own. In 0.2.0 it joined agentbudgie as `budgie vitals`, with its history; see agentbudgie's [roadmap](../04-roadmap.md). The smoke test is now `node scripts/vitals/smoke.mjs`, and CI runs it on Linux and Windows.

## Accuracy

`node scripts/accuracy.mjs` runs the real comparison on made-up months whose answer is known: a 28-day baseline and a 7-day week, 1 to 3 sessions a day, each day's rates wobbling by about ±35% and every count drawn at random. 200 months per scenario.

**What it found, and what changed because of it:**
- **Reads per edit was scored as "lower is worse".** A model that reads only what it needs was called worse. It is now context only. Editing a file the agent never looked at stays a warning sign: blind edits.
- **Search-then-edit counted as a blind edit.** A grep or rg that showed a file's lines now counts as looking at it.
- **The usual range was too narrow.** It treated the baseline's value as exact, so every signal flagged 2 to 4 times more often than it should. The range now draws a made-up baseline as well as a made-up week.
- **Ten signals are checked every week,** so small per-signal error rates add up. With the old settings 30 to 45% of unchanged weeks showed a false "worse". The defaults are now a 99.5% range and at least 5 events behind a flag.

| Setting | Unchanged weeks with a false "worse" | Real changes caught (average) |
|---|---|---|
| 95% range, 3 events, baseline taken as exact (before) | 32% | 80% |
| 99% range, 3 events | 14% | 68% |
| **99.5% range, 5 events (now)** | **7.5%** | **64%** |
| 99.8% range, 5 events | 6% | 57% |

**With the current settings:**

| Scenario | Caught | Right direction | False "worse" on other signals |
|---|---|---|---|
| Nothing changed | - | - | 7.5% |
| Model reads 60% less, same results | - | - | 6.5% (no different from nothing changed) |
| Busy week, 3 sessions a day | - | - | 7.5% |
| 2 session-days only | - | - | 0% (says not enough data) |
| One wild session (errors x8) | - | - | 12.5% |
| Tool errors x1.5 / x2 / x3 | 42% / 91% / 100% | 100% | 2.5 to 7.5% |
| Blind edits x3 / x6 | 30% / 81% | 100% | 6 to 7.5% |
| Give-ups x4 | 88% | 100% | 5.5% |
| Done without proof x1.6 | 26% | 100% | 4.5% |
| Interrupts x2.5 | 36% | 100% | 5% |
| Corrections x4 | 56% | 100% | 3.5% |
| Loops x8 | 78% | 100% | 3% |
| Edits undone x3 | 59% | 100% | 6.5% |
| Tool errors x0.4 (better) | 83%, called better | 100% | 10% |
| New version mid-week, errors x2.5 on it | 83% | 100% | 7% (names the version every time) |
| New kind of work only, errors x2.5 | 100% | 100% | 5% (marked "maybe the work" every time) |

**How to read it:** a flag is almost always pointing the right way, big changes are caught, and about 1 unchanged week in 13 shows a false "worse". Small changes to rare events (blind edits x3, done without proof x1.6) are often missed in a single week: one week holds too few of them to tell. They show up when the change lasts and the weeks add up.

**On real history** (8 weeks, two agents, 14 group-weeks): one flag. Tool errors nearly doubled in a week when a new CLI version and a higher effort level took over almost all the work.

**Limits:** the made-up days are a model of real ones. Real days may wobble more than ±35%, or in streaks, and then false flags would be more common than shown here.

## Later ideas (not planned)

- A team view from several people's cards (numbers only).
- A weekly reminder: "your agent's read-before-edit fell 30% since Tuesday".
- Show the signals next to a budget or usage tool's report.
