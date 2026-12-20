// `budgie init` and `budgie uninstall` for Claude Code.
// init copies agentbudgie into ~/.agentbudgie/app (so hooks keep working after an `npx` run is gone),
// then adds its hooks to a Claude Code settings file. uninstall removes exactly what init added.
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { home } from "./config.js";

export const MARK = "agentbudgie";
const EVENTS: { event: string; matcher?: string }[] = [
  { event: "SessionStart" },
  { event: "UserPromptSubmit" },
  { event: "PreToolUse", matcher: "*" },
  { event: "PostToolUse", matcher: "*" },
  { event: "PostToolUseFailure", matcher: "*" },
  { event: "PostToolBatch" },
  { event: "PostCompact" },
  { event: "SubagentStop" },
  { event: "Stop" },
];
const TIMEOUT_S = 10;

interface Install {
  version: string;
  settingsFiles: string[];
  previousStatusLine?: { type?: string; command?: string; padding?: number };
}

type Settings = Record<string, unknown> & {
  hooks?: Record<string, { matcher?: string; hooks: { type: string; command: string; timeout?: number }[] }[]>;
  statusLine?: { type?: string; command?: string; padding?: number };
};

function installFile(): string {
  return join(home(), "install.json");
}

export function readInstall(): Install | undefined {
  try {
    return JSON.parse(readFileSync(installFile(), "utf8")) as Install;
  } catch {
    return undefined;
  }
}

function writeJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.agentbudgie-tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  renameSync(tmp, path);
}

export function settingsPath(project: string | undefined): string {
  if (project) return join(resolve(project), ".claude", "settings.local.json");
  const dir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  return join(dir, "settings.json");
}

function readSettings(path: string): Settings {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8");
  if (!text.trim()) return {};
  try {
    const s = JSON.parse(text);
    if (typeof s !== "object" || s === null || Array.isArray(s)) throw new Error("not an object");
    return s as Settings;
  } catch (e) {
    throw new Error(`Can't read ${path} as JSON (${(e as Error).message}). Nothing was changed.`);
  }
}

/** The folder that holds this package (the one with package.json). */
function packageRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

export function appDir(): string {
  return join(home(), "app");
}

function quote(p: string): string {
  return `"${p.replace(/(["\\$`])/g, "\\$1")}"`;
}

export function commandFor(sub: "hook" | "statusline"): string {
  // the trailing flag marks the command as ours, wherever the files live
  return `${quote(process.execPath)} ${quote(join(appDir(), "build", "src", "cli.js"))} ${sub} --${MARK}`;
}

function isOurs(command: string | undefined): boolean {
  return !!command && command.includes(`--${MARK}`);
}

/** Settings with our hooks added (any old ones of ours replaced) and, if asked, our status line. */
export function withOurs(s: Settings, statusLine: boolean): { next: Settings; previousStatusLine?: Settings["statusLine"] } {
  const next: Settings = JSON.parse(JSON.stringify(withoutOurs(s, undefined)));
  next.hooks = next.hooks ?? {};
  for (const { event, matcher } of EVENTS) {
    const group = { ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command: commandFor("hook"), timeout: TIMEOUT_S }] };
    next.hooks[event] = [...(next.hooks[event] ?? []), group];
  }
  let previousStatusLine: Settings["statusLine"];
  if (statusLine) {
    if (s.statusLine && !isOurs(s.statusLine.command)) previousStatusLine = s.statusLine;
    next.statusLine = { type: "command", command: commandFor("statusline"), ...(s.statusLine?.padding !== undefined ? { padding: s.statusLine.padding } : {}) };
  }
  return { next, previousStatusLine };
}

/** Settings with every hook of ours removed, and the user's own status line put back. */
export function withoutOurs(s: Settings, previous: Settings["statusLine"] | undefined): Settings {
  const next: Settings = JSON.parse(JSON.stringify(s));
  if (next.hooks) {
    for (const [event, groups] of Object.entries(next.hooks)) {
      const kept = groups
        .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h.command)) }))
        .filter((g) => g.hooks.length > 0);
      if (kept.length) next.hooks[event] = kept;
      else delete next.hooks[event];
    }
    if (!Object.keys(next.hooks).length) delete next.hooks;
  }
  if (next.statusLine && isOurs(next.statusLine.command)) {
    if (previous) next.statusLine = previous;
    else delete next.statusLine;
  }
  return next;
}

export interface Plan { path: string; before: Settings; after: Settings; previousStatusLine?: Settings["statusLine"] }

export function planInit(project: string | undefined, statusLine: boolean): Plan {
  const path = settingsPath(project);
  const before = readSettings(path);
  const { next, previousStatusLine } = withOurs(before, statusLine);
  return { path, before, after: next, previousStatusLine };
}

export function applyInit(plan: Plan, version: string): void {
  // 1. our own copy, so the hooks don't depend on where `npx` put the package
  rmSync(appDir(), { recursive: true, force: true });
  mkdirSync(appDir(), { recursive: true });
  cpSync(join(packageRoot(), "build", "src"), join(appDir(), "build", "src"), { recursive: true });
  copyFileSync(join(packageRoot(), "package.json"), join(appDir(), "package.json"));
  // 2. a backup of the settings file, then the change
  if (existsSync(plan.path)) copyFileSync(plan.path, `${plan.path}.agentbudgie-backup-${Date.now()}`);
  writeJson(plan.path, plan.after);
  // 3. what we did, for uninstall
  const prev = readInstall();
  writeJson(installFile(), {
    version,
    settingsFiles: [...new Set([...(prev?.settingsFiles ?? []), plan.path])],
    previousStatusLine: plan.previousStatusLine ?? prev?.previousStatusLine,
  } satisfies Install);
}

export function planUninstall(project: string | undefined): Plan {
  const path = settingsPath(project);
  const before = readSettings(path);
  return { path, before, after: withoutOurs(before, readInstall()?.previousStatusLine) };
}

export function applyUninstall(plan: Plan): void {
  if (existsSync(plan.path)) copyFileSync(plan.path, `${plan.path}.agentbudgie-backup-${Date.now()}`);
  writeJson(plan.path, plan.after);
  const inst = readInstall();
  const left = (inst?.settingsFiles ?? []).filter((f) => f !== plan.path);
  if (left.length && inst) writeJson(installFile(), { ...inst, settingsFiles: left });
  else {
    rmSync(installFile(), { force: true });
    rmSync(appDir(), { recursive: true, force: true });
  }
}
