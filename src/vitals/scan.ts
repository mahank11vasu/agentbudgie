// Find the session files, read what's new in each and keep the result in a cache, so the first run
// reads the whole history once and later runs only read the lines added since.
//
// One cache per agent (~/.vitals/cache/<agent>.json) holds, per file: its size, modified time, how far
// it was read, and the reader's counts so far. Counts and fingerprints only: no prompts, replies or code.
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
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
  home?: string;        // where Vitals keeps its cache; ~/.vitals by default (or VITALS_HOME)
  sinceMs?: number;     // only files written to since then
  useCache?: boolean;   // default true
}

export interface ScanStats { files: number; bytes: number; fromCache: number; read: number; readBytes: number; unread: number; ms: number }

interface CacheEntry { size: number; mtimeMs: number; offset: number; state: SessionState }
interface CacheFile { v: number; files: Record<string, CacheEntry> }

export function vitalsHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.VITALS_HOME || join(homedir(), ".vitals");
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
