// @ts-check
// #1981: the release queue's last check before a merge, the train's Authority (train/authority.mjs). Given, the queue
// merges; else it publishes the tested candidate on the PR, journals it in one step per PR with the target it was tested
// on, frees the car's lane, and returns held: nothing merged, nothing failed.
import { ownLogin } from '../lib/code-host/words.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { gcloudToken, manualStepRow } from '../quality/journal.mjs';
import { qualityOff } from '../quality/record.mjs';
import { authorityOf, BOX_ALONE, MERGE_STEP, mergeTitle } from './authority.mjs';
import { firstLine, runner } from '../lib/command-result.mjs';
import { carEndLeases, trainInputs } from './lease.mjs';
import { nextAddedId } from './manual-step.mjs';
import { checkGo, FRESH_WAIT_S, ownersNow, refreshCommand } from './plan-digest.mjs';
import { publishHead } from './queue-ci.mjs';
import { carIssue } from './queue-notes.mjs';
import { readJournal } from './render.mjs';
import { authorityOnIssue } from './signal.mjs';
import { journalSteps, writeSteps } from './tripwire.mjs';

/** @typedef {import('./render.mjs').Step} Step */
/** @typedef {(cmd: string, args: string[], opts?: object) => string} Sh */
/** @typedef {{ step: string | null, candidate: string, target: string, tested: string, ref: string | null, why: string }} Held */
/** @typedef {(rows: Record<string, any>[]) => Promise<{ ok: boolean, error?: string }>} Write */
/** @typedef {{ ok: boolean, text: string }} Verdict */
/**
 * @typedef {{ train: number, env?: NodeJS.ProcessEnv, owners?: string[] | null, own?: string | null, inputs?: (train: number) => Promise<Map<string, string>>, refresh?: (train: number) => string | null,
 *   steps?: (train: number) => Promise<Step[]>, write?: Write, leases?: (o: { train: number, car: number, reason: string }) => Promise<string[]>,
 *   go?: (o: { train: number, log: (line: string) => void }) => Promise<void>, now?: () => string, onIssue?: (train: number) => boolean }} HoldOptions
 */
/** @typedef {Required<Omit<HoldOptions, 'env'>> & { off: boolean, read: Promise<Step[]> | null, resumed: { mine: Step, v: Verdict } | null }} Hold */

const SHAS = /^candidate ([0-9a-f]{40}) tested on (\S+) at ([0-9a-f]{40})$/;

const why = (/** @type {unknown} */ error) => String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].slice(0, 160);
const stop = (/** @type {string} */ text) => Object.assign(new Error(`Authority: ${text}`), { step: 'Authority', merged: false });

/** @param {Step[]} steps @param {number} pr */
const stepOfPr = (steps, pr) => steps.find((s) => Number(MERGE_STEP.exec(String(s.title ?? ''))?.[1]) === pr) ?? null;

/**
 * The cars whose merge waits for the owner, each with when its step was last written, from the train's open steps; the
 * journal's read copy is enough, the queue having freed the lane itself.
 * @param {number} train @param {{ steps?: (train: number) => Promise<Step[]> }} [o] @returns {Promise<Map<number, string | null>>}
 */
export async function parkedCars(train, { steps = async (n) => (await readJournal([n], { token: gcloudToken() })).steps.get(n) ?? [] } = {}) {
  const open = (await steps(train)).filter((s) => s.status === 'open');
  return new Map(open.map((s) => /** @type {[number, string | null]} */ ([Number(MERGE_STEP.exec(String(s.title ?? ''))?.[2]), s.recordedAt])).filter(([car]) => car > 0));
}

/** One ingestion of the train from GitHub, so a box just ticked counts; null once done, else why not. @param {number} train */
function refreshed(train) {
  const [cmd, args] = refreshCommand(train, { wait: FRESH_WAIT_S });
  const r = runner(cmd, args, { timeout: (FRESH_WAIT_S + 180) * 1000 });
  return r.status === 0 ? null : r.status === 75 ? `a tick has held the tick lock for ${FRESH_WAIT_S} s` : firstLine(r);
}

/** The go's digest read again from GitHub before a parked merge goes on (#1592). @param {{ train: number, log: (line: string) => void }} o */
function goAgain({ train, log }) {
  const refresh = () => {
    const r = runner(...refreshCommand(train), { timeout: 420_000 });
    if (r.status !== 0) throw Object.assign(new Error(firstLine(r)), { stderr: r.stderr });
  };
  return checkGo({ train, refresh, log });
}

