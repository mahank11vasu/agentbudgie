// The signals: what a session's tool calls, replies and prompts say about how the agent worked.
//
// Readers call the note*() functions as they go; everything kept between lines is in SignalState,
// which is plain JSON so it can sit in the cache. Files and calls are kept as short hashes, never as
// paths, code or text. signalValues() turns the counts into the rates the report compares.
import { createHash } from "node:crypto";
import { basename, isAbsolute, join } from "node:path";
import { CHECK_COMMAND, CODE_FILE, CORRECTION, DONE_CLAIM, GIVE_UP, NOT_A_CLAIM, ownWords, READ_COMMANDS, RUNNERS, SCRATCH_PATH, UNDO_COMMAND, WAITING_COMMAND, WAITING_TOOL } from "./phrases.js";

export interface SignalCounts {
  reads: number;           // calls that read or search: Read, Grep, Glob, and shell reads such as cat or grep
  edits: number;           // calls that change a file: Edit, MultiEdit, Write, NotebookEdit
  blindEdits: number;      // edits (not new-file writes) to a file the session hadn't read or written before
  giveUpReplies: number;   // replies with at least one give-up phrase
  giveUp: Record<string, number>;   // which phrases, by id
  turnsWithEdits: number;  // prompts the agent answered by changing code files
  doneClaims: number;      // ... and ended by saying the work is done
  doneUnchecked: number;   // ... with no test, build or lint run after the last edit
  doneAfterFail: number;   // ... while the last check after the last edit had failed
  checks: number;          // test, build, type-check and lint commands run
  checkFails: number;
  corrections: number;     // prompts that open by correcting the agent
  loops: number;           // runs of the same call 3 or more times in a row (each run counted once)
  undone: number;          // edits that put back what an earlier edit took out, and git commands that throw changes away
}

interface Turn { edits: number; check: "none" | "ok" | "fail"; claim: boolean; edited?: Record<string, 1> }   // edited: base names, hashed

export interface SignalState {
  sig: SignalCounts;
  known: Record<string, 1>;              // files read or written so far (hashes)
  editPairs: Record<string, 1>;          // edits made so far, as hash(file, old, new)
  pending: Record<string, "check" | "search">;   // checks and searches waiting for their result, by tool call id
  turn: Turn;
  lastCall?: string;
  run: number;
}

export function emptySignals(): SignalCounts {
  return { reads: 0, edits: 0, blindEdits: 0, giveUpReplies: 0, giveUp: {}, turnsWithEdits: 0, doneClaims: 0,
           doneUnchecked: 0, doneAfterFail: 0, checks: 0, checkFails: 0, corrections: 0, loops: 0, undone: 0 };
}

export function addSignals(a: SignalCounts, b: SignalCounts): void {
  for (const k of Object.keys(b) as Array<keyof SignalCounts>) {
    if (k === "giveUp") for (const [id, n] of Object.entries(b.giveUp)) a.giveUp[id] = (a.giveUp[id] ?? 0) + n;
    else a[k] += b[k];
  }
}

export function newSignalState(): SignalState {
  return { sig: emptySignals(), known: {}, editPairs: {}, pending: {}, turn: freshTurn(), run: 0 };
}

function freshTurn(): Turn {
  return { edits: 0, check: "none", claim: false };
}

function h(...parts: string[]): string {
  return createHash("sha1").update(parts.join("\0")).digest("hex").slice(0, 12);
}

function fullPath(path: string, cwd: string | undefined): string {
  const p = path.replace(/^~(?=\/)/, "~");
  return (!isAbsolute(p) && cwd && !p.startsWith("~") ? join(cwd, p) : p).replace(/\\/g, "/");
}

function fileKey(path: string, cwd: string | undefined): string {
  return h(fullPath(path, cwd));
}

/** Marks a file as seen, by its whole path and by its name (the name catches paths we can't resolve). */
function know(s: SignalState, path: string, cwd: string | undefined): void {
  s.known[fileKey(path, cwd)] = 1;
  s.known["n" + h(baseName(path))] = 1;
}

