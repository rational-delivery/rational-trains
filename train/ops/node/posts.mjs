// @ts-check
/** The Factory Center's writing POSTs apart from their HTTP (#2402): a finding's Close or Reopen (#2207), the upgrade screen's hop and its buttons' runs (#2209, #2211, #2399). */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readJson } from '../../../lib/files.mjs';
import { isRelease } from '../../../lib/release.mjs';
import { isNewer, ownVersion, primaryCheckout } from '../../../lib/settings.mjs';
import { systemPrefix } from '../../../lib/system-root.mjs';
import { actOnFinding } from '../../say.mjs';
import { copyText } from '../core/components.mjs';
import { CATCH_UP, catchUpStep } from '../core/upgrade.mjs';

/**
 * @typedef {{ code: number | null, out: string, err: string }} Ended
 * @typedef {(command: string, args: string[], o: { cwd: string, timeout: number, root?: string }) => Promise<Ended>} Ran
 * @typedef {{ status: number, body: Record<string, unknown> }} Answer
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOP_MS = 600_000;
const STEP_MS = 1_800_000;
/** #2417: the catch-up runs the plugin's refresh, never killed between its removal and its restore; each of its calls has its own limit. */
const UNKILLED = 0;
const HOP_TOOL = path.resolve(HERE, '../../update-changes.mjs');
/** #2211: the catch-up a button runs is this server's own copy's, whatever the primary checkout holds. */
const CATCH_UP_TOOL = path.resolve(HERE, '../../catch-up.mjs');
/** #2417: once the catch-up ends, the snapshot is written again, so the page reads every part it moved without a reload. */
const SNAPSHOT_TOOL = path.resolve(HERE, '../../snapshot.mjs');
const SNAPSHOT_MS = 300_000;
const SYSTEM = path.resolve(HERE, '../../..');
const STOPPED = 'this server stopped while the step ran: its result is not known; run it again';

/** @param {unknown} error */
export const firstLine = (error) => String(/** @type {any} */ (error)?.message ?? error).split('\n')[0];

/**
 * #2207: a finding's Close or Reopen through say.mjs's actOnFinding(), of the finding as the last health read gave it.
 * @param {any} body @param {any} health @param {{ dir: string, log: (line: string) => void, act?: typeof actOnFinding }} o @returns {Promise<Answer>}
 */
export async function findingAnswer(body, health, { dir, log, act = actOnFinding }) {
  if (typeof body?.id !== 'string' || !['close', 'reopen'].includes(body?.action)) return { status: 400, body: { refused: 'the body is JSON with the action and the finding: {"action": "close" | "reopen", "id": "…", "reason": "…"}' } };
  try {
    const acted = await act({ action: body.action, id: body.id, reason: body.reason ?? null, health: health?.ok ? health.data : null, dir });
    if ('refused' in acted) return { status: 409, body: { refused: acted.refused } };
    log(`finding ${acted.finding}: ${acted.action} ${acted.id} put in the inbox; ${acted.kicked}`);
    return { status: 201, body: { id: acted.id, finding: acted.finding, action: acted.action } };
  } catch (error) {
    return { status: 500, body: { refused: `the request was not sent (${firstLine(error)})` } };
  }
}

/** A child's output and its exit, run as the product at `root`. @type {Ran} */
export const runChild = (command, args, { cwd, timeout, root = cwd }) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { cwd, timeout, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, RT_PRODUCT_ROOT: root } });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (error) => resolve({ code: null, out, err: error.message }));
    child.on('close', (code) => resolve({ code, out, err }));
  });

/** @param {string} text */
const lastLine = (text) => String(text).trim().split('\n').filter(Boolean).at(-1)?.replace(/^update-changes: /, '') ?? '';

/** A refusal's own last lines, never the summary's empty "What is left for you: nothing". @param {string} text */
function tailOf(text) {
  const lines = String(text).split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.at(-1) === 'nothing' && lines.at(-2) === 'What is left for you:') lines.splice(-2);
  return lines.slice(-8).join('\n');
}

