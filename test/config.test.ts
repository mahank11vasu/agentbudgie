import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, loadConfig } from "../src/config.js";

function sandbox(): { homeDir: string; project: string } {
  const root = mkdtempSync(join(tmpdir(), "budgie-cfg-"));
  const homeDir = join(root, "home");
  const project = join(root, "project");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(project, { recursive: true });
  process.env.AGENTBUDGIE_HOME = homeDir;
  return { homeDir, project };
}

test("defaults when no files exist", () => {
  const { project } = sandbox();
  assert.deepEqual(loadConfig(project), DEFAULTS);
});

test("project file overrides user file, which overrides defaults", () => {
  const { homeDir, project } = sandbox();
  writeFileSync(join(homeDir, "config.json"), JSON.stringify({ budget: { tokens: 500000, steps: 50 } }));
  writeFileSync(join(project, ".agentbudgie.json"), JSON.stringify({ budget: { tokens: 100000 } }));
  const c = loadConfig(project);
  assert.equal(c.budget.tokens, 100000);
  assert.equal(c.budget.steps, 50);
  assert.equal(c.budget.minutes, DEFAULTS.budget.minutes);
});

test("null turns a limit off; wrong types and unknown keys are ignored", () => {
  const { homeDir, project } = sandbox();
  writeFileSync(join(homeDir, "config.json"), JSON.stringify({
    budget: { tokens: null, steps: "lots", turns: 10, nonsense: 1 }, extra: true,
  }));
  const c = loadConfig(project);
  assert.equal(c.budget.tokens, null);
  assert.equal(c.budget.steps, DEFAULTS.budget.steps);
  assert.equal(c.budget.turns, 10);
  assert.equal((c as unknown as Record<string, unknown>).extra, undefined);
});

test("a broken file is skipped", () => {
  const { homeDir, project } = sandbox();
  writeFileSync(join(homeDir, "config.json"), "{ not json");
  assert.deepEqual(loadConfig(project), DEFAULTS);
});
