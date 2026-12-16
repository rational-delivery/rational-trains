// @ts-check
// The test executor's choice and launch (#2221): RT_TEST_EXECUTOR, or RT_LOCAL_RUNNER read as its legacy alias.
//   node rational-trains/lib/test-executor/select.mjs --choose [--here]   executor|engine|location|fell back from|reason; exit 64 refused
//   node rational-trains/lib/test-executor/select.mjs --launch local|image [--engine <e>] [--image <name>@sha256:<digest>] --source <tgz> --reports <dir> --run <run> --checkout <dir> --out <outcome.json>
//   node rational-trains/lib/test-executor/select.mjs --launch kubernetes --image <name>@sha256:<digest> --source <tgz> --reports <dir> --run <run> --checkout <dir> --out <outcome.json>
//   node rational-trains/lib/test-executor/select.mjs --launch cloud-build --image <name>@sha256:<digest> --project <p> --region <r> --machine <type> --config <yaml> --substitutions <after _RUNNER and _RUN> --staging <gs://dir> --bucket <b> --source <tgz> --reports <dir> --run <run> --checkout <dir> --out <outcome.json>
// Kubernetes and Cloud Build run in the parts their free capacity allows (coordinator.mjs, #2236), merged into <reports>/<run>;
// --whole <why> keeps the run in one part, said.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { appEnvSecret, product } from '../product.mjs';
import { ConfigError, googleCloudOff, isMainModule, loadSettings } from '../settings.mjs';
import { collectReport, journalEnv, ociOf, signerOf, testEnvironment } from './bundle.mjs';
import { cloudBuildExecutor } from './cloud-build.mjs';
import { capacityOf, coordinate, fetchPart } from './coordinator.mjs';
import { imageExecutor } from './image.mjs';
import { kubernetesExecutor } from './kubernetes.mjs';
import { clusterOf } from './kubernetes-job.mjs';
import { localExecutor } from './local.mjs';
import { EXECUTORS, REFUSED } from './port.mjs';

export const CHOICES = Object.freeze([...EXECUTORS, 'image,local']);
export const NO_ENGINE = 'no docker or podman answers here';
/** The first container engine that answers, docker first. @param {(engine: string) => boolean} answers */
export const engineOf = (answers) => ['docker', 'podman'].find(answers) ?? null;
const EVENT = fileURLToPath(new URL('../../quality/record-event.mjs', import.meta.url));
const LEGACY = Object.freeze(/** @type {Record<string, string>} */ ({ host: 'local', image: 'image', 'image,host': 'image,local' }));

/**
 * A set RT_TEST_EXECUTOR wins; unset, Cloud Build where the run may use the deployment's project, else RT_LOCAL_RUNNER's
 * value (set above the system's default) in the executor's names, said.
 * @param {{ executor: string | null, legacy: string | null, cloud: boolean }} o @returns {{ choice: string, said: string | null }}
 */
export function effectiveExecutor({ executor, legacy, cloud }) {
  if (executor) return { choice: executor, said: null };
  if (cloud) return { choice: 'cloud-build', said: null };
  if (!legacy) return { choice: 'local', said: null };
  const choice = LEGACY[legacy];
  return { choice, said: `RT_LOCAL_RUNNER=${legacy} is read as RT_TEST_EXECUTOR=${choice}, its legacy alias: set RT_TEST_EXECUTOR=${choice} in its place` };
}

/** `here`: a run on this machine whatever the deployment's project (local-run.sh alone). @param {ReturnType<typeof loadSettings>} settings @param {{ here?: boolean }} [o] */
export function chosenExecutor(settings, { here = false } = {}) {
  const executor = settings.get('testExecutor');
  const cloud = !here && !googleCloudOff(settings);
  const legacy = executor || cloud || settings.sourceOf('localRunner')?.level === 'system' ? null : settings.get('localRunner');
  return effectiveExecutor({ executor, legacy, cloud });
}

/** #2221: a run the executor sends off this machine needs none of its analysers; a setting it cannot read is the check's own failure. @param {ReturnType<typeof loadSettings>} settings */
export function elsewhere(settings) {
  try {
    const { choice } = chosenExecutor(settings);
    return choice === 'cloud-build' ? 'the cloud runs them in the runner image' : choice === 'kubernetes' ? 'RT_TEST_EXECUTOR=kubernetes runs them in the runner image' : null;
  } catch (error) {
    if (error instanceof ConfigError) return null;
    throw error;
  }
}

