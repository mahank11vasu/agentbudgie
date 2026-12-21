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

## Step 7: Secrets guard (planned, not started)

Coding agents read `.env` files, print keys into tool output and sometimes commit them. Rules written in a prompt don't hold. It goes inside agentbudgie because the hooks, adapters and install are already there; a second tool would mean a second set of hooks in every agent.

- **Block secret file reads.** `.env*`, key files (`*.pem`, `id_rsa`, `*.p12`), cloud credential files and the like, by path pattern. The same check covers the shell ways around it: `cat`, `head`, `grep -r`, `cp`/`mv` to a new name, `printenv`, `env`, `set`, `echo $VAR`. A list of allowed files (`.env.example`) avoids false stops.
- **Redact secrets in tool output.** Known key formats are replaced with `[secret: name]` before the agent sees them:
  - Claude Code: `updatedToolOutput` on PostToolUse.
  - Antigravity CLI: `overwriteResult` on PostToolUse.
  - Gemini CLI: whatever its after-tool hook allows (to check).
  - Codex: no output rewrite, so only by refusing the call or wrapping the command. The docs say so.
- **Exact-value redaction.** Values of the secret-looking variables in the current environment and in the project's `.env` files are matched exactly, so a key with no known format is still caught. Values are kept only as hashes in memory, never written to disk.
- **Guard commands and commits.** Refuse a command that puts a secret on the command line (`curl -H "Authorization: Bearer sk-..."`, `export KEY=...`), and a `git commit` / `git push` whose staged diff contains one.
- **Fail closed.** If the secrets check itself errors, the call is refused with a clear note, not let through. Budgets keep failing open, as now.
- **Rules.** Key formats adapted from gitleaks (MIT), listed in a NOTICES file. Nothing from AGPL or non-OSI licensed scanners. No entropy-only matching on hex or base64 strings: it stops on hashes, commit ids and lockfiles.
- **`budgie doctor`.** Shows, per agent, which protections are enforced, which only warn and which aren't possible on that agent. No overclaiming in the README either.
- **A public bypass corpus.** A test file of ways an agent could get around the guard (shell tricks, encodings, renames, subshells, scripts). Each one is either caught or listed as a known gap.
- **Config.** On by default once released, with `secrets: false` to turn it off, plus extra paths and patterns.
- **Done when:** the bypass corpus passes on all four agents (or each gap is written down), there are no false stops in a week of daily use, and `doctor` output matches what the tests show.

## Later ideas (not planned)

- A single binary for machines without Node.
- A shared team budget.
- A small menu bar widget.
