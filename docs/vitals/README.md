# Vitals (working name)

A local check-up for your coding agent. It reads the session logs your agents already keep and tells you, with numbers, when the agent started working differently: reading less before it edits, giving up more often, getting interrupted more, looping more. And what changed at the same time: a new CLI version, a new model, a lower effort setting.

No proxy, no account, no model calls. Nothing leaves your machine.

**Status:** Step 5 in progress: it reads Claude Code, Codex, Gemini CLI and Antigravity CLI logs, works out ten signals (read before edit, give-up phrases, done without proof, corrections, loops, ...) and reports this week against your usual, per agent and model, with what changed at the same time. `vitals card` turns that into a numbers-only card to paste into an issue, and an optional canary re-runs small tasks of your own. See [docs/04-roadmap.md](docs/04-roadmap.md).

```bash
npm install && npm run build
node build/src/cli.js report              # this week against the 28 days before
node build/src/cli.js compare --effort high medium
node build/src/cli.js compare --agent claude codex   # two agents side by side
node build/src/cli.js card                # the report as a numbers-only Markdown card
node build/src/cli.js card --version 2.1.329 2.1.336
node build/src/cli.js sessions            # last 30 days, one line per session
node build/src/cli.js sessions --signal read-before-edit   # the sessions behind one signal, worst first
node build/src/cli.js sessions --days 7 --agent codex --all --json
```

## Docs

| # | Doc | What it covers |
|---|---|---|
| 00 | [Overview](docs/00-overview.md) | The problem, what Vitals is, who it's for, what v1 does and doesn't do |
| 01 | [Ground rules](docs/01-ground-rules.md) | Local and read-only, no verdict without enough data, numbers only when shared |
| 02 | [How it works](docs/02-how-it-works.md) | Readers, the signals, baselines, how a change is flagged |
| 03 | [Tech stack](docs/03-tech-stack.md) | What we use and why |
| 04 | [Roadmap](docs/04-roadmap.md) | Steps 0 to 6, each with a "done when" |
| 05 | [Licence and launch](docs/05-licence-and-launch.md) | MIT, private first, name, who else is in this space |
| 06 | [Dev setup](docs/06-dev-setup.md) | How to build, test and try it safely |

## Licence

MIT, see [LICENSE](LICENSE).
