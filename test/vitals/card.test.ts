// The card (numbers only, checked against a month of made-up sessions full of private-looking text)
// and the canary (with a fake agent: no real agent is ever run by the tests).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addTask, loadRuns, loadTasks, removeTask, runCanary } from "../../src/vitals/canary.js";
import { safe } from "../../src/vitals/card.js";
import { main } from "../../src/vitals/cli.js";
import { dayShift } from "../../src/vitals/report.js";
import { localDay } from "../../src/vitals/record.js";
import { scan } from "../../src/vitals/scan.js";

const tmp = () => mkdtempSync(join(tmpdir(), "vitals-card-"));

// Things that must never reach a card.
const SECRETS = ["secret-client-portal", "/home/ana", "SECRETPROMPT", "SECRETCODE", "SECRETREPLY", "billing-export.ts",
                 "sess-secret", "evil-path"];

/** A Claude Code session on one day: a prompt, reads, edits, a failed command and a "done". */
function claudeDay(day: string, i: number, o: { version: string; effort: string; model?: string; cwd?: string; errors?: number }): string {
  const ts = (s: number) => new Date(`${day}T10:00:00`).getTime() + s * 1000;
  const iso = (s: number) => new Date(ts(s)).toISOString();
  const cwd = o.cwd ?? `/home/ana/work/secret-client-portal-${i % 3}`;
  const base = { cwd, version: o.version };
  const a = (s: number, id: string, content: unknown[]) => ({ ...base, type: "assistant", timestamp: iso(s), effort: o.effort,
    message: { id, model: o.model ?? "claude-test", content, usage: { input_tokens: 10, output_tokens: 5 } } });
  const res = (s: number, id: string, err = false) => ({ ...base, type: "user", timestamp: iso(s),
    message: { content: [{ type: "tool_result", tool_use_id: id, is_error: err, content: "SECRETCODE output" }] } });
  const rows: unknown[] = [{ ...base, type: "user", timestamp: iso(0), origin: { kind: "human" }, message: { content: `SECRETPROMPT ${i}: fix billing-export.ts` } }];
  let s = 1, n = 0;
  for (let k = 0; k < 40; k++) {
    const id = `t${k}`;
    const kind = k % 4;
    const block = kind === 0 ? { type: "tool_use", id, name: "Read", input: { file_path: `${cwd}/src/billing-export.ts` } }
      : kind === 1 ? { type: "tool_use", id, name: "Edit", input: { file_path: `${cwd}/src/billing-export.ts`, old_string: `SECRETCODE ${k}`, new_string: `SECRETCODE ${k + 1}` } }
      : { type: "tool_use", id, name: "Bash", input: { command: `grep SECRETCODE ${cwd}/src/billing-export.ts` } };
    rows.push(a(s++, `m${n++}`, [{ type: "text", text: "SECRETREPLY" }, block]));
    rows.push(res(s++, id, k < (o.errors ?? 1)));
  }
  rows.push(a(s++, `m${n++}`, [{ type: "text", text: "SECRETREPLY: it's done." }]));
  return rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
}

/** A Claude Code folder with a month of days: 28 on 2.0/medium, then 7 on 2.1/high with more errors. */
function month(): { cfg: string; until: string } {
  const cfg = tmp();
  const proj = join(cfg, "projects", "-home-ana-work-secret-client-portal");
  mkdirSync(proj, { recursive: true });
  const until = dayShift(localDay(Date.now()), 1);
  for (let i = 0; i < 35; i++) {
    const day = dayShift(until, -35 + i);
    const late = i >= 28;
    writeFileSync(join(proj, `sess-secret-${i}.jsonl`), claudeDay(day, i, late ? { version: "2.1", effort: "high", errors: 8 } : { version: "2.0", effort: "medium" }));
  }
  // A model name that is really a path must not get through either.
  writeFileSync(join(proj, "sess-secret-evil.jsonl"), claudeDay(dayShift(until, -2), 99, { version: "2.1", effort: "high", model: "/home/ana/evil-path" }));
  return { cfg, until };
}

function capture(fn: () => number): { code: number; out: string } {
  const out: string[] = [];
  const log = console.log, err = console.error;
  console.log = (s: string) => out.push(String(s));
  console.error = (s: string) => out.push(String(s));
  try { return { code: fn(), out: out.join("\n") }; } finally { console.log = log; console.error = err; }
}

function withEnv<T>(vars: Record<string, string>, fn: () => T): T {
  const env = { ...process.env };
  Object.assign(process.env, vars);
  try { return fn(); } finally { process.env = env; }
}

const isolated = (cfg: string) => ({ CLAUDE_CONFIG_DIR: cfg, VITALS_HOME: tmp(), CODEX_HOME: tmp(), GEMINI_CLI_HOME: tmp(), ANTIGRAVITY_CLI_HOME: tmp() });

test("safe(): only short plain names get through", () => {
  assert.equal(safe("claude-opus-5-5"), "claude-opus-5-5");
  assert.equal(safe("2.1.336"), "2.1.336");
  assert.equal(safe("/home/ana/x"), "other");
  assert.equal(safe("C:\\Users\\x"), "other");
  assert.equal(safe("a".repeat(80)), "other");
  assert.equal(safe(undefined), "unknown");
});

