// The Codex, Antigravity CLI and Gemini CLI readers, on made-up logs laid out like each agent's own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as zlib from "node:zlib";
import { record } from "../../src/vitals/builder.js";
import { antigravityReader } from "../../src/vitals/readers/antigravity.js";
import { codexReader } from "../../src/vitals/readers/codex.js";
import { geminiReader } from "../../src/vitals/readers/gemini.js";
import type { Reader } from "../../src/vitals/readers/reader.js";
import { totalToolCalls } from "../../src/vitals/record.js";
import { scanAgent } from "../../src/vitals/scan.js";

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "vitals-agents-"));
}

const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

function readAll(reader: Reader, file: string, id = "s1") {
  const s = reader.newState({ file, id, kind: "main" });
  reader.read(s, 0);
  return record(s);
}

// ---- Codex ----------------------------------------------------------------------------------------

const T = (m: number) => new Date(Date.UTC(2026, 11, 1, 10, m)).toISOString();
const ev = (m: number, payload: object) => ({ timestamp: T(m), type: "event_msg", payload });
const done = (m: number, item: object) => ev(m, { type: "item_completed", item });
const tokens = (m: number, input: number, cached: number, output: number) =>
  ev(m, { type: "token_count", info: { last_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } } });

function codexSession(): unknown[] {
  return [
    { timestamp: T(0), type: "session_meta", payload: { id: "c1", cwd: "/work/shop-api", cli_version: "0.200.0", thread_source: "user" } },
    { timestamp: T(0), type: "turn_context", payload: { model: "gpt-test", effort: "medium", cwd: "/work/shop-api" } },
    done(0, { type: "UserMessage", id: "u0", content: [{ type: "text", text: "<timestamp>written by Codex</timestamp>" }] }),
    done(1, { type: "UserMessage", id: "u1", content: [{ type: "text", text: "The cart total is wrong, please fix it" }] }),
    done(1, { type: "Reasoning", id: "r1" }),
    done(1, { type: "AgentMessage", id: "a1", content: [{ type: "Text", text: "Looking at the cart code." }] }),
    done(2, { type: "CommandExecution", id: "x1", command: ["/bin/zsh", "-lc", "cat src/cart.ts"], cwd: "file:///work/shop-api", status: "completed", exit_code: 0 }),
    tokens(2, 1000, 800, 50),
    done(3, { type: "FileChange", id: "f1", status: "completed", changes: {
      "/work/shop-api/src/cart.ts": { type: "update", unified_diff: "@@ -1,1 +1,1 @@\n-return a - b;\n+return a + b;\n" },
      "/work/shop-api/src/cart.test.ts": { type: "add", content: "test" } } }),
    tokens(3, 1100, 900, 60),
    done(4, { type: "CommandExecution", id: "x2", command: ["/bin/zsh", "-lc", "npm test"], cwd: "file:///work/shop-api", status: "failed", exit_code: 1 }),
    tokens(4, 1200, 1000, 40),
    done(5, { type: "AgentMessage", id: "a2", content: [{ type: "Text", text: "Fixed the total. It works now." }] }),
    tokens(5, 1300, 1100, 30),
    ev(5, { type: "task_complete" }),
    { timestamp: T(6), type: "turn_context", payload: { model: "gpt-test", effort: "high", cwd: "/work/shop-api" } },
    done(6, { type: "UserMessage", id: "u2", content: [{ type: "text", text: "Now add a discount field" }] }),
    tokens(6, 500, 0, 10),
    ev(7, { type: "turn_aborted", reason: "interrupted" }),
    done(8, { type: "ContextCompaction", id: "cc" }),
    { timestamp: T(8), type: "response_item", payload: { type: "custom_tool_call", name: "exec", input: "ignored" } },
  ];
}

/** ~/.codex laid out with one session, one subagent, one imported session and one compressed. */
function codexHome(): { home: string; file: string } {
  const home = tmp();
  const day = join(home, "sessions", "2026", "12", "01");
  mkdirSync(day, { recursive: true });
  const file = join(day, "rollout-2026-12-01T10-00-00-c1.jsonl");
  writeFileSync(file, jsonl(codexSession()));
  writeFileSync(join(day, "rollout-2026-12-01T10-05-00-c2.jsonl"), jsonl([
    { timestamp: T(5), type: "session_meta", payload: { id: "c2", cwd: "/work/shop-api", cli_version: "0.200.0", thread_source: "guardian_review", parent_thread_id: "c1" } },
    { timestamp: T(5), type: "turn_context", payload: { model: "gpt-review", effort: "low" } },
    done(5, { type: "UserMessage", id: "u", content: [{ type: "text", text: "Review this" }] }),
    tokens(5, 100, 0, 5),
  ]));
  writeFileSync(join(day, "rollout-2026-12-01T09-00-00-imported1.jsonl"), jsonl([
    { timestamp: T(0), type: "session_meta", payload: { id: "imported1", cwd: "/work/x" } },
    done(0, { type: "UserMessage", id: "u", content: [{ type: "text", text: "from another agent" }] }),
  ]));
  writeFileSync(join(home, "external_agent_session_imports.json"), JSON.stringify({ records: [{ imported_thread_id: "imported1" }] }));
  return { home, file };
}

