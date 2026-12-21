// Baselines and flags: compare one set of slices (this week, or version A) with another (the weeks
// before, or version B), signal by signal, like with like.
//
// How a signal is compared:
// - Each side's value is its pooled rate: the sum of the signal's counts over the sum of what it's a
//   rate of (reads over edits, errors over calls, ...), so a long day weighs more than a short one.
// - "Usual range" is the range the baseline's value takes in a typical sample of the same number of
//   slices: the baseline's slices are drawn at random (seeded, so the answer repeats) many times, and
//   the middle BAND of those values is the range. A small week has a wider range than a big one.
// - A signal is flagged when the value is outside that range and differs from the usual value by at
//   least MIN_CHANGE. Below the minimum amount of data on either side, it says so instead.
// - A flag is checked again on the projects worked on in both sides, so a new kind of work doesn't
//   look like a worse agent.
import { AGENT_LABELS, totalToolCalls, type Agent, type SessionRecord, type Slice } from "./record.js";
import type { SignalKey } from "./sessions.js";
import { SIGNAL_NAMES } from "./signals.js";
import { quantile, resampledRates, seedOf } from "./stats.js";

/** A slice with the session it belongs to. */
export interface Unit extends Slice { agent: Agent; session: string; project: string; kind: "main" | "subagent" }

export interface Thresholds {
  minSlices: number;       // slices with something to count, on the side being checked
  minBaseSlices: number;   // ... and on the baseline
  band: number;            // the share of resampled values the usual range covers
  minChange: number;       // the smallest relative difference worth a flag
  minEvents: number;       // events behind a flag: seen (higher), or expected at the usual rate (lower)
  draws: number;
}

export const THRESHOLDS: Thresholds = { minSlices: 5, minBaseSlices: 15, band: 0.995, minChange: 0.25, minEvents: 5, draws: 2000 };

/** The least each side needs of what a signal is a rate of, before it's compared. */
export const MIN_BASE: Record<SignalKey, number> = {
  readBeforeEdit: 20, blindEdits: 20, giveUp: 300, doneWithoutProof: 5, interrupts: 120,
  corrections: 20, toolErrors: 200, loops: 200, editsUndone: 20, workPerPrompt: 20,
};

/** What partsOf multiplies a count by, to turn a part back into a number of events. */
const SCALE: Partial<Record<SignalKey, number>> = { giveUp: 100, interrupts: 60, corrections: 10, toolErrors: 100, loops: 100 };

/** Higher is better for these; worse for the rest. */
const HIGHER_IS_BETTER = new Set<SignalKey>([]);
// Context only: shown, never called better or worse. Reads per edit: a model that reads only what it
// needs reads less, and that's not worse. An edit to a file the agent never looked at is: blind edits.
const CONTEXT_ONLY = new Set<SignalKey>(["workPerPrompt", "readBeforeEdit"]);

export const SIGNALS = Object.keys(SIGNAL_NAMES) as SignalKey[];

export function unitsOf(records: SessionRecord[], all = false): Unit[] {
  return records.filter((r) => all || r.kind === "main")
    .flatMap((r) => r.slices.map((x) => ({ ...x, agent: r.agent, session: r.id, project: r.projectId, kind: r.kind })));
}

/** A signal's count and what it's a rate of, for one slice. */
export function partsOf(k: SignalKey, u: Slice): [number, number] {
  const g = u.signals, c = u.counts, calls = totalToolCalls(c);
  switch (k) {
    case "readBeforeEdit": return [g.reads, g.edits];
    case "blindEdits": return [g.blindEdits, g.edits];
    case "giveUp": return [g.giveUpReplies * 100, c.replies];
    case "doneWithoutProof": return [g.doneUnchecked + g.doneAfterFail, g.doneClaims];
    case "interrupts": return [c.interrupts * 60, u.activeMinutes];
    case "corrections": return [g.corrections * 10, c.prompts];
    case "toolErrors": return [c.toolErrors * 100, calls];
    case "loops": return [g.loops * 100, calls];
    case "editsUndone": return [g.undone, g.edits];
    case "workPerPrompt": return [calls, c.prompts];
  }
}

