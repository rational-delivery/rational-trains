// @ts-check
// One run in parts (#2236): the parts chosen by the executor's free capacity, launched through the port, their reports
// merged by ci/merge-parts.mjs in the source they ran from, and that one verdict and report recorded.
//   node rational-trains/lib/test-executor/coordinator.mjs --runner-image   the runner image in RT_KUBERNETES_REGISTRY by digest; exit 64 refused
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { linkModules } from '../../ci/link-modules.mjs';
import { product } from '../product.mjs';
import { isMainModule, loadSettings } from '../settings.mjs';
import { systemPrefix } from '../system-root.mjs';
import { journalEnv } from './bundle.mjs';
import { MACHINE } from './kubernetes-job.mjs';
import { NOT_RUN, REFUSED } from './port.mjs';

/** @typedef {import('./port.mjs').RunSpec} RunSpec */
/** @typedef {import('./port.mjs').TestExecutor & { keep?: (dir: string) => string }} Executor */
/** `fit` how many parts the free room holds, null where unknown; `why` the reading. @typedef {{ fit: number | null, why: string }} Capacity */
/** @typedef {{ part: number, status: number, report: boolean, expired?: boolean }} PartOutcome */

// #2177: three machines halved the lab's run, and every part repeats the checks each part runs whole.
export const MAX_PARTS = 3;
const WRITER = fileURLToPath(new URL('../../quality/write-test-run.mjs', import.meta.url));
const TAG = fileURLToPath(new URL('../../ci/runner-tag.mjs', import.meta.url));
const READ_MS = 60_000;
const WORKSPACE_FILE = 'run-workspace.txt';
const UNITS = /** @type {Record<string, number>} */ ({ m: 1e-3, k: 1e3, M: 1e6, G: 1e9, T: 1e12, Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40 });

/** @param {Capacity} capacity */
export function partsFor({ fit, why }) {
  if (fit == null) return { parts: 1, said: `one part: the free capacity is unknown (${why})` };
  const parts = Math.max(1, Math.min(MAX_PARTS, Math.floor(fit)));
  return { parts, said: `${parts === 1 ? 'one part' : `${parts} parts`}: ${why}` };
}

/** A Kubernetes quantity (4, 500m, 8Gi) as a number, null for none. @param {unknown} text */
function quantity(text) {
  const m = /^(\d+(?:\.\d+)?)(m|k|M|G|T|Ki|Mi|Gi|Ti)?$/.exec(String(text ?? ''));
  return m ? Number(m[1]) * (m[2] ? UNITS[m[2]] : 1) : null;
}

/** The parts the namespace's quotas leave room for, by the tightest cpu or memory quota. @param {any} quotas `get resourcequota -o json` @param {string | null} machine */
export function kubernetesCapacity(quotas, machine) {
  const [, cpu, memory] = /^cpu=([^,]+),memory=(.+)$/.exec(machine ?? MACHINE) ?? [];
  const per = /** @type {Record<string, number | null>} */ ({ cpu: quantity(cpu), memory: quantity(memory) });
  /** @type {{ fit: number, why: string }[]} */
  const fits = (quotas?.items ?? []).flatMap((/** @type {any} */ q) =>
    Object.entries(q.status?.hard ?? {}).flatMap(([key, hard]) => {
      const kind = /^(?:requests\.|limits\.)?(cpu|memory)$/.exec(key)?.[1] ?? '';
      const used = q.status?.used?.[key] ?? '0';
      const [h, u, need] = [quantity(hard), quantity(used), per[kind]];
      return h != null && u != null && need ? [{ fit: (h - u) / need, why: `the quota ${q.metadata?.name} has ${used} of ${hard} ${key} used, ${kind === 'cpu' ? cpu : memory} a part` }] : [];
    }),
  );
  return fits.length ? fits.reduce((a, b) => (b.fit < a.fit ? b : a)) : { fit: null, why: 'no ResourceQuota on cpu or memory in the namespace' };
}

/** @param {string} type a Cloud Build machine type; unset, the default pool's two cores */
const cpusOf = (type) => Number(/_(\d+)$/.exec(type)?.[1] ?? (type === 'E2_MEDIUM' ? 1 : 2));

/** The parts the region's build CPU quota leaves room for beside the builds running. @param {any} quotas `quotas info list` @param {string[]} running their machine types @param {{ region: string, machine: string }} o */
export function cloudBuildCapacity(quotas, running, { region, machine }) {
  const info = (Array.isArray(quotas) ? quotas : []).find((q) => /\/concurrent_public_pool_build_cpus$/.test(String(q?.metric)));
  const dims = info?.dimensionsInfos ?? [];
  const limit = Number((dims.find((/** @type {any} */ d) => d.dimensions?.region === region) ?? dims.find((/** @type {any} */ d) => !Object.keys(d.dimensions ?? {}).length))?.details?.value);
  if (!Number.isFinite(limit) || limit === 0) return { fit: null, why: `no build CPU quota of ${region} could be read` };
  if (limit < 0) return { fit: Infinity, why: `the build CPUs of ${region} are unlimited` };
  const free = limit - running.reduce((n, t) => n + cpusOf(t), 0);
  return { fit: free / cpusOf(machine), why: `${free} of ${limit} build CPUs free in ${region}, ${cpusOf(machine)} a part` };
}

