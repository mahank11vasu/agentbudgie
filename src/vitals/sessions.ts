// `vitals sessions`: one line per session with its fingerprint and raw counts, to check by hand.
import { AGENT_LABELS, totalToolCalls, type SessionRecord } from "./record.js";
import { SIGNAL_NAMES, signalValues, type SignalValues } from "./signals.js";
import type { ScanStats } from "./scan.js";

export interface SessionsOptions { all?: boolean; sinceMs?: number }

export type SignalKey = keyof SignalValues;

/** "blind-edits" -> "blindEdits"; undefined if there's no such signal. */
export function signalKey(name: string): SignalKey | undefined {
  const k = name.replace(/-(\w)/g, (_, c: string) => c.toUpperCase()) as SignalKey;
  return k in SIGNAL_NAMES ? k : undefined;
}

export function signalOptions(): string {
  return Object.keys(SIGNAL_NAMES).map((k) => k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())).join(", ");
}

export function valuesOf(r: SessionRecord): SignalValues {
  return signalValues(r.signals, { prompts: r.counts.prompts, replies: r.counts.replies, toolCalls: totalToolCalls(r.counts),
    toolErrors: r.counts.toolErrors, interrupts: r.counts.interrupts, activeMinutes: r.activeMinutes });
}

/** Where a value comes from, as "n / d". */
function basisOf(k: SignalKey, r: SessionRecord): string {
  const g = r.signals, c = r.counts, calls = totalToolCalls(c);
  switch (k) {
    case "readBeforeEdit": return `${g.reads} reads / ${g.edits} edits`;
    case "blindEdits": return `${g.blindEdits} / ${g.edits} edits`;
    case "giveUp": return `${g.giveUpReplies} / ${c.replies} replies` +
      (Object.keys(g.giveUp).length ? ` (${Object.entries(g.giveUp).map(([id, n]) => `${id} ${n}`).join(", ")})` : "");
    case "doneWithoutProof": return `${g.doneUnchecked} unchecked + ${g.doneAfterFail} after a failed check / ${g.doneClaims} "done"`;
    case "interrupts": return `${c.interrupts} in ${Math.round(r.activeMinutes)} min`;
    case "corrections": return `${g.corrections} / ${c.prompts} prompts`;
    case "toolErrors": return `${c.toolErrors} / ${calls} calls`;
    case "loops": return `${g.loops} / ${calls} calls`;
    case "editsUndone": return `${g.undone} / ${g.edits} edits`;
    case "workPerPrompt": return `${calls} calls / ${c.prompts} prompts`;
  }
}

/** Sessions that have a value for the signal, worst first (fewest reads per edit; most of the rest). */
export function bySignal(rows: SessionRecord[], k: SignalKey): Array<{ r: SessionRecord; value: number }> {
  const low = k === "readBeforeEdit";
  return rows.map((r) => ({ r, value: valuesOf(r)[k] }))
    .filter((x): x is { r: SessionRecord; value: number } => x.value !== undefined)
    .sort((a, b) => (low ? a.value - b.value : b.value - a.value));
}

export function signalTable(rows: Array<{ r: SessionRecord; value: number }>, k: SignalKey): string {
  const head = ["started", "agent", "model", "version", "effort", SIGNAL_NAMES[k], "from", "project", "session"];
  const body = rows.map(({ r, value }) => [localTime(r.start), AGENT_LABELS[r.agent], r.fingerprint.model.replace(/^claude-/, ""),
    r.fingerprint.version, r.fingerprint.effort, value.toFixed(2), basisOf(k, r), r.project, r.id.slice(0, 8)]);
  const width = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === cells.length - 1 ? c : i === 5 ? c.padStart(width[i]) : c.padEnd(width[i]))).join("  ").trimEnd();
  return [line(head), ...body.map(line)].join("\n");
}

/** The sessions to show, oldest first. Subagents only with `all`. */
export function pickSessions(records: SessionRecord[], o: SessionsOptions): SessionRecord[] {
  return records
    .filter((r) => (o.all || r.kind === "main") && r.start !== undefined)
    .filter((r) => o.sinceMs === undefined || Date.parse(r.end ?? r.start ?? "") >= o.sinceMs)
    .sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
}

function localTime(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function minutes(m: number): string {
  if (m < 60) return `${Math.round(m)}m`;
  return `${Math.floor(m / 60)}h${String(Math.round(m % 60)).padStart(2, "0")}`;
}

export function sessionsTable(rows: SessionRecord[], all = false, agents = false): string {
  const head = ["started", "active", "model", "version", "effort", "prompts", "replies", "tools", "errors", "stops", "project"];
  if (all) head.splice(1, 0, "kind");
  if (agents) head.splice(1, 0, "agent");
  const body = rows.map((r) => {
    const c = r.counts;
    const mixed = Object.keys(r.mix.models).length > 1 ? "+" : "";
    const cells = [
      localTime(r.start), minutes(r.activeMinutes), r.fingerprint.model.replace(/^claude-/, "") + mixed,
      r.fingerprint.version, r.fingerprint.effort, String(c.prompts), String(c.replies),
      String(totalToolCalls(c)), String(c.toolErrors), String(c.interrupts), r.project,
    ];
    if (all) cells.splice(1, 0, r.kind === "main" ? "main" : "sub");
    if (agents) cells.splice(1, 0, AGENT_LABELS[r.agent]);
    return cells;
  });
  const right = new Set(["active", "prompts", "replies", "tools", "errors", "stops"]);
  const width = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells: string[]) => cells
    .map((c, i) => (i === cells.length - 1 ? c : right.has(head[i]) ? c.padStart(width[i]) : c.padEnd(width[i])))
    .join("  ").trimEnd();
  return [line(head), ...body.map(line)].join("\n");
}

function size(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(0)} MB`;
  return `${Math.round(bytes / 1e3)} kB`;
}

export function scanSummary(s: ScanStats, shown: number, hiddenSubagents: number): string {
  const subs = hiddenSubagents ? ` (and ${hiddenSubagents} subagent runs: --all shows them)` : "";
  const read = s.read ? `${s.read} read (${size(s.readBytes)})` : "none read";
  return `${shown} sessions${subs}. ${s.files} log files, ${size(s.bytes)}: ${s.fromCache} from the cache, ${read}, in ${(s.ms / 1000).toFixed(1)}s.\n` +
         `+ after the model: more than one model in the session. stops: times you interrupted the agent.`;
}
