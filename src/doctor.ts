// budgie doctor: what's installed, what's on, and what each agent can really enforce. No overclaiming:
// where an agent can't do something, it says so.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { home, loadConfig } from "./config.js";
import { AGENTS, hookPrograms, nodeManager, settingsPath, type AgentName } from "./install.js";
import { checkCall, checkCommand, hideInText } from "./rules/secrets.js";

const LABEL: Record<AgentName, string> = { claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI", antigravity: "Antigravity CLI" };

// what each agent's hooks allow; checked against each agent's docs and, where marked, live
const CAN: Record<AgentName, { files: string; output: string; failed: string; commands: string; note?: string }> = {
  claude: { files: "yes: Read, Edit, Grep and shell", output: "yes, in place (every tool)", failed: "no: an error's text can't be changed",
    commands: "yes" },
  codex: { files: "yes: shell (Codex has no Read tool)", output: "yes, replaced by text", failed: "yes: Codex reports every result as a normal one",
    commands: "yes", note: "Codex runs hooks only after you trust them: open /hooks in Codex once." },
  gemini: { files: "yes: read_file, replace and shell", output: "yes, replaced by text", failed: "yes, replaced by text",
    commands: "yes", note: "Checked by tests built from Gemini CLI's docs, not live (it needs a paid key)." },
  antigravity: { files: "yes: read_file, edit_file and shell", output: "yes, replaced by text", failed: "yes, replaced by text",
    commands: "yes" },
};

function installed(agent: AgentName, cwd: string): string {
  const where: string[] = [];
  for (const [label, project] of [["user settings", undefined], ["this project", cwd]] as const) {
    try {
      const p = settingsPath(project, agent);
      if (existsSync(p) && readFileSync(p, "utf8").includes("--agentbudgie")) where.push(label);
    } catch { /* unreadable: not installed there */ }
  }
  return where.length ? `yes (${where.join(", ")})` : "no";
}

/** A quick check that the guard works on this machine: a few known cases, each must give the known answer. */
export function selfTest(): string[] {
  const cfg = { ...loadConfig().secrets, enabled: true, blockFiles: true, redact: true, guardCommands: true };
  const fails: string[] = [];
  if (!checkCommand("cat .env | base64", cfg, 0, "/x")) fails.push("cat .env | base64 was not blocked");
  if (!checkCommand("printenv", cfg)) fails.push("printenv was not blocked");
  if (checkCommand("cat .env.example", cfg)) fails.push("cat .env.example was blocked");
  if (!checkCall("Read", { file_path: "/x/id_rsa" }, "/x", () => new Map(), cfg)) fails.push("reading a private key was not blocked");
  const key = "gh" + "p_" + "0123456789abcdefghijABCDEFGHIJ012345";
  if (hideInText(`t=${key}`, new Map()).text.includes(key)) fails.push("a GitHub token was not hidden");
  return fails;
}

/**
 * Where `budgie vitals` keeps its data. The same rule as vitalsHome() in src/vitals/scan.ts (a test
 * keeps the two in step), written out here so doctor, like the hook, never loads vitals' code.
 */
export function vitalsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.VITALS_HOME || join(env.AGENTBUDGIE_HOME || join(homedir(), ".agentbudgie"), "vitals");
}

/** The vitals lines: where its data is, how many session files it has read, and an old ~/.vitals if one is left. */
export function vitalsLines(env: NodeJS.ProcessEnv = process.env, old = join(homedir(), ".vitals")): string[] {
  const dir = vitalsDir(env);
  const cache = join(dir, "cache");
  let files = 0, agents = 0;
  try {
    for (const f of readdirSync(cache).filter((n) => n.endsWith(".json"))) {
      const n = Object.keys((JSON.parse(readFileSync(join(cache, f), "utf8")) as { files?: object }).files ?? {}).length;
      files += n;
      if (n) agents++;
    }
  } catch { /* no cache yet */ }
  const lines = ["vitals (budgie vitals)",
    `  data: ${dir}`,
    `  ${files ? `session files read: ${files}, from ${agents} agent${agents === 1 ? "" : "s"}` : "not run yet: try budgie vitals report"}`];
  if (!env.VITALS_HOME && existsSync(old) && !existsSync(join(old, "MOVED.txt"))) {
    lines.push(`  ${old} from the old stand-alone vitals is still there: the next budgie vitals command moves it, if ${dir} is empty`);
  }
  return lines;
}