test("codex: prompts, replies, tool calls, errors, interrupts and signals", () => {
  const { file } = codexHome();
  const r = readAll(codexReader, file);
  assert.equal(r.agent, "codex");
  assert.equal(r.project, "shop-api");
  assert.equal(r.counts.prompts, 2, "the <timestamp> line is Codex's own");
  assert.equal(r.counts.replies, 5);
  assert.deepEqual(r.counts.toolCalls, { shell: 2, apply_patch: 1 });
  assert.equal(r.counts.toolErrors, 1);
  assert.equal(r.counts.interrupts, 1);
  assert.equal(r.counts.compactions, 1);
  assert.deepEqual(r.counts.tokens, { input: 4 * 200 + 500, cacheRead: 3800, output: 190, cacheWrite: 0 });
  assert.deepEqual(r.fingerprint, { model: "gpt-test", version: "0.200.0", effort: "medium" });
  assert.deepEqual(r.mix.efforts, { medium: 4, high: 1 });
  assert.equal(r.signals.reads, 1, "cat counts as a read");
  assert.equal(r.signals.edits, 2);
  assert.equal(r.signals.blindEdits, 0);
  assert.equal(r.signals.turnsWithEdits, 1);
  assert.equal(r.signals.doneClaims, 1);
  assert.equal(r.signals.doneAfterFail, 1, "said fixed after npm test failed");
});

test("codex: finds sessions, marks subagents, leaves imported sessions out, and reads on from the cache", () => {
  const { home, file } = codexHome();
  const found = codexReader.find(home).map((f) => f.id).sort();
  assert.deepEqual(found, ["c1", "c2"]);
  const vh = tmp();
  const first = scanAgent(codexReader, { root: home, home: vh });
  const sub = first.records.find((r) => r.id === "c2")!;
  assert.equal(sub.kind, "subagent");
  assert.equal(sub.parent, "c1");
  appendFileSync(file, jsonl([done(9, { type: "UserMessage", id: "u3", content: [{ type: "text", text: "Thanks" }] })]));
  const second = scanAgent(codexReader, { root: home, home: vh });
  assert.equal(second.stats.fromCache, 1);
  assert.equal(second.records.find((r) => r.id === "c1")!.counts.prompts, 3);
});

test("codex: a compressed session is read whole when zstd is there", (t) => {
  const home = tmp();
  const day = join(home, "sessions", "2026", "12", "01");
  mkdirSync(day, { recursive: true });
  const plain = join(day, "plain.jsonl");
  writeFileSync(plain, jsonl(codexSession()));
  const file = join(day, "rollout-2026-12-01T10-00-00-z1.jsonl.zst");
  const zstd = (zlib as { zstdCompressSync?: (b: Buffer) => Buffer }).zstdCompressSync;
  if (zstd) writeFileSync(file, zstd(Buffer.from(jsonl(codexSession()))));
  else if (spawnSync("zstd", ["-q", "-o", file, plain]).status !== 0) { t.skip("no zstd here"); return; }
  const vh = tmp();
  const a = scanAgent(codexReader, { root: home, home: vh });
  assert.equal(a.records.length, 1);
  assert.equal(a.records[0].counts.prompts, 2);
  const b = scanAgent(codexReader, { root: home, home: vh });
  assert.equal(b.stats.fromCache, 1);
  assert.equal(b.records[0].counts.prompts, 2, "not counted twice");
});

// ---- Antigravity CLI ------------------------------------------------------------------------------

