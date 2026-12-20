import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { canonTool, runGeminiHook } from "../src/agents/gemini.js";
import { withOurs, withoutOurs } from "../src/install.js";
import { loadState } from "../src/state.js";

const NO_LIMITS = { tokens: null, turns: null, steps: null, minutes: null, usd: null, fiveHourPercent: null, weeklyPercent: null };

// Made-up Gemini CLI hook inputs, shaped as in https://geminicli.com/docs/hooks/reference/
function setup(config: unknown): { proj: string; transcript: string } {
  const dir = mkdtempSync(join(tmpdir(), "budgie-gemini-"));
  process.env.AGENTBUDGIE_HOME = join(dir, "home");
  mkdirSync(join(dir, "home"), { recursive: true });
  writeFileSync(join(dir, "home", "config.json"), JSON.stringify(config));
  const proj = join(dir, "proj");
  mkdirSync(proj);
  const transcript = join(dir, "session-2026-12-21T10-15-abcd1234.jsonl");
  writeFileSync(transcript, JSON.stringify({ sessionId: "g1", kind: "main" }) + "\n");
  return { proj, transcript };
}

function geminiReply(id: string, input: number, output: number, cached: number): string {
  return JSON.stringify({ id, type: "gemini", content: "", tokens: null }) + "\n" +  // written first without tokens
    JSON.stringify({ id, type: "gemini", content: "", model: "gemini-x", tokens: { input, output, cached, thoughts: 5, tool: 0, total: input + output } }) + "\n";
}

test("Gemini tools map to the rules' names, with paths made absolute", () => {
  assert.deepEqual(canonTool("run_shell_command", { command: "ls" }, "/p"), { tool: "Bash", input: { command: "ls" } });
  assert.deepEqual(canonTool("read_file", { file_path: "src/a.ts" }, "/p"), { tool: "Read", input: { file_path: resolve("/p/src/a.ts"), offset: undefined, limit: undefined } });
  assert.equal(canonTool("replace", { file_path: "/x/b.ts" }, "/p").tool, "Edit");
  assert.equal(canonTool("write_file", { file_path: "b.ts" }, "/p").tool, "Write");
  assert.equal(canonTool("glob", { pattern: "*" }, "/p").tool, "glob");
});

test("Gemini: a repeated failing command is refused once, the reason goes to the agent", () => {
  const { proj, transcript } = setup({ budget: { ...NO_LIMITS } });
  const base = { session_id: "g1", transcript_path: transcript, cwd: proj };
  const call = { tool_name: "run_shell_command", tool_input: { command: "npm test" } };
  for (let i = 0; i < 3; i++) {
    assert.equal(runGeminiHook({ ...base, ...call, hook_event_name: "BeforeTool" }), undefined);
    runGeminiHook({ ...base, ...call, hook_event_name: "AfterTool", tool_response: { llmContent: "Output: 1 failing\nExit Code: 1" } });
  }
  const deny = runGeminiHook({ ...base, ...call, hook_event_name: "BeforeTool" }) as any;
  assert.equal(deny.decision, "deny");
  assert.match(deny.reason, /failed/);
  assert.equal(runGeminiHook({ ...base, ...call, hook_event_name: "BeforeTool" }), undefined);  // asked again: let through
});

test("Gemini: an unchanged file read again is refused once", () => {
  const { proj, transcript } = setup({ budget: { ...NO_LIMITS } });
  writeFileSync(join(proj, "a.ts"), "const a = 1;\n");
  const base = { session_id: "g2", transcript_path: transcript, cwd: proj };
  const read = { tool_name: "read_file", tool_input: { file_path: "a.ts" } };
  runGeminiHook({ ...base, ...read, hook_event_name: "BeforeTool" });
  runGeminiHook({ ...base, ...read, hook_event_name: "AfterTool", tool_response: { llmContent: "const a = 1;" } });
  const deny = runGeminiHook({ ...base, ...read, hook_event_name: "BeforeTool" }) as any;
  assert.equal(deny.decision, "deny");
  assert.match(deny.reason, /already read/);
});

test("Gemini: a big shell output is replaced by its cut version, the full one saved", () => {
  const { proj, transcript } = setup({ budget: { ...NO_LIMITS } });
  const out = runGeminiHook({ session_id: "g3", transcript_path: transcript, cwd: proj, hook_event_name: "AfterTool",
    tool_name: "run_shell_command", tool_input: { command: "cat big.log" },
    tool_response: { llmContent: `Output: ${"line\n".repeat(6000)}` } }) as any;
  assert.equal(out.decision, "deny");
  assert.match(out.reason, /^\(agentbudgie shortened this output; the command did run\)/);
  assert.match(out.reason, /agentbudgie cut/);
  assert.ok(out.reason.length < 16_000);
  assert.equal(readdirSync(join(process.env.AGENTBUDGIE_HOME!, "outputs", "gemini-g3")).length, 1);
});

test("Gemini: tokens from the chat file, a prompt held at the limit, a save point at the end of the turn", () => {
  const { proj, transcript } = setup({ budget: { ...NO_LIMITS, tokens: 1000 } });
  const base = { session_id: "g4", transcript_path: transcript, cwd: proj };
  runGeminiHook({ ...base, hook_event_name: "BeforeAgent", prompt: "Write the parser" });
  appendFileSync(transcript, geminiReply("r1", 900, 600, 400));
  // after a tool: over the limit, so the agent is told once (there's no batch event in Gemini CLI)
  const note = runGeminiHook({ ...base, hook_event_name: "AfterTool", tool_name: "glob", tool_input: { pattern: "*" }, tool_response: { llmContent: "a.ts" } }) as any;
  assert.match(note.hookSpecificOutput.additionalContext, /used up/);
  const s = loadState("gemini-g4")!;
  assert.deepEqual(s.tokens, { input: 500, output: 605, cacheWrite: 0, cacheRead: 400 });
  const deny = runGeminiHook({ ...base, hook_event_name: "BeforeTool", tool_name: "glob", tool_input: { pattern: "**" } }) as any;
  assert.equal(deny.decision, "deny");
  runGeminiHook({ ...base, hook_event_name: "AfterAgent", prompt: "Write the parser", prompt_response: "Parser half done; tests left." });
  assert.equal(readdirSync(join(proj, ".agentbudgie")).filter((n) => n.startsWith("savepoint-")).length, 1);
  const held = runGeminiHook({ ...base, hook_event_name: "BeforeAgent", prompt: "go on" }) as any;
  assert.equal(held.continue, false);
  assert.match(held.stopReason, /budget used up/);
});

test("Gemini install: hooks with a name and a timeout in ms, removed cleanly", () => {
  const theirs = { model: { name: "x" }, hooks: { BeforeTool: [{ matcher: "write_file", hooks: [{ type: "command", command: "mine.sh" }] }] } };
  const { next } = withOurs(theirs as any, true, "gemini");
  assert.equal(next.statusLine, undefined);  // no status line in Gemini CLI
  assert.equal(next.hooks!.BeforeTool.length, 2);
  const ours = next.hooks!.BeforeTool[1] as any;
  assert.equal(ours.matcher, ".*");
  assert.equal(ours.hooks[0].name, "agentbudgie");
  assert.equal(ours.hooks[0].timeout, 10_000);
  assert.match(ours.hooks[0].command, /hook --agent gemini --agentbudgie$/);
  assert.ok(next.hooks!.AfterAgent && next.hooks!.BeforeAgent && next.hooks!.SessionStart && next.hooks!.PreCompress);
  assert.deepEqual(withoutOurs(next, undefined), theirs);
});
