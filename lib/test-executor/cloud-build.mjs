// @ts-check
// Cloud Build as the test executor (#2222): the build submitted and waited on, then its summary from the reports bucket
// and its billed times, as cloud-test.sh did them. A build that left no summary because Cloud Build never took it, or
// ended it by its timeout or a cancel, is the port's refusal with the reason; a build that ran and failed is a run.
// A run in parts (#2236) is one build a part, each `run-tests.sh --part i/n` under `<run>-part-<i>`, its report fetched.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';

import { buildTimes } from '../../ci/build-times.mjs';
import { exitOf } from './local.mjs';
import { attempt } from './port.mjs';

/** @typedef {import('./port.mjs').RunSpec} RunSpec */
/** `summary` the run's summary.json as the bucket holds it, null when none arrived. @typedef {import('./port.mjs').Outcome & { summary: string | null, parts?: { part: number, status: number, report: boolean }[] }} CloudOutcome */
/**
 * `substitutions` the build's own after _RUNNER and _RUN, which the spec fills; `gcloud` the program that runs; `parts` the
 * folder each part's report is fetched into.
 * @typedef {{ project: string, region: string, config: string, substitutions: string, staging: string, bucket: string, gcloud?: string, parts?: string }} Place
 */

const ENDED = /build (\S+) completed with status "([A-Z_]+)"/;
const CREATED = /Created \[[^\]]*\/builds\/[^\]/]+\]/;
/** The ends Cloud Build gives a build whose step it stopped or never started. */
const NOT_RUN = Object.freeze(/** @type {Record<string, string>} */ ({ TIMEOUT: 'it ran past its timeout', CANCELLED: 'it was cancelled', EXPIRED: 'it waited in the queue past its TTL', INTERNAL_ERROR: 'Cloud Build failed on its side' }));
const TAIL = 16_384;
const STEP = /(args: \['\$\{_RT\}\/ci\/run-tests\.sh')\]/;
const RUN_DIR = /^(\s*)- 'RUN_DIR=\$\{_RUN\}'$/m;
const MAX_BUFFER = 64 * 1024 * 1024;

/** A build asked for and not run: the port's refusal with gcloud's exit. @param {string} message @param {number} exit */
const notRun = (message, exit) => Object.assign(new Error(message), { buildExit: exit });

/** gcloud's submit, its output passed through and its stderr's tail kept. @param {string} gcloud @param {string[]} args */
async function submit(gcloud, args) {
  const child = spawn(gcloud, args, { stdio: ['inherit', 'inherit', 'pipe'] });
  let said = '';
  let created = false;
  child.stderr.on('data', (chunk) => {
    process.stderr.write(chunk);
    said = (said + chunk).slice(-TAIL);
    created ||= CREATED.test(said);
  });
  const status = await exitOf(child);
  return { status, said, created };
}

/** A best-effort gcloud read: its stdout, whatever its exit. @param {string} gcloud @param {string[]} args */
const read = (gcloud, args) => spawnSync(gcloud, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: MAX_BUFFER }).stdout ?? '';

/** @param {string} summary */
function buildIdOf(summary) {
  try {
    return String(JSON.parse(summary).buildId || '');
  } catch {
    return '';
  }
}

/** @param {string} said */
const lastError = (said) => said.split('\n').findLast((l) => l.startsWith('ERROR: '))?.trim() ?? null;

/** @param {Place} at @param {RunSpec} spec @returns {Promise<CloudOutcome>} */
async function build(at, spec) {
  if (!spec.image) throw new Error('Cloud Build runs the runner image by its digest, and the run spec names none');
  const gcloud = at.gcloud ?? 'gcloud';
  const where = ['--project', at.project, '--region', at.region];
  // "^~^": the values split on "~", so a label may hold a comma.
  const { status, said, created } = await submit(gcloud, ['beta', 'builds', 'submit', spec.source, ...where, '--config', at.config, '--substitutions', `^~^_RUNNER=${spec.image}~_RUN=${spec.run}~${at.substitutions}`, '--gcs-source-staging-dir', at.staging, '--quiet']);
  const summary = read(gcloud, ['storage', 'cat', `gs://${at.bucket}/${spec.run}/summary.json`]).replace(/\n+$/, '') || null;
  const ended = ENDED.exec(said);
  if (!summary && ended && Object.hasOwn(NOT_RUN, ended[2])) throw notRun(`Cloud Build ended the build ${ended[1]} ${ended[2]}: ${NOT_RUN[ended[2]]}`, status || 1);
  if (!summary && status !== 0 && !ended && !created) throw notRun(`Cloud Build took no build: ${lastError(said) ?? `gcloud exited ${status}`}`, status);
  const id = summary ? buildIdOf(summary) : '';
  const times = id ? buildTimes(read(gcloud, ['builds', 'describe', id, ...where, '--format=value(createTime,startTime,finishTime)'])) : { buildSeconds: null, provisionSeconds: null };
  return { status, log: null, reports: at.bucket, seconds: { run: times.buildSeconds, provision: times.provisionSeconds }, summary };
}

