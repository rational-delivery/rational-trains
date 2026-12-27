#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/gemini-agy.mjs --pr <N> [--focus "..."] [--timeout <s>] [--detach]
// Gemini reviews one open PR's pushed head in Antigravity on this machine (lib/agy.mjs): round 1, never gating (#2096).
// --detach writes the start marker, runs the review apart (its log beside the marker) and returns in seconds; the run it
// starts is handed --execution, --started-at and --head. A run that is no review keeps its FAIL verdict all the same,
// and ends "gemini-agy: no review ran (exit 1)".
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { keepVerdict } from './cloud-run.mjs';
import { runAgy } from './lib/agy.mjs';
import { checkReport, NO_FINDINGS } from './lib/check-quotes.mjs';
import { renderComment } from './lib/comment.mjs';
import { renamesOf } from './lib/diff.mjs';
import { TIMEOUT_SECONDS } from './lib/direct.mjs';
import { costOf, listPrice } from './lib/gemini-rates.mjs';
import { reviewHappened, sideNotesOf } from './lib/ladder.mjs';
import { promptFor } from './lib/local-review.mjs';
import { isMain, runMain } from '../lib/main.mjs';
import { refuseBeyondLadder, withPrCheckout } from './lib/pr-checkout.mjs';
import { reviewFacts } from './lib/prompt.mjs';
import { reviewerSetting } from './lib/reviewer-settings.mjs';
import { carIssueOf } from '../lib/car-issue.mjs';
import { methodologyVersion } from '../lib/methodology.mjs';
import { ownProvenance } from '../lib/provenance.mjs';
import { reviewsDir } from '../lib/reviewers.mjs';
import { rtVersion } from '../lib/version.mjs';
import { runRow } from '../quality/gemini-runs.mjs';
import { ghText } from '../quality/gh.mjs';
import { record } from '../quality/record.mjs';
import { refreshTrainStatus } from '../quality/refresh.mjs';
import { reviewEvent } from '../quality/reviews.mjs';
import { lastRoundOf } from '../train/settings.mjs';

const NAME = 'gemini';
const SOURCE = 'agy';
const SCRIPT = fileURLToPath(import.meta.url);
const SHA = /^[0-9a-f]{40}$/;

/**
 * @typedef {{ pr: number, focus?: string, model: string, effort: string, timeoutSeconds: number, allowOtherHead?: boolean, execution?: string | null, startedAt?: string | null, head?: string | null }} Ask
 * @typedef {{ dir: string, write: typeof record, refresh: (pr: number) => unknown, gh: (args: string[], input?: string) => string, agy?: Record<string, unknown>, run?: typeof runAgy }} Deps
 * @typedef {{ pr: number, execution: string, head: string, startedAt: string, car: number | null }} Run
 * @typedef {{ owner: string, pid: number, startedAt: string, timeoutSeconds: number }} Hold
 */

/** @param {number} pr @param {string} head @param {string} startedAt */
export const runKey = (pr, head, startedAt) => `gemini-agy-${Number(pr)}-${String(head).slice(0, 12)}-${Date.parse(startedAt)}`;
/** @param {number} pr @param {string} dir */
export const markerFile = (pr, dir) => path.join(dir, `${NAME}-${pr}.start.json`);
/** @param {number} pr @param {string} dir */
export const logFile = (pr, dir) => path.join(dir, `${NAME}-${pr}.log`);
/** @param {number} pr @param {string} dir */
export const lockFile = (pr, dir) => path.join(dir, `${NAME}-${pr}.lock`);

/** A model with no row would cost nothing in the journal: refused before agy starts, as deploy.sh refuses the job's. @param {string} model */
const unpriced = (model) => (listPrice(model) ? null : `${model} has no price in quality/rates/catalog.json: agy was not started`);

/** @param {unknown} error */
const firstLine = (error) => String(/** @type {any} */ (error)?.message ?? error ?? '').trim().split('\n')[0].slice(0, 300);
/** @param {string | null | undefined} text */
const tailOf = (text) => String(text ?? '').split('\n').filter((l) => l.trim()).slice(-15).join('\n').slice(-2000);

