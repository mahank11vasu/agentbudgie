import { BIGOUTPUT_CASES } from "./bigoutput-cases.js";
import { GUARD_CASES } from "./guard-cases.js";
import type { AccCase } from "./harness.js";
import { SECRET_COMMAND_CASES } from "./secrets-command-cases.js";
import { SECRET_TEXT_CASES } from "./secrets-text-cases.js";

export const ALL_CASES: AccCase[] = [...SECRET_TEXT_CASES, ...SECRET_COMMAND_CASES, ...GUARD_CASES, ...BIGOUTPUT_CASES];
