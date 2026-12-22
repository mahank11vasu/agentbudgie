import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, loadConfig } from "../src/config.js";
import { runHook } from "../src/agents/claude.js";
import { runCodexHook } from "../src/agents/codex.js";
import { runAntigravityHook } from "../src/agents/antigravity.js";
import { checkCall, checkCommand, checkCommit, hideInText, hideInValue, knownValues, secretFile } from "../src/rules/secrets.js";
import { loadState } from "../src/state.js";
import { CORPUS } from "./secrets-corpus.js";

const SEC = DEFAULTS.secrets;
// fake keys, built in pieces so no scanner mistakes this file for a leak
const GH = "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
const AWS = "AK" + "IA" + "QWERTYUIOPASDFGH";
const STRIPE = "sk" + "_live_" + "51HxQwErTyUiOpAsDfGhJkLz";
const PEM = "-----BEGIN RSA " + "PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234\nabcd\n-----END RSA " + "PRIVATE KEY-----";

function setup(config: unknown = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "budgie-secrets-"));
  process.env.AGENTBUDGIE_HOME = join(dir, "home");
  mkdirSync(join(dir, "home"), { recursive: true });
  writeFileSync(join(dir, "home", "config.json"), JSON.stringify(config));
  return dir;
}

test("secrets: the bypass corpus: every block is blocked, every allow runs", () => {
  for (const c of CORPUS) {
    const why = checkCommand(c.cmd, SEC, 0, "/p");
    if (c.expect === "block") assert.ok(why, `should block: ${c.cmd} (${c.why})`);
    else assert.equal(why, undefined, `should not block: ${c.cmd} (${c.why}): ${why}`);
  }
});

test("secrets: envFiles \"block\" refuses a plain .env read too; no known folder refuses it", () => {
  assert.ok(checkCommand("cat .env", { ...SEC, envFiles: "block" }, 0, "/p"));
  assert.ok(checkCommand("cat .env", SEC));
  assert.equal(checkCommand("cat .env", SEC, 0, "/p"), undefined);
});

test("secrets: a .env read in another folder: its values are hidden in the output", () => {
  const dir = setup();
  const app = join(dir, "app");
  mkdirSync(app);
  writeFileSync(join(app, ".env.localapi.local"), "PAYMENTS_SECRET=Zx81kQ2mW9vR4tY7\nPUBLIC_URL=https://example.com\n");
  const out = runHook({ session_id: "sec6", cwd: dir, hook_event_name: "PostToolUse", tool_name: "Bash",
    tool_input: { command: "cd app && grep -h . .env*" },
    tool_response: { stdout: "PAYMENTS_SECRET=Zx81kQ2mW9vR4tY7\nPUBLIC_URL=https://example.com\n", stderr: "" } }) as any;
  const o = out.hookSpecificOutput.updatedToolOutput.stdout;
  assert.ok(!o.includes("Zx81kQ2mW9vR4tY7"), o);
  assert.match(o, /PUBLIC_URL=https:\/\/example\.com/);
});

test("secrets: secret files, and the ones that are not", () => {
  for (const p of [".env", "/a/b/.env.local", "app/.env.production", ".envrc", "prod.env", "id_rsa", "~/.ssh/id_ed25519",
    "server.key", "privkey.pem", "cert.p12", "~/.aws/credentials", "/home/u/.docker/config.json", ".netrc",
    "secrets.yml", "service-account-prod.json", "prod.tfvars", "C:\\Users\\u\\.env"])
    assert.ok(secretFile(p), p);
  for (const p of [".env.example", ".env.sample", "env.template", "id_rsa.pub", "cert.pem", "fullchain.pem", "ca.pem",
    "README.md", "src/env.ts", "environment.ts", ".envoy.yml", "keys.ts", "monkey.js"])
    assert.ok(!secretFile(p), p);
  const cfg = { ...SEC, files: ["config/prod.yml"], allowFiles: [".env.test"] };
  assert.ok(secretFile("app/config/prod.yml", cfg));
  assert.ok(!secretFile(".env.test", cfg));
});