/** update.mjs's own "What is left for you" block, whole, where it leaves something (its pull request open); else null. @param {string} out */
function leftOf(out) {
  const lines = String(out).split('\n');
  const at = lines.lastIndexOf('What is left for you:');
  const left = at < 0 ? [] : lines.slice(at + 1).map((l) => l.trim()).filter(Boolean);
  return left.length && left[0] !== 'nothing' ? ['What is left for you:', ...left].join('\n') : null;
}

/** #2211: the catch-up's whole account, each session behind a line; its exit 3, main short of the release asked for, waits. @param {number | null} code @param {string} out @param {string} err */
export const caughtUp = (code, out, err) => ({ state: code === 0 ? 'done' : code === 3 ? 'waiting' : 'refused', why: [out, code === 0 || code === 3 ? '' : err].map((t) => String(t).trim()).filter(Boolean).join('\n') || `ended with ${code}` });

/** A step's state and words once it ended. @param {string} id @param {Ended} ended */
function stepResult(id, { code, out, err }) {
  if (id === CATCH_UP) return caughtUp(code, out, err);
  const left = leftOf(out);
  return { state: code !== 0 ? 'refused' : left ? 'waiting' : 'done', why: left ?? ((code !== 0 ? tailOf(`${out}\n${err}`) : lastLine(out)) || `ended with ${code}`) };
}

/** #2209: from the release this deployment's activation runs while it has not reached this copy's, as the #2210 notice reads it. @param {unknown} activated @param {string | null} own */
const fromRelease = (activated, own) => (isRelease(activated) && own && isNewer(own, activated) ? ['--from', `v${activated}`] : []);

/** #2399: a run its server stopped under is never read as running. @param {Record<string, any> | null} runs */
const restored = (runs) => Object.fromEntries(Object.entries(runs ?? {}).map(([id, r]) => [id, r?.state === 'running' ? { ...r, state: 'refused', why: STOPPED } : r]));

/** The release on origin/main, the plugin's target where the product pins none; null where it is not read. @param {string} dir @param {string} prefix */
function mainRelease(dir, prefix) {
  const r = spawnSync('git', ['-C', dir, 'show', `origin/main:${prefix}VERSION`], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] });
  const v = r.status === 0 ? String(r.stdout).trim() : '';
  return isRelease(v) ? v : null;
}

/**
 * @typedef {{ read: { hop: any, unread: string | null } | null, at: number, reading: Promise<{ hop: any, unread: string | null }> | null, runs: Record<string, any>, running: string | null }} Up
 * @typedef {{ product: string, stateDir: () => string, hub: number | null, log: (line: string) => void, run: Ran, prefix: () => string, now: () => number, release: typeof mainRelease, up: Up }} Ctx
 */

/** @param {Ctx} c */
const runsFile = (c) => path.join(c.stateDir(), 'upgrade-runs.json');

/** @param {Ctx} c @param {Record<string, any>} runs */
function keepRuns(c, runs) {
  c.up.runs = runs;
  try {
    fs.mkdirSync(c.stateDir(), { recursive: true });
    fs.writeFileSync(`${runsFile(c)}.${process.pid}`, JSON.stringify(runs));
    fs.renameSync(`${runsFile(c)}.${process.pid}`, runsFile(c));
  } catch (error) {
    c.log(`the upgrade steps' results are not kept in ${runsFile(c)}: ${firstLine(error)}`);
  }
}

/** @param {Ctx} c */
const where = (c) => primaryCheckout(c.product) ?? c.product;
/** @param {string} dir @param {string} script */
const versionIn = (dir, script) => ownVersion(path.join(dir, path.dirname(path.dirname(script)), 'VERSION'));
/** #2417: the catch-up's words, the same for its button and its copy text, which a terminal runs from any folder. @param {string | null} to */
const catchUpWords = (to) => [CATCH_UP_TOOL, ...(to ? ['--to', to] : [])];
/** @param {Ctx} c @param {any} hop */
const catchUpOf = (c, hop) => catchUpStep(copyText(['node', ...catchUpWords(hop?.to ?? null)], where(c)), hop?.to ?? null, Boolean(hop?.you?.some((/** @type {any} */ s) => s.id === 'update')));

