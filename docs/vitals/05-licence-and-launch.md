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

Decide before Step 6, after a fresh check of npm and GitHub.

## Who else is in this space

- **Public panels:** a daily fixed question set run through an agent, with a drift rule. Good for "did the model change?", Claude only, not your own work.
- **Usage trackers:** cost and tokens per session. Nothing on quality.
- **Observability tools:** traces and some loop signals, mostly hosted or paid, not built for change over time.
- **Hand-made analyses** in public bug reports: the closest thing to Vitals, never packaged.

Vitals is different by being about your own work, across agents, local, and by tying each change to a version, model or setting.
