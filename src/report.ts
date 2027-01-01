// `budgie report`: where a session's (or a week's) tokens went, and how much of it was waste.
// Numbers come from Claude Code's own session files; the waste comes from playing them through the
// rules (see replay.ts); what agentbudgie itself did comes from its own session records.
// The session file format is internal to Claude Code, so anything unexpected is skipped.
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import type { Config } from "./config.js";
import { fmt } from "./rules/budget.js";
import { preview } from "./rules/guard.js";
import { emptyResult, replayer, replayWants, type Entry, type ReplayResult } from "./replay.js";
import { sessionsDir, type SessionState, type Tokens } from "./state.js";
import { weighted } from "./usage.js";

const IMAGE_CHARS = 6_400;
const TOP = 8;

export interface ToolStat { calls: number; errors: number; chars: number }
export interface Output { tool: string; call: string; chars: number; session: string; at?: string }
export interface SessionRow {
  id: string; project?: string; title?: string; start?: string; end?: string;
  tokens: Tokens; weighted: number; calls: number; costUsd?: number; subagents: number;
}

export interface Report {
  files: number;
  sessions: number;
  subagentFiles: number;
  from?: string;
  to?: string;
  tokens: Tokens;
  weighted: number;
  replies: number;
  costUsd?: number;                    // Claude Code's own estimate, where the files have one
  calls: number;
  outputChars: number;                 // everything the tools returned to the agent
  tools: Record<string, ToolStat>;
  readFiles: Record<string, { reads: number; chars: number }>;
  biggest: Output[];
  costliest: SessionRow[];
  waste: ReplayResult;
  wasteChars: number;                  // unchanged re-reads + output over the cut size
  since?: number;                      // the window's start, if the report has one
  guarded?: { sessions: number; stopped: number; savepoints: number; loops: number; failures: number;
              rereads: number; trims: number; trimmedChars: number; wentBack: number; wentBackChars: number; oldTrims: number; oldTrimmedChars: number };
}

