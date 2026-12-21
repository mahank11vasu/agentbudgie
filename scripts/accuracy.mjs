// Print how accurate the rules are on the labelled cases in test/accuracy/ (run `npm run accuracy`).
//   node scripts/accuracy.mjs          the table
//   node scripts/accuracy.mjs --list   also every wrong case, with its note
import { ALL_CASES } from "../build/test/accuracy/index.js";
import { format, score, verdictOf } from "../build/test/accuracy/harness.js";

console.log(format(score(ALL_CASES)));
if (process.argv.includes("--list")) {
  console.log("");
  for (const c of ALL_CASES) {
    const v = verdictOf(c);
    if (v === "fp" || v === "fn") console.log(`${v === "fp" ? "wrong stop" : "miss      "}  [${c.rule}] ${c.name}${c.gap ? `  (gap: ${c.gap})` : "  (NOT marked as a gap)"}`);
  }
}
