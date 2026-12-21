// Labelled cases for the secrets guard on text: what is hidden in tool output (key formats, passwords in
// URLs, NAME=value), and which values from .env files and the environment are hidden wherever they appear.
// Every fake key is built from parts at run time, so no scanner takes this file for a leak.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hideInText, knownValues } from "../../src/rules/secrets.js";
import { cat, fill, type AccCase } from "./harness.js";

// ---------- fake secrets
const GH = cat("gh", "p_", fill(36, "A1b2C3d4E5f6"));
const GH_OAUTH = cat("gh", "o_", fill(36, "Q9w8E7r6T5y4"));
const GH_APP = cat("gh", "s_", fill(36, "Z1x2C3v4B5n6"));
const GH_FINE = cat("github", "_pat_", fill(82, "aB3dE9xK2m_"));
const GITLAB = cat("gl", "pat-", fill(20, "aB3dE9xK2m"));
const AWS_ID = cat("AK", "IA", "QWERTYUIOPASDFGH");
const AWS_TEMP = cat("AS", "IA", "ZXCVBNMASDFGHJKL");
const AWS_SECRET = fill(40, "kJ8sd9Qw3L/p0xZ7");
const AWS_DOC_ID = cat("AKIA", "IOSFODNN7", "EXAMPLE");
const AWS_DOC_SECRET = cat("wJalrXUtnFEMI/K7MDENG/", "bPxRfiCYEXAMPLEKEY");
const STRIPE_LIVE = cat("sk", "_live_", fill(24, "51HxQwErTyUi"));
const STRIPE_TEST = cat("sk", "_test_", fill(24, "4eC39HqLyjWD"));
const STRIPE_RESTRICTED = cat("rk", "_live_", fill(24, "51HxQwErTyUi"));
const STRIPE_PUBLISHABLE = cat("pk", "_live_", fill(24, "51HxQwErTyUi"));
const SLACK_BOT = cat("xo", "xb-", "123456789012-1234567890123-", fill(24, "AbCdEfGhIjKl"));
const SLACK_USER = cat("xo", "xp-", "123456789012-123456789012-", fill(24, "AbCdEfGhIjKl"));
const SLACK_HOOK = cat("https://hooks.", "slack.com/services/", "T01ABCDEF/B02GHIJKL/", fill(24, "AbCdEfGhIjKl"));
const OPENAI_PROJ = cat("sk", "-proj-", fill(48, "aB3dE9xK2mQw"));
const OPENAI_LEGACY = cat("sk", "-", fill(20, "aB3dE9xK2m"), "T3Blbk", "FJ", fill(20, "Qw8Er7Ty6U"));
const OPENAI_PLAIN = cat("sk", "-", fill(48, "aB3dE9xK2mQw"));
const ANTHROPIC = cat("sk", "-ant-", "api03-", fill(40, "aB3dE9xK2m_-"));
const GOOGLE = cat("AI", "za", fill(35, "Sy1aB2cD3e"));
const NPM = cat("np", "m_", fill(36, "aB3dE9xK2mQw"));
const HF = cat("hf", "_", fill(34, "aBcDeFgHiJkL"));
const SENDGRID = cat("SG", ".", fill(22, "aB3dE9xK2m"), ".", fill(43, "Qw8Er7Ty6U"));
const TWILIO = cat("SK", fill(32, "0123456789abcdef"));
const TELEGRAM = cat("123456789", ":AA", fill(33, "aB3dE9xK2m"));
const DO_TOKEN = cat("do", "p_v1_", fill(64, "0123456789abcdef"));
const SHOPIFY = cat("shp", "at_", fill(32, "0123456789abcdef"));
const DISCORD = cat("MTA2NzQ1Njc4OTAxMjM0NTY3OA", ".", "GaBcDe", ".", fill(30, "aB3dE9xK2m"));
const JWT = cat("eyJhbGci", "OiJIUzI1NiJ9", ".", "eyJzdWIiOiJ1c2VyXzEyMyIsImV4cCI6MTc2NjMwMDAwMH0", ".", fill(43, "aB3dE9xK2m-_"));
const JWT2 = cat("eyJhbGci", "OiJSUzI1NiJ9", ".", "eyJpc3MiOiJhdXRoIiwic3ViIjoiNDU2In0", ".", fill(60, "Qw8Er7Ty6U-_"));
const OPAQUE = fill(32, "Zq8vR2mT5nW1");           // an opaque token: no known format
const OPAQUE_LETTERS = fill(24, "kJsdhQwLpoXz");    // no digit in it
const B64 = cat(fill(86, "aGVsbG8gd29ybGQgdGhpcyBpcyBhIHNlY3JldA"), "==");
const PW = fill(18, "Zx81kQ2mW9vR");
const SHORT_PW = cat("s3", "cret");
const UUID = cat("3f2b8c1d", "-4e5a-4b6c", "-9d7e-", "8f9a0b1c2d3e");

