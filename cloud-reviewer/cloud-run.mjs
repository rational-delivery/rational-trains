#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/cloud-run.mjs start --pr 471 [--focus "..."]   starts the job on the pushed head
//   node rational-trains/cloud-reviewer/cloud-run.mjs wait <execution> [--pr N] [--timeout 1800]   prints the verdict
// wait exits 0 with a verdict, 3 with one from an execution that failed after it, 2 with none or out of time.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { record } from '../quality/record.mjs';
import { reviewEvent } from '../quality/reviews.mjs';
import { refreshTrainStatus } from '../quality/refresh.mjs';
import { runRow, runSnapshot, runVersion } from '../quality/gemini-runs.mjs';
import { provenanceOf } from '../lib/provenance.mjs';
import { carIssueOf } from '../lib/car-issue.mjs';
import { repoStamp } from '../quality/journal.mjs';
import { isMain, refusedLine } from '../lib/main.mjs';
import { refuseBeyondLadder, viewOf } from './lib/pr-checkout.mjs';
import { lastRoundOf } from '../train/settings.mjs';
import { config } from '../lib/config.mjs';
import { productPorts, productRepo, webOf } from '../lib/code-host/hosts.mjs';
import { reviewsDir } from '../lib/reviewers.mjs';
import { gcloudEnv } from '../lib/gcloud.mjs';

const JOB = 'gemini-reviewer';

const run = (cmd, args, env = process.env) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, PYTHONWARNINGS: 'ignore::SyntaxWarning' }, maxBuffer: 64 * 1024 * 1024 }).trim();
const gcloud = (/** @type {string[]} */ args) => run('gcloud', args, gcloudEnv());

/** With `web`, the repository's addresses, the job is told where it clones from and where its comment goes. */
export function buildBrief({ pr, title, head, base, focus, car = null, web = null }) {
  return {
    checkout: head,
    base,
    head,
    prLine: `PR #${pr}: ${title}`,
    ...(focus ? { focus } : {}),
    pr,
    ...(car == null ? {} : { car }),
    comment: true,
    ...(web ? { cloneUrl: web.clone, commentUrl: web.postComment(pr) } : {}),
  };
}

export const executionUrl = (execution) => `https://console.cloud.google.com/run/jobs/executions/details/${config().region}/${execution}?project=${config().project}`;

export function geminiEvent({ stage, pr, car = null, head, execution, ts = new Date(), detail = null }) {
  if (!pr || !execution) return null;
  return reviewEvent({ stage, pr, car, reviewer: 'gemini', head, tag: execution, ts, detail, link: executionUrl(execution), source: 'cloud-run' });
}

// gcloud splits --update-env-vars on commas. The repository's journal stamp comes first: quality/gemini-runs.mjs (labelRepo) reads it.
export const executionLabel = (pr, title, repo = null) => `${repo ? `${repo} ` : ''}PR ${pr} ${title}`.replace(/[,~]/g, ' ').replace(/\s+/g, ' ').slice(0, 120);

// `~` between them, so a base64 brief and a label are never split. With no `repo` the call is the job's own REPO's.
/** @param {{ brief: string, label: string, repo?: string | null }} parts  brief: the base64 brief */
export function executionVars({ brief, label, repo = null }) {
  if (repo != null && !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/.test(repo)) throw new Error(`the run's repository is owner/name, not ${JSON.stringify(String(repo).slice(0, 80))}: no review was started under it`);
  return `^~^BRIEF=${brief}~REVIEW_LABEL=${label}${repo == null ? '' : `~REPO=${repo}`}`;
}

export function verdictFrom(entries) {
  const found = entries.map((e) => e.jsonPayload).find((p) => p?.kind === 'gemini-review');
  return found ?? null;
}

