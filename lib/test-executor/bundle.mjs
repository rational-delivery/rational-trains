// @ts-check
// #2226: a run elsewhere's source and report by presigned URLs; #2227: its source as an OCI artifact, pulled by digest.
//   node rational-trains/lib/test-executor/bundle.mjs --worker <scratch> [run-tests.sh's arguments]   (the bootstrap's own)
import { execFile, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { ORAS } from '../../ci/image-pins.mjs';
import { linkModules } from '../../ci/link-modules.mjs';
import { putArchive, upload } from '../../ci/upload-report.mjs';
import { kernelOf } from '../platform.mjs';
import { isMainModule } from '../settings.mjs';
import { systemPrefix } from '../system-root.mjs';
import { exitOf } from './local.mjs';
import { REFUSED } from './port.mjs';

/**
 * #2226 #2228: `names` read from `file`, never their values; `secret` delivered as APP_ENV, a Kubernetes Secret's key `.env`.
 * @typedef {{ file: string, names: string[], secret: string | null }} TestEnvironment
 */
/** @typedef {{ repository: string, secret: string }} Oci */
/** @typedef {ReturnType<typeof registryAccess>} RegistryAccess */
/** @typedef {{ env: { RUN_SOURCE_GET?: string, RUN_SOURCE_OCI?: string, RUN_SOURCE_REGISTRY_CONFIG?: string, RUN_REPORT_PUT: string, RUN_TEST_ENV: string, RUN_REPORTS_AT: string }, reports: string[], access?: RegistryAccess }} Staged */

const SIGNER = 'RT_TEST_BUNDLE_SIGNER';
const REGISTRY_DIR = '/var/run/rt-bundle-registry';
const ARTIFACT_TYPE = 'application/vnd.rational-trains.source.v1';
const LAYER_TYPE = 'application/vnd.oci.image.layer.v1.tar+gzip';
const TTL_SECONDS = 6 * 3600;
const MARGIN_SECONDS = 3600;
const WORKSPACE_FILE = 'run-workspace.txt';
const WRITER = fileURLToPath(new URL('../../quality/write-test-run.mjs', import.meta.url));
const RUN_TESTS = fileURLToPath(new URL('../../ci/run-tests.sh', import.meta.url));
// #2230: a Pod's network may answer nothing in its first seconds (a NetworkPolicy applied about a second after its
// start): the source's fetch that got no answer, never one that got an HTTP status, and its pull are tried again for START_SECONDS.
const START_SECONDS = 15;
const FETCH = [
  'const fs = await import("node:fs");',
  `const get = async (i = 0) => fetch(process.env.RUN_SOURCE_GET).catch(async (e) => (i < ${START_SECONDS} ? (await new Promise((ok) => setTimeout(ok, 1000)), get(i + 1)) : { ok: false, status: e.cause?.code ?? e.message }));`,
  'if (process.env.RUN_SOURCE_GET) {',
  'const r = await get();',
  'if (!r.ok) { console.error(`!! the source bundle could not be fetched (${r.status}): no test ran`); process.exit(64); }',
  'fs.writeFileSync(process.argv[1], Buffer.from(await r.arrayBuffer()));',
  '} else if (!process.env.RUN_SOURCE_OCI) { console.error("!! the run names no source, RUN_SOURCE_GET or RUN_SOURCE_OCI: no test ran"); process.exit(64); }',
  'else if (!fs.existsSync(process.env.RUN_SOURCE_REGISTRY_CONFIG || "/nonexistent")) { console.error(`!! no registry login at ${process.env.RUN_SOURCE_REGISTRY_CONFIG || "RUN_SOURCE_REGISTRY_CONFIG, unset"}: mount RT_TEST_BUNDLE_PULL_SECRET there (#2227). No test ran`); process.exit(64); }',
  'fs.writeFileSync(process.argv[2], process.env.RUN_REPORT_PUT ?? "", { mode: 0o600 });',
].join(' ');
const PULL = [
  'if [ -n "${RUN_SOURCE_OCI:-}" ]; then',
  `  have=$(oras version 2>/dev/null | sed -n 's/^Version: *\\([^+]*\\).*/\\1/p') || true`,
  `  [ "$have" = ${ORAS.version} ] || { echo "!! the run pulls its source with oras ${ORAS.version}, and this image has \${have:-none}: rebuild the runner image from test-runner.Dockerfile (#2227). No test ran" >&2; exit 64; }`,
  `  tries=0; until oras pull --registry-config "$RUN_SOURCE_REGISTRY_CONFIG" -o "$root/oci" "$RUN_SOURCE_OCI" >&2; do tries=$((tries + 5)); [ "$tries" -lt ${START_SECONDS} ] || { echo "!! the source bundle could not be pulled from $RUN_SOURCE_OCI: no test ran" >&2; exit 64; }; sleep 5; done`,
  '  mv "$root/oci/source.tgz" "$root/source.tgz"',
  'fi',
].join('\n');
const BOOT = [
  'set -eu',
  'root=$(mktemp -d "${TMPDIR:-/tmp}/rt-run.XXXXXX")',
  'mkdir "$root/src"',
  `node --input-type=module -e '${FETCH}' "$root/source.tgz" "$root/puts"`,
  PULL,
  'tar -xzf "$root/source.tgz" -C "$root/src"',
  'rm -f "$root/source.tgz"',
  'exec env -u RUN_SOURCE_GET -u RUN_REPORT_PUT node "$root/src/${0}lib/test-executor/bundle.mjs" --worker "$root" "$@"',
].join('\n');

/**
 * The journal cloud-test.sh's own recorders write to (#1474), for a recorder the launcher starts: RUN_JOURNAL_PROJECT's,
 * else, for a run it sent off with RT_GCP_PROJECT=none, the files' own. @param {Record<string, string | undefined>} env
 */
export function journalEnv({ RT_GCP_PROJECT, ...env }) {
  if (env.RUN_JOURNAL_PROJECT) return { ...env, RT_GCP_PROJECT: env.RUN_JOURNAL_PROJECT };
  return RT_GCP_PROJECT === 'none' ? env : { ...env, RT_GCP_PROJECT };
}

/** @param {string} text a .env's */
const namesIn = (text) => [...new Set([...text.matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm)].map((m) => m[1]))];

