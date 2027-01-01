// Reader for Gemini CLI chats: ~/.gemini/tmp/<project hash>/chats/session-*.json (GEMINI_CLI_HOME
// moves ~/.gemini). The folder the chats ran in is in <project hash>/.project_root.
//
// What the log looks like (from Gemini CLI's own format; there were no real chats to check against):
// - One JSON file per chat, written again whole as the chat goes on: {sessionId, startTime, messages}.
//   The same records one per line (.jsonl) are read too.
// - Each message: {id, timestamp, type, content, ...}. type "user" is a prompt; "gemini" is a model
//   reply with model, tokens {input (cached part included), output, cached, thoughts} and toolCalls
//   [{id, name, args, status: success | error | cancelled}]; "info" "Request cancelled." is an
//   interrupt; "error" is a failed request.
// - Not in the log: the CLI version and the effort level.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { apiError, call, fingerprint, interrupt, line, newState, num, prompt, reply, replyText, result, resume,
         type SessionFile, type SessionState } from "../builder.js";
import { eachLine } from "../lines.js";
import type { Call } from "../signals.js";
import type { Reader } from "./reader.js";

export const GEMINI_READER_VERSION = 1;

export function geminiHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.GEMINI_CLI_HOME ? join(env.GEMINI_CLI_HOME, ".gemini") : join(homedir(), ".gemini");
}

const CHAT = /^session-.+\.jsonl?$/;

export function findGeminiFiles(home: string): SessionFile[] {
  const tmp = join(home, "tmp");
  if (!existsSync(tmp)) return [];
  const out: SessionFile[] = [];
  for (const p of readdirSync(tmp, { withFileTypes: true })) {
    if (!p.isDirectory()) continue;
    const chats = join(tmp, p.name, "chats");
    if (!existsSync(chats)) continue;
    for (const name of readdirSync(chats)) {
      if (CHAT.test(name)) out.push({ file: join(chats, name), id: name.replace(/\.jsonl?$/, ""), kind: "main" });
    }
  }
  return out;
}

export function newGeminiState(f: SessionFile): SessionState {
  return newState(f, "gemini-cli", GEMINI_READER_VERSION);
}

/** The folder the chat ran in, from <project hash>/.project_root. */
function projectRoot(file: string): string | undefined {
  try { return readFileSync(join(file, "..", "..", ".project_root"), "utf8").trim() || undefined; } catch { return undefined; }
}

/** Always read whole: Gemini CLI writes the file again from the start. */
export function readGemini(s: SessionState, _from: number): number {
  resume(s);
  let text: string;
  try { text = readFileSync(s.file, "utf8"); } catch { return 0; }
  const root = projectRoot(s.file);
  if (root) { s.cwd ??= root; s.here = root; }
  if (s.file.endsWith(".jsonl")) {
    eachLine(text, (l) => { try { message(s, JSON.parse(l)); } catch { /* a half-written line */ } });
  } else {
    let chat: { messages?: unknown[] };
    try { chat = JSON.parse(text); } catch { return 0; }   // caught mid-write: read again next time
    for (const m of Array.isArray(chat?.messages) ? chat.messages : []) message(s, m);
  }
  return Buffer.byteLength(text);
}

interface ToolCall { id?: string; name?: string; args?: Record<string, unknown>; status?: string }
interface Message { timestamp?: string; type?: string; content?: unknown; model?: string; id?: string;
                    tokens?: Record<string, unknown>; toolCalls?: ToolCall[] }

const CANCELLED = /^request cancelled/i;

function message(s: SessionState, raw: unknown): void {
  if (!raw || typeof raw !== "object") return;
  const m = raw as Message;
  const text = textOf(m.content);
  if (m.type === "gemini") {
    fingerprint(s, m.model, undefined, undefined);
    line(s, m.timestamp);
    const t = m.tokens ?? {};
    const cached = num(t.cached);
    reply(s, m.id, { input: Math.max(0, num(t.input) - cached), output: num(t.output) + num(t.thoughts),
                     cacheRead: cached, cacheWrite: 0 });
    if (text) replyText(s, text);
    for (const tc of Array.isArray(m.toolCalls) ? m.toolCalls : []) {
      if (!tc || typeof tc.name !== "string") continue;
      call(s, geminiCall(tc));
      if (tc.status === "success" || tc.status === "error") result(s, tc.id, tc.status === "error");
    }
    return;
  }
  line(s, m.timestamp);
  if (m.type === "user") { if (text.trim()) prompt(s, text.trim()); }
  else if (m.type === "info" && CANCELLED.test(text.trim())) interrupt(s);
  else if (m.type === "error") apiError(s);
}

function textOf(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p === "string" ? p : p && typeof p.text === "string" ? p.text : "")).join("\n");
  if (c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string") return (c as { text: string }).text;
  return "";
}

function geminiCall(tc: ToolCall): Call {
  const a = tc.args && typeof tc.args === "object" ? tc.args : {};
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const files = (...v: unknown[]) => v.flatMap((x) => (Array.isArray(x) ? x : [x])).map(str).filter((f): f is string => !!f);
  const base = { id: tc.id, name: tc.name!, input: a };
  switch (tc.name) {
    case "run_shell_command": {
      const dir = str(a.directory);
      const command = str(a.command) ?? "";
      return { ...base, kind: "shell", command: dir ? `cd ${JSON.stringify(dir)} && ${command}` : command };
    }
    case "read_file": case "read_many_files": case "glob": case "search_file_content": case "list_directory":
      return { ...base, kind: "read", files: files(a.absolute_path, a.file_path, a.paths, a.path) };
    case "replace":
      return { ...base, kind: "edit", files: files(a.file_path), edits: [{ old: str(a.old_string) ?? "", new: str(a.new_string) ?? "" }] };
    case "write_file": return { ...base, kind: "write", files: files(a.file_path) };
    default: return { ...base, kind: "other" };
  }
}

export const geminiReader: Reader = {
  agent: "gemini-cli", label: "Gemini CLI", version: GEMINI_READER_VERSION,
  root: geminiHome, find: findGeminiFiles, newState: newGeminiState, read: readGemini,
  wholeFile: () => true,
};
