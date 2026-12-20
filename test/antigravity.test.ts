import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { canonTool, lastReply, runAntigravityHook } from "../src/agents/antigravity.js";
import { withOurs, withoutOurs } from "../src/install.js";
import { loadState } from "../src/state.js";

const NO_LIMITS = { tokens: null, turns: null, steps: null, minutes: null, usd: null, fiveHourPercent: null, weeklyPercent: null };

// Made-up Antigravity CLI hook inputs, shaped as in https://antigravity.google/docs/hooks
function setup(config: unknown): { proj: string; transcript: string } {
  const dir = mkdtempSync(join(tmpdir(), "budgie-agy-"));
  process.env.AGENTBUDGIE_HOME = join(dir, "home");
  mkdirSync(join(dir, "home"), { recursive: true });
  writeFileSync(join(dir, "home", "config.json"), JSON.stringify(config));
  const proj = join(dir, "proj");
  mkdirSync(proj);
  const transcript = join(dir, "transcript.jsonl");
  writeFileSync(transcript, "");
  return { proj, transcript };
}

function base(id: string, proj: string, transcript: string) {
  return { conversationId: id, rootConversationId: id, transcriptPath: transcript, cwd: proj, workspacePaths: [proj] };
}

const cmd = (line: string) => ({ id: `t-${line}`, name: "run_command", args: { CommandLine: line, WaitMsBeforeAsync: 5000 } });

test("Antigravity tools map to the rules' names, with paths made absolute", () => {
  assert.deepEqual(canonTool("run_command", { CommandLine: "ls" }, "/p"), { tool: "Bash", input: { command: "ls" } });
  assert.deepEqual(canonTool("read_file", { Path: "src/a.ts", StartLine: 10, EndLine: 19 }, "/p"),
    { tool: "Read", input: { file_path: resolve("/p/src/a.ts"), offset: 10, limit: 10 } });
  assert.deepEqual(canonTool("edit_file", { Path: "/x/b.ts", Target: "a", Replacement: "b" }, "/p"),
    { tool: "Edit", input: { file_path: resolve("/x/b.ts"), old_string: "a", new_string: "b" } });
  assert.equal(canonTool("write_file", { Path: "b.ts", Content: "x" }, "/p").tool, "Write");
  assert.equal(canonTool("search_web", { query: "x" }, "/p").tool, "search_web");
});

test("Antigravity: a repeated failing command is refused once, the reason goes to the agent", () => {
  const { proj, transcript } = setup({ budget: { ...NO_LIMITS } });
  const b = base("a1", proj, transcript);
  for (let i = 0; i < 3; i++) {
    assert.equal(runAntigravityHook({ ...b, hookEventName: "PreToolUse", toolCall: cmd("npm test") }), undefined);
    runAntigravityHook({ ...b, hookEventName: "PostToolUse", toolCall: cmd("npm test"),
      result: "Command exited with code 1.\n\nCommand output:\n1 failing\n", error: "" });
  }
  const deny = runAntigravityHook({ ...b, hookEventName: "PreToolUse", toolCall: cmd("npm test") }) as any;
  assert.equal(deny.decision, "deny");
  assert.match(deny.reason, /failed/);
  assert.equal(runAntigravityHook({ ...b, hookEventName: "PreToolUse", toolCall: cmd("npm test") }), undefined);  // asked again: let through
});

test("Antigravity: a big command output is rewritten to its cut version, the full one saved", () => {
  const { proj, transcript } = setup({ budget: { ...NO_LIMITS } });
  const out = runAntigravityHook({ ...base("a2", proj, transcript), hookEventName: "PostToolUse", toolCall: cmd("cat big.log"),
    result: `Command exited with code 0.\n\nCommand output:\n${"line\n".repeat(6000)}`, error: "" }) as any;
  assert.match(out.overwriteResult, /^\(agentbudgie shortened this output; the command did run\)/);
  assert.match(out.overwriteResult, /agentbudgie cut/);
  assert.ok(out.overwriteResult.length < 16_000);
  assert.equal(readdirSync(join(process.env.AGENTBUDGIE_HOME!, "outputs", "antigravity-a2")).length, 1);
});

