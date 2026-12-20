# 03 · Tech stack

| Part | Choice | Why |
|---|---|---|
| Language | TypeScript, compiled to plain JavaScript (ES modules) | Type checks while we build; plain JS at run time |
| Runtime | Node.js 18 or newer | Most developers already have it; `npx` installs with one command |
| Dependencies | None at run time | Fast start for every hook call, nothing to audit, nothing to break |
| Tests | Node's built-in test runner (`node --test`) | No test framework to install |
| Build | `tsc` only | No bundler needed for a few files |
| Package | npm, name `agentbudgie`, command `budgie` | `npx agentbudgie init` |
| Later | A single binary (`bun build --compile` or similar) | For people whose agent was installed without Node |

## Why not a proxy?

A proxy sits between the agent and the API and sees every request. It's powerful, but:

- it needs the API traffic routed through it, which subscription logins don't allow cleanly;
- it adds a moving part that can break the agent's connection;
- it has to handle the user's keys.

Hooks are built into the agents for exactly this kind of job: they run a command before and after each tool call, and can stop it.

## Why not Python or Go?

- **Python:** a slower start for every hook, and the version on each machine is a mess.
- **Go or Rust:** a fast single binary, but harder to share as `npx` and harder for most contributors to change. If hook speed becomes a problem, we can rewrite the hot path later.

## Speed budget

A hook runs on every tool call, so:

- Node starts in about 40 to 60 ms. That leaves about 40 ms for our work.
- Read only the new part of the session file each time. Keep the last read position in the state file.
- No synchronous work bigger than a small JSON read and write.
- Heavy work (the report) runs only on `budgie report`.
