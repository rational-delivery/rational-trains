// @ts-check
// The go's grant and its plan digest, read from train_inputs rows (#1592): what the digest covers, what moved since the
// go, and the verdict the signal (at the start) and the release queue (into main) both give. It parses no issue body.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ownLogin, wordsHere } from '../lib/code-host/words.mjs';
import { deploymentOf, dispatcherWorktree, stateDir } from '../lib/files.mjs';
import { lockCommand } from '../lib/lock.mjs';
import { loadSettings, primaryCheckout, PRODUCT_FILE, REPO_ROOT, SYSTEM_FILE, TEST_REAL_HOME } from '../lib/settings.mjs';
import { productRoot, systemPrefix } from '../lib/system-root.mjs';
import { querySync } from '../quality/journal-sync.mjs';
import { qualityOff } from '../quality/record.mjs';
import { ofRepo, trainInputsSql, writeStore } from '../quality/journal.mjs';
import { firstLine, runner } from '../lib/command-result.mjs';
import { snapshotNow } from './status/snapshot-now.mjs';
import { NO_HISTORY } from './go-history.mjs';
import { trainInputs } from './lease.mjs';

export const GO_EDIT = 'go_edit';
export const GRANT = 'go_grant:';
export const PLAN = 'go_plan:';
export const CARS = 'plan:cars';
/** #2303: why the edits since the go in force cannot show a re-tick, `none` where they can; a row of each tick, never a grant's. */
export const GO_FOLDED = 'go_folded';
/** #1981: Authority's own grant, beside the go's. */
export const AUTHORITY_GRANT = 'authority_grant:';
/** #2302: the record of a go given in chat, beside the grant of the same edit. */
export const GO_CHAT = 'go_chat:';
export const AUTHORITY_CHAT = 'authority_chat:';
const ONCE = Object.freeze([GRANT, PLAN, AUTHORITY_GRANT, GO_CHAT, AUTHORITY_CHAT]);

/** A grant's rows, its chat record's too (#2987), are written once, on the tick that first read its approving edit, and never again. @param {string} input */
export const immutable = (input) => ONCE.some((prefix) => input.startsWith(prefix));

const byName = (/** @type {[string, string]} */ [a], /** @type {[string, string]} */ [b]) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The plan's inputs the go approves: the plan table's cars, each one's depends and touches and its settings as they
 * apply, the train's models and its lane cap. A setting row `none` is left out on both sides alike.
 * @param {Map<string, string>} inputs @returns {Map<string, string>}
 */
export function coveredOf(inputs) {
  const cars = inputs.get(CARS) ?? 'unread';
  const out = new Map([[CARS, cars], ['lanes', inputs.get('lanes') ?? 'none']]);
  for (const [k, v] of inputs) if (/^plan:[a-z]+_model$/.test(k)) out.set(k, v);
  for (const car of cars.split(' ').filter((c) => /^\d+$/.test(c))) {
    out.set(`plan:${car}:depends`, inputs.get(`plan:${car}:depends`) ?? 'none');
    out.set(`plan:${car}:touches`, inputs.get(`plan:${car}:touches`) ?? 'unread');
    for (const [k, v] of inputs) if (k.startsWith(`effective:${car}:`) && v !== 'none') out.set(k, v);
  }
  return new Map([...out].sort(byName));
}

/** #2196: the sub-issues closed, the finished cars, as ingest.mjs reads them. */
export const SUBS_CLOSED = 'subs_closed';
/** #2196: a car's own word on itself, its **Tripwire:** line and the scope it approves (#2167), which a finished car no longer carries into the plan. */
const MARK = /^effective:(\d+):tripwire(?:_scope)?$/;

/** @param {Map<string, string>} inputs */
const finishedOf = (inputs) => new Set(String(inputs.get(SUBS_CLOSED) ?? '').split(' ').filter((c) => /^\d+$/.test(c)));

/** @param {Map<string, string>} plan @param {Set<string>} finished */
const unmarked = (plan, finished) => new Map([...plan].filter(([k]) => !finished.has(MARK.exec(k)?.[1] ?? '')));

/** #2196: the plan now, one reading for the grant, the queue and the snapshot: what the digest covers, less a finished car's marks. @param {Map<string, string>} inputs */
export const planNow = (inputs) => coveredOf(unmarked(inputs, finishedOf(inputs)));

