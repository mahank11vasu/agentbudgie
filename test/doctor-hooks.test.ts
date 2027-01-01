// budgie doctor checks the programs the hook commands run: a Node that was removed (nvm uninstall)
// or a missing app copy makes every hook fail, and the agent runs unguarded without a word.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { hookPrograms, nodeManager, settingsPath } from "../src/install.js";
import { hookLines } from "../src/doctor.js";

test("Node from a version manager is recognised; a system Node isn't", () => {
  assert.equal(nodeManager("/Users/a/.nvm/versions/node/v20.19.4/bin/node"), "nvm");
  assert.equal(nodeManager("C:\\Users\\a\\AppData\\Roaming\\nvm\\v20.19.4\\node.exe"), "nvm");
  assert.equal(nodeManager("/Users/a/.volta/tools/image/node/22.1.0/bin/node"), "volta");
  assert.equal(nodeManager("/Users/a/.local/share/fnm/node-versions/v22.0.0/installation/bin/node"), "fnm");
  assert.equal(nodeManager("/Users/a/.asdf/installs/nodejs/22.0.0/bin/node"), "asdf");
  assert.equal(nodeManager("/usr/local/n/versions/node/22.0.0/bin/node"), "n");
  assert.equal(nodeManager("/opt/homebrew/bin/node"), undefined);
  assert.equal(nodeManager("/usr/local/bin/node"), undefined);
  assert.equal(nodeManager("C:\\Program Files\\nodejs\\node.exe"), undefined);
});

/** A project whose Claude Code settings hold our hooks, pointing at the given programs. */
function project(node: string, cli: string): string {
  const dir = mkdtempSync(join(tmpdir(), "budgie-doctor-"));
  const path = settingsPath(dir, "claude");
  mkdirSync(dirname(path), { recursive: true });
  const cmd = (sub: string) => `"${node.replace(/(["\\$`])/g, "\\$1")}" "${cli.replace(/(["\\$`])/g, "\\$1")}" ${sub} --agentbudgie`;
  writeFileSync(path, JSON.stringify({ theme: "dark", statusLine: { type: "command", command: cmd("statusline") },
    hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: cmd("hook") }] }],
             PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command: cmd("hook") }] }] } }));
  return dir;
}

test("the programs are read back from the settings, quotes and all", () => {
  const dir = project('/Users/a b/.nvm/versions/node/v20/bin/node', '/Users/a b/.agentbudgie/app/build/src/cli.js');
  assert.deepEqual(hookPrograms(settingsPath(dir, "claude")),
    [{ node: "/Users/a b/.nvm/versions/node/v20/bin/node", cli: "/Users/a b/.agentbudgie/app/build/src/cli.js" }]);
  assert.deepEqual(hookPrograms(join(dir, "no-such.json")), []);
});

test("doctor: ok, ok with a version-manager note, and broken when Node or the app copy is gone", () => {
  const mine = (lines: string[]) => lines.filter((l) => l.includes("this project"));
  const sys = project("/usr/local/bin/node", "/x/app/build/src/cli.js");
  assert.deepEqual(mine(hookLines(sys, () => true)), ["  Claude Code, this project: ok"]);

  const nvm = project("/Users/a/.nvm/versions/node/v20.19.4/bin/node", "/x/app/build/src/cli.js");
  assert.match(mine(hookLines(nvm, () => true))[0], /ok \(Node from nvm: after removing or switching that version, run budgie init again\)/);

  const gone = mine(hookLines(nvm, (p) => !p.includes("v20.19.4")))[0];
  assert.match(gone, /BROKEN: Node is gone \(\/Users\/a\/\.nvm\/versions\/node\/v20\.19\.4\/bin\/node\)\. The hooks can't run, so nothing is guarded: run budgie init again/);
  assert.match(mine(hookLines(sys, (p) => !p.endsWith("cli.js")))[0], /BROKEN: agentbudgie's copy is gone/);
});
