// What every agent's reader provides to the scan.
import type { SessionFile, SessionState } from "../builder.js";
import type { Agent } from "../record.js";

export interface Reader {
  agent: Agent;
  label: string;               // for people: "Claude Code"
  version: number;             // raise when what it counts changes: cached files are read again
  /** True for a file that can only be read whole: read again from the start whenever it changes. */
  wholeFile?(file: string): boolean;
  root(env?: NodeJS.ProcessEnv): string;
  find(root: string): SessionFile[];
  newState(f: SessionFile): SessionState;
  /** Reads the file from `from` into the state; returns the offset to read on from next time. */
  read(s: SessionState, from: number): number;
}
