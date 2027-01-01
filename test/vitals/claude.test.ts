import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLines } from "../../src/vitals/lines.js";
import { claudeRecord, findClaudeFiles, newClaudeState, readClaude } from "../../src/vitals/readers/claude.js";
import { totalToolCalls } from "../../src/vitals/record.js";
import { cachePath, scanClaude } from "../../src/vitals/scan.js";
import { pickSessions, sessionsTable } from "../../src/vitals/sessions.js";
import { main } from "../../src/vitals/cli.js";

const FIXTURES = join(process.cwd(), "test", "vitals", "fixtures", "claude");
const BASIC = join(FIXTURES, "basic.jsonl");

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "vitals-test-"));
}

/** A log folder laid out like Claude Code's: <root>/<project>/<session>.jsonl and its subagents. */
function logRoot(): { root: string; main: string; sub: string } {
  const root = tmp();
  const proj = join(root, "-work-shop-api");
  mkdirSync(join(proj, "s1", "subagents"), { recursive: true });
  const main = join(proj, "s1.jsonl");
  const sub = join(proj, "s1", "subagents", "agent-a1.jsonl");
  copyFileSync(BASIC, main);
  writeFileSync(sub, readFileSync(BASIC, "utf8").split("\n").slice(2, 6).join("\n") + "\n");
  return { root, main, sub };
}

function readAll(file: string) {
  const s = newClaudeState({ file, id: "s1", kind: "main" });
  readClaude(s, 0);
  return claudeRecord(s);
}

test("counts a session the way the log means it", () => {
  const r = readAll(BASIC);
  const c = r.counts;
  assert.equal(c.prompts, 3, "typed prompt, old-style prompt, slash command; not notifications, pictures, command output or summaries");
  assert.equal(c.replies, 3, "a reply split over several lines counts once; error placeholders don't count");
  assert.deepEqual(c.toolCalls, { Read: 1, Bash: 1, mcp: 1 });
  assert.equal(c.toolErrors, 1);
  assert.equal(c.interrupts, 2, "both ways an interrupt is written");
  assert.equal(c.compactions, 1);
  assert.equal(c.apiErrors, 1);
  assert.deepEqual(c.tokens, { input: 14, output: 51, cacheRead: 300, cacheWrite: 20 }, "the last usage of each reply");
  assert.deepEqual(r.fingerprint, { model: "claude-opus-5-5", version: "2.1.301", effort: "high" });
  assert.deepEqual(r.mix.models, { "claude-opus-5-5": 2, "claude-sonnet-5-5": 1 });
  assert.equal(r.project, "shop-api");
  assert.equal(r.start, "2026-12-01T10:00:00.000Z");
  assert.equal(r.end, "2026-12-01T10:20:40.000Z");
  assert.equal(r.activeMinutes, 1.23, "the 19-minute gap is left out");
});

test("the record holds no prompt or reply text", () => {
  const json = JSON.stringify(readAll(BASIC));
  for (const text of ["fix the failing test", "wrong file", "Looking.", "npm test", "secret prompt text", "a.ts"]) {
    assert.ok(!json.includes(text), `record contains "${text}"`);
  }
});

test("reading on from an offset gives the same counts as reading at once", () => {
  const dir = tmp();
  const file = join(dir, "s.jsonl");
  const text = readFileSync(BASIC, "utf8");
  const lines = text.split("\n");
  // Cut inside a reply (its blocks are on lines 4-6) and halfway through a line.
  const head = lines.slice(0, 5).join("\n") + "\n" + lines[5].slice(0, 40);
  writeFileSync(file, head);
  const s = newClaudeState({ file, id: "s1", kind: "main" });
  const off = readClaude(s, 0);
  assert.equal(off, Buffer.byteLength(lines.slice(0, 5).join("\n") + "\n"), "stops before the half-written line");
  const cached = JSON.parse(JSON.stringify(s));   // as it comes back from the cache
  appendFileSync(file, text.slice(head.length));
  readClaude(cached, off);
  assert.deepEqual(claudeRecord(cached).counts, readAll(BASIC).counts);
});

test("lines longer than a read chunk, with multi-byte text, and CRLF endings", () => {
  const dir = tmp();
  const file = join(dir, "big.txt");
  const long = "é".repeat(700_000);   // 1.4 MB: spans two chunks
  writeFileSync(file, `one\r\n${long}\nthree\npartial`);
  const got: string[] = [];
  const off = readLines(file, 0, (l) => got.push(l));
  assert.deepEqual(got, ["one", long, "three"]);
  assert.equal(off, Buffer.byteLength(`one\r\n${long}\nthree\n`));
});

