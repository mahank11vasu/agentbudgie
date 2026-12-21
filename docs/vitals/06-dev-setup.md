# 06 · Dev setup

## Needs

- Node.js 18 or newer.
- Some real agent history on the machine, to try it on (it's only read).

## First time

```bash
npm install
npm run build
npm test
```

## Trying it

- Vitals only reads logs, so it's safe to run on real history.
- Use `nice` for the first run over a large history.
- `VITALS_HOME` moves the cache (default `~/.vitals`); `CLAUDE_CONFIG_DIR` points at another Claude Code folder, for example a copy.
- Never commit real logs or real output: tests use made-up logs in `test/fixtures/`.

## Branches and commits

- One branch per step: `step-1-read-and-tag`, `step-2-signals`, and so on.
- Merge to main only after review.
