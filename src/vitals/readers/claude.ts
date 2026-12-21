// Reader for Claude Code session logs: ~/.claude/projects/<project>/<session>.jsonl, and each
// subagent's own file at <project>/<session>/subagents/<agent>.jsonl.
//
// What the log looks like (checked against a month of real logs in Step 0 and Step 1):
// - One JSON object per line. Lines that start with {"type":"..."} are bookkeeping (request copies,
//   titles, snapshots) and are skipped before parsing, unless their type is one we read.
// - A model reply is written as several "assistant" lines, one per block (text, thinking, tool_use),
//   that share message.id. The token usage is repeated on each; the last one counts.
// - Each reply carries the model (message.model), the CLI version (version) and the effort level
//   (effort). Placeholder replies written on errors have the model "<synthetic>" and are left out.
// - "user" lines are the user's prompts, but also tool results, notifications, pictures and the
//   summary written after a compaction. A typed prompt has origin.kind "human"; older lines have no
//   origin, and there a system-written line starts with a tag such as <task-notification>.
// - An interrupt is a user line whose text starts with "[Request interrupted by user".
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { readLines } from "../lines.js";
import { addCounts, bump, emptyCounts, IDLE_GAP_MS, localDay, topKey, UNKNOWN, type Counts, type SessionRecord, type Slice, type Tokens } from "../record.js";
import { addSignals, closeTurn, emptySignals, newSignalState, noteCall, notePrompt, noteReplyText, noteResult, type Call, type SignalState } from "../signals.js";

/** Raise this when what the reader counts changes: cached files are then read again from the start. */
export const READER_VERSION = 3;

export interface ClaudeFile { file: string; id: string; kind: "main" | "subagent"; parent?: string }

/** Everything the reader keeps between runs, so a file can be read on from where it stopped. */
export interface ClaudeState extends ClaudeFile {
  v: number;
  cwd?: string;            // the folder the session started in
  here?: string;           // the folder the latest line was written in (cd in a shell call moves it)
  start?: string;
  end?: string;
  lastMs?: number;
  activeMs: number;
  counts: Counts;          // the current slice's counts (s.signals.sig is its signals)
  slices: Record<string, StoredSlice>;
  cur?: string;            // the current slice's key
  fp?: { model: string; version: string; effort: string };   // the latest reply's
  models: Record<string, number>;
  versions: Record<string, number>;
  efforts: Record<string, number>;
  open?: { id: string; usage: Tokens; gaveUp?: boolean };   // the reply being read: its blocks may continue on the next lines
  signals: SignalState;
}

export function claudeLogRoot(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
}

/** Every session file under the root, subagents included. */
export function findClaudeFiles(root: string): ClaudeFile[] {
  if (!existsSync(root)) return [];
  const out: ClaudeFile[] = [];
  for (const project of readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const dir = join(root, project.name);
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith(".jsonl")) {
        out.push({ file: join(dir, e.name), id: e.name.slice(0, -6), kind: "main" });
      } else if (e.isDirectory()) {
        const sub = join(dir, e.name, "subagents");
        if (!existsSync(sub) || !statSync(sub).isDirectory()) continue;
        for (const s of readdirSync(sub)) {
          if (s.endsWith(".jsonl")) out.push({ file: join(sub, s), id: s.slice(0, -6), kind: "subagent", parent: e.name });
        }
      }
    }
  }
  return out;
}

type StoredSlice = Omit<Slice, "activeMinutes"> & { activeMs: number };

export function newClaudeState(f: ClaudeFile): ClaudeState {
  return { ...f, v: READER_VERSION, activeMs: 0, counts: emptyCounts(), slices: {}, models: {}, versions: {}, efforts: {}, signals: newSignalState() };
}

const PENDING = "?";   // a slice before the session's first reply: its fingerprint isn't known yet

/**
 * Makes the slice for this day and the latest fingerprint the current one: counts go to it from now.
 * A slice started before the first reply takes that reply's fingerprint.
 */
function enter(s: ClaudeState, day: string): void {
  const fp = s.fp;
  const key = fp ? `${day}|${fp.model}|${fp.version}|${fp.effort}` : `${day}|${PENDING}`;
  if (key === s.cur && s.slices[key]) return;
  const prev = s.cur ? s.slices[s.cur] : undefined;
  if (prev && fp && prev.model === PENDING && prev.day === day) {
    delete s.slices[s.cur!];
    const into = s.slices[key];
    if (into) {
      addCounts(into.counts, prev.counts); addSignals(into.signals, prev.signals); into.activeMs += prev.activeMs;
    } else {
      s.slices[key] = { ...prev, model: fp.model, version: fp.version, effort: fp.effort };
    }
  } else if (!s.slices[key]) {
    s.slices[key] = { day, model: fp?.model ?? PENDING, version: fp?.version ?? PENDING, effort: fp?.effort ?? PENDING,
                      activeMs: 0, counts: emptyCounts(), signals: emptySignals() };
  }
  s.cur = key;
  point(s);
}

