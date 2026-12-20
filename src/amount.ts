// Amounts for `budgie extend`: "200k" or "1.5M" (tokens), "20 steps", "10 prompts", "30m" or "2h", "$2".
// Capital M is millions of tokens; small m is minutes.
import type { Extra } from "./state.js";

export function parseAmount(input: string): Partial<Extra> | undefined {
  const raw = input.trim().replace(/\s+/g, " ");
  let m = raw.match(/^(\d+(?:\.\d+)?) ?M$/);
  if (m) return { tokens: Math.round(+m[1] * 1e6) };
  const t = raw.toLowerCase();
  m = t.match(/^\$(\d+(?:\.\d+)?)$/) ?? t.match(/^(\d+(?:\.\d+)?) ?(?:usd|dollars?)$/);
  if (m) return { usd: +m[1] };
  m = t.match(/^(\d+(?:\.\d+)?) ?(k|tokens?)?$/);
  if (m) return { tokens: Math.round(+m[1] * (m[2] === "k" ? 1e3 : 1)) };
  m = t.match(/^(\d+) ?(?:steps?|tool calls?|calls?)$/);
  if (m) return { steps: +m[1] };
  m = t.match(/^(\d+) ?(?:prompts?|turns?)$/);
  if (m) return { turns: +m[1] };
  m = t.match(/^(\d+) ?(?:m|min|mins|minutes?)$/);
  if (m) return { minutes: +m[1] };
  m = t.match(/^(\d+(?:\.\d+)?) ?(?:h|hrs?|hours?)$/);
  if (m) return { minutes: Math.round(+m[1] * 60) };
  return undefined;
}
