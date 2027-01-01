// What a new user does, on a clean machine: pack agentbudgie, run `budgie vitals` with npx from the tarball on
// made-up logs, in a throwaway home folder, so it never touches the real one.
// Run with: node scripts/vitals/smoke.mjs
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSampleLogs } from "./sample-logs.mjs";

const root = mkdtempSync(join(tmpdir(), "vitals-smoke-"));
const home = join(root, "home");
const cache = join(root, "npm-cache");
mkdirSync(home);
writeSampleLogs(home);
const env = { ...process.env, HOME: home, USERPROFILE: home, npm_config_cache: cache, npm_config_update_notifier: "false" };
for (const k of ["VITALS_HOME", "AGENTBUDGIE_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "GEMINI_CLI_HOME", "ANTIGRAVITY_CLI_HOME"]) delete env[k];
const win = process.platform === "win32";

function run(cmd, args, ok = [0], cwd = root) {
  const r = spawnSync(cmd, args, { encoding: "utf8", env, cwd, shell: win });
  if (!ok.includes(r.status)) {
    console.error(`FAILED (${r.status}): ${cmd} ${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
    process.exit(1);
  }
  return r.stdout + r.stderr;
}

function check(ok, what) {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) process.exit(1);
}

const tgz = run("npm", ["pack", "--pack-destination", root, "--silent"], [0], process.cwd()).trim().split(/\r?\n/).pop();
const vitals = (args, ok) => run("npx", ["--yes", `--package=${join(root, tgz)}`, "budgie", "vitals", ...args], ok);

check(vitals(["help"]).includes("budgie vitals card"), "npx budgie vitals help");
check(/\d+\.\d+\.\d+/.test(vitals(["--version"])), "budgie vitals --version");

const sessions = vitals(["sessions", "--days", "7"]);
check(/Claude Code .* 2\.1\.41/.test(sessions) && /Codex .* 0\.180\.0/.test(sessions), "sessions reads both agents");

const report = vitals(["report"]);
check(/Claude Code claude-opus-5-5: 14 session-days this week, 56 before/.test(report), "report: this week against the usual");
check(/tool errors .*▲ higher/.test(report), "report flags the planted change");
check(/version 2\.1\.41: 100% of the work here/.test(report), "report names the version");
check(/Codex gpt-6: [\s\S]*Nothing outside the usual range/.test(report), "report: Codex stays quiet");

const card = vitals(["card"]);
check(card.startsWith("**Vitals card**") && !card.includes("/work/") && !card.includes("shop-api"), "card: numbers only");
check(vitals(["card", "--version", "2.1.41", "2.1.40", "--json"]).includes('"kind": "compare"'), "card for a comparison, as JSON");
check(vitals(["compare", "--agent", "claude", "codex"]).includes("rarely given the same work"), "compare --agent");

check(vitals(["canary"]).includes("No canary tasks"), "canary is empty until used");
check(vitals(["canary", "run"], [2]).includes("no canary tasks"), "canary run does nothing without tasks");

check(vitals(["nope"], [2]).includes("unknown command"), "a wrong command exits 2");
check(existsSync(join(home, ".agentbudgie", "vitals", "cache")), "its cache is in ~/.agentbudgie/vitals");

rmSync(root, { recursive: true, force: true });
console.log("smoke test passed");