/**
 * Where the choice runs: an image by the first engine that answers, image,local this machine's tools when none does,
 * Kubernetes in its context's namespace; an image alone with none, Cloud Build with no project and Kubernetes with no
 * context or namespace refuse.
 * @param {{ choice: string, cloud: boolean, answers: (engine: string) => boolean, versionOf: (engine: string) => string | null, host: string, cluster?: () => import('./kubernetes-job.mjs').Cluster }} o
 * @returns {{ executor: import('./port.mjs').Executor, engine: string | null, location: string | null, fellBackFrom: string | null, reason: string | null } | { refused: string }}
 */
export function placeOf({ choice, cloud, answers, versionOf, host, cluster }) {
  const local = { executor: /** @type {const} */ ('local'), engine: null, location: host, fellBackFrom: null, reason: null };
  if (choice === 'local') return local;
  if (choice === 'cloud-build') return cloud ? { ...local, executor: 'cloud-build', location: null } : { refused: 'RT_TEST_EXECUTOR=cloud-build, and RT_GCP_PROJECT is none: Cloud Build runs in a Google Cloud project; nothing ran and nothing is recorded' };
  if (choice === 'kubernetes') {
    try {
      const { context, namespace } = /** @type {NonNullable<typeof cluster>} */ (cluster)();
      return { ...local, executor: 'kubernetes', location: `${context}/${namespace}` };
    } catch (error) {
      return { refused: `${/** @type {Error} */ (error).message}: nothing ran and nothing is recorded` };
    }
  }
  const engine = engineOf(answers);
  if (engine) {
    const version = versionOf(engine);
    return { ...local, executor: 'image', engine, location: version ? `${engine} ${version}` : engine };
  }
  if (choice === 'image,local') return { ...local, fellBackFrom: 'image', reason: NO_ENGINE };
  return { refused: `RT_TEST_EXECUTOR=image, and ${NO_ENGINE}: nothing ran and nothing is recorded. Start docker or podman, or set RT_TEST_EXECUTOR=image,local to run on this machine's tools when none answers` };
}

const PROBE_MS = 30_000;
/** @param {string} engine */
const answering = (engine) => spawnSync(engine, ['info'], { stdio: 'ignore', timeout: PROBE_MS }).status === 0;
/** @param {string} engine */
const engineVersion = (engine) => /\d+\.\d+(?:\.\d+)?/.exec(spawnSync(engine, ['--version'], { encoding: 'utf8', timeout: PROBE_MS }).stdout ?? '')?.[0] ?? null;

/** @param {boolean} here @returns {number} */
function printChoice(here) {
  let settings;
  let chosen;
  try {
    settings = loadSettings();
    chosen = chosenExecutor(settings, { here });
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    process.stderr.write(`!! ${error.message.split('\n')[0]} Nothing ran and nothing is recorded.\n`);
    return REFUSED;
  }
  const { choice, said } = chosen;
  if (said) process.stderr.write(`== ${said}\n`);
  const place = here && ['cloud-build', 'kubernetes'].includes(choice) ? { refused: `RT_TEST_EXECUTOR=${choice} runs the step elsewhere, and local-run.sh runs it on this machine: nothing ran` } : placeOf({ choice, cloud: !googleCloudOff(settings), answers: answering, versionOf: engineVersion, host: os.hostname(), cluster: () => clusterOf(settings) });
  if ('refused' in place) {
    process.stderr.write(`!! ${place.refused}\n`);
    return REFUSED;
  }
  if (place.fellBackFrom) process.stderr.write(`== RT_TEST_EXECUTOR=image,local, and ${NO_ENGINE}: the run is on this machine's tools, recorded as fallen back from image\n`);
  process.stdout.write(`${[place.executor, place.engine, place.location, place.fellBackFrom, place.reason].map((v) => String(v ?? '').replace(/[|\n]/g, ' ')).join('|')}\n`);
  return 0;
}

/**
 * #2230: the run's journal events its launcher sees (waiting, resumed, wait-expired), each written beside the run, as
 * cloud-test.sh writes its start; `settled` once every one is. @param {string} run
 */
function marker(run) {
  /** @type {Promise<unknown>[]} */
  const pending = [];
  const { RUN_BRANCH = '', RUN_COMMIT = '' } = process.env;
  const mark = (/** @type {string} */ stage, /** @type {string} */ detail) => {
    const child = spawn(process.execPath, [EVENT, '--stage', stage, '--id', `${run}:${stage}`, '--branch', RUN_BRANCH, '--head', RUN_COMMIT, '--detail', detail, '--source', 'cloud-test'], { env: journalEnv(process.env), stdio: 'ignore' });
    pending.push(new Promise((done) => (child.on('close', done), child.on('error', done))));
  };
  return { mark, settled: () => Promise.all(pending) };
}

