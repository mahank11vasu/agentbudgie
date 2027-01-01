#!/usr/bin/env node
// budgie init | uninstall | status | extend | savepoint | report | replay | blocks | doctor | vitals | hook | statusline
import { doctorText } from "./doctor.js";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAmount } from "./amount.js";
import { loadConfig } from "./config.js";
import { hookMain, statusLineMain } from "./hook.js";
import { AGENTS, MARK, applyInit, applyUninstall, nodeManager, planInit, planUninstall, type AgentName, type Plan } from "./install.js";
import { exampleExtend, fmt, measures, over } from "./rules/budget.js";
import { blockLog, latestSessionId, loadState, safeId, updateState, type Extra } from "./state.js";
import { readNewUsage, usageFor } from "./usage.js";
import { emptyResult, recentSessionFiles, replayFile } from "./replay.js";
import { writeSavepoint } from "./savepoint.js";
import { buildReport, formatReport, sessionFile, withSubagents } from "./report.js";

const HELP = `agentbudgie: a budgie on your coding agent's shoulder.

  budgie init [--agent claude|codex|gemini|antigravity] [--project [DIR]] [--yes] [--dry-run] [--no-statusline]
        add agentbudgie's hooks to the agent (your user settings, or one project's); Claude Code by default
  budgie uninstall [--agent claude|codex|gemini|antigravity] [--project [DIR]] [--yes]
        remove exactly what init added
  budgie status [--session ID]
        this session's use against its limits
  budgie extend AMOUNT [--session ID]
        keep going on purpose: 200k | 1.5M (tokens), 20 steps, 10 prompts, 30m, $2
  budgie savepoint [--session ID]
        write a save point for a session now (one is written by itself when a budget stops it)
  budgie report [--days N | --session ID | FILES...] [--json]
        where the tokens went and how much was waste: the latest session, or the last N days
  budgie replay [FILES...] [--days N] [--examples N] [--only loop|failure|reread] [--json]
        play recorded Claude Code sessions through the loop, re-read and big output rules
  budgie blocks [--days N] [--full] [--json]
        what the secrets guard refused, and why (last 7 days by default), to check none were wrong stops
  budgie doctor
        what's installed, what's on, and what the secrets guard can enforce on each agent
  budgie vitals report | compare | card | sessions | canary
        is the agent working differently this week, and what changed with it (budgie vitals help)

Config: ~/.agentbudgie/config.json, and .agentbudgie.json in a project (see the README).`;

function version(): string {
  try {
    const pkg = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
    return (JSON.parse(readFileSync(pkg, "utf8")) as { version: string }).version;
  } catch {
    return "0.0.0";
  }
}

function flag(args: string[], name: string): boolean {
  return args.includes(`--${name}`);
}

/** --project DIR, or a bare --project for the current folder. */
function projectOption(args: string[]): string | undefined {
  const i = args.indexOf("--project");
  if (i < 0) return undefined;
  const dir = args[i + 1];
  return dir === undefined || dir.startsWith("--") ? process.cwd() : dir;
}

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

function showPlan(p: Plan, verb: string): void {
  // what init touches: "hooks", the status line, and Antigravity's named "agentbudgie" entry
  const ours = (s: Plan["before"]) => JSON.stringify({ hooks: s.hooks ?? {}, statusLine: s.statusLine,
    ...(s[MARK] ? { [MARK]: s[MARK] } : {}) }, null, 2);
  const before = ours(p.before);
  const after = ours(p.after);
  console.log(`${verb} ${p.path}\n`);
  if (before === after) {
    console.log("Nothing to change.");
    return;
  }
  console.log("Hooks and status line after the change:\n");
  console.log(after);
  if (p.previousStatusLine?.command) {
    console.log(`\nYour status line (${p.previousStatusLine.command}) keeps running; agentbudgie adds its part after it.`);
  }
}

async function init(args: string[]): Promise<void> {
  const agent = agentOption(args);
  if (!agent) return;
  const plan = planInit(projectOption(args), !flag(args, "no-statusline"), agent);
  showPlan(plan, "Will update");
  if (flag(args, "dry-run")) return;
  if (!flag(args, "yes") && !(await confirm("\nApply this change? A backup of the file is kept."))) {
    console.log("Nothing changed.");
    return;
  }
  applyInit(plan, version());
  if (agent === "codex") console.log("\nCodex runs a new hook only after you trust it: start Codex, type /hooks and trust agentbudgie's hooks.");
  console.log(`\nDone. New ${{ claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI", antigravity: "Antigravity CLI" }[agent]} sessions are guarded. Limits: \`budgie status\`; change them in ~/.agentbudgie/config.json.`);
  const mgr = nodeManager(process.execPath);
  if (mgr) console.log(`\nNote: the hooks run with this Node from ${mgr} (${process.execPath}). If you remove or switch that version, ` +
    "the hooks stop and nothing is guarded: run budgie init again afterwards. `budgie doctor` checks it.");
}