/**
 * #2417: the parts' commands, each with its folder: the checkout's fast-forward, and the plugin's refresh by the plan the catch-up
 * runs, loaded here, never at the server's start, whose copy may lack the refresh's own imports. @param {Ctx} c
 */
async function partCommands(c) {
  const dir = where(c);
  const plugin = await import('../../../lib/plugin-refresh.mjs')
    .then(({ refreshPlan }) => refreshPlan({ root: dir, to: c.release(dir, c.prefix()), system: SYSTEM }).argv)
    .then((argv) => argv && copyText(['node', ...argv]))
    .catch(() => null);
  return { checkout: copyText(['git', '-C', dir, 'pull', '--ff-only']), plugin };
}

/** The copy's update is no step once the primary checkout holds the target: merged, and pulled there. @param {Ctx} c @param {any} hop */
function withoutMerged(c, hop) {
  const update = hop?.you?.find((/** @type {any} */ s) => s.id === 'update' && Array.isArray(s.argv));
  const held = update && versionIn(where(c), String(update.argv[1] ?? ''));
  return held && !isNewer(hop.to, held) ? { ...hop, you: hop.you.filter((/** @type {any} */ s) => s !== update) } : hop;
}

/** update-changes.mjs's answer: its hop, else why it was not read. @param {Ctx} c @param {Ended} ended */
function hopOf(c, { code, out, err }) {
  let hop = null;
  try {
    hop = code === 0 ? withoutMerged(c, JSON.parse(out)) : null;
  } catch {
    hop = null;
  }
  return hop ? { hop, unread: null } : { hop: null, unread: lastLine(err) || `update-changes.mjs ended with ${code}` };
}

/** @param {Ctx} c @param {boolean} fresh */
function hopRead(c, fresh) {
  const { up } = c;
  if (up.reading) return up.reading;
  if (!fresh && up.read && c.now() - up.at < HOP_MS) return Promise.resolve(up.read);
  const from = fromRelease(readJson(path.join(c.stateDir(), 'activation.json'), null)?.version, ownVersion());
  up.reading = c.run(process.execPath, [HOP_TOOL, '--hop', '--json', '--root', c.product, ...from], { cwd: c.product, timeout: 120_000 }).then((ended) => {
    Object.assign(up, { read: hopOf(c, ended), at: c.now(), reading: null });
    return up.read;
  });
  return up.reading;
}

/** #2211: the catch-up, offered beside the hop, runs this copy's file; under a hub it leaves this server's restart to the hub. @param {Ctx} c @param {any} hop */
function catchUpRun(c, hop) {
  const step = catchUpOf(c, hop);
  const [file, ...rest] = catchUpWords(step.to);
  return { to: step.to, step, run: [process.execPath, [file, ...(c.hub ? ['--in-page'] : []), ...rest]], where: where(c), root: c.product, refused: null };
}

/** #2209: the hop's step of this id with a button, its words plain ones of node or bash, never split from its copy text (#2417), and where it runs; else why not. @param {Ctx} c @param {string} id */
async function buttonStep(c, id) {
  const { hop } = await hopRead(c, false);
  if (id === CATCH_UP) return catchUpRun(c, hop);
  const at = where(c);
  const step = hop?.you?.find((/** @type {any} */ s) => s.id === id && s.button && Array.isArray(s.argv));
  const words = step?.argv ?? [];
  if (!step || !['node', 'bash'].includes(words[0]) || !words.every((/** @type {unknown} */ w) => typeof w === 'string' && /^[\w./@=-]+$/.test(w))) return { refused: `no step ${id} with a button in the hop${hop ? ` ${hop.from} → ${hop.to}` : ''}` };
  const held = versionIn(at, words[1]);
  const refused = step.id !== 'update' && held !== hop.to ? `the primary checkout holds ${held ?? 'no release'}, not ${hop.to}, whose step this is: bring it to ${hop.to} first, ${catchUpOf(c, hop).label} on this screen` : null;
  return { to: hop.to, step, run: [words[0] === 'node' ? process.execPath : 'bash', words.slice(1)], where: at, refused };
}

