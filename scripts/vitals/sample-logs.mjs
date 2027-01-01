// Made-up session logs, laid out like Claude Code's and Codex's own, for the smoke test and the
// README's sample report. Nothing here comes from a real session.
//
// Claude Code: 35 days. For the first 28 the CLI is 2.1.40; on the last 7 it's 2.1.41, and the agent
// reads less before it edits and has more failed tool calls. Codex: 35 days, steady.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PROJECTS = ["shop-api", "notes-app", "cli-tools"];

function localDay(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Days back from today: 0 is today. */
function day(back) {
  const d = new Date();
  d.setDate(d.getDate() - back);
  return localDay(d);
}

/** A seeded random number, so the sample is the same every time. */
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function claudeSession(date, i, o, rand) {
  const cwd = `/work/${PROJECTS[i % PROJECTS.length]}`;
  const t0 = new Date(`${date}T09:30:00`).getTime() + i * 1000;
  let s = 0;
  const at = () => new Date(t0 + (s += 20) * 1000).toISOString();
  const base = { cwd, version: o.version };
  const rows = [];
  let m = 0, id = 0;
  for (let p = 0; p < 4; p++) {
    rows.push({ ...base, type: "user", timestamp: at(), origin: { kind: "human" }, message: { content: `Task ${p + 1}: update the handler` } });
    const calls = 12 + Math.floor(rand() * 6);
    for (let k = 0; k < calls; k++) {
      const t = `t${id++}`;
      const file = `${cwd}/src/file${k % 5}.ts`;
      const r = rand();
      const block = r < o.readShare ? { type: "tool_use", id: t, name: "Read", input: { file_path: file } }
        : r < o.readShare + 0.2 ? { type: "tool_use", id: t, name: "Edit", input: { file_path: file, old_string: `a${k}`, new_string: `b${k}` } }
        : { type: "tool_use", id: t, name: "Bash", input: { command: k === calls - 1 ? "npm test" : `npm run lint -- src/file${k % 5}.ts` } };
      rows.push({ ...base, type: "assistant", timestamp: at(), effort: "high",
        message: { id: `m${m++}`, model: "claude-opus-5-5", content: [block], usage: { input_tokens: 50, output_tokens: 80, cache_read_input_tokens: 4000 } } });
      rows.push({ ...base, type: "user", timestamp: at(), message: { content: [{ type: "tool_result", tool_use_id: t, is_error: rand() < o.errorRate }] } });
    }
    rows.push({ ...base, type: "assistant", timestamp: at(), effort: "high",
      message: { id: `m${m++}`, model: "claude-opus-5-5", content: [{ type: "text", text: "Updated the handler. All tests pass now." }], usage: { input_tokens: 50, output_tokens: 40 } } });
  }
  return rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
}

function codexSession(date, i, rand) {
  const t0 = new Date(`${date}T14:00:00`).getTime() + i * 1000;
  let s = 0;
  const ts = () => new Date(t0 + (s += 15) * 1000).toISOString();
  const cwd = `/work/${PROJECTS[(i + 1) % PROJECTS.length]}`;
  const ev = (payload) => ({ timestamp: ts(), type: "event_msg", payload });
  const done = (item) => ev({ type: "item_completed", item });
  const rows = [
    { timestamp: ts(), type: "session_meta", payload: { id: `codex-${date}`, cwd, cli_version: "0.180.0", thread_source: "user" } },
    { timestamp: ts(), type: "turn_context", payload: { model: "gpt-6", effort: "medium", cwd } },
  ];
  let n = 0;
  for (let p = 0; p < 3; p++) {
    rows.push(done({ type: "UserMessage", id: `u${p}`, content: [{ type: "text", text: "Add input validation" }] }));
    for (let k = 0; k < 10; k++) {
      const fail = rand() < 0.06;
      if (k % 3 === 2) rows.push(done({ type: "FileChange", id: `f${n++}`, status: "completed", changes: { [`${cwd}/src/v${k}.ts`]: { type: "update", unified_diff: `@@\n-x${k}\n+y${k}\n` } } }));
      else rows.push(done({ type: "CommandExecution", id: `c${n++}`, command: ["/bin/bash", "-lc", k % 3 === 0 ? `cat src/v${k + 2}.ts` : "npm test"], cwd: `file://${cwd}`, status: fail ? "failed" : "completed", exit_code: fail ? 1 : 0 }));
      rows.push(ev({ type: "token_count", info: { last_token_usage: { input_tokens: 3000, cached_input_tokens: 2500, output_tokens: 90 } } }));
    }
    rows.push(done({ type: "AgentMessage", id: `a${p}`, content: [{ type: "Text", text: "Added the checks; tests pass." }] }));
    rows.push(ev({ type: "token_count", info: { last_token_usage: { input_tokens: 3000, cached_input_tokens: 2500, output_tokens: 40 } } }));
  }
  return rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
}

/** Writes the sample under `home` (as ~/.claude and ~/.codex). */
export function writeSampleLogs(home) {
  const rand = rng(7);
  for (let back = 34; back >= 0; back--) {
    const date = day(back);
    const late = back < 7;
    const o = late ? { version: "2.1.41", readShare: 0.3, errorRate: 0.09 } : { version: "2.1.40", readShare: 0.45, errorRate: 0.03 };
    for (let i = 0; i < 2; i++) {
      const dir = join(home, ".claude", "projects", `-work-${PROJECTS[i % PROJECTS.length]}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `sample-${date}-${i}.jsonl`), claudeSession(date, i + back * 2, o, rand));
    }
    {
      const [y, m, d] = date.split("-");
      const dir = join(home, ".codex", "sessions", y, m, d);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `rollout-${date}T14-00-00-sample${back}.jsonl`), codexSession(date, back, rand));
    }
  }
}

if (process.argv[1] && process.argv[1].endsWith("sample-logs.mjs") && process.argv[2]) {
  writeSampleLogs(process.argv[2]);
  console.log(`Sample logs written under ${process.argv[2]}`);
}
