import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyCounts, type Agent } from "../../src/vitals/record.js";
import { compareData, compareSides, dayShift, sessionDays, partsOf, reportData, reportText, THRESHOLDS, whatChanged, type Unit } from "../../src/vitals/report.js";
import { emptySignals } from "../../src/vitals/signals.js";
import { quantile, resampledRates, seeded } from "../../src/vitals/stats.js";

/** A made-up session-day: `calls` tool calls of which `errors` failed, and `edits` edits after `reads` reads. */
function unit(day: string, o: { agent?: Agent; session?: string; project?: string; model?: string; version?: string; effort?: string;
                                 calls?: number; errors?: number; reads?: number; edits?: number; loops?: number } = {}): Unit {
  const counts = emptyCounts();
  counts.toolCalls = { Bash: o.calls ?? 100 };
  counts.toolErrors = o.errors ?? 2;
  counts.prompts = 10; counts.replies = 100;
  const signals = emptySignals();
  signals.reads = o.reads ?? 30; signals.edits = o.edits ?? 3; signals.loops = o.loops ?? 0;
  return { day, agent: o.agent ?? "claude-code", model: o.model ?? "m1", version: o.version ?? "1.0", effort: o.effort ?? "medium", activeMinutes: 60,
           counts, signals, session: o.session ?? `s-${day}-${Math.random()}`, project: o.project ?? "p1", kind: "main" };
}

const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => dayShift(from, i));

test("quantiles and seeded resampling repeat exactly", () => {
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
  assert.ok(Number.isNaN(quantile([], 0.5)));
  const a = seeded(7), b = seeded(7);
  assert.equal(a(), b());
  const parts: Array<[number, number]> = [[1, 10], [3, 10], [0, 0]];
  assert.deepEqual(resampledRates(parts, 5, 50, 1), resampledRates(parts, 5, 50, 1));
  assert.deepEqual(resampledRates([], 5, 50, 1), []);
});

test("a steady agent is normal; a real change is flagged, with what changed", () => {
  const base = days("2026-11-01", 28).map((d) => unit(d, { errors: 2 + (d.endsWith("3") ? 1 : 0) }));
  const quiet = days("2026-11-29", 7).map((d) => unit(d, { errors: 2 }));
  const loud = days("2026-11-29", 7).map((d) => unit(d, { errors: 6, version: "2.0" }));
  const ok = compareSides(quiet, base, "seed");
  assert.ok(ok.every((r) => r.status === "normal" || r.status === "context" || r.status === "not-enough"), JSON.stringify(ok.map((r) => r.status)));
  const bad = compareSides(loud, base, "seed").find((r) => r.key === "toolErrors")!;
  assert.equal(bad.status, "higher");
  assert.equal(bad.worse, true);
  assert.equal(bad.sameProjects, "holds");
  assert.deepEqual(whatChanged(loud, base).map((c) => `${c.field}=${c.value}`), ["version=2.0"]);
});

test("read before edit is context: a model that reads only what it needs isn't called worse", () => {
  const base = days("2026-11-01", 28).map((d) => unit(d, { reads: 30, edits: 3 }));
  const lean = days("2026-11-29", 7).map((d) => unit(d, { reads: 6, edits: 3 }));
  const rs = compareSides(lean, base, "s");
  const r = rs.find((x) => x.key === "readBeforeEdit")!;
  assert.equal(r.status, "context");
  assert.equal(r.worse, undefined);
  assert.ok(rs.every((x) => !x.worse), "nothing else changed, so nothing is worse");
});

test("one session can't flag a week, and one stray event can't either", () => {
  const base = days("2026-11-01", 28).map((d) => unit(d));
  const week = days("2026-11-29", 7).map((d, i) => unit(d, { session: `s${i}`, errors: i === 0 ? 40 : 2 }));
  const r = compareSides(week, base, "s").find((x) => x.key === "toolErrors")!;
  assert.equal(r.status, "normal");
  assert.equal(r.oneSession, "s0");
  const stray = days("2026-11-29", 7).map((d, i) => unit(d, { session: `t${i}`, loops: i < 2 ? 1 : 0 }));
  assert.equal(compareSides(stray, base, "s").find((x) => x.key === "loops")!.status, "normal", "2 loops when there were none");
});

test("a change only in projects the baseline never saw is marked as maybe the work", () => {
  const base = days("2026-11-01", 28).map((d) => unit(d, { project: "old" }));
  const week = days("2026-11-29", 7).map((d) => unit(d, { project: "new", errors: 8 }));
  const r = compareSides(week, base, "s").find((x) => x.key === "toolErrors")!;
  assert.equal(r.sameProjects, "no-overlap");
});

