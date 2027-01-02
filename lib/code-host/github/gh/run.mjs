// RT_CODE_HOST_TRANSPORT orders a call (#2289): its REST twin first, or once GraphQL has refused or not answered it. A limited
// call then waits as the limit's kind says (limit.mjs), until GH_LIMIT_WAIT_MIN minutes have passed; any other error throws.
// With a GitHub App, a call for the product's repository is the App's, and never the person's in its place (#2960).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../../../config.mjs';
import { loadSettings } from '../../../settings.mjs';
import { underTest } from '../../../files.mjs';
import { signsInAsCar } from '../../../git-credentials.mjs';
import { limitStop } from '../../../stops.mjs';
import { appFile, ownAccount, placeOf, readApp } from '../app/account.mjs';
import { ordinaryRights } from '../app/rights.mjs';
import { askedAsApp, isBoardCall, repoOfCall } from './calls.mjs';
import { clearLimit, holdWords, limitHome, limitOf, limitWords, readBudgets, recordLimit, recordTurn, resourceOf, waitFor } from './limit.mjs';
import { restFallback } from './twins.mjs';

// `gh project` reports a rate-limited owner lookup as "unknown owner type": the owner here is a constant.
const LIMITED = /rate limit|secondary rate|abuse detection|was submitted too quickly|unknown owner type/i;
const FAILED = /\bHTTP 5\d\d\b|status code: 5\d\d|something went wrong while executing your query/i;
const UNANSWERED = /\b(?:i\/o|TLS handshake) timeout|Client\.Timeout|deadline exceeded|unexpected EOF|connection reset|ECONNRESET/i;
const UNAUTHORIZED = /\bHTTP 401\b|status code: 401\b/;
/** The commands whose one write is their last request. */
const WRITES_LAST = new Set(['issue comment', 'pr comment', 'pr merge', 'pr ready']);
/** gh reads its own stdin, which a second run finds at its end. */
const FROM_STDIN = /(?:^|=|^-F)@?-$/;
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
  // No token, so nothing was sent: no runner above takes it for a command stopped at its limit.
  if (error?.noToken) delete error.code;
  else if (!reads(args) && (loss === 'timeout' || loss === 'server' || error?.signal)) error.indeterminate = true;
  if (error?.indeterminate) process.stderr.write(`== gh: ${nameOf(args)} may have landed, whole or in part: read its state before writing again\n`);
  return error;
}

/** @param {unknown} text @param {boolean} trim */
const trimmed = (text, trim) => (trim ? String(text).trim() : String(text));

/** @param {string[]} args */
const nameOf = (args) => args.slice(0, 2).join(' ');

/**
 * The App, asked for one request at a time. A null `token`: the request is the person's, whose `account` has no name here.
 * `place` is where what GitHub says of its account is kept, beside its tokens.
 * @typedef {{ login: string, place: () => string, account: () => string | undefined, token: (argv: string[]) => string | null, refused: (argv: string[], token: string) => void }} Signer
 */

/** A car's own identity: git's helper beside the token is train/car-identity.mjs's. A token alone may be anyone's. @param {NodeJS.ProcessEnv} env */
const delegated = (env) => Boolean(env.GH_TOKEN) && signsInAsCar(env);
/** What that helper's line says of a token the factory's account gave; one from a file of a person's has neither. */
const CARS_ASK = / credential --repo '([^']+)' .*--rights '([^']+)' --found '([^']+)'/;

/** The account whose token a car's environment holds, null for any other environment; one that no longer reads fails no call of the car's. @param {NodeJS.ProcessEnv} env */
function carsAccount(env) {
  const [, repo, rights, found] = (delegated(env) && CARS_ASK.exec(Object.values(env).find((value) => CARS_ASK.test(String(value))) ?? '')) || [];
  if (!repo) return null;
  try {
    const its = { ...env, ...JSON.parse(found) };
    const own = ownAccount({ env: its, settings: loadSettings({ env: its }) });
    return own && { account: () => own.login, refused: () => own.refused({ repo, rights: JSON.parse(rights) }, String(env.GH_TOKEN)) };
  } catch {
    return null;
  }
}

