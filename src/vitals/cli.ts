#!/usr/bin/env node
// The `vitals` command.
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_LABELS, agentOf, localDay, type Agent } from "./record.js";
import { compareData, compareText, dayShift, reportData, reportText, unitsOf, type Field } from "./report.js";
import { addTask, commandFor, loadRuns, loadTasks, removeTask, runCanary, canaryTotals } from "./canary.js";
import { cardText, compareCard, reportCard } from "./card.js";
import { scan, vitalsHome } from "./scan.js";
import { bySignal, pickSessions, scanSummary, sessionsTable, signalKey, signalOptions, signalTable, type SignalKey } from "./sessions.js";

const help = () => `vitals: a check-up for your coding agent, from the session logs already on your machine.

Usage:
  vitals report [--days 7] [--baseline 28] [--until YYYY-MM-DD] [--agent NAME] [--json]
      This week against your usual, per agent, model and signal, and what changed at the same time.
      --until    the day after the window (default: tomorrow, so the window ends today)

  vitals compare --version A B | --model A B | --effort A B | --agent A B [--days 90] [--json]
      Two versions, models, effort levels or agents side by side. Versions and effort levels
      are compared within each agent and model.

  vitals card [--days 7] [--agent NAME] [--json]
  vitals card --version A B | --model A B | --effort A B | --agent A B [--days 90] [--json]
      The report, or a comparison, as a short Markdown card to paste into an issue or a post.
      Numbers, agent, model, version and effort only: no prompts, code, paths, project names
      or session ids.

  vitals canary add NAME --dir FOLDER --prompt TEXT --check COMMAND
  vitals canary run [--agent NAME] [--task NAME] [--times 1] --yes
  vitals canary [list] | remove NAME
      Optional, off until you use it: re-run a few small tasks of your own in throwaway copies
      to confirm what the logs suggest. It runs your agent, so it uses your tokens or quota.

  vitals sessions [--days 30] [--signal <name>] [--agent NAME] [--all] [--json] [--no-cache]
      One line per session: when, how long, model, version, effort and raw counts.
      --signal   sessions by one signal, worst first, with the counts behind it:
                 ${signalOptions()}
      --all      include subagent runs
      --json     the session records as JSON
      --no-cache read every log from the start and don't save a cache

  --agent NAME  only one agent: claude-code, codex, gemini-cli or antigravity-cli
                (claude, codex, gemini and antigravity work too)

  vitals --version
  vitals help

Vitals only reads logs. It sends nothing anywhere and keeps only counts in ~/.vitals/.
It reads Claude Code, Codex, Gemini CLI and Antigravity CLI.`;

function version(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const p of [join(here, "..", "..", "..", "package.json"), join(here, "..", "..", "package.json")]) {
    try { return (JSON.parse(readFileSync(p, "utf8")) as { version: string }).version; } catch { /* next */ }
  }
  return "unknown";
}

interface Flags {
  days: number; all: boolean; json: boolean; cache: boolean; signal?: SignalKey; agent?: Agent;
  baseline: number; until?: string; compare?: { field: Field; a: string; b: string }; daysSet?: boolean;
}

function agentArg(v: string | undefined): Agent {
  const a = agentOf(v ?? "");
  if (!a) throw new Error(`--agent needs one of: ${Object.keys(AGENT_LABELS).join(", ")}; got "${v ?? ""}"`);
  return a;
}

function parseFlags(args: string[], days: number, mode: "report" | "compare" | "sessions" | "card" = "report"): Flags {
  const isCompare = mode === "compare";
  const f: Flags = { days, all: false, json: false, cache: true, baseline: 28 };
  const value = (a: string, i: number) => (a.includes("=") ? a.split("=").slice(1).join("=") : args[i + 1]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const field = /^--(version|model|effort|agent)$/.exec(a)?.[1] as Field | undefined;
    const twoAgents = isCompare || (mode === "card" && !!args[i + 2] && !args[i + 2].startsWith("--"));
    if (field === "agent" && !twoAgents) {
      f.agent = agentArg(args[++i]);
    } else if (field) {
      let [x, y] = [args[i + 1], args[i + 2]];
      if (!x || !y || x.startsWith("--") || y.startsWith("--")) throw new Error(`--${field} needs two values to compare, like --${field} A B`);
      if (field === "agent") { x = agentArg(x); y = agentArg(y); }
      f.compare = { field, a: x, b: y };
      i += 2;
    } else if (a.startsWith("--agent=") && !isCompare) {
      f.agent = agentArg(a.split("=")[1]);
    } else if (a === "--baseline" || a.startsWith("--baseline=")) {
      const v = value(a, i); if (!a.includes("=")) i++;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 1) throw new Error(`--baseline needs a number of days, got "${v ?? ""}"`);
      f.baseline = n;
    } else if (a === "--until" || a.startsWith("--until=")) {
      const v = value(a, i); if (!a.includes("=")) i++;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v ?? "")) throw new Error(`--until needs a date like 2026-12-01, got "${v ?? ""}"`);
      f.until = v;
    } else if (a === "--all") f.all = true;
    else if (a === "--json") f.json = true;
    else if (a === "--no-cache") f.cache = false;
    else if (a === "--signal" || a.startsWith("--signal=")) {
      const v = a.includes("=") ? a.split("=")[1] : args[++i];
      const k = signalKey(v ?? "");
      if (!k) throw new Error(`--signal needs one of: ${signalOptions()}`);
      f.signal = k;
    } else if (a === "--days" || a.startsWith("--days=")) {
      const v = a.includes("=") ? a.split("=")[1] : args[++i];
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`--days needs a number of days, got "${v ?? ""}"`);
      f.days = n;
      f.daysSet = true;
    } else throw new Error(`unknown option "${a}"`);
  }
  return f;
}