/** With the journal off, the box on the train's issue alone, where no account of the factory's own may have ticked it (#2963); unread, nothing merges. @param {Pick<Hold, 'train' | 'onIssue' | 'own'>} h @returns {Verdict} */
function boxVerdict({ train, onIssue, own }) {
  let ticked;
  try {
    ticked = onIssue(train);
  } catch (error) {
    throw stop(`train #${train}'s issue could not be read (${why(error)}): nothing was merged; run the queue again`);
  }
  const off = 'the journal is off here, RT_QUALITY_OFF=1';
  if (ticked && own != null) return { ok: false, text: `${BOX_ALONE} (${off}: the owner merges it by hand)` };
  return ticked ? { ok: true, text: `its box is ticked (${off}: the box alone decides)` } : { ok: false, text: `Authority is unticked (${off}: no step records the wait, and the owner merges it by hand)` };
}

/** @param {HoldOptions} o @returns {Hold} */
function holdOf({ train, env = process.env, owners = ownersNow(), own = ownLogin(), inputs = trainInputs, refresh = refreshed, steps = journalSteps, write = writeSteps, leases = carEndLeases, go = goAgain, now = () => new Date().toISOString(), onIssue = authorityOnIssue }) {
  return { train, off: qualityOff(env), owners, own, inputs, refresh, steps, write, leases, go, now, onIssue, read: null, resumed: null };
}

/** The train's steps, read once until the next park. @param {Hold} h */
const allOf = (h) => (h.read ??= h.off ? Promise.resolve([]) : h.steps(h.train));

/**
 * The rows' Authority after one ingestion of the train from GitHub, so a box ticked or unticked since the station's last
 * tick counts either way; that ingestion failing, the rows as they are decide.
 * @param {Hold} h @param {(line: string) => void} log @returns {Promise<Verdict>}
 */
async function verdictOf(h, log) {
  if (h.off) return boxVerdict(h);
  const failed = h.refresh(h.train);
  if (failed) log(`== Authority: train #${h.train} was not read from GitHub again (${failed}): the journal's rows decide`);
  try {
    return authorityOf(await h.inputs(h.train), { owners: h.owners, own: h.own });
  } catch (error) {
    throw stop(`train #${h.train}'s inputs could not be read from the journal (${why(error)}): nothing was merged; run the queue again`);
  }
}

/** A release into `main` had its go read again at its start (goHold). @param {Hold} h @param {Verdict} v @param {{ pr: number, target: string, log: (line: string) => void }} o */
async function givenOn(h, v, { pr, target, log }) {
  log(`== Authority: ${v.text}`);
  const mine = stepOfPr(await allOf(h).catch((error) => (log(`!! Authority: train #${h.train}'s steps could not be read (${why(error)}): a parked step of PR #${pr} stays open until the owner marks it done`), [])), pr);
  if (mine?.status !== 'open') return null;
  try {
    if (target !== 'main') await h.go({ train: h.train, log });
  } catch (error) {
    throw stop(`its step ${mine.stepId} waits on the go: ${why(error)}; nothing was merged`);
  }
  h.resumed = { mine, v };
  log(`== Authority: PR #${pr} goes on from its parked candidate; its step ${mine.stepId} is marked done once the merge is confirmed`);
  return null;
}

/** @param {Hold} h @param {{ mine: Step | null, pr: number, car: number | null, shas: string, log: (line: string) => void }} o @returns {Promise<string>} */
async function openedOn(h, { mine, pr, car, shas, log }) {
  if ((mine?.status === 'open' && mine.why === shas) || mine?.status === 'dropped') {
    log(`== Authority: its step ${mine.stepId} is ${mine.status === 'open' ? 'open already, for this candidate' : `dropped by the owner${mine.why ? ` (${mine.why})` : ''}: it stays held, and is not opened again`}`);
    return mine.stepId;
  }
  const { id, ordinal } = mine ? { id: mine.stepId, ordinal: mine.ordinal } : nextAddedId(await allOf(h), h.train);
  const at = h.now();
  const since = mine?.status === 'open' ? (mine.ts ?? at) : at;
  const row = manualStepRow({ train: h.train, step: id, status: 'open', issue: h.train, ordinal, title: mergeTitle(pr, car, h.train), why: shas, owner: h.owners?.length ? h.owners.join(',') : 'owner', ts: since, kind: 'decision', source: 'authority', recordedAt: at });
  const wrote = await h.write([row]).catch((error) => ({ ok: false, error: why(error) }));
  if (!wrote.ok) throw stop(`its step ${id} could not be written (${wrote.error}): nothing was merged; run the queue again`);
  return id;
}

/**
 * A parked candidate unchanged, on a target that has not moved, passed its tests already.
 * @param {Hold} h @param {{ pr: number, target: string, head: string, testedTarget: string, log: (line: string) => void }} o
 */
