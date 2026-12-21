// Find the session files, read what's new in each and keep the result in a cache, so the first run
// reads the whole history once and later runs only read the lines added since.
//
// The cache (~/.vitals/cache/claude-code.json) holds, per file: its size, modified time, how far it
// was read, and the reader's counts so far. Counts and fingerprints only: no prompts, replies or code.
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { claudeLogRoot, claudeRecord, findClaudeFiles, newClaudeState, readClaude, READER_VERSION,
         type ClaudeState } from "./readers/claude.js";
import type { SessionRecord } from "./record.js";

export interface ScanOptions {
  root?: string;        // where the logs are; Claude Code's own folder by default
  home?: string;        // where Vitals keeps its cache; ~/.vitals by default (or VITALS_HOME)
  sinceMs?: number;     // only files written to since then
  useCache?: boolean;   // default true
}

export interface ScanStats { files: number; bytes: number; fromCache: number; read: number; readBytes: number; ms: number }

interface CacheEntry { size: number; mtimeMs: number; offset: number; state: ClaudeState }
interface CacheFile { v: number; files: Record<string, CacheEntry> }

export function vitalsHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.VITALS_HOME || join(homedir(), ".vitals");
}

export function cachePath(home: string): string {
  return join(home, "cache", "claude-code.json");
}

function loadCache(path: string): CacheFile {
  try {
    const c = JSON.parse(readFileSync(path, "utf8")) as CacheFile;
    if (c && c.v === READER_VERSION && c.files && typeof c.files === "object") return c;
  } catch { /* missing or unreadable: start over */ }
  return { v: READER_VERSION, files: {} };
}

function saveCache(path: string, c: CacheFile): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(c));
  renameSync(tmp, path);
}

export function scanClaude(opts: ScanOptions = {}): { records: SessionRecord[]; stats: ScanStats } {
  const t0 = Date.now();
  const root = opts.root ?? claudeLogRoot();
  const useCache = opts.useCache !== false;
  const path = cachePath(opts.home ?? vitalsHome());
  const cache = useCache ? loadCache(path) : { v: READER_VERSION, files: {} };
  const stats: ScanStats = { files: 0, bytes: 0, fromCache: 0, read: 0, readBytes: 0, ms: 0 };
  const records: SessionRecord[] = [];
  const present = new Set<string>();
  let changed = false;

  for (const f of findClaudeFiles(root)) {
    present.add(f.file);
    let st;
    try { st = statSync(f.file); } catch { continue; }
    if (opts.sinceMs !== undefined && st.mtimeMs < opts.sinceMs) continue;
    stats.files++;
    stats.bytes += st.size;

    let entry = cache.files[f.file];
    if (!entry || entry.state?.v !== READER_VERSION || st.size < entry.offset) {
      entry = { size: 0, mtimeMs: 0, offset: 0, state: newClaudeState(f) };   // new, or rewritten shorter
    }
    if (entry.size === st.size && entry.mtimeMs === st.mtimeMs && entry.offset > 0) {
      stats.fromCache++;
    } else {
      const before = entry.offset;
      entry.offset = readClaude(entry.state, entry.offset);
      entry.size = st.size;
      entry.mtimeMs = st.mtimeMs;
      cache.files[f.file] = entry;
      stats.read++;
      stats.readBytes += st.size - before;
      changed = true;
    }
    records.push(claudeRecord(entry.state));
  }

  for (const p of Object.keys(cache.files)) {
    if (!present.has(p)) { delete cache.files[p]; changed = true; }
  }
  if (useCache && changed) saveCache(path, cache);
  stats.ms = Date.now() - t0;
  return { records, stats };
}
