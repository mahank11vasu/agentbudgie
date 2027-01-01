// `vitals card`: the report, or a comparison, as a short card to paste into an issue or a post.
//
// Numbers and fingerprint fields only (agent, model, CLI version, effort). Never a prompt, a reply,
// code, a file or project name, a path or a session id. Every text field that comes from a log goes
// through `safe()`, which lets only a short plain name through, so a path can't reach the card even
// if a log puts one where a model name should be.
import { AGENT_LABELS, totalToolCalls, type Agent } from "./record.js";
import { changeLines, nice, NUM, sessionDays, UNITS, verdict, type CompareData, type Group, type ReportData, type SignalResult, type Unit } from "./report.js";
import { SIGNAL_NAMES } from "./signals.js";

export interface CardRow { signal: string; value?: number; usual?: number; low?: number; high?: number; status: SignalResult["status"]; worse?: boolean; change?: number; text: string }

export interface CardGroup {
  name: string;                    // "Claude Code <model>", or "A / B" for a comparison
  versions: Array<[string, number]>;   // share of the work (tool calls) on the side checked, biggest first
  efforts: Array<[string, number]>;
  slices: number;
  baseSlices: number;
  rows?: CardRow[];
  flags: string[];
  changes: string[];
  canary?: { passed: number; runs: number; basePassed: number; baseRuns: number };
}

export interface Card { kind: "report" | "compare"; heading: string; sides: [string, string]; groups: CardGroup[]; tool: string }

const PLAIN = /^[A-Za-z0-9][A-Za-z0-9._:+@ ()-]{0,63}$/;

/** A fingerprint field, or "other" if it's anything but a short plain name. */
export function safe(s: string | undefined): string {
  if (!s) return "unknown";
  return PLAIN.test(s) && !/[\/\\]/.test(s) ? s : "other";
}

const MAX_GROUPS = 4;

/** "Claude Code <model>" with the model made safe, or "A / B" with both made safe. */
function safeName(name: string): string {
  const label = Object.values(AGENT_LABELS).find((l) => name.startsWith(`${l} `));
  return label ? `${label} ${safe(name.slice(label.length + 1))}` : name.split(" / ").map(safe).join(" / ");
}

function shares(units: Unit[], field: "version" | "effort"): Array<[string, number]> {
  const w = new Map<string, number>();
  let total = 0;
  for (const u of units) { const n = Math.max(1, totalToolCalls(u.counts)); total += n; w.set(safe(u[field]), (w.get(safe(u[field])) ?? 0) + n); }
  return [...w].map(([k, n]): [string, number] => [k, Math.round((n / total) * 100) / 100]).sort((a, b) => b[1] - a[1]).slice(0, 3);
}

function rowsOf(rs: SignalResult[]): CardRow[] {
  return rs.map((r) => ({ signal: SIGNAL_NAMES[r.key], value: r.value, usual: r.usual, low: r.low, high: r.high, status: r.status,
                          worse: r.worse, change: r.change, text: verdict(r, false) }));
}

function flagsOf(rs: SignalResult[] = []): string[] {
  return rs.filter((r) => r.status === "higher" || r.status === "lower").map((r) =>
    `${SIGNAL_NAMES[r.key]} ${Number.isFinite(r.change!) ? `${Math.abs(Math.round(r.change! * 100))}% ` : ""}${r.status} (${r.worse ? "worse" : "better"})`);
}

function groupOf(g: Group, side: Unit[]): CardGroup {
  return {
    name: safeName(g.model),
    versions: shares(side, "version"), efforts: shares(side, "effort"),
    slices: g.slices, baseSlices: g.baseSlices,
    rows: g.results && rowsOf(g.results), flags: flagsOf(g.results),
    changes: changeLines((g.changes ?? []).map((c) => ({ ...c, value: safe(c.value) }))),
  };
}