/** gh with the token a car was given, which no process is given again once GitHub answered 401 to it. @param {() => void} refused @param {(argv: string[], stdin?: string, ms?: number) => string} spawn */
const ofCar = (refused, spawn) => (/** @type {string[]} */ argv, /** @type {string | undefined} */ stdin, /** @type {number | undefined} */ ms) => {
  try {
    return spawn(argv, stdin, ms);
  } catch (/** @type {any} */ error) {
    if (UNAUTHORIZED.test(String(error?.stderr ?? ''))) refused();
    throw error;
  }
};

/**
 * The App a command is made as, null where the environment stands as it came: no App is set, a car's own identity, or a
 * repository other than the product's. A part of an environment hides no App. @param {string[]} args @param {NodeJS.ProcessEnv} its the child's own @returns {Signer | null}
 */
function signerOf(args, its) {
  const env = { ...process.env, ...its };
  const settings = loadSettings({ env });
  const file = appFile(settings, env);
  if (!file || delegated(its)) return null;
  const { repo } = loadConfig({ settings });
  if (![null, repo.toLowerCase()].includes(repoOfCall(args, its))) return null;
  const own = ownAccount({ env, settings });
  if (!own) return null;
  const board = isBoardCall(args);
  let persons = false;
  // An optional right is asked alone: an App that lacks it still has its token for every other call.
  const ask = (/** @type {string[]} */ argv) => ({ repo, rights: argv.some((a) => /^\/?repos\/[^?]*\/actions\/runners\b/.test(a)) ? /** @type {const} */ ({ runners: 'read' }) : ordinaryRights(settings) });
  return {
    login: own.login,
    place: () => placeOf(readApp(file), { repo: 'account', rights: {} }, env),
    account: () => (persons ? undefined : own.login),
    token: (argv) => {
      const { token, ownedBy } = own.token(ask(argv));
      // No permission of an App reaches a board that a person owns.
      persons = board && ownedBy === 'person';
      return persons ? null : token;
    },
    refused: (argv, token) => own.refused(ask(argv), token),
  };
}

/** Whether a 401 says that nothing was written: a read, one request, or a command that writes in its last. @param {string[]} argv */
const unwritten = (argv) => reads(argv) || (argv[0] === 'api' && !argv.includes('--paginate')) || WRITES_LAST.has(nameOf(argv));

/**
 * gh with the App's token in place of any other. One 401 renews it for the whole command, and the request is made again only
 * where nothing was written. @param {Signer} app @param {NodeJS.ProcessEnv} env @param {(argv: string[], stdin?: string, ms?: number, env?: NodeJS.ProcessEnv) => string} spawn
 */
function signed(app, env, spawn) {
  let renewed = false;
  /** @param {string[]} argv @param {string} [stdin] @param {number} [ms] @returns {string} */
  const made = (argv, stdin, ms) => {
    const token = app.token(argv);
    if (token === null) return spawn(argv, stdin, ms);
    try {
      return spawn(askedAsApp(argv, app.login), stdin, ms, { ...env, GH_TOKEN: token, GITHUB_TOKEN: undefined });
    } catch (/** @type {any} */ error) {
      if (!UNAUTHORIZED.test(String(error?.stderr ?? ''))) throw error;
      app.refused(argv, token);
      const again = !renewed && unwritten(argv) && (stdin != null || !argv.some((a) => FROM_STDIN.test(a)));
      const words = renewed ? 'and the new one after it: see on its page that it is installed here and not suspended' : 'so the next call asks for a new one';
      renewed = true;
      if (again) return made(argv, stdin, ms);
      if (!unwritten(argv)) error.indeterminate = true;
      error.stderr = `${String(error.stderr).trim()}\nGitHub did not take the token of ${app.login}, the factory's App, ${words}; no gh auth login mends it\n`;
      throw error;
    }
  };
  return made;
}

/** Who makes a command: gh as the App, as a car by the token it was given, or as the environment stands. @param {string[]} args @param {NodeJS.ProcessEnv} env @param {{ as?: 'person', spawn: Parameters<typeof signed>[2] }} o */
function signedBy(args, env, { as, spawn }) {
  const app = as === 'person' ? null : signerOf(args, env);
  if (app) return { app, gh: signed(app, env, spawn), account: app.account };
  const car = carsAccount(env);
  return { app, gh: car ? ofCar(car.refused, spawn) : spawn, account: car?.account };
}

