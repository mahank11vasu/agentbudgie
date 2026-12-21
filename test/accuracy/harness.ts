// Labelled cases and how they are scored.
//
// Every case says whether agentbudgie should step in ("in": hide, refuse, cut or stop) or let the
// thing through ("through"), and `run` reports what it did. The labels come from what the rule is for,
// not from what the code happens to do. A case the rule gets wrong on purpose or for now carries a
// `gap` note (why), so the tests stay green while the numbers stay honest: a gap still counts as a
// miss or a wrong stop in the table.

export type Expect = "in" | "through";

/** stepped: it did step in. exact: for a sequence of calls, it stepped in at exactly the expected calls and nowhere else. */
export interface Outcome { stepped: boolean; exact?: boolean }

export interface AccCase {
  rule: string;
  name: string;
  expect: Expect;
  run: () => Outcome | boolean;
  gap?: string;
}

export type Verdict = "tp" | "tn" | "fp" | "fn";

export function outcome(c: AccCase): Outcome {
  const r = c.run();
  return typeof r === "boolean" ? { stepped: r } : r;
}

export function verdictOf(c: AccCase, o: Outcome = outcome(c)): Verdict {
  if (c.expect === "through") return o.stepped ? "fp" : "tn";
  // an "in" case that stepped in at the wrong call did not do its job
  return o.stepped && o.exact !== false ? "tp" : "fn";
}

export interface Row {
  rule: string;
  cases: number;
  correct: number;
  falseStops: number;   // let-through cases it stepped in on
  misses: number;       // step-in cases it let through
  gaps: number;         // how many of the wrong ones are known gaps
  precision: number;
  recall: number;
}

export function score(cases: AccCase[]): Row[] {
  const rows = new Map<string, { tp: number; tn: number; fp: number; fn: number; gaps: number }>();
  for (const c of cases) {
    const r = rows.get(c.rule) ?? { tp: 0, tn: 0, fp: 0, fn: 0, gaps: 0 };
    const v = verdictOf(c);
    r[v]++;
    if (c.gap && (v === "fp" || v === "fn")) r.gaps++;
    rows.set(c.rule, r);
  }
  return [...rows].map(([rule, r]) => ({
    rule, cases: r.tp + r.tn + r.fp + r.fn, correct: r.tp + r.tn, falseStops: r.fp, misses: r.fn, gaps: r.gaps,
    precision: r.tp + r.fp ? r.tp / (r.tp + r.fp) : NaN,
    recall: r.tp + r.fn ? r.tp / (r.tp + r.fn) : NaN,
  }));
}

const pct = (x: number) => (Number.isNaN(x) ? "n/a" : `${(x * 100).toFixed(1)}%`);

export function format(rows: Row[]): string {
  const total = rows.reduce((t, r) => ({
    rule: "all", cases: t.cases + r.cases, correct: t.correct + r.correct, falseStops: t.falseStops + r.falseStops,
    misses: t.misses + r.misses, gaps: t.gaps + r.gaps, precision: NaN, recall: NaN,
  }), { rule: "all", cases: 0, correct: 0, falseStops: 0, misses: 0, gaps: 0, precision: NaN, recall: NaN });
  const head = ["rule", "cases", "correct", "wrong stops", "misses", "of which known gaps", "precision", "recall"];
  const body = [...rows, total].map((r) => [r.rule, String(r.cases), String(r.correct), String(r.falseStops), String(r.misses),
    String(r.gaps), r.rule === "all" ? "" : pct(r.precision), r.rule === "all" ? "" : pct(r.recall)]);
  const w = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(w[i]) : c.padStart(w[i]))).join("  ");
  return [line(head), w.map((n) => "-".repeat(n)).join("  "), ...body.map(line)].join("\n");
}

/** Build a fake secret from parts, so no scanner (or push protection) takes a test file for a leak. */
export const cat = (...parts: string[]): string => parts.join("");

/** A fake value of exactly n characters: the seed repeated. Pick a seed with no run of one character. */
export const fill = (n: number, seed: string): string => seed.repeat(Math.ceil(n / seed.length)).slice(0, n);
