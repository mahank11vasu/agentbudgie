// Big output: a huge Bash output is cut to its start and end before the agent reads it.
// The full output is saved to a file the agent can read in parts if it really needs it.
//
// What is never cut, because the agent would only fetch it again:
// - a file the agent printed on purpose (cat, sed -n 10,200p, head, tail, jq . file.json, ...): it asked for it;
// - JSON: a cut can't be parsed;
// - a kind of command the agent already went back for in this session (see guard.ts: wentBack).
// What survives a cut: lines in the cut part that look like errors, failures, warnings or diff headers.
import type { Config } from "../config.js";

export interface BashOutput { stdout?: unknown; stderr?: unknown; interrupted?: unknown; isImage?: unknown; [k: string]: unknown }

function lines(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

// ---------- reading a shell command

/** Programs that print a file they are given. */
const READERS = new Set(["cat", "bat", "batcat", "head", "tail", "sed", "awk", "gawk", "nl", "less", "more", "tac", "jq", "column", "cut", "xxd", "hexdump", "od", "strings",
  "grep", "egrep", "fgrep", "rg"]);
/** Readers whose first argument is a script or a pattern, not a file. */
const SCRIPTED = new Set(["sed", "awk", "gawk", "jq", "grep", "egrep", "fgrep", "rg"]);
/** Programs whose kind includes their first word, so `git diff` and `git log` are told apart. */
const MULTI = new Set(["git", "npm", "pnpm", "yarn", "npx", "bun", "bunx", "docker", "kubectl", "gh", "cargo", "go", "python", "python3", "node", "deno", "uv", "pip", "pip3", "make", "dotnet", "mvn", "gradle", "./gradlew"]);
/** Words in front of the real program. */
const WRAPPERS = new Set(["sudo", "time", "nice", "nohup", "command", "builtin", "exec", "env", "stdbuf", "timeout"]);
/** Shell words in front of a command inside a loop or a condition. */
const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "{", "("]);
/** Steps that set up rather than produce output. */
const SETUP = new Set(["cd", "pushd", "popd", "export", "set", "source", ".", "unset", "alias", "true", ":"]);

function tokens(segment: string): string[] {
  const out: string[] = [];
  const re = /'([^']*)'|"((?:[^"\\]|\\.)*)"|(\S+)/g;
  for (let m = re.exec(segment); m; m = re.exec(segment)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** Split a command on ;, &&, || and new lines (and, with `pipes`, on |), but not inside quotes. */
function splitOutside(command: string, pipes: boolean): string[] {
  const parts: string[] = [];
  let cur = "";
  let quote: string | undefined;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === "\\" && quote === '"') { cur += c + (command[i + 1] ?? ""); i++; continue; }
      if (c === quote) quote = undefined;
      cur += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; cur += c; continue; }
    const two = command.slice(i, i + 2);
    if (!pipes && (two === "&&" || two === "||")) { parts.push(cur); cur = ""; i++; continue; }
    if (!pipes && (c === ";" || c === "\n")) { parts.push(cur); cur = ""; continue; }
    if (pipes && c === "|" && command[i + 1] !== "|" && command[i - 1] !== "|") { parts.push(cur); cur = ""; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts;
}

/** The program and its arguments for each step of a command (split on ;, &&, ||, | and new lines). */
function steps(command: string): { stage: number; words: string[] }[] {
  const out: { stage: number; words: string[] }[] = [];
  for (const seg of splitOutside(command, false)) {
    splitOutside(seg, true).forEach((part, stage) => {
      let words = tokens(part.replace(/\d?>>?\s*\S+|\d?>&\d|<<-?\s*'?\w+'?|<\s*\S+/g, " "));
      // drop VAR=value and wrappers (with their own flags and numbers: `timeout 30`, `nice -n 10`, `env -i`)
      for (;;) {
        if (words.length > 1 && (/^\w+=/.test(words[0]) || KEYWORDS.has(words[0]))) { words = words.slice(1); continue; }
        if (words.length > 1 && WRAPPERS.has(words[0])) {
          words = words.slice(1);
          while (words.length > 1 && (words[0].startsWith("-") || /^\d+(\.\d+)?[smhd]?$/.test(words[0]) || /^\w+=/.test(words[0]))) words = words.slice(1);
          continue;
        }
        break;
      }
      if (words.length) out.push({ stage, words });
    });
  }
  return out;
}

function base(word: string): string {
  return word.includes("/") && !word.startsWith("./") ? word.slice(word.lastIndexOf("/") + 1) : word;
}

