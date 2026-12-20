// The rule engine, shared by every agent. An adapter (src/agents/*) turns its agent's hook input into
// one of these events, with tool names and inputs in Claude Code's terms (Bash, Read, Edit, Write),
// and turns the answer back into what its agent expects.
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { home, loadConfig, type Config } from "./config.js";
import { bigNote, trimBash, type BashOutput } from "./rules/bigoutput.js";
import { dueWarning, measures, over, stopForAgent, stopForUser, warningForAgent } from "./rules/budget.js";
import { afterCall, afterCompact, afterFailure, beforeCall, freshGuard, type GuardState, type Stat } from "./rules/guard.js";
import { latestSavepoint, markOffered, offerText, recordMessage, recordPrompt, recordTool, savepointDue, writeSavepoint } from "./savepoint.js";
import { safeId, updateState, type SessionState, type Tokens } from "./state.js";

const HARD_STOP_AFTER_DENIALS = 3;
const MAX_GUARDS = 50;

export type Event =
  | { kind: "start"; fresh: boolean }                      // fresh: a new session, not a resume
  | { kind: "prompt"; text?: string }
  | { kind: "beforeTool"; tool: string; input: unknown; agentId?: string }
  | { kind: "afterTool"; tool: string; input: unknown; response: unknown; agentId?: string;
      bash?: BashOutput; saveId?: string; saveDir?: string; outputLimit?: number }
  | { kind: "toolFailed"; tool: string; input: unknown; error: string; agentId?: string }
  | { kind: "compact" }
  | { kind: "batchEnd" }                                    // after the tool calls of one model reply
  | { kind: "turnEnd"; lastMessage?: string }
  | { kind: "subagentDone"; agentId: string; tokens: Tokens }
  | { kind: "touch" };                                      // nothing to do: keep the session and its time up to date

export interface Answer {
  deny?: string;           // refuse this tool call, with the reason the agent sees
  holdPrompt?: string;     // hold the user's prompt back, with the reason the user sees
  stopLoop?: string;       // stop the agent's loop outright
  context?: string;        // a note for the agent
  bash?: BashOutput;       // replace the Bash output the agent sees
  userMessage?: string;    // a note for the user
}

export interface Session {
  id: string;
  agent: string;
  cwd?: string;
  /** Bring the session's token counts up to date (each agent records them its own way). */
  usage?: (s: SessionState) => void;
}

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

/** Save a full output where the agent can read it: the given folder, else ~/.agentbudgie/outputs. */
function saver(session: string, dir: string | undefined, id: string | undefined): (full: string) => string | undefined {
  return (full) => {
    try {
      const d = dir || join(home(), "outputs", safeId(session));
      mkdirSync(d, { recursive: true });
      const file = join(d, `agentbudgie-output-${safeId(id ?? String(Date.now()))}.txt`);
      writeFileSync(file, full);
      return file;
    } catch {
      return undefined;
    }
  };
}

function merge(a: Answer | undefined, b: Answer | undefined): Answer | undefined {
  if (!a) return b;
  if (!b) return a;
  const out: Answer = { ...a, ...b };
  if (a.context && b.context) out.context = `${a.context}\n\n${b.context}`;
  return out;
}

/** Handle one event: update the session's state and say what to answer. Never throws on odd input. */
export function handle(session: Session, ev: Event, now = Date.now(), cfgIn?: Config): Answer | undefined {
  const cfg = cfgIn ?? loadConfig(session.cwd);
  if (!cfg.enabled) return undefined;
  let out: Answer | undefined;
  updateState(session.id, session.agent, (s) => {
    if (session.cwd) {
      s.cwd = session.cwd;
      s.projectDir ??= session.cwd;
    }
    session.usage?.(s);
    out = step(s, session, ev, cfg, now);
  }, now);
  return out;
}