function zero(): Tokens {
  return { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

function sizeOf(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const c of content) {
    if (!c || typeof c !== "object") continue;
    const b = c as { type?: unknown; text?: unknown };
    n += b.type === "image" ? IMAGE_CHARS : typeof b.text === "string" ? b.text.length : 0;
  }
  return n;
}

/** The top-level session a file belongs to: its own id, or for a subagent file, its parent's. */
function sessionOf(path: string): { id: string; sub: boolean } {
  const dir = dirname(path);
  if (basename(dir) === "subagents") return { id: basename(dirname(dir)), sub: true };
  return { id: basename(path, ".jsonl"), sub: false };
}

/** A session file and its subagents' files. */
export function withSubagents(path: string): string[] {
  const dir = join(dirname(path), basename(path, ".jsonl"), "subagents");
  try {
    return [path, ...readdirSync(dir).filter((n) => n.endsWith(".jsonl")).map((n) => join(dir, n))];
  } catch {
    return [path];
  }
}

function pushTop(list: Output[], o: Output): void {
  if (list.length >= TOP && o.chars <= list[list.length - 1].chars) return;
  list.push(o);
  list.sort((a, b) => b.chars - a.chars);
  list.length = Math.min(list.length, TOP);
}

async function scan(path: string, r: Report, rows: Map<string, SessionRow>, seen: Set<string>, cfg: Config,
                    since?: number): Promise<void> {
  const rules = replayer(path, cfg, r.waste, 0);
  const { id, sub } = sessionOf(path);
  const row = rows.get(id) ?? { id, tokens: zero(), weighted: 0, calls: 0, subagents: 0 };
  rows.set(id, row);
  if (sub) row.subagents++;
  const pending = new Map<string, { name: string; input: unknown }>();
  // Claude Code's cost total adds up within one run of the program and starts again when the
  // session is resumed: keep the last total of each run
  const runs = new Map<number, number>();

  const lines = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of lines) {
    // cheap filters before parsing: only the kinds of lines used below
    const forRules = replayWants(line);
    if (!forRules && !line.includes('"type":"assistant"') &&
        !line.includes('"type":"ai-title"') && !line.includes('"type":"cost-state"')) continue;
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type === "ai-title" && typeof e.aiTitle === "string" && !sub) row.title = e.aiTitle;
    if (e.type === "cost-state" && typeof e.totalCostUSD === "number" && !sub) {
      const start = typeof e.startTime === "number" ? e.startTime : 0;
      if (!since || start >= since) runs.set(start, e.totalCostUSD);
    }
    const ts = typeof e.timestamp === "string" ? e.timestamp : undefined;
    if (since && ts && Date.parse(ts) < since) continue;  // before the report's window
    if (forRules) rules(e as Entry);
    if (ts) {
      if (!r.from || ts < r.from) r.from = ts;
      if (!r.to || ts > r.to) r.to = ts;
      if (!sub && (!row.start || ts < row.start)) row.start = ts;
      if (!sub && (!row.end || ts > row.end)) row.end = ts;
    }
    if (!sub && !row.project && typeof e.cwd === "string") row.project = basename(e.cwd);

    const msg = e.message as { id?: unknown; usage?: Record<string, unknown>; content?: unknown } | undefined;
    if (e.type === "assistant" && msg) {
      const u = msg.usage;
      const mid = typeof msg.id === "string" ? msg.id : undefined;
      if (u && (!mid || !seen.has(mid))) {  // a reply can be written on several lines, or in two files
        if (mid) seen.add(mid);
        const t = { input: num(u.input_tokens), output: num(u.output_tokens),
          cacheWrite: num(u.cache_creation_input_tokens), cacheRead: num(u.cache_read_input_tokens) };
        for (const k of Object.keys(t) as (keyof Tokens)[]) {
          r.tokens[k] += t[k];
          row.tokens[k] += t[k];
        }
        r.replies++;
      }
    }
    const blocks = Array.isArray(msg?.content) ? (msg!.content as Record<string, unknown>[]) : [];
    for (const b of blocks) {
      if (e.type === "assistant" && b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string") {
        if (pending.has(b.id)) continue;
        pending.set(b.id, { name: b.name, input: b.input });
        r.calls++;
        row.calls++;
        (r.tools[b.name] ??= { calls: 0, errors: 0, chars: 0 }).calls++;
      } else if (e.type === "user" && b.type === "tool_result" && typeof b.tool_use_id === "string") {
        const call = pending.get(b.tool_use_id);
        if (!call) continue;
        pending.delete(b.tool_use_id);
        const chars = sizeOf(b.content);
        const t = r.tools[call.name];
        t.chars += chars;
        if (b.is_error === true) t.errors++;
        r.outputChars += chars;
        const fp = (call.input as { file_path?: unknown } | undefined)?.file_path;
        if (call.name === "Read" && typeof fp === "string") {
          const f = (r.readFiles[fp] ??= { reads: 0, chars: 0 });
          f.reads++;
          f.chars += chars;
        }
        pushTop(r.biggest, { tool: call.name, call: preview(call.name, call.input), chars, session: row.title ?? id, at: ts });
      }
    }
  }
  if (runs.size) row.costUsd = (row.costUsd ?? 0) + [...runs.values()].reduce((a, b) => a + b, 0);
}

/** agentbudgie's own records for the sessions in the report. */
function guarded(ids: Set<string>): Report["guarded"] {
  let names: string[];
  try {
    names = readdirSync(sessionsDir()).filter((n) => n.endsWith(".json"));
  } catch {
    return undefined;
  }
  const g = { sessions: 0, stopped: 0, savepoints: 0, loops: 0, failures: 0, rereads: 0, trims: 0, trimmedChars: 0, wentBack: 0, wentBackChars: 0, oldTrims: 0, oldTrimmedChars: 0 };
  for (const n of names) {
    if (!ids.has(basename(n, ".json"))) continue;
    let s: SessionState;
    try {
      s = JSON.parse(readFileSync(join(sessionsDir(), n), "utf8"));
    } catch {
      continue;
    }
    g.sessions++;
    if (s.stopped) g.stopped++;
    if (s.savepoint && existsSync(s.savepoint.path)) g.savepoints++;
    for (const gs of Object.values(s.guards ?? {})) {
      g.loops += gs.caught?.loops ?? 0;
      g.failures += gs.caught?.failures ?? 0;
      g.rereads += gs.caught?.rereads ?? 0;
      g.trims += gs.caught?.trims ?? 0;
      g.trimmedChars += gs.caught?.trimmedChars ?? 0;
      if (gs.caught?.trims && gs.caught.wentBack === undefined) {   // recorded before 0.1.1, which didn't watch for going back
        g.oldTrims += gs.caught.trims;
        g.oldTrimmedChars += gs.caught.trimmedChars ?? 0;
      }
      g.wentBack += gs.caught?.wentBack ?? 0;
      g.wentBackChars += gs.caught?.wentBackChars ?? 0;
    }
  }
  return g.sessions ? g : undefined;
}

