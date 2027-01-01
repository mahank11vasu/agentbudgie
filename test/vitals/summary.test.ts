// The vitals line at the end of `budgie report`, and the vitals lines in `budgie doctor`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Group, ReportData, SignalResult } from "../../src/vitals/report.js";
import { vitalsHome } from "../../src/vitals/scan.js";
import { summaryLine } from "../../src/vitals/summary.js";
import { vitalsDir, vitalsLines } from "../../src/doctor.js";

const tmp = () => mkdtempSync(join(tmpdir(), "vitals-summary-"));

const r = (key: SignalResult["key"], status: SignalResult["status"], extra: Partial<SignalResult> = {}): SignalResult =>
  ({ key, status, slices: 7, baseSlices: 28, base: 100, baseBase: 400, ...extra });
const week = (groups: Group[]): ReportData => ({ window: ["2026-12-26", "2027-01-01"], baseline: ["2026-11-28", "2026-12-25"], groups });
const opus = (results?: SignalResult[], changes: Group["changes"] = []): Group =>
  ({ model: "Claude Code claude-opus-5-5", slices: 7, baseSlices: 28, results, changes });

test("summary: no sessions, and not enough data yet", () => {
  assert.equal(summaryLine(week([])), "vitals: no agent sessions this week.");
  assert.equal(summaryLine(week([opus(undefined)])), "vitals: not enough sessions yet to compare this week with your usual.");
});

test("summary: all as usual, and only better", () => {
  assert.equal(summaryLine(week([opus([r("toolErrors", "normal"), r("loops", "not-enough")])])),
    "vitals: nothing worse than your usual this week. See budgie vitals report.");
  assert.equal(summaryLine(week([opus([r("toolErrors", "lower", { worse: false, change: -0.5 })])])),
    "vitals: nothing worse than your usual this week (1 signal better). See budgie vitals report.");
});

