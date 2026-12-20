import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { canonTool, patchFiles, runCodexHook } from "../src/agents/codex.js";
import { withOurs, withoutOurs } from "../src/install.js";
import { loadState } from "../src/state.js";

const NO_LIMITS = { tokens: null, turns: null, steps: null, minutes: null, usd: null, fiveHourPercent: null, weeklyPercent: null };

// Made-up Codex hook inputs, shaped as Codex 0.179.0 sends them (https://learn.chatgpt.com/docs/hooks)
function setup(config: unknown): { proj: string; rollout: string } {
  const dir = mkdtempSync(join(tmpdir(), "budgie-codex-"));
  process.env.AGENTBUDGIE_HOME = join(dir, "home");
  mkdirSync(join(dir, "home"), { recursive: true });
  writeFileSync(join(dir, "home", "config.json"), JSON.stringify(config));
  const proj = join(dir, "proj");
  mkdirSync(proj);
  const rollout = join(dir, "rollout-2026-12-21T10-00-00-abc.jsonl");
  writeFileSync(rollout, JSON.stringify({ type: "session_meta", payload: {} }) + "\n");
  return { proj, rollout };
}

function tokenCount(input: number, cached: number, output: number, fiveHour: number): string {
  return JSON.stringify({ type: "event_msg", payload: { type: "token_count",
    info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0 } },
    rate_limits: { primary: { used_percent: fiveHour, window_minutes: 300, resets_at: 4_000_000_000 }, secondary: { used_percent: 3, window_minutes: 10_080, resets_at: 4_000_000_000 } } } }) + "\n";
}

const PATCH = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: /abs/b.ts\n+z\n*** End Patch";

test("Codex: apply_patch is an edit of every file it names", () => {
  assert.deepEqual(patchFiles(PATCH, "/p"), [resolve("/p/src/a.ts"), resolve("/abs/b.ts")]);
  const c = canonTool("apply_patch", { command: PATCH }, "/p");
  assert.equal(c.tool, "Edit");
  assert.deepEqual((c.input as any).file_paths, [resolve("/p/src/a.ts"), resolve("/abs/b.ts")]);
  assert.deepEqual(canonTool("Bash", { command: "ls" }, "/p"), { tool: "Bash", input: { command: "ls" } });
});

test("Codex: the same failing command with the same output is stopped as a loop", () => {
  const { proj, rollout } = setup({ budget: { ...NO_LIMITS } });
  const base = { session_id: "c1", transcript_path: rollout, cwd: proj };
  const call = { tool_name: "Bash", tool_input: { command: "npm test" } };
  for (let i = 0; i < 3; i++) {
    assert.equal(runCodexHook({ ...base, ...call, hook_event_name: "PreToolUse" }), undefined);
    runCodexHook({ ...base, ...call, hook_event_name: "PostToolUse", tool_response: "1 failing\n" });
  }
  const deny = runCodexHook({ ...base, ...call, hook_event_name: "PreToolUse" }) as any;
  assert.equal(deny.hookSpecificOutput.permissionDecision, "deny");
  assert.match(deny.hookSpecificOutput.permissionDecisionReason, /identical call/);
});

test("Codex: a big shell output is replaced by its cut version", () => {
  const { proj, rollout } = setup({ budget: { ...NO_LIMITS } });
  const out = runCodexHook({ session_id: "c2", transcript_path: rollout, cwd: proj, hook_event_name: "PostToolUse",
    tool_name: "Bash", tool_input: { command: "cat big.log" }, tool_use_id: "call_9", tool_response: "row\n".repeat(5000) }) as any;
  assert.equal(out.decision, "block");
  assert.match(out.reason, /^\(agentbudgie shortened this output; the command did run\)/);
  assert.match(out.reason, /agentbudgie-output-call_9\.txt/);
  assert.ok(out.reason.length < 16_000);
});

test("Codex: tokens and plan limits from the rollout, a stop, a save point, a held prompt", () => {
  const { proj, rollout } = setup({ budget: { ...NO_LIMITS, tokens: 1000 } });
  const base = { session_id: "c3", transcript_path: rollout, cwd: proj };
  runCodexHook({ ...base, hook_event_name: "UserPromptSubmit", prompt: "Add a health check" });
  appendFileSync(rollout, tokenCount(500, 200, 100, 40));
  appendFileSync(rollout, tokenCount(1400, 600, 300, 42));  // a running total: replaces, not adds
  const note = runCodexHook({ ...base, hook_event_name: "PostToolUse", tool_name: "apply_patch",
    tool_input: { command: PATCH }, tool_response: "Success." }) as any;
  assert.match(note.hookSpecificOutput.additionalContext, /used up/);
  const s = loadState("codex-c3")!;
  assert.deepEqual(s.tokens, { input: 800, output: 300, cacheWrite: 0, cacheRead: 600 });
  assert.equal(s.snapshot?.fiveHourPercent, 42);
  assert.equal(s.snapshot?.weeklyPercent, 3);
  const deny = runCodexHook({ ...base, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } }) as any;
  assert.equal(deny.hookSpecificOutput.permissionDecision, "deny");
  runCodexHook({ ...base, hook_event_name: "Stop", last_assistant_message: "Check added; route not wired yet." });
  const saved = readdirSync(join(proj, ".agentbudgie")).filter((n) => n.startsWith("savepoint-"));
  assert.equal(saved.length, 1);
  const text = readFileSync(join(proj, ".agentbudgie", saved[0]), "utf8");
  assert.match(text, /- src[\\/]a\.ts/);
  assert.match(text, /- (?:[A-Z]:)?[\\/]abs[\\/]b\.ts/);
  assert.match(text, /route not wired yet/);
  const held = runCodexHook({ ...base, hook_event_name: "UserPromptSubmit", prompt: "go on" }) as any;
  assert.equal(held.decision, "block");
  assert.match(held.reason, /budget used up/);
});

test("Codex install: hooks.json with our hooks next to the user's, removed cleanly", () => {
  const theirs = { description: "mine", hooks: { Stop: [{ hooks: [{ type: "command", command: "notify.sh" }] }] } };
  const { next } = withOurs(theirs as any, true, "codex");
  assert.equal(next.statusLine, undefined);
  assert.equal(next.hooks!.Stop.length, 2);
  assert.match(next.hooks!.PreToolUse[0].hooks[0].command!, /hook --agent codex --agentbudgie$/);
  assert.equal(next.hooks!.PreToolUse[0].hooks[0].timeout, 10);
  assert.deepEqual(withoutOurs(next, undefined), theirs);
});