/** A holder whose process is gone, or past its budget and five minutes, holds nothing. @param {Hold | null} held */
function holds(held) {
  if (!held) return false;
  try {
    process.kill(held.pid, 0);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ESRCH') return false;
  }
  return Date.now() - Date.parse(held.startedAt) < ((Number(held.timeoutSeconds) || TIMEOUT_SECONDS) + 300) * 1000;
}

/** @param {string} file @returns {Hold | null} */
const heldIn = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

/**
 * One run of a PR at a time, claimed atomically (#2096, C1): two would share one checkout and bill twice. A dead
 * holder's lock is renamed aside, which one claimant alone can do, before the create is tried again.
 * @param {number} pr @param {string} dir @param {Hold} hold
 */
function claim(pr, dir, hold) {
  fs.mkdirSync(dir, { recursive: true });
  const file = lockFile(pr, dir);
  for (let tries = 0; tries < 3; tries++) {
    try {
      fs.writeFileSync(file, JSON.stringify(hold), { flag: 'wx' });
      return;
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    }
    const held = heldIn(file);
    if (holds(held)) throw new Error(`a Gemini review of PR #${pr} is still out (${held?.owner}, started ${held?.startedAt}): it lands by itself, and a second would share its checkout and bill twice`);
    const aside = `${file}.${process.pid}.stale`;
    try {
      fs.renameSync(file, aside);
      fs.rmSync(aside, { force: true });
    } catch {
    }
  }
  throw new Error(`${file} could not be claimed: no review was started`);
}

/** @param {number} pr @param {string} dir @param {string} owner */
function release(pr, dir, owner) {
  if (heldIn(lockFile(pr, dir))?.owner === owner) fs.rmSync(lockFile(pr, dir), { force: true });
}

/** @param {string} out @param {string} name @param {string | null | undefined} text */
function keep(out, name, text) {
  if (text == null) return;
  try {
    fs.writeFileSync(path.join(out, name), text);
  } catch (error) {
    process.stderr.write(`gemini-agy: ${name} was not kept (${firstLine(error)})\n`);
  }
}

/** @param {Run} run @param {Record<string, unknown>} marker @param {string} dir */
function writeMarker(run, marker, dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(markerFile(run.pr, dir), JSON.stringify({ execution: run.execution, head: run.head, startedAt: run.startedAt, ...marker, ...(run.car == null ? {} : { car: run.car }) }));
}

/** @param {'review_start' | 'review_landed'} stage @param {Run} run @param {string | null} detail */
const eventOf = (stage, run, detail) => reviewEvent({ stage, pr: run.pr, car: run.car, reviewer: NAME, head: run.head, tag: run.execution, ts: new Date(), detail, source: 'gemini-agy' });

/** The job's verdict fields, review.mjs's, with agy's and this process's own. @param {Record<string, unknown>} fields @param {Run} run */
function verdictOf(fields, run) {
  const { node_version, settings_digest, settings } = ownProvenance({ withContext: true });
  return { kind: 'gemini-review', harness: 'agentic', runner: SOURCE, agyVersion: null, methodologyVersion: methodologyVersion(), pr: run.pr, ...(run.car == null ? {} : { carIssue: run.car }), ...fields, rt_version: rtVersion(), node_version, settings_digest, ...(settings ? { settings } : {}) };
}

/** @param {Record<string, unknown>} own @param {string} why @param {number} started */
const failed = (own, why, started) => ({ ...own, gate: `FAIL (${why})`, fileReads: 0, kept: [], dropped: [], stray: [], tokens: null, costUsd: null, seconds: Math.round((Date.now() - started) / 1000) });

/**
 * The quote gate on agy's answer, as review.mjs runs it; a run that opened none of the changed files reviewed nothing.
 * @param {{ checkout: string, base: string, head: string, allFiles: string[] }} at @param {Awaited<ReturnType<typeof runAgy>>} r @param {string[]} readable @param {string[]} unread
 */
