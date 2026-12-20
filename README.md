# agentbudgie 🐦

A budgie on your coding agent's shoulder. It squawks before the agent burns your quota.

agentbudgie stops waste **while it happens** in Claude Code (then Codex and Gemini CLI): stuck loops, re-reading files that haven't changed, huge command outputs, and long tasks that run past their budget. It works through the agent's own hooks: no proxy, no API key, no account, nothing leaves your machine.

**Status:** planning. Nothing is built yet. Step 1 is next (see [docs/04-roadmap.md](docs/04-roadmap.md)).

## Docs

| # | Doc | What it covers |
|---|---|---|
| 00 | [Overview](docs/00-overview.md) | The problem, who it's for, what v1 does and doesn't do |
| 01 | [Ground rules](docs/01-ground-rules.md) | Local only, never make things worse, honest numbers |
| 02 | [How it works](docs/02-how-it-works.md) | Hooks, token counting, the rules, config |
| 03 | [Tech stack](docs/03-tech-stack.md) | What we use and why |
| 04 | [Roadmap](docs/04-roadmap.md) | Steps 0 to 6, each with a "done when" |
| 05 | [Licence and launch](docs/05-licence-and-launch.md) | MIT, private first, who we're up against |
| 06 | [Dev setup](docs/06-dev-setup.md) | How to build, test and try it safely |

## Layout (from Step 1)

```
src/       the hook command, the rules, the CLI
test/      tests with made-up session files
docs/      everything above
```

## Licence

MIT, see [LICENSE](LICENSE).
