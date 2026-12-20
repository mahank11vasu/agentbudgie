import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS } from "../src/config.js";
import { cutMiddle, trimBash } from "../src/rules/bigoutput.js";
import { afterCall, afterCompact, afterFailure, beforeCall, callKey, freshGuard, type Stat } from "../src/rules/guard.js";

const files: Record<string, { size: number; mtimeMs: number }> = {};
const stat: Stat = (p) => files[p];
const cfg = DEFAULTS;
const bash = (command: string) => ({ command });

test("the 4th identical call with the same result is refused once, then allowed", () => {
  const g = freshGuard();
  for (let i = 0; i < 3; i++) {
    assert.equal(beforeCall(g, cfg, "Bash", bash("gh run view 1"), stat), undefined);
    afterCall(g, "Bash", bash("gh run view 1"), { stdout: "in progress" }, stat, i);
  }
  const why = beforeCall(g, cfg, "Bash", bash("gh run view 1"), stat);
  assert.match(why!, /4th identical call in a row \(Bash: gh run view 1\)/);
  assert.equal(beforeCall(g, cfg, "Bash", bash("gh run view 1"), stat), undefined);  // insists: goes through
  assert.equal(g.caught.loops, 1);
});

test("the same call minutes apart is polling, not a loop", () => {
  const g = freshGuard();
  for (let i = 0; i < 6; i++) {
    const t = i * 5 * 60_000;
    assert.equal(beforeCall(g, cfg, "Bash", bash("gh run view 1"), stat, t), undefined);
    afterCall(g, "Bash", bash("gh run view 1"), { stdout: "in progress" }, stat, i, t);
  }
});

test("the same call with a changing result is not a loop", () => {
  const g = freshGuard();
  for (let i = 0; i < 6; i++) {
    assert.equal(beforeCall(g, cfg, "Bash", bash("date"), stat), undefined);
    afterCall(g, "Bash", bash("date"), { stdout: `t${i}` }, stat, i);
  }
});

test("a different call in between breaks the run", () => {
  const g = freshGuard();
  for (let i = 0; i < 5; i++) {
    assert.equal(beforeCall(g, cfg, "Bash", bash("ls"), stat), undefined);
    afterCall(g, "Bash", bash("ls"), { stdout: "a" }, stat, i);
    afterCall(g, "Bash", bash("pwd"), { stdout: "/x" }, stat, i);
  }
});

test("a command that failed 3 times in a row is refused once with its last error", () => {
  const g = freshGuard();
  for (let i = 0; i < 3; i++) {
    assert.equal(beforeCall(g, cfg, "Bash", bash("npm test"), stat), undefined);
    afterFailure(g, "Bash", bash("npm test"), `Exit code 1\nCannot find module 'express' (${i})`);
  }
  const why = beforeCall(g, cfg, "Bash", bash("npm test"), stat);
  assert.match(why!, /failed 3 times in a row/);
  assert.match(why!, /Cannot find module 'express' \(2\)/);
  assert.equal(beforeCall(g, cfg, "Bash", bash("npm test"), stat), undefined);
});

test("fixing something between failures resets the count", () => {
  const g = freshGuard();
  for (let i = 0; i < 4; i++) {
    assert.equal(beforeCall(g, cfg, "Bash", bash("npm test"), stat), undefined);
    afterFailure(g, "Bash", bash("npm test"), "Exit code 1");
    afterCall(g, "Edit", { file_path: "/p/a.ts" }, { ok: true }, stat, i);
  }
});

