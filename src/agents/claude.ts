// Claude Code: turn a hook's input into agentbudgie's answer.
// Docs: https://code.claude.com/docs/en/hooks (hook input/output), .../statusline (status line input).
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { home, loadConfig } from "../config.js";
import { bigNote, trimBash, type BashOutput } from "../rules/bigoutput.js";
import { dueWarning, measures, over, stopForAgent, stopForUser, warningForAgent } from "../rules/budget.js";
import { afterCall, afterCompact, afterFailure, beforeCall, freshGuard, type GuardState, type Stat } from "../rules/guard.js";
import { latestSavepoint, markOffered, offerText, recordMessage, recordPrompt, recordTool, savepointDue, writeSavepoint } from "../savepoint.js";
import { safeId, updateState, type SessionState, type Snapshot } from "../state.js";
import { fileUsage, readNewUsage } from "../usage.js";

export const AGENT = "claude";
const HARD_STOP_AFTER_DENIALS = 3;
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

const MAX_GUARDS = 50;

const fileStat: Stat = (path) => {
  try {
    const st = statSync(path);
    return { size: st.size, mtimeMs: st.mtimeMs };
  } catch {
    return undefined;
  }
};

function guardFor(s: SessionState, agentId: string | undefined): GuardState {
  const g = (s.guards ??= {});
  const k = agentId || "main";
  if (!g[k]) {
    g[k] = freshGuard();
    const keys = Object.keys(g);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_GUARDS))) if (old !== "main") delete g[old];
  }
  return g[k];
}

/** Save a full output where the agent can read it: the session's temp folder, else ~/.agentbudgie/outputs. */
function saver(input: HookInput): (full: string) => string | undefined {
  return (full) => {
    try {
      const dir = input.scratchpad_dir || join(home(), "outputs", safeId(input.session_id ?? "unknown"));
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `agentbudgie-output-${safeId(input.tool_use_id ?? String(Date.now()))}.txt`);
      writeFileSync(file, full);
      return file;
    } catch {
      return undefined;
    }
  };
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
    if (input.cwd) {
      s.cwd = input.cwd;
      s.projectDir ??= input.cwd;
    }
    readNewUsage(s, input.transcript_path);
    const ms = measures(s, cfg, now / 1000);

    switch (event) {
      case "UserPromptSubmit": {
        const o = over(ms);
        if (o.length) {
          s.stopped = { at: now, reason: o.map((m) => m.key).join(",") };
          const file = cfg.savePoints && savepointDue(s) ? writeSavepoint(s, cfg, now) : s.savepoint?.path;
          out = { decision: "block", reason: stopForUser(o, file) };
          return;
        }
        recordPrompt(s, input.prompt);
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
        if (input.tool_name) {
          const why = beforeCall(guardFor(s, input.agent_id), cfg, input.tool_name, input.tool_input, fileStat);
          if (why) {
            out = { hookSpecificOutput: { hookEventName: event, permissionDecision: "deny", permissionDecisionReason: why } };
            return;
          }
        }
        if (!input.agent_id) s.steps++;  // a subagent's steps are its own; its tokens count when it ends
        return;
      }
      case "PostToolUse": {
        if (!input.tool_name) return;
        const g = guardFor(s, input.agent_id);
        afterCall(g, input.tool_name, input.tool_input, input.tool_response, fileStat, s.steps);
        recordTool(s, input.tool_name, input.tool_input, true);
        const resp = input.tool_response;
        if (input.tool_name === "Bash" && resp && typeof resp === "object") {
          const t = trimBash(resp as BashOutput, cfg, saver(input), CLAUDE_OUTPUT_LIMIT);
          if (t) {
            g.caught.trims++;
            g.caught.trimmedChars += t.cutChars;
            out = { hookSpecificOutput: { hookEventName: event, updatedToolOutput: t.output } };
          }
          return;
        }
        const size = cfg.bigOutput.noteChars === null ? 0 : JSON.stringify(resp ?? null).length;
        if (cfg.bigOutput.noteChars !== null && size > cfg.bigOutput.noteChars && !g.noted.includes(input.tool_name)) {
          g.noted.push(input.tool_name);
          out = context(event, bigNote(input.tool_name, size));
        }
        return;
      }
      case "PostToolUseFailure": {
        if (input.tool_name && !input.is_interrupt) {
          afterFailure(guardFor(s, input.agent_id), input.tool_name, input.tool_input, input.error ?? "");
          recordTool(s, input.tool_name, input.tool_input, false, input.error);
        }
        return;
      }
      case "PostCompact": {
        for (const g of Object.values(s.guards ?? {})) afterCompact(g);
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
      case "Stop": {
        recordMessage(s, input.last_assistant_message);
        // the agent has written its summary: now the save point has everything
        if (cfg.savePoints && savepointDue(s)) writeSavepoint(s, cfg, now);
        return;
      }
      case "SessionStart": {
        if (!cfg.savePoints || !input.cwd || (input.source !== "startup" && input.source !== "clear")) return;
        const file = latestSavepoint(input.cwd, input.session_id!, now);
        if (!file) return;
        markOffered(file);
        out = {
          systemMessage: `agentbudgie: offered the last save point to the agent (${file})`,
          hookSpecificOutput: { hookEventName: event, additionalContext: offerText(file, input.cwd) },
        };
        return;
      }
      default:
        return;  // others: state is created and time counted, nothing to say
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