export type Status = "normal" | "higher" | "lower" | "not-enough" | "context";

export interface SignalResult {
  key: SignalKey;
  value?: number;          // the side being checked
  usual?: number;          // the baseline
  low?: number;            // the usual range for a sample this size
  high?: number;
  slices: number;
  baseSlices: number;
  base: number;            // what it's a rate of, summed: edits, replies, calls, ...
  baseBase: number;
  status: Status;
  worse?: boolean;
  change?: number;         // (value - usual) / usual
  sameProjects?: "holds" | "not-held" | "no-overlap";
  oneSession?: string;     // the change comes from this one session: shown, not flagged
}

function pooled(parts: Array<[number, number]>): number | undefined {
  let n = 0, d = 0;
  for (const [a, b] of parts) { n += a; d += b; }
  return d > 0 ? n / d : undefined;
}

function judge(k: SignalKey, a: Unit[], b: Unit[], seed: string, t: Thresholds): SignalResult {
  const pa = a.map((u) => partsOf(k, u)).filter(([, d]) => d > 0);
  const pb = b.map((u) => partsOf(k, u)).filter(([, d]) => d > 0);
  const r: SignalResult = {
    key: k, value: pooled(pa), usual: pooled(pb), slices: pa.length, baseSlices: pb.length,
    base: pa.reduce((s, [, d]) => s + d, 0), baseBase: pb.reduce((s, [, d]) => s + d, 0), status: "not-enough",
  };
  if (CONTEXT_ONLY.has(k)) { r.status = "context"; return r; }
  if (pa.length < t.minSlices || pb.length < t.minBaseSlices || r.base < MIN_BASE[k] || r.baseBase < MIN_BASE[k] ||
      r.value === undefined || r.usual === undefined) return r;
  // The usual range of the difference between a week and the baseline when nothing changed: a made-up
  // week and a made-up baseline, both drawn from the baseline's slices. The baseline is a sample too, so
  // its own wobble belongs in the range (leaving it out made false flags 2 to 4 times too common).
  const weeks = resampledRates(pb, pa.length, t.draws, seedOf(`${seed}|${k}`));
  const bases = resampledRates(pb, pb.length, t.draws, seedOf(`${seed}|${k}|base`));
  const diffs = weeks.slice(0, bases.length).map((w, i) => w - bases[i]);
  r.low = Math.max(0, r.usual + quantile(diffs, (1 - t.band) / 2));
  r.high = r.usual + quantile(diffs, 1 - (1 - t.band) / 2);
  r.change = r.usual > 0 ? (r.value - r.usual) / r.usual : r.value > 0 ? Infinity : 0;
  const outside = r.value < r.low || r.value > r.high;
  // Events behind the difference: one stray loop or give-up shouldn't call a week worse.
  const scale = SCALE[k] ?? 1;
  const events = r.value > r.usual ? (r.value * r.base) / scale : (r.usual * r.base) / scale;
  if (!outside || Math.abs(r.change) < t.minChange || events < t.minEvents) { r.status = "normal"; return r; }
  r.status = r.value > r.usual ? "higher" : "lower";
  r.worse = (r.status === "higher") !== HIGHER_IS_BETTER.has(k);
  return r;
}

/** Every signal for side A against baseline B, with flags checked again on shared projects. */
export function compareSides(a: Unit[], b: Unit[], seed: string, t: Thresholds = THRESHOLDS): SignalResult[] {
  return SIGNALS.map((k) => {
    const r = judge(k, a, b, seed, t);
    if (r.status !== "higher" && r.status !== "lower") return r;
    const one = oneSession(k, a, r, t);
    if (one) { r.oneSession = one; r.status = "normal"; delete r.worse; return r; }
    r.sameProjects = projectCheck(k, a, b, r, t);
    return r;
  });
}

/**
 * The session that makes the change, if leaving it out takes the change below MIN_CHANGE: a change in
 * how the agent works should show across the work, not in one session.
 */