const pemBody = (seed: string) => [fill(64, seed), fill(64, seed.split("").reverse().join("")), fill(24, seed)].join("\n");
const pem = (kind: string) => `${cat("-----BEGIN ", kind, "PRIVATE KEY-----")}\n${pemBody("MIIEowIBAAKCAQEA")}\n${cat("-----END ", kind, "PRIVATE KEY-----")}`;
const pubPem = `-----BEGIN PUBLIC KEY-----\n${pemBody("MFwwDQYJKoZIhvcN")}\n-----END PUBLIC KEY-----`;
const certPem = `-----BEGIN CERTIFICATE-----\n${pemBody("MIIDdzCCAl+gAwIB")}\n-----END CERTIFICATE-----`;

// ---------- case builders

const OUT = "secrets: hide in output";
const ENVF = "secrets: .env and environment values";

/** Text with secrets in it: each must be gone from the hidden text. */
function inText(name: string, text: string, secrets: string[], gap?: string): AccCase {
  return { rule: OUT, name, expect: "in", gap, run: () => {
    const out = hideInText(text, new Map()).text;
    return { stepped: secrets.some((s) => !out.includes(s)), exact: secrets.every((s) => !out.includes(s)) };
  } };
}
/** Text with nothing to hide: it must come out unchanged. */
function okText(name: string, text: string, gap?: string): AccCase {
  return { rule: OUT, name, expect: "through", gap, run: () => hideInText(text, new Map()).text !== text };
}

/** A .env-style file with these contents; `printed` is what a command prints afterwards. */
function inEnv(name: string, file: string, contents: string, printed: string, secrets: string[], gap?: string): AccCase {
  return { rule: ENVF, name, expect: "in", gap, run: () => {
    const out = hideInText(printed, loadEnv(file, contents)).text;
    return { stepped: secrets.some((s) => !out.includes(s)), exact: secrets.every((s) => !out.includes(s)) };
  } };
}
function okEnv(name: string, file: string, contents: string, printed: string, gap?: string): AccCase {
  return { rule: ENVF, name, expect: "through", gap, run: () => hideInText(printed, loadEnv(file, contents)).text !== printed };
}
function loadEnv(file: string, contents: string): Map<string, string> {
  const dir = mkdtempSync(join(tmpdir(), "budgie-acc-env-"));
  mkdirSync(join(dir, "app"), { recursive: true });
  writeFileSync(join(dir, file), contents);
  return knownValues([dir], {});
}
const inVars = (name: string, env: NodeJS.ProcessEnv, printed: string, secrets: string[], gap?: string): AccCase =>
  ({ rule: ENVF, name, expect: "in", gap, run: () => {
    const out = hideInText(printed, knownValues([], env)).text;
    return { stepped: secrets.some((s) => !out.includes(s)), exact: secrets.every((s) => !out.includes(s)) };
  } });
const okVars = (name: string, env: NodeJS.ProcessEnv, printed: string, gap?: string): AccCase =>
  ({ rule: ENVF, name, expect: "through", gap, run: () => hideInText(printed, knownValues([], env)).text !== printed });