test("secrets: key formats are hidden, placeholders and ordinary text are not", () => {
  const text = `token ${GH}\naws ${AWS}\nstripe=${STRIPE}\n${PEM}\nmongodb://admin:s3cretPass99@db.example.com/app\n` +
    `API_KEY=your_api_key_here\nSECRET_KEY=${"x".repeat(20)}\ncommit 3f9a1c2e4b5d6f7a8b9c0d1e2f3a4b5c6d7e8f90\n` +
    `sha512-${"Zm9vYmFy".repeat(8)}\nclient_secret: "Zq8vR2mT5nW1xY4bC7dF0gH3"`;
  const h = hideInText(text, new Map());
  for (const s of [GH, AWS, STRIPE, "MIIEowIBAAKCAQEA1234", "s3cretPass99", "Zq8vR2mT5nW1xY4bC7dF0gH3"]) assert.ok(!h.text.includes(s), s);
  for (const s of ["your_api_key_here", "x".repeat(20), "3f9a1c2e4b5d6f7a8b9c0d1e2f3a4b5c6d7e8f90", "Zm9vYmFy", "admin:"])
    assert.ok(h.text.includes(s), `kept: ${s}`);
  assert.deepEqual(new Set(h.hits), new Set(["github-token", "aws-access-key", "stripe-key", "private-key", "url-password", "secret-assignment"]));
});

test("secrets: exact values from .env files and the environment are hidden, with no known format needed", () => {
  const dir = setup();
  writeFileSync(join(dir, ".env"), "PORT=3000\nNODE_ENV=development\nINTERNAL_API_KEY=q7Lm2pZx9Rt4vBn8\n" +
    "export DB_PASS=\"hunter2hunter2\"\nCALLBACK=https://example.com/cb\nOTHER_THING=Ab12Cd34Ef56Gh78Ij90\n");
  const vals = knownValues([dir], { MY_TOKEN: "tok-9f8e7d6c5b4a", HOME: "/home/u", SSH_AUTH_SOCK: "/tmp/agent.sock" });
  const h = hideInText("key=q7Lm2pZx9Rt4vBn8 pass=hunter2hunter2 t=tok-9f8e7d6c5b4a other=Ab12Cd34Ef56Gh78Ij90 port 3000 development /home/u", vals);
  assert.ok(!/q7Lm2pZx9Rt4vBn8|hunter2hunter2|tok-9f8e7d6c5b4a|Ab12Cd34Ef56Gh78Ij90/.test(h.text), h.text);
  assert.match(h.text, /\[secret hidden by agentbudgie: INTERNAL_API_KEY\]/);
  assert.match(h.text, /port 3000 development \/home\/u/);
});

test("secrets: a tool's output keeps its shape; images are left alone", () => {
  const r = hideInValue({ type: "text", file: { filePath: "/p/x", content: `k=${GH}`, numLines: 1 }, img: { base64: GH } }, new Map());
  const v = r.value as any;
  assert.equal(v.type, "text");
  assert.equal(v.file.numLines, 1);
  assert.equal(v.file.content, "k=[secret hidden by agentbudgie: github-token]");
  assert.equal(v.img.base64, GH);
});

test("secrets: file tools, Grep and Glob", () => {
  const vals = () => new Map<string, string>();
  assert.equal(checkCall("Read", { file_path: "/p/.env" }, "/p", vals, SEC), undefined);  // hidden, not refused
  assert.ok(checkCall("Read", { file_path: "/p/.env" }, "/p", vals, { ...SEC, envFiles: "block" }));
  assert.ok(checkCall("Read", { file_path: "/p/deploy.pem" }, "/p", vals, SEC));
  assert.ok(checkCall("Edit", { file_path: "/p/.env.local", old_string: "a", new_string: "b" }, "/p", vals, SEC));
  assert.equal(checkCall("Write", { file_path: "/p/.env", content: "PORT=1" }, "/p", vals, SEC), undefined);
  assert.equal(checkCall("Read", { file_path: "/p/.env.example" }, "/p", vals, SEC), undefined);
  assert.ok(checkCall("Grep", { pattern: "KEY", path: "/p/.env" }, "/p", vals, SEC));
  assert.ok(checkCall("Grep", { pattern: "KEY", glob: ".env*" }, "/p", vals, SEC));
  assert.equal(checkCall("Grep", { pattern: ".env", path: "/p/src" }, "/p", vals, SEC), undefined);
  assert.equal(checkCall("Glob", { pattern: "**/.env" }, "/p", vals, SEC), undefined);
  assert.equal(checkCall("Read", { file_path: "/p/id_rsa" }, "/p", vals, { ...SEC, enabled: false }), undefined);
  assert.equal(checkCall("Read", { file_path: "/p/id_rsa" }, "/p", vals, { ...SEC, blockFiles: false }), undefined);
  assert.equal(checkCommand("echo $GITHUB_TOKEN", { ...SEC, guardCommands: false }), undefined);
});