/** @param {Map<string, string>} covered */
export const digestOf = (covered) => crypto.createHash('sha256').update([...covered].sort(byName).map(([k, v]) => `${k}=${v}`).join('\n')).digest('hex').slice(0, 16);

/** Each input whose value differs, as `input: before → after`. @param {Map<string, string>} before @param {Map<string, string>} after */
function movedOf(before, after) {
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  return keys.filter((k) => before.get(k) !== after.get(k)).map((k) => `${k}: ${before.get(k) ?? '(none)'} → ${after.get(k) ?? '(none)'}`);
}

/** @param {{ digest: string, at: string, by: string | null }} g */
export const grantValue = (g) => `digest ${g.digest} at ${g.at} by ${g.by ?? 'unknown'}`;

/** @param {{ at: string, by: string | null, why: string }} g */
export const unestablishedValue = (g) => `unestablished at ${g.at} by ${g.by ?? 'unknown'}: ${g.why}`;

/** #2303: why a re-tick cannot be read as a fresh go now, or null where the edits can show one. @param {Map<string, string>} inputs */
export const foldedOf = (inputs) => {
  const why = inputs.get(GO_FOLDED);
  return why && why !== 'none' ? why : null;
};

/** #2105: the way back from a moved plan, its digest now named; #2303: the Plan digest line alone where the edits cannot show a re-tick. @param {string} digest @param {string | null} [folded] */
const fresh = (digest, folded = null) =>
  folded
    ? `a fresh go is needed: the go approves a plan, not a train, and the train's edits since the go cannot show a box ticked again (${folded}): tick \`Plan digest: ${digest}\` under "Before the start", one line`
    : `a fresh go is needed: the go approves a plan, not a train: tick \`Plan digest: ${digest}\` under "Before the start", one line; or untick one box and tick it again`;

/**
 * #1979: RT_OWNERS, read anew at each call; null where it is unset, and any go passes. #2963: with an account of the factory's
 * own (`own`) it is required and never holds that account, so there it is `[]` while it names nobody, and no go passes.
 * @param {(key: string) => string | null} [get] @param {string | null} [own]
 */
export function ownersNow(get = (key) => loadSettings().get(key), own = ownLogin()) {
  const listed = wordsHere().ownersOf(get('owners'));
  return own == null ? listed : (listed ?? []).filter((o) => o !== own);
}

/** RT_OWNERS as a refusal names it. @param {string[] | null | undefined} owners */
export function ownersSaid(owners) {
  if (owners?.length) return owners.join(', ');
  return owners ? `nobody yet, and with an account of the factory's own it has to: set it in ${PRODUCT_FILE}` : 'unset, and only a person is an owner';
}

/** #1979, #923: said once per tick, and by the queue, while RT_OWNERS is unset, for one release. */
export const OWNERS_UNSET = `RT_OWNERS is unset, so a go passes whoever ticked it, as before, for this release only (#1979): name the GitHub logins whose go a train accepts in ${PRODUCT_FILE}`;

/** #1979: why RT_OWNERS refuses the go's author, the login its grant names; null where it may give the go. @param {string | null | undefined} by @param {string[] | null} owners @param {string} [did] */
export function refusedAuthor(by, owners, did = 'ticked') {
  const who = wordsHere().notOwner(by, owners);
  return who && `${did} by ${who}${who === 'unknown' ? ' (its author was not read)' : ''}, not one of RT_OWNERS (${ownersSaid(owners)})`;
}

/**
 * #2193: RT_AUTOPILOT; soft, the stricter mode, where it is unset or its read is refused. Under a test (RT_TEST_REAL_HOME) a
 * mode this checkout's own product file or defaults give is soft (#2373): its tests were written in soft, and no
 * environment pins a team's key.
 * @param {() => import('../lib/settings.mjs').Settings} [settings] @returns {'soft' | 'full'}
 */
export function autopilotNow(settings = loadSettings) {
  try {
    const found = settings().resolve('autopilot');
    const tested = process.env[TEST_REAL_HOME] && [path.join(REPO_ROOT, PRODUCT_FILE), SYSTEM_FILE].includes(String(found?.file));
    return !tested && found?.value === 'full' ? 'full' : 'soft';
  } catch {
    return 'soft';
  }
}

/** #2193: an input whose move is the owner's own go box again: the lane number, a train's model. */
const OWNERS_INPUT = /^(?:lanes|plan:[a-z]+_model)$/;

