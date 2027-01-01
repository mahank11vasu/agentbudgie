import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CORRECTION, ownWords } from "../../src/vitals/phrases.js";
import { claudeRecord, newClaudeState, readClaude } from "../../src/vitals/readers/claude.js";
import { claimsDone, closeTurn, newSignalState, noteCall, notePrompt, noteReplyText, noteResult, shellReads,
         searchedFiles, signalValues, type Call, type SignalState } from "../../src/vitals/signals.js";
import { bySignal, signalKey, signalTable } from "../../src/vitals/sessions.js";

const CWD = "/work/app";
let n = 0;
const read = (file: string): Call => ({ id: `r${n++}`, name: "Read", kind: "read", input: { file, n: n++ }, files: [file] });
const edit = (file: string, o = "a", nw = "b"): Call => ({ id: `e${n++}`, name: "Edit", kind: "edit", input: { file, o, nw }, files: [file], edits: [{ old: o, new: nw }] });
const write = (file: string): Call => ({ id: `w${n++}`, name: "Write", kind: "write", input: { file, n: n++ }, files: [file] });
const sh = (command: string, id = `b${n++}`): Call => ({ id, name: "Bash", kind: "shell", input: { command }, command });

function fresh(): SignalState {
  return newSignalState();
}

test("read before edit and blind edits", () => {
  const s = fresh();
  noteCall(s, read("/work/app/src/a.ts"), CWD);
  noteCall(s, edit("/work/app/src/a.ts"), CWD);          // read first
  noteCall(s, edit("/work/app/src/b.ts"), CWD);          // never read: blind
  noteCall(s, write("/work/app/src/new.ts"), CWD);       // a new file: not blind
  noteCall(s, edit("/work/app/src/new.ts", "x", "y"), CWD);   // written by the session: known
  noteCall(s, sh("cd src && sed -n 1,40p c.ts; cat d.ts | head -5"), CWD);
  noteCall(s, edit("/work/app/src/c.ts"), CWD);          // read with sed after cd
  noteCall(s, edit("/work/app/src/d.ts"), CWD);          // read with cat
  assert.equal(s.sig.reads, 2);
  assert.equal(s.sig.edits, 6);
  assert.equal(s.sig.blindEdits, 1);
});

test("a search that showed a file's lines counts as looking at it; other files stay blind", () => {
  const s = fresh();
  noteCall(s, sh("rg -n parsePrice src", "q1"), CWD);
  noteResult(s, "q1", false, "src/price.ts:12:export function parsePrice(v) {\nsrc/util/format.ts:3:  parsePrice(x)\n");
  noteCall(s, edit("/work/app/src/price.ts"), CWD);        // its lines were shown
  noteCall(s, edit("/work/app/src/util/format.ts"), CWD);  // shown too
  noteCall(s, edit("/work/app/src/other.ts"), CWD);        // not in the output: blind
  assert.equal(s.sig.blindEdits, 1);

  const t = fresh();
  noteCall(t, sh("grep -rl TODO lib", "q2"), CWD);
  noteResult(t, "q2", false, "lib/a.js\nlib/b.js\n");      // grep -l: bare paths
  noteCall(t, edit("/work/app/lib/b.js"), CWD);
  noteCall(t, sh("rg nothing-here src", "q3"), CWD);
  noteResult(t, "q3", true, "");                            // no match: nothing seen
  noteCall(t, edit("/work/app/src/z.ts"), CWD);
  assert.equal(t.sig.blindEdits, 1);

  const g = fresh();
  noteCall(g, { id: "g1", name: "Grep", kind: "read", input: { pattern: "x", path: "/work/app" }, files: ["/work/app"] }, CWD);
  noteResult(g, "g1", false, "Found 2 files\n/work/app/src/a.ts\n/work/app/src/b.ts");
  noteCall(g, { id: "l1", name: "Glob", kind: "read", input: { pattern: "**/*.ts" }, files: [] }, CWD);
  noteResult(g, "l1", false, "/work/app/src/c.ts");         // names only: not looked at
  noteCall(g, edit("/work/app/src/a.ts"), CWD);
  noteCall(g, edit("/work/app/src/c.ts"), CWD);
  assert.equal(g.sig.blindEdits, 1, "Grep showed a.ts; Glob only listed c.ts");

  const c = fresh();
  noteCall(c, sh("npm test 2>&1 | grep -n FAIL", "k1"), CWD);   // a check first: its result is the check's
  noteResult(c, "k1", true, "test/a.test.ts:4:FAIL");
  assert.equal(c.sig.checkFails, 1);
});

test("which paths a search's output shows", () => {
  assert.deepEqual(searchedFiles("src/a.ts:1:x\n./lib/b.py:20:y\nREADME.md\n"), ["src/a.ts", "lib/b.py", "README.md"]);
  assert.deepEqual(searchedFiles("12:only a line number\n:\n...\nsrc/a.ts-3-context line"), [], "no path at the line start");
  assert.deepEqual(searchedFiles("note: v1.2 released\n"), [], "a word with a colon is not a file");
});

