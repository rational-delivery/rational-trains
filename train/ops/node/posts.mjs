// @ts-check
/** The Factory Center's writing POSTs apart from their HTTP (#2402): a finding's Close or Reopen (#2207), the upgrade screen's hop and its buttons' runs (#2209, #2211, #2399), the one button's run of the whole machine (#2677), and a failed stage handed to a session (#2678). */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readJson, stateDir as stateDirOf, tailOf as fileTail } from '../../../lib/files.mjs';
import { readPin } from '../../../lib/pin.mjs';
import { compareReleases, isRelease } from '../../../lib/release.mjs';
import { isNewer, ownVersion, primaryCheckout } from '../../../lib/settings.mjs';
import { releaseAt } from '../../../lib/system-at.mjs';
import { releasesDir, SYSTEM_FOLDER } from '../../../lib/system-root.mjs';
import { isBehind, isLaid, readRecord } from '../../fetched-release.mjs';
import { LAY_MS, liveCopies, noLogin } from '../../release-fetch.mjs';
import { actOnFinding } from '../../say.mjs';
import { startOf } from '../../status/mcp-sessions.mjs';
import { isUnread, readUpgrade } from '../../upgrade-record.mjs';
import { startUpgrade } from '../../upgrade-start.mjs';
import { copyText } from '../core/components.mjs';
import { ALL, CATCH_UP, catchUpStep, FETCH, inHand, onItsWay } from '../core/upgrade.mjs';
import { FIRST } from '../hub-address.mjs';
import { childEnv } from '../hub.mjs';

/**
 * @typedef {{ code: number | null, out: string, err: string }} Ended
 * @typedef {(command: string, args: string[], o: { cwd: string, timeout: number, root?: string, env?: Record<string, string> }) => Promise<Ended>} Ran
 * @typedef {{ status: number, body: Record<string, unknown> }} Answer
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOP_MS = 600_000;
const STEP_MS = 1_800_000;
/** #2417: the catch-up runs the plugin's refresh, never killed between its removal and its restore, and an update takes longer than STEP_MS (#2677); each of their calls has its own limit. */
const UNKILLED = 0;
const LIMITS = new Map([[CATCH_UP, UNKILLED], ['update', UNKILLED], [FETCH, LAY_MS]]);
const INSTALL = path.resolve(HERE, '../../../bin/install.sh');
const LOG_BYTES = 4000;
const HOP_TOOL = path.resolve(HERE, '../../update-changes.mjs');
/** #2211: the catch-up a button runs is this server's own copy's, whatever the primary checkout holds. */
const CATCH_UP_TOOL = path.resolve(HERE, '../../catch-up.mjs');
/** #2417: once the catch-up ends, the snapshot is written again, so the page reads every part it moved without a reload. */
const SNAPSHOT_TOOL = path.resolve(HERE, '../../snapshot.mjs');
const SNAPSHOT_MS = 300_000;
/** #2678: the session's start is watched to its input box; whether one can start is asked again at most this often, the page reading every five seconds. */
const HAND_MS = 180_000;
const OFFER_MS = 60_000;
const HAND = 'the hand-over to a session';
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
export const runChild = (command, args, { cwd, timeout, root = cwd, env = {} }) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { cwd, timeout, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, RT_PRODUCT_ROOT: root, ...env } });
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

/** The release on origin/main, the plugin's target where the product pins none; null where it is not read. @param {string} dir */
function mainRelease(dir) {
  return releaseAt((rev, file) => {
    const r = spawnSync('git', ['-C', dir, 'show', `${rev}:${file}`], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] });
    return r.status === 0 ? r.stdout : null;
  }, 'origin/main');
}

