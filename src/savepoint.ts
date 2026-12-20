// Save points: when a budget stops a session, a short note in the project says what was asked, what
// changed and where it stopped, so a new session can carry on without the user explaining it again.
// What goes in is recorded as the session runs (state.log); the note is written once per stop.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { home, type Config } from "./config.js";
import { fmt, measures, over } from "./rules/budget.js";
import type { SessionState } from "./state.js";
import { weighted } from "./usage.js";

export const FOLDER = ".agentbudgie";
const PROMPT_CHARS = 1_500;
const COMMAND_CHARS = 300;
const MESSAGE_CHARS = 3_000;
const KEEP_PROMPTS = 5;     // the first prompt, and the latest few
const KEEP_COMMANDS = 15;
const KEEP_FILES = 200;
const OFFER_DAYS = 7;
const MAX_OFFERED = 200;

export interface SessionLog {
  firstPrompt?: string;
  prompts: string[];                     // latest last, not counting the first
  files: Record<string, number>;         // file path: times changed
  commands: { cmd: string; ok: boolean; error?: string }[];
  lastMessage?: string;                  // the agent's last reply
}

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

function clip(text: string, max: number): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max)} [...]` : t;
}

function log(s: SessionState): SessionLog {
  return (s.log ??= { prompts: [], files: {}, commands: [] });
}

export function recordPrompt(s: SessionState, prompt: unknown): void {
  if (typeof prompt !== "string" || !prompt.trim()) return;
  const l = log(s);
  const p = clip(prompt, PROMPT_CHARS);
  if (l.firstPrompt === undefined) l.firstPrompt = p;
  else l.prompts = [...l.prompts, p].slice(-KEEP_PROMPTS);
}

export function recordTool(s: SessionState, tool: string, input: unknown, ok: boolean, error?: string): void {
  if (!input || typeof input !== "object") return;
  const i = input as Record<string, unknown>;
  const l = log(s);
  if (ok && EDIT_TOOLS.has(tool)) {
    // one path, or several (a Codex apply_patch can change many files)
    const paths = Array.isArray(i.file_paths) ? i.file_paths.filter((p): p is string => typeof p === "string")
      : typeof i.file_path === "string" ? [i.file_path] : typeof i.notebook_path === "string" ? [i.notebook_path] : [];
    if (!paths.length) return;
    for (const path of paths) l.files[path] = (l.files[path] ?? 0) + 1;
    const keys = Object.keys(l.files);
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_FILES))) delete l.files[k];
  } else if (tool === "Bash" && typeof i.command === "string") {
    const entry: SessionLog["commands"][number] = { cmd: clip(i.command.replace(/\s+/g, " "), COMMAND_CHARS), ok };
    if (!ok && error) entry.error = clip(error.split("\n").slice(0, 3).join(" "), 200);
    l.commands = [...l.commands, entry].slice(-KEEP_COMMANDS);
  }
}

export function recordMessage(s: SessionState, message: unknown): void {
  if (typeof message === "string" && message.trim()) log(s).lastMessage = clip(message, MESSAGE_CHARS);
}

// ---------- writing

function quote(text: string): string {
  return text.split("\n").map((l) => `> ${l}`).join("\n");
}

function shown(path: string, root: string): string {
  const r = relative(root, path);
  return r && !r.startsWith("..") && !isAbsolute(r) ? r : path;
}

function git(root: string): string | undefined {
  try {
    const r = spawnSync("git", ["status", "--porcelain=v1", "--branch"], { cwd: root, timeout: 2_000, encoding: "utf8" });
    if (r.status !== 0 || typeof r.stdout !== "string") return undefined;
    const lines = r.stdout.trimEnd().split("\n");
    const branch = (lines.shift() ?? "").replace(/^## /, "");
    const changed = lines.filter(Boolean);
    const shownLines = changed.slice(0, 30);
    const more = changed.length > shownLines.length ? `\n... and ${changed.length - shownLines.length} more` : "";
    return `Branch: ${branch}\n` + (changed.length
      ? `Not committed (${changed.length}):\n\n\`\`\`\n${shownLines.join("\n")}${more}\n\`\`\``
      : "Nothing uncommitted.");
  } catch {
    return undefined;
  }
}