/** Points the running counts at the current slice. Done again after the state comes back from the cache. */
function point(s: ClaudeState): void {
  const slice = s.cur ? s.slices[s.cur] : undefined;
  if (!slice) return;
  s.counts = slice.counts;
  s.signals.sig = slice.signals;
}

function dayOf(s: ClaudeState, ts: unknown): string {
  const ms = typeof ts === "string" ? Date.parse(ts) : NaN;
  if (!Number.isNaN(ms)) return localDay(ms);
  return s.cur ? s.slices[s.cur]?.day ?? UNKNOWN : UNKNOWN;
}

const READ_TYPES = new Set(["user", "assistant", "system"]);
const LEADING_TYPE = /^\{"type":"([^"]+)"/;
const INTERRUPT = "[Request interrupted by user";

/** Reads the file from `from` into the state; returns the offset to read on from next time. */
export function readClaude(s: ClaudeState, from: number): number {
  point(s);
  return readLines(s.file, from, (line) => takeLine(s, line));
}

/** Reads one log line into the state. */
export function takeLine(s: ClaudeState, line: string): void {
  const lead = LEADING_TYPE.exec(line);
  if (lead && !READ_TYPES.has(lead[1])) return;
  let o: Entry;
  try { o = JSON.parse(line) as Entry; } catch { return; }
  if (!o || typeof o !== "object") return;
  take(s, o);
}

interface Block { type?: string; id?: string; name?: string; input?: unknown; text?: string; is_error?: boolean; tool_use_id?: string }
interface Entry {
  type?: string; subtype?: string; timestamp?: string; cwd?: string; version?: string; effort?: unknown;
  isMeta?: boolean; isCompactSummary?: boolean; origin?: { kind?: string };
  message?: { id?: string; model?: string; content?: unknown; usage?: Record<string, unknown> };
}

function take(s: ClaudeState, o: Entry): void {
  if (o.type !== "user" && o.type !== "assistant" && o.type !== "system") return;
  if (typeof o.cwd === "string") {
    if (!s.cwd) s.cwd = o.cwd;
    s.here = o.cwd;
  }
  const day = dayOf(s, o.timestamp);
  if (o.type === "assistant" && o.message && o.message.model !== "<synthetic>" && (!s.open || s.open.id !== o.message.id || !o.message.id)) {
    s.fp = { model: o.message.model || UNKNOWN, version: o.version || UNKNOWN,
             effort: typeof o.effort === "string" && o.effort ? o.effort : UNKNOWN };
  }
  enter(s, day);
  clock(s, o.timestamp);
  if (o.type === "system") {
    if (o.subtype === "compact_boundary") s.counts.compactions++;
    else if (o.subtype === "api_error") s.counts.apiErrors++;
  } else if (o.type === "assistant") {
    assistant(s, o);
  } else {
    user(s, o);
  }
}

function clock(s: ClaudeState, ts: unknown): void {
  if (typeof ts !== "string") return;
  const ms = Date.parse(ts);
  if (Number.isNaN(ms)) return;
  if (!s.start || ts < s.start) s.start = ts;
  if (!s.end || ts > s.end) s.end = ts;
  if (s.lastMs !== undefined && ms > s.lastMs && ms - s.lastMs <= IDLE_GAP_MS) {
    s.activeMs += ms - s.lastMs;
    if (s.cur && s.slices[s.cur]) s.slices[s.cur].activeMs += ms - s.lastMs;
  }
  if (s.lastMs === undefined || ms > s.lastMs) s.lastMs = ms;
}

function assistant(s: ClaudeState, o: Entry): void {
  const m = o.message;
  if (!m || m.model === "<synthetic>") return;
  const id = m.id ?? "";
  if (!s.open || s.open.id !== id || !id) {
    closeReply(s);
    s.counts.replies++;
    bump(s.models, m.model || UNKNOWN);
    bump(s.versions, o.version || UNKNOWN);
    bump(s.efforts, typeof o.effort === "string" && o.effort ? o.effort : UNKNOWN);
    s.open = { id, usage: zeroTokens() };
  }
  if (m.usage) s.open.usage = usageOf(m.usage);
  if (Array.isArray(m.content)) {
    for (const b of m.content as Block[]) {
      if (!b) continue;
      if (b.type === "tool_use" && typeof b.name === "string") {
        bump(s.counts.toolCalls, toolName(b.name));
        noteCall(s.signals, claudeCall(b), s.here ?? s.cwd);
      } else if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
        s.open.gaveUp = noteReplyText(s.signals, b.text, s.open.gaveUp === true);
      }
    }
  }
}