/**
 * @typedef {{ read: { hop: any, unread: string | null } | null, at: number, reading: Promise<{ hop: any, unread: string | null }> | null, runs: Record<string, any>, running: string | null, partsAt: number, owed: { key: string | null, steps: any[] }, offers: Map<string, { key: string, at: number, ok: boolean }> }} Up  partsAt: the end of the last run after which the snapshot was written again; owed: the last run's hop, by its two releases; offers: by deployment, whether a session can take its failure up
 * @typedef {{ product: string, stateDir: () => string, hub: number | null, log: (line: string) => void, run: Ran, now: () => number, release: typeof mainRelease, home: string, launch: typeof startUpgrade, up: Up }} Ctx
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

/** #2417: the snapshot written again, so the page reads every part that moved. @param {Ctx} c @param {string} after */
async function writeParts(c, after) {
  const wrote = await c.run(process.execPath, [SNAPSHOT_TOOL, '--now'], { cwd: c.product, timeout: SNAPSHOT_MS });
  if (wrote.code !== 0) c.log(`the snapshot is not written again after ${after} (${wrote.code}): ${tailOf(`${wrote.out}\n${wrote.err}`).replaceAll('\n', ' · ') || 'no word'}`);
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
    .then(({ refreshPlan }) => refreshPlan({ root: dir, to: c.release(dir), system: SYSTEM }).argv)
    .then((argv) => argv && copyText(['node', ...argv]))
    .catch(() => null);
  return { checkout: copyText(['git', '-C', dir, 'pull', '--ff-only']), plugin };
}

/** The release the primary checkout holds: its copy's, by the update's own words, or the one its pin names; null where neither is read. @param {string} dir @param {any} update */
function heldIn(dir, update) {
  if (Array.isArray(update.argv)) return versionIn(dir, String(update.argv[1] ?? ''));
  try {
    return readPin(dir)?.release ?? null;
  } catch {
    return null;
  }
}