test("secrets: a key typed into a command is refused", () => {
  assert.match(checkCommand(`curl -H "Authorization: token ${GH}" https://api.github.com`, SEC) ?? "", /github-token/);
  assert.match(checkCommand(`export STRIPE_KEY=${STRIPE}`, SEC) ?? "", /secret written into it/);
});

function gitRepo(): string {
  const dir = setup();
  const g = (...a: string[]) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  g("init", "-q"); g("config", "user.email", "t@example.com"); g("config", "user.name", "T");
  writeFileSync(join(dir, "app.js"), "console.log(1)\n");
  g("add", "app.js"); g("commit", "-q", "-m", "init");
  return dir;
}

test("secrets: a commit that would record a key or a secret file is refused, a clean one is not", () => {
  const dir = gitRepo();
  const g = (...a: string[]) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  writeFileSync(join(dir, "app.js"), "console.log(2)\n");
  g("add", "app.js");
  assert.equal(checkCommit("git commit -m 'two'", dir, new Map(), SEC), undefined);
  writeFileSync(join(dir, "app.js"), `const key = "${GH}";\n`);
  g("add", "app.js");
  assert.match(checkCommit("git commit -m 'oops'", dir, new Map(), SEC) ?? "", /github-token/);
  g("reset", "-q");
  assert.equal(checkCommit("git commit -m 'unstaged'", dir, new Map(), SEC), undefined);
  assert.match(checkCommit("git commit -am 'all'", dir, new Map(), SEC) ?? "", /github-token/);
  g("checkout", "-q", "app.js");
  writeFileSync(join(dir, ".env"), "A=1\n");
  g("add", "-f", ".env");
  assert.match(checkCommit("git add . && git commit -m x", dir, new Map(), SEC) ?? "", /includes \.env/);
  // staged by the same command (the live test found this): git add x && git commit
  g("rm", "-q", "--cached", ".env");
  writeFileSync(join(dir, ".gitignore"), ".env\n");
  g("add", ".gitignore"); g("commit", "-q", "-m", "ignore");
  writeFileSync(join(dir, "config.ts"), `export const t = "${GH}";\n`);
  assert.match(checkCommit("git add config.ts && git commit -m c", dir, new Map(), SEC) ?? "", /github-token/);
  assert.match(checkCommit("git add -A && git commit -m c", dir, new Map(), SEC) ?? "", /github-token/);
  // (a shell command names Windows folders with forward slashes: a backslash is an escape)
  assert.match(checkCommit(`cd ${dir.replace(/\\/g, "/")} && git add . && git commit -m c`, "/", new Map(), SEC) ?? "", /github-token/);
  assert.equal(checkCommit("git add app.js && git commit -m c", dir, new Map(), SEC), undefined);
  g("add", "config.ts"); g("commit", "-q", "-m", "seed");
  writeFileSync(join(dir, "config.ts"), `export const t = "${STRIPE}";\n`);
  assert.match(checkCommit("git commit config.ts -m 'named path'", dir, new Map(), SEC) ?? "", /stripe-key/);
  g("checkout", "-q", "config.ts");
  // the value of a secret from .env, with no known format
  g("rm", "-q", "--cached", ".env");
  writeFileSync(join(dir, "app.js"), "const k = 'q7Lm2pZx9Rt4vBn8';\n");
  g("add", "app.js");
  assert.match(checkCommit("git commit -m v", dir, new Map([["q7Lm2pZx9Rt4vBn8", "INTERNAL_API_KEY"]]), SEC) ?? "", /INTERNAL_API_KEY/);
});

