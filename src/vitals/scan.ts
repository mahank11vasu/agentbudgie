// Find the session files, read what's new in each and keep the result in a cache, so the first run
// reads the whole history once and later runs only read the lines added since.
//
// One cache per agent (~/.agentbudgie/vitals/cache/<agent>.json) holds, per file: its size, modified time, how far
// it was read, and the reader's counts so far. Counts and fingerprints only: no prompts, replies or code.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { record, type SessionState } from "./builder.js";
import { claudeReader } from "./readers/claude.js";
import { antigravityReader } from "./readers/antigravity.js";
import { codexReader } from "./readers/codex.js";
import { geminiReader } from "./readers/gemini.js";
import type { Reader } from "./readers/reader.js";
import type { Agent, SessionRecord } from "./record.js";

export const READERS: Reader[] = [claudeReader, codexReader, geminiReader, antigravityReader];

/** Canary runs work in folders named like this; they're left out of everything but the canary. */
export const CANARY_PREFIX = "vitals-canary-";

export interface ScanOptions {
  root?: string;        // where the logs are; the agent's own folder by default (one reader only)
  home?: string;        // where vitals keeps its cache; ~/.agentbudgie/vitals by default (or VITALS_HOME)
  sinceMs?: number;     // only files written to since then
  useCache?: boolean;   // default true
}

export interface ScanStats { files: number; bytes: number; fromCache: number; read: number; readBytes: number; unread: number; ms: number }

interface CacheEntry { size: number; mtimeMs: number; offset: number; state: SessionState }
interface CacheFile { v: number; files: Record<string, CacheEntry> }

/** Where vitals keeps its cache and canary tasks: inside agentbudgie's folder, so AGENTBUDGIE_HOME moves it too. */
export function vitalsHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.VITALS_HOME || join(env.AGENTBUDGIE_HOME || join(homedir(), ".agentbudgie"), "vitals");
}

/** Left in ~/.vitals after its data moved, so the move happens once and the folder explains itself. */
export const MOVED_NOTE = "MOVED.txt";

/**
 * Before agentbudgie 0.2.0, vitals was its own tool and kept its data in ~/.vitals. Move that data
 * once, the first time `budgie vitals` runs. Returns a line for the user, or "" when there was
 * nothing to do. Never merges two folders: if both have data, nothing moves and the line says so.
 */
export function moveOldHome(env: NodeJS.ProcessEnv = process.env, old = join(homedir(), ".vitals"), now = new Date()): string {
  if (env.VITALS_HOME) return "";
  if (!existsSync(old) || existsSync(join(old, MOVED_NOTE))) return "";
  const home = vitalsHome(env);
  if (existsSync(home) && readdirSync(home).length) {
    return `${old} is still there, but vitals now keeps its data in ${home}, so nothing was moved. ` +
      `If you had canary tasks there, copy its canary folder across; then delete ${old}.`;
  }
  mkdirSync(dirname(home), { recursive: true });
  rmSync(home, { recursive: true, force: true });       // only ever an empty folder here
  try { renameSync(old, home); } catch {                 // another disk: copy, then remove
    cpSync(old, home, { recursive: true });
    rmSync(old, { recursive: true, force: true });
  }
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, MOVED_NOTE), `vitals is part of agentbudgie now (budgie vitals). Its data moved to ${home} ` +
    `on ${now.toISOString().slice(0, 10)}.\nThis folder can be deleted.\n`);
  return `Moved vitals' data from ${old} to ${home}.`;
}

export function cachePath(home: string, agent: Agent = "claude-code"): string {
  return join(home, "cache", `${agent}.json`);
}

function loadCache(path: string, v: number): CacheFile {
  try {
    const c = JSON.parse(readFileSync(path, "utf8")) as CacheFile;
    if (c && c.v === v && c.files && typeof c.files === "object") return c;
  } catch { /* missing or unreadable: start over */ }
  return { v, files: {} };
}

function saveCache(path: string, c: CacheFile): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(c));
  renameSync(tmp, path);
}

export function emptyStats(): ScanStats {
  return { files: 0, bytes: 0, fromCache: 0, read: 0, readBytes: 0, unread: 0, ms: 0 };
}

