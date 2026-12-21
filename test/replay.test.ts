import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS } from "../src/config.js";
import { emptyResult, replayFile } from "../src/replay.js";

// A made-up recording: a stuck loop, a repeated failure, a re-read, and one big output.
function recording(): string {
  const lines: unknown[] = [];
  let n = 0;
  const t = (s: number) => new Date(Date.UTC(2026, 11, 21, 10, 0, s)).toISOString();
  const call = (name: string, input: unknown, result: unknown, opts: { error?: boolean; toolUseResult?: unknown } = {}) => {
    const id = `toolu_${n++}`;
    lines.push({ type: "assistant", timestamp: t(n * 2), message: { content: [{ type: "tool_use", id, name, input }] } });
    lines.push({ type: "user", timestamp: t(n * 2 + 1), toolUseResult: opts.toolUseResult,
      message: { content: [{ type: "tool_result", tool_use_id: id, content: result, is_error: opts.error }] } });
  };
  for (let i = 0; i < 5; i++) call("Bash", { command: "curl localhost:3000/health" }, "connection refused", { toolUseResult: { stdout: "connection refused", stderr: "" } });
  for (let i = 0; i < 4; i++) call("Bash", { command: "npm test" }, "Exit code 1\nFAIL", { error: true });
  call("Read", { file_path: "/p/a.ts" }, "1\tconst a = 1;");
  call("Read", { file_path: "/p/a.ts" }, "1\tconst a = 1;");
  call("Bash", { command: "cat build.log" }, "x", { toolUseResult: { stdout: "line\n".repeat(4000), stderr: "", interrupted: false, isImage: false } });
  return lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
}

test("replay catches a stuck loop, a repeated failure, a re-read and a big output in a recording", async () => {
  const f = join(mkdtempSync(join(tmpdir(), "budgie-replay-")), "s.jsonl");
  writeFileSync(f, recording());
  const r = emptyResult();
  await replayFile(f, DEFAULTS, r, 10);
  assert.equal(r.calls, 12);
  assert.equal(r.loops, 1);
  assert.equal(r.failures, 1);
  assert.equal(r.rereads, 1);
  assert.equal(r.trims, 1);
  assert.deepEqual(r.examples.map((e) => e.kind), ["loop", "failure", "reread"]);
});

// Two reads of a file with a command in the same reply between them: the command runs first, so the file may have changed.
function sameReply(commandBetween: boolean): string {
  const lines: unknown[] = [];
  const t = (s: number) => new Date(Date.UTC(2026, 11, 21, 10, 0, s)).toISOString();
  const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
  const done = (id: string) => ({ type: "tool_result", tool_use_id: id, content: "ok" });
  lines.push({ type: "assistant", timestamp: t(1), message: { content: [use("a", "Read", { file_path: "/p/shot.png" })] } });
  lines.push({ type: "user", timestamp: t(2), message: { content: [done("a")] } });
  const batch = [...(commandBetween ? [use("b", "Bash", { command: "screenshot /p/shot.png" })] : []), use("c", "Read", { file_path: "/p/shot.png" })];
  lines.push({ type: "assistant", timestamp: t(3), message: { content: batch } });
  lines.push({ type: "user", timestamp: t(4), message: { content: batch.map((b) => done(b.id)) } });
  return lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
}

test("replay: a command issued in the same reply as a re-read counts as a change", async () => {
  for (const [between, refused] of [[true, 0], [false, 1]] as const) {
    const f = join(mkdtempSync(join(tmpdir(), "budgie-replay-")), "s.jsonl");
    writeFileSync(f, sameReply(between));
    const r = emptyResult();
    await replayFile(f, DEFAULTS, r, 10);
    assert.equal(r.rereads, refused, `command between: ${between}`);
  }
});
