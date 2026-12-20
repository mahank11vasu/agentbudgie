// Token use from Claude Code's session file (JSON lines). The format is internal to Claude Code and
// can change, so this is best effort: read only the lines added since last time, count each reply
// once (by message id), and skip anything that doesn't look as expected.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { Config } from "./config.js";
import type { SessionState, Tokens } from "./state.js";

const MAX_READ = 32 * 1024 * 1024;  // never read more than this in one hook call
const KEEP_IDS = 64;

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

/** Add the replies written since the last read to `s.tokens`. Returns how many replies were added. */
export function readNewUsage(s: SessionState, path: string | undefined): number {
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
    if (!line.includes('"usage"')) continue;  // cheap filter before parsing
    let entry: { type?: string; message?: { id?: string; usage?: Record<string, unknown> } };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const u = entry.message?.usage;
    if (entry.type !== "assistant" || !u) continue;
    const id = entry.message?.id;
    if (id) {  // one reply can be written as several lines with the same usage
      if (seen.has(id)) continue;
      seen.add(id);
      s.read.recentIds.push(id);
    }
    s.tokens.input += num(u.input_tokens);
    s.tokens.output += num(u.output_tokens);
    s.tokens.cacheWrite += num(u.cache_creation_input_tokens);
    s.tokens.cacheRead += num(u.cache_read_input_tokens);
    added++;
  }
  s.read.recentIds = s.read.recentIds.slice(-KEEP_IDS);
  return added;
}

/** Token use in a whole file, e.g. a finished subagent's session file. */
export function fileUsage(path: string): Tokens {
  const s = { read: { offset: 0, recentIds: [] }, tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
    transcriptPath: path } as unknown as SessionState;
  for (;;) {  // big files are read in parts; stop when a read makes no progress
    const before = s.read.offset;
    readNewUsage(s, path);
    if (s.read.offset === before) break;
  }
  return s.tokens;
}

export function weighted(t: Tokens, w: Config["weights"]): number {
  return Math.round(t.input * w.input + t.output * w.output + t.cacheWrite * w.cacheWrite + t.cacheRead * w.cacheRead);
}