test("Antigravity: at the limit the agent is told before its next model call, tools refused, the next prompt held", () => {
  const { proj, transcript } = setup({ budget: { ...NO_LIMITS, steps: 2 } });
  const b = base("a3", proj, transcript);
  assert.equal(runAntigravityHook({ ...b, hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: "Write the parser" }), undefined);
  for (const line of ["ls", "cat a.ts"]) {
    assert.equal(runAntigravityHook({ ...b, hookEventName: "PreToolUse", toolCall: cmd(line) }), undefined);
    runAntigravityHook({ ...b, hookEventName: "PostToolUse", toolCall: cmd(line), result: "Command exited with code 0.\n\nCommand output:\nok\n" });
  }
  const told = runAntigravityHook({ ...b, hookEventName: "PreInvocation", invocationNum: 1, lastUserInput: "Write the parser" }) as any;
  assert.match(told.injectSteps[0].systemMessage.systemMessage, /used up/);
  assert.equal(told.terminationBehavior, undefined);
  const deny = runAntigravityHook({ ...b, hookEventName: "PreToolUse", toolCall: cmd("ls -la") }) as any;
  assert.equal(deny.decision, "deny");
  runAntigravityHook({ ...b, hookEventName: "Stop", terminationReason: "NO_TOOL_CALL" });
  assert.equal(readdirSync(join(proj, ".agentbudgie")).filter((n) => n.startsWith("savepoint-")).length, 1);
  const held = runAntigravityHook({ ...b, hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: "go on" }) as any;
  assert.equal(held.terminationBehavior, "terminate");
  assert.match(held.injectSteps[0].errorMessage.userMessage, /budget used up/);
  assert.equal(loadState("antigravity-a3")!.turns, 1);
});

test("Antigravity: a subagent's calls count toward its parent's session", () => {
  const { proj, transcript } = setup({ budget: { ...NO_LIMITS } });
  const sub = { ...base("child", proj, transcript), rootConversationId: "a4" };
  runAntigravityHook({ ...sub, hookEventName: "PreToolUse", toolCall: cmd("ls") });
  assert.ok(loadState("antigravity-a4"));
  assert.equal(loadState("antigravity-child"), undefined);
});

test("Antigravity install: one named entry, handlers listed directly for events without a matcher, removed cleanly", () => {
  const theirs = { "my-linter": { PostToolUse: [{ matcher: "run_command", hooks: [{ type: "command", command: "./lint.sh" }] }] } };
  const { next } = withOurs(theirs as any, true, "antigravity");
  assert.equal(next.statusLine, undefined);
  assert.equal(next.hooks, undefined);
  assert.deepEqual(next["my-linter"], theirs["my-linter"]);
  const ours = next.agentbudgie as any;
  assert.equal(ours.PreToolUse[0].matcher, "*");
  assert.equal(ours.PreToolUse[0].hooks[0].timeout, 10);
  assert.match(ours.PreToolUse[0].hooks[0].command, /hook --agent antigravity --agentbudgie$/);
  assert.match(ours.PreInvocation[0].command, /--agentbudgie$/);
  assert.ok(ours.SessionStart && ours.PostToolUse && ours.Stop);
  assert.deepEqual(withoutOurs(next, undefined), theirs);
  assert.deepEqual(withOurs(next, false, "antigravity").next, next);  // init twice: still one entry
});

test("Antigravity: tokens from the transcript, one line per model call, counted once", () => {
  const { proj, transcript } = setup({ budget: { ...NO_LIMITS } });
  const step = (i: number, input: number, cached: number, output: number) => JSON.stringify({ step_index: i, source: "MODEL",
    type: "PLANNER_RESPONSE", status: "DONE", created_at: "2026-12-21T10:00:00Z", model: "gemini-x", input_tokens: input,
    cache_read_tokens: cached, output_tokens: output, tool_calls: [] }) + "\n";
  writeFileSync(transcript, JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "hi" }) + "\n" +
    step(1, 1200, 0, 100) + step(3, 300, 1000, 50));
  const b = base("a5", proj, transcript);
  runAntigravityHook({ ...b, hookEventName: "PreInvocation", invocationNum: 2 });
  runAntigravityHook({ ...b, hookEventName: "PostInvocation", invocationNum: 2 });
  assert.deepEqual(loadState("antigravity-a5")!.tokens, { input: 1500, output: 150, cacheWrite: 0, cacheRead: 1000 });
});

test("Antigravity: the last reply for the save point is the transcript's last model text", () => {
  const { transcript } = setup({ budget: { ...NO_LIMITS } });
  const line = (o: object) => JSON.stringify({ status: "DONE", ...o }) + "\n";
  writeFileSync(transcript, line({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "go" }) +
    line({ step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", content: "", tool_calls: [{ name: "write_file" }] }) +
    line({ step_index: 2, source: "MODEL", type: "PLANNER_RESPONSE", content: "Done: calc.js written; tests left." }) +
    line({ step_index: 3, source: "MODEL", type: "GENERIC", content: "status" }));
  assert.equal(lastReply(transcript), "Done: calc.js written; tests left.");
  assert.equal(lastReply(undefined), undefined);
});
