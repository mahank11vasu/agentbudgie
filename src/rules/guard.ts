// Loop stop and re-read stop. Both are soft: a call is refused once with the reason, and if the
// agent makes the same call again straight after, it goes through. Repeating something on purpose
// (waiting for a build, re-reading after a compaction) is never blocked for good.
import { createHash } from "node:crypto";
import type { Config } from "../config.js";

export interface GuardState {
  last?: { key: string; out: string; run: number; at: number };    // identical successful calls in a row
  fail?: { key: string; run: number; error: string; at: number };  // identical failed calls in a row
  reads: Record<string, Read>;                          // by read key (path + range)
  deniedRead?: string;                                  // read refused once: let it through if asked again now
  noted: string[];                                      // tools already told about a big output
  cuts?: Cut[];                                         // recent big-output cuts, watched for the agent going back
  noCut?: string[];                                     // kinds of command not to cut again in this session
  caught: { loops: number; failures: number; rereads: number; trims: number; trimmedChars: number;
            wentBack?: number; wentBackChars?: number };  // cuts the agent went back for, and their size
}

/** A big output that was cut: if the agent reads the same file or the saved output within the next
 * few calls, the cut didn't save anything, and that kind of command is left whole from then on. */
export interface Cut { kind?: string; files: string[]; saved?: string; chars: number; left: number }

export interface Read { path: string; size: number; mtimeMs: number; step: number }
export type Stat = (path: string) => { size: number; mtimeMs: number } | undefined;

const MAX_READS = 300;
// A stuck loop repeats within seconds. The same call after a longer gap is polling or a scheduled
// check, so the count starts again.
export const LOOP_GAP_MS = 2 * 60_000;
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export function freshGuard(): GuardState {
  return { reads: {}, noted: [], caught: { loops: 0, failures: 0, rereads: 0, trims: 0, trimmedChars: 0, wentBack: 0, wentBackChars: 0 } };
}

function hash(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 16);
}

/** What makes two calls the same: their input without free-text labels. Claude Code's Bash gives each
 * call a new `description` ("Run the tests again"), which mustn't make a repeated command look new. */
const LABELS = new Set(["description", "toolSummary"]);

export function callKey(tool: string, input: unknown): string {
  const i = typeof input === "object" && input !== null && !Array.isArray(input)
    ? Object.fromEntries(Object.entries(input).filter(([k]) => !LABELS.has(k))) : input;
  return hash(`${tool}\0${JSON.stringify(i ?? null)}`);
}

function inputOf(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
}

/** A short, readable version of a call for messages: the command for Bash, the path for files. */
export function preview(tool: string, input: unknown): string {
  const i = inputOf(input);
  const text = typeof i.command === "string" ? i.command
    : typeof i.file_path === "string" ? i.file_path
    : typeof i.pattern === "string" ? i.pattern
    : JSON.stringify(i);
  const one = text.replace(/\s+/g, " ").trim();
  return `${tool}: ${one.length > 120 ? `${one.slice(0, 117)}...` : one}`;
}

/** A Bash command that waits on purpose (sleep, watch): getting the same result again is polling,
 * not a loop. (A failing wait still counts as a repeat failure.) */
