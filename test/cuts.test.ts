// 0.1.1: what a big-output cut leaves alone, what it keeps from the middle, and learning from the agent going back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS } from "../src/config.js";
import { handle } from "../src/engine.js";
import { commandKind, filesIn, importantLines, isJson, readsAFile, trimBash } from "../src/rules/bigoutput.js";
import { freshGuard, noteCut, wentBack, CUT_WATCH } from "../src/rules/guard.js";

const cfg = DEFAULTS;
const big = (n = 20_000, line = "line ok") => Array.from({ length: Math.ceil(n / (line.length + 1)) }, () => line).join("\n");

test("a file the agent printed on purpose is a file read", () => {
  for (const c of [
    "cat src/app.ts", "sed -n '120,300p' src/engine.ts", "sed -n 1,80p README.md", "head -200 docs/plan.md",
    "tail -n 400 logs/build.log", "cd ~/proj && cat package.json", "nl -ba src/a.ts | sed -n 1,50p", "jq . data/items.json",
    "git show HEAD~1:src/rules/secrets.ts", "cat README", "timeout 30 cat notes.txt", "awk 'NR>=10 && NR<=90' server.py",
    "cat a.ts b.ts c.ts", "less +G app.log", "LC_ALL=C cat dump.sql",
    "cat src/components/home/{Hero,Faq,Footer}.module.css", "for f in a b; do awk '/^Home$/{p=1} p' $f.text.txt | head -150; done",
    "S=/tmp/x; cat $S/out.txt", "grep -n -i \"tool_response\\|version\" hooks.md | head -80", "rg -n TODO src/app.ts",
  ]) assert.equal(readsAFile(c), true, c);
});

test("commands that only produce output are not file reads", () => {
  for (const c of [
    "npm test", "./build.sh", "git diff", "git log -p", "ls -la", "find . -name '*.ts'", "grep -rn TODO src",
    "cat <<'EOF' > notes.md\nhello\nEOF", "sed -i '' 's/a/b/' src/a.ts", "echo hi | cat", "cat", "curl -s https://example.test/api",
    "awk '{print $1}'", "python3 - <<'EOF'\nprint(1)\nEOF", "npm run build 2>&1 | tail -50",
    "grep -rn TODO src", "grep -R password .", "rg TODO", "rg -n TODO src", "grep -c error", "cat $(ls *.log)",
  ]) assert.equal(readsAFile(c), false, c);
});

test("a deliberate file read and JSON are never cut; a build log still is", () => {
  const out = { stdout: big(), stderr: "", interrupted: false, isImage: false };
  assert.equal(trimBash(out, cfg, () => "/f", 30_000, { command: "sed -n '1,900p' src/engine.ts" }), undefined);
  assert.equal(trimBash(out, cfg, () => "/f", 30_000, { command: "cat logs/app.log" }), undefined);
  assert.ok(trimBash(out, cfg, () => "/f", 30_000, { command: "./build.sh" }));
  assert.ok(trimBash(out, cfg, () => "/f", 30_000));   // no command known: as before

  const json = JSON.stringify(Array.from({ length: 650 }, (_, i) => ({ id: i, name: `item ${i}`, ok: true })));
  assert.ok(json.length > 15_000 && json.length < 30_000);
  assert.equal(isJson(json), true);
  assert.equal(trimBash({ stdout: json, stderr: "" }, cfg, () => "/f", 30_000, { command: "curl -s localhost/api/items" }), undefined);
  const broken = `{"rows": [${"1,".repeat(9_000)}`;
  assert.equal(isJson(broken), false);
  assert.ok(trimBash({ stdout: broken, stderr: "" }, cfg, () => "/f", 30_000, { command: "curl -s localhost/api" }));
});

test("errors, failures and diff headers in the cut part are kept", () => {
  const head = big(8_000, "ok 1 - fine");
  const tail = big(8_000, "ok 2 - fine");
  // the important lines sit well inside the part that is cut (not in the 6k head or the 9k tail that are kept anyway)
  const middle = [big(3_000, "ok 3 - fine"), "not ok 7 - checkout total", "  Error: expected 118, got NaN",
    "diff --git a/src/pay.ts b/src/pay.ts", "@@ -10,6 +10,8 @@ export function pay()", "warning: price is unset", big(3_000, "ok 4 - fine")].join("\n");
  const t = trimBash({ stdout: `${head}\n${middle}\n${tail}`, stderr: "" }, cfg, () => "/saved.txt", 30_000, { command: "npm test" });
  assert.ok(t);
  const shown = t!.output.stdout as string;
  for (const l of ["not ok 7 - checkout total", "Error: expected 118, got NaN", "diff --git a/src/pay.ts", "@@ -10,6 +10,8 @@", "warning: price is unset"]) {
    assert.ok(shown.includes(l), l);
  }
  assert.match(shown, /5 lines from that part that look like errors, warnings or diff headers are kept below/);
  assert.ok(!shown.includes("ok 3 - fine\nok 3 - fine"), "plain lines from the middle are still cut");
  assert.ok(shown.length < 15_000 + 1_000);
});