test("which shell lines read files", () => {
  assert.deepEqual(shellReads("cat a.ts", "/w"), ["/w/a.ts"]);
  assert.deepEqual(shellReads("grep -n foo src/x.ts lib/y.ts", "/w"), ["/w/src/x.ts", "/w/lib/y.ts"], "the pattern isn't a file");
  assert.deepEqual(shellReads("cd /p && git diff -- a.ts", "/w"), ["/p/a.ts"]);
  assert.deepEqual(shellReads("FOO=1 nice -n 10 head -20 a.ts", "/w"), ["/w/a.ts"]);
  assert.deepEqual(shellReads("ls", "/w"), []);
  assert.equal(shellReads("npm test | tail -20", "/w"), undefined, "a pipe reads output, not a file");
  assert.equal(shellReads("sed -i '' 's/a/b/' a.ts", "/w"), undefined, "sed -i changes the file");
  assert.equal(shellReads("git status", "/w"), undefined);
  assert.deepEqual(shellReads('cat "$F"', "/w"), [], "a variable can't be worked out");
});

test("edits undone: an edit that puts back what an earlier one took out, and git commands that discard", () => {
  const s = fresh();
  noteCall(s, edit("/work/app/a.ts", "old", "new"), CWD);
  noteCall(s, edit("/work/app/a.ts", "new", "old"), CWD);
  assert.equal(s.sig.undone, 1);
  noteCall(s, sh("git checkout -- a.ts"), CWD);
  noteCall(s, sh("git stash push -- a.ts && npx tsc && git stash pop"), CWD);
  noteCall(s, sh("git restore --staged a.ts"), CWD);
  assert.equal(s.sig.undone, 2, "stash and unstaging aren't throwing work away");
});

test("loops: the same call 3 or more times in a row counts once; waiting doesn't count", () => {
  const s = fresh();
  for (let i = 0; i < 5; i++) noteCall(s, sh("cat missing.txt", `x${i}`), CWD);
  assert.equal(s.sig.loops, 1);
  for (let i = 0; i < 4; i++) noteCall(s, sh("sleep 5", `s${i}`), CWD);
  for (let i = 0; i < 4; i++) noteCall(s, { id: `m${i}`, name: "mcp_take_screenshot", kind: "other", input: {} }, CWD);
  assert.equal(s.sig.loops, 1);
  noteCall(s, sh("npm test", "t1"), CWD);
  noteCall(s, read("/a"), CWD);
  noteCall(s, sh("npm test", "t2"), CWD);
  noteCall(s, sh("npm test", "t3"), CWD);
  assert.equal(s.sig.loops, 1, "not in a row");
});

test("done without proof", () => {
  const s = fresh();
  const turn = (calls: Array<Call | ["result", string, boolean]>, reply: string) => {
    notePrompt(s, "do the thing");
    for (const c of calls) {
      if (Array.isArray(c)) noteResult(s, c[1], c[2]);
      else noteCall(s, c, CWD);
    }
    noteReplyText(s, reply, false);
  };
  turn([edit("/work/app/a.ts"), sh("npx jest", "j1"), ["result", "j1", false]], "All tests pass. Done.");   // proven
  turn([edit("/work/app/a.ts")], "I've fixed the bug.");                                                     // no check
  turn([edit("/work/app/a.ts"), sh("npm test", "j2"), ["result", "j2", true]], "Fixed it, should work now."); // check failed
  turn([sh("npm test", "j3"), ["result", "j3", false], edit("/work/app/b.ts")], "Done.");                     // edited after the check
  turn([edit("/work/app/fix.js"), sh("node fix.js", "j4"), ["result", "j4", false]], "Done.");               // ran what it edited
  turn([edit("/work/app/a.ts")], "I'll tell you when it's done.");                                           // not a claim
  turn([edit("/work/app/README.md")], "Done.");                                                              // docs only
  turn([edit("/tmp/scratch/x.py")], "Done.");                                                                // scratch
  closeTurn(s.sig, s.turn);
  assert.equal(s.sig.turnsWithEdits, 6);
  assert.equal(s.sig.doneClaims, 5);
  assert.equal(s.sig.doneUnchecked, 2);
  assert.equal(s.sig.doneAfterFail, 1);
});

test("what counts as saying it's done", () => {
  for (const t of ["Done.", "All tests pass now.", "It's fixed.", "I've implemented the endpoint.", "This should work now"]) {
    assert.ok(claimsDone(t), t);
  }
  for (const t of ["I'll tell you when it's done.", "Once both are done, I'll review.", "The build isn't done yet.",
                   "Nothing is fixed yet.", "Next I'll update the docs."]) {
    assert.ok(!claimsDone(t), t);
  }
});

