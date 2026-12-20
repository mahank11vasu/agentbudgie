// Antigravity CLI (`agy`): turn a hook's input into agentbudgie's answer.
// Docs: https://antigravity.google/docs/hooks (input and output), checked against agy 1.6.1.
// Differences from Claude Code that matter here:
// - the input is camelCase, with the tool in toolCall {id, name, args} and PascalCase args;
// - tool names: run_command, read_file, write_file, edit_file (mapped to Bash, Read, Write, Edit);
// - there's no prompt event: PreInvocation runs before every model call, the first of a turn
//   (invocationNum 0) carries the prompt, and the later ones come right after a batch of tool calls;
// - PostToolUse can replace a result (overwriteResult), but can't add a note beside it;
// - a hook that fails or prints bad JSON is ignored (fail open), so every answer is plain JSON on exit 0;
// - hooks carry no token counts: they're read from the transcript.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { handle, type Answer, type Event } from "../engine.js";
import type { SessionState } from "../state.js";
import { antigravityUsage, readNewUsage } from "../usage.js";

export const AGENT = "antigravity";

export interface AntigravityInput {
  conversationId?: string;
  rootConversationId?: string;
  transcriptPath?: string;
  cwd?: string;
  workspacePaths?: string[];
  hookEventName?: string;
  lastUserInput?: string;
  invocationNum?: number;
  toolCall?: { id?: string; name?: string; args?: Record<string, unknown> };
  result?: string;
  error?: string;
  terminationReason?: string;
}

export type AntigravityOutput = Record<string, unknown> | undefined;

/** Antigravity's tool and input in Claude Code's terms, which the rules use. */
export function canonTool(name: string, args: Record<string, unknown> | undefined, cwd: string | undefined):
    { tool: string; input: unknown } {
  const a = args ?? {};
  const abs = (p: unknown) => (typeof p === "string" ? resolve(cwd ?? "/", p) : p);
  const num = (v: unknown) => (typeof v === "number" ? v : undefined);
  switch (name) {
    case "run_command": return { tool: "Bash", input: { command: a.CommandLine } };
    case "read_file": {
      const start = num(a.StartLine), end = num(a.EndLine);
      return { tool: "Read", input: { file_path: abs(a.Path), offset: start,
        limit: start !== undefined && end !== undefined ? end - start + 1 : undefined } };
    }
    case "write_file": return { tool: "Write", input: { file_path: abs(a.Path) } };
    case "edit_file": return { tool: "Edit", input: { file_path: abs(a.Path), old_string: a.Target, new_string: a.Replacement } };
    default: return { tool: name, input: a };
  }
}

/** A command's result starts "Command exited with code N."; anything but 0 is a failure. */
function commandFailed(out: string): string | undefined {
  const m = /^Command exited with code (-?\d+)/m.exec(out);
  return m && m[1] !== "0" ? `Exit code ${m[1]}` : undefined;
}

const TAIL = 256 * 1024;

/** The agent's last reply, for the save point: Stop doesn't carry it, the transcript's last model
 * line with text does. */
export function lastReply(path: string | undefined): string | undefined {
  if (!path) return undefined;
  try {
    const size = statSync(path).size;
    const len = Math.min(size, TAIL);
    const buf = Buffer.alloc(len);
    const fd = openSync(path, "r");
    try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
    const lines = buf.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"MODEL"')) continue;
      try {
        const e = JSON.parse(lines[i]) as { source?: string; type?: string; content?: unknown };
        if (e.source === "MODEL" && e.type === "PLANNER_RESPONSE" && typeof e.content === "string" && e.content.trim()) return e.content;
      } catch { /* a cut first line, or not JSON */ }
    }
  } catch { /* no transcript */ }
  return undefined;
}

function toEvent(input: AntigravityInput): Event | undefined {
  // a subagent's calls come with its own conversationId and the parent's rootConversationId
  const agentId = input.rootConversationId && input.rootConversationId !== input.conversationId ? input.conversationId : undefined;
  switch (input.hookEventName) {
    case "SessionStart": return { kind: "start", fresh: true };
    case "PreInvocation":
      if (agentId) return undefined;
      return (input.invocationNum ?? 0) === 0 ? { kind: "prompt", text: input.lastUserInput } : { kind: "batchEnd" };
    case "PreToolUse": {
      const name = input.toolCall?.name;
      if (!name) return { kind: "beforeTool", tool: "", input: undefined, agentId };
      const c = canonTool(name, input.toolCall?.args, input.cwd);
      return { kind: "beforeTool", tool: c.tool, input: c.input, agentId };
    }
    case "PostToolUse": {
      const name = input.toolCall?.name;
      if (!name) return undefined;
      const c = canonTool(name, input.toolCall?.args, input.cwd);
      const out = input.result ?? "";
      const failed = input.error || (c.tool === "Bash" ? commandFailed(out) : undefined);
      if (failed) return { kind: "toolFailed", tool: c.tool, input: c.input, error: `${failed}\n${out}`.trim(), agentId };
      return { kind: "afterTool", tool: c.tool, input: c.input, response: out, agentId,
        bash: c.tool === "Bash" ? { stdout: out, stderr: "" } : undefined, saveId: input.toolCall?.id };
    }
    case "Stop": return agentId ? undefined : { kind: "turnEnd", lastMessage: lastReply(input.transcriptPath) };
    default: return undefined;
  }
}

function toOutput(event: string, a: Answer | undefined, input: AntigravityInput): AntigravityOutput {
  if (!a) return undefined;
  const steps: Record<string, unknown>[] = [];
  const out: Record<string, unknown> = {};
  switch (event) {
    case "PreToolUse":
      if (a.deny) Object.assign(out, { decision: "deny", reason: a.deny });
      break;
    case "PostToolUse":
      if (a.bash) out.overwriteResult = `(agentbudgie shortened this output; the command did run)\n${a.bash.stdout ?? ""}`;
      // no note beside a result: add it to the end of the result instead
      else if (a.context) out.overwriteResult = `${input.result ?? ""}\n\n${a.context}`;
      break;
    case "SessionStart":
    case "PreInvocation": {
      const stop = a.holdPrompt ?? a.stopLoop;
      if (stop) {
        steps.push({ errorMessage: { userMessage: stop } });
        out.terminationBehavior = "terminate";
      } else if (a.context) steps.push({ systemMessage: { systemMessage: a.context } });
      break;
    }
  }
  if (steps.length) out.injectSteps = steps;
  return Object.keys(out).length ? out : undefined;
}

export function runAntigravityHook(input: AntigravityInput, now = Date.now()): AntigravityOutput {
  const event = input.hookEventName;
  const id = input.rootConversationId || input.conversationId;
  if (!id || !event) return undefined;
  const cwd = input.cwd || input.workspacePaths?.[0] || undefined;
  const session = { id: `antigravity-${id}`, agent: AGENT, cwd,
    // a subagent has its own transcript; the main one's is the one to read
    usage: input.rootConversationId && input.rootConversationId !== input.conversationId ? undefined
      : (s: SessionState) => { readNewUsage(s, input.transcriptPath || undefined, antigravityUsage); } };
  const ev = toEvent(input) ?? { kind: "touch" as const };
  return toOutput(event, handle(session, ev, now), input);
}
