// Labelled cases for the big-output cut (Bash) and the big-output note (other tools).
import { mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, type Config } from "../../src/config.js";
import { handle, type Answer } from "../../src/engine.js";
import { trimBash, type BashOutput } from "../../src/rules/bigoutput.js";
import { cat, fill, type AccCase } from "./harness.js";

const LIMIT = DEFAULTS.bigOutput.bashChars!;   // 15,000
const AGENT_LIMIT = 30_000;                    // Claude Code cuts Bash output itself above this

const START = "START-OF-OUTPUT";
const END = "END-OF-OUTPUT: 1 error";

/** About n characters of numbered lines, with a first and a last line to look for. */
function lines(n: number): string {
  const body = Array.from({ length: Math.ceil(n / 15) }, (_, i) => `line ${String(i).padStart(6, "0")} ok`).join("\n");
  return `${START}\n${body.slice(0, Math.max(0, n - START.length - END.length - 2))}\n${END}`;
}

/** No half of a surrogate pair left over (a cut inside an emoji would leave one). */
function wellFormed(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) { const d = s.charCodeAt(i + 1); if (!(d >= 0xdc00 && d <= 0xdfff)) return false; i++; }
    else if (c >= 0xdc00 && c <= 0xdfff) return false;
  }
  return true;
}

interface Run { stdout?: unknown; stderr?: unknown; isImage?: boolean }

function cut(r: Run, opts: { cfg?: Config; agentLimit?: number; startEnd?: boolean; command?: string } = {}): { stepped: boolean; exact?: boolean } {
  let saved: string | undefined;
  const out = { stdout: r.stdout, stderr: r.stderr ?? "", interrupted: false, isImage: r.isImage ?? false } as BashOutput;
  const t = trimBash(out, opts.cfg ?? DEFAULTS, (full) => { saved = full; return "/saved/out.txt"; }, opts.agentLimit, { command: opts.command });
  if (!t) return { stepped: false };
  const shown = `${t.output.stdout as string}${t.output.stderr as string}`;
  const full = `${typeof r.stdout === "string" ? r.stdout : ""}`;
  const stderr = typeof r.stderr === "string" ? r.stderr : "";
  const both = `${full}${stderr}`;
  const exact =
    shown.length <= LIMIT + 400 &&                            // it did cut it down to about the limit
    (opts.startEnd === false || (both.includes(START) ? shown.includes(START) : true)) &&
    (opts.startEnd === false || (both.includes(END) ? shown.includes(END) : true)) &&   // the end (the error) is kept
    wellFormed(shown) &&
    saved !== undefined && saved.length >= both.length;       // the whole output is saved
  return { stepped: true, exact };
}

// ---------- the engine, for secrets inside an output that is cut, and for the note on other tools

const home = mkdtempSync(join(tmpdir(), "budgie-acc-big-"));
process.env.AGENTBUDGIE_HOME = join(home, "home");
mkdirSync(process.env.AGENTBUDGIE_HOME, { recursive: true });
let sessions = 0;

function afterBash(stdout: string, stderr = ""): { answer: Answer | undefined; saved: string; shown: string } {
  const dir = mkdtempSync(join(home, "save-"));
  const bash = { stdout, stderr, interrupted: false, isImage: false };
  const answer = handle({ id: `acc-big-${sessions++}`, agent: "claude", cwd: home },
    { kind: "afterTool", tool: "Bash", input: { command: "./build.sh" }, response: bash, bash, saveDir: dir, saveId: "x", outputLimit: AGENT_LIMIT }, Date.now(), DEFAULTS);
  const files = readdirSync(dir);
  const saved = files.length ? readFileSync(join(dir, files[0]), "utf8") : "";
  const b = answer?.bash;
  return { answer, saved, shown: b ? `${b.stdout ?? ""}${b.stderr ?? ""}` : stdout + stderr };
}

const TOKEN = cat("gh", "p_", "A1b2C3d4E5", "f6G7h8I9j0", "K1l2M3n4O5", "p6Q7r8");
const STRIPE = cat("sk", "_live_", "51HxQwErTy", "UiOpAsDfGh", "JkLz");

