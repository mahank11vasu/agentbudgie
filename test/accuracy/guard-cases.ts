// Labelled cases for the loop stop, the repeat-failure stop and the unchanged re-read stop.
// Each case is a short made-up session: the calls an agent makes, what they return, and what changes on
// disk in between. The expected list says which calls (by position) should be refused.
import { DEFAULTS, type Config } from "../../src/config.js";
import { afterCall, afterCompact, afterFailure, beforeCall, freshGuard, type GuardState, type Stat } from "../../src/rules/guard.js";
import type { AccCase } from "./harness.js";

interface Call {
  tool: string;
  input: unknown;
  out?: unknown;       // what the call returns
  err?: string;        // or: it failed with this error
  after?: number;      // seconds since the last call ended (default 2)
  changes?: string[];  // files this call changes on disk
  side?: string;       // a subagent's id (its own counts)
}
type Step = Call | { external: string } | { remove: string } | { compact: true };

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** The positions of the calls that were refused. */
function play(steps: Step[], cfg: Config = DEFAULTS): number[] {
  const files = new Map<string, { size: number; mtimeMs: number }>();
  const gone = new Set<string>();
  const bump = (p: string, size?: number) => {
    gone.delete(p);
    const f = files.get(p) ?? { size: 100, mtimeMs: 1000 };
    files.set(p, { size: size ?? f.size, mtimeMs: f.mtimeMs + 1 });
  };
  const stat: Stat = (p) => {
    if (gone.has(p)) return undefined;
    if (!files.has(p)) files.set(p, { size: 100, mtimeMs: 1000 });
    return files.get(p);
  };
  const guards = new Map<string, GuardState>();
  const denied: number[] = [];
  let t = Date.UTC(2026, 11, 21, 10, 0, 0);
  let n = 0;
  steps.forEach((s, i) => {
    if ("external" in s) return bump(s.external);
    if ("remove" in s) { gone.add(s.remove); return; }
    if ("compact" in s) { for (const g of guards.values()) afterCompact(g); return; }
    t += (s.after ?? 2) * 1000;
    let g = guards.get(s.side ?? "main");
    if (!g) guards.set(s.side ?? "main", g = freshGuard());
    if (beforeCall(g, cfg, s.tool, s.input, stat, t)) { denied.push(i); return; }
    n++;
    for (const c of s.changes ?? []) bump(c);
    const i2 = (s.input ?? {}) as Record<string, unknown>;
    const target = i2.file_path ?? i2.notebook_path;
    if (EDIT_TOOLS.has(s.tool) && typeof target === "string" && s.err === undefined) bump(target);
    if (s.err !== undefined) afterFailure(g, s.tool, s.input, s.err, t);
    else afterCall(g, s.tool, s.input, s.out ?? "ok", stat, n, t);
  });
  return denied;
}

const bash = (command: string, out: unknown = "ok", o: Partial<Call> = {}): Call => ({ tool: "Bash", input: { command }, out, ...o });
const bashFail = (command: string, err: string, o: Partial<Call> = {}): Call => ({ tool: "Bash", input: { command }, err, ...o });
const read = (file_path: string, extra: Record<string, unknown> = {}, o: Partial<Call> = {}): Call =>
  ({ tool: "Read", input: { file_path, ...extra }, out: `contents of ${file_path}`, ...o });
const edit = (file_path: string, o: Partial<Call> = {}): Call => ({ tool: "Edit", input: { file_path, old_string: "a", new_string: "b" }, out: "ok", ...o });
const times = <T>(n: number, f: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => f(i));