/** One agent's sessions. */
export function scanAgent(reader: Reader, opts: ScanOptions = {}): { records: SessionRecord[]; stats: ScanStats } {
  const t0 = Date.now();
  const root = opts.root ?? reader.root();
  const useCache = opts.useCache !== false;
  const path = cachePath(opts.home ?? vitalsHome(), reader.agent);
  const cache = useCache ? loadCache(path, reader.version) : { v: reader.version, files: {} };
  const stats = emptyStats();
  const records: SessionRecord[] = [];
  const present = new Set<string>();
  let changed = false;

  for (const f of reader.find(root)) {
    present.add(f.file);
    let st;
    try { st = statSync(f.file); } catch { continue; }
    if (opts.sinceMs !== undefined && st.mtimeMs < opts.sinceMs) continue;
    stats.files++;
    stats.bytes += st.size;

    let entry = cache.files[f.file];
    const same = entry && entry.size === st.size && entry.mtimeMs === st.mtimeMs;
    if (!entry || entry.state?.v !== reader.version || st.size < entry.offset || (!same && reader.wholeFile?.(f.file))) {
      entry = { size: 0, mtimeMs: 0, offset: 0, state: reader.newState(f) };   // new, rewritten, or read whole
    }
    if (entry.size === st.size && entry.mtimeMs === st.mtimeMs && entry.offset > 0) {
      stats.fromCache++;
    } else {
      const before = entry.offset;
      entry.offset = reader.read(entry.state, entry.offset);
      if (entry.offset === 0 && st.size > 0 && reader.wholeFile?.(f.file)) { stats.unread++; continue; }
      entry.size = st.size;
      entry.mtimeMs = st.mtimeMs;
      cache.files[f.file] = entry;
      stats.read++;
      stats.readBytes += st.size - before;
      changed = true;
    }
    records.push(record(entry.state));
  }

  for (const p of Object.keys(cache.files)) {
    if (!present.has(p)) { delete cache.files[p]; changed = true; }
  }
  if (useCache && changed) saveCache(path, cache);
  stats.ms = Date.now() - t0;
  return { records, stats };
}

/**
 * How many bytes a scan would read now: the new part of each log in the window that the cache
 * hasn't read yet (all of it for a log it doesn't know). Only looks at file sizes, reads nothing.
 */
export function pendingBytes(opts: ScanOptions & { agents?: Agent[] } = {}): number {
  let total = 0;
  for (const reader of READERS) {
    if (opts.agents && !opts.agents.includes(reader.agent)) continue;
    const cache = opts.useCache === false ? { v: reader.version, files: {} as Record<string, CacheEntry> }
      : loadCache(cachePath(opts.home ?? vitalsHome(), reader.agent), reader.version);
    for (const f of reader.find(opts.root ?? reader.root())) {
      let st;
      try { st = statSync(f.file); } catch { continue; }
      if (opts.sinceMs !== undefined && st.mtimeMs < opts.sinceMs) continue;
      const e = cache.files[f.file];
      if (e && e.size === st.size && e.mtimeMs === st.mtimeMs && e.offset > 0) continue;
      const known = e && e.state?.v === reader.version && st.size >= e.offset && !reader.wholeFile?.(f.file);
      total += known ? st.size - e.offset : st.size;
    }
  }
  return total;
}

/** Every agent's sessions (or the ones named). */
export function scan(opts: ScanOptions & { agents?: Agent[] } = {}): { records: SessionRecord[]; stats: ScanStats; byAgent: Partial<Record<Agent, ScanStats>> } {
  const t0 = Date.now();
  const stats = emptyStats();
  const records: SessionRecord[] = [];
  const byAgent: Partial<Record<Agent, ScanStats>> = {};
  for (const r of READERS) {
    if (opts.agents && !opts.agents.includes(r.agent)) continue;
    const one = scanAgent(r, opts);
    byAgent[r.agent] = one.stats;
    records.push(...one.records.filter((x) => !x.project.startsWith(CANARY_PREFIX)));
    for (const k of ["files", "bytes", "fromCache", "read", "readBytes", "unread"] as const) stats[k] += one.stats[k];
  }
  stats.ms = Date.now() - t0;
  return { records, stats, byAgent };
}

/** Claude Code only: kept for the tests and callers from before Step 4. */
export function scanClaude(opts: ScanOptions = {}): { records: SessionRecord[]; stats: ScanStats } {
  return scanAgent(claudeReader, opts);
}