const groupKey = (agent: Agent, model: string) => `${AGENT_LABELS[agent]} ${model}`;

/** The card for `budgie vitals report`: `units` are the ones the report was made from. */
export function reportCard(d: ReportData, units: Unit[], tool: string): Card {
  const inWindow = units.filter((u) => u.day >= d.window[0] && u.day <= d.window[1]);
  const groups = d.groups.filter((g) => g.results).concat(d.groups.filter((g) => !g.results)).slice(0, MAX_GROUPS)
    .map((g) => groupOf(g, inWindow.filter((u) => groupKey(u.agent, u.model) === g.model)));
  return { kind: "report", heading: `${nice(d.window[0])} – ${nice(d.window[1])} against the ${nice(d.baseline[0])} – ${nice(d.baseline[1])} before`,
           sides: ["this week", "usual"], groups, tool };
}

/** The card for `budgie vitals compare`. */
export function compareCard(d: CompareData, units: Unit[], tool: string): Card {
  const a = safe(d.a), b = safe(d.b);
  const side = units.filter((u) => u.day >= d.from && (d.field === "agent" ? u.agent : u[d.field]) === d.a);
  const groups = d.groups.slice(0, MAX_GROUPS).map((g) => groupOf(g, d.field === "model" || d.field === "agent" ? side
    : side.filter((u) => groupKey(u.agent, u.model) === g.model)));
  return { kind: "compare", heading: `${d.field} ${a} against ${b}, since ${nice(d.from)}`, sides: [a, b], groups, tool };
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const list = (xs: Array<[string, number]>) => xs.map(([k, n]) => (xs.length > 1 ? `${k} (${pct(n)})` : k)).join(", ");

/** The card as Markdown: it reads as plain text too. */
export function cardText(c: Card): string {
  const out = [`**Vitals card** · ${c.heading}`];
  if (!c.groups.length) out.push("", "No work to show.");
  for (const g of c.groups) {
    const fp = [g.versions.length ? `CLI ${list(g.versions)}` : "", g.efforts.length ? `effort ${list(g.efforts)}` : ""].filter(Boolean).join(" · ");
    const days = c.kind === "report" ? `${sessionDays(g.slices)} this week, ${g.baseSlices} before`
      : `${sessionDays(g.slices)} on ${c.sides[0]}, ${g.baseSlices} on ${c.sides[1]}`;
    out.push("", `**${g.name}**${fp ? ` · ${fp}` : ""} · ${days}`);
    if (!g.rows) { out.push("", "Not enough data to compare."); continue; }
    out.push("", `| signal | ${c.sides[0]} | ${c.sides[1]} | usual range | |`, "|---|---|---|---|---|");
    for (const r of g.rows) {
      const key = (Object.keys(SIGNAL_NAMES) as Array<keyof typeof SIGNAL_NAMES>).find((k) => SIGNAL_NAMES[k] === r.signal)!;
      out.push(`| ${r.signal} | ${r.value === undefined ? "-" : UNITS[key](r.value)} | ${r.usual === undefined ? "-" : NUM[key](r.usual)} | ` +
               `${r.low === undefined ? "" : `${NUM[key](r.low)} – ${NUM[key](r.high!)}`} | ${r.text} |`);
    }
    out.push("", g.flags.length ? `Flags: ${g.flags.join("; ")}.` : "Flags: none.");
    if (g.changes.length) out.push(`${c.kind === "report" ? "What changed" : "Also different"}: ${g.changes.join("; ")}.`);
    if (g.canary && g.canary.runs) {
      out.push(`Canary: ${g.canary.passed} of ${g.canary.runs} tasks passed` +
               (g.canary.baseRuns ? ` (${g.canary.basePassed} of ${g.canary.baseRuns} on ${c.sides[1]}).` : "."));
    }
  }
  out.push("", `<sub>${c.tool} · read from local session logs · numbers only</sub>`);
  return out.join("\n");
}
