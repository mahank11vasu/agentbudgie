import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, type Config } from "../src/config.js";
import { parseAmount } from "../src/amount.js";
import { dueWarning, fmt, measures, over, stopForAgent, stopForUser } from "../src/rules/budget.js";
import { freshState } from "../src/state.js";

function cfg(budget: Partial<Config["budget"]>): Config {
  const none = { tokens: null, turns: null, steps: null, minutes: null, usd: null, fiveHourPercent: null, weeklyPercent: null };
  return { ...DEFAULTS, budget: { ...DEFAULTS.budget, ...none, ...budget } };
}

test("only limits that are set (and have data) are measured", () => {
  const s = freshState("x", "claude", 0);
  assert.equal(measures(s, cfg({})).length, 0);
  assert.deepEqual(measures(s, cfg({ steps: 10, usd: 5, fiveHourPercent: 90 })).map((m) => m.key), ["steps"]);
});

test("over at the limit; extend raises it", () => {
  const s = freshState("x", "claude", 0);
  s.tokens.output = 400_000;
  const c = cfg({ tokens: 400_000 });
  assert.deepEqual(over(measures(s, c)).map((m) => m.key), ["tokens"]);
  s.extra.tokens = 100_000;
  assert.equal(over(measures(s, c)).length, 0);
});

test("plan limit % counts only while its window is open", () => {
  const s = freshState("x", "claude", 0);
  s.snapshot = { at: 0, fiveHourPercent: 96, fiveHourResetsAt: 2000 };
  const c = cfg({ fiveHourPercent: 95 });
  assert.equal(over(measures(s, c, 1000)).length, 1);
  assert.equal(over(measures(s, c, 3000)).length, 0);  // window has reset
});

test("each heads-up level is given once; jumping past two gives the higher", () => {
  const s = freshState("x", "claude", 0);
  const c = cfg({ steps: 10 });
  s.steps = 4;
  assert.equal(dueWarning(s, c, measures(s, c)), undefined);
  s.steps = 9;
  assert.equal(dueWarning(s, c, measures(s, c))?.level, 80);
  assert.equal(dueWarning(s, c, measures(s, c)), undefined);
  assert.deepEqual(s.warned.sort(), [50, 80]);
});

test("messages say what is over and how to continue", () => {
  const s = freshState("x", "claude", 0);
  s.steps = 10;
  const o = over(measures(s, cfg({ steps: 10 })));
  assert.match(stopForAgent(o), /10 of 10 tool calls/);
  assert.match(stopForUser(o), /budgie extend 20 steps/);
  s.snapshot = { at: 0, weeklyPercent: 99 };
  const plan = over(measures(s, cfg({ weeklyPercent: 98 })));
  assert.match(stopForUser(plan), /wait for the limit to reset/);
  assert.doesNotMatch(stopForUser(plan), /budgie extend 200k/);
});

test("number formatting", () => {
  assert.equal(fmt(950), "950");
  assert.equal(fmt(1500), "1.5k");
  assert.equal(fmt(412_345), "412k");
  assert.equal(fmt(2_000_000), "2M");
  assert.equal(fmt(1_250_000), "1.3M");
});

test("extend amounts", () => {
  assert.deepEqual(parseAmount("200k"), { tokens: 200_000 });
  assert.deepEqual(parseAmount("1.5M"), { tokens: 1_500_000 });
  assert.deepEqual(parseAmount("30m"), { minutes: 30 });
  assert.deepEqual(parseAmount("2h"), { minutes: 120 });
  assert.deepEqual(parseAmount("20 steps"), { steps: 20 });
  assert.deepEqual(parseAmount("10 prompts"), { turns: 10 });
  assert.deepEqual(parseAmount("$2"), { usd: 2 });
  assert.deepEqual(parseAmount("5 usd"), { usd: 5 });
  assert.equal(parseAmount("lots"), undefined);
});