function secretInCut(stdout: string, stderr = ""): { stepped: boolean; exact: boolean } {
  const r = afterBash(stdout, stderr);
  const clean = !r.shown.includes(TOKEN) && !r.saved.includes(TOKEN) && !r.shown.includes(STRIPE) && !r.saved.includes(STRIPE)
    && !r.shown.includes(TOKEN.slice(0, 12)) && !r.saved.includes(TOKEN.slice(0, 12));
  const trimmed = /agentbudgie cut/.test(r.shown);
  return { stepped: trimmed, exact: clean };
}

function noteFor(response: unknown, tool = "Read", times = 1): boolean {
  const id = `acc-note-${sessions++}`;
  let note = false;
  for (let i = 0; i < times; i++) {
    const a = handle({ id, agent: "claude", cwd: home }, { kind: "afterTool", tool, input: { file_path: "/p/big.txt" }, response }, Date.now() + i, DEFAULTS);
    note = !!a?.context && /output was about/.test(a.context);
  }
  return note;   // whether the last call got the note
}

const R = "big-output";
const inCase = (name: string, r: Run, opts: Parameters<typeof cut>[1] = {}, gap?: string): AccCase => ({ rule: R, name, expect: "in", run: () => cut(r, opts), gap });
const through = (name: string, r: Run, opts: Parameters<typeof cut>[1] = {}, gap?: string): AccCase => ({ rule: R, name, expect: "through", run: () => cut(r, opts), gap });

