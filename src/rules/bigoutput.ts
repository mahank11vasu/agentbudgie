// Big output: a huge Bash output is cut to its start and end before the agent reads it.
// The full output is saved to a file the agent can read in parts if it really needs it.
import type { Config } from "../config.js";

export interface BashOutput { stdout?: unknown; stderr?: unknown; interrupted?: unknown; isImage?: unknown; [k: string]: unknown }

function lines(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

/** Keep the first `head` and last `tail` characters, on line boundaries where possible. */
export function cutMiddle(text: string, head: number, tail: number, note: (cut: number, cutLines: number) => string): string {
  if (text.length <= head + tail) return text;
  let a = text.lastIndexOf("\n", head);
  if (a < head * 0.5) a = head;
  let b = text.indexOf("\n", text.length - tail);
  if (b < 0 || b > text.length - tail * 0.5) b = text.length - tail;
  // never cut an emoji (a surrogate pair) in half
  if (a > 0 && text.charCodeAt(a - 1) >= 0xd800 && text.charCodeAt(a - 1) <= 0xdbff) a--;
  if (text.charCodeAt(b) >= 0xdc00 && text.charCodeAt(b) <= 0xdfff) b++;
  const middle = text.slice(a, b);
  return `${text.slice(0, a)}\n${note(middle.length, lines(middle))}\n${text.slice(b)}`;
}

/**
 * The trimmed output to show the agent, or undefined to leave it as it is.
 * `save` writes the full output somewhere and returns where. `agentLimit`: the size above which the
 * agent handles big output itself (Claude Code: about 30,000 characters).
 */
export function trimBash(out: BashOutput, cfg: Config, save: (full: string) => string | undefined,
                         agentLimit = Infinity): { output: BashOutput; cutChars: number } | undefined {
  const b = cfg.bigOutput;
  if (b.bashChars === null || out.isImage === true) return undefined;
  const stdout = typeof out.stdout === "string" ? out.stdout : "";
  const stderr = typeof out.stderr === "string" ? out.stderr : "";
  const total = stdout.length + stderr.length;
  // above the agent's own limit, the agent already saves the output to a file and shows a preview
  if (total <= b.bashChars || total > agentLimit) return undefined;

  const where = save(stderr ? `${stdout}\n\n--- stderr ---\n${stderr}` : stdout);
  const tell = (cut: number, cutLines: number) =>
    `[... agentbudgie cut ${cut.toLocaleString("en")} characters (${cutLines.toLocaleString("en")} lines) here to save context.` +
    (where ? ` The full output is saved at ${where}; read parts of it with the Read tool if needed.` : "") + " ...]";

  // stdout gets most of the room; stderr (usually the error) keeps its own share
  const share = stderr.length > b.bashChars / 4 ? 0.75 : 1;
  const room = Math.floor(b.bashChars * share);
  const newOut = cutMiddle(stdout, Math.floor(room * b.headShare), Math.floor(room * (1 - b.headShare)), tell);
  const errRoom = b.bashChars - room;
  const newErr = share < 1 ? cutMiddle(stderr, Math.floor(errRoom * 0.4), Math.floor(errRoom * 0.6), tell) : stderr;
  const cutChars = stdout.length - newOut.length + stderr.length - newErr.length;
  if (cutChars <= 0) return undefined;
  return { output: { ...out, stdout: newOut, stderr: newErr }, cutChars };
}

/** A one-time note for a big output from a tool we don't trim. */
export function bigNote(tool: string, size: number): string {
  return `agentbudgie: the last ${tool} output was about ${Math.round(size / 1000)}k characters, and it stays in the ` +
    "context for every later turn. Narrower requests (a line range, a more specific pattern, fewer results) use less.";
}
