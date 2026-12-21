// The session record: one shape for every agent. Readers fill it in; signals, baselines and reports
// read it. It holds counts and fingerprints only, never prompts, replies or code, because it's what
// the cache keeps on disk.

import type { SignalCounts } from "./signals.js";

export type Agent = "claude-code";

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
}

export const IDLE_GAP_MS = 5 * 60_000;
export const UNKNOWN = "unknown";

export function emptyCounts(): Counts {
  return { prompts: 0, replies: 0, toolCalls: {}, toolErrors: 0, interrupts: 0, compactions: 0, apiErrors: 0,
           tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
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