async function uninstall(args: string[]): Promise<void> {
  const agent = agentOption(args);
  if (!agent) return;
  const plan = planUninstall(projectOption(args), agent);
  showPlan(plan, "Will update");
  if (!flag(args, "yes") && !(await confirm("\nRemove agentbudgie from this file? A backup is kept."))) {
    console.log("Nothing changed.");
    return;
  }
  applyUninstall(plan);
  console.log("Removed. Session records stay in ~/.agentbudgie/sessions (delete that folder if you like).");
}

function agentOption(args: string[]): AgentName | undefined {
  const a = option(args, "agent") ?? "claude";
  if ((AGENTS as string[]).includes(a)) return a as AgentName;
  console.error(`Unknown agent "${a}". One of: ${AGENTS.join(", ")}`);
  process.exitCode = 1;
  return undefined;
}

function sessionArg(args: string[]): string | undefined {
  const id = option(args, "session") ?? latestSessionId();
  return id ? safeId(id) : undefined;
}

function bar(percent: number): string {
  const n = Math.max(0, Math.min(20, Math.round(percent / 5)));
  return "█".repeat(n) + "░".repeat(20 - n);
}

function status(args: string[]): void {
  const id = sessionArg(args);
  const found = id ? loadState(id) : undefined;
  if (!id || !found) {
    console.log("No sessions yet. Start a Claude Code session after `budgie init`.");
    return;
  }
  // the session file is written a little after the hooks run: catch up before showing numbers
  const s = updateState(id, found.agent, (st) => { readNewUsage(st, st.transcriptPath, usageFor(found.agent)); }, Date.now(), false);
  const cfg = loadConfig(s.cwd);
  const ms = measures(s, cfg);
  console.log(`Session ${s.id}${s.cwd ? `  (${s.cwd})` : ""}`);
  console.log(`Last activity ${new Date(s.lastEventAt).toLocaleString()}\n`);
  for (const m of ms) {
    console.log(`  ${bar(m.percent)} ${String(Math.round(m.percent)).padStart(3)}%  ${m.text}`);
  }
  const t = s.tokens;
  console.log(`\n  tokens: ${fmt(t.input)} in, ${fmt(t.output)} out, ${fmt(t.cacheWrite)} cache writes, ${fmt(t.cacheRead)} cache reads`);
  if (s.snapshot?.contextPercent !== undefined) console.log(`  context window: ${Math.round(s.snapshot.contextPercent)}% full`);
  const o = over(ms);
  if (o.length) console.log(`\n  STOPPED: ${o.map((m) => m.text).join("; ")}. Continue with: budgie extend ${exampleExtend(o)}`);
}

function extend(args: string[]): void {
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--session") { i++; continue; }
    if (args[i].startsWith("--")) continue;
    words.push(args[i]);
  }
  const add = parseAmount(words.join(" "));
  if (!add) {
    console.error("Say how much: 200k, 1.5M, 20 steps, 10 prompts, 30m, 2h or $2");
    process.exitCode = 1;
    return;
  }
  const id = sessionArg(args);
  if (!id || !loadState(id)) {
    console.error("No session found to extend.");
    process.exitCode = 1;
    return;
  }
  const s = updateState(id, "claude", (s) => {
    for (const [k, v] of Object.entries(add) as [keyof Extra, number][]) s.extra[k] += v;
    delete s.stopped;
    s.denied = 0;
    s.warned = [];  // fresh heads-ups for the new room
  }, Date.now(), false);
  const ms = measures(s, loadConfig(s.cwd));
  const still = over(ms);
  console.log(`Extended session ${s.id}.`);
  for (const m of ms) console.log(`  ${String(Math.round(m.percent)).padStart(3)}%  ${m.text}`);
  if (still.length) console.log(`Still over: ${still.map((m) => m.text).join("; ")}`);
}

function savepoint(args: string[]): void {
  const id = sessionArg(args);
  const found = id ? loadState(id) : undefined;
  if (!id || !found) {
    console.error("No session found.");
    process.exitCode = 1;
    return;
  }
  let file: string | undefined;
  updateState(id, found.agent, (s) => {
    readNewUsage(s, s.transcriptPath, usageFor(s.agent));
    file = writeSavepoint(s, loadConfig(s.projectDir ?? s.cwd), Date.now(), "written by hand");
  }, Date.now(), false);
  if (!file) {
    console.error("Couldn't write the save point (the session's folder is unknown or not writable).");
    process.exitCode = 1;
    return;
  }
  console.log(`Save point written: ${file}`);
}

