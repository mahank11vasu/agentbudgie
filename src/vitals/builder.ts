// The session builder: what every reader does once it has worked out what a log line means.
//
// A reader turns its agent's lines into a few events (a prompt, a reply, a tool call and its result,
// an interrupt) and calls the functions here; this keeps the session-days, the clock, the counts and
// the signals the same for every agent. Everything is kept in SessionState, plain JSON, so a file can
// be read on from where it stopped, from the cache.
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { addCounts, bump, emptyCounts, IDLE_GAP_MS, localDay, topKey, UNKNOWN, type Agent, type Counts,
         type SessionRecord, type Slice, type Tokens } from "./record.js";
import { addSignals, closeTurn, emptySignals, newSignalState, noteCall, notePrompt, noteReplyText, noteResult,
         type Call, type SignalState } from "./signals.js";

export interface SessionFile { file: string; id: string; kind: "main" | "subagent"; parent?: string }

type StoredSlice = Omit<Slice, "activeMinutes"> & { activeMs: number };

export interface SessionState extends SessionFile {
  v: number;               // the reader's version: a cached state from another version is read again
  agent: Agent;
  cwd?: string;            // the folder the session started in
  here?: string;           // the folder the latest line was written in
  start?: string;
  end?: string;
  lastMs?: number;
  activeMs: number;
  counts: Counts;          // the current slice's counts (signals.sig is its signals)
  slices: Record<string, StoredSlice>;
  cur?: string;            // the current slice's key
  fp?: { model: string; version: string; effort: string };   // what the agent runs now
  models: Record<string, number>;     // per reply, for the session's fingerprint
  versions: Record<string, number>;
  efforts: Record<string, number>;
  open?: { id: string; usage: Tokens; gaveUp?: boolean };   // the reply being read: it may go on over several lines
  signals: SignalState;
  x: Record<string, unknown>;          // the reader's own state between lines
}

export function newState(f: SessionFile, agent: Agent, v: number): SessionState {
  return { ...f, v, agent, activeMs: 0, counts: emptyCounts(), slices: {}, models: {}, versions: {}, efforts: {},
           signals: newSignalState(), x: {} };
}

const PENDING = "?";   // a slice before the first reply: its fingerprint isn't known yet

/** Call before reading on from the cache: points the running counts at the current slice again. */
export function resume(s: SessionState): void {
  const slice = s.cur ? s.slices[s.cur] : undefined;
  if (!slice) return;
  s.counts = slice.counts;
  s.signals.sig = slice.signals;
}

/** What the agent runs from now on. Takes effect at the next line(). */
export function fingerprint(s: SessionState, model: string | undefined, version: string | undefined, effort: string | undefined): void {
  s.fp = { model: model || UNKNOWN, version: version || UNKNOWN, effort: effort || UNKNOWN };
}

/** Every line with a time: moves the clock, the day and the folder, and picks the slice counts go to. */
export function line(s: SessionState, ts: unknown, cwd?: string): void {
  if (cwd) {
    if (!s.cwd) s.cwd = cwd;
    s.here = cwd;
  }
  const ms = typeof ts === "string" ? Date.parse(ts) : typeof ts === "number" ? ts : NaN;
  const day = !Number.isNaN(ms) ? localDay(ms) : s.cur ? s.slices[s.cur]?.day ?? UNKNOWN : UNKNOWN;
  enter(s, day);
  if (Number.isNaN(ms)) return;
  const iso = new Date(ms).toISOString();
  if (!s.start || iso < s.start) s.start = iso;
  if (!s.end || iso > s.end) s.end = iso;
  if (s.lastMs !== undefined && ms > s.lastMs && ms - s.lastMs <= IDLE_GAP_MS) {
    s.activeMs += ms - s.lastMs;
    if (s.cur && s.slices[s.cur]) s.slices[s.cur].activeMs += ms - s.lastMs;
  }
  if (s.lastMs === undefined || ms > s.lastMs) s.lastMs = ms;
}

/** Makes the slice for this day and fingerprint the current one. A slice from before the first reply takes its fingerprint. */
function enter(s: SessionState, day: string): void {
  const fp = s.fp;
  const key = fp ? `${day}|${fp.model}|${fp.version}|${fp.effort}` : `${day}|${PENDING}`;
  if (key === s.cur && s.slices[key]) return;
  const prev = s.cur ? s.slices[s.cur] : undefined;
  if (prev && fp && prev.model === PENDING && prev.day === day) {
    delete s.slices[s.cur!];
    const into = s.slices[key];
    if (into) {
      addCounts(into.counts, prev.counts); addSignals(into.signals, prev.signals); into.activeMs += prev.activeMs;
    } else {
      s.slices[key] = { ...prev, model: fp.model, version: fp.version, effort: fp.effort };
    }
  } else if (!s.slices[key]) {
    s.slices[key] = { day, model: fp?.model ?? PENDING, version: fp?.version ?? PENDING, effort: fp?.effort ?? PENDING,
                      activeMs: 0, counts: emptyCounts(), signals: emptySignals() };
  }
  s.cur = key;
  resume(s);
}