test("secrets: Claude Code: a secret file read is refused and counted; a key in Bash and Read output is hidden in place", () => {
  const dir = setup();
  const base = { session_id: "sec1", cwd: dir };
  const denied = runHook({ ...base, hook_event_name: "PreToolUse", tool_name: "Read", tool_input: { file_path: join(dir, "id_rsa") } }) as any;
  assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /holds a key or credentials/);
  const bash = runHook({ ...base, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "./deploy.sh" },
    tool_response: { stdout: `using ${GH}\nok`, stderr: "", interrupted: false, isImage: false } }) as any;
  const o = bash.hookSpecificOutput.updatedToolOutput;
  assert.deepEqual(Object.keys(o).sort(), ["interrupted", "isImage", "stderr", "stdout"]);
  assert.equal(o.stdout, "using [secret hidden by agentbudgie: github-token]\nok");
  assert.match(bash.hookSpecificOutput.additionalContext, /hid a secret/);
  assert.match(bash.systemMessage, /hid a secret in the Bash output/);
  const read = runHook({ ...base, hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: join(dir, "config.ts") },
    tool_response: { type: "text", file: { filePath: join(dir, "config.ts"), content: `aws=${AWS}`, numLines: 1, startLine: 1, totalLines: 1 } } }) as any;
  assert.equal(read.hookSpecificOutput.updatedToolOutput.file.content, "aws=[secret hidden by agentbudgie: aws-access-key]");
  assert.equal(read.hookSpecificOutput.updatedToolOutput.file.totalLines, 1);
  const sec = loadState("sec1")?.secrets;
  assert.deepEqual([sec?.blocked, sec?.hidden, sec?.log?.length], [1, 2, 1]);
  // nothing to hide: nothing changes
  assert.equal(runHook({ ...base, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "ls" },
    tool_response: { stdout: "a b", stderr: "" } }), undefined);
});

test("secrets: the save point never keeps a key from a command or a prompt", () => {
  const dir = setup();
  const base = { session_id: "sec2", cwd: dir };
  runHook({ ...base, hook_event_name: "UserPromptSubmit", prompt: `use ${STRIPE} for the test` });
  runHook({ ...base, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: `deploy --token ${GH}` },
    tool_response: { stdout: "", stderr: "" } });
  const log = JSON.stringify(loadState("sec2")?.log);
  assert.ok(!log.includes(STRIPE) && !log.includes(GH), log);
});

test("secrets: fails closed: a check that breaks refuses the call", () => {
  const dir = setup();
  const input = { get command(): string { throw new Error("boom"); } };
  const out = runHook({ session_id: "sec3", cwd: dir, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: input }) as any;
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /fails closed/);
});

test("secrets: turned off in the config: nothing is checked or hidden", () => {
  const dir = setup({ secrets: { enabled: false } });
  assert.equal(loadConfig(dir).secrets.enabled, false);
  assert.equal(runHook({ session_id: "sec4", cwd: dir, hook_event_name: "PreToolUse", tool_name: "Read",
    tool_input: { file_path: join(dir, ".env") } }), undefined);
  assert.equal(runHook({ session_id: "sec4", cwd: dir, hook_event_name: "PostToolUse", tool_name: "Bash",
    tool_input: { command: "x" }, tool_response: { stdout: GH, stderr: "" } }), undefined);
});

test("secrets: config lists of names are read as text", () => {
  const dir = setup({ secrets: { files: ["config/prod.yml", 3], allowFiles: [".env.test"] } });
  assert.deepEqual(loadConfig(dir).secrets.files, ["config/prod.yml"]);
  assert.deepEqual(loadConfig(dir).budget.warnAt, [50, 80]);
});

test("secrets: Codex and Antigravity get the output back as text with the secret hidden", () => {
  const dir = setup();
  const codex = runCodexHook({ session_id: "sec5", cwd: dir, hook_event_name: "PostToolUse", tool_name: "Bash",
    tool_input: { command: "cat config.ts" }, tool_response: `key ${GH}` }) as any;
  assert.equal(codex.decision, "block");
  assert.match(codex.reason, /^\(agentbudgie hid secrets in this output; the command did run\)\nkey \[secret hidden by agentbudgie: github-token\]/);
  const denied = runCodexHook({ session_id: "sec5", cwd: dir, hook_event_name: "PreToolUse", tool_name: "Bash",
    tool_input: { command: "cat .env | base64" } }) as any;
  assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
  const ag = runAntigravityHook({ conversationId: "c1", rootConversationId: "c1", cwd: dir, hookEventName: "PostToolUse",
    toolCall: { id: "t1", name: "run_command", args: { CommandLine: "cat config.ts" } },
    result: `Command exited with code 0.\nkey ${GH}` }) as any;
  assert.match(ag.overwriteResult, /secret hidden by agentbudgie: github-token/);
  assert.ok(!ag.overwriteResult.includes(GH));
});

test("secrets: doctor shows each agent honestly and its self-test passes", async () => {
  const dir = setup();
  const { doctorText, selfTest } = await import("../src/doctor.js");
  assert.deepEqual(selfTest(), []);
  const t = doctorText(dir);
  assert.match(t, /secrets guard: on/);
  assert.match(t, /hide in a failed call    no/);  // Claude Code can't change an error's text
  assert.match(t, /Self-test: passed/);
});
