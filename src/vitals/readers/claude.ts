// Reader for Claude Code session logs: ~/.claude/projects/<project>/<session>.jsonl, and each
// subagent's own file at <project>/<session>/subagents/<agent>.jsonl.
//
// What the log looks like (checked against a month of real logs in Step 0 and Step 1):
// - One JSON object per line. Lines that start with {"type":"..."} are bookkeeping (request copies,
//   titles, snapshots) and are skipped before parsing, unless their type is one we read.
// - A model reply is written as several "assistant" lines, one per block (text, thinking, tool_use),
//   that share message.id. The token usage is repeated on each; the last one counts.
// - Each reply carries the model (message.model), the CLI version (version) and the effort level
//   (effort). Placeholder replies written on errors have the model "<synthetic>" and are left out.
// - "user" lines are the user's prompts, but also tool results, notifications, pictures and the
//   summary written after a compaction. A typed prompt has origin.kind "human"; older lines have no
//   origin, and there a system-written line starts with a tag such as <task-notification>.
// - An interrupt is a user line whose text starts with "[Request interrupted by user".
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { apiError, call, compaction, fingerprint, interrupt, line, newState, num, prompt, record, reply, replyText,
         result, resume, type SessionFile, type SessionState } from "../builder.js";
import { readLines } from "../lines.js";
import type { Tokens } from "../record.js";
import type { Call } from "../signals.js";
import type { Reader } from "./reader.js";

/** Raise this when what the reader counts changes: cached files are then read again from the start. */
export const READER_VERSION = 5;

export type ClaudeFile = SessionFile;
export type ClaudeState = SessionState;

export function claudeLogRoot(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
}

/** Every session file under the root, subagents included. */
export function findClaudeFiles(root: string): ClaudeFile[] {
  if (!existsSync(root)) return [];
  const out: ClaudeFile[] = [];
  for (const project of readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const dir = join(root, project.name);
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith(".jsonl")) {
        out.push({ file: join(dir, e.name), id: e.name.slice(0, -6), kind: "main" });
      } else if (e.isDirectory()) {
        const sub = join(dir, e.name, "subagents");
        if (!existsSync(sub) || !statSync(sub).isDirectory()) continue;
        for (const s of readdirSync(sub)) {
          if (s.endsWith(".jsonl")) out.push({ file: join(sub, s), id: s.slice(0, -6), kind: "subagent", parent: e.name });
        }
      }
    }
  }
  return out;
}

export function newClaudeState(f: ClaudeFile): ClaudeState {
  return newState(f, "claude-code", READER_VERSION);
}

const READ_TYPES = new Set(["user", "assistant", "system"]);
const LEADING_TYPE = /^\{"type":"([^"]+)"/;
const INTERRUPT = "[Request interrupted by user";

/** Reads the file from `from` into the state; returns the offset to read on from next time. */
export function readClaude(s: ClaudeState, from: number): number {
  resume(s);
  return readLines(s.file, from, (l) => takeLine(s, l));
}

/** Reads one log line into the state. */
export function takeLine(s: ClaudeState, text: string): void {
  const lead = LEADING_TYPE.exec(text);
  if (lead && !READ_TYPES.has(lead[1])) return;
  let o: Entry;
  try { o = JSON.parse(text) as Entry; } catch { return; }
  if (!o || typeof o !== "object") return;
  take(s, o);
}

/** The session record for the state as read so far. Doesn't change the state. */
export const claudeRecord = record;

interface Block { type?: string; id?: string; name?: string; input?: unknown; text?: string; is_error?: boolean; tool_use_id?: string; content?: unknown }
interface Entry {
  type?: string; subtype?: string; timestamp?: string; cwd?: string; version?: string; effort?: unknown;
  isMeta?: boolean; isCompactSummary?: boolean; origin?: { kind?: string };
  message?: { id?: string; model?: string; content?: unknown; usage?: Record<string, unknown> };
}

