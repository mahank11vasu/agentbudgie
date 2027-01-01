// How often is Vitals right? Runs the real comparison (compareSides, whatChanged) on many made-up
// months whose answer is known, and counts:
//   - false alarms: a signal called worse (or flagged at all) when nothing about the agent changed;
//   - catches: a real change flagged, in the right direction;
//   - labels: a change that comes from new work is marked "maybe the work".
// Days are noisy on purpose: each day's rates wobble (as real days do) and counts are drawn at random.
// Usage: npm run build && node scripts/accuracy.mjs [trials]   (default 200 per scenario)
import { compareSides, dayShift, THRESHOLDS, whatChanged } from "../../build/src/vitals/report.js";
import { emptyCounts } from "../../build/src/vitals/record.js";
import { emptySignals } from "../../build/src/vitals/signals.js";
import { seeded, seedOf } from "../../build/src/vitals/stats.js";

const TRIALS = Number(process.argv[2] ?? 200);
// To try other thresholds: BAND=0.99 MIN_CHANGE=0.4 node scripts/accuracy.mjs
const T = { ...THRESHOLDS, ...(process.env.BAND ? { band: Number(process.env.BAND) } : {}),
            ...(process.env.MIN_CHANGE ? { minChange: Number(process.env.MIN_CHANGE) } : {}),
            ...(process.env.MIN_EVENTS ? { minEvents: Number(process.env.MIN_EVENTS) } : {}) };

/** Usual rates of a steady agent: per tool call, per edit, per reply, per claim, per hour, per prompt. */
const BASE = { errors: 0.03, blind: 0.01, giveUp: 0.003, unproven: 0.3, interruptsPerHour: 0.15,
               corrections: 0.01, loops: 0.0005, undone: 0.025, readsPerEdit: 10 };

function rng(seed) {
  const r = seeded(seedOf(seed));
  const normal = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const poisson = (l) => {                      // Knuth for small l, normal approximation above
    if (l <= 0) return 0;
    if (l > 30) return Math.max(0, Math.round(l + Math.sqrt(l) * normal()));
    let k = 0, p = 1; const L = Math.exp(-l);
    do { k++; p *= r(); } while (p > L);
    return k - 1;
  };
  const binom = (n, p) => poisson(n * Math.min(1, p));
  const wobble = () => Math.exp(0.35 * normal() - 0.06);   // a day's rate: about ±35%, mean about 1
  return { r, poisson, binom, wobble, int: (a, b) => a + Math.floor(r() * (b - a + 1)) };
}

/** One session-day. `m` multiplies rates; `o` sets fingerprint and project. */
function day(g, date, m = {}, o = {}) {
  const calls = g.int(30, 250), minutes = g.int(20, 180), prompts = g.int(3, 25);
  const edits = Math.max(1, g.binom(calls, 0.08)), claims = g.binom(prompts, 0.4);
  const counts = emptyCounts();
  counts.toolCalls = { Bash: calls };
  counts.toolErrors = g.binom(calls, BASE.errors * (m.errors ?? 1) * g.wobble());
  counts.prompts = prompts; counts.replies = Math.round(calls * 0.8);
  counts.interrupts = g.poisson(BASE.interruptsPerHour * (m.interrupts ?? 1) * g.wobble() * minutes / 60);
  const s = emptySignals();
  s.edits = edits;
  s.reads = g.poisson(edits * BASE.readsPerEdit * (m.reads ?? 1) * g.wobble());
  s.blindEdits = Math.min(edits, g.binom(edits, BASE.blind * (m.blind ?? 1) * g.wobble()));
  s.giveUpReplies = g.binom(counts.replies, BASE.giveUp * (m.giveUp ?? 1) * g.wobble());
  s.doneClaims = claims;
  s.doneUnchecked = Math.min(claims, g.binom(claims, Math.min(0.95, BASE.unproven * (m.unproven ?? 1) * g.wobble())));
  s.corrections = g.binom(prompts, BASE.corrections * (m.corrections ?? 1) * g.wobble());
  s.loops = g.binom(calls, BASE.loops * (m.loops ?? 1) * g.wobble());
  s.undone = Math.min(edits, g.binom(edits, BASE.undone * (m.undone ?? 1) * g.wobble()));
  return { day: date, agent: "claude-code", model: o.model ?? "m1", version: o.version ?? "1.0", effort: o.effort ?? "medium",
           activeMinutes: minutes, counts, signals: s, session: `s${g.int(0, 1e9)}`, project: o.project ?? `p${g.int(1, 4)}`, kind: "main" };
}

/** `n` days from `from`, with `perDay` sessions a day (1 to 3 if not given). */
function span(g, from, n, perDay, m, o) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const k = perDay ?? g.int(1, 3);
    for (let j = 0; j < k; j++) out.push(day(g, dayShift(from, i), typeof m === "function" ? m(i, j) : m, typeof o === "function" ? o(i, j) : o));
  }
  return out;
}

const SIGNAL_OF = { errors: "toolErrors", blind: "blindEdits", giveUp: "giveUp", unproven: "doneWithoutProof",
                    interrupts: "interrupts", corrections: "corrections", loops: "loops", undone: "editsUndone" };