function step(s: SessionState, session: Session, ev: Event, cfg: Config, now: number): Answer | undefined {
  if (ev.kind !== "beforeTool") s.deniedRound = false;  // anything else ends a round of tool calls
  const ms = measures(s, cfg, now / 1000);
  const o = over(ms);
  // keep the time of the first stop: a stop that goes on is the same stop (its save point stays current)
  const stop = () => {
    s.stopped = { at: s.stopped?.at ?? now, reason: o.map((m) => m.key).join(",") };
  };

  switch (ev.kind) {
    case "prompt": {
      if (o.length) {
        stop();
        const file = cfg.savePoints && savepointDue(s) ? writeSavepoint(s, cfg, now) : s.savepoint?.path;
        return { holdPrompt: stopForUser(o, file) };
      }
      recordPrompt(s, ev.text);
      s.turns++;
      const w = dueWarning(s, cfg, ms);
      return w ? { context: warningForAgent(w.level, w.m) } : undefined;
    }
    case "beforeTool": {
      if (o.length) {
        stop();
        // tool calls asked for together (one model reply) count as one try: the agent only
        // sees the refusals after the round
        if (!s.deniedRound) s.denied = (s.denied ?? 0) + 1;
        s.deniedRound = true;
        return { deny: stopForAgent(o) };
      }
      const why = ev.tool ? beforeCall(guardFor(s, ev.agentId), cfg, ev.tool, ev.input, fileStat) : undefined;
      if (why) return { deny: why };
      if (!ev.agentId) s.steps++;  // a subagent's steps are its own; its tokens count when it ends
      return undefined;
    }
    case "afterTool": {
      const g = guardFor(s, ev.agentId);
      afterCall(g, ev.tool, ev.input, ev.response, fileStat, s.steps);
      recordTool(s, ev.tool, ev.input, true);
      if (ev.bash) {
        const t = trimBash(ev.bash, cfg, saver(s.id, ev.saveDir, ev.saveId), ev.outputLimit);
        if (!t) return undefined;
        g.caught.trims++;
        g.caught.trimmedChars += t.cutChars;
        return { bash: t.output };
      }
      if (cfg.bigOutput.noteChars === null || g.noted.includes(ev.tool)) return undefined;
      const json = JSON.stringify(ev.response ?? null);
      // an image comes as base64 but costs the agent far fewer tokens than its characters: no note
      if (json.length <= cfg.bigOutput.noteChars || json.includes('"base64"')) return undefined;
      const size = json.length;
      g.noted.push(ev.tool);
      return { context: bigNote(ev.tool, size) };
    }
    case "toolFailed": {
      afterFailure(guardFor(s, ev.agentId), ev.tool, ev.input, ev.error);
      recordTool(s, ev.tool, ev.input, false, ev.error);
      return undefined;
    }
    case "compact": {
      for (const g of Object.values(s.guards ?? {})) afterCompact(g);
      return undefined;
    }
    case "subagentDone": {
      if (s.subagents?.includes(ev.agentId)) return undefined;
      for (const k of Object.keys(s.tokens) as (keyof Tokens)[]) s.tokens[k] += ev.tokens[k];
      s.subagents = [...(s.subagents ?? []), ev.agentId].slice(-500);
      return undefined;
    }
    case "batchEnd": {
      if (o.length) {
        stop();
        // Let the agent write its summary: tools are refused from here on. Only if it keeps
        // trying tools anyway is the loop stopped outright.
        if ((s.denied ?? 0) >= HARD_STOP_AFTER_DENIALS) {
          // no turn end follows a hard stop: write the save point now, without the agent's summary
          if (cfg.savePoints && savepointDue(s)) writeSavepoint(s, cfg, now);
          return { stopLoop: stopForAgent(o) };
        }
        if (s.warned.includes(100)) return undefined;
        s.warned.push(100);
        return { context: stopForAgent(o) };
      }
      const w = dueWarning(s, cfg, ms);
      return w ? { context: warningForAgent(w.level, w.m) } : undefined;
    }
    case "turnEnd": {
      recordMessage(s, ev.lastMessage);
      // the agent has written its summary: now the save point has everything
      if (cfg.savePoints && savepointDue(s)) writeSavepoint(s, cfg, now);
      return undefined;
    }
    case "touch":
      return undefined;
    case "start": {
      if (!cfg.savePoints || !session.cwd || !ev.fresh) return undefined;
      const file = latestSavepoint(session.cwd, session.id, now);
      if (!file) return undefined;
      markOffered(file);
      return { userMessage: `agentbudgie: offered the last save point to the agent (${file})`, context: offerText(file, session.cwd) };
    }
  }
}

/** For agents with no "after a batch of tool calls" hook: an event, then the end-of-batch checks. */
export function handleThenBatch(session: Session, ev: Event, now = Date.now()): Answer | undefined {
  const cfg = loadConfig(session.cwd);
  return merge(handle(session, ev, now, cfg), handle({ ...session, usage: undefined }, { kind: "batchEnd" }, now, cfg));
}
