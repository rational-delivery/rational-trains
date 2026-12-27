#!/usr/bin/env node
// @ts-check
//   node quality/bench/evaluate.mjs --set rtb-1|<manifest.json> --predictions <out>/A.r1.predictions.jsonl --run-id <id> [--pilot RTB-1-PILOT] [--python python3] [--workers 4] [--timeout 1800]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { isMain, runMain } from '../../lib/main.mjs';
import { append, gcloudToken } from '../journal.mjs';
import { imageRef, run } from './container.mjs';
import { fetchJson, readSource, taskEntry } from './rtb-set.mjs';

export const HARNESS = Object.freeze({ repo: 'SWE-rebench/SWE-bench-fork', commit: 'e4907b7a90eafaa1f0a6428fd04fe31cdd8b4284', module: 'swebench.harness.run_evaluation' });
const PIN_PROBE = "import importlib.metadata as m, sys; sys.stdout.write(m.distribution('swebench').read_text('direct_url.json') or '')";
const HERE = path.dirname(fileURLToPath(import.meta.url));

/** @typedef {{ resolved: boolean | null, regressions: number | null, not_evaluated: string | null }} Verdict */

/** The harness's own verdict for one instance; a PASS_TO_PASS failure is never resolved. @param {any} entry report.json's value for the instance @returns {Verdict} */
export function verdictOf(entry) {
  if (typeof entry?.resolved !== 'boolean') return { resolved: null, regressions: null, not_evaluated: 'the harness wrote no verdict for it' };
  const failed = (/** @type {string} */ k) => entry.tests_status?.[k]?.failure;
  const p2p = failed('PASS_TO_PASS');
  const regressions = Array.isArray(p2p) ? p2p.length : null;
  return { resolved: entry.resolved && !regressions && !failed('FAIL_TO_PASS')?.length, regressions, not_evaluated: null };
}

/** pip's record of a git install names the commit it was built from. @param {string} python */
async function checkPin(python) {
  const r = await run(python, ['-c', PIN_PROBE]);
  const commit = (() => {
    try {
      return JSON.parse(r.stdout).vcs_info?.commit_id ?? null;
    } catch {
      return null;
    }
  })();
  if (commit !== HARNESS.commit) {
    throw new Error(`the harness is not ${HARNESS.repo}@${HARNESS.commit.slice(0, 12)} (${commit ? `installed from ${commit.slice(0, 12)}` : r.all.trim().slice(-200) || 'not installed from git'}): pip install "git+https://github.com/${HARNESS.repo}@${HARNESS.commit}"`);
  }
}

/**
 * Scores one repetition of an arm's run and writes a row per task, abstained and failed ones included, to benchmark_runs.
 * @param {{ manifestPath: string, predictions: string, runId: string, pilot?: string | null, python?: string, workers?: number, timeoutSec?: number,
 *   get?: import('./rtb-set.mjs').FetchJson, now?: () => Date, write?: typeof append }} o
 */
