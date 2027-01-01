# 06 · Dev setup

## Needs

- Node.js 18 or newer (`node -v`).
- Claude Code, to test the hooks for real.

## First time

```bash
cd agentbudgie
npm install          # dev tools only: typescript and @types/node
npm run build        # src/ -> build/
npm test             # node --test: agentbudgie's tests and vitals' together
node scripts/smoke.mjs          # packs it and runs init, the hook and uninstall in a throwaway home
node scripts/vitals/smoke.mjs   # packs it and runs budgie vitals on made-up logs in a throwaway home
```

## Trying it on a real session without touching your main setup

- Install the hooks into **one test project only**: `node build/src/cli.js init --project` writes to that project's `.claude/settings.local.json`, not your user settings.
- Use a small budget in the test project's config, so the stop happens in a few minutes.
- `node build/src/cli.js uninstall --project` removes it.

## Test data

- Tests use made-up session files in `test/fixtures/`.
- Never commit real session files: they hold prompts, file contents and paths from real work.

## Branches and commits

- One branch per step: `step-1-count-and-stop`, `step-2-loop-stops`, and so on.
- Small commits, each one a working change with its own tests.
- Merge into `main` only when the step's "done when" is met (see [04](04-roadmap.md)).