function knows(s: SignalState, path: string, cwd: string | undefined): boolean {
  return !!(s.known[fileKey(path, cwd)] || s.known["n" + h(baseName(path))]);
}

// ---- prompts and replies -----------------------------------------------------------------------

/** A prompt the user typed: ends the last turn and may be a correction. */
export function notePrompt(s: SignalState, text: string): void {
  closeTurn(s.sig, s.turn);
  s.turn = freshTurn();
  if (CORRECTION.test(text)) s.sig.corrections++;
}

/** Text the agent wrote. `alreadyGaveUp` is true when an earlier block of the same reply had a give-up phrase. */
export function noteReplyText(s: SignalState, text: string, alreadyGaveUp: boolean): boolean {
  let gaveUp = alreadyGaveUp;
  text = ownWords(text);
  for (const [id, re] of GIVE_UP) {
    if (re.test(text)) {
      s.sig.giveUp[id] = (s.sig.giveUp[id] ?? 0) + 1;
      if (!gaveUp) { s.sig.giveUpReplies++; gaveUp = true; }
    }
  }
  s.turn.claim = claimsDone(text);   // the last text of the turn is what it ends on
  return gaveUp;
}

/** True if the text says the work is finished, not that it will be. */
export function claimsDone(text: string): boolean {
  const re = new RegExp(DONE_CLAIM.source, "gi");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const before = text.slice(Math.max(0, m.index - 80), m.index);
    const sentence = before.split(/[.!?\n]\s/).pop() ?? "";
    if (!NOT_A_CLAIM.test(sentence)) return true;
  }
  return false;
}

/** Counts a finished turn into the totals. */
export function closeTurn(sig: SignalCounts, t: Turn): void {
  if (t.edits === 0) return;
  sig.turnsWithEdits++;
  if (!t.claim) return;
  sig.doneClaims++;
  if (t.check === "none") sig.doneUnchecked++;
  else if (t.check === "fail") sig.doneAfterFail++;
}

// ---- tool calls ---------------------------------------------------------------------------------

export type CallKind = "read" | "edit" | "write" | "shell" | "other";

export interface Call {
  id?: string;
  name: string;          // canonical name
  kind: CallKind;
  input: unknown;
  files?: string[];      // the files it reads or changes, as written in the call
  edits?: Array<{ old: string; new: string }>;
  command?: string;      // for shell calls
}

export function noteCall(s: SignalState, c: Call, cwd: string | undefined): void {
  const waiting = WAITING_TOOL.test(c.name) || (c.kind === "shell" && WAITING_COMMAND.test(c.command ?? ""));
  const key = waiting ? "" : h(c.name, JSON.stringify(c.input ?? null));
  if (waiting) {
    s.lastCall = undefined;
    s.run = 0;
  } else if (key === s.lastCall) {
    s.run++;
    if (s.run === 3) s.sig.loops++;
  } else {
    s.lastCall = key;
    s.run = 1;
  }

  if (c.kind === "read") {
    s.sig.reads++;
    for (const f of c.files ?? []) know(s, f, cwd);
    if (c.id && SEARCH_TOOL.test(c.name)) s.pending[c.id] = "search";
  } else if (c.kind === "edit" || c.kind === "write") {
    s.sig.edits++;
    const code = (c.files ?? []).filter((f) => CODE_FILE.test(f) && !SCRATCH_PATH.test(f));
    if (code.length) {   // a change to project code needs new proof
      s.turn.edits++;
      s.turn.check = "none";
      s.turn.edited ??= {};
      for (const f of code) s.turn.edited[h(baseName(f))] = 1;
    }
    for (const f of c.files ?? []) {
      const k = fileKey(f, cwd);
      if (c.kind === "edit" && !knows(s, f, cwd)) s.sig.blindEdits++;
      know(s, f, cwd);
      for (const e of c.edits ?? []) {
        if (e.old === e.new) continue;
        if (s.editPairs[h(k, e.new, e.old)]) s.sig.undone++;
        s.editPairs[h(k, e.old, e.new)] = 1;
      }
    }
  } else if (c.kind === "shell" && c.command) {
    const reads = shellReads(c.command, cwd);
    if (reads) {
      s.sig.reads++;
      for (const f of reads) know(s, f, undefined);
    }
    if (UNDO_COMMAND.test(c.command) && s.sig.edits > 0) s.sig.undone++;
    if (CHECK_COMMAND.test(c.command) || runsEdited(c.command, s.turn.edited)) {
      s.sig.checks++;
      if (c.id) s.pending[c.id] = "check";
    } else if (c.id && searches(c.command)) {
      s.pending[c.id] = "search";
    }
  }
}

