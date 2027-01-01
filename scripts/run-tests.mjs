// Run the compiled tests. `node --test <folder>` stopped taking a folder in Node 21 and globs
// aren't expanded on Windows, so the files are listed here.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const dirs = [join("build", "test"), join("build", "test", "vitals")];
const files = dirs.flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith(".test.js")).map((f) => join(dir, f)));
const r = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
process.exit(r.status ?? 1);
