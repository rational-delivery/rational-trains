#!/usr/bin/env node
// @ts-check
// Claude Code's PreToolUse hook on Bash (this repository's .claude/settings.json, #1586): the tool's JSON on stdin.
// Exit 2 refuses a wait whose pgrep -f/pkill -f pattern matches its own shell, the route on stderr; anything else exits 0.
import fs from 'node:fs';

import { isMain } from '../lib/main.mjs';
import { selfMatchingWait } from '../lib/self-matching.mjs';

export const REFUSAL =
  'self-wait guard (#1586): this command waits with pgrep -f/pkill -f on a pattern that matches the shell running it, so it never ends. Wait on a PID instead with node rational-trains/train/wait-for.mjs --pid <p> --timeout 10m, or on the line a script prints with node rational-trains/train/wait-for.mjs --line <text> --in <log> --timeout 10m, or run it in the foreground; a pattern only if no part of this command matches it (a character class, as in [c]laude-pr.mjs, with no other alternative it matches).';

/** The refusal for a hook input, or null to let it run; what cannot be read runs. @param {string} input */
export function guard(input) {
  try {
    const call = JSON.parse(input);
    if (call?.tool_name !== 'Bash' || typeof call.tool_input?.command !== 'string') return null;
    return selfMatchingWait(call.tool_input.command) ? REFUSAL : null;
  } catch {
    return null;
  }
}

if (isMain(import.meta.url)) {
  let input = '';
  try {
    input = fs.readFileSync(0, 'utf8');
  } catch {
    // No stdin: nothing to judge, so the command runs.
  }
  const refusal = guard(input);
  if (refusal) process.stderr.write(`${refusal}\n`);
  process.exitCode = refusal ? 2 : 0;
}