function antigravityHome(): { home: string; file: string } {
  const home = tmp();
  const logs = join(home, "brain", "a1", ".system_generated", "logs");
  mkdirSync(logs, { recursive: true });
  const file = join(logs, "transcript_full.jsonl");
  const at = (m: number) => `2026-12-01T10:0${m}:00+05:30`;
  writeFileSync(file, jsonl([
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: at(0),
      content: "<USER_REQUEST>\nFix add() in calc.py\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: now\n</ADDITIONAL_METADATA>" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at(1), model: "gemini-test-high",
      input_tokens: 1000, cache_read_tokens: 0, output_tokens: 50, tool_calls: [{ name: "read_file", args: { Path: "/w/calc.py" } }] },
    { step_index: 2, source: "MODEL", type: "GENERIC", status: "DONE", created_at: at(1), content: "def add..." },
    { step_index: 3, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at(2), model: "gemini-test-high",
      input_tokens: 200, cache_read_tokens: 900, output_tokens: 40, tool_calls: [
        { name: "edit_file", args: { Path: "/w/calc.py", Target: "a - b", Replacement: "a + b" } },
        { name: "run_command", args: { CommandLine: "python -m pytest" } }] },
    { step_index: 4, source: "MODEL", type: "GENERIC", status: "DONE", created_at: at(2), content: "edited" },
    { step_index: 5, source: "MODEL", type: "GENERIC", status: "DONE", created_at: at(3), exit_code: 1, content: "1 failed" },
    { step_index: 6, source: "SYSTEM_SDK", type: "SYSTEM_MESSAGE", status: "DONE", created_at: at(3), content: "note" },
    { step_index: 7, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at(4), model: "gemini-test-high",
      input_tokens: 300, cache_read_tokens: 1000, output_tokens: 30, tool_calls: [{ name: "run_command", args: { CommandLine: "python -m pytest" } }] },
    { step_index: 8, source: "MODEL", type: "GENERIC", status: "ERROR", created_at: at(4), error: "x", content: "error" },
    { step_index: 9, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at(5), model: "gemini-test-high",
      input_tokens: 300, cache_read_tokens: 1100, output_tokens: 60, content: "Fixed `add()`. It works now." },
  ]));
  return { home, file };
}

test("antigravity: steps, results in order, effort from the model name", () => {
  const { home, file } = antigravityHome();
  assert.deepEqual(antigravityReader.find(home).map((f) => f.id), ["a1"]);
  const r = readAll(antigravityReader, file, "a1");
  assert.equal(r.agent, "antigravity-cli");
  assert.equal(r.counts.prompts, 1);
  assert.equal(r.counts.replies, 4);
  assert.deepEqual(r.counts.toolCalls, { read_file: 1, edit_file: 1, run_command: 2 });
  assert.equal(r.counts.toolErrors, 2, "exit 1, then a step that failed");
  assert.deepEqual(r.counts.tokens, { input: 1800, cacheRead: 3000, output: 180, cacheWrite: 0 });
  assert.deepEqual(r.fingerprint, { model: "gemini-test", version: "unknown", effort: "high" });
  assert.equal(r.project, "unknown", "Antigravity doesn't log the folder");
  assert.equal(r.signals.blindEdits, 0, "the file was read first");
  assert.equal(r.signals.doneClaims, 1);
  assert.equal(r.signals.doneAfterFail, 1);
});

test("antigravity: a transcript that grows is read again whole, not counted twice", () => {
  const { home, file } = antigravityHome();
  const vh = tmp();
  scanAgent(antigravityReader, { root: home, home: vh });
  appendFileSync(file, jsonl([{ step_index: 10, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE",
    created_at: "2026-12-01T10:09:00+05:30", content: "<USER_REQUEST>\nthanks\n</USER_REQUEST>" }]));
  const r = scanAgent(antigravityReader, { root: home, home: vh }).records[0];
  assert.equal(r.counts.prompts, 2);
  assert.equal(r.counts.replies, 4);
});

// ---- Gemini CLI -----------------------------------------------------------------------------------

function geminiHome(): { home: string; file: string } {
  const home = tmp();
  const proj = join(home, "tmp", "abc123");
  mkdirSync(join(proj, "chats"), { recursive: true });
  writeFileSync(join(proj, ".project_root"), "/work/notes-app\n");
  const file = join(proj, "chats", "session-2026-12-01T10-00-g1.json");
  const at = (m: number) => new Date(Date.UTC(2026, 11, 1, 10, m)).toISOString();
  writeFileSync(file, JSON.stringify({ sessionId: "g1", startTime: at(0), messages: [
    { id: "m1", timestamp: at(0), type: "user", content: "Rename the save button" },
    { id: "m2", timestamp: at(1), type: "gemini", model: "gemini-test", content: "Reading the file.",
      tokens: { input: 1000, output: 40, cached: 600, thoughts: 10 },
      toolCalls: [{ id: "t1", name: "read_file", args: { absolute_path: "/work/notes-app/src/save.tsx" }, status: "success" }] },
    { id: "m3", timestamp: at(2), type: "gemini", model: "gemini-test", content: "",
      tokens: { input: 1200, output: 30, cached: 900, thoughts: 0 },
      toolCalls: [
        { id: "t2", name: "replace", args: { file_path: "/work/notes-app/src/save.tsx", old_string: "Save", new_string: "Keep" }, status: "success" },
        { id: "t3", name: "run_shell_command", args: { command: "npm test" }, status: "error" }] },
    { id: "m4", timestamp: at(3), type: "info", content: "Request cancelled." },
    { id: "m5", timestamp: at(4), type: "error", content: "quota" },
    { id: "m6", timestamp: at(5), type: "user", content: [{ text: "try again" }] },
  ] }));
  return { home, file };
}