async function testedOn(h, { pr, target, head, testedTarget, log }) {
  const mine = stepOfPr(await allOf(h).catch(() => []), pr);
  const said = mine?.status === 'open' ? SHAS.exec(String(mine.why ?? '')) : null;
  if (!mine || !said || said[1] !== head || said[2] !== target || said[3] !== testedTarget) return null;
  const line = `tests: skipped, the parked candidate ${head.slice(0, 8)} passed them on ${target} at ${testedTarget.slice(0, 8)} (#1981)`;
  log(`== ${line}`);
  return { run: `parked ${mine.stepId}`, sha: head, line };
}

/**
 * Null lets the merge go on; else the candidate is published, journalled and its lane freed.
 * @param {Hold} h @param {{ pr: number, target: string, head: string, testedTarget: string, prHead: { branch: string, title: string, local: string }, run: import('./queue-ci.mjs').Run, sh: Sh, host?: import('../lib/code-host/port.mjs').CodeHost, log: (line: string) => void }} o
 * @returns {Promise<Held | null>}
 */
async function parkOn(h, { pr, target, head, testedTarget, prHead, run, sh, host, log }) {
  // #2060: the steps are read again after the tests, so one the owner added or dropped meanwhile keeps its id and word.
  h.read = null;
  const v = await verdictOf(h, log);
  if (v.ok) return givenOn(h, v, { pr, target, log });
  const mine = h.off ? null : stepOfPr(await allOf(h).catch((error) => { throw stop(`train #${h.train}'s steps could not be read (${why(error)}): nothing was merged; run the queue again`); }), pr);
  const ref = run.pushing ? (run.candidate?.ref ?? null) : publishHead({ sh, pr, head, run, host });
  run.candidate = { sha: head, ref: ref ?? '' };
  const car = target === 'main' ? null : carIssue(prHead);
  const step = h.off ? null : await openedOn(h, { mine, pr, car, shas: `candidate ${head} tested on ${target} at ${testedTarget}`, log });
  if (car) for (const line of await h.leases({ train: h.train, car, reason: `as car #${car} waits for the owner's merge` })) log(`== lease: ${line}`);
  const clear = step ? `tick Authority under Before the start and run the queue again, or merge it by hand and run \`node ${systemPrefix()}train/manual-step.mjs --train ${h.train} --done ${step}\`` : 'the owner merges it by hand';
  log(`== held for the owner's merge (exit 3): ${v.text}; the candidate ${head.slice(0, 12)}, tested on ${target} at ${testedTarget.slice(0, 8)}, is PR #${pr}'s head${step ? `, journalled as step ${step}` : ''}; ${clear}. Nothing was merged`);
  return { step, candidate: head, target, tested: testedTarget, ref, why: v.text };
}

/** After the merge is confirmed: the resumed step is done. Never throws, the PR being merged. @param {Hold} h @param {{ pr: number, log: (line: string) => void }} o */
async function mergedOn(h, { pr, log }) {
  if (!h.resumed) return;
  const { mine, v } = h.resumed;
  h.resumed = null;
  const at = h.now();
  const wrote = await Promise.resolve()
    .then(() => h.write([manualStepRow({ train: h.train, step: mine.stepId, status: 'done', issue: mine.issue, ordinal: mine.ordinal, title: mine.title, why: `Authority ${v.text}: the queue merged it`, owner: mine.owner, ts: at, kind: mine.kind, source: 'authority', recordedAt: at })]))
    .catch((error) => ({ ok: false, error: why(error) }));
  log(wrote.ok ? `== Authority: its step ${mine.stepId} is done, PR #${pr} merged` : `!! Authority: its step ${mine.stepId} was not marked done (${wrote.error}): PR #${pr} is merged, and the owner marks it done`);
}

/** The queue's hook for `train`: `tested` before its tests, `park` after its last check, `merged` once the merge is confirmed. @param {HoldOptions} o */
export function authorityHold(o) {
  const h = holdOf(o);
  return {
    /** @param {Parameters<typeof testedOn>[1]} x */
    tested: (x) => testedOn(h, x),
    /** @param {Parameters<typeof parkOn>[1]} x */
    park: (x) => parkOn(h, x),
    /** @param {Parameters<typeof mergedOn>[1]} x */
    merged: (x) => mergedOn(h, x),
  };
}

/** The train issue's line for a held car or release. @param {number} pr @param {Held} held */
export function heldComment(pr, held) {
  const next = held.step ? `Its step ${held.step} waits for the owner: tick Authority under Before the start, and the queue merges it when run again; or merge it by hand and mark the step done.` : 'The owner merges it by hand.';
  return `**Held for the owner's merge (#1981):** PR #${pr}, its candidate \`${held.candidate.slice(0, 12)}\` tested on ${held.target} at \`${held.tested.slice(0, 8)}\` and published on the PR: ${held.why}. ${next}`;
}
