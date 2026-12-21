// budgie doctor: what's installed, what's on, and what each agent can really enforce. No overclaiming:
// where an agent can't do something, it says so.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { home, loadConfig } from "./config.js";
import { AGENTS, settingsPath, type AgentName } from "./install.js";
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