function oneSession(k: SignalKey, a: Unit[], r: SignalResult, t: Thresholds): string | undefined {
  const sessions = [...new Set(a.map((u) => u.session))];
  if (sessions.length < 2) return sessions[0];
  let best: { id: string; change: number } | undefined;
  for (const id of sessions) {
    const v = pooled(a.filter((u) => u.session !== id).map((u) => partsOf(k, u)).filter(([, d]) => d > 0));
    if (v === undefined) continue;
    const change = r.usual! > 0 ? (v - r.usual!) / r.usual! : v > 0 ? Infinity : 0;
    if (!best || Math.abs(change) < Math.abs(best.change)) best = { id, change };
  }
  if (!best) return undefined;
  const sameWay = r.status === "higher" ? best.change > 0 : best.change < 0;
  return sameWay && Math.abs(best.change) >= t.minChange ? undefined : best.id;
}

/** Does the change hold on the projects both sides worked on? Half the change, same direction, is enough. */
function projectCheck(k: SignalKey, a: Unit[], b: Unit[], r: SignalResult, t: Thresholds): SignalResult["sameProjects"] {
  const pa = new Set(a.map((u) => u.project)), pb = new Set(b.map((u) => u.project));
  const shared = [...pa].filter((p) => pb.has(p));
  if (!shared.length) return "no-overlap";
  const keep = (u: Unit) => shared.includes(u.project);
  const va = pooled(a.filter(keep).map((u) => partsOf(k, u)).filter(([, d]) => d > 0));
  const vb = pooled(b.filter(keep).map((u) => partsOf(k, u)).filter(([, d]) => d > 0));
  if (va === undefined || vb === undefined) return "no-overlap";
  const change = vb > 0 ? (va - vb) / vb : va > 0 ? Infinity : 0;
  const same = r.status === "higher" ? change > 0 : change < 0;
  return same && Math.abs(change) >= t.minChange / 2 ? "holds" : "not-held";
}

export interface Change { field: "model" | "version" | "effort"; value: string; share: number; baseShare: number }

/** Fingerprint values much more common on side A than on B, most first: what changed at the same time. */
export function whatChanged(a: Unit[], b: Unit[], fields: Array<Change["field"]> = ["model", "version", "effort"]): Change[] {
  const out: Change[] = [];
  const weight = (u: Unit) => Math.max(1, totalToolCalls(u.counts));
  for (const f of fields) {
    const share = (us: Unit[]) => {
      const m = new Map<string, number>();
      let all = 0;
      for (const u of us) { m.set(u[f], (m.get(u[f]) ?? 0) + weight(u)); all += weight(u); }
      return { m, all };
    };
    const sa = share(a), sb = share(b);
    for (const [v, w] of sa.m) {
      const s = w / sa.all, sbv = sb.all ? (sb.m.get(v) ?? 0) / sb.all : 0;
      if (s - sbv >= 0.25) out.push({ field: f, value: v, share: s, baseShare: sbv });
    }
  }
  return out.sort((x, y) => (y.share - y.baseShare) - (x.share - x.baseShare));
}

/** Units grouped by agent and model ("Codex <model>"), biggest first. */
export function byModel(units: Unit[]): Map<string, Unit[]> {
  const m = new Map<string, Unit[]>();
  for (const u of units) { const k = groupName(u.agent, u.model); m.set(k, [...(m.get(k) ?? []), u]); }
  return new Map([...m].sort((x, y) => y[1].length - x[1].length));
}

export function groupName(agent: Agent, model: string): string {
  return `${AGENT_LABELS[agent]} ${model}`;
}

// ---- formatting ---------------------------------------------------------------------------------

export const UNITS: Record<SignalKey, (v: number) => string> = {
  readBeforeEdit: (v) => `${v.toFixed(1)} per edit`,
  blindEdits: (v) => `${(v * 100).toFixed(1)}% of edits`,
  giveUp: (v) => `${v.toFixed(2)} per 100 replies`,
  doneWithoutProof: (v) => `${(v * 100).toFixed(0)}% of "done"`,
  interrupts: (v) => `${v.toFixed(2)} per hour`,
  corrections: (v) => `${v.toFixed(2)} per 10 prompts`,
  toolErrors: (v) => `${v.toFixed(1)} per 100 calls`,
  loops: (v) => `${v.toFixed(2)} per 100 calls`,
  editsUndone: (v) => `${(v * 100).toFixed(1)}% of edits`,
  workPerPrompt: (v) => `${v.toFixed(1)} calls per prompt`,
};

