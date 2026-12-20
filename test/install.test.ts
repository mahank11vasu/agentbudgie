import { test } from "node:test";
import assert from "node:assert/strict";
import { withOurs, withoutOurs } from "../src/install.js";

const userSettings = {
  model: "opus",
  hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "my-guard.sh" }] }],
    Stop: [{ hooks: [{ type: "command", command: "notify.sh" }] }],
  },
  statusLine: { type: "command", command: "~/.claude/statusline.sh", padding: 1 },
};

test("init adds our hooks next to the user's and keeps their status line to chain", () => {
  const { next, previousStatusLine } = withOurs(userSettings as any, true);
  assert.equal(next.model, "opus");
  assert.equal(next.hooks!.PreToolUse.length, 2);
  assert.equal(next.hooks!.PreToolUse[0].hooks[0].command, "my-guard.sh");
  assert.match(next.hooks!.PreToolUse[1].hooks[0].command!, /cli\.js" hook --agentbudgie$/);
  assert.ok(next.hooks!.PostToolBatch && next.hooks!.UserPromptSubmit && next.hooks!.SessionStart && next.hooks!.SubagentStop);
  assert.equal(next.hooks!.Stop[0].hooks[0].command, "notify.sh");
  assert.match(next.statusLine!.command!, /statusline --agentbudgie$/);
  assert.equal(next.statusLine!.padding, 1);
  assert.deepEqual(previousStatusLine, userSettings.statusLine);
});

test("running init twice doesn't add hooks twice", () => {
  const once = withOurs(userSettings as any, true).next;
  const twice = withOurs(once, true);
  assert.equal(twice.next.hooks!.PreToolUse.length, 2);
  assert.equal(twice.previousStatusLine, undefined);  // ours isn't saved as "theirs"
});

test("uninstall gives back exactly the user's settings", () => {
  const { next, previousStatusLine } = withOurs(userSettings as any, true);
  assert.deepEqual(withoutOurs(next, previousStatusLine), userSettings);
});

test("uninstall on settings that had nothing leaves nothing behind", () => {
  const { next } = withOurs({}, true);
  assert.deepEqual(withoutOurs(next, undefined), {});
});

test("--no-statusline leaves the status line alone", () => {
  const { next } = withOurs(userSettings as any, false);
  assert.deepEqual(next.statusLine, userSettings.statusLine);
});