test("re-reading an unchanged file is refused once; a changed file, another range or a second ask goes through", () => {
  const g = freshGuard();
  files["/p/a.ts"] = { size: 100, mtimeMs: 1 };
  const read = { file_path: "/p/a.ts" };
  assert.equal(beforeCall(g, cfg, "Read", read, stat), undefined);
  afterCall(g, "Read", read, { file: {} }, stat, 7);
  assert.match(beforeCall(g, cfg, "Read", read, stat)!, /already read \(tool call 7\)/);
  assert.equal(beforeCall(g, cfg, "Read", read, stat), undefined);  // asked again right away
  assert.equal(beforeCall(g, cfg, "Read", { file_path: "/p/a.ts", offset: 50, limit: 10 }, stat), undefined);
  files["/p/a.ts"] = { size: 120, mtimeMs: 2 };
  assert.equal(beforeCall(g, cfg, "Read", read, stat), undefined);
});

test("an edit or a compaction forgets earlier reads", () => {
  const g = freshGuard();
  files["/p/b.ts"] = { size: 5, mtimeMs: 1 };
  const read = { file_path: "/p/b.ts" };
  afterCall(g, "Read", read, {}, stat, 1);
  afterCall(g, "Edit", { file_path: "/p/b.ts" }, {}, stat, 2);
  assert.equal(beforeCall(g, cfg, "Read", read, stat), undefined);
  afterCall(g, "Read", read, {}, stat, 3);
  afterCompact(g);
  assert.equal(beforeCall(g, cfg, "Read", read, stat), undefined);
});

test("rules can be switched off", () => {
  const off = { ...cfg, loops: { sameCall: null, sameFailure: null }, reReads: false };
  const g = freshGuard();
  files["/p/c.ts"] = { size: 1, mtimeMs: 1 };
  for (let i = 0; i < 6; i++) {
    assert.equal(beforeCall(g, off, "Read", { file_path: "/p/c.ts" }, stat), undefined);
    afterCall(g, "Read", { file_path: "/p/c.ts" }, {}, stat, i);
  }
});

test("cutMiddle keeps the start and end on line boundaries", () => {
  const text = Array.from({ length: 1000 }, (_, i) => `line ${i}`).join("\n");
  const cut = cutMiddle(text, 100, 100, (c, l) => `[cut ${c} chars, ${l} lines]`);
  assert.ok(cut.startsWith("line 0\nline 1"));
  assert.ok(cut.endsWith("line 999"));
  assert.match(cut, /\[cut \d+ chars, \d+ lines\]/);
  assert.ok(cut.length < 400);
});

test("big Bash output is trimmed and saved; small output and images are left alone", () => {
  const big = "x".repeat(100_000);
  let saved = "";
  const t = trimBash({ stdout: big, stderr: "", interrupted: false, isImage: false }, cfg, (full) => { saved = full; return "/tmp/out.txt"; });
  assert.ok(t);
  assert.equal(saved.length, 100_000);
  assert.ok((t!.output.stdout as string).length <= cfg.bigOutput.bashChars! + 300);
  assert.match(t!.output.stdout as string, /full output is saved at \/tmp\/out\.txt/);
  assert.equal(t!.output.interrupted, false);
  assert.equal(trimBash({ stdout: "small", stderr: "" }, cfg, () => "x"), undefined);
  assert.equal(trimBash({ stdout: big, isImage: true }, cfg, () => "x"), undefined);
  assert.equal(trimBash({ stdout: big, stderr: "" }, cfg, () => "x", 30_000), undefined);  // the agent handles it
});

test("a big stderr keeps its own share", () => {
  const t = trimBash({ stdout: "o".repeat(80_000), stderr: "E".repeat(40_000), interrupted: false, isImage: false }, cfg, () => "/f");
  assert.ok(t);
  assert.ok((t!.output.stderr as string).includes("E"));
  assert.ok((t!.output.stderr as string).length < 9000);
});

test("a repeated command with a new description each time is still the same call", () => {
  assert.equal(callKey("Bash", { command: "npm test", description: "Run the tests" }),
    callKey("Bash", { command: "npm test", description: "Run the tests again (attempt 3)" }));
  assert.notEqual(callKey("Bash", { command: "npm test" }), callKey("Bash", { command: "npm test -- --watch" }));
});