async function start(a) {
  if (!a.pr) throw new Error('--pr is required');
  const pr = Number(a.pr);
  const view = viewOf(pr, ['number', 'title', 'headRefOid', 'headRefName', 'baseRefName'], productPorts().codeHost);
  const car = carIssueOf({ branch: view.headRefName });
  const local = run('git', ['rev-parse', 'HEAD']);
  if (view.headRefOid !== local && !a['allow-other-head']) {
    throw new Error(`PR #${pr}'s head on GitHub is ${view.headRefOid.slice(0, 7)}, but this checkout is at ${local.slice(0, 7)}: push first, or the review misses what is not pushed`);
  }
  await refuseBeyondLadder(pr, view.headRefOid, reviewsDir(), lastRoundOf(pr));
  // An explicit refspec: in a single-branch clone a bare `fetch origin <b>` leaves origin/<b> stale.
  run('git', ['fetch', '--quiet', 'origin', `+refs/heads/${view.baseRefName}:refs/remotes/origin/${view.baseRefName}`]);
  const base = run('git', ['merge-base', `origin/${view.baseRefName}`, view.headRefOid]);
  const brief = buildBrief({ pr, title: view.title, head: view.headRefOid, base, focus: a.focus, car, web: webOf(productRepo()) });
  const encoded = Buffer.from(JSON.stringify(brief)).toString('base64');
  // The job clones the repository alone; the label carries the journal's install-keyed stamp, which the recovery reads (#674, #725).
  // Every run names its repository: the job's default REPO may be a named deployment's, which recreated the job (#1049).
  const repo = config().repo;
  const execution = gcloud([
    'run', 'jobs', 'execute', JOB, '--project', config().project, '--region', config().region, '--async', '--format=value(metadata.name)',
    '--update-env-vars', executionVars({ brief: encoded, label: executionLabel(pr, view.title, repoStamp()), repo }),
  ]);
  // The start marker: the car report shows the review as running, not missing, while the merge goes ahead.
  const dir = reviewsDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `gemini-${pr}.start.json`), JSON.stringify({ execution, head: view.headRefOid, started: new Date().toISOString(), ...(car == null ? {} : { car }) }));
  await record({ car_events: [geminiEvent({ stage: 'review_start', pr, car, head: view.headRefOid, execution })] });
  refreshTrainStatus(pr);
  process.stdout.write(JSON.stringify({ execution, pr, base, head: view.headRefOid, repo }) + '\n');
}

export function markEnded(pr, execution, how, dir = reviewsDir(), name = 'gemini') {
  if (!pr) return;
  const file = path.join(dir, `${name}-${pr}.start.json`);
  try {
    const start = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (start.execution === execution) fs.writeFileSync(file, JSON.stringify({ ...start, ended: how }));
  } catch {
  }
}

// A second run on the same commit adds to the first's cost, never replaces it; each keeps its own model and method
// (none where it had none, never the newest's: #797).
export function withEarlierRuns(line, previous) {
  const now = JSON.parse(line);
  if (!previous) return line;
  const carried = previous.execution === now.execution ? (previous.earlierRuns ?? []) : [...(previous.earlierRuns ?? []), { execution: previous.execution, ...(previous.model ? { model: previous.model } : {}), ...(previous.methodologyVersion ? { methodologyVersion: previous.methodologyVersion } : {}), costUsd: previous.costUsd ?? null, costEffectiveUsd: previous.costEffectiveUsd ?? previous.costUsd ?? null }];
  const earlier = carried.filter((r, i, all) => r.execution !== now.execution && all.findIndex((x) => x.execution === r.execution) === i);
  if (!earlier.length) return line;
  const sum = (parts) => (parts.every((c) => c != null) ? Math.round(parts.reduce((s, c) => s + c, 0) * 1000) / 1000 : null);
  const headCostUsd = sum([now.costUsd ?? null, ...earlier.map((r) => r.costUsd)]);
  const headCostEffectiveUsd = sum([now.costEffectiveUsd ?? now.costUsd ?? null, ...earlier.map((r) => r.costEffectiveUsd ?? r.costUsd)]);
  const models = [...earlier.map((r) => r.model), now.model].filter((m, i, all) => m && all.indexOf(m) === i);
  return JSON.stringify({ ...now, earlierRuns: earlier, headCostUsd, headCostEffectiveUsd, ...(models.length > 1 ? { headModels: models } : {}) });
}

// The PR's current result only when it reviewed the head started last (by head, not execution): a late review of an
// older head never overwrites it.
export function keepVerdict(pr, execution, verdict, line, dir = reviewsDir()) {
  fs.mkdirSync(dir, { recursive: true });
  const byHead = path.join(dir, `gemini-${pr}-${verdict.head}.json`);
  let previous = null;
  try {
    previous = JSON.parse(fs.readFileSync(byHead, 'utf8'));
  } catch {
  }
  line = withEarlierRuns(line, previous);
  fs.writeFileSync(byHead, line + '\n');
  let start = null;
  try {
    start = JSON.parse(fs.readFileSync(path.join(dir, `gemini-${pr}.start.json`), 'utf8'));
  } catch {
  }
  if (!start || start.head === verdict.head) fs.writeFileSync(path.join(dir, `gemini-${pr}.json`), line + '\n');
  markEnded(pr, execution, 'verdict', dir);
}

/** This execution's start marker, null for another's or none. @returns {{ head?: string, car?: number } | null} */
export function startOf(pr, execution, dir = reviewsDir()) {
  try {
    const start = JSON.parse(fs.readFileSync(path.join(dir, `gemini-${pr}.start.json`), 'utf8'));
    return start.execution === execution ? start : null;
  } catch {
    return null;
  }
}

/** The run's car its verdict names, else its start's (an image older than #2000 logs none). */
export const withStartCar = (verdict, start) => (verdict.carIssue == null && start?.car != null ? { ...verdict, carIssue: start.car } : verdict);