/** `since`: count only what happened from then on (ms). */
export async function buildReport(files: string[], cfg: Config, since?: number): Promise<Report> {
  const r: Report = {
    files: 0, sessions: 0, subagentFiles: 0, tokens: zero(), weighted: 0, replies: 0, calls: 0, outputChars: 0,
    tools: {}, readFiles: {}, biggest: [], costliest: [], waste: emptyResult(), wasteChars: 0,
  };
  const rows = new Map<string, SessionRow>();
  const seen = new Set<string>();
  for (const f of files) {
    try {
      await scan(f, r, rows, seen, cfg, since);
      r.files++;
      if (sessionOf(f).sub) r.subagentFiles++;
    } catch {
      // a file that vanished or can't be read: skip it
    }
  }
  for (const [k, row] of rows) if (!row.start && !row.calls && !weighted(row.tokens, cfg.weights)) rows.delete(k);  // nothing in the window
  r.sessions = rows.size;
  r.weighted = Math.round(weighted(r.tokens, cfg.weights));
  for (const row of rows.values()) row.weighted = Math.round(weighted(row.tokens, cfg.weights));
  const costs = [...rows.values()].map((x) => x.costUsd).filter((x): x is number => x !== undefined);
  if (costs.length) r.costUsd = costs.reduce((a, b) => a + b, 0);
  r.since = since;
  r.costliest = [...rows.values()].sort((a, b) => b.weighted - a.weighted).slice(0, TOP);
  r.wasteChars = r.waste.rereadChars + r.waste.trimmedChars;
  r.guarded = guarded(new Set(rows.keys()));
  return r;
}

// ---------- which files

/** The newest top-level Claude Code session file, or the one with this id. */
export function sessionFile(all: string[], id?: string): string | undefined {
  const top = all.filter((f) => !sessionOf(f).sub);
  if (id) return top.find((f) => basename(f, ".jsonl") === id);
  let best: { f: string; t: number } | undefined;
  for (const f of top) {
    try {
      const t = statSync(f).mtimeMs;
      if (!best || t > best.t) best = { f, t };
    } catch { /* gone */ }
  }
  return best?.f;
}

// ---------- text