/** The copy's update, or the pin's move, is no step once the primary checkout holds the target: merged, and pulled there. @param {Ctx} c @param {any} hop */
function withoutMerged(c, hop) {
  const update = hop?.you?.find((/** @type {any} */ s) => s.id === 'update');
  const held = update && heldIn(where(c), update);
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

/**
 * #2677: the button's own start, until its run is on record: `starting` while its process is there, else what it said last.
 * @param {Ctx} c @param {ReturnType<typeof readUpgrade>} run @returns {{ to: string, state: 'starting' | 'failed', why: string | null } | null}
 */
function startOfRun(c, run) {
  const s = c.up.runs[ALL];
  if (!s || run?.live || (run && Date.parse(run.startedAt) >= Date.parse(s.at))) return null;
  if (s.mark && startOf(s.pid) === s.mark) return { to: s.to, state: 'starting', why: null };
  return { to: s.to, state: 'failed', why: (fs.existsSync(s.log) && fileTail(s.log, LOG_BYTES).trim().split('\n').at(-1)) || 'it ended with no word' };
}

/** @param {string} home */
const laidIn = (home) => (fs.existsSync(releasesDir(home)) ? fs.readdirSync(releasesDir(home)).filter((v) => isRelease(v) && isLaid(home, v)) : []);

/**
 * #2677: what the one button stands on: the newest release this machine knows of, whether it is installed, the deployments the
 * button moves and the run on record. Null, so that the hop's own steps are offered, where no release is installed, or where
 * this page's deployment is none the schedule names, which rt upgrade would leave out.
 * @param {Ctx} c @param {any} hop @returns {import('../core/upgrade.mjs').Machine | null}
 */
function machineOf(c, hop) {
  const laid = laidIn(c.home);
  if (!laid.length) return null;
  const run = readUpgrade(c.home);
  const start = startOfRun(c, run);
  const own = (/** @type {string | null} */ deployment) => stateDirOf(c.home, deployment) === c.stateDir();
  const copies = run?.live ? [] : liveCopies({ home: c.home, env: childEnv(process.env) }).copies;
  const mine = run?.live ? Object.keys(run.deployments).find((id) => own(id === FIRST ? null : id)) : copies.filter((d) => own(d.deployment)).map((d) => d.deployment ?? FIRST)[0];
  if (!mine && !run?.live) return null;
  const { newest, failure } = readRecord(c.home);
  const to = /** @type {string} */ ([...laid, newest, hop?.to, run?.to].filter(isRelease).toSorted(compareReleases).at(-1));
  return {
    to, laid: laid.includes(to), own: mine ?? null, run, start, owed: [], sessions: null, offered: [],
    deployments: copies.map(({ deployment, version }) => ({ id: deployment ?? FIRST, version, behind: isBehind(version, to) })),
    failure: failure && !laid.includes(to) && [null, to].includes(failure.version) ? failure.why : null,
  };
}

/**
 * #2677: what the last run's hop asks of a person. The copy is at that release by now, so the hop read today asks nothing.
 * @param {Ctx} c @param {import('../core/upgrade.mjs').Machine} m
 */
async function owedOf(c, m) {
  const e = m.run?.deployments[m.own ?? ''];
  if (e?.state !== 'updated' || !e.from || e.from === e.to) return [];
  const key = `${e.from} → ${e.to}`;
  if (c.up.owed.key !== key) {
    const { hop, unread } = hopOf(c, await c.run(process.execPath, [HOP_TOOL, '--hop', '--json', '--root', c.product, '--from', `v${e.from}`, '--to', `v${e.to}`], { cwd: c.product, timeout: 120_000 }));
    if (!hop) return [{ id: 'owed-unread', text: `Whether ${key} left you a step is not read (${unread}): press Read again`, command: null, button: false }];
    c.up.owed = { key, steps: hop.you };
  }
  return c.up.owed.steps;
}

/** #2677: the sessions behind, as the catch-up lists them, which is loaded here for the reason partCommands gives; null where they are not read. @param {Ctx} c */
async function sessionsOf(c) {
  const dir = where(c);
  const copy = c.release(dir);
  return copy && import('../../catch-up.mjs')
    .then(({ RECONNECT, sessionsLeft }) => sessionsLeft({ home: c.home, env: process.env, state: c.stateDir(), copy, primary: dir }).map((s) => ({ ...s, reconnect: s.needs === RECONNECT })))
    .catch(() => null);
}

/**
 * #2678: the session's own tool on this failed update, by the release it goes to and on the checkout its trial is of: what it says,
 * or null where there is no trial or no such tool. @param {Ctx} c @param {string} id @param {import('../../upgrade-record.mjs').Shown} e @param {string[]} [more]
 * @returns {Promise<{ ok: boolean, why: string | null, attach: string | null } | null>}
 */
async function sessionTool(c, id, e, more = []) {
  const root = e.trial && primaryCheckout(e.trial.path);
  const tool = path.join(releasesDir(c.home), e.to, SYSTEM_FOLDER, 'train', 'upgrade-session.mjs');
  if (!root || !isLaid(c.home, e.to) || !fs.existsSync(tool)) return null;
  const { code, out, err } = await c.run(process.execPath, [tool, '--deployment', id, '--root', root, ...more], { cwd: root, root, timeout: HAND_MS });
  try {
    return JSON.parse(lastLine(out));
  } catch {
    return { ok: false, why: `the session's tool gave no answer: ${lastLine(err) || `it ended with ${code}`}`, attach: null };
  }
}

/** #2678: the failed deployments whose button is drawn: a session could start on them now. @param {Ctx} c @param {import('../core/upgrade.mjs').Machine} m @returns {Promise<string[]>} */
async function offeredOf(c, m) {
  const failed = Object.entries(m.run?.deployments ?? {}).filter(([, e]) => e.state === 'failed' && e.trial && !inHand(e));
  const each = failed.map(async ([id, e]) => {
    const key = `${e.since} ${e.session?.endedAt ?? ''}`;
    const had = c.up.offers.get(id);
    if (had?.key === key && c.now() - had.at < OFFER_MS) return had.ok ? [id] : [];
    const ok = Boolean((await sessionTool(c, id, e, ['--check']))?.ok);
    c.up.offers.set(id, { key, at: c.now(), ok });
    return ok ? [id] : [];
  });
  return (await Promise.all(each)).flat();
}

/** @param {Ctx} c @param {any} hop */
async function machineView(c, hop) {
  const m = machineOf(c, hop);
  if (!m || onItsWay(m)) return m;
  return { ...m, owed: await owedOf(c, m), sessions: await sessionsOf(c), offered: await offeredOf(c, m) };
}

/** #2677: the release the button names, fetched and laid beside the others by the installer; no deployment changes. @param {Ctx} c @param {any} hop */
function fetchRun(c, hop) {
  const m = machineOf(c, hop);
  if (!m || m.laid) return { refused: m ? `${m.to} is installed already` : NONE_INSTALLED };
  return { to: m.to, step: { id: FETCH, command: `RT_VERSION=${m.to} sh ${INSTALL} --release-only` }, run: ['sh', [INSTALL, '--release-only']], env: { RT_VERSION: m.to }, where: c.product, refused: null };
}

/** #2209: the hop's step of this id with a button, its words plain ones of node or bash, never split from its copy text (#2417), and where it runs; else why not. @param {Ctx} c @param {string} id */
async function buttonStep(c, id) {
  const { hop } = await hopRead(c, false);
  if (id === CATCH_UP) return catchUpRun(c, hop);
  if (id === FETCH) return fetchRun(c, hop);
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
  const said = await running;
  const ended = step.id === FETCH ? { ...said, out: noLogin(said.out), err: noLogin(said.err) } : said;
  const { state, why } = stepResult(step.id, ended);
  keepRuns(c, { ...c.up.runs, [step.id]: { to, state, why, at: new Date(c.now()).toISOString() } });
  if (step.id === CATCH_UP) await writeParts(c, 'the catch-up');
  Object.assign(c.up, { running: null, at: 0 });
  c.log(`upgrade step ${step.id} ${state}${ended.code === 0 ? '' : ` (${ended.code})`}: ${why.replaceAll('\n', ' · ')}`);
}

const none = async () => {};
const NONE_INSTALLED = "no release is installed that moves this page's deployment: its steps on this screen update it";

/** Why the button starts nothing now. @param {Ctx} c @param {ReturnType<typeof machineOf>} m */
function refusalOf(c, m) {
  if (!m) return NONE_INSTALLED;
  const on = onItsWay(m);
  if (on) return `an update to ${on.to} runs already: nothing was started`;
  if (!m.laid) return `${m.to} is not installed yet: fetch it first`;
  return c.up.running ? `another step runs: ${c.up.running}` : null;
}

/**
 * #2677: rt upgrade --all of the installed release, detached from this server, which the run itself restarts: the page then reads
 * the run's record alone. @param {Ctx} c @returns {Promise<Answer>}
 */
async function startAll(c) {
  const { hop } = await hopRead(c, false);
  const m = machineOf(c, hop);
  const refused = refusalOf(c, m);
  if (!m || refused) return { status: 409, body: { refused } };
  c.up.running = ALL;
  try {
    const at = new Date(c.now()).toISOString();
    const { pid, log } = await c.launch({ home: c.home, env: childEnv(process.env), to: m.to, args: ['--all'] });
    keepRuns(c, { ...c.up.runs, [ALL]: { to: m.to, state: 'started', why: null, at, pid, mark: startOf(pid), log } });
    c.log(`rt upgrade --all to ${m.to} started (pid ${pid}); its lines are in ${log}`);
    return { status: 202, body: { id: ALL } };
  } catch (error) {
    return { status: 500, body: { refused: `the update did not start (${firstLine(error)})` } };
  } finally {
    c.up.running = null;
  }
}

/**
 * #2209: a button runs the hop's own command for its id, never one from the request, in the primary checkout, one at a time:
 * the answer, and `after`, the run itself, started once the answer is sent. @param {Ctx} c @param {string} id @returns {Promise<Answer & { after: () => Promise<void> }>}
 */
async function start(c, id) {
  if (id === ALL) return { ...(await startAll(c)), after: none };
  const { to, step, run: [file, args] = [], where: cwd, root, env, refused } = await buttonStep(c, id);
  const record = readUpgrade(c.home);
  const on = onItsWay({ run: record, start: startOfRun(c, record) });
  if (on) return { status: 409, body: { refused: `an update to ${on.to} runs already: press this once it has ended` }, after: none };
  if (c.up.running) return { status: 409, body: { refused: `another step runs: ${c.up.running}` }, after: none };
  const at = new Date(c.now()).toISOString();
  if (step && refused) keepRuns(c, { ...c.up.runs, [step.id]: { to, state: 'refused', why: refused, at } });
  if (refused) return { status: 409, body: { refused }, after: none };
  c.up.running = step.id;
  keepRuns(c, { ...c.up.runs, [step.id]: { to, state: 'running', why: null, at } });
  c.log(`upgrade step ${step.id}: ${step.command} in ${cwd}`);
  return { status: 202, body: { id: step.id }, after: () => finish(c, step, to, c.run(file, args, { cwd, timeout: LIMITS.get(step.id) ?? STEP_MS, root, env })) };
}

/**
 * #2678: a failed stage handed to a Claude session: the request names a deployment on record, and the rest is the record's and this
 * machine's. @param {Ctx} c @param {string} id @returns {Promise<Answer>}
 */
async function handOver(c, id) {
  const no = (/** @type {string} */ refused) => ({ status: 409, body: { refused } });
  const record = readUpgrade(c.home);
  const e = record && Object.hasOwn(record.deployments, id) ? record.deployments[id] : null;
  if (!e) return no('no update of this deployment is on record');
  const on = onItsWay({ run: record, start: startOfRun(c, record) });
  if (on) return no(`an update to ${on.to} runs already: press this once it has ended`);
  if (e.state !== 'failed') return no(`the update of ${id} is ${e.state}: only a failed one is handed over`);
  if (c.up.running) return no(`another step runs: ${c.up.running}`);
  c.up.running = HAND;
  try {
    const said = await sessionTool(c, id, e);
    c.log(`the failed update of ${id}: ${said?.ok ? `a session works on it (${said.attach})` : `no session started: ${said?.why ?? 'it left no trial'}`}`);
    if (!said?.ok) return no(said?.why ?? 'the update left no trial for a session to work in: its instruction stands');
    return { status: 202, body: { deployment: id, why: said.why } };
  } finally {
    c.up.offers.delete(id);
    c.up.running = null;
  }
}

/** POST /upgrade's body: a step's id, or the deployment whose failure is handed over, each in a field of its own, so neither reads as the other. @param {Ctx} c @param {any} body @returns {Promise<Answer & { after: () => Promise<void> }>} */
async function asked(c, body) {
  const [step, deployment] = [body?.id, body?.deployment];
  if (typeof step === 'string' && deployment === undefined) return start(c, step);
  if (typeof deployment === 'string' && step === undefined) return { ...(await handOver(c, deployment)), after: none };
  return { status: 400, body: { refused: 'the body is JSON with the step, {"id": "…"}, or with the failed deployment to hand to a session, {"deployment": "…"}' }, after: none };
}

/** #2677: a run that ended since the snapshot was written moved its parts: it is written again, once a run. @param {Ctx} c @param {number} ended */
function partsAfter(c, ended) {
  const written = fs.statSync(path.join(c.stateDir(), 'snapshot.json'), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (ended <= Math.max(written, c.up.partsAt)) return;
  c.up.partsAt = ended;
  void writeParts(c, 'the update');
}

/** GET /upgrade.json's answer. @param {Ctx} c @param {boolean} fresh */
async function view(c, fresh) {
  const ended = Date.parse(readUpgrade(c.home)?.endedAt ?? '') || 0;
  const read = await hopRead(c, fresh || ended > c.up.at);
  partsAfter(c, ended);
  return { ...read, machine: await machineView(c, read.hop), catch_up: catchUpOf(c, read.hop), dir: where(c), commands: await partCommands(c), read_at: new Date(c.up.at).toISOString(), runs: c.up.runs, running: c.up.running };
}

/** #2710: `answer`, or `said` of why the run's record is not read. @template T, S @param {Promise<T>} answer @param {(why: string) => S} said @returns {Promise<T | S>} */
const orUnread = (answer, said) => answer.catch((error) => {
  if (!isUnread(error)) throw error;
  return said(error.message);
});

/** With no machine and no hop in it, so the page keeps the last ones it read. @param {Ctx} c @param {string} unread */
const unreadView = (c, unread) => ({ hop: null, unread, dir: where(c), runs: c.up.runs, running: c.up.running });
/** @param {string} why @returns {Answer & { after: () => Promise<void> }} */
const unreadPress = (why) => ({ status: 409, body: { refused: `${why}: nothing was started` }, after: none });

/**
 * #2209: the upgrade screen's hop, read again at most every HOP_MS (it asks GitHub), and each step a button ran, by id, for
 * the hop's target, kept in the state folder so the restart a step causes keeps it (#2399).
 * @param {{ product: string, stateDir: () => string, hub: number | null, log: (line: string) => void, run?: Ran, now?: () => number, release?: typeof mainRelease, home?: string, launch?: typeof startUpgrade }} o
 */
export function upgradeRuns({ product, stateDir, hub, log, run = runChild, now = Date.now, release = mainRelease, home = os.homedir(), launch = startUpgrade }) {
  /** @type {Ctx} */
  const c = { product, stateDir, hub, log, run, now, release, home, launch, up: { read: null, at: 0, reading: null, runs: {}, running: null, partsAt: 0, owed: { key: null, steps: [] }, offers: new Map() } };
  c.up.runs = restored(readJson(runsFile(c), null));
  return { up: c.up, view: (/** @type {boolean} */ fresh) => orUnread(view(c, fresh), (why) => unreadView(c, why)), start: (/** @type {string} */ id) => orUnread(start(c, id), unreadPress), asked: (/** @type {any} */ body) => orUnread(asked(c, body), unreadPress) };
}
