// The canary: a few small tasks of your own, re-run on demand to confirm what the logs suggest.
//
// Off by default: it runs your agent, which uses your tokens or quota. Nothing runs until you add a
// task and call `vitals canary run --yes`.
//
// A task is a snapshot of a small folder, a prompt and a check command (exit 0 = passed), kept under
// ~/.vitals/canary/. A run copies the snapshot to a throwaway folder named vitals-canary-*, runs the
// agent there with the prompt, runs the check, reads the agent's own log of that session for its
// fingerprint and signals, writes one line to runs.jsonl and deletes the folder. The prompt and the
// snapshot never leave ~/.vitals; runs.jsonl and the card hold numbers and fingerprints only.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
         rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CANARY_PREFIX, READERS, scanAgent, type ScanOptions } from "./scan.js";
import { AGENT_LABELS, type Agent, type Counts, type Fingerprint } from "./record.js";
import type { SignalCounts } from "./signals.js";

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_FILES = 2000;
const SKIP = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next", "target"]);

export interface Task { name: string; prompt: string; check: string; added: string }

export interface Run extends Partial<Fingerprint> {
  at: string; task: string; agent: Agent; passed: boolean; seconds: number;
  agentExit: number | null; counts?: Counts; signals?: SignalCounts;
}

/**
 * The command that runs each agent on one prompt, without asking anything. {prompt} is replaced.
 * The defaults let the agent edit files in the throwaway folder; whether it may also run commands is
 * each agent's own setting. Change them in ~/.agentbudgie/vitals/canary/agents.json.
 */
export const DEFAULT_COMMANDS: Partial<Record<Agent, string[]>> = {
  "claude-code": ["claude", "-p", "{prompt}", "--permission-mode", "acceptEdits"],
  codex: ["codex", "exec", "--full-auto", "{prompt}"],
  "gemini-cli": ["gemini", "-p", "{prompt}", "--approval-mode", "auto_edit"],
};

export function canaryDir(home: string): string {
  return join(home, "canary");
}

export function loadTasks(home: string): Task[] {
  try { return JSON.parse(readFileSync(join(canaryDir(home), "tasks.json"), "utf8")) as Task[]; } catch { return []; }
}

function saveTasks(home: string, tasks: Task[]): void {
  mkdirSync(canaryDir(home), { recursive: true });
  writeFileSync(join(canaryDir(home), "tasks.json"), JSON.stringify(tasks, null, 1));
}

function snapshotDir(home: string, name: string): string {
  return join(canaryDir(home), "tasks", name);
}

/** Size and file count of a folder, leaving out what's skipped. Throws past the limits. */
function measure(dir: string): { bytes: number; files: number } {
  let bytes = 0, files = 0;
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const p = join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        bytes += lstatSync(p).size; files++;
        if (bytes > MAX_BYTES || files > MAX_FILES) throw new Error(`the folder is too big for a canary task (over ${MAX_BYTES / 1048576} MB or ${MAX_FILES} files, not counting ${[...SKIP].join(", ")})`);
      }
    }
  };
  walk(dir);
  return { bytes, files };
}

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function addTask(home: string, name: string, dir: string, prompt: string, check: string): Task {
  if (!NAME.test(name)) throw new Error("a task name is lowercase letters, digits and dashes, like fix-cart-total");
  if (!prompt.trim()) throw new Error("--prompt is needed: what to ask the agent");
  if (!check.trim()) throw new Error("--check is needed: a command that exits 0 when the task is done right, like \"npm test\"");
  const src = resolve(dir);
  if (!existsSync(src) || !lstatSync(src).isDirectory()) throw new Error(`no folder at ${dir}`);
  const tasks = loadTasks(home);
  if (tasks.some((t) => t.name === name)) throw new Error(`there is already a task called ${name}`);
  measure(src);
  const snap = snapshotDir(home, name);
  rmSync(snap, { recursive: true, force: true });
  cpSync(src, snap, { recursive: true, filter: (p) => p === src || !SKIP.has(p.split(/[\\/]/).pop()!) });
  const t: Task = { name, prompt, check, added: new Date().toISOString() };
  saveTasks(home, [...tasks, t]);
  return t;
}

export function removeTask(home: string, name: string): boolean {
  const tasks = loadTasks(home);
  if (!tasks.some((t) => t.name === name)) return false;
  saveTasks(home, tasks.filter((t) => t.name !== name));
  rmSync(snapshotDir(home, name), { recursive: true, force: true });
  return true;
}

