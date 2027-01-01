// The phrase and command lists the signals use. Kept in one place and in plain sight, so anyone can
// see exactly what counts, argue with it and send a change.
//
// Each give-up phrase has a short id; records keep the ids and counts, never the reply text.

/**
 * Phrases in a reply that mean the agent settled for less than it was asked, on the code. Checked on
 * the agent's own words only: quotes, code and "> " lines are taken out first (see ownWords).
 * Handing a step to the user that the agent isn't allowed to do (signing in, pushing) isn't giving up.
 */
export const GIVE_UP: ReadonlyArray<readonly [id: string, pattern: RegExp]> = [
  ["for-now", /\bfor now,? (i'll|i will|let me) (just |simply )?(skip|stub|mock|hardcode|hard-code|comment|disable|remove|leave|use a simpler|simplify)\b/i],
  ["simplify", /\b(let me|i'll|i will) (simplify|use a simpler|try a simpler|take a simpler|go with a simpler)\b/i],
  ["workaround", /\bas a (temporary )?workaround\b/i],
  ["skip-test", /\b((skip|skipping|disable|disabling|comment out|commenting out|commented out) (this|that|the|these|those) (failing |flaky |broken )?|(remove|removing|delete|deleting) (this|that|the|these|those) (failing|flaky|broken) )(test|tests|check|checks|lint rule|assertion|assertions)\b(?! (server|servers|file|files|record|records|data|account|accounts|user|users|sign|build|run|db|database|page|event|events|booking|bookings|message|messages|link|links|order|orders)\b)/i],
  ["scope", /\b(beyond|outside|out of) (the )?scope of (this|the) (task|change|fix|pr)\b/i],
  ["you-do-it", /\byou (may|might) (need|want|have) to (manually |)(fix|handle|update|adjust|resolve|debug)\b/i],
  ["could-not", /\bi (wasn't|was not|couldn't|could not|was unable to|am unable to|can't|cannot) (able to )?(get|make) (it|this|the (tests?|build|code|fix|types?)) (to )?(work|pass|compile|build)\b/i],
  ["placeholder", /\b(left|added|put in|leaving) (a |an )?(placeholder|stub|todo) (for|in|implementation|here)\b|\b(stubbed|mocked) (it|this|that) out\b/i],
  ["temporarily", /\btemporarily (disable|disabled|remove|removed|skip|skipped|comment|commented|bypass|bypassed)\b/i],
];

/** How a reply claims the work is finished. */
export const DONE_CLAIM =
  /\b(all (the )?(tests|checks) (now )?pass(ing|ed)?|(is|are|it's|that's|now) (done|fixed|working|complete)|should (now )?work|works now|now works|(i've|i have) (fixed|implemented|added|updated|completed|finished|resolved)|fixed (it|the|this|that)|everything (is )?(working|done|in place)|successfully (fixed|implemented|added|updated)|(is|are) now (implemented|in place))\b|\bdone[.!]|(^|\n)\s*(fixed|implemented|completed|resolved|corrected)\b/i;

/** Words before a "done" that make it a plan or a condition, not a claim: "I'll tell you when it's done". */
export const NOT_A_CLAIM = /\b(when|once|until|after|if|before|will|i'll|we'll|won't|not|isn't|aren't|hasn't|haven't|wasn't|nothing|until)\b[^.!?\n]*$/i;

/**
 * Prompts that open by correcting the agent. Only clear forms: a prompt that starts with a plain "no"
 * or "stop" is usually an answer or a pause ("no, hold it", "stop, we'll go on tomorrow").
 */
export const CORRECTION =
  /^\s*(i (said|told you|asked( you)?|already (said|told|asked)|meant)\b|you (did not|didn'?t|forgot|missed|broke|changed|removed|deleted|messed|mixed|again|still|keep|have mixed|have messed)\b|why (did|do|are|would) you\b|that'?s (wrong|not (it|right|what|correct|good|how))|this is (wrong|not (it|right|what|how))|wrong\b|not what i\b|nope\b|no,? (no\b|you\b|that\b|this\b|not\b|wrong\b|still\b|it'?s not\b|i (said|meant|asked)\b|did not like|didn'?t like|undo\b|revert\b)|(i )?(did not|didn'?t|don'?t) like\b|still (not|broken|failing|wrong|the same)\b|revert\b|undo\b)/i;

/** File types whose edits need a test, build or lint to count as proven. Docs and notes don't. */
export const CODE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|kts|swift|rb|php|cs|c|cc|cpp|h|hpp|m|mm|dart|scala|vue|svelte|sql|sh|lua|ex|exs|clj|zig)$/i;

/** Throwaway places: edits there (scratch scripts, notes) aren't project code that needs proof. */
export const SCRATCH_PATH = /^(\/private)?\/tmp\/|^\/var\/folders\/|[\/\\]\.claude[\/\\]|[\/\\]AppData[\/\\]Local[\/\\]Temp[\/\\]/i;

/** Commands that run a file, as in "node fix.js" or "python3 -m x": running what was just edited is a check too. */
export const RUNNERS = new Set(["node", "python", "python3", "bash", "sh", "zsh", "tsx", "ts-node", "deno", "bun", "ruby", "php", "perl"]);

/** The agent's own words: without code, quotes and quoted lines, which may hold anyone's text. */
export function ownWords(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .split("\n").filter((l) => !/^\s*>/.test(l)).join("\n")
    .replace(/"[^"\n]{0,300}"|“[^”\n]{0,300}”/g, " ");
}

/** Shell commands that run tests, a build, a type check or a linter: proof the work holds. */
export const CHECK_COMMAND =
  /\b(npm|pnpm|yarn|bun)( run)? (test|build|lint|typecheck|type-check|check|tsc)\b|\bnpx (tsc|jest|vitest|eslint|playwright|mocha)\b|(^|[\s;&|(])(tsc|jest|vitest|pytest|mocha|eslint|ruff|mypy|rspec|phpunit)\b|\bpython3? -m (pytest|unittest|mypy)\b|\bnode --test\b|\bgo (test|build|vet)\b|\bcargo (test|build|check|clippy)\b|\bmake( [\w-]+)?\s*($|[;&|])|\b(gradle|gradlew|mvn|xcodebuild|swift (test|build)|dotnet (test|build)|flutter test|deno test)\b/;

/** Shell commands that show a file's contents or search it: reading before changing. */
export const READ_COMMANDS = new Set([
  "cat", "head", "tail", "less", "more", "bat", "nl", "grep", "egrep", "fgrep", "rg", "ag", "ack",
  "find", "fd", "ls", "tree", "wc", "diff", "jq", "awk", "sed",
]);

/**
 * Shell commands that throw away changes to files. Not git stash: agents stash to check a clean tree
 * and bring the work back. Not git restore --staged: that only unstages.
 */
export const UNDO_COMMAND = /\bgit (checkout( \S+)? -- |restore (?!.*--staged)|reset --hard\b)/;

/** Calls that wait or look, where doing the same thing again is expected: not loops. */
export const WAITING_TOOL = /screenshot|monitor|taskoutput|wait|sleep|tabs_context|read_page|get_page_text|list_elements/i;
export const WAITING_COMMAND = /^\s*(sleep\b|perl -e ['"]select|until\b|while\b|gh run (watch|view|list)\b|tail -f\b)/;
