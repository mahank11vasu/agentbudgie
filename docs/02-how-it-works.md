# 02 · How it works

agentbudgie is a few small commands that the coding agent runs at fixed points: before a tool call, after a tool call, when the user sends a prompt, and when the agent stops. The agents call these points **hooks**. Each command reads a small JSON message, checks the rules, writes a small state file, and answers "carry on", "carry on, and here's a note", or "no, because…".

Claude Code comes first (Steps 1 to 4). Codex and Gemini CLI follow in Step 5, using the same rules.

## The pieces

```
src/
  cli.ts            budgie init | uninstall | status | extend | report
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
| `SessionStart` | A session starts or resumes | Creates the session state. Offers the latest save point (Step 3). |
| `UserPromptSubmit` | The user sends a prompt | Counts a user turn. Adds a short budget note if over 50%. |
| `PreToolUse` | Before each tool call | Budget, loop and re-read checks. Refuses the call if a limit is hit, with a one-line reason the agent sees. |
| `PostToolUse` | After each tool call | Records the call and its result size. Trims an oversized Bash output (head and tail, the full output saved to a file). |
| `PostToolBatch` | After a batch of tool calls | Updates token counts. At 100% of the budget, stops the loop before the next model call. |
| `Stop` | The agent finishes its turn | Lets it stop. If the budget stopped it, writes the save point (Step 3). |
| status line | Every screen refresh | Optional. Saves Claude Code's own numbers (context, cost, 5-hour and weekly limit %) for the hooks to read. |

What the agent sees when stopped: the refusal reason, for example:

> agentbudgie: this session's budget of 400k tokens is used up (412k). Write a short summary of what's done and what's left, then stop. The user can run `budgie extend 100k` to continue.

## Counting tokens

We use two sources, in this order:

1. **The status line snapshot (documented).** Claude Code sends its status line command a JSON message with the context size, the session's total input and output tokens, its cost, and on Pro, Max and Ultra plans the 5-hour and weekly limit used, as a percentage. `budgie init` can install a status line command that saves this to the session state, and then runs the user's own status line command if they had one, so their status line stays the same.
2. **The session file (best effort).** Claude Code's session file records each reply's token use (`input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`). The docs say this format is internal and can change in any release, so we read it carefully: only new lines since the last read, each reply counted once (by message id), and missing fields are skipped, not fatal. If neither source works, budgets based on turns and minutes still work.

**Weighted tokens.** Cache reads are cheap. Counting them like fresh input would make budgets run out too early. The default budget counts `input + cache writes + output + 10% of cache reads`, close to how they're priced. This can be changed in the config.

## The rules

**Budget.** Limits on weighted tokens, user turns, agent steps, minutes, estimated dollars, and the plan's 5-hour or weekly limit % (Claude Code status line only). Notes to the agent at 50% and 80%. At 100%, it is stopped.

**Loop stop.** The same tool with the same input (compared by hash) N times in a row (default 4), or the same Bash command failing 3 times. The next call is refused with what's repeating and a suggestion. A different call resets the count.

**Re-read stop.** A `Read` of a file whose size and modified time haven't changed since the last full read gets refused once, with "you read this at step 12; it hasn't changed". If the agent asks again right away, it's allowed. Reading a different range of the file is always allowed.

**Big output.** A Bash output over the limit (default 30,000 characters) is cut to the first and last parts, with a line saying how much was cut and where the full output was saved. The agent can read that file in parts if it really needs it. Other tools' big outputs get a note only.

**Save point (Step 3).** When a budget stops the session: `.agentbudgie/savepoint-<time>.md` in the project, with the user's last prompt, the files changed, the commands run, and the agent's own last message.

## Settings and config

`budgie init` adds these hooks to Claude Code's settings: the user's `~/.claude/settings.json`, or with `--project`, that project's `.claude/settings.local.json`. It shows the change before writing it, and keeps a backup. `budgie uninstall` removes only our entries.

Config, read in this order (later ones win): built-in defaults, `~/.agentbudgie/config.json`, `<project>/.agentbudgie.json`.

```json
{
  "budget": {
    "tokens": 400000,
    "turns": 40,
    "steps": 200,
    "minutes": 90,
    "usd": null,
    "fiveHourPercent": 90,
    "weeklyPercent": null,
    "warnAt": [50, 80]
  },
  "loops": { "sameCall": 4, "sameFailure": 3 },
  "reReads": true,
  "bigOutput": { "bashChars": 30000 },
  "savePoints": true
}
```

`null` means no limit. Every rule can be turned off.

## Safety

- If our command crashes, times out, or can't read its files, it exits quietly with "carry on". A broken agentbudgie never blocks the agent.
- Hooks can run at the same time, so state files are written by write-to-temp-then-rename, and each rule reads only its own part.
- Nothing is sent over the network.

## Known limits

- **No "end session" command exists for hooks.** We stop the agent's turn and refuse tool calls. The user decides whether to end the session or extend.
- **Subagents** have their own session files. Their tokens are counted when they finish (Step 1), and live in Step 4.
- **The plan limit %** comes only from Claude Code's status line, only on Pro, Max and Ultra, and only after the first reply.
- **The session file format can change.** Token counts from it are best effort. The status line numbers are the documented ones.
