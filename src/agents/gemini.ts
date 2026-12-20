// Gemini CLI: turn a hook's input into agentbudgie's answer.
// Docs: https://geminicli.com/docs/hooks/reference/ (input and output), checked against the
// packages/core source of v0.74.1. Differences from Claude Code that matter here:
// - tool names: run_shell_command, read_file, write_file, replace (mapped to Bash, Read, Write, Edit);
// - AfterTool can't rewrite a result, only replace it with text ("deny" + reason), so a cut output
//   is passed that way;
// - there's no "after a batch of tool calls" event, so the end-of-batch checks run after each tool;
// - BeforeAgent's `continue: false` holds the prompt back and keeps it in history.
import { resolve } from "node:path";
import { handle, handleThenBatch, type Answer, type Event } from "../engine.js";
import type { SessionState } from "../state.js";
import { geminiUsage, readNewUsage } from "../usage.js";

export const AGENT = "gemini";

export interface GeminiInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_response?: { llmContent?: unknown; returnDisplay?: unknown; error?: { message?: string } | null };
  prompt?: string;
  prompt_response?: string;
  source?: string;
}

export type GeminiOutput = Record<string, unknown> | undefined;

/** Gemini's tool and input in Claude Code's terms, which the rules use. */
export function canonTool(name: string, input: Record<string, unknown> | undefined, cwd: string | undefined):
    { tool: string; input: unknown } {
  const i = input ?? {};
  const abs = (p: unknown) => (typeof p === "string" ? resolve(cwd ?? "/", p) : p);
  switch (name) {
    case "run_shell_command": return { tool: "Bash", input: { command: i.command, ...(i.dir_path ? { cwd: i.dir_path } : {}) } };
    case "read_file": return { tool: "Read", input: { file_path: abs(i.file_path), offset: i.offset, limit: i.limit } };
    case "write_file": return { tool: "Write", input: { file_path: abs(i.file_path) } };
    case "replace": return { tool: "Edit", input: { file_path: abs(i.file_path), old_string: i.old_string, new_string: i.new_string } };
    default: return { tool: name, input: i };
  }
}

function text(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text: unknown }).text) : "")).join("");
  return "";
}

/** A shell result reports a non-zero exit as an "Exit Code: N" line. */
function shellFailed(out: string): string | undefined {
  const m = /^Exit Code: (\d+)/m.exec(out);
  return m && m[1] !== "0" ? `Exit code ${m[1]}` : undefined;
}

function toEvent(input: GeminiInput): Event | undefined {
  switch (input.hook_event_name) {
    case "SessionStart": return { kind: "start", fresh: input.source === "startup" || input.source === "clear" };
    case "BeforeAgent": return { kind: "prompt", text: input.prompt };
    case "BeforeTool": {
      if (!input.tool_name) return { kind: "beforeTool", tool: "", input: undefined };
      const c = canonTool(input.tool_name, input.tool_input, input.cwd);
      return { kind: "beforeTool", tool: c.tool, input: c.input };
    }
    case "AfterTool": {
      if (!input.tool_name) return undefined;
      const c = canonTool(input.tool_name, input.tool_input, input.cwd);
      const r = input.tool_response ?? {};
      const out = text(r.llmContent);
      const failed = r.error?.message ?? (c.tool === "Bash" ? shellFailed(out) : undefined);
      if (failed) return { kind: "toolFailed", tool: c.tool, input: c.input, error: `${failed}\n${out}`.trim() };
      return { kind: "afterTool", tool: c.tool, input: c.input, response: c.tool === "Read" ? out : r,
        bash: c.tool === "Bash" ? { stdout: out, stderr: "" } : undefined };
    }
    case "PreCompress": return { kind: "compact" };
    case "AfterAgent": return { kind: "turnEnd", lastMessage: input.prompt_response };
    default: return undefined;
  }
}

function toOutput(event: string, a: Answer | undefined): GeminiOutput {
  if (!a) return undefined;
  const out: Record<string, unknown> = {};
  if (a.holdPrompt) Object.assign(out, { continue: false, stopReason: a.holdPrompt });
  if (a.stopLoop) Object.assign(out, { continue: false, stopReason: a.stopLoop });
  if (a.deny) Object.assign(out, { decision: "deny", reason: a.deny });
  // the only way to change what the agent sees of a result: replace it with text
  if (a.bash) Object.assign(out, { decision: "deny", reason: `(agentbudgie shortened this output; the command did run)\n${a.bash.stdout ?? ""}` });
  if (a.context && event !== "PreCompress") out.hookSpecificOutput = { hookEventName: event, additionalContext: a.context };
  if (a.userMessage) out.systemMessage = a.userMessage;
  return Object.keys(out).length ? out : undefined;
}

export function runGeminiHook(input: GeminiInput, now = Date.now()): GeminiOutput {
  const event = input.hook_event_name;
  if (!input.session_id || !event) return undefined;
  const session = { id: `gemini-${input.session_id}`, agent: AGENT, cwd: input.cwd,
    usage: (s: SessionState) => { readNewUsage(s, input.transcript_path || undefined, geminiUsage); } };
  const ev = toEvent(input) ?? { kind: "touch" as const };
  const answer = ev.kind === "afterTool" || ev.kind === "toolFailed" ? handleThenBatch(session, ev, now) : handle(session, ev, now);
  return toOutput(event, answer);
}
