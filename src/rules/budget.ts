// The budget rule: how much of each limit is used, which ones are over, and which heads-up is due.
import type { Config } from "../config.js";
import type { SessionState } from "../state.js";
import { weighted } from "../usage.js";

export interface Measure {
  key: "tokens" | "turns" | "steps" | "minutes" | "usd" | "fiveHour" | "weekly";
  label: string;
  used: number;
  limit: number;
  percent: number;
  text: string;  // "412k of 400k tokens"
}

export function fmt(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${+(n / 1000).toFixed(1)}k`;
  return `${Math.round(n * 100) / 100}`;
}

function measure(key: Measure["key"], label: string, used: number, limit: number, text: string): Measure {
  return { key, label, used, limit, percent: limit > 0 ? (100 * used) / limit : 100, text };
}

/** Every limit that is set and has data, with how much of it is used. */
export function measures(s: SessionState, cfg: Config, nowSec = Date.now() / 1000): Measure[] {
  const b = cfg.budget;
  const x = s.extra;
  const out: Measure[] = [];
  if (b.tokens !== null) {
    const used = weighted(s.tokens, cfg.weights);
    const limit = b.tokens + x.tokens;
    out.push(measure("tokens", "tokens", used, limit, `${fmt(used)} of ${fmt(limit)} tokens`));
  }
  if (b.turns !== null) {
    const limit = b.turns + x.turns;
    out.push(measure("turns", "prompts", s.turns, limit, `${s.turns} of ${limit} prompts`));
  }
  if (b.steps !== null) {
    const limit = b.steps + x.steps;
    out.push(measure("steps", "tool calls", s.steps, limit, `${s.steps} of ${limit} tool calls`));
  }
  if (b.minutes !== null) {
    const used = s.activeMs / 60_000;
    const limit = b.minutes + x.minutes;
    out.push(measure("minutes", "minutes", used, limit, `${Math.round(used)} of ${limit} active minutes`));
  }
  const snap = s.snapshot;
  if (b.usd !== null && snap?.costUsd !== undefined) {
    const limit = b.usd + x.usd;
    out.push(measure("usd", "dollars", snap.costUsd, limit, `$${snap.costUsd.toFixed(2)} of $${limit} (agent's estimate)`));
  }
  // plan limits only while their window is still open; the user can't buy more, only wait or raise the cap
  if (b.fiveHourPercent !== null && snap?.fiveHourPercent !== undefined && (snap.fiveHourResetsAt ?? Infinity) > nowSec) {
    const limit = Math.min(100, b.fiveHourPercent);  // plan limits are not extendable with `extend`
    out.push(measure("fiveHour", "5-hour plan limit", snap.fiveHourPercent, limit,
      `${Math.round(snap.fiveHourPercent)}% of the 5-hour plan limit used (stop set at ${limit}%)`));
  }
  if (b.weeklyPercent !== null && snap?.weeklyPercent !== undefined && (snap.weeklyResetsAt ?? Infinity) > nowSec) {
    const limit = Math.min(100, b.weeklyPercent);
    out.push(measure("weekly", "weekly plan limit", snap.weeklyPercent, limit,
      `${Math.round(snap.weeklyPercent)}% of the weekly plan limit used (stop set at ${limit}%)`));
  }
  return out;
}

export function over(ms: Measure[]): Measure[] {
  return ms.filter((m) => m.used >= m.limit);
}

export function top(ms: Measure[]): Measure | undefined {
  return ms.reduce<Measure | undefined>((a, m) => (!a || m.percent > a.percent ? m : a), undefined);
}

/** The highest heads-up level reached and not yet given, if any. Marks it as given. */
export function dueWarning(s: SessionState, cfg: Config, ms: Measure[]): { level: number; m: Measure } | undefined {
  const t = top(ms);
  if (!t) return undefined;
  const levels = cfg.budget.warnAt.filter((l) => l < 100 && t.percent >= l && !s.warned.includes(l));
  if (!levels.length) return undefined;
  s.warned.push(...levels);
  return { level: Math.max(...levels), m: t };
}

const EXTEND = "`budgie extend` (or `npx agentbudgie extend`)";
const EXAMPLE: Record<Measure["key"], string> = {
  tokens: "200k", turns: "10 prompts", steps: "20 steps", minutes: "30m", usd: "$2", fiveHour: "", weekly: "",
};

/** An `extend` amount that fits what ran out, e.g. "20 steps" when tool calls ran out. */
export function exampleExtend(o: Measure[]): string {
  return EXAMPLE[o.find((m) => EXAMPLE[m.key])?.key ?? "tokens"] || "200k";
}

function howToContinue(o: Measure[]): string {
  const plan = o.some((m) => m.key === "fiveHour" || m.key === "weekly");
  const other = o.some((m) => m.key !== "fiveHour" && m.key !== "weekly");
  const parts: string[] = [];
  if (other) parts.push(`run ${EXTEND}, e.g. \`budgie extend ${exampleExtend(o)}\``);
  if (plan) parts.push("raise or remove the plan limit stop in ~/.agentbudgie/config.json, or wait for the limit to reset");
  return parts.join("; or ");
}

/** What the agent sees when a tool call is refused. Facts, not orders. */
export function stopForAgent(o: Measure[]): string {
  return `agentbudgie: the budget for this session is used up (${o.map((m) => m.text).join("; ")}). ` +
    "Tool calls are paused until the user raises the budget. A short note to the user on what is done " +
    "and what is left will help them decide.";
}

/** What the user sees when their prompt is held back. */
export function stopForUser(o: Measure[], savepoint?: string): string {
  const extendable = o.some((m) => m.key !== "fiveHour" && m.key !== "weekly");
  return `agentbudgie: budget used up (${o.map((m) => m.text).join("; ")}). To continue, ${howToContinue(o)}.` +
    (extendable ? ` In Claude Code you can run it right here with \`!\`, e.g. \`! budgie extend ${exampleExtend(o)}\`.` : "") +
    (savepoint ? ` Or start a new session: the save point at ${savepoint} is offered to it, so the work carries on.` : "");
}

export function warningForAgent(level: number, m: Measure): string {
  return `agentbudgie: ${Math.round(m.percent)}% of this session's budget is used (${m.text}; heads-up at ${level}%). ` +
    "Work that fits in the rest of the budget, and a summary before it runs out, will avoid a hard stop.";
}
