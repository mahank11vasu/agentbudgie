import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHook, runStatusLine } from "../src/agents/claude.js";
import { loadState } from "../src/state.js";

function setup(config: unknown): { dir: string; transcript: string } {
  const dir = mkdtempSync(join(tmpdir(), "budgie-claude-"));
  process.env.AGENTBUDGIE_HOME = join(dir, "home");
  mkdirSync(join(dir, "home"), { recursive: true });
  writeFileSync(join(dir, "home", "config.json"), JSON.stringify(config));
  const transcript = join(dir, "session.jsonl");
  writeFileSync(transcript, "");
  return { dir, transcript };
}

function reply(id: string, output: number): string {
  return JSON.stringify({ type: "assistant", message: { id, usage: { input_tokens: 0, output_tokens: output } } }) + "\n";
}

const NO_LIMITS = { tokens: null, turns: null, steps: null, minutes: null, usd: null, fiveHourPercent: null, weeklyPercent: null };

test("tool calls are allowed under budget and refused at it, with a reason", () => {
  const { dir, transcript } = setup({ budget: { ...NO_LIMITS, tokens: 1000 } });
  const base = { session_id: "s1", transcript_path: transcript, cwd: dir };
  assert.equal(runHook({ ...base, hook_event_name: "PreToolUse", tool_name: "Bash" }), undefined);
  appendFileSync(transcript, reply("m1", 1200));
  const out = runHook({ ...base, hook_event_name: "PreToolUse", tool_name: "Bash" }) as any;
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /1\.2k of 1k tokens/);
  assert.equal(loadState("s1")?.steps, 1);
});

test("PostToolBatch: heads-up, then a wrap-up note at the limit, a hard stop only after repeated refusals", () => {
  const { dir, transcript } = setup({ budget: { ...NO_LIMITS, tokens: 1000 } });
  const base = { session_id: "s2", transcript_path: transcript, cwd: dir };
  const batch = { ...base, hook_event_name: "PostToolBatch" };
  appendFileSync(transcript, reply("m1", 850));
  const warn = runHook(batch) as any;
  assert.match(warn.hookSpecificOutput.additionalContext, /heads-up at 80%/);
  assert.equal(runHook(batch), undefined);  // same level is not repeated
  appendFileSync(transcript, reply("m2", 200));
  const note = runHook(batch) as any;
  assert.match(note.hookSpecificOutput.additionalContext, /used up/);  // the agent may still answer
  assert.ok(loadState("s2")?.stopped);
  // three tools asked for at once: one try, not three
  for (let i = 0; i < 3; i++) runHook({ ...base, hook_event_name: "PreToolUse" });
  assert.equal(runHook(batch), undefined);
  // it keeps trying tools, round after round: the loop is stopped, with a save point
  runHook({ ...base, hook_event_name: "PreToolUse" });
  assert.equal(runHook(batch), undefined);
  runHook({ ...base, hook_event_name: "PreToolUse" });
  const stop = runHook(batch) as any;
  assert.equal(stop.decision, "block");
  assert.equal(readdirSync(join(dir, ".agentbudgie")).filter((n) => n.startsWith("savepoint-")).length, 1);
});

test("a prompt over the turn limit is held back for the user", () => {
  const { dir, transcript } = setup({ budget: { ...NO_LIMITS, turns: 2 } });
  const base = { session_id: "s3", transcript_path: transcript, cwd: dir, hook_event_name: "UserPromptSubmit" };
  runHook(base);
  runHook(base);
  const out = runHook(base) as any;
  assert.equal(out.decision, "block");
  assert.match(out.reason, /2 of 2 prompts/);
  assert.equal(loadState("s3")?.turns, 2);
});

test("a finished subagent's tokens are added once", () => {
  const { dir, transcript } = setup({ budget: { ...NO_LIMITS, tokens: 1_000_000 } });
  const sub = join(dir, "agent.jsonl");
  writeFileSync(sub, reply("a1", 300) + reply("a2", 200));
  const input = { session_id: "s4", transcript_path: transcript, cwd: dir, hook_event_name: "SubagentStop",
    agent_id: "ag1", agent_transcript_path: sub };
  runHook(input);
  runHook(input);
  assert.equal(loadState("s4")?.tokens.output, 500);
});