export async function evaluate({ manifestPath, predictions, runId, pilot = null, python = 'python3', workers = 4, timeoutSec = 1800, get = fetchJson, now = () => new Date(), write = append }) {
  const out = path.dirname(path.resolve(predictions));
  const report = JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8'));
  const rep = report.repetitions?.find((/** @type {any} */ r) => r.run_id === runId);
  if (!rep) throw new Error(`${runId} is no repetition of ${path.join(out, 'run.json')}`);
  if (rep.predictions !== path.basename(predictions)) throw new Error(`${runId}'s predictions are ${rep.predictions}, not ${path.basename(predictions)}`);
  const done = new Set(rep.tasks.map((/** @type {any} */ t) => t.instance_id));
  const missing = (report.tasks ?? []).filter((/** @type {string} */ id) => !done.has(id));
  if (missing.length || done.size !== report.tasks?.length) throw new Error(`${runId} is unfinished: ${done.size} task records for the ${report.tasks?.length ?? 0} run.json selected (${missing.length} missing, ${missing[0] ?? 'none'} first); a repetition is scored whole, never in part`);
  const text = fs.readFileSync(manifestPath, 'utf8');
  if (crypto.createHash('sha256').update(text).digest('hex') !== report.set_sha256) throw new Error(`${manifestPath} is not the set the run measured (its SHA-256 differs from run.json's set_sha256)`);
  const manifest = JSON.parse(text);
  const selected = new Set(report.tasks);
  const left = manifest.tasks.filter((/** @type {any} */ m) => !selected.has(m.instance_id)).length;
  if (left && !pilot) throw new Error(`${runId} ran ${selected.size} of ${report.set}'s ${manifest.tasks.length} tasks: a pilot is scored under a set name of its own (--pilot ${report.set}-PILOT), never averaged into ${report.set}`);
  if (pilot && String(pilot).toLowerCase() === String(report.set).toLowerCase()) throw new Error(`--pilot ${pilot} is the set's own name: a pilot is scored under a name of its own`);
  const setName = pilot ?? report.set;
  const lines = fs.readFileSync(predictions, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const lineOf = new Map(lines.map((l) => [l.instance_id, l]));

  /** @type {Map<string, Verdict>} */
  const verdicts = new Map();
  const predicted = rep.tasks.filter((/** @type {any} */ t) => t.status === 'predicted');
  /** @type {any[]} */
  const sourceRows = predicted.length ? (await readSource(manifest.source.dataset, manifest.window, get)).rows : [];
  const rows = new Map(sourceRows.map((r) => [r.instance_id, r]));
  const dataset = [];
  for (const t of predicted) {
    const task = manifest.tasks.find((/** @type {any} */ m) => m.instance_id === t.instance_id);
    const row = rows.get(t.instance_id);
    const fresh = row && task && taskEntry(row, task.digest);
    const unready = !task ? 'not in the set' : !row ? `gone from ${manifest.source.dataset}` : !lineOf.has(t.instance_id) ? 'no line in the predictions file'
      : fresh.fail_to_pass_sha256 !== task.fail_to_pass_sha256 || fresh.pass_to_pass_sha256 !== task.pass_to_pass_sha256 ? 'its hidden lists drifted from the manifest (rtb-set.mjs --verify)' : null;
    if (unready) verdicts.set(t.instance_id, { resolved: null, regressions: null, not_evaluated: unready });
    else dataset.push({ ...row, image_name: imageRef(task) });
  }

  if (dataset.length) {
    await checkPin(python);
    const work = path.join(out, 'eval', runId);
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(path.join(work, 'dataset.json'), JSON.stringify(dataset));
    const ids = dataset.map((r) => r.instance_id);
    // The harness refuses the whole run when a prediction names an instance its dataset lacks.
    fs.writeFileSync(path.join(work, 'predictions.jsonl'), ids.map((id) => `${JSON.stringify(lineOf.get(id))}\n`).join(''));
    const h = await run(python, ['-m', HARNESS.module, '--dataset_name', path.join(work, 'dataset.json'), '--predictions_path', path.join(work, 'predictions.jsonl'), '--instance_ids', ...ids,
      '--run_id', runId, '--namespace', 'swerebench', '--cache_level', 'instance', '--max_workers', String(workers), '--timeout', String(timeoutSec), '--report_dir', work], { cwd: work });
    fs.writeFileSync(path.join(work, 'harness.log'), h.all);
    for (const id of ids) {
      const file = path.join(work, 'logs', 'run_evaluation', runId, String(lineOf.get(id).model_name_or_path).replaceAll('/', '__'), id, 'report.json');
      const entry = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8'))[id] : null;
      verdicts.set(id, entry ? verdictOf(entry) : { resolved: null, regressions: null, not_evaluated: `the harness wrote no report (exit ${h.code}; its log: ${path.relative(out, path.join(work, 'harness.log'))})` });
    }
  }

  const recordedAt = now().toISOString();
  const scored = rep.tasks.map((/** @type {any} */ t) => ({
    recorded_at: recordedAt, source: 'evaluate', set_name: setName, task: t.instance_id, arm: report.arm, run_id: runId, repetition: rep.repetition ?? null,
    model: report.model, effort: report.effort ?? null, reviewers: report.config?.reviewers ?? [], status: t.status, reason: t.reason ?? null,
    ...(verdicts.get(t.instance_id) ?? { resolved: null, regressions: null, not_evaluated: `no patch (${t.status})` }),
    cost_usd: t.cost_usd ?? null, tokens: t.tokens ?? null, seconds: t.seconds ?? null, methodology_version: report.versions?.methodology_version ?? null,
  }));
  await write('benchmark_runs', scored, { token: gcloudToken(), version: report.versions?.rt_version ?? null });
  return scored;
}

async function main() {
  const { values: a } = parseArgs({ options: { set: { type: 'string' }, predictions: { type: 'string' }, 'run-id': { type: 'string' }, pilot: { type: 'string' }, python: { type: 'string', default: 'python3' }, workers: { type: 'string', default: '4' }, timeout: { type: 'string', default: '1800' } } });
  if (!a.set || !a.predictions || !a['run-id']) throw new Error('usage: evaluate.mjs --set rtb-1|<manifest.json> --predictions <file> --run-id <id> [--pilot RTB-1-PILOT] [--python python3] [--workers 4] [--timeout 1800]');
  const manifestPath = a.set.endsWith('.json') ? path.resolve(a.set) : path.join(HERE, `${a.set}.json`);
  const rows = await evaluate({ manifestPath, predictions: a.predictions, runId: a['run-id'], pilot: a.pilot ?? null, python: a.python, workers: Number(a.workers) || 4, timeoutSec: Number(a.timeout) || 1800 });
  const count = (/** @type {(r: any) => boolean} */ f) => rows.filter(f).length;
  process.stdout.write(`evaluate: ${a['run-id']}: ${count((r) => r.resolved === true)} resolved, ${count((r) => r.resolved === false)} unresolved, ${count((r) => r.resolved === null)} not evaluated, ${rows.reduce((n, r) => n + (r.regressions ?? 0), 0)} regressions -> benchmark_runs\n`);
}

if (isMain(import.meta.url)) runMain('evaluate', main, { what: 'nothing scored or written' });
