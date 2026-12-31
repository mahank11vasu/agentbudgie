# agentbudgie 🐦

A budgie on your coding agent's shoulder. It squawks before the agent burns your quota.

agentbudgie stops waste **while it happens** in Claude Code, Codex, Gemini CLI and Antigravity CLI: stuck loops, re-reading files that haven't changed, huge command outputs, and long tasks that run past their budget. It also keeps secrets out of what the agent sees: values in `.env` files and keys in any output are hidden, key files and environment dumps are refused, and so are commits that would record a key. It works through the agent's own hooks: no proxy, no API key, no account, nothing leaves your machine.

![agentbudgie refusing a test run that failed three times in a row](docs/demo.gif)

**Status:** 0.1.1. Budgets with heads-ups and a clean stop, loop / repeat-failure / re-read stops, big output cut (never a file the agent asked for, and never twice for what it goes back for), save points so a stopped task carries on in a new session, a report of where the tokens went, and the secrets guard. Checked live in Claude Code, Codex and Antigravity CLI; Gemini CLI is checked by tests. See [docs/04-roadmap.md](docs/04-roadmap.md).

## Install

```bash
npx agentbudgie init                      # Claude Code: hooks and status line in ~/.claude/settings.json
npx agentbudgie init --agent codex        # or --agent gemini, --agent antigravity
```

Or as a Claude Code plugin (hooks only; `budgie init` also adds the status line):

```
/plugin install agentbudgie --marketplace mahank11vasu/agentbudgie
```

With both, the plugin's hooks step aside, so nothing is counted twice. Needs Node 18 or later.

## Try it (from this repo)

```bash
npm install && npm run build
node build/src/cli.js init --project /path/to/a/test/project   # shows the change, asks first
node build/src/cli.js init --agent codex                        # or --agent gemini, --agent antigravity
node build/src/cli.js status
node build/src/cli.js extend 200k
node build/src/cli.js savepoint        # write a save point for the latest session
node build/src/cli.js report           # where the latest session's tokens went, and the waste
node build/src/cli.js report --days 7  # the same for a week
node build/src/cli.js replay --days 7  # what the rules would have caught in your recent sessions
node build/src/cli.js uninstall --project /path/to/a/test/project
```

What the agent says when it hits a budget (a test run in Claude Code, budget of 2 tool calls):

> I read f1.txt and f2.txt, but I haven't read f3.txt, f4.txt or f5.txt. The session's tool-call budget (2 of 2) is used up, so further tool calls are paused until you raise it.

A save point is written in the project (`.agentbudgie/`, git-ignored), and the next new session is offered it: "carry on" is enough.

![agentbudgie hiding the secret values in a .env the agent reads](docs/demo-secrets.gif)

What the agent sees when it reads a `.env` (a test run in Claude Code, fake keys):

```
PORT=3000
STRIPE_SECRET_KEY=[secret hidden by agentbudgie: STRIPE_SECRET_KEY]
DB_PASSWORD=[secret hidden by agentbudgie: DB_PASSWORD]
PUBLIC_URL=https://example.com
```

`node build/src/cli.js doctor` shows what the secrets guard enforces on each agent. `node build/src/cli.js blocks` lists what it refused in the last 7 days and why (values hidden), so a wrong stop is easy to spot. To turn it off, put `"secrets": { "enabled": false }` in `~/.agentbudgie/config.json`. Every bypass tried, and what happens to it, is in [test/secrets-corpus.ts](test/secrets-corpus.ts).

## Docs

| # | Doc | What it covers |
|---|---|---|
| 00 | [Overview](docs/00-overview.md) | The problem, who it's for, what v1 does and doesn't do |
| 01 | [Ground rules](docs/01-ground-rules.md) | Local only, never make things worse, honest numbers |
| 02 | [How it works](docs/02-how-it-works.md) | Hooks, token counting, the rules, config |
| 03 | [Tech stack](docs/03-tech-stack.md) | What we use and why |
| 04 | [Roadmap](docs/04-roadmap.md) | Steps 0 to 7, each with a "done when" |
| 05 | [Licence and launch](docs/05-licence-and-launch.md) | MIT, private first, who we're up against |
| 06 | [Dev setup](docs/06-dev-setup.md) | How to build, test and try it safely |

## Layout (from Step 1)

```
src/       the hook command, the rules, the CLI
test/      tests with made-up session files
docs/      everything above
```

## Licence

MIT, see [LICENSE](LICENSE). Key formats follow gitleaks' rules: see [NOTICES.md](NOTICES.md).