/** @param {Map<string, string>} plan */
const carsOf = (plan) => new Set(String(plan.get(CARS) ?? '').split(' ').filter((c) => /^\d+$/.test(c)));

/**
 * #2193: why a move of the plan since the go is wholesale, or null for a routine one: a car's touches, depends and settings
 * lines, and cars added or moved out up to half of those the go approved.
 * @param {Map<string, string>} approved @param {Map<string, string>} now @returns {string | null}
 */
export function wholesaleOf(approved, now) {
  const keys = [...new Set([...approved.keys(), ...now.keys()])].filter((k) => approved.get(k) !== now.get(k));
  const owners = keys.filter((k) => OWNERS_INPUT.test(k));
  if (owners.length) return `${owners.join(', ')} changed`;
  const [was, is] = [carsOf(approved), carsOf(now)];
  const changed = [...was].filter((c) => !is.has(c)).length + [...is].filter((c) => !was.has(c)).length;
  if (changed * 2 > was.size) return `${changed} cars added or moved out, more than half of the ${was.size} it approved`;
  const unread = keys.filter((k) => now.get(k) === 'unread');
  return unread.length ? `${unread.join(', ')} could not be read` : null;
}

/** What a go's row says where it names no edit, and why that holds. */
const NO_EDIT = new Map([
  ['none', 'is withdrawn (a go box is unticked): ticking it again gives a fresh go'],
  ['unread', "could not be read at the last ingestion (its edits, the train's issue or the configuration): run it again once GitHub answers; where it stays so, a go box unticked and ticked again gives a fresh go"],
  [NO_HISTORY.row, `cannot be checked: ${NO_HISTORY.unread}`],
]);

/**
 * The recorded go against the plan the rows say now: ok, or why not, in words for the signal's G and the queue. Under
 * RT_AUTOPILOT=full (#2193) a routine move since the go passes, named.
 * @param {Map<string, string>} inputs @param {{ train: number, owners?: string[] | null, autopilot?: 'soft' | 'full' }} o @returns {{ ok: boolean, text: string }}
 */
export function goVerdict(inputs, { train, owners = ownersNow(), autopilot = autopilotNow() }) {
  const now = planNow(inputs);
  const edit = inputs.get(GO_EDIT);
  if (edit == null) return { ok: false, text: `train #${train}'s go is not in the journal yet: the station's next tick records it` };
  const held = NO_EDIT.get(edit);
  if (held) return { ok: false, text: `train #${train}'s go ${held}` };
  const grant = inputs.get(`${GRANT}${edit}`);
  if (grant == null) return { ok: false, text: `train #${train}'s go (edit ${edit}) has no grant row yet: the station's next tick records it` };
  const folded = foldedOf(inputs);
  const refused = refusedAuthor(/ by ([^\s:]+)/.exec(grant)?.[1], owners);
  if (refused) return { ok: false, text: `train #${train}'s go was ${refused}: a fresh go from one of them, ${folded ? `the \`Plan digest: ${digestOf(now)}\` line ticked, since the edits since the go cannot show a box ticked again (${folded})` : 'a box unticked and ticked again'}` };
  if (grant.startsWith('unestablished')) return { ok: false, text: `train #${train}'s go is ${grant}; the plan now is digest ${digestOf(now)}: ${fresh(digestOf(now), folded)}` };
  const recorded = planOf(inputs.get(`${PLAN}${edit}`));
  const approved = recorded && unmarked(recorded, finishedOf(inputs));
  const said = /^digest (\S+) at (\S+) by (\S+)$/.exec(grant);
  if (!approved || !said) return { ok: false, text: `train #${train}'s grant for edit ${edit} cannot be read (${grant.slice(0, 80)})` };
  // #2360: a go that recorded no scope beside a **Tripwire:** expected line reads the scope now as a move, never as its own.
  const moved = movedOf(approved, now);
  const given = `given by @${said[3]} at ${said[2]} (edit ${edit}), plan digest ${said[1]}`;
  if (!moved.length) return { ok: true, text: `${given}, unchanged since` };
  const wholesale = autopilot === 'full' ? wholesaleOf(approved, now) : null;
  if (autopilot === 'full' && !wholesale) return { ok: true, text: `${given}; the plan moved since in routine ways, which RT_AUTOPILOT=full lets pass (#2193): ${moved.join('; ')}` };
  const why = wholesale ? ` RT_AUTOPILOT=full lets a routine move pass, and this one is wholesale: ${wholesale}.` : '';
  return { ok: false, text: `train #${train}'s plan moved after the go of ${said[2]} by @${said[3]} (digest ${said[1]}, now ${digestOf(now)}): ${moved.join('; ')}.${why} ${fresh(digestOf(now), folded)}` };
}