/** A word that names a file (not a flag, a number, a sed or awk script, or a glob of everything). */
function fileWord(raw: string): boolean {
  if (!raw || raw.startsWith("-") || /^\d+$/.test(raw) || /^[+-]?\d+(,\d+)?[pdq]?$/.test(raw)) return false;
  // a variable stands for part of a path ($S/out.txt, $f.text.txt); a brace list for several files ({a,b}.css)
  const w = raw.replace(/\$\{?\w+\}?/g, "x").replace(/\{[\w.,-]+\}/g, "x");
  if (/[{}$`()]/.test(w)) return false;
  if (/^[/~.]|\//.test(w)) return true;
  return /^[\w.@-]+\.[A-Za-z0-9]{1,8}$/.test(w) || /^[\w.-]{2,}$/.test(w) && /^(README|LICENSE|Makefile|Dockerfile|CHANGELOG)/.test(w);
}

/** Does the command print a file the agent named? Then the agent asked for exactly that output. */
export function readsAFile(command: string | undefined): boolean {
  if (!command) return false;
  for (const { stage, words } of steps(command)) {
    const prog = base(words[0]);
    if (stage === 0 && prog === "git" && words[1] === "show" && words.slice(2).some((w) => /^[^-][^:]*:./.test(w))) return true;
    if (stage !== 0 || !READERS.has(prog)) continue;
    let args = words.slice(1).filter((w) => !w.startsWith("-"));
    // a search through folders (grep -r, rg over a tree) is output to cut, not one file the agent picked
    if ((prog === "grep" || prog === "egrep" || prog === "fgrep") && words.some((w) => /^-\w*[rR]|^--recursive/.test(w))) continue;
    if (prog === "rg" && !args.slice(1).some((w) => /\.[A-Za-z0-9]{1,8}$/.test(w))) continue;
    if (SCRIPTED.has(prog) && !words.some((w) => w === "-e" || w === "-f") && args.length > 1) args = args.slice(1);  // the script or pattern
    if (prog === "sed" && words.some((w) => /^-i/.test(w))) continue;  // in place: prints nothing
    if (args.some(fileWord)) return true;
  }
  return false;
}

/** The files a command names, by their last part (for telling when the agent comes back to one). */
export function filesIn(command: string | undefined): string[] {
  if (!command) return [];
  const names = new Set<string>();
  for (const { words } of steps(command)) {
    for (const w of words.slice(1)) {
      if (!fileWord(w)) continue;
      const name = w.replace(/^.*:(?=[^:]*$)/, "").replace(/\/+$/, "");
      const last = name.slice(name.lastIndexOf("/") + 1);
      if (last.length > 3 && last.includes(".")) names.add(last);
    }
  }
  return [...names];
}

/** What kind of command this is, to stop cutting a kind the agent keeps going back for:
 * `git diff`, `npm test`, `curl`, `find`. */
export function commandKind(command: string | undefined): string | undefined {
  if (!command) return undefined;
  for (const { stage, words } of steps(command)) {
    if (stage !== 0 || SETUP.has(words[0])) continue;
    const prog = base(words[0]);
    let rest = words.slice(1);
    while (rest.length > 1 && /^-[Cc]$|^--git-dir$|^--prefix$/.test(rest[0])) rest = rest.slice(2);  // git -C dir, npm --prefix dir
    const next = rest.find((w) => !w.startsWith("-"));
    return MULTI.has(prog) && next && /^[\w:.-]+$/.test(next) ? `${prog} ${next}` : prog;
  }
  return undefined;
}

/** JSON as a whole: a cut would leave something that no longer parses. */
export function isJson(text: string): boolean {
  const t = text.trim();
  if (t.length < 2 || !((t[0] === "{" && t.endsWith("}")) || (t[0] === "[" && t.endsWith("]")))) return false;
  try {
    JSON.parse(t);
    return true;
  } catch {
    return false;
  }
}

// ---------- the cut

/** Lines worth keeping from a part that is cut: errors, failures, warnings, and where a diff's files and hunks start. */
const IMPORTANT = new RegExp([
  String.raw`\b(?:error|errors|err!|exception|traceback|panic|panicked|fatal|fail|failed|failing|failure|failures|warning|warnings|assert\w*|denied|refused|cannot|can't|unable to|not found|segmentation fault|timed out|timeout)\b`,
  String.raw`^\s*(?:not ok\b|FAIL\b|✗|✖|×|❌|E\s{2,}\w)`,
  String.raw`^(?:diff --git |@@ |Binary files )`,
].join("|"), "i");
const KEEP_LINES = 40;
const KEEP_CHARS = 2_500;
const KEEP_LINE = 240;

/** The important lines of `text`, at most KEEP_LINES / KEEP_CHARS, and how many more there were. */
export function importantLines(text: string): { kept: string[]; more: number } {
  const kept: string[] = [];
  let size = 0;
  let more = 0;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "").replace(/\u001b\[[0-9;]*m/g, "");
    if (!line.trim() || !IMPORTANT.test(line)) continue;
    const short = line.length > KEEP_LINE ? `${line.slice(0, KEEP_LINE - 3)}...` : line;
    if (kept.length >= KEEP_LINES || size + short.length > KEEP_CHARS) { more++; continue; }
    kept.push(short);
    size += short.length + 1;
  }
  return { kept, more };
}

/** Keep the first `head` and last `tail` characters, on line boundaries where possible. With `keep`, the
 * important lines of the cut part are kept too, after the note. */
export function cutMiddle(text: string, head: number, tail: number, note: (cut: number, cutLines: number, kept: number) => string,
                          keep = false): string {
  if (text.length <= head + tail) return text;
  let a = text.lastIndexOf("\n", head);
  if (a < head * 0.5) a = head;
  let b = text.indexOf("\n", text.length - tail);
  if (b < 0 || b > text.length - tail * 0.5) b = text.length - tail;
  // never cut an emoji (a surrogate pair) in half
  if (a > 0 && text.charCodeAt(a - 1) >= 0xd800 && text.charCodeAt(a - 1) <= 0xdbff) a--;
  if (text.charCodeAt(b) >= 0xdc00 && text.charCodeAt(b) <= 0xdfff) b++;
  const middle = text.slice(a, b);
  const { kept, more } = keep ? importantLines(middle) : { kept: [], more: 0 };
  const shown = kept.length
    ? `\n${kept.map((l) => `  ${l}`).join("\n")}${more ? `\n  [... and ${more.toLocaleString("en")} more such lines in the cut part ...]` : ""}\n[... end of the lines kept from the cut part ...]`
    : "";
  return `${text.slice(0, a)}\n${note(middle.length, lines(middle), kept.length)}${shown}\n${text.slice(b)}`;
}

export interface TrimOptions {
  /** The command that made the output. */
  command?: string;
  /** Kinds of command not to cut (the agent went back for them before). */
  skipKinds?: readonly string[];
}

/** Why an output over the limit is left as it is, or undefined if it may be cut. */
export function keepWhole(stdout: string, opts: TrimOptions): "file read" | "json" | "went back before" | undefined {
  if (readsAFile(opts.command)) return "file read";
  if (isJson(stdout)) return "json";
  const kind = commandKind(opts.command);
  if (kind && opts.skipKinds?.includes(kind)) return "went back before";
  return undefined;
}

/**
 * The trimmed output to show the agent, or undefined to leave it as it is.
 * `save` writes the full output somewhere and returns where. `agentLimit`: the size above which the
 * agent handles big output itself (Claude Code: about 30,000 characters).
 */
export function trimBash(out: BashOutput, cfg: Config, save: (full: string) => string | undefined,
                         agentLimit = Infinity, opts: TrimOptions = {}): { output: BashOutput; cutChars: number; saved?: string } | undefined {
  const b = cfg.bigOutput;
  if (b.bashChars === null || out.isImage === true) return undefined;
  const stdout = typeof out.stdout === "string" ? out.stdout : "";
  const stderr = typeof out.stderr === "string" ? out.stderr : "";
  const total = stdout.length + stderr.length;
  // above the agent's own limit, the agent already saves the output to a file and shows a preview
  if (total <= b.bashChars || total > agentLimit) return undefined;
  if (keepWhole(stdout, opts)) return undefined;

  const where = save(stderr ? `${stdout}\n\n--- stderr ---\n${stderr}` : stdout);
  const tell = (cut: number, cutLines: number, kept: number) =>
    `[... agentbudgie cut ${cut.toLocaleString("en")} characters (${cutLines.toLocaleString("en")} lines) here to save context.` +
    (kept ? ` ${kept === 1 ? "1 line" : `${kept} lines`} from that part that look like errors, warnings or diff headers are kept below.` : "") +
    (where ? ` The full output is saved at ${where}; read parts of it with the Read tool if needed.` : "") + " ...]";

  // stdout gets most of the room; stderr (usually the error) keeps its own share
  const share = stderr.length > b.bashChars / 4 ? 0.75 : 1;
  const room = Math.floor(b.bashChars * share);
  const newOut = cutMiddle(stdout, Math.floor(room * b.headShare), Math.floor(room * (1 - b.headShare)), tell, true);
  const errRoom = b.bashChars - room;
  const newErr = share < 1 ? cutMiddle(stderr, Math.floor(errRoom * 0.4), Math.floor(errRoom * 0.6), tell, true) : stderr;
  const cutChars = stdout.length - newOut.length + stderr.length - newErr.length;
  if (cutChars <= 0) return undefined;
  return { output: { ...out, stdout: newOut, stderr: newErr }, cutChars, saved: where };
}

/** A one-time note for a big output from a tool we don't trim. */
export function bigNote(tool: string, size: number): string {
  return `agentbudgie: the last ${tool} output was about ${Math.round(size / 1000)}k characters, and it stays in the ` +
    "context for every later turn. Narrower requests (a line range, a more specific pattern, fewer results) use less.";
}