/** Each scenario: how its week is made, and what counts as right. */
const SCENARIOS = [
  { name: "steady agent, nothing changed", kind: "quiet", week: (g) => span(g, "2026-11-29", 7) },
  { name: "model reads 60% less, same results", kind: "quiet", week: (g) => span(g, "2026-11-29", 7, undefined, { reads: 0.4 }) },
  { name: "busy week (3 sessions a day), same rates", kind: "quiet", week: (g) => span(g, "2026-11-29", 7, 3) },
  { name: "quiet week (2 session-days)", kind: "quiet", week: (g) => span(g, "2026-11-29", 2, 1) },
  { name: "one wild session (errors x8)", kind: "quiet",
    week: (g) => span(g, "2026-11-29", 7, 1, (i) => (i === 3 ? { errors: 8 } : {})) },
  ...[["errors", 1.5], ["errors", 2], ["errors", 3], ["blind", 3], ["blind", 6], ["giveUp", 4], ["unproven", 1.6],
      ["interrupts", 2.5], ["corrections", 4], ["loops", 8], ["undone", 3]]
    .map(([k, x]) => ({ name: `worse: ${SIGNAL_OF[k]} x${x}`, kind: "worse", signal: SIGNAL_OF[k],
                        week: (g) => span(g, "2026-11-29", 7, undefined, { [k]: x }) })),
  { name: "better: tool errors x0.4", kind: "better", signal: "toolErrors",
    week: (g) => span(g, "2026-11-29", 7, undefined, { errors: 0.4 }) },
  { name: "new version mid-week, errors x2.5 on it", kind: "worse", signal: "toolErrors", changed: "version=2.0",
    week: (g) => span(g, "2026-11-29", 7, 2, (i) => (i >= 3 ? { errors: 2.5 } : {}), (i) => (i >= 3 ? { version: "2.0" } : {})) },
  { name: "new kind of work only (errors x2.5, new project)", kind: "work", signal: "toolErrors",
    week: (g) => span(g, "2026-11-29", 7, undefined, { errors: 2.5 }, { project: "new" }) },
];

const rows = [], falseNotes = [];
for (const sc of SCENARIOS) {
  let anyWorse = 0, anyFlag = 0, caught = 0, rightWay = 0, labelled = 0, named = 0, notEnough = 0;
  const falseBy = {};
  for (let t = 0; t < TRIALS; t++) {
    const g = rng(`${sc.name}#${t}`);
    const base = span(g, "2026-11-01", 28);
    const week = sc.week(g);
    const rs = compareSides(week, base, `trial${t}`, T);
    const flagged = rs.filter((r) => r.status === "higher" || r.status === "lower");
    if (rs.every((r) => r.status === "not-enough" || r.status === "context")) notEnough++;
    const others = sc.signal ? flagged.filter((r) => r.key !== sc.signal) : flagged;
    if (others.some((r) => r.worse)) anyWorse++;
    for (const r of others) falseBy[r.key] = (falseBy[r.key] ?? 0) + 1;
    if (others.length) anyFlag++;
    if (sc.signal) {
      const r = rs.find((x) => x.key === sc.signal);
      if (r.status === "higher" || r.status === "lower") {
        caught++;
        if (sc.kind === "better" ? r.worse === false : r.worse === true) rightWay++;
        if (sc.kind === "work" && r.sameProjects === "no-overlap") labelled++;
      }
      if (sc.changed && whatChanged(week, base).some((c) => `${c.field}=${c.value}` === sc.changed)) named++;
    }
  }
  const pct = (n) => `${((100 * n) / TRIALS).toFixed(1)}%`;
  sc.stats = { anyWorse, caught };
  rows.push({
    scenario: sc.name,
    "caught": sc.signal ? pct(caught) : "-",
    "right direction": sc.signal ? (caught ? `${((100 * rightWay) / caught).toFixed(0)}%` : "-") : "-",
    "false 'worse' elsewhere": pct(anyWorse),
    "any other flag": pct(anyFlag),
    "note": sc.kind === "work" ? `marked maybe the work: ${caught ? ((100 * labelled) / caught).toFixed(0) : 0}%`
          : sc.changed ? `named the change: ${pct(named)}` : notEnough ? `said not enough data: ${pct(notEnough)}` : "",
  });
  if (Object.keys(falseBy).length) falseNotes.push(`${sc.name}: ${Object.entries(falseBy).map(([k, n]) => `${k} ${n}`).join(", ")}`);
}

const quiet = SCENARIOS.filter((x) => x.kind === "quiet" && !x.name.startsWith("quiet week"));
const worse = SCENARIOS.filter((x) => x.kind === "worse");
const avg = (xs, f) => (100 * xs.reduce((a, x) => a + f(x), 0)) / xs.length / TRIALS;
const summary = `band ${T.band}, min change ${T.minChange}, min events ${T.minEvents}: false "worse" in ${avg(quiet, (x) => x.stats.anyWorse).toFixed(1)}% of unchanged weeks; ` +
  `real changes caught ${avg(worse, (x) => x.stats.caught).toFixed(1)}% on average`;
if (process.env.SUMMARY) { console.log(summary); process.exit(0); }
console.log(`Vitals accuracy: ${TRIALS} made-up months per scenario (28-day baseline, 7-day week, noisy days)\n${summary}\n`);
console.table(rows);
if (falseNotes.length) console.log("\nOther flags, by signal (trials):\n  " + falseNotes.join("\n  "));