/** @param {string | undefined} json @returns {Map<string, string> | null} */
function planOf(json) {
  try {
    const o = JSON.parse(String(json));
    return o && typeof o === 'object' && !Array.isArray(o) ? new Map(Object.entries(o).map(([k, v]) => [k, String(v)])) : null;
  } catch {
    return null;
  }
}

/** @param {number} train @param {string[]} owners @param {string} why */
const noAuthor = (train, owners, why) => `train #${train}'s go has no author to check: ${why}, and RT_OWNERS names who may give it (${ownersSaid(owners)})`;

/**
 * #1592: the signal's G past its ticked boxes, on the grant the journal recorded, as the words that follow them. No reader,
 * or one that gives none (the journal off), leaves the boxes to decide only while RT_OWNERS is unset (#1979).
 * @param {number} train @param {((train: number) => Map<string, string> | null) | undefined} grant @param {string[] | null} owners
 * @returns {{ ok: boolean, text: string }}
 */
export function recordedGo(train, grant, owners) {
  let recorded;
  try {
    recorded = grant ? grant(train) : null;
  } catch (error) {
    return { ok: false, text: `, and its recorded grant could not be read (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)})` };
  }
  if (recorded == null) return owners ? { ok: false, text: `, but ${noAuthor(train, owners, 'no grant is read here (the journal is off, RT_QUALITY_OFF=1)')}` } : { ok: true, text: '' };
  const v = goVerdict(recorded, { train, owners });
  return { ok: v.ok, text: `${v.ok ? ',' : ', but'} ${v.text}` };
}

/** The train's newest inputs from the write store, for a synchronous caller (the signal). @param {number} train @param {{ read?: typeof querySync }} [o] */
export function goInputsSync(train, { read = querySync } = {}) {
  const sql = trainInputsSql([train]);
  const rows = read(writeStore() === 'sqlite' ? sql.sqlite : sql.bigquery, { from: 'write' });
  return new Map(rows.filter((r) => Number(r.train_issue) === train).map((r) => [String(r.input), String(r.value)]));
}

/**
 * The queue's step: a train's release into main, before anything is merged; a refusal stops it at its start.
 * @param {{ target: string, train: number | null, go?: (o: { train: number, log: (l: string) => void }) => Promise<void>, log: (l: string) => void }} o
 */
export async function goHold({ target, train, go, log }) {
  if (target !== 'main' || !train || !go) return;
  try {
    await go({ train, log });
  } catch (error) {
    throw Object.assign(new Error(`the go: ${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0]}`), { step: 'start' });
  }
}

const INGEST = fileURLToPath(new URL('./ingest.mjs', import.meta.url));

/** @param {NodeJS.ProcessEnv} env */
function stationDir(env) {
  const root = productRoot(env);
  return env.DISPATCH_SOURCE || env.DISPATCH_WORKTREE || dispatcherWorktree(env.DISPATCH_CHECKOUT || (primaryCheckout(root) ?? root), deploymentOf(env));
}

/** #1725 @param {NodeJS.ProcessEnv} [env] @returns {{ dir: string, version: string | null }} */
export function stationOf(env = process.env) {
  const dir = stationDir(env);
  try {
    return { dir, version: fs.readFileSync(path.join(dir, `${systemPrefix(env)}VERSION`), 'utf8').trim() || null };
  } catch {
    return { dir, version: null };
  }
}

/**
 * #1718 L5: the station's own ingest.mjs, whose code and settings recorded the go, run as its own product root (C1); this copy only where the station has none.
 * @param {NodeJS.ProcessEnv} env @returns {string[]}
 */
function stationIngest(env) {
  const station = stationDir(env);
  const file = path.join(station, `${systemPrefix(env)}train/ingest.mjs`);
  return fs.existsSync(file) ? ['env', `RT_PRODUCT_ROOT=${station}`, process.execPath, file] : [process.execPath, INGEST];
}