function stamp(now: number): string {
  const d = new Date(now);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** The save point's text. */
export function render(s: SessionState, cfg: Config, root: string, now: number, why?: string): string {
  const l = s.log ?? { prompts: [], files: {}, commands: [] };
  const ms = measures(s, cfg, now / 1000);
  const stop = why ?? (over(ms).map((m) => m.text).join("; ") || "written by hand");
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const minutes = Math.round(s.activeMs / 60_000);
  const used = [`${fmt(weighted(s.tokens, cfg.weights))} tokens`, plural(s.turns, "prompt"), plural(s.steps, "tool call"),
    minutes ? plural(minutes, "active minute") : "under a minute"].join(" · ");
  const out: string[] = [
    "# agentbudgie save point",
    "",
    `Stopped: ${new Date(now).toLocaleString()} (${stop})`,
    `Session: ${s.id} (${({ claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI", antigravity: "Antigravity CLI" } as Record<string, string>)[s.agent] ?? s.agent})`,
    `Used: ${used}`,
    "",
    "## What was asked",
    "",
  ];
  if (l.firstPrompt) out.push("First prompt:", "", quote(l.firstPrompt), "");
  if (l.prompts.length) {
    out.push(`Later prompts${l.prompts.length > 1 ? " (latest last)" : ""}:`, "");
    for (const p of l.prompts) out.push(quote(p), "");
  }
  if (!l.firstPrompt) out.push("(no prompts recorded)", "");

  out.push("## Where it stopped", "");
  out.push(l.lastMessage ? `The agent's last message:\n\n${quote(l.lastMessage)}` : "(the agent's last message wasn't recorded)", "");

  out.push("## Files changed", "");
  const files = Object.entries(l.files);
  if (files.length) for (const [f, n] of files) out.push(`- ${shown(f, root)}${n > 1 ? ` (${n} times)` : ""}`);
  else out.push("(none through the agent's edit tools; Bash commands may have changed files)");
  out.push("");

  out.push(`## Last commands${l.commands.length ? " (latest last)" : ""}`, "");
  if (l.commands.length) {
    for (const c of l.commands) out.push(`- ${c.ok ? "ok    " : "FAILED"} \`${c.cmd.replace(/`/g, "'")}\`${c.error ? `: ${c.error}` : ""}`);
  } else out.push("(none)");
  out.push("");

  const g = git(root);
  if (g) out.push("## Git", "", g, "");

  out.push("## To carry on", "");
  out.push(`- In a new session: "Read ${FOLDER}/savepoint-....md and carry on from where it stopped." (agentbudgie also offers the latest one to the next new session in this project.)`);
  out.push(`- Or keep this session going on purpose: \`budgie extend\` with an amount, like \`budgie extend 200k\`.`);
  out.push("");
  return out.join("\n");
}

/** Write a save point in the project. Returns its path, or undefined if it couldn't be written. */
export function writeSavepoint(s: SessionState, cfg: Config, now: number, why?: string): string | undefined {
  const root = s.projectDir ?? s.cwd;
  if (!root) return undefined;
  try {
    const dir = join(root, FOLDER);
    mkdirSync(dir, { recursive: true });
    // never committed: save points can hold prompts and paths
    if (!existsSync(join(dir, ".gitignore"))) writeFileSync(join(dir, ".gitignore"), "# written by agentbudgie\n*\n");
    const file = join(dir, `savepoint-${stamp(now)}.md`);
    writeFileSync(file, render(s, cfg, root, now, why));
    s.savepoint = { at: now, path: file };
    return file;
  } catch {
    return undefined;
  }
}

/** A save point is due when the session is stopped and none was written since. */
export function savepointDue(s: SessionState): boolean {
  return !!s.stopped && (!s.savepoint || s.savepoint.at < s.stopped.at);
}

// ---------- offering the latest one to the next session

function offeredFile(): string {
  return join(home(), "offered.json");
}

function offered(): string[] {
  try {
    const v = JSON.parse(readFileSync(offeredFile(), "utf8"));
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** The newest save point in the project that is recent, from another session and not offered yet. */
export function latestSavepoint(root: string, sessionId: string, now: number): string | undefined {
  let names: string[];
  try {
    names = readdirSync(join(root, FOLDER)).filter((n) => /^savepoint-.*\.md$/.test(n)).sort();
  } catch {
    return undefined;
  }
  const done = new Set(offered());
  for (const name of names.reverse()) {
    const file = join(root, FOLDER, name);
    if (done.has(file)) return undefined;  // the newest was already offered: don't go back to older ones
    try {
      if (now - statSync(file).mtimeMs > OFFER_DAYS * 86_400_000) return undefined;
      if (readFileSync(file, "utf8").includes(`Session: ${sessionId} `)) continue;
    } catch {
      continue;
    }
    return file;
  }
  return undefined;
}

export function markOffered(file: string): void {
  try {
    mkdirSync(home(), { recursive: true });
    writeFileSync(offeredFile(), JSON.stringify([...offered().filter((f) => f !== file), file].slice(-MAX_OFFERED)));
  } catch {
    // not offering twice is nice to have, not needed
  }
}

export function offerText(file: string, root: string): string {
  return `agentbudgie: an earlier session in this project was stopped by its budget before the work was done. ` +
    `Its save point is at ${shown(file, root)}: what was asked, the files changed, the last commands and where it stopped. ` +
    `If the user's request carries on that work, read the save point first instead of starting over. If it's unrelated, ignore it.`;
}
