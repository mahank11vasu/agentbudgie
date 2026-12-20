// What a new user does, on a clean machine: pack the package, run it with npx from the tarball,
// init, let a hook fire (after the npx copy is gone), uninstall. Uses a throwaway home folder,
// so it never touches the real one. Run with: node scripts/smoke.mjs
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "budgie-smoke-"));
const home = join(root, "home");
const proj = join(root, "proj");
const cache = join(root, "npm-cache");
mkdirSync(home);
mkdirSync(proj);
const env = { ...process.env, HOME: home, USERPROFILE: home, npm_config_cache: cache, npm_config_update_notifier: "false" };
for (const k of ["AGENTBUDGIE_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME"]) delete env[k];
const win = process.platform === "win32";

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", env, shell: win, ...opts });
  if (r.status !== 0) {
    console.error(`FAILED: ${cmd} ${args.join(" ")}\n${r.stdout}\n${r.stderr}`);
    process.exit(1);
  }
  return r.stdout;
}

function check(ok, what) {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) process.exit(1);
}

const tgz = run("npm", ["pack", "--pack-destination", root, "--silent"]).trim().split(/\r?\n/).pop();
const budgie = (...args) => run("npx", ["--yes", `--package=${join(root, tgz)}`, "agentbudgie", ...args], { cwd: proj });

check(budgie("--help").includes("budgie init"), "npx agentbudgie --help");
budgie("init", "--yes");
const settings = join(home, ".claude", "settings.json");
const s = JSON.parse(readFileSync(settings, "utf8"));
check(Object.keys(s.hooks ?? {}).length === 9, "init added 9 Claude Code hooks");
check(existsSync(join(home, ".agentbudgie", "app", "build", "src", "cli.js")), "init copied agentbudgie into ~/.agentbudgie/app");

// a hook runs on its own copy: the npx cache can be gone
rmSync(cache, { recursive: true, force: true });
const command = s.hooks.PreToolUse[0].hooks[0].command;
const input = JSON.stringify({ session_id: "smoke1", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" }, cwd: proj });
// Claude Code runs hook commands with a shell: sh on Mac and Linux, Git Bash on Windows
const hook = spawnSync("bash", ["-c", command], { input, encoding: "utf8", env });
check(hook.status === 0, "a hook call exits 0");
check(readdirSync(join(home, ".agentbudgie", "sessions")).some((f) => f.startsWith("smoke1")), "the hook call recorded its session");

budgie("init", "--agent", "antigravity", "--yes");
check(JSON.parse(readFileSync(join(home, ".gemini", "config", "hooks.json"), "utf8")).agentbudgie !== undefined, "init --agent antigravity");
budgie("uninstall", "--agent", "antigravity", "--yes");
budgie("uninstall", "--yes");
check(JSON.stringify(JSON.parse(readFileSync(settings, "utf8")).hooks ?? {}) === "{}", "uninstall removed every hook");
check(!existsSync(join(home, ".agentbudgie", "app")), "uninstall removed ~/.agentbudgie/app");

rmSync(root, { recursive: true, force: true });
console.log("smoke test passed");