/** The queue's refresh, one ingestion of `train`'s inputs under the dispatcher's tick lock, so no tick interleaves with it. @param {number} train @param {{ env?: NodeJS.ProcessEnv, wait?: number }} [o] @returns {[string, string[]]} */
export function refreshCommand(train, { env = process.env, wait = 240 } = {}) {
  const [lock, ...wrapper] = lockCommand();
  return [lock, [...wrapper, '-w', String(wait), '-E', '75', path.join(stateDir(), 'dispatch-tick.lock'), ...stationIngest(env), '--refresh', '--train', String(train)]];
}

/** #1855: a tick that holds the lock longer reads the go itself. */
export const FRESH_WAIT_S = 60;

/**
 * #1855: a go just given, read from GitHub into the journal by the queue's refresh, then its verdict in words; never throws.
 * @param {number} train @param {{ env?: NodeJS.ProcessEnv, run?: typeof runner, read?: (train: number) => Map<string, string> }} [o]
 */
export function freshGo(train, { env = process.env, run = runner, read = (n) => goInputsSync(n) } = {}) {
  if (qualityOff(env)) return 'not read: the journal is off here (RT_QUALITY_OFF=1), so the boxes alone decide';
  const [cmd, args] = refreshCommand(train, { env, wait: FRESH_WAIT_S });
  const r = run(cmd, args, { timeout: (FRESH_WAIT_S + 180) * 1000 });
  if (r.status !== 0) return `not read from GitHub into the journal now (${r.status === 75 ? `a tick has held the tick lock for ${FRESH_WAIT_S} s, and reads it itself` : firstLine(r)}): the next tick reads it`;
  try {
    return goVerdict(read(train), { train }).text;
  } catch (error) {
    return `read into the journal, but not read back (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0]})`;
  }
}

/** #2309: the state folder's file of the signal a move to ready read, which the snapshot writer reads beside the ticks'. */
export const OBSERVED_FILE = 'signal-observed.json';

/**
 * #2309: a tick's result without --post (nothing posted, saved or dispatched), in dispatch.mjs parseSignal's shape.
 * @param {{ outcome: string, train?: number | null, line?: string }} r @param {Date} at
 */
export function observationOf(r, at) {
  const line = String(r.line ?? '');
  const own = /^#(\d+) (🟢|🔴|🚑) /u.exec(line);
  return { at: at.toISOString(), train: own ? Number(own[1]) : null, light: own?.[2] ?? (r.outcome === 'idle' ? 'idle' : '?'), reason: line.slice(own?.[0].length ?? 0) };
}

/** freshGo's words for a go it did not read into the journal. */
const NOT_READ = 'not read';

/** @param {string} dir */
function unobserved(dir) {
  fs.rmSync(path.join(dir, OBSERVED_FILE), { force: true });
  return 'not read: the go was not read into the journal, so the next tick reads it';
}

/**
 * #2309: the signal read now and kept in the state folder, nothing posted or dispatched; never throws.
 * @param {() => { at: string, train: number | null, light: string | null, reason: string | null }} observe @param {string} dir
 */
function observed(observe, dir) {
  try {
    const seen = observe();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, OBSERVED_FILE), `${JSON.stringify(seen)}\n`);
    return `${seen.light ?? '?'} ${seen.reason ?? ''}`.trim();
  } catch (error) {
    return `not read now (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0]}): the next tick reads it`;
  }
}

/**
 * #1855: `--set-state`'s refresh once its row is written: a move to ready reads the go just given into the journal and
 * says it, then (#2309) the signal on it, then (#1846) the snapshot is rewritten from both. The dispatcher's own `running` holds the tick lock.
 * @param {number} train @param {string} state
 * @param {{ go?: (train: number) => string, observe?: Parameters<typeof observed>[0] | null, dir?: string, snapshot?: typeof snapshotNow, say?: (line: string) => void }} [o]
 */
export const refreshAfter = (train, state, { go = freshGo, observe = null, dir = stateDir(), snapshot = snapshotNow, say = (w) => process.stderr.write(`== ${w}\n`) } = {}) => async () => {
  const said = state === 'ready' ? go(train) : null;
  if (said != null) say(`#${train}'s go, read from GitHub into the journal first: ${said}`);
  // #2309: a go not read would read red G as fresh: an older observation goes too, and the next tick reads it.
  if (said != null && observe) say(`the signal, read now (no tick, nothing posted): ${said.startsWith(NOT_READ) ? unobserved(dir) : observed(observe, dir)}`);
  return snapshot({ say });
};