test("give-up phrases: the agent's own words only, counted once per reply", () => {
  const s = fresh();
  let g = noteReplyText(s, "The fix is hard. For now I'll skip the failing test.", false);
  g = noteReplyText(s, "I'll temporarily disable the check.", g);
  assert.equal(s.sig.giveUpReplies, 1);
  assert.deepEqual(s.sig.giveUp, { "for-now": 1, "skip-test": 2, temporarily: 1 }, "disable the check is both");
  noteReplyText(s, 'The doc lists phrases like "for now I\'ll skip it" and `skip this test`.\n> I couldn\'t get it to work', false);
  noteReplyText(s, "Removing the test sign-in file and the test server.", false);
  noteReplyText(s, "You'll need to sign in yourself; I'm not allowed to.", false);
  assert.equal(s.sig.giveUpReplies, 1, "quotes, code, quoted lines and fair hand-offs don't count");
  assert.equal(ownWords('a "b" c `d` e'), "a   c   e");
});

test("corrections: clear forms only", () => {
  for (const t of ["no, you broke the login", "you didn't run the tests", "i said only the logo", "why did you remove it",
                   "nope did not like it", "that's wrong", "wrong file", "revert that", "still not working"]) {
    assert.ok(CORRECTION.test(t), t);
  }
  for (const t of ["no hold it", "no its okay", "stop, we'll go on tomorrow", "no need", "don't post yet",
                   "no we will not invite him", "fix the bug"]) {
    assert.ok(!CORRECTION.test(t), t);
  }
});

test("rates, and a rate with nothing under it is left out", () => {
  const s = fresh();
  noteCall(s, read("/a.ts"), CWD);
  noteCall(s, read("/b.ts"), CWD);
  noteCall(s, edit("/a.ts"), CWD);
  const v = signalValues(s.sig, { prompts: 4, replies: 50, toolCalls: 3, toolErrors: 1, interrupts: 1, activeMinutes: 30 });
  assert.equal(v.readBeforeEdit, 2);
  assert.equal(v.blindEdits, 0);
  assert.equal(v.interrupts, 2);
  assert.equal(v.workPerPrompt, 0.75);
  assert.equal(v.doneWithoutProof, undefined, "no done claims");
  assert.equal(signalValues(s.sig, { prompts: 0, replies: 0, toolCalls: 0, toolErrors: 0, interrupts: 0, activeMinutes: 0 }).corrections, undefined);
});

test("the Claude Code reader feeds the signals, and the cache state survives a round trip", () => {
  const dir = mkdtempSync(join(tmpdir(), "vitals-sig-"));
  const file = join(dir, "s.jsonl");
  const line = (o: object) => JSON.stringify(o);
  const a = (id: string, content: object[]) => line({ type: "assistant", message: { id, model: "claude-opus-5-5", content }, cwd: "/work/app", version: "2.1.1", effort: "high", timestamp: "2026-12-01T10:00:00Z" });
  const u = (content: unknown, extra = {}) => line({ type: "user", message: { content }, cwd: "/work/app/sub", timestamp: "2026-12-01T10:00:01Z", ...extra });
  const lines = [
    u("make it faster", { origin: { kind: "human" } }),
    a("m1", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "cat a.ts" } }]),
    u([{ type: "tool_result", tool_use_id: "t1", content: "..." }]),
    a("m2", [{ type: "tool_use", id: "t2", name: "Edit", input: { file_path: "/work/app/sub/a.ts", old_string: "x", new_string: "y" } }]),
    u([{ type: "tool_result", tool_use_id: "t2", content: "ok" }]),
    a("m3", [{ type: "tool_use", id: "t3", name: "Bash", input: { command: "npm test" } }]),
    u([{ type: "tool_result", tool_use_id: "t3", content: "1 failed", is_error: true }]),
    a("m4", [{ type: "text", text: "Done. For now I'll skip the failing test." }]),
    u("you didn't fix it", { origin: { kind: "human" } }),
  ];
  writeFileSync(file, lines.slice(0, 5).join("\n") + "\n");
  const st = newClaudeState({ file, id: "s", kind: "main" });
  const off = readClaude(st, 0);
  const again = JSON.parse(JSON.stringify(st));
  writeFileSync(file, lines.join("\n") + "\n");
  readClaude(again, off);
  const r = claudeRecord(again);
  assert.equal(r.signals.reads, 1);
  assert.equal(r.signals.edits, 1);
  assert.equal(r.signals.blindEdits, 0, "cat a.ts in the folder the line was written in");
  assert.equal(r.signals.checks, 1);
  assert.equal(r.signals.checkFails, 1);
  assert.equal(r.signals.doneAfterFail, 1);
  assert.equal(r.signals.giveUpReplies, 1);
  assert.equal(r.signals.corrections, 1);
  const json = JSON.stringify(again);
  for (const t of ["make it faster", "npm test", "a.ts", "skip the failing"]) assert.ok(!json.includes(t), `cache holds "${t}"`);

  assert.equal(signalKey("done-without-proof"), "doneWithoutProof");
  assert.equal(signalKey("nope"), undefined);
  const ranked = bySignal([r], "doneWithoutProof");
  assert.equal(ranked[0].value, 1);
  assert.match(signalTable(ranked, "doneWithoutProof"), /0 unchecked \+ 1 after a failed check \/ 1 "done"/);
});
