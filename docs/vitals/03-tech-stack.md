# 03 · Tech stack

- **TypeScript on Node 18+, zero runtime dependencies.** Same as agentbudgie: easy to install with `npx`, nothing to audit but our own code.
- **Streaming readers.** Session files can be hundreds of megabytes; they're read line by line, never whole.
- **A per-file cache** (`~/.vitals/cache/`): for each log file, its size, the last offset read and the session records' signal counts. A second run reads only new lines.
- **Plain statistics.** Medians and percentile bands, computed in code. No libraries, no model calls.
- **Tests on made-up logs** in `test/fixtures/`, one small file per agent and case. Real logs are never committed.
- **Low CPU.** Runs under `nice`, one file at a time.