/** @param {Ctx} c @param {any} step @param {string} to @param {Promise<Ended>} running */
async function finish(c, step, to, running) {
  const ended = await running;
  const { state, why } = stepResult(step.id, ended);
  keepRuns(c, { ...c.up.runs, [step.id]: { to, state, why, at: new Date(c.now()).toISOString() } });
  if (step.id === CATCH_UP) {
    const wrote = await c.run(process.execPath, [SNAPSHOT_TOOL, '--now'], { cwd: c.product, timeout: SNAPSHOT_MS });
    if (wrote.code !== 0) c.log(`the snapshot is not written again after the catch-up (${wrote.code}): ${tailOf(`${wrote.out}\n${wrote.err}`).replaceAll('\n', ' · ') || 'no word'}`);
  }
  Object.assign(c.up, { running: null, at: 0 });
  c.log(`upgrade step ${step.id} ${state}${ended.code === 0 ? '' : ` (${ended.code})`}: ${why.replaceAll('\n', ' · ')}`);
}

const none = async () => {};

/**
 * #2209: a button runs the hop's own command for its id, never one from the request, in the primary checkout, one at a time:
 * the answer, and `after`, the run itself, started once the answer is sent. @param {Ctx} c @param {string} id @returns {Promise<Answer & { after: () => Promise<void> }>}
 */
async function start(c, id) {
  const { to, step, run: [file, args] = [], where: cwd, root, refused } = await buttonStep(c, id);
  if (c.up.running) return { status: 409, body: { refused: `another step runs: ${c.up.running}` }, after: none };
  const at = new Date(c.now()).toISOString();
  if (step && refused) keepRuns(c, { ...c.up.runs, [step.id]: { to, state: 'refused', why: refused, at } });
  if (refused) return { status: 409, body: { refused }, after: none };
  c.up.running = step.id;
  keepRuns(c, { ...c.up.runs, [step.id]: { to, state: 'running', why: null, at } });
  c.log(`upgrade step ${step.id}: ${step.command} in ${cwd}`);
  return { status: 202, body: { id: step.id }, after: () => finish(c, step, to, c.run(file, args, { cwd, timeout: step.id === CATCH_UP ? UNKILLED : STEP_MS, root })) };
}

/** GET /upgrade.json's answer. @param {Ctx} c @param {boolean} fresh */
async function view(c, fresh) {
  const read = await hopRead(c, fresh);
  return { ...read, catch_up: catchUpOf(c, read.hop), dir: where(c), commands: await partCommands(c), read_at: new Date(c.up.at).toISOString(), runs: c.up.runs, running: c.up.running };
}

/**
 * #2209: the upgrade screen's hop, read again at most every HOP_MS (it asks GitHub), and each step a button ran, by id, for
 * the hop's target, kept in the state folder so the restart a step causes keeps it (#2399).
 * @param {{ product: string, stateDir: () => string, hub: number | null, log: (line: string) => void, run?: Ran, prefix?: () => string, now?: () => number, release?: typeof mainRelease }} o
 */
export function upgradeRuns({ product, stateDir, hub, log, run = runChild, prefix = systemPrefix, now = Date.now, release = mainRelease }) {
  /** @type {Ctx} */
  const c = { product, stateDir, hub, log, run, prefix, now, release, up: { read: null, at: 0, reading: null, runs: {}, running: null } };
  c.up.runs = restored(readJson(runsFile(c), null));
  return { up: c.up, view: (/** @type {boolean} */ fresh) => view(c, fresh), start: (/** @type {string} */ id) => start(c, id) };
}