/** @param {string} program @param {string[]} args */
function jsonOf(program, args) {
  const r = spawnSync(program, args, { encoding: 'utf8', timeout: READ_MS, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    return r.status === 0 ? JSON.parse(r.stdout) : null;
  } catch {
    return null;
  }
}

/**
 * The executor's free room; null for this machine, whose slot runs one run at a time.
 * @param {string} name @param {{ cluster?: import('./kubernetes-job.mjs').Cluster, kubectl?: string, gcloud?: string, project?: string, region?: string, machine?: string }} at
 * @returns {Capacity | null}
 */
export function capacityOf(name, { cluster, kubectl = 'kubectl', gcloud = 'gcloud', project = '', region = '', machine = '' }) {
  if (name === 'kubernetes' && cluster) {
    const quotas = jsonOf(kubectl, ['--context', cluster.context, '-n', cluster.namespace, 'get', 'resourcequota', '-o', 'json']);
    return quotas ? kubernetesCapacity(quotas, null) : { fit: null, why: "the namespace's quotas could not be read" };
  }
  if (name !== 'cloud-build') return null;
  const quotas = jsonOf(gcloud, ['quotas', 'info', 'list', '--service=cloudbuild.googleapis.com', `--project=${project}`, '--format=json', '--quiet']);
  const running = quotas && jsonOf(gcloud, ['builds', 'list', '--ongoing', '--project', project, '--region', region, '--format=json(options.machineType)', '--quiet']);
  if (!Array.isArray(running)) return { fit: null, why: `no build CPU quota of ${region} could be read` };
  return cloudBuildCapacity(quotas, running.map((b) => String(b?.options?.machineType ?? '')), { region, machine });
}

/** A part's report by its GET, unpacked into `dir` and never recorded: the merge is the run's one record. @param {string} get @param {string} dir */
export async function fetchPart(get, dir, fetchImpl = fetch) {
  const res = await fetchImpl(get);
  if (!res.ok) throw new Error(`its report could not be fetched: HTTP ${res.status}`);
  fs.mkdirSync(dir, { recursive: true });
  const unpacked = spawnSync('tar', ['-xzf', '-', '-C', dir], { input: Buffer.from(await res.arrayBuffer()) });
  if (unpacked.status !== 0) throw new Error(`its report could not be unpacked: ${String(unpacked.stderr).trim()}`);
  localPaths(dir);
  const status = Number(fs.existsSync(path.join(dir, 'status')) ? fs.readFileSync(path.join(dir, 'status'), 'utf8').trim() : NaN);
  return { status: Number.isInteger(status) ? status : 1 };
}

/** The pod's own workspace (its run-workspace.txt) written as /app in the part's files, which every reader strips as a cloud run's. @param {string} dir */
function localPaths(dir) {
  const kept = path.join(dir, WORKSPACE_FILE);
  const workspace = fs.existsSync(kept) ? fs.readFileSync(kept, 'utf8').trim() : '';
  fs.rmSync(kept, { force: true });
  if (!workspace || workspace === '/app') return;
  const needle = Buffer.from(workspace);
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (!entry.isFile()) continue;
    const bytes = fs.readFileSync(file);
    if (bytes.includes(needle)) fs.writeFileSync(file, bytes.toString('utf8').replaceAll(workspace, '/app'));
  }
}

/** merge-parts.mjs as the unpacked source has it, its context files the run's, with the checkout's node_modules linked. @param {{ source: string, checkout: string, dirs: string[], out: string, failed: string[], expired: number[], env: NodeJS.ProcessEnv }} o */
function mergeInSource({ source, checkout, dirs, out, failed, expired, env }) {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-merge-'));
  try {
    if (spawnSync('tar', ['-xzf', source, '-C', src]).status !== 0) return { status: 2, why: `the source ${source} could not be unpacked` };
    linkModules(checkout, src, { checkout: true });
    const args = [path.join(src, systemPrefix(), 'ci/merge-parts.mjs'), ...dirs, '--out', out, ...failed.flatMap((f) => ['--failed', f]), ...expired.flatMap((k) => ['--expired', String(k)])];
    // Its verdict lines are the wrapper's to print, once, from the summary.
    const r = spawnSync(process.execPath, args, { cwd: src, env, stdio: ['ignore', 'ignore', 'inherit'] });
    return { status: r.status ?? 2, why: `merge-parts.mjs ended ${r.status ?? r.signal}` };
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
  }
}

/**
 * The run launched in the parts capacity allows; several are merged into `<reports>/<run>`, which a bucket executor keeps,
 * and recorded once. A part that failed or left no report fails the verdict, named in the merged report; a part that
 * never ran, its wait for room expired, leaves the run not run (#2230), unless another failed. `writer` the tests' stand-in for
 * the recorder.
 * @param {{ executor: Executor, spec: RunSpec, capacity: Capacity | null, reports: string, checkout: string, say?: (line: string) => void, writer?: string }} o
 * @returns {Promise<import('./port.mjs').Result | { ok: true, value: import('./port.mjs').Outcome & { summary: string | null } }>}
 */