async function report(args: string[]): Promise<void> {
  const valued = new Set(["--days", "--session"]);
  const given = args.filter((a, i) => !a.startsWith("--") && !valued.has(args[i - 1] ?? ""));
  const daysArg = option(args, "days");
  let files: string[];
  let label: string;
  let since: number | undefined;
  if (given.length) {
    files = given.flatMap(withSubagents);
    label = given.length === 1 ? given[0] : `${given.length} session files`;
  } else if (daysArg) {
    const days = Number(daysArg);
    if (!(days > 0)) {
      console.error("--days needs a number of days, like --days 7");
      process.exitCode = 1;
      return;
    }
    since = Date.now() - days * 86_400_000;
    files = recentSessionFiles(days);
    label = `the last ${days} day${days === 1 ? "" : "s"}`;
  } else {
    const id = option(args, "session");
    const f = sessionFile(recentSessionFiles(id ? 90 : 30), id);
    if (!f) {
      console.error(id ? `No Claude Code session file found for ${id} (last 90 days).` : "No Claude Code sessions in the last 30 days.");
      process.exitCode = 1;
      return;
    }
    files = withSubagents(f);
    label = id ? `session ${id}` : "the latest session";
  }
  const r = await buildReport(files, loadConfig(), since);
  if (flag(args, "json")) {
    console.log(JSON.stringify(r, null, 2));
    return;
  }
  console.log(formatReport(r, label));
  try {
    const { weekLine } = await import("./vitals/summary.js");   // loaded here only, like budgie vitals
    const line = weekLine();
    if (line) console.log(`\n${line}`);
  } catch { /* vitals must never break the report */ }
}

async function replay(args: string[]): Promise<void> {
  const days = Number(option(args, "days") ?? 7);
  const maxExamples = Number(option(args, "examples") ?? 10);
  const only = option(args, "only") as "loop" | "failure" | "reread" | undefined;
  const valued = new Set(["--days", "--examples", "--only"]);
  const files = args.filter((a, i) => !a.startsWith("--") && !valued.has(args[i - 1] ?? ""));
  const list = files.length ? files : recentSessionFiles(days);
  const cfg = loadConfig();
  const r = emptyResult();
  for (const f of list) {
    try {
      await replayFile(f, cfg, r, maxExamples, only);
    } catch (err) {
      console.error(`skipped ${f}: ${(err as Error).message}`);
    }
  }
  if (flag(args, "json")) {
    console.log(JSON.stringify(r, null, 2));
    return;
  }
  const tok = (chars: number) => fmt(Math.round(chars / 4));
  console.log(`${r.files} session files, ${r.calls.toLocaleString("en")} tool calls${files.length ? "" : ` (last ${days} days)`}\n`);
  console.log(`  loops refused        ${r.loops}`);
  console.log(`  repeat failures      ${r.failures}`);
  console.log(`  re-reads refused     ${r.rereads}   (~${tok(r.rereadChars)} tokens of repeated file content)`);
  console.log(`  big outputs trimmed  ${r.trims}   (~${tok(r.trimmedChars)} tokens cut)`);
  const refused = r.loops + r.failures + r.rereads;
  if (r.calls) console.log(`\n  ${refused} of ${r.calls} calls would have been refused once (${((100 * refused) / r.calls).toFixed(2)}%)`);
  if (r.examples.length) {
    console.log("\nExamples:");
    for (const e of r.examples) console.log(`  [${e.kind}] ${e.at?.slice(0, 16) ?? ""}  ${e.call}`);
  }
  console.log("\nAn estimate: see the note at the top of src/replay.ts.");
}

function blocks(args: string[]): void {
  const d = option(args, "days");
  const days = d === undefined ? 7 : Number(d);
  if (!(days > 0)) {
    console.error("--days needs a number of days, like --days 7");
    process.exitCode = 1;
    return;
  }
  const list = blockLog(Date.now() - days * 86_400_000);
  if (flag(args, "json")) { console.log(JSON.stringify(list, null, 2)); return; }
  const span = `the last ${days} day${days === 1 ? "" : "s"}`;
  if (!list.length) { console.log(`The secrets guard refused nothing in ${span}.`); return; }
  console.log(`The secrets guard refused ${list.length} call${list.length === 1 ? "" : "s"} in ${span} (secret values hidden):\n`);
  const full = flag(args, "full");
  let cut = false;
  for (const e of list) {
    const when = new Date(e.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    const what = full || e.what.length <= 160 ? e.what : `${e.what.slice(0, 159)}…`;
    cut ||= what !== e.what;
    console.log(`  ${when}  ${e.tool}: ${what}\n      why: ${e.why}`);
  }
  if (cut) console.log("\nSome commands are shortened here: budgie blocks --full shows them whole.");
  console.log("\nA refusal that should have run is a wrong stop: allow the file in secrets.allowFiles, or report it.");
}

async function main(argv: string[]): Promise<void> {
  const [cmd, ...args] = argv;
  switch (cmd) {
    case "hook": return hookMain(option(args, "agent") ?? "claude", flag(args, "plugin"));
    case "statusline": return statusLineMain();
    case "init": return init(args);
    case "uninstall": return uninstall(args);
    case "status": return status(args);
    case "extend": return extend(args);
    case "savepoint": return savepoint(args);
    case "report": return report(args);
    case "replay": return replay(args);
    case "blocks": return blocks(args);
    case "doctor": console.log(doctorText(process.cwd())); return;
    case "vitals": {
      // Loaded here and only here: the hook (budgie hook) never loads vitals' code.
      const vitals = await import("./vitals/cli.js");
      process.exitCode = vitals.main(args);
      return;
    }
    case "--version": case "-v": console.log(version()); return;
    default: console.log(HELP);
  }
}

main(process.argv.slice(2)).catch((err: Error) => {
  console.error(`agentbudgie: ${err.message}`);
  process.exitCode = 1;
});
