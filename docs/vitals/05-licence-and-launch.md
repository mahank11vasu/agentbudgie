# 05 · Licence and launch

> Written for a stand-alone launch that didn't happen: vitals joined agentbudgie in 0.2.0 as `budgie vitals`, under agentbudgie's MIT licence. Kept as the record of how the name and the launch were worked out.

## Licence

MIT.

## Private first

The repo stays private until the tool has had a week of daily use and a yes to go public.

## Name

**Chosen: `sessionvitals`** (21 Dec 2026). The package installs two commands, `sessionvitals` (so `npx sessionvitals report` works) and the short `vitals`. The repo is still called `vitals` until launch.

Checked again on 21 Dec 2026, on npm and on GitHub:

| Name | npm | GitHub | Fit |
|---|---|---|---|
| **sessionvitals** | free | no repos | says what it does: vitals from your session logs. **Recommended** |
| agentekg | free | no repos | catchy, but "EKG" is less clear outside the US |
| logvitals | free | 1 unrelated repo | clear, but "logs" sounds like server logs |
| agentvitals | free | an `agentvitals` org already ships an agent "checkup" tool (84 stars), plus 4 other repos | too easy to confuse |
| codevitals | free | Automattic's CodeVitals, plus 12 other repos | taken in practice |
| agentpulse | free | 87 repos, one a command center for coding agents | crowded, overlapping |
| agentdrift | free | 16 repos, several about AGENTS.md drift | means something else |
| driftwatch | free | 91 repos | crowded |
| agentcheckup | taken | | |

## Launch checklist

Each step on a yes; nothing goes public before.

1. **A week of daily use.** `budgie vitals report` once a day on real history; note anything wrong or unclear.
2. **The name.** `sessionvitals`, set in `package.json` and the README. On the day: a last check that it is still free on npm, and rename the GitHub repo to match.
3. **The package.** Remove `"private": true`. `repository`, `homepage` and `bugs` are set already, to the renamed repo, so the README's links to `docs/` work on npm once step 2 is done.
4. **The repo public.** The commits already use the GitHub no-reply email. Check the docs once more for anything private.
5. **npm.** The account and login are done by hand, then `npm publish` for 0.1.0.
6. **A clean machine.** `npx <name> report` on macOS, Linux and Windows (the CI smoke test does this from the packed tarball on all three; one real try after publishing).
7. **The launch post.** A draft first; posted on a yes.
8. **Links between tools.** Decided: the docs don't name the sibling budget tool before launch, so each repo stands on its own and neither name leaks early. Once both are public, a short "See also" line in each README can link them.

## Who else is in this space

- **Public panels:** a daily fixed question set run through an agent, with a drift rule. Good for "did the model change?", Claude only, not your own work.
- **Usage trackers:** cost and tokens per session. Nothing on quality.
- **Observability tools:** traces and some loop signals, mostly hosted or paid, not built for change over time.
- **Hand-made analyses** in public bug reports: the closest thing to Vitals, never packaged.

Vitals is different by being about your own work, across agents, local, and by tying each change to a version, model or setting.