function waits(tool: string, input: unknown): boolean {
  const c = inputOf(input).command;
  return tool === "Bash" && typeof c === "string" && /(?:^|[\s;&|(])sleep\s+\S|(?:^|[;&|(])\s*watch\s+\S/.test(c);
}

function readKey(input: unknown): string | undefined {
  const i = inputOf(input);
  if (typeof i.file_path !== "string") return undefined;
  return `${i.file_path}\0${i.offset ?? ""}\0${i.limit ?? ""}\0${i.pages ?? ""}`;
}

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

/** Before a tool call: a reason to refuse it, or undefined to let it through. */
export function beforeCall(g: GuardState, cfg: Config, tool: string, input: unknown, stat: Stat,
                           now = Date.now()): string | undefined {
  const key = callKey(tool, input);
  const { sameCall, sameFailure } = cfg.loops;
  if (g.last && now - g.last.at > LOOP_GAP_MS) g.last = undefined;
  if (g.fail && now - g.fail.at > LOOP_GAP_MS) g.fail = undefined;

  if (sameCall !== null && g.last && g.last.key === key && g.last.run >= sameCall - 1) {
    const n = g.last.run + 1;
    g.last.run = 0;  // the next identical call goes through
    g.caught.loops++;
    return `agentbudgie: this would be the ${ordinal(n)} identical call in a row (${preview(tool, input)}), ` +
      `and the last ${n - 1} returned the same result. Repeating it is unlikely to change anything; a different ` +
      "approach, or a question to the user, may help. If repeating it is on purpose (for example waiting for " +
      "something), the next identical call will go through.";
  }

  if (sameFailure !== null && g.fail && g.fail.key === key && g.fail.run >= sameFailure) {
    const { run, error } = g.fail;
    g.fail = undefined;  // the next identical call goes through
    g.caught.failures++;
    const err = error.replace(/\s+/g, " ").trim().slice(0, 300);
    return `agentbudgie: this exact call has failed ${run} times in a row (${preview(tool, input)}). ` +
      `Last error: ${err}. Running it again unchanged will most likely fail the same way; changing something ` +
      "first, or asking the user, may help. If it really needs to run again as it is, the next identical call will go through.";
  }

  if (cfg.reReads && tool === "Read") {
    const rk = readKey(input);
    const prev = rk ? g.reads[rk] : undefined;
    if (rk && prev) {
      if (g.deniedRead === rk) {
        g.deniedRead = undefined;  // asked again right away: it's wanted
        return undefined;
      }
      const now = stat(prev.path);
      if (now && now.size === prev.size && now.mtimeMs === prev.mtimeMs) {
        g.deniedRead = rk;
        g.caught.rereads++;
        return `agentbudgie: ${prev.path} was already read (tool call ${prev.step}) and hasn't changed since ` +
          "(same size and modified time), so its content is earlier in this conversation. If it's really needed " +
          "again, reading it once more will go through.";
      }
    }
  }
  g.deniedRead = undefined;
  return undefined;
}

/** After a successful tool call. */
export function afterCall(g: GuardState, tool: string, input: unknown, response: unknown, stat: Stat, step: number,
                          now = Date.now()): void {
  const key = callKey(tool, input);
  const out = hash(JSON.stringify(response ?? null));
  if (waits(tool, input)) g.last = undefined;  // waiting is not a loop
  else {
    if (g.last && g.last.key === key && g.last.out === out && now - g.last.at <= LOOP_GAP_MS) g.last.run++;
    else g.last = { key, out, run: 1, at: now };
    g.last.at = now;
  }
  g.fail = undefined;  // anything that worked breaks a run of failures

  const i = inputOf(input);
  if (tool === "Read") {
    const rk = readKey(input);
    const st = typeof i.file_path === "string" ? stat(i.file_path) : undefined;
    if (rk && st) {
      delete g.reads[rk];  // re-insert so the newest are kept when trimming
      g.reads[rk] = { path: i.file_path as string, size: st.size, mtimeMs: st.mtimeMs, step };
      const keys = Object.keys(g.reads);
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_READS))) delete g.reads[k];
    }
  }
  if (EDIT_TOOLS.has(tool) && typeof (i.file_path ?? i.notebook_path) === "string") {
    const path = (i.file_path ?? i.notebook_path) as string;
    for (const [k, r] of Object.entries(g.reads)) if (r.path === path) delete g.reads[k];
  }
}

/** After a failed tool call (the tool ran and reported an error, e.g. a non-zero exit code). */
export function afterFailure(g: GuardState, tool: string, input: unknown, error: string, now = Date.now()): void {
  const key = callKey(tool, input);
  if (g.fail && g.fail.key === key && now - g.fail.at <= LOOP_GAP_MS) {
    g.fail.run++;
    g.fail.error = error;
    g.fail.at = now;
  } else {
    g.fail = { key, run: 1, error, at: now };
  }
  g.last = undefined;
}

/** After the conversation is compacted, earlier file contents are gone from it: re-reads are fine. */
export function afterCompact(g: GuardState): void {
  g.reads = {};
  g.deniedRead = undefined;
}

// ---------- going back after a cut

/** How many calls after a cut still count as going back for it. */
export const CUT_WATCH = 4;
const MAX_CUTS = 5;
const READ_TOOLS = new Set(["Read", "Grep", "View", "read_file", "view_file"]);
const NARROWING = /\b(cat|sed|head|tail|grep|rg|awk|nl|less|more|bat|jq|cut|wc)\b/;

/** Remember a cut, to notice if the agent goes back for what was cut. */
export function noteCut(g: GuardState, cut: Omit<Cut, "left">): void {
  (g.cuts ??= []).push({ ...cut, left: CUT_WATCH });
  if (g.cuts.length > MAX_CUTS) g.cuts.splice(0, g.cuts.length - MAX_CUTS);
}

/**
 * Called for every tool call after a cut. If the call reads the saved full output, reads one of the
 * files the cut command named, or re-runs the same kind of command narrowed down (`| grep`, `| tail`),
 * the agent went back: count it, and stop cutting that kind of command for the rest of the session.
 */
export function wentBack(g: GuardState, tool: string, input: unknown, kind?: string): Cut | undefined {
  if (!g.cuts?.length) return undefined;
  const text = JSON.stringify(input ?? null);
  const cmd = typeof inputOf(input).command === "string" ? inputOf(input).command as string : undefined;
  const reads = READ_TOOLS.has(tool) || (cmd !== undefined && NARROWING.test(cmd));
  let hit: Cut | undefined;
  for (const c of g.cuts) {
    if (hit || !reads) continue;
    // by the file's name, so a Windows path (backslashes, escaped twice in JSON) matches too
    const savedName = c.saved?.split(/[\\/]/).pop();
    const savedRead = savedName !== undefined && savedName.length > 0 && text.includes(savedName);
    const fileRead = c.files.some((f) => text.includes(f));
    const narrowed = cmd !== undefined && c.kind !== undefined && kind === c.kind && /\|/.test(cmd);
    if (savedRead || fileRead || narrowed) hit = c;
  }
  if (hit) {
    g.caught.wentBack = (g.caught.wentBack ?? 0) + 1;
    g.caught.wentBackChars = (g.caught.wentBackChars ?? 0) + hit.chars;
    if (hit.kind && !(g.noCut ??= []).includes(hit.kind)) g.noCut.push(hit.kind);
  }
  g.cuts = g.cuts.filter((c) => c !== hit && --c.left > 0);
  return hit;
}