/** @param {number} train @param {(sql: string) => Record<string, any>[]} read @param {(train: number) => string} go @returns {string | null} */
function formingGo(train, read, go) {
  let state;
  try {
    state = read(`SELECT state FROM \`{{project}}.{{dataset}}.trains_latest\` WHERE train_issue = ${Number(train)} AND ${ofRepo()}`)[0]?.state;
  } catch (error) {
    return `not read: the journal's trains could not be read (${String(/** @type {any} */ (error)?.message ?? error).split('\n')[0]})`;
  }
  return ['draft', 'ready'].includes(String(state)) ? go(train) : null;
}

/**
 * #1855: `--kick <train>`: a train the start reads a go for (draft or ready) has it read into the journal before the
 * tick, said after the kick's own words; any other train, or the journal off, is kicked as before.
 * @template {{ text: string }} R
 * @param {number | null} train @param {() => R} kick @param {{ env?: NodeJS.ProcessEnv, read?: (sql: string) => Record<string, any>[], go?: (train: number) => string }} [o]
 * @returns {R}
 */
export function kickGo(train, kick, { env = process.env, read = (sql) => querySync(sql, { from: 'write' }), go = (n) => freshGo(n, { env }) } = {}) {
  const said = train && !qualityOff(env) ? formingGo(train, read, go) : null;
  const r = kick();
  return said ? { ...r, text: `${r.text}; #${train}'s go, read from GitHub into the journal first: ${said}` } : r;
}

/** #1592: who gave the go and when, as the signal's green line names it, for the dispatcher's start comment. @param {string | undefined} reason */
export function goSentence(reason) {
  const given = /given by @\S+ at [^\s,)]+/.exec(String(reason ?? ''))?.[0];
  return given ? ` The owner's go was ${given} (#1592).` : '';
}

/** The go's own rows; Authority's grant (#1981) is no go. @param {Map<string, string>} inputs */
const goRecorded =(inputs) => [...inputs.keys()].some((k) => k === GO_EDIT || k.startsWith(GRANT) || k.startsWith(PLAN));

/** #1725 @param {any} error @param {number} train @param {() => { dir: string, version: string | null }} station */
function refreshFailure(error, train, station) {
  const message = String(error?.message ?? error);
  if (!/Unknown option '--refresh'/.test(`${error?.stderr ?? ''}\n${message}`)) return `the plan's inputs could not be ingested again (${message.split('\n')[0].slice(0, 160)}), so the go cannot be checked: run the queue again`;
  const { dir, version } = station();
  return `the station's ingest.mjs (${dir}, ${version ? `v${version}` : 'version unknown'}) has no --refresh, so train #${train}'s recorded go cannot be checked and running the queue again changes nothing: update the station to a release with the go check (#1592), then run the queue again`;
}

/**
 * The release queue's hold into main: a train with a recorded go is refreshed, then its go read from the write store;
 * one with no go row at all (given before #1592), or the journal off, is said, never refreshed (#1725), and held only
 * where RT_OWNERS names who may give the go (#1979).
 * @param {{ train: number, refresh: () => void, read?: (train: number) => Promise<Map<string, string>>, log: (line: string) => void, off?: boolean, station?: () => { dir: string, version: string | null }, owners?: string[] | null }} o
 */
export async function checkGo({ train, refresh, read = (n) => trainInputs(n), log, off = qualityOff(), station = () => stationOf(), owners = ownersNow() }) {
  if (off && owners) throw new Error(noAuthor(train, owners, 'the journal is off here (RT_QUALITY_OFF=1)'));
  if (off) return log('== the go: not checked, the journal is off here (RT_QUALITY_OFF=1)');
  const recorded = goRecorded(await read(train));
  if (!recorded && owners) throw new Error(noAuthor(train, owners, 'no go is recorded for it (a go given before #1592)'));
  if (!recorded) return log(`== the go: not checked: no go recorded for train #${train} (a go given before #1592), so its inputs were not ingested again`);
  if (!owners) log(`== the go: ${OWNERS_UNSET}`);
  try {
    refresh();
  } catch (error) {
    throw new Error(refreshFailure(error, train, station));
  }
  const v = goVerdict(await read(train), { train, owners });
  if (!v.ok) throw new Error(v.text);
  log(`== the go: ${v.text}`);
}
