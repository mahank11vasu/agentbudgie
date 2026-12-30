// `budgie replay`: play recorded Claude Code sessions through the loop, re-read and big output rules,
// and report what they would have caught. Used to check the rules on real work before trusting them.
//
// It's an estimate that leans towards letting things through: the recording can't tell us a file's
// size and modified time at the moment it was read, so a file counts as changed after an Edit/Write
// to it or after any Bash command (scripts often rewrite files without naming them), counted from the moment
// the call is issued (the calls of one reply run in order). The live hooks
// check the real size and modified time instead.
import { createReadStream, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { CLAUDE_OUTPUT_LIMIT } from "./agents/claude.js";
import type { Config } from "./config.js";
import { trimBash, type BashOutput } from "./rules/bigoutput.js";
import { afterCall, afterCompact, afterFailure, beforeCall, freshGuard, preview, type GuardState } from "./rules/guard.js";

export interface Example { kind: "loop" | "failure" | "reread"; file: string; at?: string; call: string }

export interface ReplayResult {
  files: number;
  calls: number;
  loops: number;
  failures: number;
  rereads: number;
  rereadChars: number;   // size of the results the refused re-reads would have returned
  rereadFiles: Record<string, { count: number; chars: number }>;  // the same, per file
  trims: number;
  trimmedChars: number;
  examples: Example[];
}

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export function emptyResult(): ReplayResult {
  return { files: 0, calls: 0, loops: 0, failures: 0, rereads: 0, rereadChars: 0, rereadFiles: {}, trims: 0, trimmedChars: 0, examples: [] };
}

const IMAGE_CHARS = 6_400;  // an image costs roughly 1,600 tokens; counted as this many characters

/** About how much context a result takes, in characters. */
function sizeOf(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce((n: number, c) => n + (c && typeof c === "object" && (c as { type?: unknown }).type === "image"
    ? IMAGE_CHARS : textOf([c]).length), 0);
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text) : "")).join("");
  return "";
}

/** A session file entry, as far as the rules need it. */
export interface Entry {
  type?: string; subtype?: string; isSidechain?: boolean; timestamp?: string; agentId?: string;
  message?: { content?: unknown }; toolUseResult?: unknown;
}

/** True for the lines a replay needs: cheap, before parsing. */
export function replayWants(line: string): boolean {
  return line.includes('"tool_use"') || line.includes('"tool_result"') || line.includes("compact_boundary");
}

/** A function that plays one parsed entry at a time of one session file through the rules. */
export function replayer(path: string, cfg: Config, r: ReplayResult, maxExamples: number,
                         only?: Example["kind"]): (e: Entry) => void {
  const guards: Record<string, GuardState> = {};
  const pending = new Map<string, { name: string; input: unknown; agent: string }>();
  const version = new Map<string, number>();
  const lastReadSize = new Map<string, number>();
  let epoch = 0;
  let step = 0;
  const stat = (p: string) => ({ size: 0, mtimeMs: epoch * 1e6 + (version.get(p) ?? 0) });
  const guard = (agent: string) => (guards[agent] ??= freshGuard());
  r.files++;

  return (e: Entry) => {
    const agent = e.isSidechain ? `side:${e.agentId ?? ""}` : "main";
    if (e.type === "system" && e.subtype === "compact_boundary") {
      for (const g of Object.values(guards)) afterCompact(g);
      return;
    }
    const blocks = Array.isArray(e.message?.content) ? (e.message!.content as Record<string, unknown>[]) : [];
    for (const b of blocks) {
      if (e.type === "assistant" && b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string") {
        if (pending.has(b.id)) continue;  // the same block written twice
        r.calls++;
        step++;
        const t = e.timestamp ? Date.parse(e.timestamp) : Date.now();
        const why = beforeCall(guard(agent), cfg, b.name, b.input, stat, Number.isNaN(t) ? Date.now() : t);
        if (why) {
          const kind: Example["kind"] = why.includes("failed") ? "failure" : why.includes("already read") ? "reread" : "loop";
          if (kind === "loop") r.loops++;
          else if (kind === "failure") r.failures++;
          else {
            r.rereads++;
            const chars = lastReadSize.get(JSON.stringify(b.input)) ?? 0;
            r.rereadChars += chars;
            const fp = (b.input as { file_path?: unknown } | undefined)?.file_path;
            if (typeof fp === "string") {
              const f = (r.rereadFiles[fp] ??= { count: 0, chars: 0 });
              f.count++;
              f.chars += chars;
            }
          }
          if (r.examples.length < maxExamples && (!only || only === kind)) r.examples.push({ kind, file: path, at: e.timestamp, call: preview(b.name, b.input) });
        }
        pending.set(b.id, { name: b.name, input: b.input, agent });
        // the calls of one reply run in order: a command or an edit issued here has changed things before a
        // later call of the same reply runs, even though its result is only recorded after the whole reply
        const issued = (b.input ?? {}) as Record<string, unknown>;
        const changes = issued.file_path ?? issued.notebook_path;
        if (EDIT_TOOLS.has(b.name) && typeof changes === "string") version.set(changes, (version.get(changes) ?? 0) + 1);
        if (b.name === "Bash") epoch++;
      }
      if (e.type === "user" && b.type === "tool_result" && typeof b.tool_use_id === "string") {
        const call = pending.get(b.tool_use_id);
        if (!call) continue;
        pending.delete(b.tool_use_id);
        const g = guard(call.agent);
        const text = textOf(b.content);
        const parsed = e.timestamp ? Date.parse(e.timestamp) : NaN;
        const now = Number.isNaN(parsed) ? Date.now() : parsed;
        if (b.is_error === true) {
          afterFailure(g, call.name, call.input, text, now);
        } else {
          const response = e.toolUseResult ?? text;
          afterCall(g, call.name, call.input, response, stat, step, now);
          if (call.name === "Read") lastReadSize.set(JSON.stringify(call.input), sizeOf(b.content));
          if (call.name === "Bash" && response && typeof response === "object") {
            const cmd = (call.input as { command?: unknown } | undefined)?.command;
            const t = trimBash(response as BashOutput, cfg, () => "(saved file)", CLAUDE_OUTPUT_LIMIT,
              { command: typeof cmd === "string" ? cmd : undefined });
            if (t) {
              r.trims++;
              r.trimmedChars += t.cutChars;
            }
          }
        }
        // what this call may have changed on disk
        const input = (call.input ?? {}) as Record<string, unknown>;
        const target = input.file_path ?? input.notebook_path;
        if (EDIT_TOOLS.has(call.name) && typeof target === "string") version.set(target, (version.get(target) ?? 0) + 1);
        if (call.name === "Bash") epoch++;
      }
    }
  };
}

export async function replayFile(path: string, cfg: Config, r: ReplayResult, maxExamples: number,
                                 only?: Example["kind"], since?: number): Promise<void> {
  const feed = replayer(path, cfg, r, maxExamples, only);
  const lines = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!replayWants(line)) continue;
    let e: Entry;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (since && e.timestamp && Date.parse(e.timestamp) < since) continue;  // before the window
    feed(e);
  }
}

/** Claude Code session files changed in the last `days` days (subagent files included). */
export function recentSessionFiles(days: number): string[] {
  const root = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
  const since = Date.now() - days * 86_400_000;
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const p = join(dir, n);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (n.endsWith(".jsonl") && st.mtimeMs >= since) out.push(p);
    }
  };
  walk(root, 0);
  return out;
}