test("project config can switch agentbudgie off", () => {
  const { dir, transcript } = setup({ budget: { ...NO_LIMITS, steps: 0 } });
  writeFileSync(join(dir, ".agentbudgie.json"), JSON.stringify({ enabled: false }));
  assert.equal(runHook({ session_id: "s5", transcript_path: transcript, cwd: dir, hook_event_name: "PreToolUse" }), undefined);
});

test("odd input gets no answer", () => {
  setup({});
  assert.equal(runHook({}), undefined);
  assert.equal(runHook({ session_id: "x" }), undefined);
});

test("status line saves the plan limit % and shows a short line", () => {
  const { dir, transcript } = setup({ budget: { ...NO_LIMITS, fiveHourPercent: 90 } });
  const line = runStatusLine({ session_id: "s6", transcript_path: transcript, cwd: dir,
    rate_limits: { five_hour: { used_percentage: 42.4, resets_at: Date.now() / 1000 + 3600 } } });
  assert.match(line, /5h 42%/);
  assert.equal(loadState("s6")?.snapshot?.fiveHourPercent, 42.4);
  const deny = runHook({ session_id: "s6", transcript_path: transcript, cwd: dir, hook_event_name: "PreToolUse" });
  assert.equal(deny, undefined);  // 42% is under the 90% stop
});

test("Step 2 through the hooks: a loop is refused, a big Bash output is trimmed and saved", () => {
  const { dir, transcript } = setup({ budget: { ...NO_LIMITS } });
  const base = { session_id: "s7", transcript_path: transcript, cwd: dir, scratchpad_dir: join(dir, "scratch") };
  const call = { tool_name: "Bash", tool_input: { command: "cat build.log" } };
  for (let i = 0; i < 3; i++) {
    assert.equal(runHook({ ...base, ...call, hook_event_name: "PreToolUse" }), undefined);
    runHook({ ...base, ...call, hook_event_name: "PostToolUse", tool_use_id: `t${i}`,
      tool_response: { stdout: "same", stderr: "", interrupted: false, isImage: false } });
  }
  const deny = runHook({ ...base, ...call, hook_event_name: "PreToolUse" }) as any;
  assert.equal(deny.hookSpecificOutput.permissionDecision, "deny");
  assert.match(deny.hookSpecificOutput.permissionDecisionReason, /identical call/);

  const trimmed = runHook({ ...base, tool_name: "Bash", tool_input: { command: "cat huge.log" }, tool_use_id: "big1",
    hook_event_name: "PostToolUse", tool_response: { stdout: "y\n".repeat(11_000), stderr: "", interrupted: false, isImage: false } }) as any;
  const out = trimmed.hookSpecificOutput.updatedToolOutput;
  assert.ok(out.stdout.length < 16_000);
  assert.match(out.stdout, /agentbudgie-output-big1\.txt/);
  assert.ok(existsSync(join(dir, "scratch", "agentbudgie-output-big1.txt")));
  assert.equal(loadState("s7")?.guards?.main.caught.trims, 1);
});

test("a big text result gets a note once; a big image doesn't", () => {
  const { dir, transcript } = setup({ budget: { ...NO_LIMITS } });
  const base = { session_id: "s-note", transcript_path: transcript, cwd: dir, hook_event_name: "PostToolUse" };
  const image = runHook({ ...base, tool_name: "Read", tool_input: { file_path: join(dir, "shot.png") },
    tool_response: { type: "image", file: { base64: "A".repeat(90_000), type: "image/png" } } });
  assert.equal(image, undefined);
  const text = runHook({ ...base, tool_name: "Grep", tool_input: { pattern: "x" }, tool_response: { content: "x".repeat(90_000) } }) as any;
  assert.match(text.hookSpecificOutput.additionalContext, /about 90k characters/);
  assert.equal(runHook({ ...base, tool_name: "Grep", tool_input: { pattern: "y" }, tool_response: { content: "y".repeat(90_000) } }), undefined);
});
