// Reader for Codex session logs: ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl (CODEX_HOME
// moves ~/.codex). Codex compresses finished sessions to .jsonl.zst.
//
// What the log looks like (checked against the real logs on one machine, CLI 0.153 to 0.179):
// - One JSON object per line: {timestamp, type, payload}.
// - session_meta: the CLI version (cli_version) and the folder. A subagent (the approval reviewer)
//   has thread_source "guardian_review" and parent_thread_id.
// - turn_context, at the start of each turn: the model and the effort level.
// - event_msg/item_completed: one finished item. UserMessage (a prompt), AgentMessage (the agent's
//   text), Reasoning, CommandExecution (command, cwd as a file:// URL, status, exit_code), FileChange
//   (changes: path -> add with content, update with unified_diff, or delete), ImageView, McpToolCall,
//   WebSearch / Extension, ContextCompaction. The raw tool calls (response_item) say the same thing
//   less plainly and are skipped.
// - event_msg/token_count after each model request: info.last_token_usage. input_tokens includes the
//   cached part. It ends one reply.
// - event_msg/turn_aborted with reason "interrupted": the user stopped the turn.
// - Sessions imported from another agent are listed in external_agent_session_imports.json and left out:
//   they are that agent's work, not Codex's.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { apiError, call, compaction, fingerprint, interrupt, line, newState, num, prompt, reply, replyText, result,
         resume, type SessionFile, type SessionState } from "../builder.js";
import { readLines, readZstdLines } from "../lines.js";
import type { Tokens } from "../record.js";
import type { Reader } from "./reader.js";

export const CODEX_READER_VERSION = 2;

export function codexHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME || join(homedir(), ".codex");
}

const ROLLOUT = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-(.+?)\.jsonl(\.zst)?$/;

/** Every session file under the Codex folder, imported ones left out. */
export function findCodexFiles(home: string): SessionFile[] {
  const imported = importedIds(home);
  const out: SessionFile[] = [];
  const walk = (dir: string, depth: number) => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && depth < 3) walk(join(dir, e.name), depth + 1);
      else if (e.isFile()) {
        const m = ROLLOUT.exec(e.name);
        if (m && !imported.has(m[1])) out.push({ file: join(dir, e.name), id: m[1], kind: "main" });
      }
    }
  };
  walk(join(home, "sessions"), 0);
  walk(join(home, "archived_sessions"), 0);
  return out;
}

function importedIds(home: string): Set<string> {
  try {
    const j = JSON.parse(readFileSync(join(home, "external_agent_session_imports.json"), "utf8")) as { records?: Array<{ imported_thread_id?: unknown }> };
    return new Set((j.records ?? []).map((r) => r?.imported_thread_id).filter((x): x is string => typeof x === "string"));
  } catch {
    return new Set();
  }
}

export function newCodexState(f: SessionFile): SessionState {
  return newState(f, "codex", CODEX_READER_VERSION);
}

/** A compressed file can't be read on from an offset: it is read whole, once (Codex doesn't add to it). */
export function isWholeFile(file: string): boolean {
  return file.endsWith(".zst");
}

export function readCodex(s: SessionState, from: number): number {
  resume(s);
  if (!isWholeFile(s.file)) return readLines(s.file, from, (l) => takeCodexLine(s, l));
  if (!readZstdLines(s.file, (l) => takeCodexLine(s, l))) return 0;   // no zstd here: left unread, tried again next time
  return statSync(s.file).size;
}

interface X { version?: string; open?: boolean; n?: number; rid?: string }
interface Item { type?: string; id?: string; content?: Array<{ type?: string; text?: string }>; command?: unknown; cwd?: unknown;
                 status?: string; exit_code?: unknown; changes?: Record<string, { type?: string; unified_diff?: string }>;
                 path?: string; kind?: string; result?: { isError?: boolean }; aggregated_output?: unknown }

export function takeCodexLine(s: SessionState, text: string): void {
  let o: { timestamp?: string; type?: string; payload?: Record<string, unknown> };
  try { o = JSON.parse(text); } catch { return; }
  if (!o || typeof o !== "object") return;
  const p = (o.payload && typeof o.payload === "object" ? o.payload : {}) as Record<string, unknown>;
  const x = s.x as X;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);

  if (o.type === "session_meta") {
    x.version = str(p.cli_version);
    const parent = str(p.parent_thread_id);
    if (parent || p.thread_source === "guardian_review") { s.kind = "subagent"; s.parent = parent; }
    line(s, o.timestamp, str(p.cwd));
    return;
  }
  if (o.type === "turn_context") {
    fingerprint(s, str(p.model), x.version, str(p.effort));
    line(s, o.timestamp, str(p.cwd));
    return;
  }
  line(s, o.timestamp);
  if (o.type !== "event_msg") return;
  switch (p.type) {
    case "item_completed": item(s, x, (p.item ?? {}) as Item); break;
    case "token_count": {
      const u = (p.info as { last_token_usage?: Record<string, unknown> } | null)?.last_token_usage;
      if (!u || num(u.input_tokens) + num(u.output_tokens) === 0) break;
      open(s, x);
      const cached = num(u.cached_input_tokens);
      reply(s, x.rid, { input: Math.max(0, num(u.input_tokens) - cached), output: num(u.output_tokens),
                        cacheRead: cached, cacheWrite: num(u.cache_write_input_tokens) } satisfies Tokens);
      x.open = false;
      break;
    }
    case "turn_aborted": if (p.reason === "interrupted") interrupt(s); break;
    case "error": case "stream_error": apiError(s); break;
  }
}