test("the card shows the numbers and the flag, and nothing private", () => {
  const { cfg } = month();
  withEnv(isolated(cfg), () => {
    const cards = [capture(() => main(["card"])), capture(() => main(["card", "--json"])), capture(() => main(["card", "--effort", "high", "medium"])),
                   capture(() => main(["card", "--version", "2.1", "2.0", "--json"])), capture(() => main(["card", "--agent", "claude"]))];
    for (const c of cards) {
      assert.equal(c.code, 0, c.out);
      for (const s of SECRETS) assert.ok(!c.out.includes(s), `"${s}" is in the card:\n${c.out}`);
      assert.ok(!/[0-9a-f]{8}\b/.test(c.out.replace(/\d+(\.\d+)*/g, "")), "no hashes or ids");
    }
    const text = cards[0].out;
    assert.match(text, /\*\*Claude Code claude-test\*\* · CLI 2\.1 · effort high · 7 session-days this week, 28 before/);
    assert.match(text, /\| tool errors \| 20\.0 per 100 calls \| 2\.5 \|/);
    assert.match(text, /Flags: .*tool errors \d+% higher \(worse\)/);
    assert.match(text, /What changed: version 2\.1: 100% of the work here, 0% before; effort high/);
    assert.match(text, /\*\*Claude Code other\*\*/, "the path-like model is shown as other");
    assert.match(cards[2].out, /effort high against medium/);
  });
});

// ---- canary --------------------------------------------------------------------------------------

/** A fake agent: writes answer.txt (or nothing, for a "bad" agent) and a Claude Code log of the session. */
function fakeAgent(dir: string, cfg: string, good: boolean): string {
  const script = join(dir, "agent.cjs");
  writeFileSync(script, `
const fs = require("fs"), path = require("path");
if (${good}) fs.writeFileSync("answer.txt", "42");
const proj = path.join(${JSON.stringify(cfg)}, "projects", "canary-" + Date.now() + Math.random());
fs.mkdirSync(proj, { recursive: true });
const now = Date.now();
const line = (o) => JSON.stringify({ cwd: process.cwd(), version: "9.9", ...o });
fs.writeFileSync(path.join(proj, "c.jsonl"), [
  line({ type: "user", timestamp: new Date(now).toISOString(), origin: { kind: "human" }, message: { content: process.argv[2] } }),
  line({ type: "assistant", timestamp: new Date(now + 1000).toISOString(), effort: "low", message: { id: "m", model: "claude-canary", content: [{ type: "text", text: "ok" }] } }),
].join("\\n") + "\\n");
`);
  return script;
}

function canaryHome(): { home: string; cfg: string; folder: string } {
  const home = tmp(), cfg = tmp(), folder = tmp();
  mkdirSync(join(folder, "node_modules", "big"), { recursive: true });
  writeFileSync(join(folder, "node_modules", "big", "x.js"), "skipped");
  writeFileSync(join(folder, "check.cjs"), `process.exit(require("fs").existsSync("answer.txt") ? 0 : 1)`);
  return { home, cfg, folder };
}

test("canary: add copies the folder, run needs --yes, a run records pass or fail with the fingerprint", () => {
  const { home, cfg, folder } = canaryHome();
  addTask(home, "answer", folder, "Write 42 to answer.txt", `node check.cjs`);
  assert.deepEqual(loadTasks(home).map((t) => t.name), ["answer"]);
  assert.ok(!existsSync(join(home, "canary", "tasks", "answer", "node_modules")), "node_modules isn't copied");
  assert.throws(() => addTask(home, "answer", folder, "x", "y"), /already/);
  assert.throws(() => addTask(home, "Bad Name", folder, "x", "y"), /lowercase/);

  writeFileSync(join(home, "canary", "agents.json"), JSON.stringify({ "claude-code": [process.execPath, fakeAgent(tmp(), cfg, true), "{prompt}"] }));
  withEnv(isolated(cfg), () => {
    process.env.VITALS_HOME = home;
    const asked = capture(() => main(["canary", "run"]));
    assert.equal(asked.code, 1);
    assert.match(asked.out, /uses your agent's tokens or quota\. Run again with --yes/);
    assert.equal(loadRuns(home).length, 0, "nothing ran without --yes");

    const ran = capture(() => main(["canary", "run", "--yes"]));
    assert.equal(ran.code, 0, ran.out);
    assert.match(ran.out, /answer: passed in [\d.]+s \(claude-canary, 9\.9, low\)/);
    // The canary's own session is left out of the normal history.
    assert.equal(scan({}).records.filter((r) => r.counts.prompts > 0).length, 0);
  });

  writeFileSync(join(home, "canary", "agents.json"), JSON.stringify({ "claude-code": [process.execPath, fakeAgent(tmp(), cfg, false), "{prompt}"] }));
  const runs = runCanary(home, { agent: "claude-code", times: 2, scan: { root: join(cfg, "projects"), home: tmp() } });
  assert.deepEqual(runs.map((r) => r.passed), [false, false]);
  assert.equal(runs[0].model, "claude-canary");
  const all = loadRuns(home);
  assert.equal(all.length, 3);
  for (const r of all) assert.ok(!JSON.stringify(r).includes("Write 42"), "the prompt isn't in the run history");
  assert.equal(readdirSync(tmpdir()).filter((d) => d.startsWith("vitals-canary-answer-")).length, 0, "throwaway folders are deleted");

  assert.equal(removeTask(home, "answer"), true);
  assert.equal(loadTasks(home).length, 0);
  assert.ok(!existsSync(join(home, "canary", "tasks", "answer")));
  assert.equal(readFileSync(join(home, "canary", "runs.jsonl"), "utf8").trim().split("\n").length, 3, "past runs stay");
});
