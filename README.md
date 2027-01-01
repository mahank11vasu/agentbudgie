# agentbudgie 🐦

A budgie on your coding agent's shoulder. It squawks before the agent burns your quota.

agentbudgie stops waste **while it happens** in Claude Code, Codex, Gemini CLI and Antigravity CLI: stuck loops, re-reading files that haven't changed, huge command outputs, and long tasks that run past their budget. It also keeps secrets out of what the agent sees: values in `.env` files and keys in any output are hidden, key files and environment dumps are refused, and so are commits that would record a key. It works through the agent's own hooks: no proxy, no API key, no account, nothing leaves your machine.

It also looks back: `budgie vitals` reads the session logs already on your machine and tells you, with numbers, whether the agent has been working differently this week, and what changed at the same time (a new CLI version, model or effort level).

![agentbudgie refusing a test run that failed three times in a row](docs/demo.gif)

**Status:** 0.2.1. Budgets with heads-ups and a clean stop, loop / repeat-failure / re-read stops, big output cut (never a file the agent asked for, and never twice for what it goes back for), save points so a stopped task carries on in a new session, a report of where the tokens went, the secrets guard, and `budgie vitals`. Checked live in Claude Code, Codex and Antigravity CLI; Gemini CLI is checked by tests. See [docs/04-roadmap.md](docs/04-roadmap.md).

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
node build/src/cli.js vitals report   # is the agent working differently this week, and what changed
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

`node build/src/cli.js doctor` shows what the secrets guard enforces on each agent. `node build/src/cli.js blocks` lists what it refused in the last 7 days and why (values hidden), so a wrong stop is easy to spot; long commands are shortened there, and `--full` shows them whole. To turn it off, put `"secrets": { "enabled": false }` in `~/.agentbudgie/config.json`. Every bypass tried, and what happens to it, is in [test/secrets-corpus.ts](test/secrets-corpus.ts).

## Is it working differently this week? (`budgie vitals`)

"It got worse this week" is one of the most common things people say about coding agents. Sometimes a model, a CLI release or a default really did change; sometimes the work changed. `budgie vitals` checks this week against your own usual, from the logs your agents already keep. It only reads them, it needs no hooks, and it works on history from before you installed agentbudgie.

![budgie vitals flagging more failed tool calls after a CLI update, on made-up logs](docs/vitals/demo.gif)

From made-up logs (`node scripts/vitals/sample-logs.mjs <folder>` writes them), where CLI 2.1.41 arrived this week:

```
Claude Code claude-opus-5-5: 14 session-days this week, 56 before.
signal              this week              usual  usual range
blind edits         18.9% of edits         13.2%  6.9% – 20.8%  normal
tool errors         8.3 per 100 calls      3.1    1.2 – 4.9     ▲ higher 171% (worse)
edits undone        0.0% of edits          0.0%   0.0% – 0.0%   normal
  (7 more signals)
1 signal outside the usual range (1 worse, 0 better).
What changed in the same time:
  version 2.1.41: 100% of the work here, 0% before
```

And `budgie report` ends with:

```
vitals: worse than your usual this week: tool errors ▲ 171% (Claude Code claude-opus-5-5). At the same time: version 2.1.41 on 100% of this week's work (0% before). See budgie vitals report.
```

```
budgie vitals report                          this week against the 28 days before, per agent and model
budgie vitals compare --version A B           two versions side by side (also --model, --effort, --agent)
budgie vitals sessions --signal blind-edits   the sessions behind a number, worst first, to check by hand
budgie vitals card                            the report as a numbers-only card, to paste into an issue
budgie vitals canary                          optional: re-run small tasks of your own (uses tokens; off until used)
```

- Each agent and model is compared only with its own past. A flag needs enough data on both sides, a change of at least 25%, at least 5 events, and more than one session behind it; otherwise it says "normal" or "not enough data".
- It shows what changed with a flag, not the cause. When a flag doesn't hold on the projects both weeks share, it says "may be the work".
- The line at the end of `budgie report` reads only what vitals has cached plus what's new; before the first `budgie vitals` run it just says how to start.
- It keeps only counts, in `~/.agentbudgie/vitals/`. The card has numbers only: no prompts, code, paths or project names.

The signals, how the usual range is worked out, how often it's right, and what each agent's log can't give: [docs/vitals](docs/vitals/README.md).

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
| | [vitals](docs/vitals/README.md) | `budgie vitals`: signals, baselines and flags, accuracy, each agent's logs |

## Layout

```
src/       the hook command, the rules, the CLI
src/vitals budgie vitals (reads logs only; the hook never loads it)
test/      tests with made-up session files
docs/      everything above
```

## Licence

MIT, see [LICENSE](LICENSE). Key formats follow gitleaks' rules: see [NOTICES.md](NOTICES.md).
