// The session record: one shape for every agent. Readers fill it in; signals, baselines and reports
// read it. It holds counts and fingerprints only, never prompts, replies or code, because it's what
// the cache keeps on disk.

import type { SignalCounts } from "./signals.js";

export type Agent = "claude-code" | "codex" | "gemini-cli" | "antigravity-cli";

export const AGENT_LABELS: Record<Agent, string> = {
  "claude-code": "Claude Code", codex: "Codex", "gemini-cli": "Gemini CLI", "antigravity-cli": "Antigravity CLI",
};

/** "claude", "claude-code", "Claude Code" -> "claude-code"; undefined if it isn't one. */
export function agentOf(name: string): Agent | undefined {
  const n = name.toLowerCase().replace(/[\s_]+/g, "-");
  const all = Object.keys(AGENT_LABELS) as Agent[];
  return all.find((a) => a === n || a.split("-")[0] === n);
}

export interface Tokens { input: number; output: number; cacheRead: number; cacheWrite: number }

export interface Counts {
  prompts: number;        // what the user typed (slash commands included); not notifications or tool results
  replies: number;        // model replies, each counted once however many blocks it has
  toolCalls: Record<string, number>;  // per tool; MCP tools are counted as "mcp"
  toolErrors: number;     // tool results marked as errors
  interrupts: number;     // the user stopped the agent
  compactions: number;    // the conversation was summarised to free space
  apiErrors: number;      // a request to the model failed (retries included)
  tokens: Tokens;
}

/** What the agent was running: the fields a change in behaviour is tied to. */
export interface Fingerprint { model: string; version: string; effort: string }

/**
 * One session's work on one local day with one fingerprint: the unit baselines and reports compare.
 * A session that runs over several days, or changes model, version or effort, has several.
 */
export interface Slice extends Fingerprint {
  day: string;            // local date, YYYY-MM-DD
  activeMinutes: number;
  counts: Counts;
  signals: SignalCounts;
}

export interface SessionRecord {
  agent: Agent;
  id: string;
  kind: "main" | "subagent";
  parent?: string;        // for a subagent: the session that started it
  file: string;
  project: string;        // the last folder of the working directory
  projectId: string;      // a short hash of the whole working directory, to tell same-named folders apart
  start?: string;         // ISO time of the first and last line with a time
  end?: string;
  activeMinutes: number;  // time between lines, leaving out gaps longer than IDLE_GAP_MS
  counts: Counts;
  signals: SignalCounts;
  fingerprint: Fingerprint;          // the most used value of each field, by replies
  mix: { models: Record<string, number>; versions: Record<string, number>; efforts: Record<string, number> };
  slices: Slice[];
}

export const IDLE_GAP_MS = 5 * 60_000;
export const UNKNOWN = "unknown";

export function emptyCounts(): Counts {
  return { prompts: 0, replies: 0, toolCalls: {}, toolErrors: 0, interrupts: 0, compactions: 0, apiErrors: 0,
           tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
}

export function addCounts(a: Counts, b: Counts): void {
  a.prompts += b.prompts; a.replies += b.replies; a.toolErrors += b.toolErrors; a.interrupts += b.interrupts;
  a.compactions += b.compactions; a.apiErrors += b.apiErrors;
  for (const [k, v] of Object.entries(b.toolCalls)) bump(a.toolCalls, k, v);
  a.tokens.input += b.tokens.input; a.tokens.output += b.tokens.output;
  a.tokens.cacheRead += b.tokens.cacheRead; a.tokens.cacheWrite += b.tokens.cacheWrite;
}

/** The local date of a time, YYYY-MM-DD. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function totalToolCalls(c: Counts): number {
  return Object.values(c.toolCalls).reduce((a, b) => a + b, 0);
}

/** The key with the highest count; ties go to the one seen first. */
export function topKey(m: Record<string, number>): string {
  let best = UNKNOWN, n = 0;
  for (const [k, v] of Object.entries(m)) if (v > n) { best = k; n = v; }
  return best;
}

export function bump(m: Record<string, number>, k: string, by = 1): void {
  m[k] = (m[k] ?? 0) + by;
}
