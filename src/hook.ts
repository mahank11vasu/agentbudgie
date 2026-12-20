// Entry point for every hook call and status line refresh.
// Rule one: whatever goes wrong here, the agent carries on. Errors go to ~/.agentbudgie/errors.log.
import { appendFileSync, mkdirSync, readFileSync, statSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { home } from "./config.js";
import { runHook, runStatusLine, type HookInput, type StatusInput } from "./agents/claude.js";
import { runAntigravityHook, type AntigravityInput } from "./agents/antigravity.js";
import { runCodexHook, type CodexInput } from "./agents/codex.js";
import { runGeminiHook, type GeminiInput } from "./agents/gemini.js";
import { claudeInstalledBySettings, readInstall } from "./install.js";

const LOG_MAX = 200_000;

export function logError(where: string, err: unknown): void {
  try {
    mkdirSync(home(), { recursive: true });
    const log = join(home(), "errors.log");
    try { if (statSync(log).size > LOG_MAX) truncateSync(log, 0); } catch { /* no log yet */ }
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    appendFileSync(log, `${new Date().toISOString()} ${where}: ${msg}\n`);
  } catch { /* nowhere to log: stay quiet */ }
}

function stdin(): string {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

export function hookMain(agent = "claude", plugin = false): void {
  try {
    const raw = stdin();
    if (!raw.trim()) return;
    const input = JSON.parse(raw);
    if (plugin && claudeInstalledBySettings(input?.cwd)) return;  // budgie init's hooks do the work
    const out = agent === "gemini" ? runGeminiHook(input as GeminiInput)
      : agent === "codex" ? runCodexHook(input as CodexInput)
      : agent === "antigravity" ? runAntigravityHook(input as AntigravityInput) : runHook(input as HookInput);
    if (out) process.stdout.write(JSON.stringify(out));
  } catch (err) {
    logError("hook", err);
  }
  // always exit 0: a non-zero code from us must never block or break the agent
}

export function statusLineMain(): void {
  const raw = stdin();
  let ours = "";
  try {
    if (raw.trim()) ours = runStatusLine(JSON.parse(raw) as StatusInput);
  } catch (err) {
    logError("statusline", err);
  }
  // keep the user's own status line, if they had one before `budgie init`
  let theirs = "";
  try {
    const prev = readInstall()?.previousStatusLine?.command;
    if (prev) {
      const r = spawnSync(prev, { input: raw, shell: true, encoding: "utf8", timeout: 3000 });
      theirs = (r.stdout || "").replace(/\s+$/, "");
    }
  } catch (err) {
    logError("statusline (yours)", err);
  }
  process.stdout.write([theirs, ours].filter(Boolean).join("  "));
}
