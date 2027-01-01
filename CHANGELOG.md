# Changelog

## 0.2.1 (not released yet)

Five fixes from a check of edge cases after 0.2.0.

- The secrets guard lets through a `.env` pipeline that only shows names, such as
  `sed 's/=.*//' .env` or `awk -F= '{print $1}' .env`. Anything that could still print a value is refused as before.
- `budgie report` no longer counts cuts from before 0.1.1 as saved: they are listed apart,
  since that version didn't notice when the agent went back for what was cut.
- `budgie doctor` checks that each hook command's Node and agentbudgie copy still exist, and says so
  when Node comes from a version manager such as nvm (removing that version breaks the hooks;
  `budgie init` again fixes it). `budgie init` says the same.
- The vitals line in `budgie report` is left out, with a note, when more than 512 MB of session logs
  are still unread, so the report stays quick.
- `budgie blocks` keeps refused commands up to 2,000 characters (was 160) and `--full` shows them whole.

## 0.2.0 (1 Jan 2027)

vitals joins agentbudgie. `budgie vitals` reads the session logs your agents already keep and says,
with numbers, whether the agent has been working differently this week, and what changed with it.

- `budgie vitals report | compare | card | sessions | canary` (from sessionvitals, which was never released).
- `budgie report` ends with one line from vitals; `budgie doctor` shows where vitals keeps its data.
- vitals keeps its data in `~/.agentbudgie/vitals`; an old `~/.vitals` is moved there once.
- The hook never loads vitals' code, so it is exactly as fast as before.

## 0.1.1 (31 Dec 2026)

Big-output cuts that stick. A check of real use found that most cuts were files the agent had
printed on purpose, and that the agent usually read them again right after, so the cut saved little.

- A file the agent printed on purpose (`cat`, `sed -n`, `head`, `tail`, `jq` on a file,
  `git show REV:path`, `grep` in one file) and JSON output are never cut.
- Lines from the cut part that look like errors, failures, warnings or diff headers are kept.
- If the agent goes back for what was cut, that kind of command isn't cut again in the session.
- `budgie report` shows how many cuts the agent went back for, and only the savings that stuck.
- Commands are split on `;`, `&&` and `|` outside quotes only.

## 0.1.0 (30 Dec 2026)

First release.

- Budgets per session (tokens, steps, prompts, time, cost) with heads-ups and a clean stop;
  `budgie extend` to keep going on purpose, and a status line.
- Stops while it happens: stuck loops, the same failure repeated, and re-reading files that
  haven't changed.
- Big outputs cut down before the agent reads them.
- Save points: a stopped task carries on in a new session.
- `budgie report`: where the tokens went and how much was waste, for one session or the last
  N days. `budgie replay` plays recorded sessions through the rules.
- Secrets guard: values in `.env` files and keys in any output are hidden; key files and
  environment dumps are refused, and so are commands and commits that would record a key.
  `budgie blocks` lists every refusal, to check none were wrong stops.
- Agents: Claude Code (hooks, status line, plugin), Codex, Gemini CLI and Antigravity CLI.
  `budgie doctor` shows what each one enforces.
- `budgie init` and `budgie uninstall`: add and remove exactly agentbudgie's own settings.