/** Part `i` of `n`'s config: its step given `--part i/n`, its rows left to the launcher (RUN_JOURNAL=host). @param {string} config @param {number} i @param {number} n */
function partConfig(config, i, n) {
  const text = fs.readFileSync(config, 'utf8');
  if (!STEP.test(text) || !RUN_DIR.test(text)) throw new Error(`${config} has no run-tests.sh step a part can be given to`);
  const file = `${config.replace(/\.ya?ml$/, '')}.part-${i}.yaml`;
  fs.writeFileSync(file, text.replace(STEP, `$1, '--part', '${i}/${n}']`).replace(RUN_DIR, `$&\n$1- 'RUN_JOURNAL=host'`));
  return file;
}

/** Every part's build at once, each part's report folder fetched; a part no build ran is named, and only none at all refused. @param {Place} at @param {RunSpec} spec @returns {Promise<CloudOutcome>} */
async function fanOut(at, spec) {
  const gcloud = at.gcloud ?? 'gcloud';
  const n = spec.parts;
  const configs = Array.from({ length: n }, (_, k) => partConfig(at.config, k + 1, n));
  const runs = await Promise.all(configs.map((config, k) => build({ ...at, config }, { ...spec, run: `${spec.run}-part-${k + 1}` }).catch((/** @type {Error & { buildExit?: number }} */ e) => e)));
  if (runs.every((r) => r instanceof Error)) throw runs[0];
  fs.mkdirSync(String(at.parts), { recursive: true });
  const parts = runs.map((r, k) => {
    const [part, name] = [k + 1, `${spec.run}-part-${k + 1}`];
    const fetched = !(r instanceof Error) && r.summary != null && spawnSync(gcloud, ['storage', 'cp', '-r', `gs://${at.bucket}/${name}`, String(at.parts)], { stdio: ['ignore', 'ignore', 'inherit'] }).status === 0;
    if (!fetched) process.stderr.write(`!! part ${part}/${n} left no report (${r instanceof Error ? r.message : r.summary == null ? 'no summary in the bucket' : 'its folder could not be fetched'}): the run is not passed\n`);
    return { part, status: r instanceof Error ? r.buildExit || 1 : r.status, report: fetched, seconds: r instanceof Error ? null : r.seconds };
  });
  const total = (/** @type {'run' | 'provision'} */ k) => (parts.every((p) => p.seconds?.[k] != null) ? parts.reduce((sum, p) => sum + Number(p.seconds?.[k]), 0) : null);
  return { status: parts.find((p) => p.status !== 0)?.status ?? 0, log: null, reports: at.bucket, seconds: { run: total('run'), provision: total('provision') }, summary: null, parts: parts.map(({ part, status, report }) => ({ part, status, report })) };
}

/** A refusal's exit is gcloud's where a build was asked for, so the wrapper's verdict and rows stay as they were. @param {Place} at @returns {import('./port.mjs').TestExecutor & { keep: (dir: string) => string }} */
export const cloudBuildExecutor = (at) => ({
  name: 'cloud-build',
  run: async (spec) => {
    const result = await attempt(spec, () => (spec.parts > 1 ? fanOut(at, spec) : build(at, spec)));
    if (result.ok) return result;
    const no = /** @type {import('./port.mjs').Refusal} */ (result);
    const exit = /** @type {{ buildExit?: number } | null} */ (no.cause)?.buildExit;
    return exit == null ? no : { ...no, exit };
  },
  /** The merged report into the bucket beside the parts', where its link and the price read it. @param {string} dir */
  keep: (dir) => {
    const r = spawnSync(at.gcloud ?? 'gcloud', ['storage', 'cp', '-r', dir, `gs://${at.bucket}/`], { stdio: ['ignore', 'ignore', 'inherit'] });
    if (r.status !== 0) throw new Error(`gcloud storage cp exited ${r.status ?? r.signal}`);
    return at.bucket;
  },
});
