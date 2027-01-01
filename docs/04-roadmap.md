# 04 · Roadmap

Each step is one branch (`step-N-short-name`), built in small commits, and ends with something we can see. A step is merged into `main` only when its "done when" is met.

## Step 0: Planning docs ✅

Docs, licence, folder layout.

## Step 1: Count and stop (Claude Code) ✅

- `budgie init` adds the hooks to Claude Code's settings and shows the change first. `budgie uninstall` removes exactly that.
- Read token use from the session file, only the new lines each time.
- Budgets per session: tokens, turns, minutes. Defaults in the config.
- A heads-up to the agent at 50% and 80%. At 100%, tool calls are refused with a one-line reason, and the agent can still write its summary.
- `budgie status` shows the current session's use and limits. `budgie extend` keeps going on purpose (moved here from Step 3: a stop needs a way out).
- Optional status line: saves Claude Code's own cost and 5-hour / weekly limit %, and keeps the user's own status line.
- **Done when:** in a real session with a small budget, the agent gets the heads-ups, is stopped at the limit, and nothing breaks when agentbudgie is broken or missing.

## Step 2: Loop and re-read stops ✅

- The same tool with the same input N times in a row: refuse it, and tell the agent what it's repeating. The count starts again after a 2-minute gap, so polling isn't a loop.
- The same failing command 3 times: refuse it once, with the last error.
- A file read again with no change since the last read: refuse it once, and point to the earlier read.
- Big Bash output (15,000 to 30,000 characters): cut the middle, save the full output to a file, and say where. Other tools: a note.
- Each subagent has its own counts.
- `budgie replay` checks the rules against recorded sessions.
- **Done when:** run against recorded real sessions, it catches the loops we know about and makes no false stops in a normal day's sessions.
- **Result:** 30 days of real sessions (231 files, 92,611 tool calls): 0 loop stops after the 2-minute gap was added (it removed the false ones: the same search hours apart), 2 repeat failures (real), 96 unchanged re-reads (~150k tokens), 235 big outputs cut (~436k tokens). 0.11% of calls would have been refused once. A live Claude Code run confirmed the failure stop and the cut output reach the agent.

## Step 3: Save points ✅

- When a budget stops the session, write `.agentbudgie/savepoint-<time>.md` in the project after the agent's last reply: what was asked, the agent's own summary, files changed, last commands with ok or failed, and `git status`. The folder is git-ignored.
- At the start of the next new session in the project, offer the latest save point to the agent, once.
- `budgie savepoint` writes one by hand.
- **Done when:** a stopped session can be picked up in a new one without re-explaining the task.
- **Result:** a test run in Claude Code with a 3 tool call budget wrote two files and stopped before running the tests. A new session given only "carry on" read the save point, ran the tests (5 pass) and changed nothing that was already done.

## Step 4: Report ✅

- `budgie report` for the latest session, `--session ID`, given files, or `--days N` (only what happened inside those days).
- Tokens (in, out, cache writes, cache reads, weighted), Claude Code's own cost estimate for a session, tool calls, and output by tool.
- Waste: unchanged re-reads, outputs over the cut size, stuck loops, repeat failures, and their share of all tool output. The most re-read files, the most read files, the biggest outputs, the biggest sessions.
- What agentbudgie itself did, from its records, for sessions it guarded.
- One pass over the files; `--json` for scripts.
- **Done when:** on a week of sessions, the report shows where the waste was, and the numbers match the session files.
- **Result:** a week of sessions reports in seconds, and an independent count of the same session files gave the same input, output, cache write and cache read tokens and the same number of tool calls, to the token.

## Step 5: Codex, Gemini CLI and Antigravity CLI

- One rule engine (`src/engine.ts`), small adapters per agent (`src/agents/`). ✅
- Codex through its hooks (`hooks.json`): `budgie init --agent codex`. ✅
- Gemini CLI through its hooks (`settings.json`): `budgie init --agent gemini`. ✅ (tests only, see below)
- Antigravity CLI through its hooks (`hooks.json`): `budgie init --agent antigravity`. ✅
- **Done when:** the Step 1 to 3 checks pass on both.
- **Result, Codex (0.179.0, live):** a 3 tool call budget stopped the task cleanly, the agent wrote what was left, and a save point was written; a new session given only "carry on" finished the task from it; the 4th identical failing call was refused and the 5th let through; a 19k-character output was cut and the agent still read the last line right; tokens and the plan's 5-hour and weekly limits were read from Codex's own file.
- **Result, Gemini CLI (0.74.1):** Google stopped serving free and Google One accounts on Gemini CLI in June 2026, so it couldn't be run live with a personal account. The adapter is checked by tests built from its docs and source.
- **Result, Antigravity CLI (1.6.1, live, free account):** a 3 tool call budget stopped the task cleanly, the agent wrote what was left, and a save point was written; a new session given only "carry on" finished the task from it (4 tests pass); the 4th identical failing call was refused and the 5th let through; tokens read from the transcript matched Antigravity's own totals to the token. Long outputs are already cut by Antigravity itself before the hook sees them, so agentbudgie's cut is checked by tests.

