import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS } from "../src/config.js";
import { buildReport, formatReport, sessionFile, withSubagents } from "../src/report.js";

// Made-up session files: a main session with a subagent, written the way Claude Code writes them.
function fixture(): { main: string } {
  process.env.AGENTBUDGIE_HOME = mkdtempSync(join(tmpdir(), "budgie-report-home-"));
  const dir = mkdtempSync(join(tmpdir(), "budgie-report-"));
  const main = join(dir, "sess-1.jsonl");
  const at = (min: number) => new Date(Date.UTC(2026, 11, 20, 10, min)).toISOString();
  const reply = (id: string, out: number, min: number, content: unknown[] = []) =>
    ({ type: "assistant", timestamp: at(min), cwd: "/work/demo-app", message: { id, content, usage: { input_tokens: 10, output_tokens: out, cache_read_input_tokens: 1000 } } });
  const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
  const result = (id: string, text: string, min: number, isError = false) =>
    ({ type: "user", timestamp: at(min), message: { content: [{ type: "tool_result", tool_use_id: id, content: text, is_error: isError }] } });
  const lines = [
    { type: "ai-title", aiTitle: "Demo task", sessionId: "sess-1" },
    reply("m1", 100, 0, [use("t1", "Read", { file_path: "/work/demo-app/a.ts" })]),
    reply("m1", 100, 0, [use("t1", "Read", { file_path: "/work/demo-app/a.ts" })]),  // the same reply on two lines
    result("t1", "x".repeat(4_000), 1),
    reply("m2", 50, 2, [use("t2", "Read", { file_path: "/work/demo-app/a.ts" })]),
    result("t2", "x".repeat(4_000), 3),
    reply("m3", 50, 4, [use("t3", "Bash", { command: "npm test" })]),
    result("t3", "Exit code 1\nFAIL", 5, true),
    { type: "cost-state", totalCostUSD: 0.5, startTime: 1 },
    { type: "cost-state", totalCostUSD: 1.25, startTime: 1 },  // the same run, adding up
    { type: "cost-state", totalCostUSD: 0.75, startTime: 2 },  // resumed: a new run
  ];
  writeFileSync(main, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  mkdirSync(join(dir, "sess-1", "subagents"), { recursive: true });
  const sub = [reply("s1", 30, 6, [use("u1", "Grep", { pattern: "x" })]), result("u1", "y".repeat(800), 7)];
  writeFileSync(join(dir, "sess-1", "subagents", "agent-1.jsonl"), sub.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return { main };
}

test("report: tokens counted once per reply, subagents included, tools, re-reads and cost", async () => {
  const { main } = fixture();
  const files = withSubagents(main);
  assert.equal(files.length, 2);
  assert.equal(sessionFile(files), main);
  const r = await buildReport(files, DEFAULTS);
  assert.equal(r.sessions, 1);
  assert.equal(r.subagentFiles, 1);
  assert.deepEqual(r.tokens, { input: 40, output: 230, cacheWrite: 0, cacheRead: 4000 });
  assert.equal(r.calls, 4);
  assert.deepEqual(r.tools.Read, { calls: 2, errors: 0, chars: 8_000 });
  assert.equal(r.tools.Bash.errors, 1);
  assert.equal(r.waste.rereads, 1);
  assert.equal(r.waste.rereadChars, 4_000);
  assert.equal(r.costUsd, 2);
  assert.equal(r.costliest[0].title, "Demo task");
  assert.equal(r.costliest[0].project, "demo-app");
  const text = formatReport(r, "test");
  assert.match(text, /Read +2 calls/);
  assert.match(text, /unchanged re-reads +1/);
  assert.match(text, /about \$2\.00/);
});

test("report with a window counts only what happened inside it", async () => {
  const { main } = fixture();
  const since = Date.UTC(2026, 11, 20, 10, 3, 30);
  const r = await buildReport(withSubagents(main), DEFAULTS, since);
  assert.equal(r.calls, 2);  // the Bash call and the subagent's call
  assert.deepEqual(r.tokens, { input: 20, output: 80, cacheWrite: 0, cacheRead: 2000 });
  assert.match(formatReport(r, "window"), /not shown for a date range/);
});

test("report: cuts the agent went back for don't count as saved; cuts from before 0.1.1 never do", async () => {
  const { main } = fixture();
  const dir = join(process.env.AGENTBUDGIE_HOME!, "sessions");
  mkdirSync(dir, { recursive: true });
  const caught = (c: Record<string, number>) => ({ reads: {}, noted: [], caught: { loops: 0, failures: 0, rereads: 0, ...c } });
  writeFileSync(join(dir, "sess-1.json"), JSON.stringify({ id: "sess-1", guards: {
    main: caught({ trims: 3, trimmedChars: 40_000, wentBack: 1, wentBackChars: 12_000 }),
    old: caught({ trims: 2, trimmedChars: 8_000 }),   // a guard written before 0.1.1: no wentBack field
  } }));
  const text = formatReport(await buildReport(withSubagents(main), DEFAULTS), "test");
  // only the 3 cuts made since 0.1.1 count: 40k characters cut, 12k of them read again, so 28k stayed saved
  assert.match(text, /cut 3 big outputs; the agent went back for 1 of them, so ~7k tokens stayed saved \(~10k cut\)/);
  assert.match(text, /and 2 cuts from before 0\.1\.1 \(~2k tokens\): not counted as saved/);
  // a report with only old cuts claims no savings at all
  writeFileSync(join(dir, "sess-1.json"), JSON.stringify({ id: "sess-1", guards: { old: caught({ trims: 2, trimmedChars: 8_000 }) } }));
  const oldOnly = formatReport(await buildReport(withSubagents(main), DEFAULTS), "test");
  assert.doesNotMatch(oldOnly, /stayed saved/);
  assert.match(oldOnly, /  2 cuts from before 0\.1\.1/);
  writeFileSync(join(dir, "sess-1.json"), JSON.stringify({ id: "sess-1", guards: {
    main: caught({ trims: 3, trimmedChars: 40_000, wentBack: 1, wentBackChars: 12_000 }),
    old: caught({ trims: 2, trimmedChars: 8_000 }),
  } }));
  const r = await buildReport(withSubagents(main), DEFAULTS);
  assert.equal(r.guarded?.trimmedChars, 48_000);
  assert.equal(r.guarded?.wentBackChars, 12_000);
});