export async function coordinate({ executor, spec, capacity, reports, checkout, say = (line) => process.stdout.write(`${line}\n`), writer = WRITER }) {
  const modules = path.join(checkout, product().appDir, 'node_modules');
  // The merge runs Vitest and the collectors here, from the checkout's install (a coverage worktree may have none).
  const room = capacity?.fit != null && !fs.existsSync(modules) ? { fit: null, why: `the merge here needs ${modules}, which is not installed` } : capacity;
  const { parts, said } = room ? partsFor(room) : { parts: 1, said: null };
  if (said) say(`== the run in ${said}`);
  const result = await executor.run({ ...spec, parts });
  if (!result.ok || parts === 1) return result;
  const value = /** @type {import('./port.mjs').Outcome & { parts: PartOutcome[] }} */ (result.value);
  // No part ran: nothing to merge or record, the executor's not run its word (#2230).
  if (value.parts.every((p) => p.expired)) return result;
  const failed = value.parts.filter((p) => p.report && p.status !== 0).map((p) => `part ${p.part}/${parts} failed, exit ${p.status}`);
  const dirs = value.parts.filter((p) => p.report).map((p) => path.join(reports, `${spec.run}-part-${p.part}`));
  const out = path.join(reports, spec.run);
  /** @type {Record<string, string | undefined>} */
  const env = { ...spec.env, RUN_DIR: spec.run, RUN_RUNNER: spec.env.RUN_RUNNER || executor.name };
  const expired = value.parts.filter((p) => p.expired).map((p) => p.part);
  const merged = mergeInSource({ source: spec.source, checkout, dirs, out, failed, expired, env });
  if (merged.status > 1) say(`!! the parts were not merged (${merged.why}): the run is not passed`);
  let place = `folder:${reports}`;
  try {
    place = executor.keep?.(out) ?? place;
  } catch (error) {
    say(`!! the merged report stays in ${reports}: ${/** @type {Error} */ (error).message}`);
  }
  spawnSync(process.execPath, [writer, '--report', out, '--run', spec.run, '--uploaded', '1', '--inbox', env.RUN_INBOX ?? ''], { env: { ...journalEnv(env), REPORTS_BUCKET: place }, stdio: ['ignore', 'inherit', 'inherit'] });
  const summary = fs.existsSync(path.join(out, 'summary.json')) ? fs.readFileSync(path.join(out, 'summary.json'), 'utf8') : null;
  return { ok: true, value: { ...mergedOutcome(value, merged.status, expired, summary), reports: place, summary } };
}

/**
 * The merge's status, not run (#2230) where a part expired and its merged verdict says so, never the executor's word alone.
 * @param {import('./port.mjs').Outcome & { parts: PartOutcome[] }} value @param {number} status merge-parts.mjs's @param {number[]} expired @param {string | null} summary
 */
function mergedOutcome({ notRun: _executors, ...value }, status, expired, summary) {
  const notRun = status === 1 && expired.length > 0 && verdictOf(summary) === NOT_RUN.verdict;
  return { ...value, status: notRun ? NOT_RUN.exit : status === 0 ? 0 : 1, ...(notRun ? { notRun: NOT_RUN.why } : {}) };
}

/** @param {string | null} summary */
function verdictOf(summary) {
  try {
    return JSON.parse(summary ?? 'null')?.verdict ?? null;
  } catch {
    return null;
  }
}

/** The runner image by the digest its tag has in RT_KUBERNETES_REGISTRY. @param {{ registry: string | null, tag: () => string, resolve: (ref: string) => string }} o */
export function runnerImage({ registry, tag, resolve }) {
  if (!registry) throw new Error('RT_TEST_EXECUTOR=kubernetes pulls the runner image by its digest in RT_KUBERNETES_REGISTRY, which is unset: publish the image there and name it (#2231)');
  const ref = `${registry}:${tag()}`;
  const digest = resolve(ref);
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw new Error(`the runner image ${ref} has no digest there (oras resolve said ${JSON.stringify(digest)}): publish it (#2231)`);
  return `${registry}@${digest}`;
}

if (isMainModule(import.meta.url) && process.argv[2] === '--runner-image') {
  try {
    const tag = () => execFileSync(process.execPath, [TAG], { encoding: 'utf8' }).trim();
    const resolve = (/** @type {string} */ ref) => (spawnSync('oras', ['resolve', ref], { encoding: 'utf8', timeout: READ_MS }).stdout ?? '').trim();
    process.stdout.write(`${runnerImage({ registry: loadSettings().get('kubernetesRegistry') || null, tag, resolve })}\n`);
  } catch (error) {
    process.stderr.write(`!! ${/** @type {Error} */ (error).message}: nothing ran and nothing is recorded\n`);
    process.exitCode = REFUSED;
  }
}