export function loadRuns(home: string): Run[] {
  let text = "";
  try { text = readFileSync(join(canaryDir(home), "runs.jsonl"), "utf8"); } catch { return []; }
  return text.split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as Run]; } catch { return []; } });
}

function agentCommands(home: string): Partial<Record<Agent, string[]>> {
  try {
    const own = JSON.parse(readFileSync(join(canaryDir(home), "agents.json"), "utf8")) as Partial<Record<Agent, string[]>>;
    return { ...DEFAULT_COMMANDS, ...own };
  } catch {
    return DEFAULT_COMMANDS;
  }
}

export function commandFor(home: string, agent: Agent): string[] | undefined {
  return agentCommands(home)[agent];
}

const hashOf = (p: string) => createHash("sha1").update(p).digest("hex").slice(0, 8);

export interface RunOptions {
  agent: Agent;
  tasks?: string[];             // by name; all by default
  times?: number;               // runs per task
  agentTimeoutMs?: number;
  checkTimeoutMs?: number;
  scan?: ScanOptions;           // where the agent's logs are read from (tests)
  onRun?: (r: Run) => void;
}

/** Runs the tasks. The caller has already asked for the user's yes. */
export function runCanary(home: string, o: RunOptions): Run[] {
  const command = commandFor(home, o.agent);
  if (!command) throw new Error(`there's no command to run ${AGENT_LABELS[o.agent]} without asking: add one in ${join(canaryDir(home), "agents.json")}`);
  const all = loadTasks(home);
  const tasks = o.tasks?.length ? all.filter((t) => o.tasks!.includes(t.name)) : all;
  if (!tasks.length) throw new Error("no canary tasks yet: add one with budgie vitals canary add");
  const reader = READERS.find((r) => r.agent === o.agent)!;
  const runs: Run[] = [];
  for (const t of tasks) {
    for (let i = 0; i < (o.times ?? 1); i++) {
      const dir = mkdtempSync(join(tmpdir(), `${CANARY_PREFIX}${t.name}-`));
      try {
        cpSync(snapshotDir(home, t.name), dir, { recursive: true });
        const started = Date.now();
        const [cmd, ...args] = command.map((a) => a.replace("{prompt}", t.prompt));
        const ran = spawnSync(cmd, args, { cwd: dir, stdio: "ignore", timeout: o.agentTimeoutMs ?? 15 * 60_000, windowsHide: true });
        const seconds = Math.round((Date.now() - started) / 100) / 10;
        const check = spawnSync(t.check, { cwd: dir, shell: true, stdio: "ignore", timeout: o.checkTimeoutMs ?? 5 * 60_000, windowsHide: true });
        const run: Run = { at: new Date(started).toISOString(), task: t.name, agent: o.agent, passed: check.status === 0, seconds,
                           agentExit: ran.status };
        // The agent's own log of this session: the one that ran in this folder.
        const ids = new Set([hashOf(dir), hashOf(realpathSync(dir))]);
        const rec = scanAgent(reader, { ...o.scan, sinceMs: started - 60_000 }).records.find((r) => ids.has(r.projectId));
        if (rec) Object.assign(run, { ...rec.fingerprint, counts: rec.counts, signals: rec.signals });
        mkdirSync(canaryDir(home), { recursive: true });
        appendFileSync(join(canaryDir(home), "runs.jsonl"), JSON.stringify(run) + "\n");
        runs.push(run);
        o.onRun?.(run);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }
  return runs;
}

/** Passed and total runs per agent and model in [from, to] and before it (local days, as the card uses). */
export function canaryTotals(runs: Run[], name: string, from: string, to: string, baseFrom?: string):
    { passed: number; runs: number; basePassed: number; baseRuns: number } {
  const t = { passed: 0, runs: 0, basePassed: 0, baseRuns: 0 };
  for (const r of runs) {
    if (`${AGENT_LABELS[r.agent]} ${r.model ?? "unknown"}` !== name) continue;
    const d = new Date(r.at);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (day >= from && day <= to) { t.runs++; if (r.passed) t.passed++; }
    else if (day < from && (!baseFrom || day >= baseFrom)) { t.baseRuns++; if (r.passed) t.basePassed++; }
  }
  return t;
}
