# 02 · How it works

agentbudgie is a few small commands that the coding agent runs at fixed points: before a tool call, after a tool call, when the user sends a prompt, and when the agent stops. The agents call these points **hooks**. Each command reads a small JSON message, checks the rules, writes a small state file, and answers "carry on", "carry on, and here's a note", or "no, because…".

Claude Code came first (Steps 1 to 4). Codex, Gemini CLI and Antigravity CLI use the same rules (Step 5): `src/engine.ts` holds the rules, and each agent has a small adapter in `src/agents/` that turns its hook input into the engine's events and the engine's answers back into its own format.

## Other agents

| | Claude Code | Codex | Gemini CLI | Antigravity CLI |
|---|---|---|---|---|
| Install | `budgie init` | `budgie init --agent codex`, then trust the hooks in Codex's `/hooks` | `budgie init --agent gemini` | `budgie init --agent antigravity` |
| Hooks file | `~/.claude/settings.json` | `~/.codex/hooks.json` | `~/.gemini/settings.json` | `~/.gemini/config/hooks.json` (one entry named `agentbudgie`) |
| Tokens from | the session file | the rollout file's running total | the chat file | the transcript, one line per model call (hooks carry no tokens) |
| Plan limit % | status line | the rollout file | – | – (`agy usage` shows it) |
| Big output | rewritten in place | replaced with the cut text | replaced with the cut text | rewritten in place (Antigravity already cuts outputs over about 10k characters itself) |
| Failed commands | reported as failures | not told apart (output only), so repeats are caught as loops | reported as failures | reported as failures (exit code in the result) |
| Re-reads | Read tool | no Read tool (files are read with shell commands) | read_file | read_file |
| End-of-batch checks | PostToolBatch | after each tool | after each tool | before the next model call (PreInvocation) |

Gemini CLI stopped serving free and Google One accounts in June 2026 (it still works with a paid API key or a company licence), so its adapter is checked by tests built from its docs and source, not live. Google's replacement for free accounts is Antigravity CLI, which runs live with a free account.

Antigravity has no prompt event: its PreInvocation hook runs before every model call, so the first call of a turn is taken as the prompt and the later ones as the end of a batch of tool calls. A held prompt or a hard stop is an error step plus `terminationBehavior: "terminate"`.

## The pieces

```
src/
  cli.ts            budgie init | uninstall | status | extend | savepoint | report | replay
  engine.ts         the rules, shared by every agent
  agents/           one small adapter per agent: claude.ts, codex.ts, gemini.ts, antigravity.ts
  hook.ts           entry point for every hook call: read stdin, run rules, answer
  rules/            budget, loops, re-reads, big output, save point
  usage.ts          token counting (status line snapshot, then session file)
  state.ts          per-session state in ~/.agentbudgie/sessions/<id>.json
  config.ts         defaults + ~/.agentbudgie/config.json + <project>/.agentbudgie.json
  agents/claude.ts  Claude Code: hook input and output shapes, settings install
```

## Which hooks we use (Claude Code)

| Hook | When | What agentbudgie does |
|---|---|---|
| `SessionStart` | A session starts or resumes | Creates the session state. A new session (not a resume) is offered the latest save point from another session in the project, once, if it's under 7 days old. |
| `UserPromptSubmit` | The user sends a prompt | Counts a user turn and keeps the prompt for the save point. Adds a short budget note if over 50%. |
| `PreToolUse` | Before each tool call | Budget, loop and re-read checks. Refuses the call if a limit is hit, with a one-line reason the agent sees. |
| `PostToolUse` | After each tool call | Records the call and its result size. Trims an oversized Bash output (head and tail, the full output saved to a file). |
| `PostToolBatch` | After a batch of tool calls | Updates token counts. Gives the heads-ups. At 100%, tells the agent once that tools are now refused, so it can write its summary. If it keeps trying tools (3 refusals), stops the loop outright. |
| `SubagentStop` | A subagent finishes | Adds the subagent's tokens, read from its own session file, once. |
| `Stop` | The agent finishes its turn | Keeps the agent's last reply. If the budget stopped the session, writes the save point (once per stop), so it includes the agent's own summary. |
| status line | Every screen refresh | Optional. Saves Claude Code's own numbers (context, cost, 5-hour and weekly limit %) for the hooks to read. |

What the agent sees when stopped: the refusal reason, for example:

> agentbudgie: this session's budget of 400k tokens is used up (412k). Write a short summary of what's done and what's left, then stop. The user can run `budgie extend 100k` to continue.

## Counting tokens

We use two sources, in this order:

1. **The status line snapshot (documented).** Claude Code sends its status line command a JSON message with the context size, the session's total input and output tokens, its cost, and on Pro, Max and Ultra plans the 5-hour and weekly limit used, as a percentage. `budgie init` can install a status line command that saves this to the session state, and then runs the user's own status line command if they had one, so their status line stays the same.
2. **The session file (best effort).** Claude Code's session file records each reply's token use (`input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`). The docs say this format is internal and can change in any release, so we read it carefully: only new lines since the last read, each reply counted once (by message id), and missing fields are skipped, not fatal. If neither source works, budgets based on turns and minutes still work.

