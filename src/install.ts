// `budgie init` and `budgie uninstall` for Claude Code, Codex, Gemini CLI and Antigravity CLI.
// init copies agentbudgie into ~/.agentbudgie/app (so hooks keep working after an `npx` run is gone),
// then adds its hooks to the agent's settings file. uninstall removes exactly what init added.
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { home } from "./config.js";

export const MARK = "agentbudgie";
export type AgentName = "claude" | "gemini" | "codex" | "antigravity";
export const AGENTS: AgentName[] = ["claude", "codex", "gemini", "antigravity"];

interface AgentSpec {
  events: { event: string; matcher?: string }[];
  /** Antigravity: hooks sit under a name of their own ({"agentbudgie": {"PreToolUse": [...]}}), not under "hooks" */
  named?: boolean;
  settingsPath: (project: string | undefined) => string;
  hook: (command: string) => Record<string, unknown>;
  statusLine: boolean;
}

const CLAUDE_EVENTS: { event: string; matcher?: string }[] = [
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

const SPECS: Record<AgentName, AgentSpec> = {
  claude: {
    events: CLAUDE_EVENTS,
    settingsPath: (project) => project
      ? join(resolve(project), ".claude", "settings.local.json")
      : join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json"),
    hook: (command) => ({ type: "command", command, timeout: TIMEOUT_S }),
    statusLine: true,
  },
  // https://geminicli.com/docs/hooks/reference/: tool matchers are regular expressions, timeouts are in ms.
  // Project hooks only run in a folder Gemini CLI trusts.
  gemini: {
    events: [
      { event: "SessionStart" },
      { event: "BeforeAgent" },
      { event: "BeforeTool", matcher: ".*" },
      { event: "AfterTool", matcher: ".*" },
      { event: "PreCompress" },
      { event: "AfterAgent" },
    ],
    settingsPath: (project) => project
      ? join(resolve(project), ".gemini", "settings.json")
      : join(homedir(), ".gemini", "settings.json"),
    hook: (command) => ({ name: MARK, type: "command", command, timeout: TIMEOUT_S * 1000 }),
    statusLine: false,
  },
  // Codex: same file shape as Claude Code, timeouts in seconds. https://learn.chatgpt.com/docs/hooks
  // Codex runs a hook only once it's trusted: after init, open /hooks in Codex and trust agentbudgie's.
  codex: {
    events: [
      { event: "SessionStart" },
      { event: "UserPromptSubmit" },
      { event: "PreToolUse", matcher: "*" },
      { event: "PostToolUse", matcher: "*" },
      { event: "PostCompact" },
      { event: "Stop" },
    ],
    settingsPath: (project) => project
      ? join(resolve(project), ".codex", "hooks.json")
      : join(process.env.CODEX_HOME || join(homedir(), ".codex"), "hooks.json"),
    hook: (command) => ({ type: "command", command, timeout: TIMEOUT_S }),
    statusLine: false,
  },
  // Antigravity CLI: hooks.json holds named hooks; events without a matcher list their handlers directly.
  // Timeouts in seconds. https://antigravity.google/docs/hooks
  antigravity: {
    events: [
      { event: "SessionStart" },
      { event: "PreInvocation" },
      { event: "PreToolUse", matcher: "*" },
      { event: "PostToolUse", matcher: "*" },
      { event: "Stop" },
    ],
    settingsPath: (project) => project
      ? join(resolve(project), ".agents", "hooks.json")
      : join(homedir(), ".gemini", "config", "hooks.json"),
    hook: (command) => ({ type: "command", command, timeout: TIMEOUT_S }),
    statusLine: false,
    named: true,
  },
};

/** The Claude Code plugin's hooks (hooks/hooks.json): the same events, run from the plugin's own folder. */
export function pluginHooks(): { hooks: Record<string, unknown[]> } {
  const command = `node "\${CLAUDE_PLUGIN_ROOT}/build/src/cli.js" hook --plugin --${MARK}`;
  return { hooks: Object.fromEntries(CLAUDE_EVENTS.map(({ event, matcher }) =>
    [event, [{ ...(matcher ? { matcher } : {}), hooks: [{ type: "command", command, timeout: TIMEOUT_S }] }]])) };
}

/** With `budgie init` done for Claude Code as well (for the user, or for this session's project),
 * its hooks run and the plugin's step aside, so nothing is counted twice. */
export function claudeInstalledBySettings(cwd: string | undefined): boolean {
  const files = readInstall()?.settingsFiles ?? [];
  const mine = [settingsPath(undefined, "claude"), ...(cwd ? [settingsPath(cwd, "claude")] : [])].map((f) => resolve(f));
  return files.some((f) => mine.includes(resolve(f)));
}

export function agentSpec(agent: AgentName): AgentSpec {
  return SPECS[agent];
}

interface Install {
  version: string;
  settingsFiles: string[];
  previousStatusLine?: { type?: string; command?: string; padding?: number };
}

type Settings = Record<string, unknown> & {
  hooks?: Record<string, { matcher?: string; hooks: { type?: string; command?: string; timeout?: number }[] }[]>;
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

export function settingsPath(project: string | undefined, agent: AgentName = "claude"): string {
  return SPECS[agent].settingsPath(project);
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

export function commandFor(sub: "hook" | "statusline", agent: AgentName = "claude"): string {
  // the trailing flag marks the command as ours, wherever the files live
  const which = agent === "claude" ? "" : ` --agent ${agent}`;
  return `${quote(process.execPath)} ${quote(join(appDir(), "build", "src", "cli.js"))} ${sub}${which} --${MARK}`;
}

/** Folders of Node version managers: a Node there can be removed or switched, which would stop the hooks. */
const MANAGED_NODE = /[\\/](?:\.nvm[\\/]versions|\.volta[\\/]tools|\.fnm[\\/]node-versions|fnm[\\/]node-versions|\.asdf[\\/]installs|\.nodenv[\\/]versions|\.local[\\/]share[\\/]mise[\\/]installs|n[\\/]versions|nvm)[\\/]/i;

/** The version manager a Node path belongs to, if any ("nvm", "volta", ...). */
export function nodeManager(path: string): string | undefined {
  const m = MANAGED_NODE.exec(path);
  if (!m) return undefined;
  const s = m[0].toLowerCase();
  return s.includes("volta") ? "volta" : s.includes("fnm") ? "fnm" : s.includes("asdf") ? "asdf" : s.includes("nodenv") ? "nodenv"
    : s.includes("mise") ? "mise" : s.includes("nvm") ? "nvm" : "n";
}

/** The programs our hook commands run, from one settings file: the Node binary and agentbudgie's cli.js. */
export function hookPrograms(path: string): Array<{ node: string; cli: string }> {
  const out = new Map<string, { node: string; cli: string }>();
  let s: unknown;
  try { s = JSON.parse(readFileSync(path, "utf8")); } catch { return []; }
  const unq = (q: string) => q.replace(/\\(.)/g, "$1");
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      if (!isOurs(v)) return;
      const m = /^"((?:[^"\\]|\\.)*)"\s+"((?:[^"\\]|\\.)*)"/.exec(v);
      if (m) out.set(`${m[1]}\0${m[2]}`, { node: unq(m[1]), cli: unq(m[2]) });
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(s);
  return [...out.values()];
}

function isOurs(command: string | undefined): boolean {
  return !!command && command.includes(`--${MARK}`);
}

/** Settings with our hooks added (any old ones of ours replaced) and, if asked, our status line. */
export function withOurs(s: Settings, statusLine: boolean, agent: AgentName = "claude"):
    { next: Settings; previousStatusLine?: Settings["statusLine"] } {
  const spec = SPECS[agent];
  const next: Settings = JSON.parse(JSON.stringify(withoutOurs(s, undefined)));
  if (spec.named) {
    const h = spec.hook(commandFor("hook", agent));
    next[MARK] = Object.fromEntries(spec.events.map(({ event, matcher }) => [event, matcher ? [{ matcher, hooks: [h] }] : [h]]));
    return { next };
  }
  next.hooks = next.hooks ?? {};
  for (const { event, matcher } of spec.events) {
    const group = { ...(matcher ? { matcher } : {}), hooks: [spec.hook(commandFor("hook", agent))] };
    next.hooks[event] = [...(next.hooks[event] ?? []), group];
  }
  let previousStatusLine: Settings["statusLine"];
  if (statusLine && spec.statusLine) {
    if (s.statusLine && !isOurs(s.statusLine.command)) previousStatusLine = s.statusLine;
    next.statusLine = { type: "command", command: commandFor("statusline"), ...(s.statusLine?.padding !== undefined ? { padding: s.statusLine.padding } : {}) };
  }
  return { next, previousStatusLine };
}

/** Settings with every hook of ours removed, and the user's own status line put back. */
export function withoutOurs(s: Settings, previous: Settings["statusLine"] | undefined): Settings {
  const next: Settings = JSON.parse(JSON.stringify(s));
  // Antigravity's named entry: ours only if it runs our command
  if (next[MARK] && typeof next[MARK] === "object" && JSON.stringify(next[MARK]).includes(`--${MARK}`)) delete next[MARK];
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

export function planInit(project: string | undefined, statusLine: boolean, agent: AgentName = "claude"): Plan {
  const path = settingsPath(project, agent);
  const before = readSettings(path);
  const { next, previousStatusLine } = withOurs(before, statusLine, agent);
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

export function planUninstall(project: string | undefined, agent: AgentName = "claude"): Plan {
  const path = settingsPath(project, agent);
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