/** The adapter and its free capacity, read once it is built. @param {Record<string, unknown>} o @param {ReturnType<typeof marker>['mark']} mark @returns {{ executor: import('./coordinator.mjs').Executor, capacity: () => import('./coordinator.mjs').Capacity | null } | null} */
export function adapterOf(o, mark) {
  const at = { checkout: String(o.checkout), reports: String(o.reports) };
  if (o.launch === 'local') return { executor: localExecutor(at), capacity: () => null };
  if (o.launch === 'image') return { executor: imageExecutor({ ...at, engine: o.engine ? String(o.engine) : null }), capacity: () => null };
  if (o.launch === 'kubernetes') {
    const settings = loadSettings();
    const [cluster, reports, inbox] = [clusterOf(settings), `folder:${at.reports}`, process.env.RUN_INBOX ?? ''];
    const environment = testEnvironment({ checkout: at.checkout, app: product().appDir, secret: appEnvSecret() });
    /** @type {(part: number, parts: number, get: string, run: string) => Promise<{ status: number }>} */
    const collect = (part, parts, get, run) => (parts > 1 ? fetchPart(get, `${at.reports}/${run}-part-${part}`) : collectReport({ get, run, reports, inbox }));
    const waitMs = Number(settings.get('testWaitSeconds')) * 1000 || undefined;
    return { executor: kubernetesExecutor({ cluster, signer: signerOf(settings), oci: ociOf(settings), environment, reports, inbox, collect, waitMs, mark }), capacity: () => capacityOf('kubernetes', { cluster }) };
  }
  if (o.launch !== 'cloud-build') return null;
  const [project, region, config, substitutions, staging, bucket, machine] = [o.project, o.region, o.config, o.substitutions, o.staging, o.bucket, o.machine].map((v) => String(v ?? ''));
  return { executor: cloudBuildExecutor({ project, region, config, substitutions, staging, bucket, parts: at.reports }), capacity: () => capacityOf('cloud-build', { project, region, machine }) };
}

/** `pick` the tests' stand-in for adapterOf. @param {Record<string, unknown>} o @returns {Promise<number>} */
export async function launch(o, pick = adapterOf) {
  let adapter;
  const events = marker(String(o.run));
  try {
    adapter = pick(o, events.mark);
  } catch (error) {
    process.stderr.write(`!! the ${o.launch} executor refused the run: ${/** @type {Error} */ (error).message}\n`);
    return REFUSED;
  }
  if (!adapter) {
    process.stderr.write(`!! no adapter here launches ${o.launch}: local, image, kubernetes or cloud-build\n`);
    return REFUSED;
  }
  const { executor } = adapter;
  const spec = { run: String(o.run), image: o.image ? String(o.image) : null, source: String(o.source), env: process.env, resources: { machine: null }, parts: 1 };
  const capacity = o.whole && ['cloud-build', 'kubernetes'].includes(executor.name) ? { fit: 1, why: String(o.whole) } : adapter.capacity();
  const result = await coordinate({ executor, spec, capacity, reports: String(o.reports), checkout: String(o.checkout) });
  await events.settled();
  if (!result.ok) {
    const no = /** @type {import('./port.mjs').Refusal} */ (result);
    process.stderr.write(`!! the ${executor.name} executor refused the run: ${no.reason}\n`);
    return no.exit;
  }
  fs.writeFileSync(String(o.out), `${JSON.stringify(result.value)}\n`);
  return result.value.status;
}

if (isMainModule(import.meta.url)) {
  const options = /** @type {const} */ ({ choose: { type: 'boolean' }, here: { type: 'boolean' }, launch: { type: 'string' }, engine: { type: 'string' }, image: { type: 'string' }, source: { type: 'string' }, reports: { type: 'string' }, run: { type: 'string' }, checkout: { type: 'string' }, out: { type: 'string' }, project: { type: 'string' }, region: { type: 'string' }, config: { type: 'string' }, substitutions: { type: 'string' }, staging: { type: 'string' }, bucket: { type: 'string' }, machine: { type: 'string' }, whole: { type: 'string' } });
  const { values } = parseArgs({ options });
  process.exitCode = values.launch ? await launch(values) : values.choose ? printChoice(Boolean(values.here)) : REFUSED;
}