**The session file trails the hooks.** Claude Code writes a reply's token numbers a moment after the hooks for that reply run, so the count is about one reply behind and catches up at the next hook. `budgie status` catches up before it shows anything. For a budget this doesn't matter: the stop comes one reply later at most.

**Weighted tokens.** Cache reads are cheap. Counting them like fresh input would make budgets run out too early. The default budget counts `input + cache writes + output + 10% of cache reads`, close to how they're priced. This can be changed in the config.

## The rules

**Budget.** Limits on weighted tokens, user prompts, tool calls, active minutes (a gap over 5 minutes is a break, not work), the agent's own cost estimate, and the plan's 5-hour or weekly limit % (Claude Code status line only). Notes to the agent at 50% and 80%. At 100%: tool calls are refused with the reason, the agent is told once so it can write a short summary, and the user's next prompt is held back with how to continue (`budgie extend 200k`, `20 steps`, `30m`…). Plan limit stops can't be extended, only raised in the config or waited out.

**Loop stop.** The same tool with the same input (compared by hash) N times in a row (default 4), or the same Bash command failing 3 times. The next call is refused with what's repeating and a suggestion. A different call resets the count, and so does a gap of over 2 minutes (the same call minutes apart is polling or a scheduled check, not a loop).

**Re-read stop.** A `Read` of a file whose size and modified time haven't changed since the last full read gets refused once, with "you read this at step 12; it hasn't changed". If the agent asks again right away, it's allowed. Reading a different range of the file is always allowed.

**Big output.** A Bash output over the limit (default 15,000 characters) is cut to the first and last parts, with a line saying how much was cut and where the full output was saved. The agent can read that file in parts if it really needs it. Lines from the cut part that look like errors, failures, warnings or diff headers (`diff --git`, `@@`) are kept under that line (up to 40 lines), so a failure in the middle of a long test run isn't lost. Other tools' big outputs get a note only. Claude Code already saves Bash output over about 30,000 characters to a file and shows a short preview, so agentbudgie leaves those alone: the waste it can still cut is between 15,000 and 30,000.

Some output is never cut, because the agent would only fetch it again:

- **A file the agent printed on purpose:** `cat`, `sed -n 120,300p`, `head`, `tail`, `jq` on a file, `git show REV:path`, or `grep` in one named file. It asked for exactly that text. (A search through folders, like `grep -rn`, can still be cut.)
- **JSON:** a cut can't be parsed.
- **A kind of command the agent already went back for.** For 4 calls after a cut, agentbudgie watches for the agent reading the saved output, reading a file the command named, or running the same command again narrowed down (`| grep`, `| tail`). If it does, the cut saved nothing, and that kind of command (`npm test`, `git diff`, `./build.sh`) is left whole for the rest of the session. The report counts only the cuts that stuck.

**Report.** `budgie report` shows where a session's tokens went: totals, output by tool, the waste the rules find, the most read files, the biggest outputs, and what agentbudgie did. `--days 7` covers a week, counting only what happened in it. Claude Code's cost estimate is shown for whole sessions only, because it's recorded per run of the program, not per day. It reads the session files on your machine and prints to your terminal; nothing is saved or sent.

**Replay.** `budgie replay [--days N]` plays recorded Claude Code sessions through the loop, failure, re-read and big-output rules and shows what would have been caught, with examples. It changes nothing.