export const NUM: Record<SignalKey, (v: number) => string> = {
  readBeforeEdit: (v) => v.toFixed(1), blindEdits: (v) => `${(v * 100).toFixed(1)}%`, giveUp: (v) => v.toFixed(2),
  doneWithoutProof: (v) => `${(v * 100).toFixed(0)}%`, interrupts: (v) => v.toFixed(2), corrections: (v) => v.toFixed(2),
  toolErrors: (v) => v.toFixed(1), loops: (v) => v.toFixed(2), editsUndone: (v) => `${(v * 100).toFixed(1)}%`,
  workPerPrompt: (v) => v.toFixed(1),
};

/** The last column. `ids` false leaves session ids out (the card). */
export function verdict(r: SignalResult, ids = true): string {
  switch (r.status) {
    case "context": return "for context";
    case "normal": return r.oneSession ? `normal (one session stood out${ids ? `: ${r.oneSession.slice(0, 8)}` : ""})` : "normal";
    case "not-enough": return `not enough data (${sessionDays(r.slices)})`;
    default: {
      const dir = r.status === "higher" ? "▲ higher" : "▼ lower";
      const pct = Number.isFinite(r.change!) ? ` ${Math.abs(Math.round(r.change! * 100))}%` : "";
      const proj = r.sameProjects === "holds" ? "" : r.sameProjects === "not-held" ? "; not on shared projects: may be the work" : "; no shared projects to check";
      return `${dir}${pct} (${r.worse ? "worse" : "better"}${proj})`;
    }
  }
}

export function resultTable(rs: SignalResult[], labels: [string, string]): string {
  const head = ["signal", labels[0], labels[1], "usual range", ""];
  const body = rs.map((r) => [
    SIGNAL_NAMES[r.key],
    r.value === undefined ? "-" : UNITS[r.key](r.value),
    r.usual === undefined ? "-" : NUM[r.key](r.usual),
    r.low === undefined ? "" : `${NUM[r.key](r.low)} – ${NUM[r.key](r.high!)}`,
    verdict(r),
  ]);
  const width = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (c: string[]) => c.map((x, i) => x.padEnd(width[i])).join("  ").trimEnd();
  return [line(head), ...body.map(line)].join("\n");
}

export function changeLines(cs: Change[]): string[] {
  return cs.map((c) => `${c.field} ${c.value}: ${Math.round(c.share * 100)}% of the work here, ${Math.round(c.baseShare * 100)}% before`);
}

// ---- the report and compare commands ----------------------------------------------------------

