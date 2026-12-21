# 05 · Licence and launch

## Licence

MIT.

## Private first

The repo stays private until the tool has had a week of daily use and a yes to go public.

## Name

"Vitals" is a working name. Checked on npm (21 Dec 2026):

| Name | npm |
|---|---|
| vitals | taken |
| agent-vitals | taken (too close to agentvitals) |
| agentvitals | free |
| codevitals | free |
| agentdrift | free |
| driftwatch | free |
| agentpulse | free (agent-pulse is taken) |

Decide before launch, after a fresh check of npm and GitHub. `agentvitals` and `codevitals` were still free on npm on 21 Dec 2026. The command stays `vitals` whatever the package is called.

## Launch checklist

Each step on a yes; nothing goes public before.

1. **A week of daily use.** `vitals report` once a day on real history; note anything wrong or unclear.
2. **The name.** A fresh check of npm and GitHub, then the package name in `package.json`, the README title and "(working name)" in the docs.
3. **The package.** Remove `"private": true`; add `repository`, `homepage` and `bugs`, so the README's links to `docs/` work on npm.
4. **The repo public.** The commits already use the GitHub no-reply email. Check the docs once more for anything private.
5. **npm.** The account and login are done by hand, then `npm publish` for 0.1.0.
6. **A clean machine.** `npx <name> report` on macOS, Linux and Windows (the CI smoke test does this from the packed tarball on all three; one real try after publishing).
7. **The launch post.** A draft first; posted on a yes.
8. **Links between tools.** Decide whether the overview keeps naming the sibling budget tool.

## Who else is in this space

- **Public panels:** a daily fixed question set run through an agent, with a drift rule. Good for "did the model change?", Claude only, not your own work.
- **Usage trackers:** cost and tokens per session. Nothing on quality.
- **Observability tools:** traces and some loop signals, mostly hosted or paid, not built for change over time.
- **Hand-made analyses** in public bug reports: the closest thing to Vitals, never packaged.

Vitals is different by being about your own work, across agents, local, and by tying each change to a version, model or setting.