/** A model reply. Lines with the same id are the same reply; its usage is the last one given. */
export function reply(s: SessionState, id: string | undefined, usage?: Tokens): void {
  if (!s.open || !id || s.open.id !== id) {
    closeReply(s);
    s.counts.replies++;
    bump(s.models, s.fp?.model ?? UNKNOWN);
    bump(s.versions, s.fp?.version ?? UNKNOWN);
    bump(s.efforts, s.fp?.effort ?? UNKNOWN);
    s.open = { id: id ?? "", usage: zeroTokens() };
  }
  if (usage) s.open.usage = usage;
}

/** Text the agent wrote, in the current reply. */
export function replyText(s: SessionState, text: string): void {
  if (!text.trim()) return;
  if (!s.open) reply(s, undefined);
  s.open!.gaveUp = noteReplyText(s.signals, text, s.open!.gaveUp === true);
}

/** Tokens not tied to a reply (some agents log usage on its own line). */
export function tokens(s: SessionState, t: Tokens): void {
  addTokens(s.counts.tokens, t);
}

/** A tool call. `count` false: the same call seen again from another side (one patch that adds and changes files). */
export function call(s: SessionState, c: Call, count = true): void {
  if (count) bump(s.counts.toolCalls, c.name);
  noteCall(s.signals, c, s.here ?? s.cwd);
}

/** A call's result came back. `output` is its text, when the log keeps it (used to see what a search showed). */
export function result(s: SessionState, id: string | undefined, failed: boolean, output?: string): void {
  if (failed) s.counts.toolErrors++;
  noteResult(s.signals, id, failed, output);
}

export function prompt(s: SessionState, text: string): void {
  s.counts.prompts++;
  notePrompt(s.signals, text);
}

export function interrupt(s: SessionState): void {
  s.counts.interrupts++;
}

export function compaction(s: SessionState): void {
  s.counts.compactions++;
}

export function apiError(s: SessionState): void {
  s.counts.apiErrors++;
}

export function zeroTokens(): Tokens {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

function addTokens(a: Tokens, b: Tokens): void {
  a.input += b.input; a.output += b.output; a.cacheRead += b.cacheRead; a.cacheWrite += b.cacheWrite;
}

function closeReply(s: SessionState): void {
  if (s.open) addTokens(s.counts.tokens, s.open.usage);
  s.open = undefined;
}

export function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** The session record for the state as read so far. Doesn't change the state. */
export function record(s: SessionState): SessionRecord {
  // Copies of the slices, with the reply and the turn still open counted into the current one.
  const slices: Slice[] = Object.entries(s.slices).map(([key, x]) => {
    const c = emptyCounts(); addCounts(c, x.counts);
    const g = emptySignals(); addSignals(g, x.signals);
    if (key === s.cur) {
      if (s.open) addTokens(c.tokens, s.open.usage);
      closeTurn(g, s.signals.turn);
    }
    return { day: x.day, model: x.model, version: x.version, effort: x.effort,
             activeMinutes: Math.round(x.activeMs / 600) / 100, counts: c, signals: g };
  }).filter((x) => x.model !== PENDING || x.counts.prompts > 0 || x.counts.replies > 0)
    .sort((a, b) => a.day.localeCompare(b.day));
  const counts = emptyCounts();
  const signals = emptySignals();
  for (const x of slices) { addCounts(counts, x.counts); addSignals(signals, x.signals); }
  const cwd = s.cwd ?? "";
  return {
    agent: s.agent, id: s.id, kind: s.kind, parent: s.parent, file: s.file,
    project: cwd ? basename(cwd.replace(/\\/g, "/")) || cwd : UNKNOWN,
    projectId: createHash("sha1").update(cwd).digest("hex").slice(0, 8),
    start: s.start, end: s.end,
    activeMinutes: Math.round(s.activeMs / 600) / 100,
    counts,
    signals,
    fingerprint: { model: topKey(s.models), version: topKey(s.versions), effort: topKey(s.efforts) },
    mix: { models: { ...s.models }, versions: { ...s.versions }, efforts: { ...s.efforts } },
    slices,
  };
}
