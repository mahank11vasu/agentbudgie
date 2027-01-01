// Reader for Antigravity CLI session logs: ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/
// transcript_full.jsonl (transcript.jsonl when the full one is missing).
//
// What the log looks like (checked against the real logs on one machine, December 2026):
// - One step per line: {step_index, source, type, status, created_at, ...}.
// - USER_INPUT (source USER_EXPLICIT): the prompt, inside <USER_REQUEST>...</USER_REQUEST>, followed
//   by metadata Antigravity adds (the time, setting changes).
// - PLANNER_RESPONSE: one model reply. model (the effort is the end of its name, as in
//   "<model>-low"), input_tokens (without the cached part), cache_read_tokens, output_tokens,
//   content (the agent's text) and tool_calls [{name, args}].
// - GENERIC: the result of a tool call, in the order the calls were made. status ERROR when the call
//   failed; exit_code for commands.
// - SYSTEM_MESSAGE: written by Antigravity; skipped.
// - Not in the log: the CLI version, the folder the session ran in, interrupts.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { call, fingerprint, line, newState, num, prompt, reply, replyText, result, resume, type SessionFile,
         type SessionState } from "../builder.js";
import { readLines } from "../lines.js";
import type { Call } from "../signals.js";
import type { Reader } from "./reader.js";

export const ANTIGRAVITY_READER_VERSION = 1;

export function antigravityHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.ANTIGRAVITY_CLI_HOME || join(homedir(), ".gemini", "antigravity-cli");
}

export function findAntigravityFiles(home: string): SessionFile[] {
  const brain = join(home, "brain");
  if (!existsSync(brain)) return [];
  const out: SessionFile[] = [];
  for (const e of readdirSync(brain, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const logs = join(brain, e.name, ".system_generated", "logs");
    for (const name of ["transcript_full.jsonl", "transcript.jsonl"]) {
      const file = join(logs, name);
      if (existsSync(file)) { out.push({ file, id: e.name, kind: "main" }); break; }
    }
  }
  return out;
}

export function newAntigravityState(f: SessionFile): SessionState {
  return newState(f, "antigravity-cli", ANTIGRAVITY_READER_VERSION);
}

/** Read whole each time it changes: steps are small, and this is safe if a step is ever rewritten. */
export function readAntigravity(s: SessionState, from: number): number {
  resume(s);
  return readLines(s.file, from, (l) => takeAntigravityLine(s, l));
}

const EFFORT = /-(minimal|low|medium|high|xhigh|max)$/i;
const REQUEST = /<USER_REQUEST>([\s\S]*?)(<\/USER_REQUEST>|$)/;

interface Step {
  step_index?: number; source?: string; type?: string; status?: string; created_at?: string; content?: unknown;
  model?: string; input_tokens?: unknown; cache_read_tokens?: unknown; output_tokens?: unknown; exit_code?: unknown;
  tool_calls?: Array<{ name?: unknown; args?: Record<string, unknown> }>;
}

export function takeAntigravityLine(s: SessionState, text: string): void {
  let o: Step;
  try { o = JSON.parse(text) as Step; } catch { return; }
  if (!o || typeof o !== "object") return;
  const x = s.x as { queue?: string[] };
  const content = typeof o.content === "string" ? o.content : "";
  switch (o.type) {
    case "USER_INPUT": {
      line(s, o.created_at);
      if (o.source && o.source !== "USER_EXPLICIT") return;
      const m = REQUEST.exec(content);
      const t = (m ? m[1] : content).trim();
      if (t) prompt(s, t);
      return;
    }
    case "PLANNER_RESPONSE": {
      const raw = typeof o.model === "string" ? o.model : "";
      const effort = EFFORT.exec(raw);
      fingerprint(s, effort ? raw.slice(0, effort.index) : raw, undefined, effort ? effort[1].toLowerCase() : undefined);
      line(s, o.created_at);
      reply(s, `step${o.step_index ?? ""}`, { input: num(o.input_tokens), output: num(o.output_tokens),
                                              cacheRead: num(o.cache_read_tokens), cacheWrite: 0 });
      if (content) replyText(s, content);
      x.queue ??= [];
      (o.tool_calls ?? []).forEach((tc, i) => {
        if (!tc || typeof tc.name !== "string") return;
        const id = `step${o.step_index ?? ""}.${i}`;
        x.queue!.push(id);
        call(s, antigravityCall(id, tc.name, tc.args ?? {}));
      });
      return;
    }
    case "GENERIC": {
      line(s, o.created_at);
      const id = x.queue?.shift();
      const code = o.exit_code;
      result(s, id, o.status === "ERROR" || (typeof code === "number" && code !== 0));
      return;
    }
    default:
      line(s, o.created_at);
  }
}

function antigravityCall(id: string, name: string, a: Record<string, unknown>): Call {
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const files = (...v: unknown[]) => v.map(str).filter((f): f is string => !!f);
  const base = { id, name, input: a };
  switch (name) {
    case "run_command": return { ...base, kind: "shell", command: str(a.CommandLine) ?? "" };
    case "read_file": case "view_file": return { ...base, kind: "read", files: files(a.Path, a.AbsolutePath) };
    case "edit_file": case "replace_file_content":
      return { ...base, kind: "edit", files: files(a.Path, a.TargetFile), edits: [{ old: str(a.Target) ?? str(a.TargetContent) ?? "", new: str(a.Replacement) ?? str(a.ReplacementContent) ?? "" }] };
    case "write_file": case "write_to_file": return { ...base, kind: "write", files: files(a.Path, a.TargetFile) };
    default: return { ...base, kind: "other" };
  }
}

export const antigravityReader: Reader = {
  agent: "antigravity-cli", label: "Antigravity CLI", version: ANTIGRAVITY_READER_VERSION,
  root: antigravityHome, find: findAntigravityFiles, newState: newAntigravityState, read: readAntigravity,
  wholeFile: () => true,
};
