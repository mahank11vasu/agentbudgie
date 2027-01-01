// Secrets guard: keep secret files, keys and tokens out of what the agent reads, prints or commits.
//
// - before a tool call: refuse reading a secret file (.env, private keys, credential files), dumping
//   the environment, printing a secret variable, a key typed into a command, and a commit whose
//   changes hold a key;
// - after a tool call: hide known key formats, and the exact values of the secret variables in the
//   environment and the project's .env files, before the agent sees the output.
//
// Key formats are adapted from gitleaks' rules (MIT, see NOTICES.md). There is no matching on
// randomness alone: it stops on hashes, commit ids and lockfiles.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { DEFAULTS, type Config } from "../config.js";

const DEFAULT_SECRETS = DEFAULTS.secrets;

// ---------- key formats

interface KeyRule { id: string; re: RegExp; group?: number }

export const KEY_RULES: KeyRule[] = [
  { id: "private-key", re: /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----|$)/g },
  // an access key id inside a signed URL (X-Amz-Credential=) is part of a link the agent may need, not a secret
  { id: "aws-access-key", re: /(?<!X-Amz-Credential=)\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}\b/g },
  { id: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g },
  { id: "github-fine-grained-token", re: /\bgithub_pat_[A-Za-z0-9_]{82}\b/g },
  { id: "gitlab-token", re: /\bgl(?:pat|dt|ptt|rt|soat)-[A-Za-z0-9_-]{20,}\b/g },
  { id: "anthropic-key", re: /\bsk-ant-(?:api|admin|oat|ort)\d{2}-[A-Za-z0-9_-]{32,}/g },
  { id: "openai-key", re: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}|\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b/g },
  { id: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: "slack-token", re: /\bxox[baprse]-[A-Za-z0-9-]{10,}/g },
  { id: "slack-webhook", re: /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9+/_-]{20,}/g },
  { id: "stripe-key", re: /\b(?:sk|rk)_(?:live|test|prod)_[A-Za-z0-9]{20,}\b/g },
  { id: "razorpay-key-secret", re: /\brzp_(?:live|test)_[A-Za-z0-9]{14}\b/g },
  { id: "npm-token", re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { id: "pypi-token", re: /\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}/g },
  { id: "huggingface-token", re: /\bhf_[A-Za-z]{34}\b/g },
  { id: "sendgrid-key", re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g },
  { id: "twilio-key", re: /\bSK[0-9a-f]{32}\b/g },
  { id: "telegram-bot-token", re: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/g },
  { id: "digitalocean-token", re: /\bdo[opr]_v1_[a-f0-9]{64}\b/g },
  { id: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  // a password inside a connection URL: only the password is hidden (the user name can be empty: redis://:password@host)
  { id: "url-password", re: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@'"]{0,100}:([^\s@/'"]{3,200})@/g, group: 1 },
  { id: "azure-storage-key", re: /AccountKey=([A-Za-z0-9+/=]{80,100})/g, group: 1 },
  // NAME=value or "name": "value", where the name says it's a secret and the value looks like one
  { id: "secret-assignment",
    // (the name must end in the secret word: tokenAmount and minTokens are not secrets)
    // (a pagination cursor is not a credential: continuation_token, nextPageToken, sync_token)
    re: /\b[A-Za-z0-9_.-]*(?:api[_-]?key|secret[_-]?key(?:[_-]?base)?|secret|(?<!page[_-]?|continuation[_-]?|cursor[_-]?|sync[_-]?|resume[_-]?)token|passwd|password|private[_-]?key|access[_-]?key|client[_-]?secret)["']?\s*[:=]\s*["']?([A-Za-z0-9+/_\-.=~]{16,200})/gi,
    group: 1 },
];

/** A value that only looks like a secret: a placeholder, a variable or a path. */
function placeholder(v: string): boolean {
  return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(v)   // a code path: process.env.KEY, req.body.token
    || /^[A-Za-z_$][\w$]*$/.test(v) && !/\d/.test(v)              // an identifier with no digits: a variable name
    || /^(?:\$|<|%|\{)|^x{6,}|your[_-]|changeme|example|placeholder|dummy|redacted|\*{4,}/i.test(v)
    || /^[a-z]+(?:[_-][a-z]+)*$/.test(v)          // a plain word or snake-case name, not a key
    || /^[./~]/.test(v) || /^(?:true|false|null|undefined)$/i.test(v)
    || /^\d+$/.test(v) || /^(.)\1+$/.test(v);
}

// ---------- secret names and values

const SECRET_NAME = /(?:^|_)(?:API_?KEY|KEY|KEYS|TOKEN|SECRET|SECRETS|PASSWORD|PASSWD|PASS|CREDENTIALS?|PRIVATE|AUTH|DSN|SIGNING|WEBHOOK|SALT)(?:_|$)/i;
const NOT_SECRET_NAMES = new Set(["PWD", "OLDPWD", "SSH_AUTH_SOCK", "GPG_AGENT_INFO", "KEYTIMEOUT"]);

export function secretName(name: string): boolean {
  return !NOT_SECRET_NAMES.has(name.toUpperCase()) && SECRET_NAME.test(name);
}

/** NAME=value lines of a .env file. */
export function parseEnvFile(text: string): [string, string][] {
  const out: [string, string][] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    const quoted = /^(["'])(.*?)\1(?:\s+#.*)?$/.exec(v);   // "value", or "value" # comment
    if (quoted) v = quoted[2];
    else v = v.replace(/\s+#.*$/, "");
    out.push([m[1], v]);
  }
  return out;
}

// Variables a front-end build puts into the page for every visitor to read: public by design
const PUBLIC_PREFIX = /^(?:NEXT_PUBLIC|EXPO_PUBLIC|NUXT_PUBLIC|VITE|REACT_APP|GATSBY|PUBLIC|STORYBOOK)_/i;

function usableValue(v: string, strict: boolean): boolean {
  if (v.length < 8 || placeholder(v) || /\s/.test(v.trim()) && v.length < 20) return false;
  // a plain email address under an ordinary name (CONTACT_EMAIL=info@shop1.com) is not a key
  if (strict && /^[^\s@:/]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(v)) return false;
  // a value under a name that doesn't say "secret" is only hidden if it really looks like a key
  // (a link with no password in it, like redis://localhost:6379, is not a key)
  return !strict || (v.length >= 16 && /[0-9]/.test(v) && /[A-Za-z]/.test(v) && !/^[a-z][a-z0-9+.-]*:\/\/[^@\s]*$/i.test(v));
}

// A name that clearly says "secret": it ends in PASSWORD, SECRET, TOKEN, API_KEY, SECRET_KEY...
const CLEAR_SECRET_NAME = /(?:^|[_.-])(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|API_?KEY|SECRET_?KEY(?:_?BASE)?|PRIVATE_?KEY|ACCESS_?KEY|CLIENT_?SECRET)$/i;

/** A value in a .env file under a clearly secret name: hidden whatever it looks like (a passphrase of plain
 * words too), unless it is an obvious placeholder, a flag or a number. Code and output keep the looser rule. */
function usableUnderSecretName(v: string): boolean {
  return v.length >= 8
    && !/^(?:\$|<|%|\{)|^x{6,}|your[_-]|changeme|example|placeholder|dummy|redacted|\*{4,}/i.test(v)
    && !/^(?:true|false|null|undefined|none|password|passwd|secret|token|api[_-]?key|default)$/i.test(v)   // a flag, or the word the name already says
    && !/^\d+$/.test(v) && !/^(.)\1+$/.test(v);
}

/** The .env-style files a command names, as absolute paths (following cd, expanding globs), so their
 * values can be hidden in its output. Includes files named inside scripts (open('/srv/app/.env')). */
export function mentionedFiles(command: string, cwd: string | undefined, cfg: Config["secrets"] = DEFAULT_SECRETS,
                               filePath?: string): string[] {
  const out = new Set<string>();
  if (filePath && envLike(filePath, cfg)) out.add(resolve(cwd ?? "/", expandHome(filePath)));
  let dir = cwd;
  for (const seg of segments(command)) {
    const { cmd, args } = commandWord(seg.words);
    if (cmd === "cd" || cmd === "pushd") { dir = cdTo(dir, args); continue; }
    const words = [...seg.words, ...seg.inputs, ...seg.words.flatMap((w) =>
      [...w.matchAll(/["'`]([^"'`\s]*(?:\.env(?:\.[\w-]+)?|\.envrc|[\w-]+\.env))["'`]/g)].map((m) => m[1]))];
    for (const w of words) {
      const v = w.startsWith("-") && w.includes("=") ? w.slice(w.indexOf("=") + 1) : w;
      if (envLike(v, cfg)) for (const f of filesFor(v, dir)) out.add(f);
    }
  }
  return [...out].slice(0, 30);
}

/** The exact secret values to hide: from the environment, from .env files in these folders, and from
 * these files. */
export function knownValues(dirs: (string | undefined)[], env: NodeJS.ProcessEnv = process.env, files: string[] = []): Map<string, string> {
  const vals = new Map<string, string>();  // value -> where it came from (a variable name)
  for (const [k, v] of Object.entries(env)) if (v && secretName(k) && usableValue(v, false)) vals.set(v, k);
  const paths = new Set(files);
  for (const d of new Set(dirs.filter((x): x is string => !!x))) {
    try {
      for (const n of readdirSync(d).filter((n) => ENV_LIKE.test(n) && secretFile(n)).slice(0, 30)) paths.add(join(d, n));
    } catch { /* no such folder */ }
  }
  for (const p of paths) {
    let text: string;
    try { text = readFileSync(p, "utf8"); } catch { continue; }
    if (text.length > 1_000_000) continue;
    for (const [k, v] of parseEnvFile(text)) {
      // NEXT_PUBLIC_CONTACT_EMAIL ends up in the page anyway; NEXT_PUBLIC_STRIPE_SECRET_KEY still says secret
      if (PUBLIC_PREFIX.test(k) && !secretName(k.replace(PUBLIC_PREFIX, ""))) continue;
      if (CLEAR_SECRET_NAME.test(k) && secretName(k) ? usableUnderSecretName(v) : usableValue(v, !secretName(k))) vals.set(v, k);
    }
  }
  return vals;
}

// ---------- hiding secrets in output

export interface Hidden { text: string; hits: string[] }

/** Hide key formats and known values in one text. */
// in a command line, only formats with a clear prefix count: NAME=value also matches signed URLs
// (an AWS access key id alone is an id, not a secret: it's the secret key next to it that matters)
const TYPED_RULES = new Set(KEY_RULES.map((r) => r.id).filter((id) => id !== "secret-assignment" && id !== "jwt" && id !== "aws-access-key"));

export function hideInText(text: string, values: Map<string, string>, only?: Set<string>): Hidden {
  const hits: string[] = [];
  let out = text;
  // exact values first, longest first, so a value inside another is not cut in half
  for (const v of [...values.keys()].sort((a, b) => b.length - a.length)) {
    if (!out.includes(v)) continue;
    out = out.split(v).join(`[secret hidden by agentbudgie: ${values.get(v)}]`);
    hits.push(values.get(v)!);
  }
  for (const r of KEY_RULES) {
    if (only && !only.has(r.id)) continue;
    r.re.lastIndex = 0;
    out = out.replace(r.re, (all: string, ...g: unknown[]) => {
      if (all.includes("[secret hidden by agentbudgie")) return all;
      const part = r.group ? g[r.group - 1] : all;
      if (typeof part !== "string" || (r.group && placeholder(part)) || /EXAMPLE/.test(part)) return all;
      // a run of one repeated character (a key prefix followed by x's or X's) is a documented placeholder: no real key has one
      if (!r.group && r.id !== "private-key" && r.id !== "jwt" && /(.)\1{7,}/.test(part)) return all;
      hits.push(r.id);
      return r.group ? all.replace(part, `[secret hidden by agentbudgie: ${r.id}]`) : `[secret hidden by agentbudgie: ${r.id}]`;
    });
  }
  return { text: out, hits };
}

/** Hide secrets in every string of a tool's output, keeping its shape. */
export function hideInValue(v: unknown, values: Map<string, string>, hits: string[] = []): { value: unknown; hits: string[] } {
  if (typeof v === "string") {
    const h = hideInText(v, values);
    hits.push(...h.hits);
    return { value: h.text, hits };
  }
  if (Array.isArray(v)) return { value: v.map((x) => hideInValue(x, values, hits).value), hits };
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = k === "base64" ? x : hideInValue(x, values, hits).value;
    return { value: out, hits };
  }
  return { value: v, hits };
}

export function hiddenNote(hits: string[]): string {
  const names = [...new Set(hits)];
  return `agentbudgie hid ${hits.length === 1 ? "a secret" : `${hits.length} secrets`} in this output (${names.join(", ")}). ` +
    "Don't try to get the real value: use the variable by name in commands (for example $API_KEY), and ask the user if a value is really needed.";
}

// ---------- secret files

const ALLOWED_ENV = /^\.env\.(?:example|sample|template|tpl|dist|defaults|schema)$|\.example$|\.sample$|\.template$/i;

const SECRET_FILES: RegExp[] = [
  /^\.env(?:\.[^/]+)?$/i, /^[^/]+\.env$/i, /^\.envrc$/,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$/,
  /\.(?:key|p12|pfx|jks|keystore|ppk|kdbx)$/i,
  /^(?!.*(?:cert|chain|\bca\b|pub)).*\.pem$/i,
  /^\.(?:netrc|pgpass|pypirc|git-credentials)$/,
  /^(?:secrets?|credentials?)\.(?:json|ya?ml|toml)$/i,
  /^application_default_credentials\.json$/, /^service[-_]?account.*\.json$/i, /\.tfvars$/i,
];
const SECRET_PATH_ENDS = ["/.aws/credentials", "/.docker/config.json", "/.kube/config", "/.config/gh/hosts.yml"].map((p) => p.slice(1));

function globRe(glob: string): RegExp {
  const s = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]");
  return new RegExp(`(?:^|/)${s}$`, "i");
}

/** Is this path a file that holds secrets? Extra names and allowed names come from the config. */
export function secretFile(path: string, cfg?: Config["secrets"]): boolean {
  const p = path.replace(/\\/g, "/").replace(/^~(?=\/|$)/, homedir().replace(/\\/g, "/")).replace(/\/+$/, "");
  const b = basename(p);
  if (!b) return false;
  if (cfg?.allowFiles.some((g) => globRe(g).test(p))) return false;
  if (cfg?.files.some((g) => globRe(g).test(p))) return true;
  if (ALLOWED_ENV.test(b) || b.endsWith(".pub")) return false;
  if (SECRET_FILES.some((re) => re.test(b)) || /^\/proc\/[^/]+\/environ$/.test(p)) return true;
  return SECRET_PATH_ENDS.some((e) => p === e || p.endsWith(`/${e}`));
}

const SAMPLE_NAMES = [".env", ".env.local", ".envrc", "id_rsa", "id_ed25519", "server.key", "privkey.pem", ".netrc"];

/** A word that names a secret file, or a glob that could match one (cat .env*, cat .*). */
function namesSecret(word: string, cfg: Config["secrets"]): boolean {
  if (!word || word.startsWith("-") && !word.includes("=")) return false;
  const w = word.includes("=") && word.startsWith("-") ? word.slice(word.indexOf("=") + 1) : word;
  if (/[*?[]/.test(w)) {
    const dir = w.includes("/") ? w.slice(0, w.lastIndexOf("/") + 1) : "";
    const base = basename(w);
    // the shell's * never matches a dotfile, and a bare * (every file) is too broad to mean a secret
    if (!/[A-Za-z0-9]/.test(base) && !base.startsWith(".")) return false;
    const re = globRe(base.replace(/\[[^\]]*\]/g, "?"));
    return SAMPLE_NAMES.some((n) => (base.startsWith(".") || !n.startsWith(".")) && re.test(n) && secretFile(dir + n, cfg));
  }
  return secretFile(w, cfg);
}

const ENV_LIKE = /^\.env(?:\.[^/]+)?$|^[^/]+\.env$|^\.envrc$/i;

/** A .env-style file (NAME=value lines), whose values agentbudgie can read and hide; or a glob that can
 * only match such files. */
function envLike(word: string, cfg: Config["secrets"]): boolean {
  const base = basename(word);
  if (/[*?[]/.test(base)) {
    const re = globRe(base.replace(/\[[^\]]*\]/g, "?"));
    const hits = SAMPLE_NAMES.filter((n) => (base.startsWith(".") || !n.startsWith(".")) && re.test(n) && secretFile(n, cfg));
    return hits.length > 0 && hits.every((n) => ENV_LIKE.test(n));
  }
  return ENV_LIKE.test(base) && secretFile(word, cfg);
}

function expandHome(p: string): string {
  return p.replace(/^~(?=\/|$)/, homedir()).replace(/^\$HOME(?=\/|$)/, homedir()).replace(/^\$\{HOME\}(?=\/|$)/, homedir());
}

/** The folder after `cd X` (undefined: not known, e.g. cd $DIR). */
function cdTo(dir: string | undefined, args: string[]): string | undefined {
  const t = args.find((a) => !a.startsWith("-"));
  if (t === undefined) return homedir();
  const e = expandHome(t);
  if (/[$`*?]/.test(e) || e === "-") return undefined;
  return dir === undefined && !/^(?:\/|[A-Za-z]:[\\/])/.test(e) ? undefined : resolve(dir ?? "/", e);
}

/** The files a path or glob names in a folder: a glob is expanded there. */
function filesFor(word: string, dir: string | undefined): string[] {
  const w = expandHome(word);
  if (/[$`]/.test(w) || (dir === undefined && !/^(?:\/|[A-Za-z]:[\\/])/.test(w))) return [];
  const abs = resolve(dir ?? "/", w);
  if (!/[*?[]/.test(basename(abs))) return [abs];
  try {
    const re = globRe(basename(abs).replace(/\[[^\]]*\]/g, "?"));
    const parent = resolve(abs, "..");
    return readdirSync(parent).filter((n) => re.test(n)).slice(0, 30).map((n) => join(parent, n));
  } catch { return []; }
}

// ---------- reading shell commands

interface Segment { words: string[]; inputs: string[]; outputs: string[]; pipe?: boolean }  // pipe: output goes to the next

/** Split a shell command into simple commands, with words unquoted and redirects apart. Good enough
 * for checks, not a full shell: $(...) and backticks are read as words. */
export function segments(cmd: string): Segment[] {
  const out: Segment[] = [];
  let cur: Segment = { words: [], inputs: [], outputs: [] };
  let word = "";
  let inWord = false;
  let redirect: "in" | "out" | "err" | undefined;   // err: 2> file, which only takes the error output
  const heredocs: { end: string; tabs: boolean }[] = [];
  const endWord = () => {
    if (!inWord) return;
    if (redirect === "in") cur.inputs.push(word);
    else if (redirect === "out") cur.outputs.push(word);
    else if (redirect === "err") { /* only the error output goes there: the word is not an argument */ }
    else cur.words.push(word);
    word = ""; inWord = false; redirect = undefined;
  };
  const endSeg = () => {
    endWord();
    if (cur.words.length || cur.inputs.length || cur.outputs.length) out.push(cur);
    cur = { words: [], inputs: [], outputs: [] };
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "'" ) {
      const j = cmd.indexOf("'", i + 1);
      word += cmd.slice(i + 1, j < 0 ? cmd.length : j); inWord = true; i = j < 0 ? cmd.length : j;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < cmd.length && cmd[j] !== '"'; j++) { if (cmd[j] === "\\") j++; word += cmd[j] ?? ""; }
      inWord = true; i = j;
    } else if (c === "\\") { word += cmd[i + 1] ?? ""; inWord = true; i++; }
    else if (c === " " || c === "\t") endWord();
    else if (c === "\n" && heredocs.length) {
      // a heredoc's text is data, not commands: skip it up to its end line
      endSeg();
      for (const h of heredocs.splice(0)) {
        let j = i + 1;
        for (;;) {
          const nl = cmd.indexOf("\n", j);
          const line = cmd.slice(j, nl < 0 ? cmd.length : nl);
          j = nl < 0 ? cmd.length : nl + 1;
          if ((h.tabs ? line.replace(/^\t+/, "") : line) === h.end || nl < 0) break;
        }
        i = j - 1;
      }
    }
    else if (c === "\n" || c === ";" || c === "|" || c === "&" || c === "(" || c === ")" || c === "`") {
      // 2>&1 and &> are redirects, not command ends
      if (c === "&" && cmd[i - 1] === ">") continue;
      if (c === "&" && cmd[i + 1] === ">") { endWord(); redirect = "out"; i++; if (cmd[i + 1] === ">") i++; continue; }
      if (c === "|" && cmd[i + 1] !== "|" && cmd[i - 1] !== "|") cur.pipe = true;
      endSeg();
    } else if (c === "$" && cmd[i + 1] === "(") { endSeg(); i++; }
    else if (c === ">" || c === "<") {
      const fd = /^\d$/.test(word) && inWord ? word : "";
      if (fd) { word = ""; inWord = false; }
      endWord();
      if (cmd[i + 1] === "&") { i++; while (/\d|-/.test(cmd[i + 1] ?? "")) i++; continue; }  // 2>&1
      if (c === "<" && cmd[i + 1] === "<") {  // heredoc or here-string: the text is not a file
        i++;
        if (cmd[i + 1] === "<") { i++; redirect = undefined; continue; }
        const tabs = cmd[i + 1] === "-";
        if (tabs) i++;
        const m = /^\s*(['"]?)([A-Za-z0-9_.-]+)\1/.exec(cmd.slice(i + 1));
        if (m) { heredocs.push({ end: m[2], tabs }); i += m[0].length; }
        redirect = undefined; continue;
      }
      if (cmd[i + 1] === ">") i++;
      redirect = c === "<" ? "in" : fd === "2" ? "err" : "out";
    } else { word += c; inWord = true; }
  }
  endSeg();
  return out;
}

const PREFIXES = new Set(["sudo", "command", "exec", "time", "nice", "nohup", "builtin", "doas", "eval"]);
// these copy or move: only their sources are read
const COPIERS = new Set(["cp", "mv", "ln", "install", "rsync", "scp"]);
// these load a .env into a process without printing it
const LOADERS = new Set(["source", ".", "dotenv", "direnv"]);
const ENV_DUMPS = new Set(["env", "printenv"]);
const PRINTERS = new Set(["echo", "printf", "print"]);
const INTERPRETERS = /^(?:node|nodejs|deno|bun|python[0-9.]*|ruby|perl|php|irb|tsx|ts-node)$/;

function commandWord(words: string[]): { cmd: string; args: string[] } {
  let i = 0;
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || PREFIXES.has(words[i]))) {
    i++;
    if (words[i - 1] === "nice" && words[i] === "-n") i += 2;
  }
  return { cmd: words[i] ? basename(words[i]) : "", args: words.slice(i + 1) };
}

/** $NAME and ${NAME} references to secret variables in a word. */
function secretRefs(word: string): string[] {
  const out: string[] = [];
  // environment secrets are named in capitals; a lowercase $key is a loop or script variable
  for (const m of word.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) if (m[1] === m[1].toUpperCase() && secretName(m[1])) out.push(m[1]);
  return out;
}

const fileMsg = (f: string) => !ENV_LIKE.test(basename(f.replace(/^.*:/, "")))
  ? `agentbudgie: ${f} holds a key or credentials, so showing it is blocked. Tools that use it without printing it ` +
    "still work (ssh -i, a signing tool, --key-file). If its contents are really needed, ask the user."
  : envFileMsg(f);
const envFileMsg = (f: string) =>
  `agentbudgie: ${f} holds secrets, so reading it is blocked. To see which settings exist, read an example file ` +
  "(such as .env.example) or ask the user. To use a value, load the file into the command (source .env, " +
  "--env-file .env) or reference the variable ($NAME), without printing it.";

// commands that show a file's contents (or hand it to something that does)
const READERS = new Set(["cat", "tac", "head", "tail", "less", "more", "most", "bat", "batcat", "nl", "cut", "sort", "uniq",
  "diff", "sdiff", "colordiff", "comm", "paste", "join", "jq", "yq", "column", "tr", "rev", "fold", "fmt", "pr", "iconv",
  "dd", "base64", "base32", "basenc", "xxd", "od", "hexdump", "hd", "strings", "awk", "gawk", "mawk", "sed", "gsed",
  "grep", "egrep", "fgrep", "rg", "ag", "ack", "vi", "vim", "nvim", "nano", "emacs", "pbcopy", "xclip",
  "openssl", "tar", "zip", "gzip", "bzip2", "xz", "zstd", "split", "csplit", "expand", "unexpand", "look", "wc"]);
// `code FILE` and `open FILE` hand the file to a window the user sees: nothing reaches the agent, so they
// are not readers (a terminal editor like vim can print the screen to the agent's output, so it stays one)
const SENDERS = new Set(["curl", "wget", "http", "https", "xh", "nc", "ncat", "netcat", "socat"]);

/**
 * Does this simple command show or send a secret file? Commands that only use a file (a loader, a
 * signing tool given --ks=..., a script that loads .env) are let through: their output is checked
 * for secret values afterwards instead.
 */
// commands that print a file's lines unchanged: a secret value in them can be found and hidden
const VERBATIM = new Set(["cat", "tac", "head", "tail", "less", "more", "most", "bat", "batcat", "nl", "sort", "uniq",
  "grep", "egrep", "fgrep", "rg", "cut", "wc", "tee"]);

/** Does this command print lines unchanged (no byte ranges or slices that cut a value apart)? */
function verbatim(cmd: string, args: string[]): boolean {
  if ((cmd === "sed" || cmd === "gsed") && !args.some((a) => a === "-n" || /^-[a-zA-Z]*n/.test(a))) return sedScripts(args).length > 0 && sedScripts(args).every(dropsValue);
  if (!VERBATIM.has(cmd)) return false;
  if ((cmd === "head" || cmd === "tail") && args.some((a) => /^-[a-zA-Z]*c|^--bytes/.test(a))) return false;
  // grep -o prints only part of a line, which can cut a value apart
  if (/^(?:e|f)?grep$|^rg$/.test(cmd) && args.some((a) => /^-[a-zA-Z]*o/.test(a) || a === "--only-matching")) return false;
  if (cmd === "cut") return args.some((a) => /^-[a-zA-Z]*f|^--fields/.test(a)) && !args.some((a) => /^-[a-zA-Z]*[cb]|^--(?:bytes|characters)/.test(a));
  return true;
}

/** sed's scripts: the ones after -e, or else its first plain word (the rest are files). */
function sedScripts(args: string[]): string[] {
  const e = args.flatMap((a, i) => (args[i - 1] === "-e" || args[i - 1] === "--expression" ? [a] : []));
  if (e.length) return e;
  const first = args.find((a) => !a.startsWith("-"));
  return first === undefined ? [] : [first];
}

/** Group n's text in a regex: the part between its ( and matching ). Handles (..) and \(..\). */
function groupSpan(pat: string, n: number): [number, number] | undefined {
  const basic = pat.includes("\\(");
  let count = 0;
  const stack: number[] = [];
  for (let i = 0; i < pat.length; i++) {
    const esc = pat[i] === "\\";
    const ch = esc ? pat[i + 1] : pat[i];
    const isOpen = basic ? esc && ch === "(" : !esc && ch === "(";
    const isClose = basic ? esc && ch === ")" : !esc && ch === ")";
    if (isOpen) { count++; stack.push(count === n ? i : -1); }
    else if (isClose) { const st = stack.pop(); if (st !== undefined && st >= 0) return [st, i]; }
    if (esc) i++;
  }
  return undefined;
}

/** A sed s/// that, on the lines it changes, drops everything after the = (s/=.*\/=<set>/,
 * s/((KEY|TOKEN)=).*\/\1***\/): references only to groups that end by the =. */
function dropsValue(sc: string): boolean {
  const m = /^s(.)(.*?)\1(.*?)\1[gIi0-9]*$/.exec(sc);
  if (!m) return false;
  const [, , pat, repl] = m;
  const eq = /=\\?\)?(?:\.\*|\.\+|\[\^[^\]]*\]\*)/.exec(pat);
  if (!eq) return false;
  for (const r of repl.matchAll(/\\(\d)|(?<!\\)&/g)) {
    if (!r[1]) return false;  // & is the whole match, value included
    const g = groupSpan(pat, Number(r[1]));
    if (!g || g[1] > eq.index + 3) return false;
  }
  return true;
}

/** One sed s command that drops the value on any NAME=value line (nothing but "start of line" or
 * "any name" before the =, as in s/=.*\/=<set>/ or s/^([^=]*=).*\/\1***\/). */
function masksAll(sc: string): boolean {
  if (!dropsValue(sc)) return false;
  const pat = /^s(.)(.*?)\1/.exec(sc)![2];
  const before = pat.slice(0, pat.indexOf("=")).replace(/\\?\(|\^/g, "");
  return before === "" || /^(?:\[\^=\][*+]|\[[A-Za-z0-9_-]+\][*+]|\.\*)$/.test(before);
}

/** A sed script split into its commands (s/a/b/g; s/c/d/ or one per line). Undefined if any command is
 * not a plain s/// with print-nothing flags (p, w and e would print, write or run what they match). */
function sedCommands(script: string): string[] | undefined {
  const out: string[] = [];
  let i = 0;
  while (i < script.length) {
    while (i < script.length && /[\s;]/.test(script[i])) i++;
    if (i >= script.length) break;
    if (script[i] !== "s" || i + 1 >= script.length) return undefined;
    const d = script[i + 1];
    if (/[\s\\\n]/.test(d)) return undefined;
    let j = i + 2, parts = 0;
    while (j < script.length && parts < 2) {
      if (script[j] === "\\") j += 2;
      else { if (script[j] === d) parts++; j++; }
    }
    if (parts < 2) return undefined;
    while (j < script.length && /[gIi0-9]/.test(script[j])) j++;
    if (j < script.length && !/[\s;]/.test(script[j])) return undefined;
    out.push(script.slice(i, j));
    i = j;
  }
  return out.length ? out : undefined;
}

/** An s command that can't touch an =: its pattern is plain letters, digits or a class of them (s/[0-9]/9/g),
 * and it puts nothing it matched back. Run before the mask, it can't move a value out of its reach. */
function keepsEquals(sc: string): boolean {
  const m = /^s(.)(.*?)\1(.*?)\1[gIi0-9]*$/.exec(sc);
  if (!m) return false;
  return /^(?:\[[A-Za-z0-9_-]+\]|[A-Za-z0-9_]+)[*+]?$/.test(m[2]) && !/\\\d|(?<!\\)&/.test(m[3]);
}

/** An awk program that prints no value from NAME=value lines: -F= and a print of only $1, lengths,
 * counts and quoted text ({print $1}, {print $1, length($2)}), maybe after a /pattern/. */
function awkNamesOnly(args: string[]): boolean {
  const i = args.findIndex((a) => a === "-F" || a.startsWith("-F"));
  const fs = i < 0 ? undefined : args[i] === "-F" ? args[i + 1] : args[i].slice(2);
  if (fs !== "=") return false;
  const rest = args.filter((_, k) => k !== i && !(args[i] === "-F" && k === i + 1));
  if (rest.some((a) => a.startsWith("-"))) return false;   // -v, -f and the like: not a plain program
  const prog = rest[0];
  if (prog === undefined) return false;
  const item = String.raw`(?:\$1|length(?:\(\$\d+\))?|NF|NR|"[^"\\]*")`;
  return new RegExp(String.raw`^\s*(?:/(?:[^/\\]|\\.)*/\s*)?\{\s*print\s+${item}(?:\s*,\s*${item})*\s*;?\s*\}\s*$`).test(prog);
}

/** A command that leaves no value at all on NAME=value lines: a sed whose s commands include a mask
 * (commands before it can't touch the =), or an awk that prints only names. Lines without an =
 * (comments, blanks) hold no value; what is printed is still checked for keys afterwards. */
function masksValues(cmd: string, args: string[]): boolean {
  if (cmd === "awk" || cmd === "gawk" || cmd === "mawk") return awkNamesOnly(args);
  if (cmd !== "sed" && cmd !== "gsed") return false;
  if (args.some((a) => a === "-n" || /^-[a-zA-Z]*n/.test(a) || a === "-f" || /^(?:-i|--in-place)/.test(a))) return false;
  const cmds: string[] = [];
  for (const sc of sedScripts(args)) {
    const c = sedCommands(sc);
    if (!c) return false;
    cmds.push(...c);
  }
  const first = cmds.findIndex(masksAll);
  return first >= 0 && cmds.slice(0, first).every(keepsEquals);
}

/** The name a copy gets: into a folder (cp .env.local . / cp .env dir/ / cp -t dir .env), it keeps its own. */
function copyTarget(src: string, dest: string, folder: boolean, cwd?: string): string {
  let isDir = folder || /^(?:\.{1,2}|~)$/.test(dest) || /[\/]$/.test(dest);
  if (!isDir && cwd) try { isDir = statSync(resolve(cwd, expandHome(dest))).isDirectory(); } catch { /* not there yet: a file name */ }
  return isDir ? join(dest, basename(src)) : dest;
}

function fileReadBy(cmd: string, args: string[], inputs: string[], cfg: Config["secrets"], hide = false, masked = false,
                    cwd?: string): string | undefined {
  const plain = args.filter((a) => !a.startsWith("-"));
  // find only lists names, unless it runs something on what it finds
  if (cmd === "find") {
    if (!args.some((a) => /^-(?:exec|execdir|ok|okdir)$/.test(a))) return undefined;
    const run = commandWord(args.slice(args.findIndex((a) => /^-(?:exec|execdir|ok|okdir)$/.test(a)) + 1)).cmd;
    const f = READERS.has(run) ? args.find((a) => namesSecret(a, cfg)) : undefined;
    return f ? fileMsg(f) : undefined;
  }
  if (cmd === "git") {
    const sub = plain[0];
    // git show HEAD:.env names the file after the colon
    const f = args.map((a) => a.replace(/^[^:/]*:/, "")).find((a) => namesSecret(a, cfg));
    if (!f) return undefined;
    if (sub === "add") return `agentbudgie: ${f} holds secrets, so adding it to git is blocked. Add it to .gitignore instead.`;
    return sub === "show" || sub === "diff" || sub === "log" || sub === "blame" || sub === "cat-file" ? fileMsg(f) : undefined;
  }
  if (COPIERS.has(cmd)) {
    const t = args.findIndex((a) => a === "-t" || a === "--target-directory");
    const tEq = args.find((a) => a.startsWith("--target-directory="));
    const folderArg = t >= 0 ? args[t + 1] : tEq?.slice(tEq.indexOf("=") + 1);
    const files = t >= 0 ? plain.filter((a) => a !== folderArg) : plain;
    if (folderArg === undefined && files.length < 2) return undefined;
    const dest = folderArg ?? files[files.length - 1];
    const srcs = folderArg === undefined ? files.slice(0, -1) : files;
    const src = srcs.find((a) => namesSecret(a, cfg));
    // a copy to another secret file (a worktree's .env, .env.backup, or a folder where it keeps its name) stays protected
    if (!src) return undefined;
    const remote = /^[^/]*:/.test(dest) && !/^[A-Za-z]:[\\/]/.test(dest);
    if (!remote && srcs.filter((a) => namesSecret(a, cfg))
      .every((a) => namesSecret(copyTarget(a, dest, folderArg !== undefined, cwd), cfg))) return undefined;
    return remote
      ? `agentbudgie: sending ${src} to another machine is blocked: it holds secrets. Ask the user to do it.`
      : `agentbudgie: copying ${src} to a file with an ordinary name is blocked: the copy could be read freely. ` +
        "Copy it to another .env name, or ask the user.";
  }
  if (SENDERS.has(cmd)) {
    // curl -d @.env, -F f=@.env, -T .env, --upload-file .env
    // and a file fed in with a redirect: curl -d @- url < .env, nc host port < .env
    const f = args.map((a, i) => (/^-(?:T|-upload-file)$/.test(args[i - 1] ?? "") ? a : a.includes("@") ? a.slice(a.lastIndexOf("@") + 1) : ""))
      .find((a) => a && namesSecret(a, cfg)) ?? inputs.find((a) => namesSecret(a, cfg));
    return f ? `agentbudgie: sending ${f} over the network is blocked: it holds secrets. Ask the user to do it.` : undefined;
  }
  // a .env read by a command that prints it unchanged: let it run and hide its values in the output
  // ... or by a command that drops every value itself (sed -E 's/[0-9]/9/g; s/=.*/=x/' .env, awk -F= '{print $1}' .env)
  const selfMasked = masksValues(cmd, args);
  const hideable = (w: string) => (selfMasked && envLike(w, cfg)) || (hide && (masked ? /^(?:e|f)?grep$|^rg$|^cat$/.test(cmd) :
    cfg.envFiles === "hide" && !/[$`]/.test(w) && verbatim(cmd, args)) && envLike(w, cfg));
  const f = !LOADERS.has(cmd) && !INTERPRETERS.test(cmd) ? inputs.find((a) => namesSecret(a, cfg)) : undefined;
  if (f && !hideable(f)) return cfg.envFiles === "hide" && envLike(f, cfg) ? changedMsg(f) : fileMsg(f);
  if (!READERS.has(cmd)) return undefined;
  if (cmd === "wc" || cmd === "look") return undefined;  // counts and lookups show no values
  if ((cmd === "sed" || cmd === "gsed") && args.some((a) => /^(?:-i|--in-place)/.test(a))) return undefined;
  let files = plain;
  if (/^(?:e|f)?grep$|^rg$|^ag$|^ack$/.test(cmd)) {
    // grep that only answers "is it there" (-q), counts (-c) or names files (-l, -L) shows no values
    const o = args.some((a) => /^-[a-zA-Z]*o/.test(a));
    if (args.some((a) => /^-[a-zA-Z]*[qclL][a-zA-Z]*$/.test(a)) && !o) return undefined;
    // the first plain word is the pattern, not a file (unless -e or -f gives it)
    const pattern = args.some((a) => /^-[a-zA-Z]*[ef]$|^--(?:regexp|file)/.test(a)) ? undefined : plain[0];
    // grep -o '^[A-Z_]*' .env prints only names: fine, as long as the pattern can't reach past the =
    if (o && pattern !== undefined && !/=|\.[*+?{]|\\S|\[\^|\.$/.test(pattern.replace(/=\)?\$?$/, ""))) return undefined;
    if (pattern !== undefined) files = plain.slice(1);
  }
  if ((cmd === "awk" || cmd === "gawk" || cmd === "mawk" || cmd === "sed" || cmd === "gsed") && !args.some((a) => a === "-f")) files = plain.slice(1);
  if (cmd === "openssl") files = args.filter((_, i) => /^-(?:in|inkey|key)$/.test(args[i - 1] ?? ""));
  const hit = files.find((a) => namesSecret(a, cfg) && !hideable(a));
  return hit ? (cfg.envFiles === "hide" && envLike(hit, cfg) ? changedMsg(hit) : fileMsg(hit)) : undefined;
}

/** Is this segment's output only counted or tested (env | grep -c NAME, printenv | wc -l, env | grep -q X)?
 * Filters that keep lines whole may come first; the counter prints numbers, never values. */
function countsOnly(segs: Segment[], k: number): boolean {
  for (let j = k; segs[j]?.pipe && segs[j + 1]; j++) {
    const next = commandWord(segs[j + 1].words);
    if (next.cmd === "wc") return true;
    if (/^(?:e|f)?grep$|^rg$/.test(next.cmd) && !next.args.some((a) => /^-[a-zA-Z]*o/.test(a) || a === "--only-matching") &&
      next.args.some((a) => /^-[a-zA-Z]*[cqlL][a-zA-Z]*$/.test(a) || /^--(?:count|quiet|silent|files-with(?:out)?-matches)$/.test(a))) return true;
    if (!verbatim(next.cmd, next.args)) return false;
  }
  return false;
}

/** Where a segment's output goes: "unchanged" (to the agent as is, maybe through filters that keep
 * lines whole), "masked" (through a sed that drops every value) or "changed". */
function pipedSafely(segs: Segment[], k: number): "unchanged" | "masked" | "changed" {
  for (let j = k; segs[j]?.pipe && segs[j + 1]; j++) {
    const next = commandWord(segs[j + 1].words);
    if (masksValues(next.cmd, next.args)) return "masked";
    if (!verbatim(next.cmd, next.args)) return "changed";
  }
  return "unchanged";
}

// a .env read that could have been let through, but its output is changed or goes somewhere it can't be checked
const changedMsg = (f: string) =>
  `agentbudgie: ${f} holds secrets. A plain read (cat ${f}, grep NAME ${f}) is fine: agentbudgie hides the secret ` +
  "values in what it prints. This command changes or cuts the output (encoding, part of a line, a rewrite), sends it " +
  "into another command, or reads a file whose folder isn't known, so the values couldn't be found and hidden. " +
  "Use a plain read, or the variable by name ($NAME).";

/** The command without the text of heredocs with a quoted end word (<<'EOF'): that text is data, so a $(...) or
 * a backtick in it (a JS template string in a script, say) runs nothing. */
function withoutQuotedHeredocs(cmd: string): string {
  const out: string[] = [];
  let end: string | undefined;
  for (const line of cmd.split("\n")) {
    if (end !== undefined) { if (line.trim() === end) end = undefined; continue; }
    out.push(line);
    const m = /(?<!<)<<-?\s*(["'])([A-Za-z0-9_.-]+)\1/.exec(line);
    if (m) end = m[2];
  }
  return out.join("\n");
}

/** Scripts handed to a shell or an interpreter inside the command: a heredoc (bash <<'EOF' ... EOF) or a
 * -c / -e argument. A shell's script is checked like a command; an interpreter's code is checked for the
 * secret files it names. Without this, `bash -c "base64 FILE"` would pass where `base64 FILE` is refused. */
const SHELLS = /^(?:bash|sh|zsh|dash|ksh)$/;
/** Code that encodes text so hiding can't find the values in it. Parsing (split, replace, slice) and
 * sending a key to the service it's for are normal uses of a .env, so they don't count. */
const CODE_THAT_HIDES_VALUES = new RegExp([
  "base64", "b64encode", "btoa\\(", "hexlify", "\\.hex\\(", "toString\\(\\s*['\"](?:hex|base64)", "codecs\\.encode",
  "zlib", "gzip", "rot13", "\\[::-1\\]", "\\.reverse\\(", "charCodeAt", "\\bord\\(",
].join("|"), "i");
function inlineScripts(cmd: string): { shell: boolean; body: string }[] {
  const out: { shell: boolean; body: string }[] = [];
  const kind = (w: string) => { const b = basename(w); return SHELLS.test(b) ? "shell" : INTERPRETERS.test(b) ? "code" : undefined; };
  const lines = cmd.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /(?:^|[;&|(]\s*|\s)((?:\S*\/)?[\w.-]+)\b[^\n<]*?(?<!<)<<-?\s*(["']?)([A-Za-z0-9_.-]+)\2/.exec(lines[i]);
    if (!m || !kind(m[1])) continue;
    const body: string[] = [];
    let j = i + 1;
    while (j < lines.length && lines[j].trim() !== m[3]) body.push(lines[j++]);
    out.push({ shell: kind(m[1]) === "shell", body: body.join("\n") });
    i = j;
  }
  for (const m of cmd.matchAll(/(?:^|[;&|(\s])((?:\S*\/)?[\w.-]+)((?:\s+-[A-Za-z]+)*)\s+-[ce]\s+(["'])([\s\S]*?)\3/g)) {
    const k = kind(m[1]);
    if (k) out.push({ shell: k === "shell", body: m[4] });
  }
  return out;
}

/** Why a shell command is refused, or undefined to let it run. */
export function checkCommand(commandIn: string, cfg: Config["secrets"], depth = 0, cwd?: string): string | undefined {
  // NAME=$(...) keeps the output in a variable, out of the agent's sight (like loading .env): not a read.
  // Printing that variable later is caught by the output check (the values of .env files are known).
  // `export $(...)` and `eval "$(...)"` load a file into the shell the same way: they print nothing
  const command = commandIn.replace(/(\b[A-Za-z_][A-Za-z0-9_]*=["']?)\$\(([^()]*)\)/g, "$1captured")
    .replace(/\b(export|eval)(\s+)(["']?)\$\(([^()]*)\)\3/g, "$1$2captured");
  // $(...) and backticks inside double quotes run too: check what they run on its own
  if (depth < 3) {
    for (const m of withoutQuotedHeredocs(command).matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) {
      const why = checkCommand(m[1] ?? m[2], cfg, depth + 1);  // no cwd: its output feeds another command, so no hiding
      if (why) return why;
    }
  }
  if (depth < 3 && cfg.guardCommands) {
    for (const sc of inlineScripts(command)) {
      if (sc.shell) {
        const why = checkCommand(sc.body, cfg, depth + 1, cwd);
        if (why) return why;
      } else if (cfg.blockFiles) {
        // file names in code are quoted strings: process.env or os.environ are not files
        const file = [...sc.body.matchAll(/(["'`])([^"'`\n]{1,200})\1/g)].map((m) => m[2].trim())
          .find((w) => namesSecret(w, cfg));
        // printing the file as it is, or parsing it to use a value, stays fine (values are hidden in the output,
        // as with cat); encoding them would get past the hiding
        if (file && CODE_THAT_HIDES_VALUES.test(sc.body))
          return `agentbudgie: inline code that opens ${file} and encodes its contents is blocked: ` +
            "its values hold secrets and couldn't be found and hidden in what it prints. Read the file with a plain " +
            "command, which hides the values, or use the variable by name.";
      }
    }
  }
  const segs = segments(command);
  let dir = cwd;
  for (let k = 0; k < segs.length; k++) {
    const seg = segs[k];
    let { cmd, args } = commandWord(seg.words);
    if (cmd === "cd" || cmd === "pushd") { dir = cdTo(dir, args); continue; }
    // env FOO=1 cmd ...: env as a launcher, check what it runs
    if (cmd === "env" && args.some((a) => !a.startsWith("-") && !a.includes("="))) {
      const rest = args.slice(args.findIndex((a) => !a.startsWith("-") && !a.includes("=")));
      ({ cmd, args } = commandWord(rest));
    }
    if (cfg.guardCommands) {
      if (ENV_DUMPS.has(cmd) && (cmd === "env" ? !args.length || args.every((a) => a.startsWith("-")) :
        !args.length || args.some((a) => secretName(a))) && pipedSafely(segs, k) !== "masked" && !countsOnly(segs, k))
        return "agentbudgie: printing the environment is blocked: it holds secrets (keys, tokens, passwords). " +
          "Check for one variable without its value instead, for example: [ -n \"$API_KEY\" ] && echo set.";
      if ((cmd === "export" || cmd === "declare" || cmd === "typeset") && (!args.length || args.every((a) => /^-[pxr]+$/.test(a))))
        return "agentbudgie: listing exported variables is blocked: they hold secrets.";
      if (cmd === "set" && !args.length) return "agentbudgie: listing shell variables is blocked: they hold secrets.";
      if (PRINTERS.has(cmd)) {
        const refs = args.flatMap(secretRefs);
        if (refs.length) return `agentbudgie: printing $${refs[0]} is blocked: it's a secret. ` +
          `Use it in the command that needs it, or check it's set without printing it: [ -n "$${refs[0]}" ] && echo set.`;
      }
      // a script that prints the whole environment
      // (a script that loops over the environment and prints names or "(set)" is fine; what it prints is checked)
      if (INTERPRETERS.test(cmd) && seg.words.some((w) =>
        /\b(?:console\.(?:log|dir|error)|print|pprint|pp|puts|p|JSON\.stringify|json\.dumps|dict)\(\s*(?:process\.env|os\.environ|ENV(?:\.to_h)?)\s*[),]|\bSystem\.getenv\(\s*\)/.test(w)))
        return "agentbudgie: printing the whole environment is blocked: it holds secrets. Read one variable by name instead.";
      // a key typed into the command line ends up in shell history, process lists and logs
      for (const w of seg.words) {
        const h = hideInText(w, new Map(), TYPED_RULES);
        if (h.hits.length) return `agentbudgie: this command has a secret written into it (${h.hits[0]}). ` +
          "Put it in an environment variable or a .env file the user controls, and reference the variable ($NAME) instead.";
      }
    }
    if (!cfg.blockFiles) continue;
    // hiding works only if the output reaches the agent unchanged: every command it's piped into
    // must print lines unchanged too
    // ... unless a command it's piped into drops every value (sed 's/=.*/=<set>/'): then nothing is shown
    const piped = pipedSafely(segs, k);
    // sed 's/a/b/' .env.local > .env: the output goes into another secret file, not to the agent
    if (READERS.has(cmd) && seg.outputs.length && !seg.pipe && seg.outputs.every((o) => namesSecret(o, cfg))) continue;
    const masked = piped === "masked";
    const f = fileReadBy(cmd, args, seg.inputs, cfg, masked || (depth === 0 && piped === "unchanged" && dir !== undefined), masked, dir);
    if (f) return f;
  }
  return undefined;
}

// ---------- commits

function git(cwd: string, args: string[]): string | undefined {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 4000, maxBuffer: 32 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : undefined;
}

/** The added lines of a diff. */
function addedLines(diff: string): string {
  return diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1)).join("\n");
}

/** The text of new, untracked files git would add under these paths (capped). */
function untrackedText(dir: string, paths: string[]): { names: string[]; text: string } {
  const list = git(dir, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...(paths.length ? paths : ["."])]);
  const names = (list ?? "").split("\0").filter(Boolean).slice(0, 300);
  let text = "";
  for (const n of names) {
    if (text.length > 4_000_000) break;
    try {
      const t = readFileSync(join(dir, n), "utf8");
      if (t.length < 1_000_000 && !t.includes("\0")) text += `${t}\n`;
    } catch { /* a folder or unreadable */ }
  }
  return { names, text };
}

const COMMIT_VALUE_FLAGS = new Set(["-m", "--message", "-F", "--file", "-C", "-c", "--reuse-message", "--reedit-message",
  "--author", "--date", "--fixup", "--squash", "-t", "--template", "--cleanup", "--trailer"]);

/** Why a git commit or push is refused: a secret file or a key in what it would record or send.
 * Files a `git add` earlier in the same command will stage count too. */
export function checkCommit(command: string, cwd: string | undefined, values: Map<string, string>,
                            cfg: Config["secrets"]): string | undefined {
  if (!cfg.guardCommits || !cwd) return undefined;
  let dir: string | undefined = cwd;
  const adds: { dir: string; paths: string[] }[] = [];
  for (const seg of segments(command)) {
    const { cmd, args } = commandWord(seg.words);
    if (cmd === "cd" || cmd === "pushd") { dir = cdTo(dir, args); continue; }
    if (cmd !== "git" || dir === undefined) continue;
    let gdir = dir;
    let i = 0;
    for (; i < args.length && args[i].startsWith("-"); i++) if (args[i] === "-C" && args[i + 1]) gdir = resolve(dir, args[++i]);
    const sub = args[i];
    const rest = args.slice(i + 1);
    if (sub === "add") {
      const all = rest.some((a) => /^-(?:A|-all|u|-update)$/.test(a));
      const paths = rest.filter((a) => !a.startsWith("-"));
      adds.push({ dir: gdir, paths: all || paths.includes(".") ? [] : paths });
      continue;
    }
    let names: string[] = [];
    let added = "";
    if (sub === "commit") {
      const all = rest.some((a) => a === "--all" || /^-[a-zA-Z]*a[a-zA-Z]*$/.test(a));
      // git commit <paths> commits those files as they are now
      const named = rest.filter((a, k) => !a.startsWith("-") && !COMMIT_VALUE_FLAGS.has(rest[k - 1] ?? ""));
      const ranges: string[][] = [[all ? "HEAD" : "--cached"]];
      if (named.length) ranges.push(["HEAD", "--", ...named]);
      for (const a of adds.filter((x) => x.dir === gdir)) ranges.push(a.paths.length ? ["HEAD", "--", ...a.paths] : ["HEAD"]);
      for (const r of ranges) {
        names.push(...(git(gdir, ["diff", "--name-only", ...r]) ?? "").split("\n"));
        added += addedLines(git(gdir, ["diff", "--no-color", "--no-ext-diff", "-U0", ...r]) ?? "") + "\n";
      }
      for (const a of adds.filter((x) => x.dir === gdir)) {
        const u = untrackedText(gdir, a.paths);
        names.push(...u.names);
        added += u.text;
      }
    } else if (sub === "push") {
      // what the push would send: commits not yet on the upstream branch (no upstream: not checked)
      if (git(gdir, ["rev-parse", "--abbrev-ref", "@{u}"]) === undefined) continue;
      names = (git(gdir, ["diff", "--name-only", "@{u}...HEAD"]) ?? "").split("\n");
      added = addedLines(git(gdir, ["diff", "--no-color", "--no-ext-diff", "-U0", "@{u}...HEAD"]) ?? "");
    } else continue;
    const f = names.find((x) => x && secretFile(x, cfg));
    if (f) return `agentbudgie: this ${sub} includes ${f}, which holds secrets. Unstage it (git rm --cached ${f}), ` +
      "add it to .gitignore, and ask the user before going on.";
    const h = hideInText(added, values);
    if (h.hits.length) return `agentbudgie: this ${sub} would record a secret (${[...new Set(h.hits)].join(", ")}). ` +
      "Move it to an environment variable or an ignored .env file, and ask the user before going on: once pushed, a key must be replaced.";
  }
  return undefined;
}

// ---------- one check per tool call

const FILE_TOOLS = new Set(["Read", "Edit", "MultiEdit", "NotebookRead", "NotebookEdit"]);

/** Why this tool call is refused for secrets, or undefined. Throws only on a bug (the engine then refuses). */
export function checkCall(tool: string, input: unknown, cwd: string | undefined, values: () => Map<string, string>,
                          cfg: Config["secrets"]): string | undefined {
  if (!cfg.enabled || !input || typeof input !== "object") return undefined;
  const i = input as Record<string, unknown>;
  if (tool === "Bash" && typeof i.command === "string") {
    return checkCommand(i.command, cfg, 0, typeof i.cwd === "string" ? i.cwd : cwd) ?? (/\bgit\b/.test(i.command) ? checkCommit(i.command, typeof i.cwd === "string" ? i.cwd : cwd, values(), cfg) : undefined);
  }
  if (!cfg.blockFiles) return undefined;
  const paths = [i.file_path, i.notebook_path, ...(Array.isArray(i.file_paths) ? i.file_paths : [])];
  if (FILE_TOOLS.has(tool)) {
    // reading a .env is like cat .env: let through, with its values hidden in the output
    const hide = (p: string) => (tool === "Read" || tool === "NotebookRead") && cfg.envFiles === "hide" && envLike(p, cfg);
    const f = paths.find((p): p is string => typeof p === "string" && secretFile(p, cfg) && !hide(p));
    if (f) return fileMsg(basename(f));
  }
  // Grep shows the lines it finds; Glob only lists names, so it's not checked
  if (tool === "Grep") {
    for (const p of [i.path, i.glob].filter((x): x is string => typeof x === "string")) {
      if (namesSecret(p, cfg)) return fileMsg(basename(p));
    }
  }
  return undefined;
}
