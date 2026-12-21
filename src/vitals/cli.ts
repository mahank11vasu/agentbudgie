#!/usr/bin/env node
// The `vitals` command.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scanClaude } from "./scan.js";
import { bySignal, pickSessions, scanSummary, sessionsTable, signalKey, signalOptions, signalTable, type SignalKey } from "./sessions.js";

const help = () => `vitals: a check-up for your coding agent, from the session logs already on your machine.

Usage:
  vitals sessions [--days 30] [--signal <name>] [--all] [--json] [--no-cache]
      One line per session: when, how long, model, version, effort and raw counts.
      --signal   sessions by one signal, worst first, with the counts behind it:
                 ${signalOptions()}
      --all      include subagent runs
      --json     the session records as JSON
      --no-cache read every log from the start and don't save a cache

  vitals --version
  vitals help

Vitals only reads logs. It sends nothing anywhere and keeps only counts in ~/.vitals/.
Today it reads Claude Code; Codex, Gemini CLI and Antigravity CLI come later.`;

function version(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const p of [join(here, "..", "..", "package.json"), join(here, "..", "package.json")]) {
    try { return (JSON.parse(readFileSync(p, "utf8")) as { version: string }).version; } catch { /* next */ }
  }
  return "unknown";
}

interface Flags { days: number; all: boolean; json: boolean; cache: boolean; signal?: SignalKey }

function parseFlags(args: string[]): Flags {
  const f: Flags = { days: 30, all: false, json: false, cache: true };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--all") f.all = true;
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
    } else throw new Error(`unknown option "${a}"`);
  }
  return f;
}

export function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") { console.log(help()); return 0; }
  if (cmd === "--version" || cmd === "-v") { console.log(version()); return 0; }
  if (cmd !== "sessions") { console.error(`vitals: unknown command "${cmd}". Try: vitals help`); return 2; }

  let f: Flags;
  try { f = parseFlags(rest); } catch (e) { console.error(`vitals: ${(e as Error).message}`); return 2; }
  const sinceMs = Date.now() - f.days * 86_400_000;
  const { records, stats } = scanClaude({ sinceMs, useCache: f.cache });
  const rows = pickSessions(records, { all: f.all, sinceMs });
  if (f.json) { console.log(JSON.stringify(rows, null, 1)); return 0; }
  if (!rows.length) {
    console.log(`No Claude Code sessions in the last ${f.days} days.`);
    return 0;
  }
  if (f.signal) {
    const ranked = bySignal(rows, f.signal);
    if (!ranked.length) { console.log("No session has a value for this signal yet."); return 0; }
    console.log(signalTable(ranked, f.signal));
  } else {
    console.log(sessionsTable(rows, f.all));
  }
  const hidden = f.all ? 0 : pickSessions(records, { all: true, sinceMs }).length - rows.length;
  console.error(`\n${scanSummary(stats, rows.length, hidden)}`);
  return 0;
}

const invoked = process.argv[1] ? fileURLToPath(import.meta.url) === process.argv[1] ||
  process.argv[1].endsWith("/vitals") || process.argv[1].endsWith("\\vitals") : false;
if (invoked) process.exitCode = main(process.argv.slice(2));
