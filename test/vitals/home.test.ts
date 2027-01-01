// Where `budgie vitals` keeps its data, the one-time move from ~/.vitals, the command itself, and
// the promise that the hook never loads vitals' code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { MOVED_NOTE, moveOldHome, vitalsHome } from "../../src/vitals/scan.js";

const tmp = () => mkdtempSync(join(tmpdir(), "vitals-home-"));

/** An old ~/.vitals with a cache and one canary task, like a sessionvitals user has. */
function oldHome(root: string): string {
  const old = join(root, ".vitals");
  mkdirSync(join(old, "cache"), { recursive: true });
  mkdirSync(join(old, "canary"), { recursive: true });
  writeFileSync(join(old, "cache", "claude-code.json"), '{"v":1,"files":{}}');
  writeFileSync(join(old, "canary", "tasks.json"), '[{"name":"t"}]');
  return old;
}

test("vitals keeps its data inside agentbudgie's folder; VITALS_HOME still wins", () => {
  assert.equal(vitalsHome({}), join(homedir(), ".agentbudgie", "vitals"));
  assert.equal(vitalsHome({ AGENTBUDGIE_HOME: "/x/ab" }), join("/x/ab", "vitals"));
  assert.equal(vitalsHome({ AGENTBUDGIE_HOME: "/x/ab", VITALS_HOME: "/y" }), "/y");
});

test("no old folder: nothing happens and nothing is made", () => {
  const root = tmp();
  const env = { AGENTBUDGIE_HOME: join(root, "ab") };
  assert.equal(moveOldHome(env, join(root, ".vitals")), "");
  assert.equal(existsSync(join(root, "ab")), false);
  assert.equal(existsSync(join(root, ".vitals")), false);
});

test("the old folder's data moves once, and a note is left behind", () => {
  const root = tmp();
  const old = oldHome(root);
  const env = { AGENTBUDGIE_HOME: join(root, "ab") };
  const line = moveOldHome(env, old, new Date("2027-01-02T10:00:00Z"));
  assert.match(line, /^Moved vitals' data from .+ to .+vitals\.$/);
  const home = join(root, "ab", "vitals");
  assert.equal(readFileSync(join(home, "cache", "claude-code.json"), "utf8"), '{"v":1,"files":{}}');
  assert.equal(readFileSync(join(home, "canary", "tasks.json"), "utf8"), '[{"name":"t"}]');
  assert.deepEqual(readdirSync(old), [MOVED_NOTE]);
  assert.match(readFileSync(join(old, MOVED_NOTE), "utf8"), /moved to .+ on 2027-01-02/);
  assert.equal(moveOldHome(env, old), "", "the second run does nothing");
});

test("an empty new folder doesn't stop the move", () => {
  const root = tmp();
  const old = oldHome(root);
  const env = { AGENTBUDGIE_HOME: join(root, "ab") };
  mkdirSync(join(root, "ab", "vitals"), { recursive: true });
  assert.match(moveOldHome(env, old), /^Moved/);
  assert.ok(existsSync(join(root, "ab", "vitals", "canary", "tasks.json")));
});

test("both folders have data: nothing moves, nothing is merged, and the line says so", () => {
  const root = tmp();
  const old = oldHome(root);
  const env = { AGENTBUDGIE_HOME: join(root, "ab") };
  const home = join(root, "ab", "vitals");
  mkdirSync(join(home, "cache"), { recursive: true });
  writeFileSync(join(home, "cache", "codex.json"), "{}");
  assert.match(moveOldHome(env, old), /still there.+nothing was moved/);
  assert.deepEqual(readdirSync(old).sort(), ["cache", "canary"]);
  assert.deepEqual(readdirSync(join(home, "cache")), ["codex.json"]);
});

test("with VITALS_HOME set, the old folder is never touched", () => {
  const root = tmp();
  const old = oldHome(root);
  assert.equal(moveOldHome({ VITALS_HOME: join(root, "v"), AGENTBUDGIE_HOME: join(root, "ab") }, old), "");
  assert.deepEqual(readdirSync(old).sort(), ["cache", "canary"]);
});

const CLI = join("build", "src", "cli.js");

/** Run the built `budgie` in a throwaway home: its own ~, agentbudgie folder and empty agent logs. */
function budgie(root: string, args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, USERPROFILE: root, AGENTBUDGIE_HOME: join(root, ".agentbudgie"),
    CLAUDE_CONFIG_DIR: join(root, "claude"), CODEX_HOME: join(root, "codex"), GEMINI_CLI_HOME: join(root, "gemini"),
    ANTIGRAVITY_CLI_HOME: join(root, "antigravity") };
  delete env.VITALS_HOME;
  return spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8" });
}

test("budgie vitals runs vitals, and moves ~/.vitals the first time (on stderr, so --json stays clean)", () => {
  const root = tmp();
  oldHome(root);
  const help = budgie(root, ["vitals", "help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /budgie vitals report/);
  assert.equal(existsSync(join(root, ".vitals", MOVED_NOTE)), false, "help moves nothing");

  const wrong = budgie(root, ["vitals", "nope"]);
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /unknown command "nope". Try: budgie vitals help/);
  assert.equal(existsSync(join(root, ".vitals", MOVED_NOTE)), false, "a mistyped command moves nothing");

  const r = budgie(root, ["vitals", "sessions", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), []);
  assert.match(r.stderr, /Moved vitals' data/);
  assert.ok(existsSync(join(root, ".agentbudgie", "vitals", "canary", "tasks.json")));
  assert.doesNotMatch(budgie(root, ["vitals", "sessions"]).stderr, /Moved/, "once only");

  assert.match(budgie(root, ["help"]).stdout, /budgie vitals report \| compare/);
});

/** Every file a module loads with a plain `import ... from "./x.js"` or `import "./x.js"`, followed through. */
function staticImports(entry: string, seen = new Set<string>()): Set<string> {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  const src = readFileSync(entry, "utf8");
  for (const m of src.matchAll(/^\s*(?:(?:import|export)\b[^;"]*?\bfrom\s+|import\s+)"(\.[^"]+)"/gm)) staticImports(resolve(dirname(entry), m[1]), seen);
  return seen;
}

test("the hook never loads vitals: only `budgie vitals` does, with a dynamic import", () => {
  const loaded = [...staticImports(resolve(CLI))];
  assert.ok(loaded.some((f) => f.endsWith(join("src", "hook.js"))), "the walk reaches the hook");
  assert.ok(loaded.length > 10, "the walk follows imports");
  assert.deepEqual(loaded.filter((f) => f.includes(`${join("src", "vitals")}`)), []);
  assert.match(readFileSync(CLI, "utf8"), /await import\("\.\/vitals\/cli\.js"\)/);
});