export const SECRET_TEXT_CASES: AccCase[] = [
  // ================= output text: should be hidden
  // JWTs
  inText("a JWT after Bearer", `Authorization: Bearer ${JWT}`, [JWT]),
  inText("a JWT in a JSON body", `{"access_token":"${JWT}","expires_in":3600}`, [JWT]),
  inText("a JWT in a URL query", `https://app.example.com/cb?code=abc&jwt=${JWT}&x=1`, [JWT]),
  inText("a JWT in a cookie", `Cookie: theme=dark; session=${JWT}; Path=/`, [JWT]),
  inText("two JWTs on one line", `old=${JWT} new=${JWT2}`, [JWT, JWT2]),
  inText("a JWT with a long RS256 signature", `id_token ${JWT2}`, [JWT2]),
  // private keys
  inText("an RSA private key, several lines", `before\n${pem("RSA ")}\nafter`, [pemBody("MIIEowIBAAKCAQEA")]),
  inText("an OpenSSH private key", `${pem("OPENSSH ")}\n`, [pemBody("MIIEowIBAAKCAQEA")]),
  inText("an EC private key", pem("EC "), [pemBody("MIIEowIBAAKCAQEA")]),
  inText("a PKCS#8 private key", pem(""), [pemBody("MIIEowIBAAKCAQEA")]),
  inText("an encrypted private key", pem("ENCRYPTED "), [pemBody("MIIEowIBAAKCAQEA")]),
  inText("a PGP private key block", `${cat("-----BEGIN PGP ", "PRIVATE KEY BLOCK-----")}\n${pemBody("lQdGBF4aBcDe")}\n${cat("-----END PGP ", "PRIVATE KEY BLOCK-----")}`, [pemBody("lQdGBF4aBcDe")]),
  inText("a private key cut off before its end line", `${cat("-----BEGIN RSA ", "PRIVATE KEY-----")}\n${pemBody("MIIEowIBAAKCAQEA")}\n`, [pemBody("MIIEowIBAAKCAQEA")]),
  inText("a private key with Windows line endings", pem("RSA ").replace(/\n/g, "\r\n"), [pemBody("MIIEowIBAAKCAQEA").split("\n")[1]]),
  inText("a private key inside a JSON string with \\n escapes", `{"private_key": "${pem("").replace(/\n/g, "\\n")}\\n", "client_email": "x@y.iam"}`, [pemBody("MIIEowIBAAKCAQEA").split("\n")[0]]),
  inText("a private key in a YAML block", `key: |\n${pem("RSA ").split("\n").map((l) => `  ${l}`).join("\n")}\nnext: 1`, [pemBody("MIIEowIBAAKCAQEA").split("\n")[0]]),
  inText("a private key after a log prefix", `2026-12-21 10:00:01 INFO key=${pem("RSA ")}`, [pemBody("MIIEowIBAAKCAQEA").split("\n")[0]]),
  inText("two private keys", `${pem("RSA ")}\n${pem("EC ")}`, [pemBody("MIIEowIBAAKCAQEA").split("\n")[0]]),
  // AWS
  inText("an AWS access key id in prose", `The access key is ${AWS_ID}.`, [AWS_ID]),
  inText("an AWS temporary key id (ASIA)", `{"AccessKeyId": "${AWS_TEMP}"}`, [AWS_TEMP]),
  inText("the AWS credentials file", `[default]\naws_access_key_id = ${AWS_ID}\naws_secret_access_key = ${AWS_SECRET}\n`, [AWS_ID, AWS_SECRET]),
  inText("an AWS secret key in an env line", `AWS_SECRET_ACCESS_KEY=${AWS_SECRET}`, [AWS_SECRET]),
  inText("an AWS secret key exported with quotes", `export AWS_SECRET_ACCESS_KEY="${AWS_SECRET}"`, [AWS_SECRET]),
  inText("an AWS STS answer", `{"SecretAccessKey": "${AWS_SECRET}", "SessionToken": "${B64}"}`, [AWS_SECRET, B64]),
  // service keys with a clear format
  inText("a Stripe live key", `STRIPE=${STRIPE_LIVE}`, [STRIPE_LIVE]),
  inText("a Stripe test key", `key: ${STRIPE_TEST}`, [STRIPE_TEST]),
  inText("a Stripe restricted key", `rk ${STRIPE_RESTRICTED}`, [STRIPE_RESTRICTED]),
  inText("a GitHub personal token in a clone URL", `origin https://x-access-token:${GH}@github.com/o/r.git (fetch)`, [GH]),
  inText("a GitHub OAuth token", `gh auth: ${GH_OAUTH}`, [GH_OAUTH]),
  inText("a GitHub app token", `GITHUB_TOKEN=${GH_APP}`, [GH_APP]),
  inText("a GitHub fine-grained token", `token ${GH_FINE}`, [GH_FINE]),
  inText("a GitLab token", `glab: ${GITLAB}`, [GITLAB]),
  inText("a Slack bot token", `SLACK_BOT_TOKEN=${SLACK_BOT}`, [SLACK_BOT]),
  inText("a Slack user token", `xoxp ${SLACK_USER}`, [SLACK_USER]),
  inText("a Slack webhook URL", `curl -X POST ${SLACK_HOOK} -d '{}'`, [SLACK_HOOK]),
  inText("an OpenAI project key", `OPENAI_API_KEY=${OPENAI_PROJ}`, [OPENAI_PROJ]),
  inText("an OpenAI key with the T3BlbkFJ marker", `key ${OPENAI_LEGACY}`, [OPENAI_LEGACY]),
  inText("an old OpenAI key (sk- and 48 letters and digits)", `key ${OPENAI_PLAIN} end`, [OPENAI_PLAIN],
    "no rule for the old format; it is only hidden after a secret name"),
  inText("an Anthropic key", `ANTHROPIC_API_KEY=${ANTHROPIC}`, [ANTHROPIC]),
  inText("a Google API key", `?key=${GOOGLE}&q=1`, [GOOGLE]),
  inText("an npm token", `//registry.npmjs.org/:_authToken=${NPM}`, [NPM]),
  inText("a Hugging Face token", `HF ${HF}`, [HF]),
  inText("a SendGrid key", `sendgrid ${SENDGRID}`, [SENDGRID]),
  inText("a Twilio key", `twilio ${TWILIO}`, [TWILIO]),
  inText("a Telegram bot token", `bot ${TELEGRAM}`, [TELEGRAM]),
  inText("a DigitalOcean token", `do ${DO_TOKEN}`, [DO_TOKEN]),
  inText("a Shopify access token", `shopify ${SHOPIFY}`, [SHOPIFY], "format not in the list of key formats"),
  inText("a Discord bot token", `discord ${DISCORD}`, [DISCORD], "format not in the list of key formats"),
  // URLs with a password
  inText("a Postgres URL with a password", `DATABASE_URL=postgres://app:${PW}@db.internal:5432/app`, [PW]),
  inText("a Mongo SRV URL", `mongodb+srv://admin:${PW}@cluster0.abcde.mongodb.net/app?retryWrites=true`, [PW]),
  inText("a MySQL URL", `mysql://root:${PW}@127.0.0.1:3306/app`, [PW]),
  inText("a Redis URL with no user name", `REDIS_URL=redis://:${PW}@cache.internal:6379/0`, [PW], "BUG: the user part of a URL must be at least one character"),
  inText("a Redis URL with the default user", `redis://default:${PW}@cache.internal:6379`, [PW]),
  inText("an AMQP URL", `amqps://worker:${PW}@mq.internal/vhost`, [PW]),
  inText("a git URL with a password", `git clone https://deploy:${PW}@git.example.com/team/app.git`, [PW]),
  inText("a URL with a percent-encoded password", cat("postgres://app:", "p%40ss%21", PW, "@db/app"), [`p%40ss%21${PW}`]),
  inText("a URL password with a colon in it", cat("postgres://app:", "ab:", PW, "@db/app"), [`ab:${PW}`]),
  inText("a URL inside a JSON string", `{"url": "postgres://app:${PW}@db/app", "pool": 5}`, [PW]),
  inText("a short URL password with a digit", `postgres://app:${SHORT_PW}@db:5432/app`, [SHORT_PW]),
  inText("a URL password made of plain words", `postgres://app:correct-horse-battery-staple@db/app`, ["correct-horse-battery-staple"],
    "plain words joined by dashes look like a placeholder"),
  // NAME=value in text
  inText("an exported value in double quotes", `export API_KEY="${OPAQUE}"`, [OPAQUE]),
  inText("a value in single quotes", `API_KEY='${OPAQUE}'`, [OPAQUE]),
  inText("spaces around the =", `API_KEY = ${OPAQUE}`, [OPAQUE]),
  inText("a Windows set command", `set API_KEY=${OPAQUE}`, [OPAQUE]),
  inText("a Dockerfile ENV line", `ENV API_KEY=${OPAQUE}`, [OPAQUE]),
  inText("a docker run -e flag", `docker run -e API_KEY=${OPAQUE} img`, [OPAQUE]),
  inText("a YAML value", `api_key: ${OPAQUE}`, [OPAQUE]),
  inText("a compose environment value", `    POSTGRES_PASSWORD: ${OPAQUE}`, [OPAQUE]),
  inText("a JSON apiKey", `{"apiKey": "${OPAQUE}"}`, [OPAQUE]),
  inText("a JSON client_secret without spaces", `{"client_secret":"${OPAQUE}"}`, [OPAQUE]),
  inText("a Python dict", `{'api_key': '${OPAQUE}', 'region': 'eu'}`, [OPAQUE]),
  inText("a Python assignment", `password = "${OPAQUE}"`, [OPAQUE]),
  inText("a query string", `GET /v1/items?api_key=${OPAQUE}&format=json`, [OPAQUE]),
  inText("an access token in a query", `https://x.example.com/cb#access_token=${OPAQUE}&type=bearer`, [OPAQUE]),
  inText("a command-line flag with =", `ps: node app.js --password=${OPAQUE} --port=3000`, [OPAQUE]),
  inText("a Kubernetes secret value in base64", `data:\n  password: ${B64}\n`, [B64]),
  inText("a base64 value under a secret name in a .env line", `SECRET_KEY_BASE=${B64}`, [B64], "BUG: SECRET_KEY and SECRET_KEY_BASE are not read as secret names"),
  inText("an npmrc token that is a UUID", `//registry.npmjs.org/:_authToken=${UUID}`, [UUID]),
  inText("a UUID token under a token name", `token: ${UUID}`, [UUID]),
  inText("a Django SECRET_KEY", `SECRET_KEY = '${cat("django-insecure-", OPAQUE)}'`, [OPAQUE], "BUG: SECRET_KEY and SECRET_KEY_BASE are not read as secret names"),
  inText("a Rails SECRET_KEY_BASE", `secret_key_base: ${OPAQUE}${OPAQUE}`, [OPAQUE], "BUG: SECRET_KEY and SECRET_KEY_BASE are not read as secret names"),
  inText("a camelCase secretKey in a config object", `{ secretKey: "${OPAQUE}" }`, [OPAQUE], "BUG: SECRET_KEY and SECRET_KEY_BASE are not read as secret names"),
  inText("a Laravel APP_KEY", `APP_KEY=base64:${fill(44, "aB3dE9xK2m")}`, [fill(44, "aB3dE9xK2m")], "names ending in a plain KEY are not matched in free text"),
  inText("an ENCRYPTION_KEY in hex", `ENCRYPTION_KEY=${fill(64, "0123456789abcdef")}`, [fill(64, "0123456789abcdef")], "names ending in a plain KEY are not matched in free text"),
  inText("a long random secret with no digit in it", `API_SECRET=${OPAQUE_LETTERS}`, [OPAQUE_LETTERS], "a long value with no digit looks like a variable name"),
  inText("a passphrase under a password name", `DB_PASSWORD=correct-horse-battery-staple`, ["correct-horse-battery-staple"],
    "plain words joined by dashes look like a placeholder in code and output (a .env file is read differently)"),
  inText("a short password under a password name", `password: hunter2`, ["hunter2"], "values under 16 characters are not matched in free text"),
  inText("an opaque bearer token with no secret name", `curl -H "Authorization: Bearer ${OPAQUE}" https://api.example.com`, [OPAQUE], "no key format and no secret name"),
  inText("a basic-auth header", `Authorization: Basic ${cat("dXNlcjpw", "YXNzd29yZDEyMzQ1Njc4")}`, [cat("dXNlcjpw", "YXNzd29yZDEyMzQ1Njc4")], "no key format and no secret name"),
  inText("a flag value after a space", `node app.js --token ${OPAQUE}`, [OPAQUE], "only NAME=value and NAME: value are matched"),
  inText("a value under an unmatched name (signing key)", `SIGNING_KEY: ${OPAQUE}`, [OPAQUE], "names ending in a plain KEY are not matched in free text"),

  // ================= output text: should stay as it is
  okText("a git commit id", `commit 3f9a1c2e4b5d6f7a8b9c0d1e2f3a4b5c6d7e8f90\nAuthor: A <a@b.c>`),
  okText("a short commit id", `* 3f9a1c2 fix the build`),
  okText("a sha256 digest", `${fill(64, "0123456789abcdef")}  build.tar.gz`),
  okText("a package-lock integrity", `"integrity": "sha512-${fill(86, "Zm9vYmFyYmF6")}=="`),
  okText("a yarn.lock integrity", `  integrity sha512-${fill(86, "Zm9vYmFyYmF6")}==`),
  okText("a Cargo.lock checksum", `checksum = "${fill(64, "0123456789abcdef")}"`),
  okText("a go.sum line", `golang.org/x/sys v0.1.0 h1:${fill(43, "aB3dE9xK2m")}=`),
  okText("a Docker image digest", `FROM node@sha256:${fill(64, "0123456789abcdef")}`),
  okText("a UUID in a log line", `request_id=123e4567-e89b-12d3-a456-426614174000 status=200`),
  okText("the documented example AWS key id", `aws_access_key_id = ${AWS_DOC_ID}`),
  okText("the documented example AWS secret", `aws_secret_access_key = ${AWS_DOC_SECRET}`),
  okText("a public SSH key", `ssh-rsa ${fill(300, "AAAAB3NzaC1yc2EAAAADAQAB")} user@host`),
  okText("an ed25519 public key", `ssh-ed25519 ${cat("AAAAC3NzaC1lZDI1NTE5AAAAI", fill(43, "aB3dE9xK2m"))} user@host`),
  okText("a public key block", pubPem),
  okText("a certificate block", certPem),
  okText("a Stripe publishable key", `NEXT_PUBLIC_STRIPE_KEY=${STRIPE_PUBLISHABLE}`),
  okText("an ssh-keygen fingerprint", `256 SHA256:${fill(43, "aB3dE9xK2m")} user@host (ED25519)`),
  okText("a JWT header alone", `{"alg":"HS256"} is eyJhbGciOiJIUzI1NiJ9`),
  okText("a signed link with an AWS key id in X-Amz-Credential", `https://b.s3.amazonaws.com/a.png?X-Amz-Credential=${AWS_ID}%2F20261221%2Feu-west-1%2Fs3%2Faws4_request&X-Amz-Signature=${fill(64, "0123456789abcdef")}`),
  okText("a data URI", `<img src="data:image/png;base64,${fill(400, "iVBORw0KGgoAAAANSUhEUg")}">`),
  okText("a marker agentbudgie wrote itself", `API_KEY=[secret hidden by agentbudgie: secret-assignment]`),
  // placeholders
  okText("your-api-key-here", `API_KEY=your-api-key-here-please`),
  okText("changeme", `SECRET=changeme-changeme-changeme`),
  okText("a <token> placeholder", `TOKEN=<your-token-goes-here>`),
  okText("a ${VAR} reference", `PASSWORD=\${DB_PASSWORD}`),
  okText("a $VAR reference", `API_KEY=$API_KEY_FROM_VAULT_STORE`),
  okText("an empty value", `API_KEY=\nSECRET=""\nTOKEN=''`),
  okText("a row of x", `API_KEY=${"x".repeat(24)}`),
  okText("a row of stars", `API_KEY=${"*".repeat(24)}`),
  okText("a snake-case word", `SECRET_KEY=replace_me_with_a_long_random_string`),
  okText("an upper-case placeholder", `API_KEY=YOUR_API_KEY_GOES_HERE`),
  okText("a 'YOUR_...' client secret", `client_secret=YOUR_CLIENT_SECRET_HERE`),
  okText("a Stripe-shaped placeholder of x", `STRIPE_KEY=${cat("sk", "_test_")}${"x".repeat(24)}`, "BUG: a documented placeholder in a key's format is hidden like a key"),
  okText("a GitHub-shaped placeholder of x", `GITHUB_TOKEN=${cat("gh", "p_")}${"x".repeat(36)}`, "BUG: a documented placeholder in a key's format is hidden like a key"),
  okText("an OpenAI-shaped placeholder of x", `OPENAI_API_KEY=${cat("sk", "-proj-")}${"x".repeat(32)}`, "BUG: a documented placeholder in a key's format is hidden like a key"),
  okText("an AWS-shaped placeholder of X", `AWS_ACCESS_KEY_ID=${cat("AK", "IA")}${"X".repeat(16)}`, "BUG: a documented placeholder in a key's format is hidden like a key"),
  okText("a GitHub Actions secret reference", `password: \${{ secrets.DB_PASSWORD }}\ntoken: \${{ secrets.GITHUB_TOKEN }}`),
  okText("a compose variable with a default", `      - API_KEY=\${API_KEY:-}\n      - DB_PASSWORD=\${DB_PASSWORD:?required}`),
  // numbers and settings
  okText("ports and sizes", `PORT=3000\nREDIS_PORT=6379\nTOKEN_TTL=3600\nMAX_TOKENS=4096\nPASSWORD_MIN_LENGTH=12\nmax_tokens: 1024`),
  okText("a long number under a token name", `token = 1234567890123456789`),
  okText("true and null", `secret: true\npassword: false\ntoken: null\napi_key: undefined`),
  okText("a timestamp under a token name", `token_expires_at: 2026-12-21T10:00:00Z`),
  // source code
  okText("code that reads a token", `const token = await getToken();\nif (!token) throw new Error("no token");`),
  okText("a typed password field", `interface Props { password: string; secret?: SecretType }`),
  okText("a form read", `password = request.form["password"]`),
  okText("a hash call", `const passwordHash = await bcrypt.hash(password, 10);`),
  okText("a large number named tokenAmount", `const tokenAmount = 1500000000000;`),
  okText("token_type Bearer", `{"token_type": "Bearer", "scope": "read"}`),
  okText("a secret from the environment (Python)", `secret = os.environ["SECRET"]\napi_key = settings.API_KEY`),
  okText("a secret from the environment (JS)", `const API_KEY = process.env.API_KEY;\nconst cfg = { token: process.env.GITHUB_TOKEN };`),
  okText("a Vite env read", `const apiKey = import.meta.env.VITE_API_KEY;`),
  okText("a template string with a token", "headers: { Authorization: `Bearer ${token}` }"),
  okText("an HTML password field", `<input type="password" name="password" placeholder="Enter your password">`),
  okText("an i18n entry", `{"password": "Password", "token": "Token", "passwordHint": "Enter your password"}`),
  okText("a function signature", `def verify_password(password, hashed):`),
  okText("a tokenizer", `tokenizer = AutoTokenizer.from_pretrained("bert-base-uncased")`),
  okText("an empty or null key in code", `api_key = ""\napiKey = null\ntoken = None`),
  okText("a minified bundle with token:function", `{token:function(e){return e.token},secret:function(){return 1}}`),
  okText("an OAuth route", `app.post("/oauth/token", handler); // POST /oauth/token?grant_type=refresh_token`),
  okText("a comment about rotating tokens", `# TODO: rotate the token every 90 days; the password policy is in docs/security.md`),
  okText("a code path as the value", `token: this.auth.session.currentToken\nsecret: config.server.sessionSecret`),
  okText("a kebab-case name under secret", `secret: db-credentials-production-cluster`),
  okText("a kebab-case name with a version number under secret", cat("secret: db-credentials-", "v2-prod01"),
    "a value with letters, digits and dashes looks like a key whatever it is called"),
  // URLs
  okText("a URL with a port and a path", `https://example.com:8080/path?x=1`),
  okText("an scp-style git remote", `git@github.com:org/repo.git`),
  okText("an ssh git remote", `ssh://git@github.com/org/repo.git`),
  okText("a Postgres URL with no password", `postgres://app@localhost/app`),
  okText("a Postgres URL with a variable as password", cat("postgres://app:", "${DB_PASS}", "@localhost/app")),
  okText("a Postgres URL with the word password", `postgres://app:password@localhost/app`),
  okText("a default AMQP login", `amqp://guest:guest@localhost:5672`),
  okText("a scoped npm package URL", `http://localhost:3000/@scope/pkg and https://registry.npmjs.org/@types/node/-/node-20.0.0.tgz`),
  okText("a mailto link", `mailto:a@b.com`),
  okText("a Redis URL with no login", `redis://localhost:6379`),
  okText("a sentence about a key", `Set your API key in the .env file; the token is shown once.`),
  okText("a markdown table", `| API_KEY | your key from the dashboard |\n| TOKEN | see docs |`),

  // ================= values from .env files and the environment
  inEnv("a plain value", ".env", `API_KEY=${OPAQUE}\n`, `calling with ${OPAQUE} now`, [OPAQUE]),
  inEnv("a double-quoted value", ".env", `API_KEY="${OPAQUE}"\n`, `key=${OPAQUE}`, [OPAQUE]),
  inEnv("a single-quoted value", ".env", `API_KEY='${OPAQUE}'\n`, `key=${OPAQUE}`, [OPAQUE]),
  inEnv("an export line", ".env", `export API_KEY=${OPAQUE}\n`, `key=${OPAQUE}`, [OPAQUE]),
  inEnv("spaces around the =", ".env", `API_KEY = ${OPAQUE}\n`, `key=${OPAQUE}`, [OPAQUE]),
  inEnv(".env.local", ".env.local", `API_KEY=${OPAQUE}\n`, `key=${OPAQUE}`, [OPAQUE]),
  inEnv(".env.production", ".env.production", `API_KEY=${OPAQUE}\n`, `key=${OPAQUE}`, [OPAQUE]),
  inEnv(".env.development.local", ".env.development.local", `API_KEY=${OPAQUE}\n`, `key=${OPAQUE}`, [OPAQUE]),
  inEnv("a file named prod.env", "prod.env", `API_KEY=${OPAQUE}\n`, `key=${OPAQUE}`, [OPAQUE]),
  inEnv("a .envrc", ".envrc", `export API_KEY=${OPAQUE}\n`, `key=${OPAQUE}`, [OPAQUE]),
  inEnv("Windows line endings", ".env", `A=1\r\nAPI_KEY=${OPAQUE}\r\nB=2\r\n`, `key=${OPAQUE}`, [OPAQUE]),
  inEnv("a byte order mark at the start", ".env", `\uFEFFAPI_KEY=${OPAQUE}\n`, `key=${OPAQUE}`, [OPAQUE]),
  inEnv("a value ending in =", ".env", `SECRET_KEY_BASE=${B64}\n`, `base ${B64}`, [B64]),
  inEnv("a # inside an unquoted value", ".env", `DB_PASSWORD=ab#${OPAQUE}\n`, `pw ab#${OPAQUE}`, [`ab#${OPAQUE}`]),
  inEnv("a comment after an unquoted value", ".env", `API_KEY=${OPAQUE} # prod key\n`, `key=${OPAQUE}`, [OPAQUE]),
  inEnv("a comment after a quoted value", ".env", `API_KEY="${OPAQUE}" # prod key\n`, `key=${OPAQUE}`, [OPAQUE], "BUG: a quoted value followed by a comment keeps its quotes, so the bare value is not found"),
  inEnv("a secret under a name that does not say secret (long, letters and digits)", ".env", `INTERNAL_ID=${OPAQUE}\n`, `id ${OPAQUE}`, [OPAQUE]),
  inEnv("a connection string under DATABASE_URL", ".env", `DATABASE_URL=postgres://app:${PW}@db.internal:5432/app\n`, `url postgres://app:${PW}@db.internal:5432/app`, [PW]),
  inEnv("a value in a second .env of the same folder", ".env.local", `A=1\nSTRIPE_SECRET=${OPAQUE}\n`, `${OPAQUE}`, [OPAQUE]),
  inEnv("a passphrase under a password name", ".env", `DB_PASSWORD=correct-horse-battery-staple\n`, `connecting with correct-horse-battery-staple`, ["correct-horse-battery-staple"], "BUG: in a .env file a value under a name that says secret is hidden unless it is an obvious placeholder"),
  inEnv("a dashed phrase under a secret name", ".env", `JWT_SECRET=my-super-secret-jwt-key-for-dev\n`, `signing with my-super-secret-jwt-key-for-dev`, ["my-super-secret-jwt-key-for-dev"], "BUG: in a .env file a value under a name that says secret is hidden unless it is an obvious placeholder"),
  inEnv("snake_case words under SECRET_KEY", ".env", `SECRET_KEY=correct_horse_battery_staple\n`, `x correct_horse_battery_staple`, ["correct_horse_battery_staple"], "BUG: in a .env file a value under a name that says secret is hidden unless it is an obvious placeholder"),
  inEnv("a camel-case phrase under a password name", ".env", `ADMIN_PASSWORD=CorrectHorseBatteryStaple\n`, `pw CorrectHorseBatteryStaple`, ["CorrectHorseBatteryStaple"], "BUG: in a .env file a value under a name that says secret is hidden unless it is an obvious placeholder"),
  inEnv("a lower-case word under a token name", ".env", `API_TOKEN=abcdefghijklmnop\n`, `t abcdefghijklmnop`, ["abcdefghijklmnop"], "BUG: in a .env file a value under a name that says secret is hidden unless it is an obvious placeholder"),
  inEnv("a phrase with spaces under a password name", ".env", `PASSWORD="correct horse battery staple"\n`, `pw correct horse battery staple`, ["correct horse battery staple"]),
  inEnv("a single word under a secret name", ".env", `DB_PASSWORD=postgresql\n`, `pw postgresql`, ["postgresql"], "BUG: in a .env file a value under a name that says secret is hidden unless it is an obvious placeholder"),
  inEnv("a commented-out old value", ".env", `# OLD_API_KEY=${OPAQUE}\nAPI_KEY=other\n`, `old ${OPAQUE}`, [OPAQUE],
    "comment lines are not read: a value left in a comment is only hidden if it has a key format"),
  inVars("a token in the environment", { GITHUB_TOKEN: OPAQUE }, `token ${OPAQUE}`, [OPAQUE]),
  inVars("a password in the environment", { DB_PASSWORD: OPAQUE }, `pw ${OPAQUE}`, [OPAQUE]),
  inVars("a passphrase in the environment", { DB_PASSWORD: "correct-horse-battery-staple" }, `pw correct-horse-battery-staple`, ["correct-horse-battery-staple"],
    "plain words joined by dashes look like a placeholder"),

  okEnv("a port", ".env", `PORT=3000\n`, `listening on 3000`),
  okEnv("NODE_ENV", ".env", `NODE_ENV=production\n`, `NODE_ENV is production`),
  okEnv("a debug flag", ".env", `DEBUG=true\n`, `debug true`),
  okEnv("a log level and a host", ".env", `LOG_LEVEL=debug\nHOST=localhost\n`, `debug localhost`),
  okEnv("a URL with a version number", ".env", `API_URL=https://api.acme.io/v2\n`, `calling https://api.acme.io/v2`, "BUG: a value with letters and digits that is long enough looks like a key, even a URL with no password"),
  okEnv("a Redis URL with a port", ".env", `REDIS_URL=redis://localhost:6379\n`, `redis at redis://localhost:6379`, "BUG: a value with letters and digits that is long enough looks like a key, even a URL with no password"),
  okEnv("a path to a public key", ".env", `PUBLIC_KEY_PATH=/keys/public.pem\n`, `/keys/public.pem`),
  okEnv("a path to a credentials file", ".env", `GOOGLE_APPLICATION_CREDENTIALS=/run/secrets/gcp.json\n`, `/run/secrets/gcp.json`),
  okEnv("numbers under secret names", ".env", `TOKEN_TTL=3600\nPASSWORD_MIN_LENGTH=12\nMAX_TOKENS=4096\n`, `3600 12 4096`),
  okEnv("true under a secret name", ".env", `REQUIRE_PASSWORD=true\nTOKEN_REFRESH=false\n`, `true false`),
  okEnv("a placeholder in a real .env", ".env", `API_KEY=your_api_key_here\n`, `your_api_key_here`),
  okEnv("changeme in a real .env", ".env", `SECRET=changeme-before-deploy\n`, `changeme-before-deploy`),
  okEnv("an <angle> placeholder", ".env", `PASSWORD=<password-here>\n`, `<password-here>`),
  okEnv("a ${VAR} reference", ".env", `TOKEN=\${TOKEN_FROM_CI}\n`, `\${TOKEN_FROM_CI}`),
  okEnv("a row of x", ".env", `JWT_SECRET=${"x".repeat(24)}\n`, `x`.repeat(24)),
  okEnv("an empty value", ".env", `API_KEY=\nSECRET=""\n`, `API_KEY SECRET`),
  okEnv("an example file is not read", ".env.example", `API_KEY=${OPAQUE}\n`, `see ${OPAQUE} in the docs`),
  okEnv("a sample file is not read", ".env.sample", `DB_PASSWORD=correct-horse-battery-staple\n`, `see correct-horse-battery-staple in the docs`),
  okEnv("a short value under a secret name", ".env", `DB_PASSWORD=root\n`, `the root user, /root, root@host`),
  okEnv("an app name", ".env", `APP_NAME=my-app\n`, `my-app`),
  okEnv("a comment line only", ".env", `# set API_KEY=your-key before running\n`, `set API_KEY=your-key before running`),
  okVars("home, path and shell", { HOME: "/home/u", PATH: "/usr/bin:/bin", SHELL: "/bin/zsh" }, `/home/u /usr/bin:/bin /bin/zsh`),
  okVars("the ssh agent socket", { SSH_AUTH_SOCK: "/private/tmp/com.apple.launchd.abc/Listeners" }, `SSH_AUTH_SOCK=/private/tmp/com.apple.launchd.abc/Listeners`),
  okVars("a keychain path and a GPG tty", { KEYCHAIN_PATH: "/Users/u/Library/Keychains/login.keychain-db", GPG_TTY: "/dev/ttys001" }, `/Users/u/Library/Keychains/login.keychain-db /dev/ttys001`),
  okVars("a token file path", { TOKEN_FILE: "/run/secrets/token", PASSWORD_STORE_DIR: "/home/u/.password-store" }, `/run/secrets/token /home/u/.password-store`),
  okVars("a locale and a terminal", { LANG: "en_US.UTF-8", TERM_PROGRAM: "iTerm.app", COLORTERM: "truecolor" }, `en_US.UTF-8 iTerm.app truecolor`),
  okVars("an auth URL under an AUTH name", { AUTH_URL: "https://auth.acme.io/login" }, `go to https://auth.acme.io/login`,
    "a name with AUTH in it is taken as a secret: its value is hidden wherever it appears"),
  okVars("a short value", { API_TOKEN: "abc" }, `abc abc`),
];