test("not enough data is said, not guessed", () => {
  const base = days("2026-11-01", 10).map((d) => unit(d));
  const week = days("2026-11-29", 3).map((d) => unit(d, { errors: 30 }));
  assert.ok(compareSides(week, base, "s").filter((r) => r.status !== "context").every((r) => r.status === "not-enough"));
  assert.equal(partsOf("toolErrors", unit("2026-11-01", { calls: 50, errors: 5 }))[1], 50);
});

test("the report: this week against the 28 days before, per model", () => {
  const units = [
    ...days("2026-11-01", 28).map((d) => unit(d)),
    ...days("2026-11-29", 7).map((d) => unit(d, { errors: 7, effort: "high" })),
    ...days("2026-11-29", 3).map((d) => unit(d, { model: "m2" })),
  ];
  const d = reportData(units, 7, 28, "2026-12-06");
  assert.deepEqual(d.window, ["2026-11-29", "2026-12-05"]);
  assert.deepEqual(d.baseline, ["2026-11-01", "2026-11-28"]);
  assert.equal(d.groups[0].model, "Claude Code m1");
  assert.equal(d.groups[0].results!.find((r) => r.key === "toolErrors")!.status, "higher");
  assert.equal(d.groups[1].results, undefined, "m2 has no history");
  const text = reportText(d);
  assert.match(text, /tool errors\s+7\.0 per 100 calls\s+2\.0/);
  assert.match(text, /effort high: 100% of the work here, 0% before/);
  assert.match(text, /m2: 3 session-days this week, 0 before\.\n  Not enough data/);
});

test("compare: versions within each model, and models with only one side are left out", () => {
  const units = [
    ...days("2026-10-01", 20).map((d) => unit(d, { version: "1.0" })),
    ...days("2026-10-21", 8).map((d) => unit(d, { version: "1.1", errors: 6 })),
    ...days("2026-10-01", 6).map((d) => unit(d, { model: "m2", version: "1.0" })),
  ];
  const d = compareData(units, "version", "1.1", "1.0", "2026-09-01");
  assert.equal(d.groups.length, 1);
  assert.equal(d.groups[0].results!.find((r) => r.key === "toolErrors")!.status, "higher");
  assert.equal(THRESHOLDS.minEvents, 5);
});

test("report and compare on the command line", async () => {
  const { main } = await import("../../src/vitals/cli.js");
  const { mkdtempSync, mkdirSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const env = { ...process.env };
  const dir = mkdtempSync(join(tmpdir(), "vitals-cli-"));
  process.env.CLAUDE_CONFIG_DIR = join(dir, "cfg");
  mkdirSync(join(dir, "cfg", "projects"), { recursive: true });
  process.env.VITALS_HOME = join(dir, "home");
  for (const k of ["CODEX_HOME", "GEMINI_CLI_HOME", "ANTIGRAVITY_CLI_HOME"]) process.env[k] = join(dir, k);   // not this machine's logs
  const out: string[] = [];
  const log = console.log, err = console.error;
  console.log = (s: string) => out.push(s);
  console.error = (s: string) => out.push(s);
  try {
    assert.equal(main(["report"]), 0);
    assert.match(out.join("\n"), /No work in this window/);
    assert.equal(main(["report", "--until", "2026-12-01", "--baseline", "14", "--json"]), 0);
    assert.equal(main(["report", "--until", "1 Dec"]), 2);
    assert.equal(main(["compare"]), 2);
    assert.equal(main(["compare", "--version", "1.0"]), 2);
    assert.equal(main(["compare", "--effort", "high", "medium"]), 0);
    assert.match(out.join("\n"), /No model has session-days on both high and medium/);
    assert.equal(main(["compare", "--agent", "claude", "codex"]), 0);
    assert.equal(main(["compare", "--agent", "claude", "nope"]), 2);
  } finally {
    console.log = log; console.error = err;
    process.env = env;
  }
});

test("agents are kept apart in the report, and compare --agent puts two agents side by side", () => {
  const mk = (agent: Agent, errors: number) => [
    ...days("2026-11-01", 28).map((d) => unit(d, { agent, errors })),
    ...days("2026-11-29", 7).map((d) => unit(d, { agent, errors })),
  ];
  const units = [...mk("claude-code", 2), ...mk("codex", 8)];
  const d = reportData(units, 7, 28, "2026-12-06");
  assert.deepEqual(d.groups.map((g) => g.model).sort(), ["Claude Code m1", "Codex m1"]);
  for (const g of d.groups) assert.equal(g.results!.find((r) => r.key === "toolErrors")!.status, "normal", g.model);
  const c = compareData(units, "agent", "codex", "claude-code", "2026-11-01");
  assert.equal(c.groups.length, 1);
  assert.equal(c.groups[0].results!.find((r) => r.key === "toolErrors")!.status, "higher");
  assert.deepEqual(c.groups[0].changes, []);
});

test("session-days are counted in words that fit the number", () => {
  assert.equal(sessionDays(1), "1 session-day");
  assert.equal(sessionDays(0), "0 session-days");
  assert.equal(sessionDays(30), "30 session-days");
});
