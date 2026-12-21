import { test } from "node:test";
import assert from "node:assert/strict";
import { ALL_CASES } from "./accuracy/index.js";
import { score, verdictOf, type AccCase } from "./accuracy/harness.js";

// Every labelled case must do what its label says. A case with a `gap` note is a known miss or wrong stop:
// it must still behave that way, so the day it is fixed the test says to remove the note.

const rules = [...new Set(ALL_CASES.map((c) => c.rule))];

function wrong(c: AccCase): boolean {
  const v = verdictOf(c);
  return v === "fp" || v === "fn";
}

for (const rule of rules) {
  test(`accuracy: ${rule}`, () => {
    const mine = ALL_CASES.filter((c) => c.rule === rule);
    const bad = mine.filter((c) => !c.gap && wrong(c)).map((c) => `${verdictOf(c) === "fp" ? "wrong stop" : "miss"}: ${c.name}`);
    const fixed = mine.filter((c) => c.gap && !wrong(c)).map((c) => `now right (remove its gap note): ${c.name}`);
    assert.deepEqual([...bad, ...fixed], []);
  });
}

test("accuracy: names are unique within a rule, and every case has a label", () => {
  const seen = new Set<string>();
  for (const c of ALL_CASES) {
    const k = `${c.rule}|${c.name}`;
    assert.ok(!seen.has(k), `duplicate case: ${k}`);
    seen.add(k);
    assert.ok(c.expect === "in" || c.expect === "through", c.name);
  }
  assert.ok(ALL_CASES.length >= 300, `only ${ALL_CASES.length} cases`);
});

test("accuracy: the table adds up", () => {
  for (const r of score(ALL_CASES)) assert.equal(r.cases, r.correct + r.falseStops + r.misses, r.rule);
});