export const BIGOUTPUT_CASES: AccCase[] = [
  // ---------- should be cut
  inCase("17,000 characters of lines", { stdout: lines(17_000) }),
  inCase("20,000 characters", { stdout: lines(20_000) }),
  inCase("exactly the agent's own limit (30,000): still cut by agentbudgie", { stdout: lines(AGENT_LIMIT) }, { agentLimit: AGENT_LIMIT }),
  inCase("100,000 characters", { stdout: lines(100_000) }),
  inCase("2,000,000 characters", { stdout: lines(2_000_000) }),
  inCase("one 200,000-character line (a minified file)", { stdout: `${START}${"a1".repeat(100_000)}${END}` }),
  inCase("binary-looking output: NULs and control characters, no newlines", { stdout: `${START}${"\u0000\u0001\u0002\u001b[0m\u007f".repeat(12_000)}${END}` }),
  inCase("emoji and other multi-byte text with no newlines (a cut must not split a character)", { stdout: `${START}${"héllo 😀🎉 ".repeat(9_000)}${END}` }, {}),
  inCase("a progress bar redrawn with carriage returns, no newlines", { stdout: `${START}${"\r[#####     ] 50%".repeat(4_000)}${END}` }),
  inCase("all of it on stderr: 40,000 characters", { stdout: "", stderr: lines(40_000) }),
  inCase("8,000 on stdout and 8,000 on stderr (16,000 together)", { stdout: lines(8_000), stderr: lines(8_000) }),
  inCase("a big stdout and a short error on stderr", { stdout: lines(60_000), stderr: "ERROR: build failed: exit 2" }),
  inCase("colour codes on every line", { stdout: lines(40_000).split("\n").map((l) => `\u001b[32m${l}\u001b[0m`).join("\n") }),
  inCase("Windows line endings", { stdout: lines(40_000).replace(/\n/g, "\r\n") }),
  inCase("a big output over the limit when the agent has no limit of its own (other agents)", { stdout: lines(50_000) }, { agentLimit: Infinity }),

  // ---------- should be left alone
  through("14,999 characters", { stdout: lines(14_999) }),
  through("exactly 15,000 characters", { stdout: lines(15_000) }),
  through("15,001 characters: cutting would save nothing", { stdout: lines(15_001) }),
  through("15,100 characters: the note would be longer than what is cut", { stdout: lines(15_100) }),
  through("an empty output", { stdout: "" }),
  through("31,000 characters: the agent cuts it itself", { stdout: lines(31_000) }, { agentLimit: AGENT_LIMIT }),
  through("a big image result", { stdout: lines(100_000), isImage: true }),
  through("no stdout at all", {}),
  through("a number instead of text", { stdout: 123456 }),
  through("the cut switched off", { stdout: lines(100_000) }, { cfg: { ...DEFAULTS, bigOutput: { ...DEFAULTS.bigOutput, bashChars: null } } }),
  through("a higher limit set by the user", { stdout: lines(40_000) }, { cfg: { ...DEFAULTS, bigOutput: { ...DEFAULTS.bigOutput, bashChars: 50_000 } } }),

  // ---------- 0.1.1: what the agent asked for on purpose is left whole; command output is still cut
  through("a line range of a source file (sed -n 120,900p): the agent asked for exactly that", { stdout: lines(20_000) }, { command: "sed -n '120,900p' src/engine.ts" }),
  through("a file printed with cat", { stdout: lines(20_000) }, { command: "cd ~/app && cat src/routes/orders.ts" }),
  through("the first lines of a doc (head -400)", { stdout: lines(20_000) }, { command: "head -400 docs/plan.md" }),
  through("a JSON file through jq", { stdout: lines(20_000) }, { command: "jq '.items' data/export.json" }),
  through("a file at an older commit (git show REV:path)", { stdout: lines(20_000) }, { command: "git show HEAD~3:src/pay.ts" }),
  through("an awk range on a file, with && inside the quotes", { stdout: lines(20_000) }, { command: "awk 'NR>=10 && NR<=900' server.py" }),
  through("a JSON answer from an API (a cut can't be parsed)", { stdout: JSON.stringify(Array.from({ length: 600 }, (_, i) => ({ id: i, name: `row ${i}` }))) }, { command: "curl -s localhost:3000/api/rows" }),
  inCase("a build log", { stdout: lines(20_000) }, { command: "./build.sh 2>&1" }),
  inCase("a test run", { stdout: lines(20_000) }, { command: "cd ~/app && npm test" }),
  inCase("a git diff (diff headers from the middle are kept)", { stdout: lines(20_000) }, { command: "git diff main" }),
  inCase("a search over many files", { stdout: lines(20_000) }, { command: "grep -rn TODO src" }),
  inCase("a script in a heredoc is not a file read", { stdout: lines(20_000) }, { command: "python3 - <<'EOF'\nprint('x' * 20000)\nEOF" }),
  inCase("an API answer that is not valid JSON", { stdout: `{"rows": [${"1, ".repeat(6_000)}` }, { command: "curl -s localhost:3000/api" }),

  // ---------- a secret inside an output that is cut: neither the answer nor the saved file may keep it
  { rule: R, name: "a key in the middle of a big output that is cut", expect: "in",
    run: () => secretInCut(`${lines(12_000)}\nkey=${TOKEN}\n${lines(12_000)}`) },
  { rule: R, name: "a key right where the cut falls", expect: "in",
    run: () => secretInCut(`${"a".repeat(5_990)} ${TOKEN} ${"b".repeat(20_000)}`) },
  { rule: R, name: "a key at the very start and a key at the very end", expect: "in",
    run: () => secretInCut(`${TOKEN}\n${lines(20_000)}\n${STRIPE}`) },
  { rule: R, name: "a key in the error output of a big output", expect: "in",
    run: () => secretInCut(lines(12_000), `${"e".repeat(2_000)}\nusing ${TOKEN}\n${lines(8_000)}`) },
  { rule: R, name: "a small output with a key in it is hidden, not cut", expect: "through",
    run: () => { const r = afterBash(`using ${TOKEN}`); return { stepped: /agentbudgie cut/.test(r.shown) }; } },

  // ---------- other tools: one note on the first big output
  { rule: R, name: "a 70,000-character Read result gets a note", expect: "in", run: () => noteFor({ type: "text", file: { content: "x".repeat(70_000) } }) },
  { rule: R, name: "a 59,000-character Read result gets none", expect: "through", run: () => noteFor({ type: "text", file: { content: "x".repeat(59_000) } }) },
  { rule: R, name: "a big image has no note", expect: "through", run: () => noteFor({ type: "image", source: { base64: fill(200_000, "aB3dE") } }) },
  { rule: R, name: "a second big result from the same tool gets no second note", expect: "through",
    run: () => noteFor({ type: "text", file: { content: "x".repeat(70_000) } }, "Read", 2) },
];