function take(s: ClaudeState, o: Entry): void {
  if (o.type !== "user" && o.type !== "assistant" && o.type !== "system") return;
  const m = o.message;
  const isReply = o.type === "assistant" && !!m && m.model !== "<synthetic>";
  if (isReply && (!s.open || !m!.id || s.open.id !== m!.id)) {
    fingerprint(s, m!.model, o.version, typeof o.effort === "string" ? o.effort : undefined);
  }
  line(s, o.timestamp, typeof o.cwd === "string" ? o.cwd : undefined);
  if (o.type === "system") {
    if (o.subtype === "compact_boundary") compaction(s);
    else if (o.subtype === "api_error") apiError(s);
  } else if (o.type === "assistant") {
    if (isReply) assistant(s, m!);
  } else {
    user(s, o);
  }
}

function assistant(s: ClaudeState, m: NonNullable<Entry["message"]>): void {
  reply(s, m.id, m.usage ? usageOf(m.usage) : undefined);
  if (!Array.isArray(m.content)) return;
  for (const b of m.content as Block[]) {
    if (!b) continue;
    if (b.type === "tool_use" && typeof b.name === "string") call(s, claudeCall(b));
    else if (b.type === "text" && typeof b.text === "string") replyText(s, b.text);
  }
}

/** A tool result's text: a string, or the text blocks of a list. */
function resultText(c: unknown): string | undefined {
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return undefined;
  return c.map((b) => (b && typeof b === "object" && typeof (b as Block).text === "string" ? (b as Block).text : "")).join("\n");
}

function user(s: ClaudeState, o: Entry): void {
  const content = o.message?.content;
  const blocks: Block[] = Array.isArray(content) ? (content as Block[]).filter((b) => b && typeof b === "object") : [];
  const results = blocks.filter((b) => b.type === "tool_result");
  for (const r of results) result(s, r.tool_use_id, r.is_error === true, resultText(r.content));
  const text = typeof content === "string" ? content : blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n");
  const t = text.trimStart();
  if (t.startsWith(INTERRUPT)) { interrupt(s); return; }
  if (results.length || o.isMeta || o.isCompactSummary) return;
  if (isPrompt(o, t)) prompt(s, t);
}

function isPrompt(o: Entry, t: string): boolean {
  if (!t) return false;
  const kind = o.origin?.kind;
  if (kind !== undefined) return kind === "human" && !t.startsWith("<local-command");
  if (t.startsWith("<command-name>")) return true;   // a slash command the user typed
  return !t.startsWith("<");                        // <task-notification>, <system-reminder>, ...
}

const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead"]);

/** A tool call as the signals see it. MCP tools are counted together. */
function claudeCall(b: Block): Call {
  const name = b.name!.startsWith("mcp__") ? "mcp" : b.name!;
  const i = (b.input && typeof b.input === "object" ? b.input : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const files = (...v: unknown[]) => v.map(str).filter((x): x is string => !!x);
  const base = { id: b.id, name, input: b.input };
  if (READ_TOOLS.has(name)) return { ...base, kind: "read", files: files(i.file_path, i.notebook_path, i.path) };
  if (name === "Edit") return { ...base, kind: "edit", files: files(i.file_path), edits: [{ old: str(i.old_string) ?? "", new: str(i.new_string) ?? "" }] };
  if (name === "MultiEdit") {
    const edits = Array.isArray(i.edits) ? (i.edits as Array<Record<string, unknown>>).map((e) => ({ old: str(e?.old_string) ?? "", new: str(e?.new_string) ?? "" })) : [];
    return { ...base, kind: "edit", files: files(i.file_path), edits };
  }
  if (name === "NotebookEdit") return { ...base, kind: "edit", files: files(i.notebook_path) };
  if (name === "Write") return { ...base, kind: "write", files: files(i.file_path) };
  if (name === "Bash") return { ...base, kind: "shell", command: str(i.command) ?? "" };
  return { ...base, kind: "other" };
}

function usageOf(u: Record<string, unknown>): Tokens {
  return { input: num(u.input_tokens), output: num(u.output_tokens),
           cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) };
}

export const claudeReader: Reader = {
  agent: "claude-code", label: "Claude Code", version: READER_VERSION,
  root: claudeLogRoot, find: findClaudeFiles, newState: newClaudeState, read: readClaude,
};