/** Tools that search file contents and show the lines they found (not Glob or LS: names only). */
const SEARCH_TOOL = /^(?:Grep|grep_search|search_file_content)$/;
const SEARCH_COMMANDS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack"]);

function searches(line: string): boolean {
  return line.split(/&&|\|\||;|\|/).some((part) => {
    const w = part.trim().split(/\s+/);
    const cmd = baseName(w[0] ?? "");
    return SEARCH_COMMANDS.has(cmd) || cmd === "git" && w[1] === "grep";
  });
}

/** Paths at the start of a search's output lines: "path:12:text", "path:text" or a bare "path" (grep -l). */
const FOUND_PATH = /^(?:\.\/)?([^\s:]*[^\s:./][^\s:]*\.[A-Za-z0-9]{1,8})(?::|$)/gm;

/** The files a search showed lines of: the agent has seen those parts, so an edit to them isn't blind. */
export function searchedFiles(output: string): string[] {
  const out = new Set<string>();
  for (const m of output.slice(0, 50_000).matchAll(FOUND_PATH)) out.add(m[1]);
  return [...out];
}

/** The result of a call came back. */
export function noteResult(s: SignalState, id: string | undefined, failed: boolean, output?: string): void {
  if (!id || !s.pending[id]) return;
  const kind = s.pending[id];
  delete s.pending[id];
  if (kind === "search") {
    if (output) for (const f of searchedFiles(output)) know(s, f, undefined);
    return;
  }
  if (failed) s.sig.checkFails++;
  s.turn.check = failed ? "fail" : "ok";
}

function baseName(p: string): string {
  return basename(p.replace(/\\/g, "/"));
}

/**
 * The words of each command in a shell line, after any VAR=x, sudo, nice -n 5, time or timeout 60.
 * `piped` is set on commands that read the output of the one before (after a |).
 */
export function commands(line: string): Array<string[] & { piped?: boolean }> {
  const out: Array<string[] & { piped?: boolean }> = [];
  for (const part of line.split(/&&|\|\||;|\n/)) {
    part.split("|").forEach((seg, n) => {
      const w: string[] & { piped?: boolean } = words(seg);
      if (!w.length) return;
      if (n > 0) w.piped = true;
      out.push(w);
    });
  }
  return out;
}

function words(seg: string): string[] {
    const w = seg.trim().match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    let i = 0;
    for (;;) {
      if (i < w.length && /^\w+=/.test(w[i])) { i++; continue; }
      if (w[i] === "sudo" || w[i] === "command" || w[i] === "time" || w[i] === "exec") { i++; continue; }
      if (w[i] === "nice") { i++; if (w[i] === "-n") i += 2; else if (/^-\d+$/.test(w[i] ?? "")) i++; continue; }
      if (w[i] === "timeout") { i += 2; continue; }
      break;
    }
    return w.slice(i);
}