const tok = (chars: number) => fmt(Math.round(chars / 4));
const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((100 * part) / whole)}%` : "-");
const day = (ts?: string) => (ts ? new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");

function shortPath(p: string): string {
  const parts = p.split("/").filter(Boolean);
  return parts.length > 3 ? `.../${parts.slice(-3).join("/")}` : p;
}

/** mcp__server__tool reads better as "tool (server)". */
function toolName(name: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? `${m[2]} (${m[1].replace(/^claude_ai_/, "").replace(/^claude-in-/, "")})` : name;
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function formatReport(r: Report, label: string): string {
  const out: string[] = [];
  const t = r.tokens;
  out.push(`agentbudgie report: ${label}`);
  out.push(`${r.sessions} session${r.sessions === 1 ? "" : "s"}` +
    (r.subagentFiles ? `, ${r.subagentFiles} subagent run${r.subagentFiles === 1 ? "" : "s"}` : "") +
    (r.from ? `, ${day(r.from)} to ${day(r.to)}` : ""));
  out.push("");
  out.push(`Tokens      ${fmt(r.weighted)} weighted  (${fmt(t.input)} in · ${fmt(t.output)} out · ${fmt(t.cacheWrite)} cache writes · ${fmt(t.cacheRead)} cache reads)`);
  if (r.since) out.push("Cost        not shown for a date range: Claude Code records it per run, not per day (see one session's report)");
  else if (r.costUsd !== undefined) out.push(`Cost        about $${r.costUsd.toFixed(2)}: Claude Code's own estimate at API prices (a plan doesn't bill this)`);
  out.push(`Tool calls  ${r.calls.toLocaleString("en")}, returning ~${tok(r.outputChars)} tokens of output for the agent to read`);
  out.push("");

  const tools = Object.entries(r.tools).sort((a, b) => b[1].chars - a[1].chars).slice(0, TOP);
  if (tools.length) {
    out.push("Output by tool");
    for (const [name, s] of tools) {
      out.push(`  ${clip(toolName(name), 34).padEnd(34)} ${String(s.calls).padStart(6)} calls  ~${tok(s.chars).padStart(5)} tokens  ${pct(s.chars, r.outputChars).padStart(4)}` +
        (s.errors ? `   ${s.errors} failed` : ""));
    }
    out.push("");
  }

  const w = r.waste;
  out.push("Waste found");
  out.push(`  unchanged re-reads   ${String(w.rereads).padStart(5)}   ~${tok(w.rereadChars)} tokens`);
  out.push(`  big outputs to cut   ${String(w.trims).padStart(5)}   ~${tok(w.trimmedChars)} tokens`);
  out.push(`  stuck loops          ${String(w.loops).padStart(5)}`);
  out.push(`  repeat failures      ${String(w.failures).padStart(5)}`);
  out.push(`  About ${pct(r.wasteChars, r.outputChars)} of tool output was a repeat or could be cut. Each of those tokens is also sent again on every later turn until the context is compacted.`);
  out.push("");

  const reread = Object.entries(w.rereadFiles).sort((a, b) => b[1].chars - a[1].chars).slice(0, 5);
  if (reread.length) {
    out.push("Most re-read unchanged files");
    for (const [p, s] of reread) out.push(`  ${String(s.count).padStart(3)}×  ~${tok(s.chars).padStart(5)} tokens  ${shortPath(p)}`);
    out.push("");
  }
  const read = Object.entries(r.readFiles).filter(([, s]) => s.reads > 1).sort((a, b) => b[1].reads - a[1].reads).slice(0, 5);
  if (read.length) {
    out.push("Most read files (changed or not)");
    for (const [p, s] of read) out.push(`  ${String(s.reads).padStart(3)}×  ~${tok(s.chars).padStart(5)} tokens  ${shortPath(p)}`);
    out.push("");
  }
  if (r.biggest.length) {
    out.push("Biggest outputs");
    for (const o of r.biggest.slice(0, 5)) out.push(`  ~${tok(o.chars).padStart(5)} tokens  ${clip(o.call, 70)}  (${day(o.at)})`);
    out.push("");
  }
  if (r.costliest.length > 1) {
    out.push("Biggest sessions");
    for (const s of r.costliest.slice(0, 5)) {
      out.push(`  ${fmt(s.weighted).padStart(6)}  ${day(s.start).padEnd(7)} ${clip(s.project ?? "", 22).padEnd(22)} ${clip(s.title ?? s.id, 50)}` +
        (s.costUsd !== undefined ? `  $${s.costUsd.toFixed(2)}` : ""));
    }
    out.push("");
  }
  const g = r.guarded;
  if (g) {
    out.push(`What agentbudgie did (${g.sessions} guarded session${g.sessions === 1 ? "" : "s"})`);
    const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
    out.push(`  refused: ${n(g.loops, "loop", "loops")}, ${n(g.failures, "repeat failure", "repeat failures")}, ` +
      `${n(g.rereads, "unchanged re-read", "unchanged re-reads")}`);
    // a cut the agent went back for saved nothing: it read the same thing again with another call.
    // Cuts from before 0.1.1 can't be checked for that, so they are never counted as saved.
    const tracked = g.trims - g.oldTrims;
    if (tracked) {
      const cut = g.trimmedChars - g.oldTrimmedChars;
      const kept = Math.max(0, cut - g.wentBackChars);
      out.push(`  cut ${n(tracked, "big output", "big outputs")}; the agent went back for ${g.wentBack} of them, ` +
        `so ~${tok(kept)} tokens stayed saved (~${tok(cut)} cut)`);
    }
    if (g.oldTrims) {
      out.push(`  ${tracked ? "and " : ""}${n(g.oldTrims, "cut", "cuts")} from before 0.1.1 (~${tok(g.oldTrimmedChars)} tokens): not counted as saved, ` +
        "since that version didn't notice when the agent went back for what was cut");
    }
    out.push(`  budget stops: ${g.stopped}, save points kept: ${g.savepoints}`);
  } else {
    out.push("agentbudgie wasn't guarding these sessions: the waste above is what it would have caught (`budgie init`).");
  }
  return out.join("\n");
}
