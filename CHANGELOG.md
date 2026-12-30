# Changelog

## 0.1.0 (not released yet)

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