## Step 6: Package and launch

- npm package, Claude Code plugin, README with a demo GIF.
- A week of daily use with no wrong stops.
- Go public only after we say yes (see [05](05-licence-and-launch.md)).
- **Done when:** `npx agentbudgie init` works on a clean Mac, Linux and Windows machine.
- **So far:** the npm package builds itself before packing; a smoke test runs the whole `npx` flow from the packed file (init, a hook call after the npx copy is gone, uninstall) and passes on Mac, and in CI on Linux and Windows with Node 18 and 22. The Claude Code plugin (`.claude-plugin/`, `hooks/hooks.json`) passes `claude plugin validate` and stopped a live test run cleanly with a save point; its marketplace entry points at the npm package, so it works once that's published. The demo GIF is in `docs/demo.gif` (`scripts/demo/` rebuilds it). The week of daily use has started.
- **Found on the way:** Claude Code gives each Bash call a new free-text description, which made every repeat of a command look new, so the loop and repeat-failure rules never matched there (fixed: labels are ignored); tool calls refused together counted as several tries and could end a run outright (now one try per round, and a hard stop writes the save point); a stop that went on could write a second save point; an image read got a "big output" note.

## Step 7: Secrets guard

Coding agents read `.env` files, print keys into tool output and sometimes commit them. Rules written in a prompt don't hold. It goes inside agentbudgie because the hooks, adapters and install are already there; a second tool would mean a second set of hooks in every agent.