**Save point.** When a budget stops the session, after the agent's last reply: `.agentbudgie/savepoint-<time>.md` in the folder the session started in. It has the first prompt and the latest few, the agent's last reply (usually its own summary of what's done and left), the files changed through the edit tools, the last 15 Bash commands with ok or FAILED, and `git status`. The folder gets a `.gitignore` of `*`, because a save point can hold prompts and paths. The next new session in that project is told where it is and to read it if the request carries on that work, so "carry on" is enough. `budgie savepoint` writes one by hand. Turn it all off with `"savePoints": false`.

## Settings and config

`budgie init` adds these hooks to Claude Code's settings: the user's `~/.claude/settings.json`, or with `--project`, that project's `.claude/settings.local.json`. It shows the change before writing it, and keeps a backup. `budgie uninstall` removes only our entries.

Config, read in this order (later ones win): built-in defaults, `~/.agentbudgie/config.json`, `<project>/.agentbudgie.json`.

Defaults, chosen to stop runaway sessions without getting in the way of normal ones:

```json
{
  "enabled": true,
  "budget": {
    "tokens": 2000000,
    "turns": null,
    "steps": 400,
    "minutes": 120,
    "usd": null,
    "fiveHourPercent": 95,
    "weeklyPercent": null,
    "warnAt": [50, 80]
  },
  "loops": { "sameCall": 4, "sameFailure": 3 },
  "reReads": true,
  "savePoints": true,
  "bigOutput": { "bashChars": 15000, "headShare": 0.4, "noteChars": 60000 },
  "weights": { "input": 1, "output": 1, "cacheWrite": 1, "cacheRead": 0.1 },
  "secrets": {
    "enabled": true,
    "blockFiles": true,
    "envFiles": "hide",
    "redact": true,
    "guardCommands": true,
    "guardCommits": true,
    "files": [],
    "allowFiles": []
  }
}
```

`envFiles`: `"hide"` lets a `.env` printed unchanged through with its secret values hidden; `"block"` refuses every `.env` read. `files` adds secret file names or globs (`"config/prod.yml"`); `allowFiles` marks names that aren't secret after all (`".env.test"`).


`null` means no limit. Every rule can be turned off.

## Safety

- If our command crashes, times out, or can't read its files, it exits quietly with "carry on". A broken agentbudgie never blocks the agent.
- Hooks can run at the same time, so state files are written by write-to-temp-then-rename, and each rule reads only its own part.
- Nothing is sent over the network.

## Secrets guard

`src/rules/secrets.ts`, called by the engine before and after every tool call (see [04](04-roadmap.md), Step 7, for the rules).

- **Before a call:** the call is checked against secret file names, the shell command is split into its simple commands (quotes, pipes, `$(...)`, heredocs and `cd` are followed), and each one is checked: does it show a secret file's contents, print the environment or a secret variable, carry a key, send or copy a secret file, or commit one?
- **After a call:** every string in the output is checked for known key formats and for the exact values of secret-named variables (from the environment, from `.env` files in the project, and from any `.env` the command named). Matches are replaced; the agent gets a short note, and the user a one-line message.

| | Claude Code | Codex | Gemini CLI | Antigravity CLI |
|---|---|---|---|---|
| Secret files | Read, Edit, Grep, shell | shell (no Read tool) | read_file, replace, shell | read_file, edit_file, shell |
| Hidden in output | rewritten in place, any tool (checked live) | replaced with text | replaced with text | rewritten as text (checked live) |
| In a failed call's output | not possible: an error's text can't be changed | every result is a normal one | replaced with text | replaced with text |

Not covered on any agent: a secret pasted into a prompt (the agent has it before any hook runs); a secret in an ordinary file, in a format agentbudgie doesn't know, and not in a `.env` or the environment; a value moved through a variable or a script and changed before it's printed; a push to a branch with no upstream yet (its commits were checked when they were made).

`budgie doctor` prints all of this for the machine it runs on. It also checks each hook command agentbudgie wrote: the Node it names and agentbudgie's copy must both still exist, or nothing is guarded. When that Node comes from a version manager (nvm, volta, fnm, asdf and others), removing or switching that version breaks the hooks, so doctor and `budgie init` say to run `budgie init` again after that.

A command that shows only the names in a `.env` is let through: `sed` whose commands keep the name and drop everything after `=`, or `awk -F=` printing `$1`. Anything else on a secret file is checked as before.

## vitals (`budgie vitals`)

The rules above act while a session runs. `budgie vitals` looks back: it reads the session logs each agent already keeps, works out a few plain signals per session (blind edits, tool errors, give-up phrases, done without proof, interrupts, corrections, loops, edits undone; read before edit and work per prompt for context) and compares this week with the 28 days before, per agent and model.

- **Separate from the hook.** It's loaded only when `budgie vitals` or `budgie report` runs; the hook never loads its code (a test follows the hook's imports to check). It needs no hooks at all, so it works on history from before agentbudgie was installed.
- **Its own log readers**, one per agent, with a cache per log file (`~/.agentbudgie/vitals/cache/`), so a run after the first reads only new lines. They are separate from the hook's token counting for now.
- **The line in `budgie report`** reads only what vitals has cached plus what's new since. Before the first `budgie vitals` run it doesn't read the whole history; it says how to start.
- **Moving from the stand-alone sessionvitals:** the first real `budgie vitals` command moves `~/.vitals` to `~/.agentbudgie/vitals` if the new folder is empty, and leaves a `MOVED.txt`. It never merges two folders. `VITALS_HOME` overrides the folder.

The signals, the usual range, flags and their accuracy, the card and the canary are in [vitals/02 · How it works](vitals/02-how-it-works.md).

`budgie report` ends with one line from vitals. If more than 512 MB of session logs are still unread (a first run on a long history), the line is left out with a note to run `budgie vitals report`, so the report stays quick.

## Known limits

- **No "end session" command exists for hooks.** We stop the agent's turn and refuse tool calls. The user decides whether to end the session or extend.
- **Subagents** have their own session files. Their tokens are counted when they finish (Step 1), and live in Step 4.
- **The plan limit %** comes only from Claude Code's status line, only on Pro, Max and Ultra, and only after the first reply.
- **The session file format can change.** Token counts from it are best effort. The status line numbers are the documented ones.
