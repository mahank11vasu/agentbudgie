// Config: built-in defaults, then ~/.agentbudgie/config.json, then <project>/.agentbudgie.json.
// A limit of null means "no limit". A bad or missing file is skipped, never fatal.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Budget {
  tokens: number | null;          // weighted tokens (see weights)
  turns: number | null;           // prompts sent by the user
  steps: number | null;           // tool calls made by the agent
  minutes: number | null;         // active minutes (gaps over 5 min are not counted)
  usd: number | null;             // the agent's own cost estimate, where it reports one
  fiveHourPercent: number | null; // plan's 5-hour limit used, where the agent reports it
  weeklyPercent: number | null;   // plan's weekly limit used, where the agent reports it
  warnAt: number[];               // heads-up to the agent at these % of any limit
}

export interface Config {
  enabled: boolean;
  budget: Budget;
  loops: { sameCall: number | null; sameFailure: number | null };
  reReads: boolean;
  savePoints: boolean;            // write a save point when a budget stops a session, and offer it to the next one
  bigOutput: { bashChars: number | null; headShare: number; noteChars: number | null };
  weights: { input: number; output: number; cacheWrite: number; cacheRead: number };
}

export const DEFAULTS: Config = {
  enabled: true,
  budget: {
    tokens: 2_000_000,
    turns: null,
    steps: 400,
    minutes: 120,
    usd: null,
    fiveHourPercent: 95,
    weeklyPercent: null,
    warnAt: [50, 80],
  },
  // refuse (once) the 4th identical call in a row with the same result, and the 4th try of a call
  // that failed 3 times in a row
  loops: { sameCall: 4, sameFailure: 3 },
  reReads: true,
  savePoints: true,
  // Bash output over bashChars is cut to its start (headShare of the room) and end; other tools get a note
  // (Claude Code itself cuts Bash output at about 30k; most of the waste is between 15k and 30k)
  bigOutput: { bashChars: 15_000, headShare: 0.4, noteChars: 60_000 },
  // cache reads cost about a tenth of fresh input, so they count a tenth
  weights: { input: 1, output: 1, cacheWrite: 1, cacheRead: 0.1 },
};

export function home(): string {
  return process.env.AGENTBUDGIE_HOME || join(homedir(), ".agentbudgie");
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Copy only keys that exist in the defaults and have the same kind of value.
function merge<T>(base: T, over: unknown): T {
  if (!isObject(over) || !isObject(base)) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over)) {
    if (!(k in out)) continue;
    const cur = out[k];
    if (isObject(cur)) out[k] = merge(cur, v);
    else if (Array.isArray(cur)) out[k] = Array.isArray(v) ? v.filter((x) => typeof x === "number") : cur;
    else if (v === null || typeof v === typeof cur || (cur === null && typeof v === "number")) out[k] = v;
  }
  return out as T;
}

export function loadConfig(projectDir?: string): Config {
  let cfg = merge(DEFAULTS, readJson(join(home(), "config.json")));
  if (projectDir) cfg = merge(cfg, readJson(join(projectDir, ".agentbudgie.json")));
  return cfg;
}