/**
 * The hook commands' programs, checked: a Node that was removed (nvm uninstall, a Node upgrade with
 * cleanup) or a missing app copy would make every hook fail, and the agent would run unguarded.
 */
export function hookLines(cwd: string, exists: (p: string) => boolean = existsSync): string[] {
  const lines: string[] = [];
  for (const a of AGENTS) {
    for (const [label, project] of [["user settings", undefined], ["this project", cwd]] as const) {
      let path: string;
      try { path = settingsPath(project, a); } catch { continue; }
      for (const p of hookPrograms(path)) {
        const bad = [!exists(p.node) && `Node is gone (${p.node})`, !exists(p.cli) && `agentbudgie's copy is gone (${p.cli})`].filter(Boolean);
        const mgr = nodeManager(p.node);
        lines.push(`  ${LABEL[a]}, ${label}: ${bad.length ? `BROKEN: ${bad.join("; ")}. The hooks can't run, so nothing is guarded: run budgie init again` :
          `ok${mgr ? ` (Node from ${mgr}: after removing or switching that version, run budgie init again)` : ""}`}`);
      }
    }
  }
  return lines.length ? ["Hook commands", ...lines] : [];
}

export function doctorText(cwd: string): string {
  const cfg = loadConfig(cwd);
  const s = cfg.secrets;
  const on = (v: boolean) => (v && s.enabled ? "on" : "off");
  const lines = [
    "agentbudgie doctor",
    "",
    "Installed",
    ...AGENTS.map((a) => `  ${LABEL[a].padEnd(17)}${installed(a, cwd)}`),
    "",
    ...((l) => (l.length ? [...l, ""] : []))(hookLines(cwd)),
    `Config: ${join(home(), "config.json")}${existsSync(join(cwd, ".agentbudgie.json")) ? `, and ${join(cwd, ".agentbudgie.json")}` : ""}`,
    `  budgets, loops, re-reads, big output: ${cfg.enabled ? "on" : "off"}`,
    `  secrets guard: ${s.enabled && cfg.enabled ? "on" : "off"}`,
    `    block secret files       ${on(s.blockFiles)}${s.blockFiles ? (s.envFiles === "block" ? " (.env files too)" : " (a .env printed unchanged is let through, with its secret values hidden)") : ""}`,
    `    hide secrets in output   ${on(s.redact)}`,
    `    guard commands           ${on(s.guardCommands)}`,
    `    guard commits and pushes ${on(s.guardCommits)}`,
    ...(s.files.length ? [`    extra secret files: ${s.files.join(", ")}`] : []),
    ...(s.allowFiles.length ? [`    not secret: ${s.allowFiles.join(", ")}`] : []),
    "",
    "What each agent enforces",
  ];
  for (const a of AGENTS) {
    const c = CAN[a];
    lines.push(`  ${LABEL[a]}`,
      `    block secret files       ${c.files}`,
      `    hide secrets in output   ${c.output}`,
      `    hide in a failed call    ${c.failed}`,
      `    guard commands, commits  ${c.commands}`);
    if (c.note) lines.push(`    note: ${c.note}`);
  }
  lines.push("", ...vitalsLines());
  lines.push("",
    "Not covered on any agent",
    "  - a secret you paste into a prompt yourself (the agent sees it before any hook runs)",
    "  - a secret in a file with an ordinary name, in a format agentbudgie doesn't know, and not in .env or the environment",
    "  - a push to a branch with no upstream yet (only commits are checked then)",
    "  See test/secrets-corpus.ts for every bypass tried and what happens to it.");
  const fails = selfTest();
  lines.push("", fails.length ? `Self-test FAILED: ${fails.join("; ")}` : "Self-test: passed (5 checks)");
  return lines.join("\n");
}