export function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") { console.log(help()); return 0; }
  if (cmd === "--version" || cmd === "-v") { console.log(version()); return 0; }
  if (cmd === "canary") return canary(rest);
  if (cmd !== "sessions" && cmd !== "report" && cmd !== "compare" && cmd !== "card") {
    console.error(`vitals: unknown command "${cmd}". Try: vitals help`);
    return 2;
  }

  let f: Flags;
  try { f = parseFlags(rest, cmd === "report" || cmd === "card" ? 7 : cmd === "compare" ? 90 : 30, cmd); } catch (e) { console.error(`vitals: ${(e as Error).message}`); return 2; }
  if (cmd === "report") return report(f);
  if (cmd === "compare") return compare(f);
  if (cmd === "card") return card(f);
  const sinceMs = Date.now() - f.days * 86_400_000;
  const { records, stats } = scan({ sinceMs, useCache: f.cache, agents: f.agent && [f.agent] });
  const rows = pickSessions(records, { all: f.all, sinceMs });
  if (f.json) { console.log(JSON.stringify(rows, null, 1)); return 0; }
  if (!rows.length) {
    console.log(`No ${f.agent ? AGENT_LABELS[f.agent] : "agent"} sessions in the last ${f.days} days.`);
    return 0;
  }
  if (f.signal) {
    const ranked = bySignal(rows, f.signal);
    if (!ranked.length) { console.log("No session has a value for this signal yet."); return 0; }
    console.log(signalTable(ranked, f.signal));
  } else {
    console.log(sessionsTable(rows, f.all, new Set(rows.map((r) => r.agent)).size > 1));
  }
  const hidden = f.all ? 0 : pickSessions(records, { all: true, sinceMs }).length - rows.length;
  console.error(`\n${scanSummary(stats, rows.length, hidden)}`);
  return 0;
}

function report(f: Flags): number {
  const until = f.until ?? dayShift(localDay(Date.now()), 1);
  const from = dayShift(until, -(f.days + f.baseline));
  const { records } = scan({ sinceMs: new Date(`${from}T00:00:00`).getTime(), useCache: f.cache, agents: f.agent && [f.agent] });
  const d = reportData(unitsOf(records, f.all), f.days, f.baseline, until);
  console.log(f.json ? JSON.stringify(d, null, 1) : reportText(d));
  return 0;
}

function compare(f: Flags): number {
  if (!f.compare) { console.error("vitals: compare needs --version A B, --model A B or --effort A B"); return 2; }
  const from = dayShift(localDay(Date.now()), -f.days);
  const { records } = scan({ sinceMs: new Date(`${from}T00:00:00`).getTime(), useCache: f.cache });
  const d = compareData(unitsOf(records, f.all), f.compare.field, f.compare.a, f.compare.b, from);
  console.log(f.json ? JSON.stringify(d, null, 1) : compareText(d));
  return 0;
}

