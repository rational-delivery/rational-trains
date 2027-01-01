// RT_CODE_HOST_TRANSPORT orders a call (#2289): its REST twin first, or once GraphQL has refused or not answered it. A limited
// call then waits as the limit's kind says (limit.mjs), until GH_LIMIT_WAIT_MIN minutes have passed; any other error throws.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { loadSettings } from '../../../settings.mjs';
import { underTest } from '../../../files.mjs';
import { limitStop } from '../../../stops.mjs';
import { clearLimit, holdWords, limitHome, limitOf, limitWords, readBudgets, recordLimit, recordTurn, resourceOf, waitFor } from './limit.mjs';
import { restFallback } from './twins.mjs';

// `gh project` reports a rate-limited owner lookup as "unknown owner type": the owner here is a constant.
const LIMITED = /rate limit|secondary rate|abuse detection|was submitted too quickly|unknown owner type/i;
const FAILED = /\bHTTP 5\d\d\b|status code: 5\d\d|something went wrong while executing your query/i;
const UNANSWERED = /\b(?:i\/o|TLS handshake) timeout|Client\.Timeout|deadline exceeded|unexpected EOF|connection reset/i;
const READS = new Set(['view', 'list', 'status', 'diff', 'checks', 'download', 'item-list', 'field-list']);
const FIRST_WAIT_MS = 30_000;

export const sleepSync = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// gh's own error line only: error.message repeats the call's arguments, and stdout
// can carry a comment body, either of which may say "rate limit" about something else.
export const limited = (/** @type {any} */ error) => LIMITED.test(String(error?.stderr ?? ''));

/** `gh api` reads unless it names another method, or names none and sends fields or a body. @param {string[]} argv */
function writes(argv) {
  const i = argv.findIndex((a) => /^(?:--method|-X)/.test(a));
  if (i < 0) return argv.some((a) => /^(?:--input|--field|--raw-field|-[fF])/.test(a));
  return !/^get$/i.test(argv[i].replace(/^(?:--method|-X)=?/, '') || argv[i + 1]);
}

