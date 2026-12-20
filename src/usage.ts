// Token use from an agent's session file (JSON lines). The formats are internal to each agent and
// can change, so this is best effort: read only the lines added since last time, count each reply
// once (by message id), and skip anything that doesn't look as expected. Each agent gives a parser.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { Config } from "./config.js";
import type { SessionState, Tokens } from "./state.js";

const MAX_READ = 32 * 1024 * 1024;  // never read more than this in one hook call
const KEEP_IDS = 64;

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

/** One session file line's token use: per reply (added up), or the session's total so far. */
export interface PlanLimits { fiveHourPercent?: number; fiveHourResetsAt?: number; weeklyPercent?: number; weeklyResetsAt?: number }
export type LineUsage = { id?: string; tokens: Tokens; total?: boolean; limits?: PlanLimits } | undefined;
export type UsageParser = (line: string) => LineUsage;

/** Claude Code: assistant lines carry message.usage; one reply can be written on several lines. */
export const claudeUsage: UsageParser = (line) => {
  if (!line.includes('"usage"')) return undefined;  // cheap filter before parsing
  let entry: { type?: string; message?: { id?: string; usage?: Record<string, unknown> } };
  try {
    entry = JSON.parse(line);
  } catch {
    return undefined;
  }
  const u = entry.message?.usage;
  if (entry.type !== "assistant" || !u) return undefined;
  return { id: entry.message?.id, tokens: { input: num(u.input_tokens), output: num(u.output_tokens),
    cacheWrite: num(u.cache_creation_input_tokens), cacheRead: num(u.cache_read_input_tokens) } };
};

/** Add the replies written since the last read to `s.tokens`. Returns how many replies were added. */
export function readNewUsage(s: SessionState, path: string | undefined, parse: UsageParser = claudeUsage): number {
  if (!path) return 0;
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return 0;
  }
  if (path !== s.transcriptPath || size < s.read.offset) {  // a different or rewritten file: start over
    s.transcriptPath = path;
    s.read = { offset: 0, recentIds: [] };
    s.tokens = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  }
  const start = s.read.offset;
  const length = Math.min(size - start, MAX_READ);
  if (length <= 0) return 0;
  const buf = Buffer.alloc(length);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, length, start);
  } finally {
    closeSync(fd);
  }
  const lastNewline = buf.lastIndexOf(0x0a);
  if (lastNewline < 0) return 0;  // a line still being written: wait for the next call
  s.read.offset = start + lastNewline + 1;

  const seen = new Set(s.read.recentIds);
  let added = 0;
  for (const line of buf.subarray(0, lastNewline).toString("utf8").split("\n")) {
    const u = parse(line);
    if (!u) continue;
    if (u.id) {  // one reply can be written as several lines with the same usage
      if (seen.has(u.id)) continue;
      seen.add(u.id);
      s.read.recentIds.push(u.id);
    }
    if (u.limits) s.snapshot = { ...(s.snapshot ?? {}), ...u.limits, at: Date.now() };
    if (u.total) s.tokens = { ...u.tokens };
    else for (const k of Object.keys(u.tokens) as (keyof Tokens)[]) s.tokens[k] += u.tokens[k];
    added++;
  }
  s.read.recentIds = s.read.recentIds.slice(-KEEP_IDS);
  return added;
}

/** Token use in a whole file, e.g. a finished subagent's session file. */
export function fileUsage(path: string, parse: UsageParser = claudeUsage): Tokens {
  const s = { read: { offset: 0, recentIds: [] }, tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
    transcriptPath: path } as unknown as SessionState;
  for (;;) {  // big files are read in parts; stop when a read makes no progress
    const before = s.read.offset;
    readNewUsage(s, path, parse);
    if (s.read.offset === before) break;
  }
  return s.tokens;
}

export function weighted(t: Tokens, w: Config["weights"]): number {
  return Math.round(t.input * w.input + t.output * w.output + t.cacheWrite * w.cacheWrite + t.cacheRead * w.cacheRead);
}

/** Gemini CLI (and its JSONL chat file): "gemini" messages carry tokens once the reply is complete;
 * the same message id is written again as it fills in. Input includes the cached part. */
export const geminiUsage: UsageParser = (line) => {
  if (!line.includes('"tokens"') || !line.includes('"gemini"')) return undefined;
  let e: { id?: string; type?: string; tokens?: Record<string, unknown> | null };
  try {
    e = JSON.parse(line);
  } catch {
    return undefined;
  }
  const t = e.tokens;
  if (e.type !== "gemini" || !t || typeof t !== "object") return undefined;
  const cached = num(t.cached);
  return { id: e.id, tokens: { input: Math.max(0, num(t.input) + num(t.tool) - cached),
    output: num(t.output) + num(t.thoughts), cacheWrite: 0, cacheRead: cached } };
};

/** Codex rollout file: `event_msg` lines of type token_count carry the session's running total, and
 * the plan's 5-hour and weekly limits. Input includes the cached part. */
export const codexUsage: UsageParser = (line) => {
  if (!line.includes('"token_count"')) return undefined;
  let e: { type?: string; payload?: { type?: string; info?: { total_token_usage?: Record<string, unknown> } | null;
    rate_limits?: Record<string, { used_percent?: unknown; window_minutes?: unknown; resets_at?: unknown } | null> | null } };
  try {
    e = JSON.parse(line);
  } catch {
    return undefined;
  }
  const p = e.payload;
  if (e.type !== "event_msg" || p?.type !== "token_count") return undefined;
  const limits: PlanLimits = {};
  for (const w of Object.values(p.rate_limits ?? {})) {
    if (!w || typeof w.used_percent !== "number") continue;
    const resets = typeof w.resets_at === "number" ? w.resets_at : undefined;
    if (w.window_minutes === 300) Object.assign(limits, { fiveHourPercent: w.used_percent, fiveHourResetsAt: resets });
    else if (w.window_minutes === 10_080) Object.assign(limits, { weeklyPercent: w.used_percent, weeklyResetsAt: resets });
  }
  const t = p.info?.total_token_usage;
  if (!t) return Object.keys(limits).length ? { tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }, limits, total: false } : undefined;
  const cached = num(t.cached_input_tokens);
  return { total: true, limits: Object.keys(limits).length ? limits : undefined, tokens: {
    input: Math.max(0, num(t.input_tokens) - cached), output: num(t.output_tokens),
    cacheWrite: num(t.cache_write_input_tokens), cacheRead: cached } };
};

/** Antigravity CLI transcript (transcript_full.jsonl, not documented; seen in agy 1.6.1): one line per
 * step, and a model call's line carries its own input_tokens (without the cached part),
 * cache_read_tokens and output_tokens. */
export const antigravityUsage: UsageParser = (line) => {
  if (!line.includes('"input_tokens"')) return undefined;
  let e: Record<string, unknown>;
  try {
    e = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof e.input_tokens !== "number") return undefined;
  return { id: typeof e.step_index === "number" ? `step-${e.step_index}` : undefined, tokens: {
    input: num(e.input_tokens), output: num(e.output_tokens), cacheWrite: 0, cacheRead: num(e.cache_read_tokens) } };
};

/** The parser for a session's agent (as recorded in its state). */
export function usageFor(agent: string | undefined): UsageParser {
  return ({ gemini: geminiUsage, codex: codexUsage, antigravity: antigravityUsage } as Record<string, UsageParser>)[agent ?? ""] ?? claudeUsage;
}