function gated({ checkout, base, head, allFiles }, r, readable, unread) {
  const git = (/** @type {string[]} */ args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  const baseFiles = git(['ls-tree', '-r', '-z', '--name-only', '--end-of-options', base]).split('\0').filter(Boolean);
  const readBase = (/** @type {string} */ file) => {
    try {
      return git(['show', `${base}:${file}`]);
    } catch {
      return null;
    }
  };
  const result = checkReport(r.answer, { root: checkout, fileReads: r.reads.size, allFiles, baseFiles, forbiddenTools: r.forbiddenTools, readBase, renames: renamesOf(checkout, base, head) });
  if (readable.length && unread.length === readable.length && !result.gate.startsWith('FAIL')) result.gate = `FAIL (read none of the ${readable.length} changed file${readable.length > 1 ? 's' : ''})`;
  return result;
}

/**
 * One review of the checked-out head: refused before agy starts without a price, else agy's answer through the quote gate.
 * @param {{ pr: number, view: { headRefOid: string, title: string }, base: string, checkout: string, allFiles: string[], out: string }} at
 * @param {Ask} a @param {Pick<Deps, 'run' | 'agy'>} [deps]
 * @returns {Promise<Record<string, unknown>>}
 */
async function reviewOf(at, a, { run = runAgy, agy = {} } = {}) {
  const started = Date.now();
  const head = at.view.headRefOid;
  const prLine = `PR #${at.pr}: ${at.view.title}`;
  const own = { model: a.model, effort: a.effort, base: at.base, head, checkout: head, prLine };
  const refused = unpriced(a.model);
  if (refused) return failed(own, refused, started);
  let facts;
  try {
    facts = reviewFacts(at.checkout, at.base);
  } catch (error) {
    return failed(own, `the product's facts for the prompt: ${firstLine(error)}`, started);
  }
  const { prompt, included, omitted, skipped, binary } = promptFor({ cwd: at.checkout, base: at.base, head, prLine, focus: a.focus, facts });
  keep(at.out, 'prompt.txt', prompt);
  const r = await run({ ...agy, workspace: at.checkout, prompt, model: a.model, effort: a.effort, timeoutMs: a.timeoutSeconds * 1000, head });
  keep(at.out, 'raw.jsonl', r.raw);
  keep(at.out, 'answer.md', r.answer);
  const atHead = new Set(at.allFiles);
  const readable = included.filter((f) => atHead.has(f));
  const unreadChanged = readable.filter((f) => !r.reads.has(f));
  const result = r.gate ? { gate: r.gate, fileReads: r.reads.size, kept: [], dropped: [], stray: [] } : gated({ ...at, head }, r, readable, unreadChanged);
  const cost = r.tokens ? costOf(r.tokens, a.model, Date.now()) : null;
  return {
    ...own,
    agyVersion: r.agyVersion,
    gate: result.gate,
    fileReads: r.reads.size,
    attempts: 1,
    toolCalls: r.toolCalls,
    refusedTools: r.refusedTools,
    changedRead: readable.length - unreadChanged.length,
    unreadChanged,
    kept: result.kept,
    dropped: result.dropped,
    stray: result.stray ?? [],
    noFindings: result.gate === 'PASS (no findings)' && NO_FINDINGS.test(r.answer),
    sideNotes: sideNotesOf(r.answer),
    stderrTail: r.gate ? tailOf(r.stderr) : undefined,
    diffFiles: included.length,
    omittedFiles: omitted.length,
    binaryFiles: binary.length,
    skippedFiles: skipped.length,
    tokens: r.tokens,
    costUsd: cost?.costUsd ?? null,
    ...(cost?.tier && cost.tier !== 'flat' ? { priceTier: cost.tier } : {}),
    ...(cost?.discount ? { costEffectiveUsd: cost.costEffectiveUsd, discount: cost.discount } : {}),
    seconds: Math.round((Date.now() - started) / 1000),
  };
}

/**
 * The verdict where the job's went: the PR's comment, gemini-<pr>.json and its per-head copy, the marker ended, the
 * gemini_runs row and the event.
 * @param {Record<string, unknown>} verdict @param {Run} run @param {Deps} d
 */
async function land(verdict, run, d) {
  let posted = true;
  try {
    d.gh(['pr', 'comment', String(run.pr), '--body-file', '-'], renderComment(verdict));
  } catch (error) {
    posted = false;
    process.stderr.write(`gemini-agy: the PR comment was not posted (${firstLine(error)}); the verdict is kept\n`);
  }
  let stale;
  try {
    stale = JSON.parse(d.gh(['pr', 'view', String(run.pr), '--json', 'headRefOid'])).headRefOid !== verdict.head;
  } catch {
    stale = undefined;
  }
  const line = JSON.stringify({ execution: run.execution, executionFailed: !posted, ...(stale === undefined ? {} : { stale }), ...verdict });
  keepVerdict(run.pr, run.execution, verdict, line, d.dir);
  const row = runRow({ execution: run.execution, payload: verdict, source: SOURCE, finishedAt: new Date().toISOString() });
  await d.write({ gemini_runs: [row].filter(Boolean), car_events: [eventOf('review_landed', run, String(verdict.gate))] });
  d.refresh(run.pr);
  return { line: JSON.parse(line), posted };
}

/** The run's marker and its start event; a detached run's parent wrote both. @param {{ pr: number, view: { headRefOid: string }, car?: number | null }} at @param {Ask} a @param {Deps} d @returns {Promise<Run>} */
async function begin({ pr, view, car = null }, a, d) {
  if (a.execution) {
    const run = { pr, execution: a.execution, head: String(a.head), startedAt: String(a.startedAt), car };
    if (view.headRefOid !== a.head) throw Object.assign(new Error(`PR #${pr}'s head moved to ${view.headRefOid.slice(0, 7)} after this review of ${String(a.head).slice(0, 7)} was started`), { run });
    return run;
  }
  const run = { pr, execution: '', head: view.headRefOid, startedAt: new Date().toISOString(), car };
  run.execution = runKey(pr, run.head, run.startedAt);
  writeMarker(run, { timeoutSeconds: a.timeoutSeconds, pid: process.pid }, d.dir);
  await d.write({ car_events: [eventOf('review_start', run, a.model)] });
  d.refresh(pr);
  return run;
}

/**
 * The review in the PR's fresh checkout, the PR's lock held to its end: a detached run's parent claimed it for it. A
 * refusal before the marker throws; anything after it is a FAIL verdict.
 * @param {Ask} a @param {Deps} d
 */
async function reviewCar(a, d) {
  const owner = a.execution ?? `pid-${process.pid}-${Date.now()}`;
  if (!a.execution) claim(a.pr, d.dir, { owner, pid: process.pid, startedAt: new Date().toISOString(), timeoutSeconds: a.timeoutSeconds });
  try {
    return await reviewHeld(a, d);
  } finally {
    release(a.pr, d.dir, owner);
  }
}

/** @param {Ask} a @param {Deps} d */
async function reviewHeld(a, d) {
  /** @type {Run | null} */
  let run = a.execution && SHA.test(String(a.head)) ? { pr: a.pr, execution: a.execution, head: String(a.head), startedAt: String(a.startedAt), car: null } : null;
  let verdict;
  try {
    verdict = await withPrCheckout({ pr: a.pr, name: NAME, out: d.dir, allowOtherHead: Boolean(a.allowOtherHead || a.execution) }, async (checkedOut) => {
      const at = { ...checkedOut, pr: a.pr };
      run = await begin(at, a, d);
      try {
        return verdictOf(await reviewOf(at, a, d), run);
      } catch (error) {
        return verdictOf(failed({ model: a.model, effort: a.effort, base: at.base, head: run.head }, `the review stopped: ${firstLine(error)}`, Date.parse(run.startedAt)), run);
      }
    });
  } catch (error) {
    if (!run) throw error;
    run = /** @type {any} */ (error)?.run ?? run;
    verdict = verdictOf(failed({ model: a.model, effort: a.effort, base: null, head: run.head }, firstLine(error), Date.parse(run.startedAt)), run);
  }
  return land(verdict, /** @type {Run} */ (run), d);
}

/**
 * --detach: the checks a start makes, the review started apart, its marker written; returns in seconds.
 * @param {Ask} a @param {Deps} d @returns {Promise<{ execution: string, pr: number, head: string }>}
 */
async function detach(a, d) {
  const view = JSON.parse(d.gh(['pr', 'view', String(a.pr), '--json', 'number,title,headRefOid,headRefName,baseRefName,state']));
  if (view.state !== 'OPEN') throw new Error(`PR #${a.pr} is ${String(view.state).toLowerCase()}: only an open PR is reviewed`);
  const local = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (view.headRefOid !== local && !a.allowOtherHead) throw new Error(`PR #${a.pr}'s head on GitHub is ${view.headRefOid.slice(0, 7)}, but this checkout is at ${local.slice(0, 7)}: push first, or the review misses what is not pushed`);
  await refuseBeyondLadder(a.pr, view.headRefOid, d.dir, lastRoundOf(a.pr));
  /** @type {Run} */
  const run = { pr: a.pr, execution: '', head: view.headRefOid, startedAt: new Date().toISOString(), car: carIssueOf({ branch: view.headRefName }) };
  run.execution = runKey(a.pr, run.head, run.startedAt);
  const args = [SCRIPT, '--pr', String(a.pr), '--execution', run.execution, '--started-at', run.startedAt, '--head', run.head, '--model', a.model, '--effort', a.effort, '--timeout', String(a.timeoutSeconds), ...(a.focus ? ['--focus', a.focus] : [])];
  const hold = { owner: run.execution, pid: process.pid, startedAt: run.startedAt, timeoutSeconds: a.timeoutSeconds };
  claim(a.pr, d.dir, hold);
  const log = fs.openSync(logFile(a.pr, d.dir), 'a');
  let child;
  try {
    child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', log, log] });
  } finally {
    fs.closeSync(log);
  }
  if (!child.pid) {
    release(a.pr, d.dir, run.execution);
    throw new Error('the review could not be started apart');
  }
  fs.writeFileSync(lockFile(a.pr, d.dir), JSON.stringify({ ...hold, pid: child.pid }));
  child.unref();
  writeMarker(run, { timeoutSeconds: a.timeoutSeconds, pid: child.pid }, d.dir);
  await d.write({ car_events: [eventOf('review_start', run, a.model)] });
  d.refresh(a.pr);
  return { execution: run.execution, pr: a.pr, head: run.head };
}

/** @param {string[]} [argv] @param {Partial<Deps>} [deps] @param {(s: string) => void} [out] @returns {Promise<number>} 3: the verdict is kept, its PR comment was not posted */
export async function main(argv = process.argv.slice(2), deps = {}, out = (s) => void process.stdout.write(s)) {
  const { values: v } = parseArgs({
    args: argv,
    options: {
      pr: { type: 'string' },
      focus: { type: 'string' },
      timeout: { type: 'string' },
      model: { type: 'string' },
      effort: { type: 'string' },
      detach: { type: 'boolean', default: false },
      'allow-other-head': { type: 'boolean', default: false },
      execution: { type: 'string' },
      'started-at': { type: 'string' },
      head: { type: 'string' },
    },
  });
  const pr = Number(v.pr);
  if (!Number.isInteger(pr) || pr <= 0) throw new Error('--pr is a PR number');
  /** @type {Ask} */
  const a = { pr, focus: v.focus, model: v.model ?? reviewerSetting('RT_AGY_MODEL'), effort: v.effort ?? reviewerSetting('RT_AGY_EFFORT'), timeoutSeconds: Number(v.timeout) > 0 ? Number(v.timeout) : TIMEOUT_SECONDS, allowOtherHead: v['allow-other-head'], execution: v.execution ?? null, startedAt: v['started-at'] ?? null, head: v.head ?? null };
  /** @type {Deps} */
  const d = { dir: reviewsDir(), write: record, refresh: refreshTrainStatus, gh: (args, input) => ghText(args, input), ...deps };
  if (v.detach) {
    out(`${JSON.stringify(await detach(a, d))}\n`);
    return 0;
  }
  const { line, posted } = await reviewCar(a, d);
  out(`${JSON.stringify(line)}\n`);
  if (!reviewHappened(line.gate, line)) throw new Error(`${line.gate}: kept as Gemini's verdict, and not run again`);
  return posted ? 0 : 3;
}

if (isMain(import.meta.url)) runMain('gemini-agy', async () => void (process.exitCode = await main()));