/** Items between two token counts belong to one reply. */
function open(s: SessionState, x: X): void {
  if (x.open) return;
  x.n = (x.n ?? 0) + 1;
  x.rid = `r${x.n}`;
  reply(s, x.rid);
  x.open = true;
}

function item(s: SessionState, x: X, it: Item): void {
  const id = it.id;
  switch (it.type) {
    case "UserMessage": {
      const t = textOf(it).trimStart();
      if (t && !t.startsWith("<")) prompt(s, t);   // <timestamp>, <dynamic_tools>, ...: written by Codex
      return;
    }
    case "AgentMessage": open(s, x); replyText(s, textOf(it)); return;
    case "Reasoning": open(s, x); return;
    case "ContextCompaction": compaction(s); return;
    case "CommandExecution": {
      open(s, x);
      const cwd = pathOf(it.cwd);
      if (cwd) s.here = cwd;
      const command = shellCommand(it.command);
      call(s, { id, name: "shell", kind: "shell", command, input: command });
      const code = it.exit_code;
      result(s, id, it.status === "failed" || (typeof code === "number" && code !== 0),
             typeof it.aggregated_output === "string" ? it.aggregated_output : undefined);
      return;
    }
    case "FileChange": {
      open(s, x);
      const changes = it.changes && typeof it.changes === "object" ? it.changes : {};
      const updates: string[] = [], adds: string[] = [], edits: Array<{ old: string; new: string }> = [];
      for (const [path, c] of Object.entries(changes)) {
        if (c?.type === "update") { updates.push(path); edits.push(...hunks(c.unified_diff ?? "")); }
        else if (c?.type === "add") adds.push(path);
      }
      if (updates.length) call(s, { id, name: "apply_patch", kind: "edit", files: updates, edits, input: changes });
      if (adds.length) call(s, { id, name: "apply_patch", kind: "write", files: adds, input: changes }, !updates.length);
      if (!updates.length && !adds.length) call(s, { id, name: "apply_patch", kind: "other", input: changes });
      result(s, id, it.status === "failed");
      return;
    }
    case "ImageView": open(s, x); call(s, { id, name: "view_image", kind: "read", files: it.path ? [it.path] : [], input: it.path }); return;
    case "McpToolCall":
      open(s, x);
      call(s, { id, name: "mcp", kind: "other", input: it });
      result(s, id, it.status === "failed" || it.result?.isError === true);
      return;
    case "WebSearch": case "Extension":
      open(s, x);
      call(s, { id, name: "web_search", kind: "other", input: it });
      return;
  }
}

function textOf(it: Item): string {
  return Array.isArray(it.content) ? it.content.filter((c) => c && typeof c.type === "string" && c.type.toLowerCase() === "text").map((c) => c.text ?? "").join("\n") : "";
}

function pathOf(v: unknown): string | undefined {
  if (typeof v !== "string" || !v) return undefined;
  if (!v.startsWith("file:")) return v;
  try { return fileURLToPath(v); } catch { return undefined; }
}

const SHELL = /(^|[\/\\])(ba|z|da|k|fi)?sh(\.exe)?$|(^|[\/\\])(pwsh|powershell|cmd)(\.exe)?$/i;
const SHELL_FLAG = /^(-l?c|-Command|\/c)$/i;

/** ["/bin/zsh", "-lc", "npm test"] -> "npm test". */
function shellCommand(v: unknown): string {
  if (typeof v === "string") return v;
  if (!Array.isArray(v)) return "";
  const a = v.filter((x): x is string => typeof x === "string");
  if (a.length >= 3 && SHELL.test(a[0]) && SHELL_FLAG.test(a[1])) return a.slice(2).join(" ");
  return a.join(" ");
}

/** The removed and added text of each hunk in a unified diff. */
function hunks(diff: string): Array<{ old: string; new: string }> {
  const out: Array<{ old: string; new: string }> = [];
  let cur: { old: string[]; new: string[] } | undefined;
  const flush = () => { if (cur && (cur.old.length || cur.new.length)) out.push({ old: cur.old.join("\n"), new: cur.new.join("\n") }); };
  for (const l of diff.split("\n")) {
    if (l.startsWith("@@")) { flush(); cur = { old: [], new: [] }; continue; }
    if (l.startsWith("---") || l.startsWith("+++")) continue;
    if (!cur) cur = { old: [], new: [] };
    if (l.startsWith("-")) cur.old.push(l.slice(1));
    else if (l.startsWith("+")) cur.new.push(l.slice(1));
  }
  flush();
  return out;
}

export const codexReader: Reader = {
  agent: "codex", label: "Codex", version: CODEX_READER_VERSION,
  root: codexHome, find: findCodexFiles, newState: newCodexState, read: readCodex, wholeFile: isWholeFile,
};