function seq(rule: string, name: string, steps: Step[], expectDenied: number[], opts: { gap?: string; cfg?: Config } = {}): AccCase {
  return {
    rule, name, expect: expectDenied.length ? "in" : "through", gap: opts.gap,
    run: () => {
      const denied = play(steps, opts.cfg);
      return { stepped: denied.length > 0, exact: JSON.stringify(denied) === JSON.stringify(expectDenied) };
    },
  };
}
const loop = (name: string, steps: Step[], expectDenied: number[], opts: { gap?: string; cfg?: Config } = {}) => seq("loop", name, steps, expectDenied, opts);
const failure = (name: string, steps: Step[], expectDenied: number[], opts: { gap?: string; cfg?: Config } = {}) => seq("repeat-failure", name, steps, expectDenied, opts);
const reread = (name: string, steps: Step[], expectDenied: number[], opts: { gap?: string; cfg?: Config } = {}) => seq("re-read", name, steps, expectDenied, opts);

const grep = (pattern: string): Call => ({ tool: "Grep", input: { pattern, path: "/p/src" }, out: "src/a.ts:3:foo" });

export const GUARD_CASES: AccCase[] = [
  // ---------- loops: should step in
  loop("the same command 4 times with the same result: the 4th is refused", times(4, () => bash("npm run build", "built")), [3]),
  loop("the same search 4 times with the same result", times(4, () => grep("TODO")), [3]),
  loop("the same command with a new description each time is still the same call",
    times(4, (i) => ({ tool: "Bash", input: { command: "npm run build", description: `Build it (try ${i})` }, out: "built" } as Call)), [3]),
  loop("4 identical calls 10 seconds apart", times(4, () => bash("curl -s localhost:3000/health", "refused", { after: 10 })), [3]),
  loop("8 identical calls in a row: refused at the 4th and again at the 8th, not at every call", times(8, () => bash("npm run build", "built")), [3, 7]),
  loop("the same web page fetched 4 times with the same result", times(4, () => ({ tool: "WebFetch", input: { url: "https://example.com/docs", prompt: "summary" }, out: { text: "same page" } } as Call)), [3]),
  loop("the same tool with an object result, 4 times", times(4, () => ({ tool: "mcp__db__query", input: { sql: "select 1" }, out: { rows: [{ x: 1 }], count: 1 } } as Call)), [3]),
  loop("git status 4 times in a row with nothing in between", times(4, () => bash("git status --short", " M a.ts")), [3]),
  loop("ls 4 times in a row with nothing in between", times(4, () => bash("ls src", "a.ts b.ts")), [3]),
  loop("the same poll 4 times in a row, with no wait in it, 30 seconds apart", times(4, () => bash("gh run view 123", "in progress", { after: 30 })), [3]),
  loop("gh run watch finished already, asked again 4 times with the same result", times(4, () => bash("gh run watch 123 --exit-status", "Run completed with 'success'")), [3]),

  // ---------- loops: should let through
  loop("the same command with a different result each time", times(6, (i) => bash("date +%s", `t${i}`)), []),
  loop("polling CI every 5 minutes with the same result", times(6, () => bash("gh run view 123", "in progress", { after: 300 })), []),
  loop("polling with a sleep in the command, 30 seconds apart, same result", times(6, () => bash("sleep 30 && gh run view 123", "in progress", { after: 30 })), [],
    { gap: "BUG: a sleep in the command is waiting on purpose, but only the 2-minute gap is read, so the 4th is refused once" }),
  loop("waiting for a server: sleep 5; curl health, same answer 6 times", times(6, () => bash("sleep 5; curl -s localhost:3000/health", "starting", { after: 5 })), [],
    { gap: "BUG: a sleep in the command is waiting on purpose, but only the 2-minute gap is read, so the 4th is refused once" }),
  loop("sleep 60 on its own, 4 times in a row", times(4, () => bash("sleep 60", "", { after: 1 })), [],
    { gap: "BUG: waiting on purpose; refused once at the 4th" }),
  loop("gh run watch, each call with new progress in its result", times(5, (i) => bash("gh run watch 123", `elapsed ${i * 40}s: build running`)), []),
  loop("git status around edits, with the same result every time",
    [bash("git status --short", "clean"), edit("/p/a.ts"), bash("git status --short", "clean"), edit("/p/a.ts"), bash("git status --short", "clean"), edit("/p/b.ts"), bash("git status --short", "clean")], []),
  loop("run the tests, edit, run the tests: same failing result each time",
    [bash("npm test", "1 failing"), edit("/p/a.ts"), bash("npm test", "1 failing"), edit("/p/a.ts"), bash("npm test", "1 failing"), edit("/p/a.ts"), bash("npm test", "1 failing")], []),
  loop("ls 3 times, something else, ls 3 times", [...times(3, () => bash("ls", "a b")), bash("pwd", "/p"), ...times(3, () => bash("ls", "a b"))], []),
  loop("exactly 3 identical calls", times(3, () => bash("npm run build", "built")), []),
  loop("two commands alternating with the same results", times(8, (i) => (i % 2 ? bash("pwd", "/p") : bash("ls", "a b"))), []),
  loop("a flaky command whose result alternates", times(6, (i) => bash("npm test", i % 2 ? "pass" : "fail")), []),
  loop("the same test command in different folders", times(6, (i) => bash(`cd /p/pkg${i % 2} && npm test`, "ok")), []),
  loop("the same command with a different working folder each time", times(6, (i) => ({ tool: "Bash", input: { command: "npm test", cwd: `/p/pkg${i % 3}` }, out: "ok" } as Call)), []),
  loop("a subagent's calls count apart from the main agent's",
    [bash("npm run build", "built"), bash("npm run build", "built"), { ...bash("npm run build", "built"), side: "sub1" }, { ...bash("npm run build", "built"), side: "sub1" }], []),
  loop("the loop stop switched off", times(6, () => bash("npm run build", "built")), [], { cfg: { ...DEFAULTS, loops: { sameCall: null, sameFailure: 3 } } }),
  loop("a restart between identical health checks", [bash("curl -s localhost:3000/health", "refused"), bash("npm run dev &", "started"), bash("curl -s localhost:3000/health", "refused"),
    bash("npm run dev &", "started"), bash("curl -s localhost:3000/health", "refused"), bash("npm run dev &", "started"), bash("curl -s localhost:3000/health", "refused")], []),

  // ---------- repeat failures: should step in
  failure("the same command fails 3 times: the 4th try is refused", times(4, () => bashFail("npm test", "Exit code 1\nCannot find module 'x'")), [3]),
  failure("it fails with different text each time, but the same command", times(4, (i) => bashFail("npm test", `Exit code 1\nrun at ${i}: FAIL`)), [3]),
  failure("a new description each time is still the same command",
    times(4, (i) => ({ tool: "Bash", input: { command: "npm test", description: `Run again ${i}` }, err: "Exit code 1" } as Call)), [3]),
  failure("6 failures in a row: refused at the 4th and again at the 8th, not at every call", times(8, () => bashFail("npm test", "Exit code 1")), [3, 7]),
  failure("waiting for a server: a health check after a sleep fails 4 times (worth a nudge)", times(4, () => bashFail("sleep 20 && curl -sf localhost:3000/health", "Exit code 22", { after: 20 })), [3]),
  failure("a Read of a missing file 4 times", times(4, () => ({ tool: "Read", input: { file_path: "/p/missing.ts" }, err: "File does not exist." } as Call)), [3]),
  failure("a search that finds nothing (exit 1), 4 times", times(4, () => bashFail("grep -rn needle src", "Exit code 1")), [3]),
  failure("the same failing call 10 seconds apart", times(4, () => bashFail("npm run lint", "Exit code 2", { after: 10 })), [3]),
  failure("the same failing tool call from an MCP server", times(4, () => ({ tool: "mcp__db__query", input: { sql: "select x" }, err: "no such column" } as Call)), [3]),
  failure("the same command fails, with only reading in between (nothing changed)",
    [bashFail("npm test", "Exit code 1"), read("/p/log.txt"), bashFail("npm test", "Exit code 1"), grep("error"), bashFail("npm test", "Exit code 1"), read("/p/a.ts"), bashFail("npm test", "Exit code 1")], [6],
    { gap: "any successful call, a read-only one too, starts the count again" }),

  // ---------- repeat failures: should let through
  failure("a fix between every try", times(8, (i) => (i % 2 ? edit("/p/a.ts") : bashFail("npm test", "Exit code 1"))), []),
  failure("a flaky test that passes on a retry", [bashFail("npm test", "Exit code 1"), bashFail("npm test", "Exit code 1"), bash("npm test", "pass"), bashFail("npm test", "Exit code 1"), bashFail("npm test", "Exit code 1"), bash("npm test", "pass")], []),
  failure("retries minutes apart", times(6, () => bashFail("curl -sf localhost:3000/health", "Exit code 22", { after: 150 })), []),
  failure("different commands failing", [bashFail("npm test", "e"), bashFail("npm run lint", "e"), bashFail("npm run build", "e"), bashFail("npm test", "e"), bashFail("npm run lint", "e")], []),
  failure("an install between failures", [bashFail("npm test", "e"), bashFail("npm test", "e"), bash("npm install", "added 3 packages"), bashFail("npm test", "e"), bashFail("npm test", "e")], []),
  failure("a shell edit between failures", [bashFail("npm test", "e"), bashFail("npm test", "e"), bash("sed -i s/a/b/ a.ts", "", { changes: ["/p/a.ts"] }), bashFail("npm test", "e"), bashFail("npm test", "e")], []),
  failure("the same command failing in different folders", [bashFail("cd /p/a && npm test", "e"), bashFail("cd /p/a && npm test", "e"), bashFail("cd /p/b && npm test", "e"), bashFail("cd /p/b && npm test", "e")], []),
  failure("a Write, MultiEdit and NotebookEdit between failures",
    [bashFail("npm test", "e"), { tool: "Write", input: { file_path: "/p/a.ts", content: "x" } }, bashFail("npm test", "e"), { tool: "MultiEdit", input: { file_path: "/p/a.ts", edits: [] } },
      bashFail("npm test", "e"), { tool: "NotebookEdit", input: { notebook_path: "/p/n.ipynb" } }, bashFail("npm test", "e")], []),
  failure("the repeat-failure stop switched off", times(6, () => bashFail("npm test", "e")), [], { cfg: { ...DEFAULTS, loops: { sameCall: 4, sameFailure: null } } }),
  failure("a subagent's failures count apart from the main agent's",
    [bashFail("npm test", "e"), bashFail("npm test", "e"), { ...bashFail("npm test", "e"), side: "s1" }, { ...bashFail("npm test", "e"), side: "s1" }], []),

  // ---------- re-reads: should step in
  reread("the same file read twice, unchanged", [read("/p/a.ts"), read("/p/a.ts")], [1]),
  reread("the same range read twice, unchanged", [read("/p/a.ts", { offset: 10, limit: 40 }), read("/p/a.ts", { offset: 10, limit: 40 })], [1]),
  reread("asked a third time right away: goes through", [read("/p/a.ts"), read("/p/a.ts"), read("/p/a.ts")], [1]),
  reread("another file in between", [read("/p/a.ts"), read("/p/b.ts"), read("/p/a.ts")], [2]),
  reread("a shell command that changes nothing in between", [read("/p/a.ts"), bash("npm test", "pass"), read("/p/a.ts")], [2]),
  reread("an edit to another file in between", [read("/p/a.ts"), edit("/p/b.ts"), read("/p/a.ts")], [2]),
  reread("read, edit, read again (new), read a third time", [read("/p/a.ts"), edit("/p/a.ts"), read("/p/a.ts"), read("/p/a.ts")], [3]),
  reread("PDF pages read twice", [read("/p/doc.pdf", { pages: "1-3" }), read("/p/doc.pdf", { pages: "1-3" })], [1]),
  reread("refused once, a different range, then the first again", [read("/p/a.ts"), read("/p/a.ts"), read("/p/a.ts", { offset: 5, limit: 5 }), read("/p/a.ts")], [1, 3]),
  reread("a search in between", [read("/p/a.ts"), grep("x"), read("/p/a.ts")], [2]),
  reread("an edit that failed changed nothing", [read("/p/a.ts"), { ...edit("/p/a.ts"), err: "String to replace not found" }, read("/p/a.ts")], [2]),
  reread("the whole file read, then a range inside it", [read("/p/a.ts"), read("/p/a.ts", { offset: 50, limit: 10 })], [1],
    { gap: "only the same file and range count; a range inside an earlier whole read is let through" }),
  reread("the same file under a different spelling of its path", [read("/p/src/a.ts"), read("/p/src/../src/a.ts")], [1],
    { gap: "paths are compared as written" }),

  // ---------- re-reads: should let through
  reread("read, then an edit to the same file, then read", [read("/p/a.ts"), edit("/p/a.ts"), read("/p/a.ts")], []),
  reread("read, then a write to the same file", [read("/p/a.ts"), { tool: "Write", input: { file_path: "/p/a.ts", content: "x" } }, read("/p/a.ts")], []),
  reread("read, then a multi-edit", [read("/p/a.ts"), { tool: "MultiEdit", input: { file_path: "/p/a.ts", edits: [] } }, read("/p/a.ts")], []),
  reread("read, then a shell command rewrites the file", [read("/p/a.ts"), bash("sed -i s/a/b/ /p/a.ts", "", { changes: ["/p/a.ts"] }), read("/p/a.ts")], []),
  reread("read, then git checkout rewrites the file", [read("/p/a.ts"), bash("git checkout main", "ok", { changes: ["/p/a.ts"] }), read("/p/a.ts")], []),
  reread("read, then the user changes the file", [read("/p/a.ts"), { external: "/p/a.ts" }, read("/p/a.ts")], []),
  reread("other ranges of the same file", [read("/p/a.ts", { offset: 1, limit: 50 }), read("/p/a.ts", { offset: 51, limit: 50 }), read("/p/a.ts", { offset: 101, limit: 50 }), read("/p/a.ts", { limit: 20 })], []),
  reread("other pages of a PDF", [read("/p/doc.pdf", { pages: "1-3" }), read("/p/doc.pdf", { pages: "4-6" })], []),
  reread("after the conversation is compacted", [read("/p/a.ts"), { compact: true }, read("/p/a.ts")], []),
  reread("the first read of a file", [read("/p/a.ts")], []),
  reread("the file was deleted in between", [read("/p/a.ts"), { remove: "/p/a.ts" }, read("/p/a.ts")], []),
  reread("a subagent reads what the main agent read", [read("/p/a.ts"), { ...read("/p/a.ts"), side: "s1" }], []),
  reread("the re-read stop switched off", [read("/p/a.ts"), read("/p/a.ts"), read("/p/a.ts")], [], { cfg: { ...DEFAULTS, reReads: false } }),
  reread("the file grew", [read("/p/a.ts"), bash("echo x >> /p/a.ts", "", { changes: ["/p/a.ts"] }), read("/p/a.ts")], []),
  reread("a notebook read after a notebook edit", [read("/p/n.ipynb"), { tool: "NotebookEdit", input: { notebook_path: "/p/n.ipynb", new_source: "x" } }, read("/p/n.ipynb")], []),
  reread("a first read that failed", [{ tool: "Read", input: { file_path: "/p/a.ts" }, err: "permission denied" }, read("/p/a.ts")], []),
  reread("two files with the same name in different folders", [read("/p/a/index.ts"), read("/p/b/index.ts")], []),
  reread("a file touched by the user (modified time changes)", [read("/p/a.ts"), { external: "/p/a.ts" }, read("/p/a.ts"), read("/p/a.ts")], [3]),
];
