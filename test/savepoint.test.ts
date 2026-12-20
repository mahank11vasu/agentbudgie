import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHook } from "../src/agents/claude.js";
import { recordPrompt, recordTool } from "../src/savepoint.js";
import { freshState, loadState } from "../src/state.js";

const NO_LIMITS = { tokens: null, turns: null, steps: null, minutes: null, usd: null, fiveHourPercent: null, weeklyPercent: null };

function setup(config: unknown): { dir: string; proj: string; transcript: string } {
  const dir = mkdtempSync(join(tmpdir(), "budgie-save-"));
  process.env.AGENTBUDGIE_HOME = join(dir, "home");
  mkdirSync(join(dir, "home"), { recursive: true });
  writeFileSync(join(dir, "home", "config.json"), JSON.stringify(config));
  const proj = join(dir, "proj");
  mkdirSync(proj);
  const transcript = join(dir, "session.jsonl");
  writeFileSync(transcript, "");
  return { dir, proj, transcript };
}

function savepoints(proj: string): string[] {
  try {
    return readdirSync(join(proj, ".agentbudgie")).filter((n) => n.startsWith("savepoint-"));
  } catch {
    return [];
  }
}

test("a stopped session writes one save point, and the next new session is offered it once", () => {
  const { proj, transcript } = setup({ budget: { ...NO_LIMITS, steps: 2 } });
  const s1 = { session_id: "old", transcript_path: transcript, cwd: proj };
  runHook({ ...s1, hook_event_name: "SessionStart", source: "startup" });
  runHook({ ...s1, hook_event_name: "UserPromptSubmit", prompt: "Add a --verbose flag to the CLI and test it" });
  runHook({ ...s1, hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: join(proj, "src/cli.ts") } });
  runHook({ ...s1, hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: join(proj, "src/cli.ts") }, tool_response: {} });
  runHook({ ...s1, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm test" } });
  runHook({ ...s1, hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command: "npm test" }, error: "Exit code 1\n1 failing" });
  const deny = runHook({ ...s1, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm test" } }) as any;
  assert.equal(deny.hookSpecificOutput.permissionDecision, "deny");
  assert.deepEqual(savepoints(proj), []);  // not yet: the agent's summary comes first

  runHook({ ...s1, hook_event_name: "Stop", last_assistant_message: "Flag added; one test still fails in parse()." });
  const files = savepoints(proj);
  assert.equal(files.length, 1);
  const text = readFileSync(join(proj, ".agentbudgie", files[0]), "utf8");
  assert.match(text, /Add a --verbose flag/);
  assert.match(text, /one test still fails in parse\(\)/);
  assert.match(text, /- src[\\/]cli\.ts/);
  assert.match(text, /FAILED `npm test`: Exit code 1/);
  assert.match(text, /2 of 2 tool calls/);
  assert.equal(readFileSync(join(proj, ".agentbudgie", ".gitignore"), "utf8").trim().split("\n").pop(), "*");

  // more turns of the same stop don't write more save points
  const later = Date.now() + 5_000;  // seconds later: still the same stop, so no new save point
  runHook({ ...s1, hook_event_name: "Stop", last_assistant_message: "still stopped" }, later);
  assert.equal(savepoints(proj).length, 1);
  const held = runHook({ ...s1, hook_event_name: "UserPromptSubmit", prompt: "go on" }, later + 1_000) as any;
  assert.equal(held.decision, "block");
  assert.match(held.reason, /save point at .*savepoint-/);
  assert.equal(savepoints(proj).length, 1);

  // resuming the same session is not offered its own save point
  assert.equal(runHook({ ...s1, hook_event_name: "SessionStart", source: "resume" }), undefined);

  const s2 = { session_id: "new", transcript_path: join(proj, "..", "new.jsonl"), cwd: proj, hook_event_name: "SessionStart", source: "startup" };
  const offer = runHook(s2) as any;
  assert.match(offer.hookSpecificOutput.additionalContext, /\.agentbudgie[\\/]savepoint-.*\.md/);
  assert.match(offer.systemMessage, /offered the last save point/);
  assert.equal(runHook({ ...s2, session_id: "third" }), undefined);  // once only
});

test("no save point without a stop, or when turned off", () => {
  const a = setup({ budget: { ...NO_LIMITS } });
  const base = { session_id: "fine", transcript_path: a.transcript, cwd: a.proj };
  runHook({ ...base, hook_event_name: "UserPromptSubmit", prompt: "hi" });
  runHook({ ...base, hook_event_name: "Stop", last_assistant_message: "hello" });
  assert.deepEqual(savepoints(a.proj), []);
  assert.equal(loadState("fine")?.log?.lastMessage, "hello");

  const b = setup({ budget: { ...NO_LIMITS, turns: 1 }, savePoints: false });
  const off = { session_id: "off", transcript_path: b.transcript, cwd: b.proj };
  runHook({ ...off, hook_event_name: "UserPromptSubmit", prompt: "one" });
  runHook({ ...off, hook_event_name: "UserPromptSubmit", prompt: "two" });
  runHook({ ...off, hook_event_name: "Stop", last_assistant_message: "x" });
  assert.deepEqual(savepoints(b.proj), []);
});

test("old save points are not offered", () => {
  const { proj } = setup({ budget: { ...NO_LIMITS } });
  mkdirSync(join(proj, ".agentbudgie"));
  const f = join(proj, ".agentbudgie", "savepoint-2026-01-01-100000.md");
  writeFileSync(f, "# agentbudgie save point\n\nSession: someone (Claude Code)\n");
  const old = (Date.now() - 8 * 86_400_000) / 1000;
  utimesSync(f, old, old);
  assert.equal(runHook({ session_id: "x", cwd: proj, hook_event_name: "SessionStart", source: "startup" }), undefined);
  assert.ok(existsSync(f));
});

test("the log keeps the first prompt, the latest ones, and the latest commands, all clipped", () => {
  const s = freshState("s", "claude", 0);
  for (let i = 0; i < 10; i++) recordPrompt(s, `prompt ${i}`);
  recordPrompt(s, "x".repeat(5_000));
  assert.equal(s.log?.firstPrompt, "prompt 0");
  assert.equal(s.log?.prompts.length, 5);
  assert.ok((s.log?.prompts.at(-1) ?? "").length < 1_600);
  for (let i = 0; i < 20; i++) recordTool(s, "Bash", { command: `echo ${i}` }, true);
  assert.equal(s.log?.commands.length, 15);
  assert.equal(s.log?.commands.at(-1)?.cmd, "echo 19");
  recordTool(s, "Write", { file_path: "/p/a.ts" }, true);
  recordTool(s, "Write", { file_path: "/p/a.ts" }, true);
  recordTool(s, "Read", { file_path: "/p/b.ts" }, true);
  assert.deepEqual(s.log?.files, { "/p/a.ts": 2 });
});
