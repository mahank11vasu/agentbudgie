// Codex CLI: turn a hook's input into agentbudgie's answer.
// Docs: https://learn.chatgpt.com/docs/hooks (input and output), checked against Codex 0.179.0.
// Differences from Claude Code that matter here:
// - shell commands come as Bash with tool_input.command, and their result is the output text only,
//   with no exit code: a failed command can't be told apart, so repeated failures are caught by the
//   loop rule (same call, same output) instead;
// - file edits come as apply_patch, with the patch in tool_input.command;
// - there's no Read tool (files are read with shell commands);
// - PostToolUse can't rewrite a result, only replace it with text ("block" + reason), so a cut output
//   is passed that way;
// - there's no "after a batch of tool calls" event, so the end-of-batch checks run after each tool.
import { resolve } from "node:path";
import { handle, handleThenBatch, type Answer, type Event } from "../engine.js";
import type { SessionState } from "../state.js";
import { codexUsage, readNewUsage } from "../usage.js";

export const AGENT = "codex";

export interface CodexInput {
  session_id?: string;
  transcript_path?: string | null;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_response?: unknown;
  tool_use_id?: string;
  prompt?: string;
  source?: string;
  last_assistant_message?: string | null;
}

export type CodexOutput = Record<string, unknown> | undefined;

/** The files an apply_patch changes, made absolute. */
export function patchFiles(patch: string, cwd: string | undefined): string[] {
  const out: string[] = [];
  for (const m of patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)) out.push(resolve(cwd ?? "/", m[1].trim()));
  for (const m of patch.matchAll(/^\*\*\* Move to: (.+)$/gm)) out.push(resolve(cwd ?? "/", m[1].trim()));
  return [...new Set(out)];
}

/** Codex's tool and input in Claude Code's terms, which the rules use. */
export function canonTool(name: string, input: Record<string, unknown> | undefined, cwd: string | undefined):
    { tool: string; input: unknown } {
  const i = input ?? {};
  if (name === "apply_patch" && typeof i.command === "string") {
    const files = patchFiles(i.command, cwd);
    return { tool: "Edit", input: { file_path: files[0], file_paths: files, patch: i.command } };
  }
  return { tool: name, input: i };
}

function toEvent(input: CodexInput): Event | undefined {
  switch (input.hook_event_name) {
    case "SessionStart": return { kind: "start", fresh: input.source === "startup" || input.source === "clear" };
    case "UserPromptSubmit": return { kind: "prompt", text: input.prompt };
    case "PreToolUse": {
      if (!input.tool_name) return { kind: "beforeTool", tool: "", input: undefined };
      const c = canonTool(input.tool_name, input.tool_input, input.cwd);
      return { kind: "beforeTool", tool: c.tool, input: c.input };
    }
    case "PostToolUse": {
      if (!input.tool_name) return undefined;
      const c = canonTool(input.tool_name, input.tool_input, input.cwd);
      const r = input.tool_response;
      return { kind: "afterTool", tool: c.tool, input: c.input, response: r,
        bash: c.tool === "Bash" && typeof r === "string" ? { stdout: r, stderr: "" } : undefined, saveId: input.tool_use_id };
    }
    case "PostCompact": return { kind: "compact" };
    case "Stop": return { kind: "turnEnd", lastMessage: input.last_assistant_message ?? undefined };
    default: return undefined;
  }
}

function toOutput(event: string, a: Answer | undefined): CodexOutput {
  if (!a) return undefined;
  if (a.holdPrompt) return { decision: "block", reason: a.holdPrompt };
  const out: Record<string, unknown> = {};
  const specific: Record<string, unknown> = { hookEventName: event };
  if (a.deny) Object.assign(specific, { permissionDecision: "deny", permissionDecisionReason: a.deny });
  // the only way to change what the agent sees of a result: replace it with text
  if (a.bash) Object.assign(out, { decision: "block", reason: `(agentbudgie shortened this output; the command did run)\n${a.bash.stdout ?? ""}` });
  if (a.stopLoop && event === "PostToolUse") Object.assign(out, { continue: false, stopReason: a.stopLoop });
  if (a.context) specific.additionalContext = a.context;
  if (Object.keys(specific).length > 1) out.hookSpecificOutput = specific;
  if (a.userMessage) out.systemMessage = a.userMessage;
  return Object.keys(out).length ? out : undefined;
}

export function runCodexHook(input: CodexInput, now = Date.now()): CodexOutput {
  const event = input.hook_event_name;
  if (!input.session_id || !event) return undefined;
  const session = { id: `codex-${input.session_id}`, agent: AGENT, cwd: input.cwd,
    usage: (s: SessionState) => { readNewUsage(s, input.transcript_path || undefined, codexUsage); } };
  const ev = toEvent(input) ?? { kind: "touch" as const };
  const answer = ev.kind === "afterTool" ? handleThenBatch(session, ev, now) : handle(session, ev, now);
  return toOutput(event, answer);
}
