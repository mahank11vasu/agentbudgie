# 01 · Ground rules

## 1. Local only

- No network calls. No telemetry, no "anonymous usage stats", no update checks.
- Session data (token counts, file paths, commands) stays in `~/.agentbudgie/` on the user's machine.
- The report reads the agent's own session files. It never copies prompts or file contents anywhere.

## 2. Never make things worse

- If agentbudgie crashes, or can't read its config or state, the agent carries on as if agentbudgie weren't there. A broken guard must never block work.
- Every stop says why, in one line, and how to continue (`budgie extend`, or raise the limit in the config).
- A hook must be fast: under 100 ms. Anything slow (the full report) runs only when the user asks.
- No surprise edits: `init` shows exactly what it will add to the agent's settings, and `uninstall` removes exactly that.

## 3. Honest numbers

- Token counts come from the agent's own session records, not estimates, wherever the agent writes them.
- Where we estimate (dollars, or tokens for agents that don't record them), the output says "estimate".
- We never guess a plan's 5-hour or weekly limit. We show it only where the agent itself reports it (Claude Code's status line).

## 4. Small

- Zero runtime dependencies. One package, a few files.
- Plain config: one JSON file with comments explained in the docs.
- Each feature can be turned off on its own.

## 5. Open source

- MIT licence. The repo stays private while we build it, and goes public only when we say so.
- No secrets, keys or personal session files in the repo. Test fixtures are made-up sessions.

## Real sessions stay private

- Real session files are read on the user's machine only. They are never committed, copied into tests, or quoted in docs.
- Docs and commit messages give results from real sessions as numbers only: no project names, session titles, session IDs, file paths or prompt text.
- Test session files are made up.