test("gemini: messages, tool calls with their status, the folder from .project_root", () => {
  const { home, file } = geminiHome();
  assert.deepEqual(geminiReader.find(home).map((f) => f.id), ["session-2026-12-01T10-00-g1"]);
  const r = readAll(geminiReader, file);
  assert.equal(r.agent, "gemini-cli");
  assert.equal(r.project, "notes-app");
  assert.equal(r.counts.prompts, 2);
  assert.equal(r.counts.replies, 2);
  assert.equal(totalToolCalls(r.counts), 3);
  assert.equal(r.counts.toolErrors, 1);
  assert.equal(r.counts.interrupts, 1);
  assert.equal(r.counts.apiErrors, 1);
  assert.deepEqual(r.counts.tokens, { input: 700, cacheRead: 1500, output: 80, cacheWrite: 0 });
  assert.deepEqual(r.fingerprint, { model: "gemini-test", version: "unknown", effort: "unknown" });
  assert.equal(r.signals.blindEdits, 0);
  assert.equal(r.signals.checkFails, 1);
});

test("gemini: the chat file is rewritten whole as it goes on, and is read again whole", () => {
  const { home, file } = geminiHome();
  const vh = tmp();
  const a = scanAgent(geminiReader, { root: home, home: vh }).records[0];
  writeFileSync(file, "{ half written");
  const b = scanAgent(geminiReader, { root: home, home: vh });
  assert.equal(b.stats.unread, 1);
  assert.equal(b.records.length, 0);
  geminiHome();   // a fresh copy elsewhere; put the whole file back here
  writeFileSync(file, JSON.stringify({ messages: [{ id: "m1", timestamp: "2026-12-01T10:00:00Z", type: "user", content: "one" },
                                                   { id: "m2", timestamp: "2026-12-01T10:01:00Z", type: "user", content: "two" }] }));
  const c = scanAgent(geminiReader, { root: home, home: vh }).records[0];
  assert.equal(c.counts.prompts, 2);
  assert.ok(a.counts.prompts === 2);
});

test("codex: an rg search's output counts as looking at the files it showed", () => {
  const dir = tmp();
  const file = join(dir, "rollout-2026-12-01T10-00-00-s9.jsonl");
  const sh = (m: number, id: string, cmd: string, out: string, code = 0) =>
    done(m, { type: "CommandExecution", id, command: ["/bin/zsh", "-lc", cmd], cwd: "file:///work/shop-api",
              status: code ? "failed" : "completed", exit_code: code, aggregated_output: out });
  const patch = (m: number, id: string, path: string) =>
    done(m, { type: "FileChange", id, status: "completed", changes: { [path]: { type: "update", unified_diff: "@@ -1 +1 @@\n-a\n+b\n" } } });
  writeFileSync(file, jsonl([
    { timestamp: T(0), type: "session_meta", payload: { id: "s9", cwd: "/work/shop-api", cli_version: "0.200.0", thread_source: "user" } },
    { timestamp: T(0), type: "turn_context", payload: { model: "gpt-test", effort: "medium", cwd: "/work/shop-api" } },
    done(1, { type: "UserMessage", id: "u1", content: [{ type: "text", text: "Rename total to sum" }] }),
    sh(2, "x1", "rg -n total src", "src/cart.ts:4:  return total;\nsrc/order.ts:9:const total = 0;\n"),
    patch(3, "f1", "/work/shop-api/src/cart.ts"),
    patch(3, "f2", "/work/shop-api/src/order.ts"),
    patch(4, "f3", "/work/shop-api/src/tax.ts"),
  ]));
  const r = readAll(codexReader, file, "s9");
  assert.equal(r.signals.edits, 3);
  assert.equal(r.signals.blindEdits, 1, "tax.ts was never shown");
});