test("finds main sessions and subagent runs", () => {
  const { root, main, sub } = logRoot();
  const files = findClaudeFiles(root).sort((a, b) => a.file.localeCompare(b.file));
  assert.deepEqual(files, [
    { file: sub, id: "agent-a1", kind: "subagent", parent: "s1" },
    { file: main, id: "s1", kind: "main" },
  ].sort((a, b) => a.file.localeCompare(b.file)));
  assert.deepEqual(findClaudeFiles(join(root, "missing")), []);
});

test("the cache: second run reads nothing, new lines are read on, a shorter file is read again", () => {
  const { root, main } = logRoot();
  const home = tmp();
  const first = scanClaude({ root, home });
  assert.equal(first.stats.read, 2);
  const again = scanClaude({ root, home });
  assert.equal(again.stats.read, 0);
  assert.equal(again.stats.fromCache, 2);
  assert.deepEqual(again.records, first.records);

  appendFileSync(main, JSON.stringify({ type: "user", message: { content: "one more thing" }, origin: { kind: "human" },
    timestamp: "2026-12-01T10:21:00.000Z" }) + "\n");
  const more = scanClaude({ root, home });
  assert.equal(more.stats.read, 1);
  assert.ok(more.stats.readBytes < 200, "only the new line is read");
  assert.equal(more.records.find((r) => r.kind === "main")!.counts.prompts, 4);

  writeFileSync(main, readFileSync(BASIC, "utf8").split("\n").slice(0, 3).join("\n") + "\n");
  const shorter = scanClaude({ root, home });
  assert.equal(shorter.records.find((r) => r.kind === "main")!.counts.prompts, 1, "rewritten file is read from the start");

  const cache = readFileSync(cachePath(home), "utf8");
  assert.ok(!cache.includes("fix the failing test") && !cache.includes("one more thing"), "the cache holds no prompts");
});

test("files not written to since the window started are left out", () => {
  const { root } = logRoot();
  const r = scanClaude({ root, home: tmp(), sinceMs: Date.now() + 60_000 });
  assert.equal(r.stats.files, 0);
  assert.deepEqual(r.records, []);
});

test("vitals sessions: main sessions by default, subagents with --all", () => {
  const { root } = logRoot();
  const { records } = scanClaude({ root, home: tmp() });
  const rows = pickSessions(records, {});
  assert.equal(rows.length, 1);
  const table = sessionsTable(rows);
  assert.match(table.split("\n")[0], /^started\s+active\s+model\s+version\s+effort\s+prompts\s+replies\s+tools\s+errors\s+stops\s+project$/);
  assert.match(table.split("\n")[1], /opus-5-5\+\s+2\.1\.301\s+high\s+3\s+3\s+3\s+1\s+2\s+shop-api$/);
  assert.equal(pickSessions(records, { all: true }).length, 2);
  assert.equal(totalToolCalls(rows[0].counts), 3);
});

test("the command runs on a log folder and rejects bad options", () => {
  const { root } = logRoot();
  const env = { ...process.env };
  process.env.CLAUDE_CONFIG_DIR = join(root, "..", "cfg");
  mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true });
  process.env.VITALS_HOME = tmp();
  for (const k of ["CODEX_HOME", "GEMINI_CLI_HOME", "ANTIGRAVITY_CLI_HOME"]) process.env[k] = tmp();   // not this machine's logs
  const out: string[] = [];
  const log = console.log, err = console.error;
  console.log = (s: string) => out.push(s);
  console.error = (s: string) => out.push(s);
  try {
    assert.equal(main(["sessions"]), 0);
    assert.match(out.join("\n"), /No agent sessions/);
    assert.equal(main(["sessions", "--agent", "codex"]), 0);
    assert.match(out.join("\n"), /No Codex sessions/);
    assert.equal(main(["sessions", "--agent", "nope"]), 2);
    assert.equal(main(["sessions", "--days", "x"]), 2);
    assert.equal(main(["sessions", "--nope"]), 2);
    assert.equal(main(["nope"]), 2);
    assert.equal(main(["help"]), 0);
  } finally {
    console.log = log; console.error = err;
    process.env = env;
  }
});
