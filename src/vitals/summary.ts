// One line about this week, for the end of `budgie report`: is anything worse than usual, and what
// changed with it. It reads what vitals has cached plus what's new since. If vitals has never run,
// it doesn't read the whole history here: it says how to start instead.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { localDay } from "./record.js";
import { dayShift, reportData, unitsOf, type Change, type ReportData, type SignalResult } from "./report.js";
import { scan, vitalsHome } from "./scan.js";
import { SIGNAL_NAMES } from "./signals.js";

const MORE = "See budgie vitals report.";

function moved(r: SignalResult): string {
  const arrow = r.status === "higher" ? "▲" : "▼";
  const pct = Number.isFinite(r.change ?? NaN) ? ` ${Math.abs(Math.round(r.change! * 100))}%` : "";
  const work = r.sameProjects === "not-held" ? ", may be the work" : "";
  return `${SIGNAL_NAMES[r.key]} ${arrow}${pct}${work}`;
}

function changed(c: Change): string {
  return `${c.field} ${c.value} on ${Math.round(c.share * 100)}% of this week's work (${Math.round(c.baseShare * 100)}% before)`;
}

/** The line for a report: nothing compared yet, all as usual, or what got worse and what changed with it. */
export function summaryLine(d: ReportData): string {
  if (!d.groups.length) return "vitals: no agent sessions this week.";
  const compared = d.groups.filter((g) => g.results);
  if (!compared.length) return "vitals: not enough sessions yet to compare this week with your usual.";
  const outside = compared.flatMap((g) => g.results!.filter((r) => r.status === "higher" || r.status === "lower").map((r) => ({ g, r })));
  const worse = outside.filter((x) => x.r.worse);
  if (!worse.length) {
    const better = outside.length;
    return `vitals: nothing worse than your usual this week${better ? ` (${better} signal${better > 1 ? "s" : ""} better)` : ""}. ${MORE}`;
  }
  worse.sort((a, b) => Math.abs(b.r.change ?? 0) - Math.abs(a.r.change ?? 0));
  const shown = worse.slice(0, 2).map(({ g, r }) => `${moved(r)} (${g.model})`);
  const rest = worse.length > 2 ? `, and ${worse.length - 2} more` : "";
  const change = worse[0].g.changes?.[0];
  return `vitals: worse than your usual this week: ${shown.join("; ")}${rest}.${change ? ` At the same time: ${changed(change)}.` : ""} ${MORE}`;
}

/** This week's line, from vitals' cache; a how-to-start line when vitals has never run. */
export function weekLine(env: NodeJS.ProcessEnv = process.env, now = Date.now()): string {
  const home = vitalsHome(env);
  if (!existsSync(join(home, "cache"))) return "vitals: run budgie vitals report to see whether your agent is working differently this week.";
  const until = dayShift(localDay(now), 1);
  const from = dayShift(until, -(7 + 28));
  const { records } = scan({ home, sinceMs: new Date(`${from}T00:00:00`).getTime() });
  return summaryLine(reportData(unitsOf(records), 7, 28, until));
}
