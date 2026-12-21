// Read a log file line by line from a byte offset, without loading it whole.
//
// Session files can be hundreds of megabytes and are often still being written. Only complete lines
// (ending in a newline) are handed out; the returned offset is the end of the last one, so a line
// that is half written now is read in full on the next run.
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as zlib from "node:zlib";

const CHUNK = 1 << 20;
const NEWLINE = 0x0a;

/** Calls `onLine` for each complete line from `start`; returns the offset after the last one. */
export function readLines(path: string, start: number, onLine: (line: string) => void): number {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    let pos = start;          // file position of the next read
    let lineStart = start;    // file position where the current line began
    let parts: Buffer[] = []; // pieces of a line that spans chunks
    for (;;) {
      const n = readSync(fd, buf, 0, CHUNK, pos);
      if (n === 0) break;
      let from = 0;
      for (;;) {
        const nl = buf.indexOf(NEWLINE, from);
        if (nl === -1 || nl >= n) break;
        const piece = buf.subarray(from, nl);
        const line = parts.length ? Buffer.concat([...parts, piece]).toString("utf8") : piece.toString("utf8");
        parts = [];
        lineStart = pos + nl + 1;
        onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
        from = nl + 1;
      }
      if (from < n) parts.push(Buffer.from(buf.subarray(from, n)));
      pos += n;
    }
    return lineStart;
  } finally {
    closeSync(fd);
  }
}

/**
 * Calls `onLine` for each line of a zstd-compressed log; false when it can't be read here. With the
 * zstd command the file is unpacked to a temporary file and read line by line (memory stays small),
 * then the temporary file is deleted. Without it, Node 22.15+ unpacks it in memory.
 */
export function readZstdLines(path: string, onLine: (line: string) => void): boolean {
  const dir = mkdtempSync(join(tmpdir(), "vitals-"));
  try {
    const out = join(dir, "log.jsonl");
    const r = spawnSync("zstd", ["-q", "-d", "-f", "-o", out, path], { stdio: "ignore", windowsHide: true });
    if (r.status === 0) { readLines(out, 0, onLine); return true; }
    const unzstd = (zlib as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
    if (typeof unzstd !== "function") return false;
    eachLine(unzstd(readFileSync(path)).toString("utf8"), onLine);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Calls `onLine` for each line of a text held whole. */
export function eachLine(text: string, onLine: (line: string) => void): void {
  let from = 0;
  for (;;) {
    const nl = text.indexOf("\n", from);
    const line = nl === -1 ? text.slice(from) : text.slice(from, nl);
    if (line) onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
    if (nl === -1) return;
    from = nl + 1;
  }
}