/** A command that changes nothing on GitHub; one not known to is a write. @param {string[]} args */
function reads(args) {
  const [noun, verb] = args.map(String);
  if (noun !== 'api') return noun === 'search' || READS.has(verb);
  return verb === 'graphql' ? args.some((a) => /^query=\s*(?:query\b|\{)/.test(a)) : !writes(args);
}

/**
 * Why a call has no answer: `limit`, GitHub refused it, so nothing landed; `timeout` or `server`, it may have landed; null
 * for any other error, and for one after a write that landed.
 * @param {any} error @returns {'limit' | 'timeout' | 'server' | null}
 */
function lossOf(error) {
  if (error?.indeterminate) return null;
  if (error?.code === 'ETIMEDOUT') return 'timeout';
  const said = String(error?.stderr ?? '');
  if (FAILED.test(said)) return 'server';
  if (limited(error)) return 'limit';
  return UNANSWERED.test(said) ? 'timeout' : null;
}

/**
 * A write with no answer may have landed: its error says `indeterminate`, and its caller reads the state before it writes
 * again. `limited`: GitHub refused it for now. @param {string[]} args @param {any} error
 */
function settled(args, error) {
  const loss = lossOf(error);
  if (limited(error)) error.limited = true;
  if (!reads(args) && (loss === 'timeout' || loss === 'server' || error?.signal)) error.indeterminate = true;
  if (error?.indeterminate) process.stderr.write(`== gh: ${nameOf(args)} may have landed, whole or in part: read its state before writing again\n`);
  return error;
}

/** @param {unknown} text @param {boolean} trim */
const trimmed = (text, trim) => (trim ? String(text).trim() : String(text));

/** @param {string[]} args */
const nameOf = (args) => args.slice(0, 2).join(' ');

/** The deployment's transport. @param {NodeJS.ProcessEnv} env @returns {import('../../port.mjs').Transport} */
const transportOf = (env = process.env) => /** @type {any} */ (loadSettings({ env }).get('codeHostTransport'));

/**
 * The twin's answer, or null where it declines: nothing was written, so the command may be made. Once a request has written,
 * every failure is `indeterminate`, a rate limit's too: the command made again would write twice.
 * @param {import('./twin-parts.mjs').OneRequest | import('./twin-parts.mjs').Compound} rest
 * @param {(args: string[], input?: string) => string} call
 */
function overRest(rest, call) {
  let wrote = false;
  /** @param {string[]} argv @param {string} [stdin] */
  const request = (argv, stdin) => {
    const text = call(argv, stdin);
    wrote ||= writes(argv);
    return text;
  };
  try {
    const answer = 'compound' in rest ? rest.compound(request) : rest.answer(request(rest.args, rest.input));
    if (answer == null && wrote) throw new Error('gh: the REST twin wrote and has no answer');
    return answer;
  } catch (error) {
    if (wrote) /** @type {any} */ (error).indeterminate = true;
    throw error;
  }
}

/** A state folder that cannot be written never fails a gh call. @param {() => void} write */
function quietly(write) {
  try {
    write();
  } catch {
    // the health tool then misses one limit
  }
}

/**
 * `call` with the machine's record of the limits kept (#2288): a refusal is recorded, an answer clears its
 * own resource's, and a command's the others its own refusals named.
 * GitHub's count is read once a refusal of the command, its twin's refusal included.
 * @param {(args: string[], input?: string, timeout?: number) => string} gh
 * @param {{ timeout: number, now: () => number, probe: boolean, home: string | null }} o
 */
function watched(gh, { timeout, now, probe, home }) {
  /** @type {import('./limit.mjs').Budgets | null | undefined} */
  let budgets;
  /** @type {Set<import('./limit.mjs').Resource | null>} */
  const refused = new Set();
  /** @type {WeakMap<object, import('./limit.mjs').Limit>} */
  const ofRequest = new WeakMap();
  const noted = (/** @type {string[]} */ argv, /** @type {any} */ error) => {
    if (budgets === undefined) budgets = probe ? readBudgets((a, ms) => gh(a, undefined, ms), argv, timeout) : null;
    const limit = limitOf(argv, error, budgets);
    if (home) quietly(() => recordLimit(home, limit, { now: now() }));
    return limit;
  };
  const made = (/** @type {string[]} */ argv, /** @type {string | undefined} */ input, /** @type {(import('./limit.mjs').Resource | null)[]} */ others = []) => {
    const began = now();
    const text = gh(argv, input);
    for (const r of new Set([resourceOf(argv), ...others])) if (home && r) quietly(() => clearLimit(home, argv, r, began));
    return text;
  };
  return {
    again: () => {
      budgets = undefined;
    },
    command: (/** @type {string[]} */ argv, /** @type {string | undefined} */ input) => made(argv, input, [...refused]),
    /** @param {string[]} argv @param {string} [input] */
    request: (argv, input) => {
      try {
        return made(argv, input);
      } catch (error) {
        if (limited(error)) ofRequest.set(/** @type {object} */ (error), noted(argv, error));
        throw error;
      }
    },
    limitIn: (/** @type {string[]} */ argv, /** @type {any} */ error) => {
      const limit = ofRequest.get(error) ?? noted(argv, error);
      refused.add(limit.resource);
      return limit;
    },
  };
}

/** The stop a wait stands as (#2307): one from the first sleep on, said again only when its limit changes. @param {(env: NodeJS.ProcessEnv, o: { holds: (held: string) => string, tool: string, since?: string }) => { clear: () => void, since?: string } | null} onLimit @param {NodeJS.ProcessEnv} env */
function heldStop(onLimit, env) {
  /** @type {{ clear: () => void, since?: string } | null} */
  let stop = null;
  let said = '';
  return {
    say: (/** @type {import('./limit.mjs').Limit} */ limit) => {
      const words = `${limit.kind} ${limit.resource} ${limit.until}`;
      if (stop && words === said) return;
      said = words;
      stop = onLimit(env, { holds: (held) => holdWords(limit, held), tool: path.basename(process.argv[1] ?? 'gh'), since: stop?.since }) ?? stop;
    },
    clear: () => stop?.clear(),
  };
}

/**
 * `waits` replaces the GH_LIMIT_WAIT_MIN schedule with its own list; `[]` means no wait and no time for a second timeout: a call
 * GitHub refused still turns to its twin, one that ran out its time does not (#2289). #2307: a wait stands
 * as a stop the views show (`onLimit`, lib/stops.mjs) from its first sleep to the call's answer or failure. `probe` reads which
 * limit refused the call and `limitDir` keeps it (#2288): neither under a test that does not ask. `trim` false gives the
 * answer as it came, for a file's own text.
 * @param {string[]} args
 * @param {{ input?: string, timeout?: number, killSignal?: NodeJS.Signals | number, env?: NodeJS.ProcessEnv,
 *   run?: typeof execFileSync, sleep?: (ms: number) => void, now?: () => number, waits?: number[], onLimit?: Parameters<typeof heldStop>[0],
 *   twinOf?: typeof restFallback, graphqlOnly?: string, probe?: boolean, limitDir?: string | null, trim?: boolean }} [options]
 * @returns {string}
 */
export function ghRun(args, { input, timeout = 60_000, killSignal, env, run = execFileSync, sleep = sleepSync, now = Date.now, waits, onLimit = limitStop, twinOf = restFallback, graphqlOnly, probe = !underTest(), limitDir, trim = true } = {}) {
  const at = env ?? process.env;
  /** @param {string[]} argv @param {string} [stdin] @param {number} [ms] */
  const gh = (argv, stdin, ms = timeout) =>
    trimmed(run('gh', argv, { encoding: 'utf8', timeout: ms, input: stdin, stdio: [stdin == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024, ...(killSignal == null ? {} : { killSignal }), ...(env == null ? {} : { env }) }), trim);
  const home = limitDir === undefined ? limitHome(at) : limitDir;
  const calls = watched(gh, { timeout, now, probe, home });
  const stop = heldStop(onLimit, at);
  const turned = (/** @type {string} */ why) => home && quietly(() => recordTurn(home, args, { why, now: now() }));
  try {
    return orderedRun(args, { input, env: at, calls, now, waits, twinOf, graphqlOnly, trim, turned, pause: (ms, limit) => (stop.say(limit), sleep(ms)) });
  } catch (error) {
    throw settled(args, error);
  } finally {
    stop.clear();
  }
}

/**
 * Each refusal's wait and how it is said: the caller's own `waits`, else the limit's, up to GH_LIMIT_WAIT_MIN from `started`.
 * @param {{ env: NodeJS.ProcessEnv, now: () => number, waits?: number[] }} o
 * @returns {(limit: import('./limit.mjs').Limit, attempt: number) => { ms: number, cap: string }}
 */
function schedule({ env, now, waits }) {
  if (waits) return (_, attempt) => ({ ms: waits[attempt] ?? 0, cap: '' });
  const started = now();
  return (limit, attempt) => {
    const minutes = Number(loadSettings({ env }).get('ghLimitWaitMinutes'));
    return { ms: Math.min(waitFor(limit, FIRST_WAIT_MS * 2 ** attempt, now()), started + minutes * 60_000 - now()), cap: `, up to ${minutes} min` };
  };
}

/** A refusal turns any call to its twin; a read's lost answer too, unless the caller has no time for a second timeout. @param {string[]} args @param {ReturnType<typeof lossOf>} loss @param {number[]} [waits] */
const turns = (args, loss, waits) => loss === 'limit' || (reads(args) && (loss === 'server' || (loss === 'timeout' && waits?.length !== 0)));

/** The twin's answer, or null where it declines or REST refuses it too. @param {Parameters<typeof overRest>[0]} rest @param {Parameters<typeof overRest>[1]} request */
function fallback(rest, request) {
  try {
    return overRest(rest, request);
  } catch (error) {
    if (lossOf(error) !== 'limit') throw error;
    return null;
  }
}

const LOST = Object.freeze({ timeout: 'GraphQL did not answer in time', server: "GitHub's GraphQL failed" });

/**
 * What the transport lets one call do: `lead` makes it, by its twin first under `rest`; `turn` is its twin's answer to a loss
 * under `graphql-then-rest`, once, else null.
 * `graphqlOnly` names an operation GitHub's REST lacks, said so under `rest` (#2295).
 * @param {string[]} args @param {{ input?: string, env: NodeJS.ProcessEnv, calls: ReturnType<typeof watched>, waits?: number[], twinOf: typeof restFallback, graphqlOnly?: string }} o
 */
function routed(args, { input, env, calls, waits, twinOf, graphqlOnly }) {
  const transport = resourceOf(args) === 'graphql' ? transportOf(env) : 'graphql';
  let rest = transport === 'graphql' ? null : twinOf(args, input);
  let unsaid = transport === 'rest';
  const gh = () => {
    if (unsaid) process.stderr.write(graphqlOnly ? `== gh: ${graphqlOnly}: GraphQL only on GitHub\n` : `== gh: no REST twin for ${nameOf(args)}\n`);
    unsaid = false;
    return calls.command(args, input);
  };
  return {
    lead: () => {
      if (transport !== 'rest' || !rest) return gh();
      const answer = overRest(rest, calls.request);
      if (answer != null) return answer;
      rest = null;
      return gh();
    },
    turn: (/** @type {ReturnType<typeof lossOf>} */ loss) => {
      const twin = transport === 'rest' || !turns(args, loss, waits) ? null : rest;
      rest = twin ? null : rest;
      return twin && fallback(twin, calls.request);
    },
  };
}

/**
 * After a call with no answer: its twin's answer, else null once the wait is over; throws where no wait is left.
 * @param {string[]} args @param {any} error @param {number} attempt
 * @param {{ calls: ReturnType<typeof watched>, turn: (loss: ReturnType<typeof lossOf>) => string | null, waitOf: ReturnType<typeof schedule>, pause: (ms: number, limit: import('./limit.mjs').Limit) => void, turned: (why: string) => void }} o
 */
function afterLoss(args, error, attempt, { calls, turn, waitOf, pause, turned }) {
  const loss = lossOf(error);
  const limit = loss === 'limit' ? calls.limitIn(args, error) : null;
  const answer = turn(loss);
  if (answer != null) {
    process.stderr.write(`== gh: ${limit ? limitWords(limit) : LOST[/** @type {keyof typeof LOST} */ (loss)]}: answered over REST\n`);
    turned(/** @type {string} */ (loss));
    return answer.trim();
  }
  const { ms, cap } = limit ? waitOf(limit, attempt) : { ms: 0, cap: '' };
  if (!limit || !(ms > 0)) throw error;
  process.stderr.write(`== gh: ${limitWords(limit)}: waiting ${Math.round(ms / 1000)} s${cap}\n`);
  pause(ms, limit);
  return null;
}

/** @param {string[]} args @param {Parameters<typeof routed>[1] & { pause: (ms: number, limit: import('./limit.mjs').Limit) => void, now: () => number, turned: (why: string) => void, trim: boolean }} o */
function orderedRun(args, { pause, now, turned, trim, ...o }) {
  const waitOf = schedule({ env: o.env, now, waits: o.waits });
  const { lead, turn } = routed(args, o);
  for (let attempt = 0; ; attempt += 1) {
    o.calls.again();
    try {
      return trimmed(lead(), trim);
    } catch (error) {
      const answer = afterLoss(args, error, attempt, { calls: o.calls, turn, waitOf, pause, turned });
      if (answer != null) return answer;
    }
  }
}

/** @param {string[]} args @param {string} [input] @param {any} [opts] ghRun's */
export const ghText = (args, input, opts = {}) => ghRun(args, { ...opts, input });

/** @param {string[]} args @param {string} [input] @param {any} [opts] ghRun's */
export const ghJson = (args, input, opts) => JSON.parse(ghText(args, input, opts));
