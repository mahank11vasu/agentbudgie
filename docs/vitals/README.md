# budgie vitals

A local check-up for your coding agent, part of agentbudgie (`budgie vitals`). It began as its own tool, sessionvitals, and joined agentbudgie in 0.2.0; these docs are its design record.

It reads the session logs your agents already keep and tells you, with numbers, when the agent started working differently (editing files it never looked at, failing more tool calls, getting interrupted more, looping) and what changed at the same time: a new CLI version, a new model, a different effort setting.

No proxy, no account, no model calls. It only reads, and nothing leaves your machine.

## Why

"It got worse this week" is one of the most common things people say about coding agents. Sometimes a model, a CLI release or a default really did change; sometimes the work changed. The evidence is already on your disk: every session log records what the agent read, edited and ran, what failed, when you stopped it, and which model and version ran it. Vitals turns that into a weekly check against your own normal.

## What it looks like

![budgie vitals flagging more failed tool calls after a CLI update, on made-up logs](demo.gif)

A report from made-up logs (`node scripts/vitals/sample-logs.mjs <folder>` writes them), where CLI 2.1.41 arrived this week:

```
This week (26 Dec – 1 Jan) against the 28 Nov – 25 Dec before it. Main sessions.

Claude Code claude-opus-5-5: 14 session-days this week, 56 before.
signal              this week              usual  usual range
read before edit    1.5 per edit           2.2                  for context
blind edits         18.9% of edits         13.2%  6.9% – 20.8%  normal
give-up phrases     0.00 per 100 replies   0.00   0.00 – 0.00   normal
done without proof  45% of "done"          37%    20% – 56%     normal
interrupts          0.00 per hour          0.00   0.00 – 0.00   normal
corrections         0.00 per 10 prompts    0.00   0.00 – 0.00   normal
tool errors         8.3 per 100 calls      3.1    1.2 – 4.9     ▲ higher 171% (worse)
loops               0.00 per 100 calls     0.00   0.00 – 0.00   normal
edits undone        0.0% of edits          0.0%   0.0% – 0.0%   normal
work per prompt     14.6 calls per prompt  14.4                 for context
1 signal outside the usual range (1 worse, 0 better).
What changed in the same time:
  version 2.1.41: 100% of the work here, 0% before

Codex gpt-6: 7 session-days this week, 28 before.
  (the same table)
Nothing outside the usual range.
```

- Each agent and model is compared only with its own past: like with like.
- The usual range is how far a week of the same size usually lands from the baseline, counting the wobble of both, so a small week gets a wider range.
- A flag needs enough data on both sides, a change of at least 25%, at least 5 events behind it, and it must not come from one session. Otherwise it says "normal" or "not enough data".
- "What changed" lists versions and effort levels that make up much more of this week's work than before.
- Reads per edit is shown for context only: a model that reads just what it needs isn't worse. Editing a file it never looked at is, and that's "blind edits".
- How often it's right, on made-up months with a known answer: big changes are caught 80 to 100% of the time, every flag points the right way, and about 1 week in 13 with no change shows a false "worse". See [docs/04](04-roadmap.md#accuracy).

`budgie vitals card` prints the same as a short Markdown card with numbers only, to paste into an issue or a post.

## Agents

| Agent | Logs it reads |
|---|---|
| Claude Code | `~/.claude/projects/` |
| Codex | `~/.codex/sessions/` (compressed sessions too) |
| Gemini CLI | `~/.gemini/tmp/*/chats/` |
| Antigravity CLI | `~/.gemini/antigravity-cli/brain/` |

Some logs leave things out: Gemini CLI and Antigravity CLI don't record the CLI version, and Antigravity doesn't record the project folder or interrupts. The full table is in [How it works](02-how-it-works.md#what-each-agents-log-cant-give).

## Commands

```
budgie vitals report                          this week against the 28 days before, per agent and model
budgie vitals compare --version A B           two versions side by side (also --model, --effort, --agent)
budgie vitals sessions --signal blind-edits   the sessions behind a number, worst first, to check by hand
budgie vitals card                            the report as a numbers-only card (also with --version A B, ...)
budgie vitals canary                          optional: re-run small tasks of your own (uses tokens; off until used)
budgie vitals help                            every option
```

## The signals

Read before edit (for context) · blind edits · give-up phrases · done without proof · interrupts · corrections · tool errors · loops · edits undone · work per prompt (for context).

Each is a count or ratio you can work out from the log yourself. The phrase and command lists are in [src/phrases.ts](../../src/vitals/phrases.ts), and the definitions in [How it works](02-how-it-works.md#signals-first-set).

## What it can't tell you

- **Why.** It shows that a signal moved and what changed with it, not the cause. Your work changing (a new project, harder tasks) can move signals too; when a flag doesn't hold on the projects both weeks share, the report says so.
- **Quality of the code.** The signals are habits that go with good and bad sessions, not a grade.
- **Anything with little data.** With a few sessions a week it will mostly say "not enough data", and that's the honest answer.
- **Other people's agents.** It compares you with yourself only.

## Privacy

Vitals reads logs and writes only a cache under `~/.agentbudgie/vitals/`: per log file, how far it was read, counts, fingerprints (agent, model, version, effort) and short hashes of the files and calls it has seen. No prompts, replies, code or file names. The card holds numbers and fingerprints only, and a test checks that no project name, path, prompt, code or session id gets into it.

## Install

It comes with agentbudgie: nothing else to install.

```bash
npx agentbudgie vitals report     # or, with agentbudgie installed: budgie vitals report
```

From the source:

```bash
npm install && npm run build
node build/src/cli.js vitals report
```

Node.js 18 or newer, on macOS, Linux or Windows. On Node before 22.15, Codex's compressed sessions need the `zstd` command.

An old `~/.vitals` from the stand-alone sessionvitals is moved to `~/.agentbudgie/vitals` the first time `budgie vitals` runs (only if the new folder is empty; a `MOVED.txt` is left behind).

## Docs

| # | Doc | What it covers |
|---|---|---|
| 00 | [Overview](00-overview.md) | The problem, what Vitals is, who it's for |
| 01 | [Ground rules](01-ground-rules.md) | Local and read-only, no verdict without enough data, numbers only when shared |
| 02 | [How it works](02-how-it-works.md) | Readers, signals, baselines, flags, the card and the canary |
| 03 | [Tech stack](03-tech-stack.md) | What it's built with and why |
| 04 | [Roadmap](04-roadmap.md) | Steps 0 to 6, what each found, and how often it's right |
| 05 | [Licence and launch](05-licence-and-launch.md) | MIT, name, the launch checklist (from before it joined agentbudgie) |
| 06 | [Dev setup](06-dev-setup.md) | How to build, test and try it safely |

## Licence

MIT, see [LICENSE](../../LICENSE).