test("kept lines are capped, with a count of the rest", () => {
  const { kept, more } = importantLines(Array.from({ length: 500 }, (_, i) => `ERROR ${i}: something broke`).join("\n"));
  assert.equal(kept.length, 40);
  assert.equal(more, 460);
  const long = importantLines(`error: ${"x".repeat(5_000)}`);
  assert.ok(long.kept[0].length <= 240);
  const t = trimBash({ stdout: Array.from({ length: 2_000 }, (_, i) => `ERROR ${i}: something broke`).join("\n"), stderr: "" },
    cfg, () => "/f", Infinity, { command: "./build.sh" });
  assert.ok((t!.output.stdout as string).length < 15_000 + 3_500);
  assert.match(t!.output.stdout as string, /more such lines in the cut part/);
});

test("command kinds and file names", () => {
  assert.equal(commandKind("cd ~/proj && npm test -- --watch=false"), "npm test");
  assert.equal(commandKind("git -C ../other diff --stat"), "git diff");
  assert.equal(commandKind("NODE_ENV=test timeout 60 npx vitest run"), "npx vitest");
  assert.equal(commandKind("find . -name '*.ts' | xargs wc -l"), "find");
  assert.equal(commandKind("./build.sh 2>&1"), "./build.sh");
  assert.equal(commandKind("cd x"), undefined);
  assert.deepEqual(filesIn("cd /p && sed -n '1,90p' src/rules/guard.ts && cat docs/02-how-it-works.md"), ["guard.ts", "02-how-it-works.md"]);
  assert.deepEqual(filesIn("npm test"), []);
});

test("going back: the saved output, a file the command named, or the same command narrowed down", () => {
  const g = freshGuard();
  noteCut(g, { kind: "npm test", files: [], saved: "/s/agentbudgie-output-a1.txt", chars: 9_000 });
  const hit = wentBack(g, "Read", { file_path: "/s/agentbudgie-output-a1.txt", offset: 200 });
  assert.equal(hit?.kind, "npm test");
  assert.equal(g.cuts?.length, 0);
  assert.equal(g.caught.wentBack, 1);
  assert.equal(g.caught.wentBackChars, 9_000);
  assert.deepEqual(g.noCut, ["npm test"]);

  noteCut(g, { kind: "git diff", files: ["pay.ts"], saved: "/s/agentbudgie-output-b2.txt", chars: 5_000 });
  wentBack(g, "Bash", { command: "git diff -- src/pay.ts | sed -n 1,80p" }, "git diff");
  assert.equal(g.caught.wentBack, 2);
  assert.deepEqual(g.noCut, ["npm test", "git diff"]);

  noteCut(g, { kind: "./build.sh", files: [], chars: 4_000 });
  wentBack(g, "Bash", { command: "./build.sh 2>&1 | grep -n error" }, "./build.sh");
  assert.equal(g.caught.wentBack, 3);
});

test("going back to a saved output on Windows (backslash paths)", () => {
  const g = freshGuard();
  noteCut(g, { kind: "./build.sh", files: [], saved: "C:\\Users\\dev\\AppData\\Local\\Temp\\agentbudgie-output-w1.txt", chars: 3_000 });
  wentBack(g, "Read", { file_path: "C:\\Users\\dev\\AppData\\Local\\Temp\\agentbudgie-output-w1.txt" });
  assert.equal(g.caught.wentBack, 1);
  assert.deepEqual(g.noCut, ["./build.sh"]);
});

test("not going back: other work, edits, and anything after the watch window", () => {
  const g = freshGuard();
  noteCut(g, { kind: "./build.sh", files: ["app.ts"], saved: "/s/agentbudgie-output-c3.txt", chars: 6_000 });
  wentBack(g, "Edit", { file_path: "/p/src/app.ts", old_string: "a", new_string: "b" });   // editing is not re-reading
  wentBack(g, "Bash", { command: "npm run lint" }, "npm run");
  assert.equal(g.caught.wentBack, 0);
  for (let i = 0; i < CUT_WATCH; i++) wentBack(g, "Bash", { command: "ls" }, "ls");
  wentBack(g, "Read", { file_path: "/s/agentbudgie-output-c3.txt" });
  assert.equal(g.caught.wentBack, 0);
  assert.equal(g.noCut, undefined);
});

test("through the engine: after the agent goes back once, that kind of command is no longer cut", () => {
  const home = mkdtempSync(join(tmpdir(), "budgie-cuts-"));
  process.env.AGENTBUDGIE_HOME = join(home, "home");
  mkdirSync(process.env.AGENTBUDGIE_HOME, { recursive: true });
  const save = join(home, "saved");
  const sess = { id: "cuts-1", agent: "claude" as const, cwd: home };
  const after = (command: string, stdout: string, id: string) => {
    const bash = { stdout, stderr: "", interrupted: false, isImage: false };
    return handle(sess, { kind: "afterTool", tool: "Bash", input: { command }, response: bash, bash, saveDir: save, saveId: id, outputLimit: 30_000 }, Date.now(), cfg);
  };
  const first = after("./build.sh", big(), "b1");
  assert.match(String(first?.bash?.stdout), /agentbudgie cut/);
  const savedName = readdirSync(save)[0];
  handle(sess, { kind: "afterTool", tool: "Read", input: { file_path: join(save, savedName) }, response: { type: "text" } }, Date.now(), cfg);
  const second = after("./build.sh --again", big(), "b2");
  assert.equal(second?.bash, undefined, "the same kind of command is now left whole");
  const other = after("npm run build", big(), "b3");
  assert.match(String(other?.bash?.stdout), /agentbudgie cut/, "other kinds are still cut");
});