test("summary: what got worse, biggest first, with what changed at the same time", () => {
  const line = summaryLine(week([opus([
    r("toolErrors", "higher", { worse: true, change: 1.5, sameProjects: "holds" }),
    r("readBeforeEdit", "lower", { worse: true, change: -0.3, sameProjects: "not-held" }),
    r("giveUp", "higher", { worse: true, change: 2 }),
    r("loops", "lower", { worse: false, change: -0.6 }),
  ], [{ field: "version", value: "2.1.41", share: 1, baseShare: 0 }])]));
  assert.equal(line, "vitals: worse than your usual this week: give-up phrases ▲ 200% (Claude Code claude-opus-5-5); " +
    "tool errors ▲ 150% (Claude Code claude-opus-5-5), and 1 more. " +
    "At the same time: version 2.1.41 on 100% of this week's work (0% before). See budgie vitals report.");
  assert.match(summaryLine(week([opus([r("readBeforeEdit", "lower", { worse: true, change: -0.3, sameProjects: "not-held" })])])),
    /read before edit ▼ 30%, may be the work \(Claude Code/);
});

test("doctor finds vitals' data where vitals keeps it", () => {
  for (const env of [{}, { AGENTBUDGIE_HOME: "/a" }, { VITALS_HOME: "/v" }, { AGENTBUDGIE_HOME: "/a", VITALS_HOME: "/v" }]) {
    assert.equal(vitalsDir(env), vitalsHome(env));
  }
});

test("doctor: not run yet, session files read, and an old ~/.vitals left over", () => {
  const root = tmp();
  const env = { AGENTBUDGIE_HOME: join(root, "ab") };
  const none = join(root, "no-old");
  assert.match(vitalsLines(env, none).join("\n"), /not run yet: try budgie vitals report/);
  mkdirSync(join(root, "ab", "vitals", "cache"), { recursive: true });
  writeFileSync(join(root, "ab", "vitals", "cache", "claude-code.json"), JSON.stringify({ v: 1, files: { a: {}, b: {} } }));
  writeFileSync(join(root, "ab", "vitals", "cache", "codex.json"), JSON.stringify({ v: 1, files: { c: {} } }));
  writeFileSync(join(root, "ab", "vitals", "cache", "gemini-cli.json"), JSON.stringify({ v: 1, files: {} }));
  assert.match(vitalsLines(env, none).join("\n"), /session files read: 3, from 2 agents/);
  const old = join(root, ".vitals");
  mkdirSync(old);
  assert.match(vitalsLines(env, old).join("\n"), /\.vitals from the old stand-alone vitals is still there/);
  writeFileSync(join(old, "MOVED.txt"), "moved");
  assert.doesNotMatch(vitalsLines(env, old).join("\n"), /still there/);
  assert.doesNotMatch(vitalsLines({ ...env, VITALS_HOME: join(root, "v") }, join(root, "x")).join("\n"), /still there/);
});

test("budgie report ends with the vitals line: how to start, then this week's news", async () => {
  const root = tmp();
  const { writeSampleLogs } = await import(pathToFileURL(resolve("scripts", "vitals", "sample-logs.mjs")).href) as { writeSampleLogs(h: string): void };
  writeSampleLogs(root);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, USERPROFILE: root, AGENTBUDGIE_HOME: join(root, ".agentbudgie"),
    CLAUDE_CONFIG_DIR: join(root, ".claude"), CODEX_HOME: join(root, ".codex"), GEMINI_CLI_HOME: join(root, "gemini"),
    ANTIGRAVITY_CLI_HOME: join(root, "antigravity") };
  delete env.VITALS_HOME;
  const budgie = (args: string[]) => spawnSync(process.execPath, [join("build", "src", "cli.js"), ...args], { env, encoding: "utf8" });

  const before = budgie(["report", "--days", "7"]);
  assert.equal(before.status, 0, before.stderr);
  assert.match(before.stdout, /\n\nvitals: run budgie vitals report to see whether your agent is working differently this week\.\n$/);

  assert.equal(budgie(["vitals", "report"]).status, 0);
  const after = budgie(["report", "--days", "7"]);
  assert.match(after.stdout, /vitals: worse than your usual this week: .*tool errors ▲ \d+% \(Claude Code claude-opus-5-5\)/);
  assert.match(after.stdout, /At the same time: version 2\.1\.41 on 100% of this week's work \(0% before\)\./);

  const json = budgie(["report", "--days", "7", "--json"]);
  assert.doesNotThrow(() => JSON.parse(json.stdout), "--json stays plain JSON");
});

test("the report line reads only so much new log data; past that, it says how to catch up", async () => {
  const root = tmp();
  const { writeSampleLogs } = await import(pathToFileURL(resolve("scripts", "vitals", "sample-logs.mjs")).href) as { writeSampleLogs(h: string): void };
  writeSampleLogs(root);
  const saved = { ...process.env };
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: join(root, ".claude"), CODEX_HOME: join(root, ".codex"),
    GEMINI_CLI_HOME: join(root, "gemini"), ANTIGRAVITY_CLI_HOME: join(root, "antigravity"), VITALS_HOME: join(root, "v") });
  try {
    const { pendingBytes } = await import("../../src/vitals/scan.js");
    const { weekLine } = await import("../../src/vitals/summary.js");
    mkdirSync(join(root, "v", "cache"), { recursive: true });
    const before = pendingBytes({ home: join(root, "v") });
    assert.ok(before > 10_000, "every sample log is new");
    assert.match(weekLine(process.env, Date.now(), 1000), /^vitals: \d+ MB of new session logs since vitals last read them, left out here so this report stays quick\. Run budgie vitals report to catch up\.$/);
    assert.equal(pendingBytes({ home: join(root, "v") }), before, "the catch-up line read nothing");
    assert.match(weekLine(process.env, Date.now(), before), /^vitals: worse than your usual this week/, "within the limit it reads and reports");
    assert.equal(pendingBytes({ home: join(root, "v") }), 0, "and then everything is in the cache");
  } finally { process.env = saved; }
});