- **Block what can't be checked.** Private keys, keystores and credential files (`id_rsa`, `*.pem`, `*.p12`, `~/.aws/credentials`, `.netrc` and the like) can't be shown. Tools that use them without printing them still work (`ssh -i`, a signing tool's `--ks=`). Printing the whole environment (`env`, `printenv`, `export -p`, `console.log(process.env)`) and printing a secret variable (`echo $GITHUB_TOKEN`) are refused too.
- **Hide what can be checked.** A `.env` file printed unchanged (`cat .env`, `grep NAME .env`, the Read tool) is let through, and its secret values are replaced with `[secret hidden by agentbudgie: NAME]` before the agent sees them: agentbudgie reads the same file and knows the exact values. A read that changes or cuts the output (base64, `cut -c`, a partial `sed`, a pipe into a rewrite) or names a file whose folder isn't known (`cat $DIR/.env`) is refused instead, because changed values can't be found. `envFiles: "block"` refuses every `.env` read.
- **Hide keys in any output.** Known key formats (GitHub, GitLab, AWS, Anthropic, OpenAI, Google, Slack, Stripe, npm, private key blocks, passwords in connection URLs and more), and the exact values of secret-named variables in the environment and the project's `.env` files, are hidden in every tool's output. Values stay in the hook's memory for one call; they're never written to disk.
- **Guard commands and commits.** A key typed into a command, sending a secret file over the network or to another machine, copying it to an ordinary file name, and a `git commit` or `git push` that would record a secret file or a key (including files a `git add` in the same command stages) are refused.
- **Fail closed.** If the secrets check itself breaks, the call is refused, and an output that couldn't be checked is hidden. Budgets keep failing open, as before.
- **Rules.** Key formats follow gitleaks' rules (MIT, see [NOTICES.md](../NOTICES.md)). No matching on randomness alone: it stops on hashes, commit ids and lockfiles.
- **`budgie doctor`.** Shows what's installed, what's on, and, per agent, what's enforced and what isn't possible there, with a short self-test.
- **A public bypass corpus.** [test/secrets-corpus.ts](../test/secrets-corpus.ts): about 100 ways an agent could get at a secret, each marked blocked, hidden, allowed or a known gap, all checked by the tests. The guard is for an agent that reads or prints a secret by accident or because a task seems to need it; an agent set on getting a value out can still change it before it's printed, and the corpus says so.
- **Config.** On by default: `"secrets": { "enabled": false }` turns it off; `files` and `allowFiles` add or remove secret file names.
- **Done when:** the bypass corpus passes, a live run on each agent behaves as the corpus says, there are no false stops in a week of daily use, and `doctor` matches what the tests show.
- **So far:** built on all four agents; 87 tests pass. Live runs on Claude Code and Antigravity CLI: `.env` and source files came back with the values hidden (Bash and Read output alike), key files, `printenv` and `cat .env | base64` were refused, a `git add … && git commit` holding a key was refused, and no fake value appeared in the agent's reply. Replayed on a week of real use (41,552 tool calls): the first version would have refused 2.8% of them, nearly all wrongly; after the fixes below it refuses 0.14% (60), each a read that would have printed a value or part of one.
- **Found on the way:** heredoc text was read as commands; a plain `*` was taken to match `.env`; grep patterns were taken for file names; scripts that load `.env` to do their work were refused; agents often strip values themselves (`grep NAME .env | sed 's/=.*/=<set>/'`), which is now let through; the key id in a signed download link (`X-Amz-Credential=`) is an id, not a secret, and hiding it broke the link; `tokenAmount = …` and `process.env.X` looked like secret assignments; and the live run showed `git add x && git commit` slipped past a check of what was already staged.

## 0.1.1: cuts that stick ✅

- **Why:** a check of 567 real cuts from daily use found that 89% were files the agent had printed on purpose (`cat`, `sed -n A,Bp`, `head`), and that after 73% of all cuts the agent read the same file again within its next 4 calls. Only about 22% of the characters cut stayed saved: the rest came back with an extra call. The report's "tokens cut" counted all of it.
- Never cut a file the agent printed on purpose, or JSON.
- Keep the error, failure, warning and diff-header lines from the part that is cut.
- Watch for the agent going back after a cut, and stop cutting that kind of command for the session.
- `budgie report` shows how many cuts the agent went back for and the savings that stuck; cuts recorded before 0.1.1 are flagged.
- **Result:** run over the same 567 cuts, 0.1.1 leaves 523 whole (the agent had gone back for 74% of those). 127 tests; big-output accuracy cases 35 → 48, all right.
- **Not changed, by design:** the loop, repeat-failure and re-read stops refuse once and let a deliberate repeat through. Only budgets and the secrets guard are hard stops.

## 0.2.0: vitals joins ✅

- **Why:** two small tools that both read agent logs are harder to explain and install than one. vitals (built as sessionvitals, never released) joins as `budgie vitals`, with its history.
- **Step 1 ✅** the code and its 25 commits in `src/vitals`, `test/vitals`, `scripts/vitals` and `docs/vitals`; one test run for both (170 tests); vitals' accuracy output unchanged.
- **Step 2 ✅** `budgie vitals report | compare | card | sessions | canary`; data in `~/.agentbudgie/vitals`, with a one-time move from `~/.vitals`; the hook never loads vitals (tested); startup time unchanged.
- **Step 3 ✅** a vitals line at the end of `budgie report`, vitals in `budgie doctor`, the docs and the demo GIF.
- **Step 4 ✅** on real logs, `budgie vitals` gave byte-for-byte the same output as the stand-alone tool (9 commands, plus a cold 7-day read); hook median 35.1 ms before and after; a clean install from the package; a live run in Claude Code; the canary with agentbudgie guarding it (a budget stop is recorded as a failed run). Released 1 Jan 2027.

## 0.2.1: five fixes ✅

- **Why:** a check of edge cases after 0.2.0 on real use (notes kept privately) found five things worth fixing now.
- The secrets guard let no `.env` pipeline through, even one that shows names only (a real wrong stop): `sed` whose every command keeps the name and drops the value, and `awk -F=` that prints `$1`, are now allowed.
- `budgie report` counted 235 cuts from before 0.1.1 as saved; they are now listed apart and not counted.
- The hooks name the Node that ran `budgie init`; with nvm, removing that version breaks them without a word. `budgie doctor` now checks each hook command, and `budgie init` warns.
- The vitals line in `budgie report` could read gigabytes of logs on a first run; over 512 MB unread it is left out with a note.
- `budgie blocks` cut refused commands at 160 characters; it keeps 2,000 now, with `--full`.
- **Result:** 189 tests; refuse-commands accuracy 171 cases, 5 wrong stops (0.2.0's rule: 9 on the same cases). Released 1 Jan 2027.

## Accuracy

How often each rule steps in when it should, and lets a call through when it should. `npm run accuracy` prints the table from [test/accuracy/](../test/accuracy/): 579 hand-labelled cases, each marked "should step in" or "should let through" (secrets in output, `.env` values, commands, file tools, commits, loops, repeat failures, re-reads, big output). A wrong stop is a false positive, a miss is a false negative; precision is stops that were right out of all stops, recall is stops made out of stops that were due. The tests fail if a case marked as a known gap starts passing, so the gap list can't go stale.

| Rule | Cases | Before: wrong stops / misses | After: wrong stops / misses | Precision, recall (after) |
|---|---|---|---|---|
| Secrets: hide in output | 171 | 7 / 18 | 1 / 13 | 98.8%, 86.0% |
| Secrets: `.env` and environment values | 59 | 3 / 9 | 1 / 2 | 96.6%, 93.3% |
| Secrets: refuse commands | 161 | 14 / 18 | 5 / 16 | 94.0%, 83.2% |
| Secrets: refuse file tools | 23 | 0 / 0 | 0 / 0 | 100%, 100% |
| Secrets: refuse commits | 28 | 1 / 0 | 0 / 0 | 100%, 100% |
| Loop | 28 | 3 / 0 | 0 / 0 | 100%, 100% |
| Repeat failure | 20 | 0 / 1 | 0 / 1 | 100%, 90.0% |
| Re-read | 31 | 0 / 2 | 0 / 2 | 100%, 85.7% |
| Big output | 35 | 0 / 1 | 0 / 0 | 100%, 100% |
| **All** | **556** | **28 / 49** (479 right) | **7 / 34** (515 right) | |

"Before" and "After" are the rules as of the secrets guard (Step 7), run against the cases of that time. Since then 0.1.1 added 13 big-output cases (48, all right) and 0.2.1 added 10 command cases (171: 5 wrong stops, 16 misses; 0.2.0's rule had 9 wrong stops on them); all rules now: 579 cases, 538 right. The cases are not a sample of real use, so the numbers say where the rules are weak, not how often they fail in practice. Fixed because the cases showed them:

- A password in a URL with no user name and the `SECRET_KEY`/`SECRET_KEY_BASE` names are now caught; pagination cursors (`continuation_token`) and placeholder keys such as `ghp_xxxx…` are no longer hidden.
- In a `.env` file, a value under a name that clearly says secret (`…PASSWORD`, `…PASSPHRASE`, `…SECRET`, `…TOKEN`, `…API_KEY`) is hidden unless it is an obvious placeholder, so a passphrase of plain words is hidden too; a quoted value with a trailing comment is read; a plain link with no password is not taken for a key.
- A `.env` fed into `curl` or `nc` with `<` is refused; loading one with `export $(…)` or `eval "$(…)"`, text in a quoted heredoc, and a `sed` rewrite from one secret file into another are let through.
- A script handed to a shell (`bash -c "…"`, `bash <<'EOF'`) is now checked like any other command, so `bash -c "base64 FILE"` is refused just as `base64 FILE` is. Inline code (`python -c`, `node -e`, a heredoc to an interpreter) that opens a secret file and encodes it (base64, hex, compression, reversing) is refused; printing the file or parsing it to use a value stays allowed, since the values are hidden in the output. Checked on a week of real commands: refusals went from 69 to 63, and the one new refusal is a heredoc that encodes a `.env`.
- Waiting with `sleep` or `watch` is not a loop; a cut of big output no longer splits an emoji.
- The replay counted a command issued in the same reply as a read as coming after it, which flagged re-reads that a live check would have let through.

Replayed on real history (counts only): over 30 days (about 63,500 tool calls) the loop rule would have stopped 0 times, the repeat-failure rule 5 (all deliberate), and the re-read rule 2 (both images rewritten by a tool the replay can't see, so not stops in live use); big output would have been cut 161 times. A separate pass over a week of Bash output and commands hid 26 results (18 right, 4 wrong because they were pagination cursors, now fixed, and 4 AWS key ids hidden by design) and refused 22 commands (16 right, 3 wrong and now fixed, 3 wrong and left as the guard's design).

Known gaps, not fixed because the fix is a design choice or would cost more false stops: old-format OpenAI keys and a few token formats (Shopify, Discord); names that end in a plain `KEY`; opaque `Bearer`/`Basic` tokens with no name; a flag value after a space (`--token abc`); short passwords and long all-letter secrets in free text; a secret typed into `curl -u`, `mysql -p` or `docker login -p`; uploads of a `.env` by `wget --post-file`, `aws s3 cp` or `gh gist create`; more ways of printing the whole environment (`node -p`, `os.environ.items()`, here-strings); a passphrase in the process environment (the passphrase rule covers `.env` files only); an environment URL named `AUTH…` is hidden whole; `echo $DB_PASSWORD_FILE` is refused. In the guard rules: a run of failures is reset by an unrelated successful call, and a re-read of a range inside an earlier whole-file read counts as new.

## Later ideas (not planned)

- A single binary for machines without Node.
- A shared team budget.
- A small menu bar widget.
