# 06 · Dev setup

## Needs

- Node.js 18 or newer.
- Some real agent history on the machine, to try it on (it's only read).

## First time

```bash
npm install
npm run build
npm test        # agentbudgie's tests and vitals' together
node scripts/vitals/smoke.mjs   # packs the package and runs it with npx on made-up logs, in a throwaway home
```

## Trying it

- Vitals only reads logs, so it's safe to run on real history.
- Use `nice` for the first run over a large history.
- `VITALS_HOME` moves the cache (default `~/.agentbudgie/vitals`). Each agent's folder can be pointed elsewhere, for example at a copy: `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`, `ANTIGRAVITY_CLI_HOME`.
- Codex's older sessions are zstd-compressed: on Node before 22.15 they need the `zstd` command (`brew install zstd`, `apt install zstd`).
- Never commit real logs or real output: tests use made-up logs in `test/vitals/fixtures/` or built in a temporary folder.
- The canary tests use a fake agent. A real `budgie vitals canary run --yes` runs your agent and uses tokens: point `VITALS_HOME` at a test folder when trying it.

## Branches and commits

- One branch per step: `step-1-read-and-tag`, `step-2-signals`, and so on.
- Merge to main only after review.