/** @param {{ checkout: string, app: string, secret: string | null }} o @returns {TestEnvironment} */
export function testEnvironment({ checkout, app, secret }) {
  const file = path.posix.join(app, '.env');
  const at = path.join(checkout, file);
  return { file, names: fs.existsSync(at) ? namesIn(fs.readFileSync(at, 'utf8')) : [], secret: secret && secret !== 'none' ? secret : null };
}

/** @param {TestEnvironment | null} wanted @param {string | undefined} given APP_ENV @returns {string | null} */
export function environmentRefusal(wanted, given) {
  const have = new Set(namesIn(given ?? ''));
  const missing = (wanted?.names ?? []).filter((n) => !have.has(n));
  if (!missing.length) return null;
  const from = wanted?.secret ? `deliver the secret ${wanted.secret} as APP_ENV` : 'RT_APP_ENV_SECRET names no secret to deliver them from';
  return `the product's tests read ${missing.join(', ')} from ${wanted?.file}, and this run was given ${given ? 'a .env without them' : 'no .env'}: ${from} (#2226). No test ran`;
}

/** @param {{ get: (key: string) => string | null | undefined }} settings @returns {string} */
export function signerOf(settings) {
  const signer = settings.get('testBundleSigner');
  if (!signer) throw new Error(`${SIGNER} is unset: a run elsewhere takes its source and puts its report by presigned URLs, which the deployment's own signer makes: cmd: and its command (#2226)`);
  return signer;
}

/** @param {string} signer cmd:<command> @param {'GET' | 'PUT'} method @param {string} key */
export function presign(signer, method, key, seconds = TTL_SECONDS) {
  const r = spawnSync('sh', ['-c', `${signer.replace(/^cmd:/, '')} "$@"`, 'sign', method, key, String(seconds)], { encoding: 'utf8', timeout: 60_000 });
  const url = (r.stdout ?? '').trim();
  if (r.status !== 0 || !/^https?:\/\/\S+$/.test(url)) throw new Error(`${SIGNER} could not sign ${method} ${key}: ${(r.stderr ?? '').trim() || `exit ${r.status}, ${url ? 'no URL' : 'nothing'} printed`}`);
  return url;
}

/** @param {{ get: (key: string) => string | null | undefined }} settings @returns {Oci | null} */
export function ociOf(settings) {
  const repository = settings.get('testBundleRepository');
  if (!repository || repository === 'none') return null;
  const secret = settings.get('testBundlePullSecret');
  if (!secret) throw new Error('RT_TEST_BUNDLE_REPOSITORY is set and RT_TEST_BUNDLE_PULL_SECRET is not: the run pulls its source with a read-only registry login mounted into its container, which imagePullSecrets never gives it (#2227)');
  return { repository, secret };
}

