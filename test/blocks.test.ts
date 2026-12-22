import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHook } from "../src/agents/claude.js";
import { BLOCK_LOG_MAX, blockLog, loadState } from "../src/state.js";

function setup(): { dir: string; transcript: string } {
  const dir = mkdtempSync(join(tmpdir(), "budgie-blocks-"));
  process.env.AGENTBUDGIE_HOME = join(dir, "home");
  mkdirSync(join(dir, "home"), { recursive: true });
  writeFileSync(join(dir, "home", "config.json"), "{}");
  const transcript = join(dir, "session.jsonl");
  writeFileSync(transcript, "");
  return { dir, transcript };
}

const SECRET_FILE = ".e" + "nv";

test("each secrets refusal is logged: tool, command with values hidden, and the reason in short", () => {
  const { dir, transcript } = setup();
  const value = "zq8Lr2pXv7Kd9mWnT4bY";
  writeFileSync(join(dir, SECRET_FILE), `API_TOKEN=${value}\n`);
  const base = { session_id: "b1", transcript_path: transcript, cwd: dir, hook_event_name: "PreToolUse" };
  const out = runHook({ ...base, tool_name: "Bash", tool_input: { command: `base64 ${SECRET_FILE} # ${value}` } }) as any;
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  // an allowed call adds nothing
  assert.equal(runHook({ ...base, tool_name: "Bash", tool_input: { command: "env | wc -l" } }), undefined);

  const s = loadState("b1");
  assert.equal(s?.secrets?.blocked, 1);
  assert.equal(s?.secrets?.log?.length, 1);
  const e = s!.secrets!.log![0];
  assert.equal(e.tool, "Bash");
  assert.ok(e.what.startsWith(`base64 ${SECRET_FILE}`));
  assert.ok(!e.what.includes(value), "the value is hidden in the log");
  assert.ok(e.why.length > 0 && e.why.length <= 120);
  assert.ok(!e.why.startsWith("agentbudgie:"));

  const all = blockLog(0);
  assert.equal(all.length, 1);
  assert.equal(all[0].session, "b1");
});

test("the log keeps only the latest refusals of a session", () => {
  const { dir, transcript } = setup();
  const base = { session_id: "b2", transcript_path: transcript, cwd: dir, hook_event_name: "PreToolUse", tool_name: "Bash" };
  for (let i = 0; i < BLOCK_LOG_MAX + 5; i++) runHook({ ...base, tool_input: { command: `base64 id_rsa # ${i}` } });
  const s = loadState("b2")!;
  assert.equal(s.secrets?.blocked, BLOCK_LOG_MAX + 5);
  assert.equal(s.secrets?.log?.length, BLOCK_LOG_MAX);
  assert.match(s.secrets!.log!.at(-1)!.what, new RegExp(`# ${BLOCK_LOG_MAX + 4}$`));
  // nothing from before the asked-for time
  assert.equal(blockLog(Date.now() + 1000).length, 0);
});
