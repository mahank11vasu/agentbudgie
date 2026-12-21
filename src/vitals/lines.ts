// Read a log file line by line from a byte offset, without loading it whole.
//
// Session files can be hundreds of megabytes and are often still being written. Only complete lines
// (ending in a newline) are handed out; the returned offset is the end of the last one, so a line
// that is half written now is read in full on the next run.
import { closeSync, openSync, readSync } from "node:fs";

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