function card(f: Flags): number {
  const tool = `sessionvitals ${version()}`;
  if (f.compare) {
    const from = dayShift(localDay(Date.now()), -(f.daysSet ? f.days : 90));
    const { records } = scan({ sinceMs: new Date(`${from}T00:00:00`).getTime(), useCache: f.cache });
    const units = unitsOf(records, f.all);
    const c = compareCard(compareData(units, f.compare.field, f.compare.a, f.compare.b, from), units, tool);
    console.log(f.json ? JSON.stringify(c, null, 1) : cardText(c));
    return 0;
  }
  const until = f.until ?? dayShift(localDay(Date.now()), 1);
  const from = dayShift(until, -(f.days + f.baseline));
  const { records } = scan({ sinceMs: new Date(`${from}T00:00:00`).getTime(), useCache: f.cache, agents: f.agent && [f.agent] });
  const units = unitsOf(records, f.all);
  const d = reportData(units, f.days, f.baseline, until);
  const c = reportCard(d, units, tool);
  const runs = loadRuns(vitalsHome());
  for (const g of c.groups) {
    const t = canaryTotals(runs, g.name, d.window[0], d.window[1], d.baseline[0]);
    if (t.runs || t.baseRuns) g.canary = t;
  }
  console.log(f.json ? JSON.stringify(c, null, 1) : cardText(c));
  return 0;
}

function canary(args: string[]): number {
  const home = vitalsHome();
  const [sub = "list", ...rest] = args;
  const opt = (name: string): string | undefined => {
    const i = rest.indexOf(`--${name}`);
    const eq = rest.find((a) => a.startsWith(`--${name}=`));
    return eq ? eq.slice(name.length + 3) : i >= 0 ? rest[i + 1] : undefined;
  };
  const opts = (name: string): string[] => rest.flatMap((a, i) => (a === `--${name}` && rest[i + 1] ? [rest[i + 1]] : a.startsWith(`--${name}=`) ? [a.slice(name.length + 3)] : []));
  try {
    if (sub === "list") {
      const tasks = loadTasks(home), runs = loadRuns(home);
      if (!tasks.length) { console.log("No canary tasks. Add one with: vitals canary add NAME --dir FOLDER --prompt TEXT --check COMMAND"); return 0; }
      for (const t of tasks) {
        const mine = runs.filter((r) => r.task === t.name);
        const last = mine[mine.length - 1];
        console.log(`${t.name}: ${mine.filter((r) => r.passed).length} of ${mine.length} runs passed` +
                    (last ? `; last ${last.at.slice(0, 10)}, ${last.passed ? "passed" : "failed"} (${AGENT_LABELS[last.agent]}, ${last.model ?? "model unknown"})` : "") +
                    `\n  check: ${t.check}`);
      }
      return 0;
    }
    if (sub === "add") {
      const name = rest[0] && !rest[0].startsWith("--") ? rest[0] : "";
      const t = addTask(home, name, opt("dir") ?? "", opt("prompt") ?? "", opt("check") ?? "");
      console.log(`Added ${t.name}. Its folder is copied under ${home}; the original isn't touched again.`);
      return 0;
    }
    if (sub === "remove") {
      const name = rest[0] ?? "";
      if (!removeTask(home, name)) { console.error(`vitals: no canary task called "${name}"`); return 2; }
      console.log(`Removed ${name} and its copy. Its past runs stay in the history.`);
      return 0;
    }
    if (sub === "run") {
      const agent = agentArg(opt("agent") ?? "claude-code");
      const times = Number(opt("times") ?? 1);
      if (!Number.isInteger(times) || times < 1 || times > 10) throw new Error("--times needs a whole number from 1 to 10");
      const names = opts("task");
      const tasks = loadTasks(home).filter((t) => !names.length || names.includes(t.name));
      if (!tasks.length) throw new Error(names.length ? `no canary task called ${names.join(", ")}` : "no canary tasks yet: add one with vitals canary add");
      const command = commandFor(home, agent);
      if (!command) throw new Error(`there's no command to run ${AGENT_LABELS[agent]} without asking: add one to ${home}/canary/agents.json`);
      if (!rest.includes("--yes")) {
        console.log(`This would run ${AGENT_LABELS[agent]} ${tasks.length * times} time${tasks.length * times > 1 ? "s" : ""} (${tasks.map((t) => t.name).join(", ")}), each in a throwaway copy of its folder:`);
        console.log(`  ${command.join(" ")}`);
        console.log(`It uses your agent's tokens or quota. Run again with --yes to start.`);
        return 1;
      }
      runCanary(home, { agent, tasks: tasks.map((t) => t.name), times, onRun: (r) =>
        console.log(`${r.task}: ${r.passed ? "passed" : "failed"} in ${r.seconds}s${r.model ? ` (${r.model}, ${r.version ?? "?"}, ${r.effort ?? "?"})` : " (no session log found)"}`) });
      return 0;
    }
    console.error(`vitals: unknown canary command "${sub}". Try: vitals help`);
    return 2;
  } catch (e) {
    console.error(`vitals: ${(e as Error).message}`);
    return 2;
  }
}

/** True when this file is the program that was run (directly, or through a bin link of any name). */
function isMain(): boolean {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}
const invoked = isMain();
if (invoked) process.exitCode = main(process.argv.slice(2));
