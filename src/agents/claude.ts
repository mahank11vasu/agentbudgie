// Claude Code: turn a hook's input into agentbudgie's answer.
// Docs: https://code.claude.com/docs/en/hooks (hook input/output), .../statusline (status line input).
import { loadConfig } from "../config.js";
import { dueWarning, measures, over, stopForAgent, stopForUser, warningForAgent } from "../rules/budget.js";
import { updateState, type SessionState, type Snapshot } from "../state.js";
import { fileUsage, readNewUsage } from "../usage.js";

export const AGENT = "claude";
const HARD_STOP_AFTER_DENIALS = 3;

export interface HookInput {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  agent_id?: string;               // set when the hook runs inside a subagent
  agent_transcript_path?: string;  // SubagentStop: the subagent's own session file
}

export type HookOutput = Record<string, unknown> | undefined;

function context(event: string, text: string): HookOutput {
  return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
}

/** Decide what to answer for one hook call. Never throws on odd input; unknown events get no answer. */
export function runHook(input: HookInput, now = Date.now()): HookOutput {
  const event = input.hook_event_name;
  if (!input.session_id || !event) return undefined;
  const cfg = loadConfig(input.cwd);
  if (!cfg.enabled) return undefined;

  let out: HookOutput;
  updateState(input.session_id, AGENT, (s: SessionState) => {
    if (input.cwd) s.cwd = input.cwd;
    readNewUsage(s, input.transcript_path);
    const ms = measures(s, cfg, now / 1000);

    switch (event) {
      case "UserPromptSubmit": {
        const o = over(ms);
        if (o.length) {
          s.stopped = { at: now, reason: o.map((m) => m.key).join(",") };
          out = { decision: "block", reason: stopForUser(o) };
          return;
        }
        s.turns++;
        const w = dueWarning(s, cfg, ms);
        if (w) out = context(event, warningForAgent(w.level, w.m));
        return;
      }
      case "PreToolUse": {
        const o = over(ms);
        if (o.length) {
          s.stopped = { at: now, reason: o.map((m) => m.key).join(",") };
          s.denied = (s.denied ?? 0) + 1;
          out = { hookSpecificOutput: { hookEventName: event, permissionDecision: "deny", permissionDecisionReason: stopForAgent(o) } };
          return;
        }
        if (!input.agent_id) s.steps++;  // a subagent's steps are its own; its tokens count when it ends
        return;
      }
      case "SubagentStop": {
        const id = input.agent_id;
        if (!id || !input.agent_transcript_path || s.subagents?.includes(id)) return;
        const t = fileUsage(input.agent_transcript_path);
        s.tokens.input += t.input;
        s.tokens.output += t.output;
        s.tokens.cacheWrite += t.cacheWrite;
        s.tokens.cacheRead += t.cacheRead;
        s.subagents = [...(s.subagents ?? []), id].slice(-500);
        return;
      }
      case "PostToolBatch": {
        const o = over(ms);
        if (o.length) {
          s.stopped = { at: now, reason: o.map((m) => m.key).join(",") };
          // Let the agent write its summary: tools are refused from here on. Only if it keeps
          // trying tools anyway is the loop stopped outright.
          if ((s.denied ?? 0) >= HARD_STOP_AFTER_DENIALS) out = { decision: "block", reason: stopForAgent(o) };
          else if (!s.warned.includes(100)) {
            s.warned.push(100);
            out = context(event, stopForAgent(o));
          }
          return;
        }
        const w = dueWarning(s, cfg, ms);
        if (w) out = context(event, warningForAgent(w.level, w.m));
        return;
      }
      default:
        return;  // SessionStart and others: state is created and time counted, nothing to say
    }
  }, now);
  return out;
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
