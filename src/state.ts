// Per-session state in ~/.agentbudgie/sessions/<session id>.json.
// Hooks can run at the same time, so every change happens under a short lock file and is written
// to a temp file first, then renamed into place.
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { home } from "./config.js";
import type { GuardState } from "./rules/guard.js";
import type { SessionLog } from "./savepoint.js";

export interface Tokens { input: number; output: number; cacheWrite: number; cacheRead: number }

export interface Snapshot {               // what the agent itself reports (Claude Code status line)
  at: number;
  costUsd?: number;
  contextPercent?: number;
  fiveHourPercent?: number;
  fiveHourResetsAt?: number;
  weeklyPercent?: number;
  weeklyResetsAt?: number;
}

export interface Extra { tokens: number; turns: number; steps: number; minutes: number; usd: number }

export interface SessionState {
  id: string;
  agent: string;
  cwd?: string;
  projectDir?: string;                             // the folder the session started in (save points go here)
  transcriptPath?: string;
  startedAt: number;
  lastEventAt: number;
  activeMs: number;
  turns: number;
  steps: number;
  tokens: Tokens;
  read: { offset: number; recentIds: string[] };  // session file read position, and last reply ids seen
  warned: number[];                                // heads-ups already given (percent levels)
  stopped?: { at: number; reason: string };
  extra: Extra;                                    // added by `budgie extend`
  snapshot?: Snapshot;
  subagents?: string[];                            // finished subagents already counted
  denied?: number;                                 // tool calls refused since the last extend
  deniedRound?: boolean;                           // a refusal was already counted in this round of tool calls
  guards?: Record<string, GuardState>;             // loop and re-read memory, per agent ("main" or a subagent id)
  log?: SessionLog;                                // what a save point needs: prompts, files changed, commands
  savepoint?: { at: number; path: string };        // the last save point written
  secrets?: { blocked: number; hidden: number; log?: BlockEntry[] };  // calls refused and outputs changed by the secrets guard
}

/** One refusal by the secrets guard, kept so the user can check later that it was right (`budgie blocks`).
 * `what` is the call with secret values hidden, shortened; it stays on this machine. */
export interface BlockEntry { at: number; tool: string; what: string; why: string }
export const BLOCK_LOG_MAX = 30;  // per session: the latest ones

const IDLE_GAP_MS = 5 * 60_000;  // a gap longer than this is a break, not work
const LOCK_WAIT_MS = 300;
const LOCK_STALE_MS = 5_000;

export function sessionsDir(): string {
  return join(home(), "sessions");
}

export function safeId(id: string): string {
  return id.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 120) || "unknown";
}

function pathFor(id: string): string {
  return join(sessionsDir(), `${safeId(id)}.json`);
}

export function freshState(id: string, agent: string, now: number): SessionState {
  return {
    id, agent, startedAt: now, lastEventAt: now, activeMs: 0, turns: 0, steps: 0,
    tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
    read: { offset: 0, recentIds: [] }, warned: [],
    extra: { tokens: 0, turns: 0, steps: 0, minutes: 0, usd: 0 },
  };
}

/** Every secrets refusal logged in sessions active since this time, oldest first. */
export function blockLog(since: number): (BlockEntry & { session: string; agent: string })[] {
  const out: (BlockEntry & { session: string; agent: string })[] = [];
  let names: string[] = [];
  try { names = readdirSync(sessionsDir()).filter((n) => n.endsWith(".json")); } catch { return out; }
  for (const n of names) {
    try {
      const st = JSON.parse(readFileSync(join(sessionsDir(), n), "utf8")) as SessionState;
      if ((st.lastEventAt ?? 0) < since) continue;
      for (const e of st.secrets?.log ?? []) if (e.at >= since) out.push({ ...e, session: st.id, agent: st.agent });
    } catch { /* a file being written, or not ours */ }
  }
  return out.sort((a, b) => a.at - b.at);
}

export function loadState(id: string): SessionState | undefined {
  try {
    return JSON.parse(readFileSync(pathFor(id), "utf8")) as SessionState;
  } catch {
    return undefined;
  }
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function lock(path: string): () => void {
  const lockPath = `${path}.lock`;
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lockPath, "wx"));
      return () => { try { unlinkSync(lockPath); } catch { /* already gone */ } };
    } catch {
      try {  // a crashed hook can leave a lock behind
        if (Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS) unlinkSync(lockPath);
      } catch { /* gone in between */ }
      if (Date.now() > until) return () => undefined;  // carry on unlocked rather than block the agent
      sleep(10);
    }
  }
}

/** Load (or create), change and save a session's state in one locked step. */
export function updateState(id: string, agent: string, change: (s: SessionState) => void, now = Date.now(),
                            countTime = true): SessionState {
  mkdirSync(sessionsDir(), { recursive: true });
  const path = pathFor(id);
  const unlock = lock(path);
  try {
    const s = loadState(id) ?? freshState(id, agent, now);
    if (countTime) {
      s.activeMs += Math.max(0, Math.min(now - s.lastEventAt, IDLE_GAP_MS));
      s.lastEventAt = now;
    }
    change(s);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(s));
    renameSync(tmp, path);
    return s;
  } finally {
    unlock();
  }
}

/** The session that changed most recently (for `budgie status` and `budgie extend`). */
export function latestSessionId(): string | undefined {
  let best: { id: string; t: number } | undefined;
  try {
    for (const f of readdirSync(sessionsDir())) {
      if (!f.endsWith(".json")) continue;
      const t = statSync(join(sessionsDir(), f)).mtimeMs;
      if (!best || t > best.t) best = { id: f.slice(0, -5), t };
    }
  } catch { /* no sessions yet */ }
  return best?.id;
}