export function orasInstall(platform = kernelOf(), arch = process.arch) {
  const [system, cpu] = [platform === 'darwin' ? 'darwin' : 'linux', arch === 'arm64' ? 'arm64' : 'amd64'];
  const file = `oras_${ORAS.version}_${system}_${cpu}.tar.gz`;
  const sum = ORAS.sha256[/** @type {keyof typeof ORAS.sha256} */ (`${system}/${cpu}`)];
  return `curl -fsSLO https://github.com/oras-project/oras/releases/download/v${ORAS.version}/${file} && echo '${sum}  ${file}' | ${system === 'darwin' ? 'shasum -a 256' : 'sha256sum'} -c - && tar -xzf ${file} -C /usr/local/bin oras`;
}

/** By the launcher's own registry login. @param {Oci['repository']} repository @param {string} source @param {string} run @returns {Promise<string>} the artifact by digest */
async function pushSource(repository, source, run) {
  const probe = spawnSync('oras', ['version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) throw new Error(`RT_TEST_BUNDLE_REPOSITORY sends the source bundle with oras, and this launcher has none: install oras ${ORAS.version} (about 6 MB, one binary), ${orasInstall()} (#2227). Nothing was pushed`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-oci-'));
  try {
    fs.copyFileSync(source, path.join(dir, 'source.tgz'));
    const tag = `rt-${run}`.replace(/[^\w.-]/g, '-').slice(0, 128);
    await promisify(execFile)('oras', ['push', '--artifact-type', ARTIFACT_TYPE, '--export-manifest', 'manifest.json', `${repository}:${tag}`, `source.tgz:${LAYER_TYPE}`], { cwd: dir, timeout: 600_000 }).catch((/** @type {Error & { stderr?: string }} */ e) => {
      throw new Error(`the source bundle did not go up to ${repository}: ${e.stderr?.trim() || e.message}`);
    });
    return `${repository}@sha256:${crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'manifest.json'))).digest('hex')}`;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** #2228 renders it beside imagePullSecrets: the dockerconfigjson Secret, read-only, where the bootstrap's oras reads it. @param {string} secret */
export const registryAccess = (secret) => ({
  volumes: [{ name: 'rt-bundle-registry', secret: { secretName: secret, items: [{ key: '.dockerconfigjson', path: 'config.json' }] } }],
  volumeMounts: [{ name: 'rt-bundle-registry', mountPath: REGISTRY_DIR, readOnly: true }],
});

/**
 * `lasts` the seconds the run may take, its wait for room included: every link outlives it by a margin (#2472).
 * @param {{ source: string, run: string, parts?: number, signer: string, environment: TestEnvironment, reports: string, oci?: Oci | null, fetchImpl?: typeof fetch, lasts?: number }} o
 * @returns {Promise<Staged>}
 */
export async function stageBundle({ source, run, parts = 1, signer, environment, reports, oci = null, fetchImpl = fetch, lasts = 0 }) {
  const seconds = Math.max(TTL_SECONDS, Math.ceil(lasts) + MARGIN_SECONDS);
  const sign = (/** @type {'GET' | 'PUT'} */ method, /** @type {string} */ name) => presign(signer, method, `${run}/${name}`, seconds);
  const pulled = oci && { RUN_SOURCE_OCI: await pushSource(oci.repository, source, run), RUN_SOURCE_REGISTRY_CONFIG: `${REGISTRY_DIR}/config.json` };
  if (!pulled) {
    const sent = await fetchImpl(sign('PUT', 'source.tgz'), { method: 'PUT', body: fs.readFileSync(source) });
    if (!sent.ok) throw new Error(`the source bundle did not go up: HTTP ${sent.status}`);
  }
  const names = Array.from({ length: parts }, (_, i) => `report-${i + 1}.tgz`);
  const env = { ...(pulled || { RUN_SOURCE_GET: sign('GET', 'source.tgz') }), RUN_REPORT_PUT: names.map((n) => sign('PUT', n)).join(' '), RUN_TEST_ENV: JSON.stringify(environment), RUN_REPORTS_AT: reports };
  return { env, reports: names.map((n) => sign('GET', n)), ...(oci ? { access: registryAccess(oci.secret) } : {}) };
}

/** #2228's Job command: the image's bash, node and tar alone, and its oras for an OCI source. @param {string} [prefix] */
export const bootstrapCommand = (prefix = systemPrefix()) => ['bash', '-c', BOOT, prefix];

/**
 * @param {{ get: string, run: string, reports: string, inbox?: string, writer?: string, fetchImpl?: typeof fetch, env?: NodeJS.ProcessEnv }} o
 * @returns {Promise<{ status: number, uploaded: boolean }>}
 */
export async function collectReport({ get, run, reports, inbox = '', writer = WRITER, fetchImpl = fetch, env = process.env }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-report-'));
  try {
    const res = await fetchImpl(get);
    if (!res.ok) throw new Error(`the run's report could not be fetched: HTTP ${res.status}`);
    const unpacked = spawnSync('tar', ['-xzf', '-', '-C', dir], { input: Buffer.from(await res.arrayBuffer()) });
    if (unpacked.status !== 0) throw new Error(`the run's report could not be unpacked: ${String(unpacked.stderr).trim()}`);
    const kept = path.join(dir, WORKSPACE_FILE);
    const workspace = fs.existsSync(kept) ? fs.readFileSync(kept, 'utf8').trim() : '';
    fs.rmSync(kept, { force: true });
    const uploaded = await upload(dir, reports, run).then(
      () => true,
      (/** @type {Error} */ e) => (console.error(`!! the report was not kept in ${reports}: ${e.message}`), false),
    );
    spawnSync(process.execPath, [writer, '--report', dir, '--run', run, '--uploaded', uploaded ? '1' : '0', '--inbox', inbox], { env: { ...journalEnv(env), RUN_DIR: run, RUN_WORKSPACE: workspace, REPORTS_BUCKET: reports }, stdio: 'inherit' });
    const read = path.join(dir, 'status');
    const status = fs.existsSync(read) ? Number(fs.readFileSync(read, 'utf8').trim()) : NaN;
    return { status: Number.isInteger(status) ? status : 1, uploaded };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** @param {string} root the bootstrap's scratch, `src` unpacked in it @param {string[]} args @param {NodeJS.ProcessEnv} env @param {string} [runTests] @returns {Promise<number>} */
export async function work(root, args, env, runTests = RUN_TESTS) {
  const wanted = /** @type {TestEnvironment | null} */ (JSON.parse(env.RUN_TEST_ENV || 'null'));
  const refusal = environmentRefusal(wanted, env.APP_ENV);
  const part = Number(/^(\d+)\//.exec(args[args.indexOf('--part') + 1] ?? '')?.[1] ?? 1);
  const puts = path.join(root, 'puts');
  const put = (fs.existsSync(puts) ? fs.readFileSync(puts, 'utf8') : '').split(/\s+/).filter(Boolean)[part - 1];
  fs.rmSync(puts, { force: true });
  if (refusal || !put) {
    console.error(`!! ${refusal ?? `the run names no presigned PUT for part ${part}'s report (RUN_REPORT_PUT, #2226): no test ran`}`);
    return REFUSED;
  }
  const [src, ws, home] = ['src', 'app', 'home'].map((d) => path.join(root, d));
  const image = env.RUN_IMAGE_APP || '/app';
  fs.mkdirSync(ws);
  fs.mkdirSync(home);
  linkModules(image, ws, { root: src });
  for (const name of fs.readdirSync(image)) {
    if (!fs.existsSync(path.join(ws, name)) && !fs.existsSync(path.join(src, name))) fs.symlinkSync(path.join(image, name), path.join(ws, name));
  }
  const { APP_ENV, ...rest } = env;
  const appEnv = APP_ENV ? { APP_ENV, RUN_APP_ENV_SECRET: wanted?.secret ?? 'APP_ENV' } : { RUN_APP_ENV_SECRET: 'none' };
  const own = { HOME: home, RUN_JOURNAL: 'host', REPORTS_BUCKET: env.RUN_REPORTS_AT || `folder:${path.join(root, 'out')}`, RUN_REPORT_BY: 'launcher', RUN_INSTALL_HERE: '', RUN_PREPARE_COMMAND: '', RUN_PREPARE_OUTPUTS: '' };
  let status = await exitOf(spawn('bash', [runTests, '--workspace', ws, ...args], { cwd: src, env: { ...rest, ...appEnv, ...own }, stdio: 'inherit' }));
  const report = path.join(src, 'report');
  fs.mkdirSync(report, { recursive: true });
  fs.writeFileSync(path.join(report, WORKSPACE_FILE), fs.realpathSync(ws));
  await putArchive(report, put).catch((/** @type {Error} */ e) => {
    console.error(`!! ${e.message}: the launcher has no report of this run`);
    status ||= 1;
  });
  fs.rmSync(root, { recursive: true, force: true });
  return status;
}

if (isMainModule(import.meta.url)) {
  const [flag, root, ...args] = process.argv.slice(2);
  process.exitCode = flag === '--worker' && root ? await work(root, args, process.env) : REFUSED;
}