function user(s: ClaudeState, o: Entry): void {
  const content = o.message?.content;
  const blocks: Block[] = Array.isArray(content) ? (content as Block[]).filter((b) => b && typeof b === "object") : [];
  const results = blocks.filter((b) => b.type === "tool_result");
  for (const r of results) {
    if (r.is_error === true) s.counts.toolErrors++;
    noteResult(s.signals, r.tool_use_id, r.is_error === true);
  }
  const text = typeof content === "string" ? content : blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n");
  const t = text.trimStart();
  if (t.startsWith(INTERRUPT)) { s.counts.interrupts++; return; }
  if (results.length || o.isMeta || o.isCompactSummary) return;
  if (isPrompt(o, t)) {
    s.counts.prompts++;
    notePrompt(s.signals, t);
  }
}

function isPrompt(o: Entry, t: string): boolean {
  if (!t) return false;
  const kind = o.origin?.kind;
  if (kind !== undefined) return kind === "human" && !t.startsWith("<local-command");
  if (t.startsWith("<command-name>")) return true;   // a slash command the user typed
  return !t.startsWith("<");                        // <task-notification>, <system-reminder>, ...
}

const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead"]);

/** A tool call as the signals see it. */
function claudeCall(b: Block): Call {
  const name = toolName(b.name ?? "");
  const i = (b.input && typeof b.input === "object" ? b.input : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const files = (...v: unknown[]) => v.map(str).filter((x): x is string => !!x);
  const base = { id: b.id, name, input: b.input };
  if (READ_TOOLS.has(name)) return { ...base, kind: "read", files: files(i.file_path, i.notebook_path, i.path) };
  if (name === "Edit") return { ...base, kind: "edit", files: files(i.file_path), edits: [{ old: str(i.old_string) ?? "", new: str(i.new_string) ?? "" }] };
  if (name === "MultiEdit") {
    const edits = Array.isArray(i.edits) ? (i.edits as Array<Record<string, unknown>>).map((e) => ({ old: str(e?.old_string) ?? "", new: str(e?.new_string) ?? "" })) : [];
    return { ...base, kind: "edit", files: files(i.file_path), edits };
  }
  if (name === "NotebookEdit") return { ...base, kind: "edit", files: files(i.notebook_path) };
  if (name === "Write") return { ...base, kind: "write", files: files(i.file_path) };
  if (name === "Bash") return { ...base, kind: "shell", command: str(i.command) ?? "" };
  return { ...base, kind: "other" };
}

/** Claude Code's own names are already the canonical ones; MCP tools are counted together. */
function toolName(name: string): string {
  return name.startsWith("mcp__") ? "mcp" : name;
}

function zeroTokens(): Tokens {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function usageOf(u: Record<string, unknown>): Tokens {
  return { input: num(u.input_tokens), output: num(u.output_tokens),
           cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) };
}

function addTokens(a: Tokens, b: Tokens): void {
  a.input += b.input; a.output += b.output; a.cacheRead += b.cacheRead; a.cacheWrite += b.cacheWrite;
}

function closeReply(s: ClaudeState): void {
  if (s.open) addTokens(s.counts.tokens, s.open.usage);
  s.open = undefined;
}

/** The session record for the state as read so far. Doesn't change the state. */
export function claudeRecord(s: ClaudeState): SessionRecord {
  // Copies of the slices, with the reply and the turn still open counted into the current one.
  const slices: Slice[] = Object.entries(s.slices).map(([key, x]) => {
    const c = emptyCounts(); addCounts(c, x.counts);
    const g = emptySignals(); addSignals(g, x.signals);
    if (key === s.cur) {
      if (s.open) addTokens(c.tokens, s.open.usage);
      closeTurn(g, s.signals.turn);
    }
    return { day: x.day, model: x.model, version: x.version, effort: x.effort,
             activeMinutes: Math.round(x.activeMs / 600) / 100, counts: c, signals: g };
  }).filter((x) => x.model !== PENDING || x.counts.prompts > 0 || x.counts.replies > 0)
    .sort((a, b) => a.day.localeCompare(b.day));
  const counts = emptyCounts();
  const signals = emptySignals();
  for (const x of slices) { addCounts(counts, x.counts); addSignals(signals, x.signals); }
  const cwd = s.cwd ?? "";
  return {
    agent: "claude-code", id: s.id, kind: s.kind, parent: s.parent, file: s.file,
    project: cwd ? basename(cwd) || cwd : UNKNOWN,
    projectId: createHash("sha1").update(cwd).digest("hex").slice(0, 8),
    start: s.start, end: s.end,
    activeMinutes: Math.round(s.activeMs / 600) / 100,
    counts,
    signals,
    fingerprint: { model: topKey(s.models), version: topKey(s.versions), effort: topKey(s.efforts) },
    mix: { models: { ...s.models }, versions: { ...s.versions }, efforts: { ...s.efforts } },
    slices,
  };
}
