// Claude Code: turn a hook's input into agentbudgie's answer.
// Docs: https://code.claude.com/docs/en/hooks (hook input/output), .../statusline (status line input).
import { loadConfig } from "../config.js";
import { handle, type Answer, type Event } from "../engine.js";
import type { BashOutput } from "../rules/bigoutput.js";
import { measures } from "../rules/budget.js";
import { updateState, type SessionState, type Snapshot } from "../state.js";
import { fileUsage, readNewUsage } from "../usage.js";

export const AGENT = "claude";
// Claude Code saves Bash output over about 30,000 characters to a file and shows a short preview itself
export const CLAUDE_OUTPUT_LIMIT = 30_000;

export interface HookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  agent_id?: string;               // set when the hook runs inside a subagent
  agent_transcript_path?: string;  // SubagentStop: the subagent's own session file
  tool_input?: unknown;
  tool_response?: unknown;
  tool_use_id?: string;
  error?: string;                  // PostToolUseFailure
  is_interrupt?: boolean;
  scratchpad_dir?: string;         // the session's temp folder (Claude Code 2.1.257+)
  prompt?: string;                 // UserPromptSubmit
  source?: string;                 // SessionStart: startup, resume, clear, compact or fork
  last_assistant_message?: string; // Stop
}

export type HookOutput = Record<string, unknown> | undefined;

/** Claude Code's hook input as one engine event. */
function toEvent(input: HookInput): Event | undefined {
  const tool = input.tool_name;
  switch (input.hook_event_name) {
    case "SessionStart": return { kind: "start", fresh: input.source === "startup" || input.source === "clear" };
    case "UserPromptSubmit": return { kind: "prompt", text: input.prompt };
    case "PreToolUse": return { kind: "beforeTool", tool: tool ?? "", input: input.tool_input, agentId: input.agent_id };
    case "PostToolUse": {
      if (!tool) return undefined;
      const r = input.tool_response;
      const bash = tool === "Bash" && r && typeof r === "object" ? (r as BashOutput) : undefined;
      return { kind: "afterTool", tool, input: input.tool_input, response: r, agentId: input.agent_id,
        bash, saveId: input.tool_use_id, saveDir: input.scratchpad_dir, outputLimit: CLAUDE_OUTPUT_LIMIT };
    }
    case "PostToolUseFailure":
      return tool && !input.is_interrupt ? { kind: "toolFailed", tool, input: input.tool_input, error: input.error ?? "", agentId: input.agent_id } : undefined;
    case "PostCompact": return { kind: "compact" };
    case "PostToolBatch": return { kind: "batchEnd" };
    case "Stop": return { kind: "turnEnd", lastMessage: input.last_assistant_message };
    case "SubagentStop":
      return input.agent_id && input.agent_transcript_path
        ? { kind: "subagentDone", agentId: input.agent_id, tokens: fileUsage(input.agent_transcript_path) } : undefined;
    default: return undefined;
  }
}

/** The engine's answer in Claude Code's hook output format. */
function toOutput(event: string, a: Answer | undefined): HookOutput {
  if (!a) return undefined;
  if (a.holdPrompt) return { decision: "block", reason: a.holdPrompt };
  if (a.stopLoop) return { decision: "block", reason: a.stopLoop };
  const specific: Record<string, unknown> = { hookEventName: event };
  if (a.deny) Object.assign(specific, { permissionDecision: "deny", permissionDecisionReason: a.deny });
  if (a.bash) specific.updatedToolOutput = a.bash;
  // only a successful call's output can be replaced (a failed call's error text can't)
  else if (a.output && event === "PostToolUse") specific.updatedToolOutput = a.output.response;
  if (a.context) specific.additionalContext = a.context;
  const out: Record<string, unknown> = Object.keys(specific).length > 1 ? { hookSpecificOutput: specific } : {};
  if (a.userMessage) out.systemMessage = a.userMessage;
  return Object.keys(out).length ? out : undefined;
}

/** Decide what to answer for one hook call. Never throws on odd input; unknown events get no answer. */
export function runHook(input: HookInput, now = Date.now()): HookOutput {
  const event = input.hook_event_name;
  if (!input.session_id || !event) return undefined;
  const session = { id: input.session_id, agent: AGENT, cwd: input.cwd,
    usage: (s: SessionState) => { readNewUsage(s, input.transcript_path); } };
  // an event we don't act on still creates the state and counts the time
  return toOutput(event, handle(session, toEvent(input) ?? { kind: "touch" }, now));
}

// ---------- status line

export interface StatusInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  cost?: { total_cost_usd?: number };
  context_window?: { used_percentage?: number | null };
  rate_limits?: {
    five_hour?: { used_percentage?: number; resets_at?: number };
    seven_day?: { used_percentage?: number; resets_at?: number };
  };
}

function n(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function snapshotFrom(input: StatusInput, now: number): Snapshot {
  return {
    at: now,
    costUsd: n(input.cost?.total_cost_usd),
    contextPercent: n(input.context_window?.used_percentage),
    fiveHourPercent: n(input.rate_limits?.five_hour?.used_percentage),
    fiveHourResetsAt: n(input.rate_limits?.five_hour?.resets_at),
    weeklyPercent: n(input.rate_limits?.seven_day?.used_percentage),
    weeklyResetsAt: n(input.rate_limits?.seven_day?.resets_at),
  };
}

/** Save what Claude Code reports, and return a short status text. */
export function runStatusLine(input: StatusInput, now = Date.now()): string {
  if (!input.session_id) return "";
  const cfg = loadConfig(input.cwd);
  const s = updateState(input.session_id, AGENT, (s) => {
    s.snapshot = snapshotFrom(input, now);
    readNewUsage(s, input.transcript_path);
  }, now, false);  // a status refresh is not work: time is counted by hooks
  if (!cfg.enabled) return "";
  const ms = measures(s, cfg, now / 1000);
  const parts = ms.filter((m) => m.key !== "minutes").map(shortText);
  return parts.length ? `🐦 ${parts.join(" · ")}` : "🐦";
}

function shortText(m: ReturnType<typeof measures>[number]): string {
  const pct = `${Math.round(m.percent)}%`;
  switch (m.key) {
    case "tokens": return `${m.text.replace(" tokens", "")} tok`;
    case "fiveHour": return `5h ${Math.round(m.used)}%`;
    case "weekly": return `wk ${Math.round(m.used)}%`;
    default: return `${m.label} ${pct}`;
  }
}