async function wait(execution, a) {
  if (!execution) throw new Error('wait needs the execution name that start printed');
  const start = startOf(a.pr, execution);
  const landed = (ex, detail, head = start?.head ?? null) =>
    record({ car_events: [geminiEvent({ stage: 'review_landed', pr: a.pr, car: start?.car ?? null, head, execution, ts: ex?.status?.completionTime ?? new Date(), detail })] }).then(() => refreshTrainStatus(a.pr));
  const deadline = Date.now() + (Number(a.timeout) || 1800) * 1000;
  const describe = () => JSON.parse(gcloud(['run', 'jobs', 'executions', 'describe', execution, '--project', config().project, '--region', config().region, '--format=json']));
  let ex = describe();
  while (!ex.status?.completionTime) {
    if (Date.now() > deadline) {
      process.stdout.write(JSON.stringify({ execution, gate: null, error: 'still running when the wait ran out' }) + '\n');
      process.exit(2);
    }
    execFileSync('sleep', ['20']);
    ex = describe();
  }
  // Cloud Logging can trail the execution's end by a few seconds.
  let verdict = null;
  try {
    for (let i = 0; i < 6 && !verdict; i++) {
      const entries = JSON.parse(gcloud([
        'logging', 'read', `resource.type="cloud_run_job" AND labels."run.googleapis.com/execution_name"="${execution}" AND jsonPayload.kind="gemini-review"`,
        '--project', config().project, '--limit', '1', '--format=json',
      ]) || '[]');
      verdict = verdictFrom(entries);
      if (!verdict) execFileSync('sleep', ['10']);
    }
  } catch (error) {
    markEnded(a.pr, execution, 'log read failed');
    await landed(ex, 'log read failed');
    process.stdout.write(JSON.stringify({ execution, gate: null, error: `the execution ended, but its log could not be read: ${error.message}` }) + '\n');
    process.exit(2);
  }
  const failed = Number(ex.status?.failedCount ?? 0) > 0;
  if (!verdict) {
    markEnded(a.pr, execution, 'no verdict');
    await landed(ex, failed ? 'failed before a verdict' : 'no verdict');
    process.stdout.write(JSON.stringify({ execution, gate: null, error: failed ? 'the execution failed before a verdict; see its log in the console' : 'no verdict in the log' }) + '\n');
    process.exit(2);
  }
  let stale;
  if (a.pr) stale = viewOf(Number(a.pr), ['headRefOid'], productPorts().codeHost).headRefOid !== verdict.head;
  const line = JSON.stringify({ execution, executionFailed: failed, ...(a.pr ? { stale } : {}), ...verdict });
  if (a.pr) keepVerdict(a.pr, execution, verdict, line);
  // Dated by when the run ended, not when this wait collected it; stamped with the image's provenance, NULL where its verdict has none.
  const ended = ex.status?.completionTime ?? new Date().toISOString();
  await record({ gemini_runs: [runRow({ execution, payload: withStartCar(verdict, start), source: 'cloud-run', finishedAt: ended })].filter(Boolean), settings_snapshots: runSnapshot(verdict, ended) }, { version: runVersion(verdict), provenance: provenanceOf(verdict) });
  await landed(ex, verdict.gate, verdict.head);
  process.stdout.write(line + '\n');
  // The comment step failed after the verdict (a token without permission): not silent.
  if (failed) process.exit(3);
}

export const RETIRED =
  "DeepSeek's toolless job is retired (#1049): DeepSeek reviews with tools on every call. A car's review: node rational-trains/cloud-reviewer/claude-pr.mjs --pr <N> --reviewer deepseek (round 1, in the background, never waited for)";

if (isMain(import.meta.url)) {
  const { values: a, positionals } = parseArgs({
    allowPositionals: true,
    options: { pr: { type: 'string' }, focus: { type: 'string' }, timeout: { type: 'string' }, 'allow-other-head': { type: 'boolean', default: false }, reviewer: { type: 'string' }, merged: { type: 'boolean', default: false } },
  });
  try {
    if (a.reviewer === 'deepseek' || positionals[0] === 'collect' || String(positionals[1] ?? '').startsWith('deepseek-reviewer-')) throw new Error(RETIRED);
    if (a.reviewer != null && a.reviewer !== 'gemini') throw new Error('--reviewer is gemini, the only job this starts');
    if (a.merged) throw new Error('--merged was the DeepSeek job\'s dry run, retired with it (#1049)');
    if (positionals[0] === 'start') await start(a);
    else if (positionals[0] === 'wait') await wait(positionals[1], a);
    else throw new Error('usage: cloud-run.mjs start --pr N [--focus "..."] | wait <execution> [--timeout S]');
  } catch (error) {
    process.stderr.write(`cloud-run: ${error.message}\n${positionals[0] === 'start' ? `${refusedLine('cloud-run', 'no review was started')}\n` : ''}`);
    process.exit(1);
  }
}