/** The local date n days after a YYYY-MM-DD date (n may be negative). */
export function dayShift(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export interface Group {
  model: string;
  slices: number;
  baseSlices: number;
  results?: SignalResult[];
  changes?: Change[];
}

export interface ReportData {
  window: [from: string, to: string];   // inclusive local dates
  baseline: [from: string, to: string];
  groups: Group[];
}

/** This window against the days before it, per model. `until` is the first day after the window. */
export function reportData(units: Unit[], days: number, baselineDays: number, until: string, t: Thresholds = THRESHOLDS): ReportData {
  const wFrom = dayShift(until, -days), bFrom = dayShift(wFrom, -baselineDays);
  const inWindow = units.filter((u) => u.day >= wFrom && u.day < until);
  const inBase = units.filter((u) => u.day >= bFrom && u.day < wFrom);
  const base = byModel(inBase);
  const groups: Group[] = [];
  for (const [model, a] of byModel(inWindow)) {
    const b = base.get(model) ?? [];
    const g: Group = { model, slices: a.length, baseSlices: b.length };
    if (a.length >= t.minSlices && b.length >= t.minBaseSlices) {
      g.results = compareSides(a, b, `${model}|${wFrom}`, t);
      g.changes = whatChanged(a, b, ["version", "effort"]);
    }
    groups.push(g);
  }
  return { window: [wFrom, dayShift(until, -1)], baseline: [bFrom, dayShift(wFrom, -1)], groups };
}

/** "1 session-day", "30 session-days". */
export function sessionDays(n: number): string {
  return `${n} session-day${n === 1 ? "" : "s"}`;
}

export function nice(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function flagsLine(rs: SignalResult[]): string {
  const f = rs.filter((r) => r.status === "higher" || r.status === "lower");
  if (!f.length) return "Nothing outside the usual range.";
  const worse = f.filter((r) => r.worse).length;
  return `${f.length} signal${f.length > 1 ? "s" : ""} outside the usual range (${worse} worse, ${f.length - worse} better).`;
}

export function reportText(d: ReportData): string {
  const out = [`This week (${nice(d.window[0])} – ${nice(d.window[1])}) against the ${nice(d.baseline[0])} – ${nice(d.baseline[1])} before it. Main sessions.`];
  if (!d.groups.length) return out.concat("", "No work in this window.").join("\n");
  for (const g of d.groups) {
    out.push("", `${g.model}: ${sessionDays(g.slices)} this week, ${g.baseSlices} before.`);
    if (!g.results) {
      out.push(g.baseSlices < THRESHOLDS.minBaseSlices
        ? `  Not enough data to compare: it needs ${THRESHOLDS.minBaseSlices} session-days before and ${THRESHOLDS.minSlices} this week.`
        : `  Not enough data this week: it needs ${THRESHOLDS.minSlices} session-days.`);
      continue;
    }
    out.push(resultTable(g.results, ["this week", "usual"]));
    out.push(flagsLine(g.results));
    const ch = changeLines(g.changes ?? []);
    if (ch.length) out.push("What changed in the same time:", ...ch.map((c) => `  ${c}`));
  }
  return out.join("\n");
}

export type Field = "agent" | "model" | "version" | "effort";

export interface CompareData { field: Field; a: string; b: string; from: string; groups: Group[] }

/**
 * Slices with field = a against slices with field = b. Versions and effort levels are compared within
 * each agent and model; agents and models against each other as a whole.
 */
export function compareData(units: Unit[], field: Field, a: string, b: string, from: string, t: Thresholds = THRESHOLDS): CompareData {
  const us = units.filter((u) => u.day >= from);
  const sets = field === "model" || field === "agent" ? new Map([[`${a} / ${b}`, us]]) : byModel(us);
  const groups: Group[] = [];
  for (const [model, list] of sets) {
    const sa = list.filter((u) => u[field] === a), sb = list.filter((u) => u[field] === b);
    if (!sa.length || !sb.length) continue;   // a model used with only one of the two has nothing to compare
    const g: Group = { model, slices: sa.length, baseSlices: sb.length };
    if (sa.length >= t.minSlices && sb.length >= t.minBaseSlices) {
      g.results = compareSides(sa, sb, `${field}|${a}|${b}|${model}`, t);
      // Between two agents the model and version always differ: nothing to learn from saying so.
      g.changes = field === "agent" ? [] : whatChanged(sa, sb, (["model", "version", "effort"] as const).filter((f) => f !== field));
    }
    groups.push(g);
  }
  return { field, a, b, from, groups };
}

export function compareText(d: CompareData): string {
  const out = [`${d.field} ${d.a} against ${d.b}, since ${nice(d.from)}. Main sessions.`];
  if (d.field === "agent") out.push("Two agents are rarely given the same work: read this as how each went for you, not which is better.");
  if (!d.groups.length) return out.concat("", `No model has session-days on both ${d.a} and ${d.b}.`).join("\n");
  for (const g of d.groups) {
    out.push("", `${d.field === "model" || d.field === "agent" ? "" : `${g.model}: `}${sessionDays(g.slices)} on ${d.a}, ${g.baseSlices} on ${d.b}.`);
    if (!g.results) {
      out.push(`  Not enough data: it needs ${THRESHOLDS.minSlices} session-days on ${d.a} and ${THRESHOLDS.minBaseSlices} on ${d.b}.`);
      continue;
    }
    out.push(resultTable(g.results, [d.a, d.b]));
    out.push(flagsLine(g.results));
    const ch = changeLines(g.changes ?? []);
    if (ch.length) out.push(`Also different between the two (so not only the ${d.field}):`, ...ch.map((c) => `  ${c}`));
  }
  return out.join("\n");
}