/** True if the line runs a file edited in this turn: "node fix.js", "python3 tools/x.py", "node --check a.js". */
function runsEdited(line: string, edited: Record<string, 1> | undefined): boolean {
  if (!edited) return false;
  return commands(line).some((w) => RUNNERS.has(baseName(w[0])) &&
    w.slice(1).some((a) => !a.startsWith("-") && edited[h(baseName(a.replace(/^["']|["']$/g, "")))]));
}

const PATTERN_FIRST = new Set(["grep", "egrep", "fgrep", "rg", "ag", "ack", "sed", "awk", "jq"]);
const GIT_READS = new Set(["show", "diff", "log", "blame", "grep"]);

/**
 * The files a shell line reads, as full paths where they can be worked out, if any of its commands
 * reads (cat, grep, sed -n, git diff, ...). Follows "cd" inside the line. Undefined if nothing reads.
 * Options, patterns and redirects are dropped.
 */
export function shellReads(line: string, cwd?: string): string[] | undefined {
  let dir = cwd;
  let reading = false;
  const files: string[] = [];
  for (const w of commands(line)) {
    if (w.piped) continue;   // reads the output before it, not a file
    const cmd = baseName(w[0]);
    if (cmd === "cd" || cmd === "pushd") {
      if (w[1] && !w[1].startsWith("-")) dir = fullPath(unquote(w[1]), dir);
      continue;
    }
    let args = w.slice(1);
    if (cmd === "git") {
      const sub = args.findIndex((a) => !a.startsWith("-"));
      if (sub === -1 || !GIT_READS.has(args[sub])) continue;
      args = args.slice(sub + 1);
    } else if (!READ_COMMANDS.has(cmd)) {
      continue;
    }
    if (cmd === "sed" && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a === "--in-place")) continue;
    reading = true;
    let patternSeen = !PATTERN_FIRST.has(cmd) || args.some((a) => a === "-e" || a === "-f" || a.startsWith("--regexp"));
    for (const a of args) {
      if (a.startsWith("-") || /^\d*[<>]/.test(a) || a.includes("$") || a === "--") continue;
      if (!patternSeen) { patternSeen = true; continue; }
      files.push(fullPath(unquote(a), dir));
    }
  }
  return reading ? files : undefined;
}

function unquote(a: string): string {
  return a.replace(/^["']|["']$/g, "");
}

// ---- values -------------------------------------------------------------------------------------

/** The counts a value is computed from, besides the signals. */
export interface Basis { prompts: number; replies: number; toolCalls: number; toolErrors: number; interrupts: number; activeMinutes: number }

export interface SignalValues {
  readBeforeEdit?: number;     // reads per edit
  blindEdits?: number;         // share of edits, 0 to 1
  giveUp?: number;             // replies with a give-up phrase, per 100 replies
  doneWithoutProof?: number;   // share of "done" claims after edits with no passing check, 0 to 1
  interrupts?: number;         // per hour of active time
  corrections?: number;        // per 10 prompts
  toolErrors?: number;         // per 100 calls
  loops?: number;              // per 100 calls
  editsUndone?: number;        // share of edits, 0 to 1
  workPerPrompt?: number;      // tool calls per prompt (context only)
}

/** The rates for one session or a sum of sessions. A rate whose base is zero is left out. */
export function signalValues(sig: SignalCounts, b: Basis): SignalValues {
  const per = (n: number, d: number, scale = 1) => (d > 0 ? (n / d) * scale : undefined);
  return {
    readBeforeEdit: per(sig.reads, sig.edits),
    blindEdits: per(sig.blindEdits, sig.edits),
    giveUp: per(sig.giveUpReplies, b.replies, 100),
    doneWithoutProof: per(sig.doneUnchecked + sig.doneAfterFail, sig.doneClaims),
    interrupts: per(b.interrupts, b.activeMinutes, 60),
    corrections: per(sig.corrections, b.prompts, 10),
    toolErrors: per(b.toolErrors, b.toolCalls, 100),
    loops: per(sig.loops, b.toolCalls, 100),
    editsUndone: per(sig.undone, sig.edits),
    workPerPrompt: per(b.toolCalls, b.prompts),
  };
}

export const SIGNAL_NAMES: Record<keyof SignalValues, string> = {
  readBeforeEdit: "read before edit",
  blindEdits: "blind edits",
  giveUp: "give-up phrases",
  doneWithoutProof: "done without proof",
  interrupts: "interrupts",
  corrections: "corrections",
  toolErrors: "tool errors",
  loops: "loops",
  editsUndone: "edits undone",
  workPerPrompt: "work per prompt",
};