/** The account's text as GitHub gave it, null where it is another's or none. @param {() => string} read @param {string} login */
function accountIn(read, login) {
  try {
    const text = read();
    const { id, login: named } = JSON.parse(text);
    return Number.isInteger(id) && named === login ? text : null;
  } catch {
    return null;
  }
}

/** The App's account, asked of GitHub once for the machine (#2962): its id never changes. @param {Signer} app @param {() => string} ask */
function accountKept(app, ask) {
  const place = app.place();
  const held = accountIn(() => fs.readFileSync(place, 'utf8'), app.login);
  if (held) return held;
  const text = ask();
  if (!accountIn(() => text, app.login)) return text;
  quietly(() => {
    const temp = `${place}.${process.pid}.tmp`;
    fs.writeFileSync(temp, text, { mode: 0o600 });
    fs.renameSync(temp, place);
  });
  return text;
}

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
 * @param {{ timeout: number, now: () => number, probe: boolean, home: string | null, account?: () => string | undefined }} o
 */
function watched(gh, { timeout, now, probe, home, account }) {
  /** @type {import('./limit.mjs').Budgets | null | undefined} */
  let budgets;
  /** @type {Set<import('./limit.mjs').Resource | null>} */
  const refused = new Set();
  /** @type {WeakMap<object, import('./limit.mjs').Limit>} */
  const ofRequest = new WeakMap();
  const noted = (/** @type {string[]} */ argv, /** @type {any} */ error) => {
    if (budgets === undefined) budgets = probe && !error?.noToken ? readBudgets((a, ms) => gh(a, undefined, ms), argv, timeout) : null;
    const whose = account?.();
    const limit = { ...limitOf(argv, error, budgets), ...(whose && { account: whose }) };
    if (home) quietly(() => recordLimit(home, limit, { now: now() }));
    return limit;
  };
  const made = (/** @type {string[]} */ argv, /** @type {string | undefined} */ input, /** @type {(import('./limit.mjs').Resource | null)[]} */ others = []) => {
    const began = now();
    const text = gh(argv, input);
    for (const r of new Set([resourceOf(argv), ...others])) if (home && r) quietly(() => clearLimit(home, argv, r, { began, account: account?.() }));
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
 * answer as it came, for a file's own text. `as: 'person'` is a call that stays a person's, whatever App is set (#2960).
 * @param {string[]} args
 * @param {{ input?: string, timeout?: number, killSignal?: NodeJS.Signals | number, env?: NodeJS.ProcessEnv,
 *   run?: typeof execFileSync, sleep?: (ms: number) => void, now?: () => number, waits?: number[], onLimit?: Parameters<typeof heldStop>[0],
 *   twinOf?: typeof restFallback, graphqlOnly?: string, probe?: boolean, limitDir?: string | null, trim?: boolean, as?: 'person' }} [options]
 * @returns {string}
 */
export function ghRun(args, { input, timeout = 60_000, killSignal, env, run = execFileSync, sleep = sleepSync, now = Date.now, waits, onLimit = limitStop, twinOf = restFallback, graphqlOnly, probe = !underTest(), limitDir, trim = true, as } = {}) {
  const at = env ?? process.env;
  /** @param {string[]} argv @param {string} [stdin] @param {number} [ms] @param {NodeJS.ProcessEnv} [its] */
  const spawn = (argv, stdin, ms = timeout, its = env) =>
    trimmed(run('gh', argv, { encoding: 'utf8', timeout: ms, input: stdin, stdio: [stdin == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024, ...(killSignal == null ? {} : { killSignal }), ...(its == null ? {} : { env: its }) }), trim);
  const { app, gh, account } = signedBy(args, at, { as, spawn });
  const home = limitDir === undefined ? limitHome(at) : limitDir;
  const calls = watched(gh, { timeout, now, probe, home, account });
  const stop = heldStop(onLimit, at);
  const turned = (/** @type {string} */ why) => home && quietly(() => recordTurn(home, args, { why, now: now() }));
  const ask = () => orderedRun(args, { input, env: at, calls, now, waits, twinOf, graphqlOnly, trim, turned, pause: (ms, limit) => (stop.say(limit), sleep(ms)) });
  try {
    return app && args.join(' ') === 'api user' ? accountKept(app, ask) : ask();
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
  // The twin needs the same token, which GitHub refused for now.
  const answer = limit && error?.noToken ? null : turn(loss);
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
