#!/usr/bin/env node
// @ts-check
//   node rational-trains/lib/execution-identity.mjs                       prints this execution's identity
//   node rational-trains/lib/execution-identity.mjs --author <car> [--role developer|conductor|tester]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { readJson } from './files.mjs';
import { mayBeModel } from './model-label.mjs';
import { reviewsDir } from './reviewers.mjs';
import { isMainModule, loadSettings } from './settings.mjs';

/** @typedef {{ id: string, host: string, session: string, agent: string | null, model: string | null, role?: string, at?: string }} Execution */

export const EXPLICIT = 'RT_EXECUTION';
/** Every role is an author, whose verdict on the car the ladder refuses (#1574); a tester wrote its locked test (#1740). */
const AUTHOR_ROLES = Object.freeze(['developer', 'conductor', 'tester']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SPELLED = /^([a-z][\w-]{0,31}):([\w.@-]{1,128})(?:\/([\w.@-]{1,64}))?$/;

/** @param {string} host @param {string} session @param {string | null} [agent] @param {string | null} [model] @returns {Execution} */
export const execution = (host, session, agent = null, model = null) => ({ id: `${host}:${session}${agent ? `/${agent}` : ''}`, host, session, agent, model });

// An isolated subagent's start folder: Claude Code names it after the agent, as its transcript.
const agentIn = (/** @type {string} */ cwd) => String(cwd).match(/[\\/]\.claude[\\/]worktrees[\\/]agent-([0-9a-f]{6,64})(?:[\\/]|$)/)?.[1] ?? null;

/**
 * Each host's adapter: undefined where it is not that host, null where it is and gives no identity. #1574
 * @type {[string, (env: NodeJS.ProcessEnv, cwd: string) => Execution | null | undefined][]}
 */
const ADAPTERS = [
  // Set by whoever started the session (verify-findings.mjs): what the session inherited is its launcher's.
  ['explicit', (env) => {
    const m = String(env[EXPLICIT] ?? '').match(SPELLED);
    return m ? execution(m[1], m[2], m[3] ?? null, env.RT_EXECUTION_MODEL || null) : undefined;
  }],
  // Codex hands its tools the env of whoever started it: a Claude session id there is never Codex's own.
  ['codex', (env) => (Object.keys(env).some((k) => k.startsWith('CODEX_SANDBOX')) ? null : undefined)],
  ['claude-code', (env, cwd) => {
    if (env.CLAUDECODE !== '1') return undefined;
    const session = String(env.CLAUDE_CODE_SESSION_ID ?? '');
    return UUID.test(session) ? execution('claude-code', session.toLowerCase(), agentIn(cwd)) : null;
  }],
];

/** This execution, by the first adapter that knows its host; null when none can tell. @returns {Execution | null} */
export function executionOf({ env = process.env, cwd = process.cwd() } = {}) {
  for (const [, adapter] of ADAPTERS) {
    const found = adapter(env, cwd);
    if (found !== undefined) return found;
  }
  return null;
}

/** @param {number | string} car */
const authorsFile = (car, dir = reviewsDir()) => path.join(dir, `authors-${Number(car)}.json`);

/** @param {number | string} car @returns {Execution[]} */
export function authorsOf(car, dir = reviewsDir()) {
  const list = readJson(authorsFile(car, dir));
  return Array.isArray(list) ? list.filter((a) => a && typeof a.id === 'string' && typeof a.session === 'string') : [];
}

/** @param {number | string} car @param {Execution} who @returns {Execution[]} */
export function recordAuthor(car, who, { role = 'developer', at = new Date().toISOString(), dir = reviewsDir() } = {}) {
  if (!AUTHOR_ROLES.includes(role)) throw new Error(`an author's role is one of ${AUTHOR_ROLES.join(', ')}, not ${String(role).slice(0, 40)}`);
  const was = authorsOf(car, dir);
  if (was.some((a) => a.id === who.id && a.role === role)) return was;
  const all = [...was, { ...who, role, at }];
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(authorsFile(car, dir), `${JSON.stringify(all, null, 2)}\n`);
  return all;
}

/** `model` null: Codex on its driver's own. `skip`: why this author has no model to run on. @typedef {{ author: string, harness: 'codex' | 'claude-code', model: string | null, effort: string, skip?: string }} TestAuthor */

const namesIn = (/** @type {string | null | undefined} */ list) => String(list ?? '').split(',').map((n) => n.trim()).filter(Boolean);

/**
 * RT_TEST_AUTHORS as runs, in its order (#1740), on the models and the effort the RT_TEST_AUTHOR_* settings name (#2596).
 * A Claude author is never guessed: with no developer's model it is refused, never put on a model that may be the developer's.
 * @param {string | null} developerModel @returns {TestAuthor[]}
 */
export function testAuthors(developerModel, { settings = loadSettings() } = {}) {
  const order = namesIn(settings.get('testAuthors'));
  const claude = order.filter((author) => author !== 'codex');
  if (!developerModel && claude.length) throw new Error(`the developer's model is not known, so ${claude.join(' and ')} of RT_TEST_AUTHORS cannot be placed on a model: pass the car's developer model (its train's **Developer model:**), #1740`);
  const effort = String(settings.get('testAuthorEffort'));
  const codexModel = settings.get('testAuthorCodexModel') ?? null;
  const other = namesIn(settings.get('testAuthorModels')).find((id) => !mayBeModel(id, String(developerModel)));
  /** @param {string} author @returns {TestAuthor} */
  const run = (author) => {
    if (author === 'codex') return { author, harness: 'codex', model: codexModel, effort };
    if (author === 'claude-same') return { author, harness: 'claude-code', model: developerModel, effort };
    return other ? { author, harness: 'claude-code', model: other, effort } : { author, harness: 'claude-code', model: null, effort, skip: "RT_TEST_AUTHOR_MODELS names no model other than the developer's" };
  };
  return order.map(run);
}

if (isMainModule(import.meta.url)) {
  const { values: a } = parseArgs({ options: { author: { type: 'string' }, role: { type: 'string', default: 'developer' } } });
  const me = executionOf();
  if (!me) {
    process.stderr.write(`execution-identity: this host gives no identity of this execution: set ${EXPLICIT}=<host>:<session>[/<agent>] where the session was started (#1574)\n`);
    process.exit(1);
  }
  if (a.author && !/^[1-9]\d*$/.test(a.author)) throw new Error('--author takes the car issue');
  if (!AUTHOR_ROLES.includes(String(a.role))) throw new Error(`--role is one of ${AUTHOR_ROLES.join(', ')}`);
  if (a.role === 'tester' && !SPELLED.test(String(process.env[EXPLICIT] ?? ''))) {
    process.stderr.write(`execution-identity: a tester is recorded under the identity its launcher gave it, never this session's: set ${EXPLICIT}=<host>:<session> (#1740)\n`);
    process.exit(1);
  }
  if (a.author) recordAuthor(a.author, me, { role: a.role });
  process.stdout.write(`${a.author ? `#${a.author}'s ${a.role}: ` : ''}${me.id}${me.model ? ` (${me.model})` : ''}\n`);
}
