import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS } from "../src/config.js";
import { freshState, latestSessionId, loadState, updateState } from "../src/state.js";
import { readNewUsage, weighted } from "../src/usage.js";

function reply(id: string, u: Record<string, number>): string {
  return JSON.stringify({ type: "assistant", message: { id, usage: u } }) + "\n";
}

function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "budgie-usage-"));
  process.env.AGENTBUDGIE_HOME = join(d, "home");
  return d;
}

test("counts each reply once, reads only new lines, skips junk", () => {
  const f = join(tmp(), "session.jsonl");
  writeFileSync(f,
    reply("m1", { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 }) +
    reply("m1", { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 }) +
    "not json\n" +
    JSON.stringify({ type: "user", message: { content: "hi" } }) + "\n");
  const s = freshState("x", "claude", 0);
  assert.equal(readNewUsage(s, f), 1);
  assert.deepEqual(s.tokens, { input: 10, output: 5, cacheWrite: 100, cacheRead: 1000 });

  appendFileSync(f, reply("m2", { input_tokens: 1, output_tokens: 2 }));
  assert.equal(readNewUsage(s, f), 1);
  assert.equal(s.tokens.output, 7);
  assert.equal(readNewUsage(s, f), 0);  // nothing new
});

test("a half-written last line waits for the next read", () => {
  const f = join(tmp(), "session.jsonl");
  const line = reply("m1", { output_tokens: 3 });
  writeFileSync(f, line.slice(0, 20));
  const s = freshState("x", "claude", 0);
  assert.equal(readNewUsage(s, f), 0);
  appendFileSync(f, line.slice(20));
  assert.equal(readNewUsage(s, f), 1);
  assert.equal(s.tokens.output, 3);
});

test("a missing file counts nothing and does not throw", () => {
  const s = freshState("x", "claude", 0);
  assert.equal(readNewUsage(s, "/nope/missing.jsonl"), 0);
});

test("weighted tokens count cache reads at a tenth", () => {
  assert.equal(weighted({ input: 10, output: 5, cacheWrite: 100, cacheRead: 1000 }, DEFAULTS.weights), 215);
});

test("state: created, updated, active time ignores long breaks, latest session found", () => {
  tmp();
  updateState("abc", "claude", (s) => { s.turns++; }, 1_000);
  updateState("abc", "claude", (s) => { s.turns++; }, 61_000);          // 1 min later
  const s = updateState("abc", "claude", (s) => { s.steps++; }, 3_661_000);  // an hour later: counts 5 min
  assert.equal(s.turns, 2);
  assert.equal(s.activeMs, 60_000 + 300_000);
  assert.equal(loadState("abc")?.steps, 1);
  assert.equal(latestSessionId(), "abc");
});
