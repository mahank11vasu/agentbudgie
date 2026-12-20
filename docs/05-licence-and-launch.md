# 05 · Licence and launch

## Licence

MIT. Anyone can use, change and share it, including at work.

## Private first

The repo stays private while we build Steps 1 to 4. It goes public only when:

- it has run on our own sessions for at least a week with no wrong stops;
- the README has a short demo (GIF or video) of a loop being stopped;
- we've said yes to going public.

## Where people will find it

- **npm:** `npx agentbudgie init`.
- **Claude Code plugin:** the same hooks, packaged so people can install them from inside Claude Code.
- **GitHub README:** the problem in one line, a demo GIF, install in one line, and a config example.
- **Posts:** a short write-up with real numbers from our own sessions ("budgie stopped 14 loops and 31 re-reads this week, about 22% of tokens saved"). Launch posts go out only after we say yes.

## Who we're up against

| Tool | What it does | How we differ |
|---|---|---|
| codeburn, tokscale, token-monitor | Track usage and cost after the fact | We stop the waste while it happens |
| AgentBudget | Python SDK: hard dollar budget for agents you code yourself | We need no code changes: we work through the coding CLI's own hooks |
| getleash | Nightly report on agent costs, loops and dead crons | We act during the session, not after it |
| Small "budget hook" repos | One-off scripts for Claude Code | Loops, re-reads, save points and the report in one package, for several agents |

## Money

None for now. It's a free tool and a portfolio project. If people want more later (a team view, shared budgets), that can be a separate paid add-on, and the core tool stays free.
