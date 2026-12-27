#!/usr/bin/env node
// @ts-check
//   node rational-trains/cloud-reviewer/job-sync.mjs [--dry-run] [--downgrade --to v<version>] | --inputs | --clean
// The project's one gemini-reviewer job to this copy's release (#951), run by update.mjs alone: the newest version owns it.
// 0 deployed, current or skipped, 1 a step failed, 2 usage or refused. Its last line is one JSON line.
// --clean prints the release's tag, a tab, and v<version> where the inputs are that release's; 1 where they are not the commit's or the pin's.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { check, integrityLines } from '../ci/copy-integrity.mjs';
import { compareVersions, TAG } from '../ci/copy-refresh.mjs';
import { loadConfig } from '../lib/config.mjs';
import { deploymentOf } from '../lib/files.mjs';
import { laidCheck } from '../lib/laid.mjs';
import { PIN_FILE, readPin } from '../lib/pin.mjs';
import { googleCloudOff, loadSettings } from '../lib/settings.mjs';
import { productRoot, SYSTEM_FOLDER, systemRoot } from '../lib/system-root.mjs';
import { claimObject, releaseObject, renewObject, storeOf } from '../train/lease.mjs';
import { isMain } from '../lib/main.mjs';

const USAGE = 'node rational-trains/cloud-reviewer/job-sync.mjs [--dry-run] [--downgrade --to v<version>] | --inputs | --clean';
const JOB = 'gemini-reviewer';
const LEASE_MS = 10 * 60_000;
const RENEW_MS = 2 * 60_000;
/** Cloud Build, the job's deploy and deploy.sh's read-back. */
const DEPLOY_LIMIT_MS = 45 * 60_000;
/** A job deploy sent before deploy.sh was stopped may still land. */
const REMOTE_MARGIN_MS = 15 * 60_000;
export const SYNC_LIMIT_MS = DEPLOY_LIMIT_MS + 5 * 60_000;

/**
 * @typedef {import('../train/lease.mjs').Store} Store
 * @typedef {{ version: string | null, inputs: string | null }} Labels
 * @typedef {{ version: string, inputs: string, deployment: string | null, at: string }} Claim
 * @typedef {Claim & { operation: string, deadline: string }} Pending  deadline: until then a remote deploy may still land
 * @typedef {{ installed: Claim | null, pending: Pending | null }} JobRecord
 * @typedef {{ operation: string, holder: string, deployment: string | null, version: string, taken_at: string, expires_at: string }} JobLease
 * @typedef {{ code: 0 | 1 | 2, state: string, line: string }} Synced
 */

/** Scoped to the project by its bucket, and to the region and the job by the name. @param {string} region */
export const recordName = (region) => `jobs/${region}/${JOB}.json`;
/** @param {string} region */
export const leaseName = (region) => `jobs/${region}/${JOB}.lease.json`;

/** A label value has no dots: v0.7.26 is v0-7-26. @param {string} version */
export const versionLabel = (version) => `v${version.replaceAll('.', '-')}`;
/** @param {unknown} label */
const fromLabel = (label) => (typeof label === 'string' && !label.includes('.') ? (TAG.exec(label.replaceAll('-', '.'))?.[1] ?? null) : null);

/** deploy.sh's own list of the image's inputs (#943), relative to the system's folder. @param {string} rt */
function imagePaths(rt) {
  const line = /^image_paths=\((.*)\)$/m.exec(fs.readFileSync(path.join(rt, 'cloud-reviewer/deploy.sh'), 'utf8'))?.[1] ?? '';
  const paths = [...line.matchAll(/"\$rt\/([^"]+)"/g)].map((m) => m[1]);
  if (!paths.length) throw new Error(`no image_paths in ${rt}/cloud-reviewer/deploy.sh`);
  return paths;
}

/** @param {string} file the file and every folder above it, as git names them */
const selfAndAbove = (file) => file.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'));

/** @param {string} dir @param {typeof execFileSync} exec @returns {(args: string[], input?: string) => string} */
const gitIn = (dir, exec) => (args, input) => String(exec('git', ['-C', dir, ...args], { encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] }));

/** The product `rt` is laid in, and its pin; null for the system's own tree and a committed copy. @param {string} rt */
function pinnedAt(rt) {
  const root = path.dirname(rt);
  const pin = path.basename(rt) === SYSTEM_FOLDER ? readPin(root) : null;
  return pin && { root, pin };
}

/** The laid release's files by their path in it, every one held to the manifest the pin names; else a throw that names what differs. @param {NonNullable<ReturnType<typeof pinnedAt>>} pinned */
function laidFiles({ root, pin }) {
  const { state, manifest } = laidCheck(root, pin);
  if (state !== 'ok' || !manifest) throw new Error(`${root}: ${integrityLines(check(root)).map((l) => l.trim()).join('; ')}`);
  return Object.keys(manifest.files).map((rel) => rel.slice(SYSTEM_FOLDER.length + 1));
}

/** The laid inputs as `git ls-tree -r` prints them where they are committed: git ignores the laid folder (#2754). @param {string} rt @param {NonNullable<ReturnType<typeof pinnedAt>>} pinned */
function laidEntries(rt, pinned) {
  const files = laidFiles(pinned);
  const paths = imagePaths(rt);
  return files
    .filter((rel) => paths.some((p) => rel === p || rel.startsWith(`${p}/`)))
    .sort()
    .map((rel) => {
      const bytes = fs.readFileSync(path.join(rt, rel));
      const mode = fs.statSync(path.join(rt, rel)).mode & 0o100 ? '100755' : '100644';
      return `${mode} blob ${crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')}\t${rel}`;
    });
}

/** The inputs as committed, less what `git archive` leaves out of a copy: export-ignore, the system's test/ folders. @param {string} rt @param {typeof execFileSync} exec */
function committedEntries(rt, exec) {
  const git = gitIn(rt, exec);
  const entries = git(['ls-tree', '-r', '-z', 'HEAD', '--', ...imagePaths(rt)]).split('\0').filter(Boolean);
  const files = entries.map((e) => e.slice(e.indexOf('\t') + 1));
  const asked = [...new Set(files.flatMap(selfAndAbove))];
  const said = asked.length ? git(['check-attr', '-z', '--stdin', 'export-ignore'], asked.join('\0')).split('\0') : [];
  const ignored = new Set();
  for (let i = 0; i + 2 < said.length; i += 3) if (said[i + 2] === 'set') ignored.add(said[i]);
  return entries.filter((_, i) => !selfAndAbove(files[i]).some((p) => ignored.has(p)));
}

/** One release's inputs hash alike in the factory, in a committed copy (#1049) and in a pinned product. @param {string} rt @param {typeof execFileSync} [exec] */
export function inputsOf(rt, exec = execFileSync) {
  const pinned = pinnedAt(rt);
  const shipped = pinned ? laidEntries(rt, pinned) : committedEntries(rt, exec);
  if (!shipped.length) throw new Error(`none of the image's inputs is in ${rt}: there is nothing to hash`);
  return crypto.createHash('sha256').update(shipped.join('\0')).digest('hex').slice(0, 16);
}

/**
 * The tag that names this release's source here, and `v<version>` where the inputs are that release's own, else null (#943). A throw
 * for inputs that are not the commit's, whose tag the image takes. @param {string} rt @param {typeof execFileSync} [exec]
 */
export function cleanRelease(rt, exec = execFileSync) {
  const pinned = pinnedAt(rt);
  if (pinned) laidFiles(pinned);
  const dir = pinned?.root ?? rt;
  const git = gitIn(dir, exec);
  const guarded = pinned ? [PIN_FILE] : imagePaths(rt);
  if (git(['status', '--porcelain', '--', ...guarded])) throw new Error(`${guarded.join(' ')}: uncommitted changes there in ${dir}: commit them first, the image is tagged by its commit`);
  const release = `v${fs.readFileSync(path.join(rt, 'VERSION'), 'utf8').trim()}`;
  if (pinned) return { tag: release, release };
  const tag = git(['rev-parse', '--show-prefix']).trim() ? `rt-${release}` : release;
  const at = (/** @type {string} */ ref) => git(['ls-tree', '-r', '-z', ref, '--', ...guarded]);
  const tagged = git(['tag', '--list', tag]).trim() ? at(`refs/tags/${tag}`) : '';
  return { tag, release: tagged && tagged === at('HEAD') ? release : null };
}

/** @param {unknown} error */
const firstLine = (error) => String(/** @type {any} */ (error)?.stderr || /** @type {any} */ (error)?.message || error).trim().split('\n')[0];

/** Null for a job not there yet; any other failed read throws. @param {{ project: string, region: string, env: NodeJS.ProcessEnv, exec?: typeof execFileSync }} o @returns {Labels | null} */
function jobLabels({ project, region, env, exec = execFileSync }) {
  let out;
  try {
    out = String(exec('gcloud', ['run', 'jobs', 'describe', JOB, '--project', project, '--region', region, '--format=json'], { encoding: 'utf8', env, timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch (error) {
    if (/NOT_FOUND|Cannot find job/.test(String(/** @type {any} */ (error)?.stderr ?? ''))) return null;
    throw new Error(`could not read ${JOB}'s labels: ${firstLine(error)}`);
  }
  const labels = JSON.parse(out)?.metadata?.labels ?? {};
  return { version: fromLabel(labels['rt-version']), inputs: typeof labels['rt-inputs'] === 'string' ? labels['rt-inputs'] : null };
}

/**
 * deploy.sh as a person runs it, its output on stderr so this tool's JSON line stays last. In a process group of its own, so
 * the bound and a signal to this tool stop gcloud with it, not bash alone (#1049). Status null: it did not end on its own.
 * @param {{ rt: string, root: string, env: NodeJS.ProcessEnv, timeoutMs: number }} o @returns {Promise<{ status: number | null, why: string | null }>}
 */
export const runDeploy = ({ rt, root, env, timeoutMs }) =>
  new Promise((resolve) => {
    const child = spawn('bash', [path.join(rt, 'cloud-reviewer/deploy.sh'), 'gemini'], { cwd: root, env, stdio: ['ignore', 2, 2], detached: true });
    /** @type {string | null} */
    let stopped = null;
    /** @param {NodeJS.Signals} signal */
    const group = (signal) => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {
        // ESRCH: the group has already ended
      }
    };
    /** @param {NodeJS.Signals} signal */
    const forward = (signal) => {
      stopped = `stopped (${signal}) by a signal to job-sync.mjs`;
      group(signal);
    };
    const bound = setTimeout(() => {
      stopped = `stopped (SIGTERM) at its ${timeoutMs / 60_000}-minute bound`;
      group('SIGTERM');
    }, timeoutMs);
    process.on('SIGINT', forward).on('SIGTERM', forward);
    /** @param {{ status: number | null, why: string | null }} r */
    const end = (r) => {
      clearTimeout(bound);
      process.off('SIGINT', forward).off('SIGTERM', forward);
      if (stopped) group('SIGKILL');
      resolve(stopped ? { status: null, why: stopped } : r);
    };
    child.on('error', (e) => end({ status: null, why: e.message }));
    child.on('close', (status, signal) => end({ status, why: signal ? `stopped (${signal})` : null }));
  });

/** @param {string | undefined} body @returns {any} */
const parsed = (body) => {
  try {
    const v = JSON.parse(String(body));
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
};
/** @param {{ version: string | null, inputs: string | null } | null | undefined} a @param {{ version: string, inputs: string }} b */
const same = (a, b) => Boolean(a && a.version === b.version && a.inputs === b.inputs);
/** @param {string | null} d */
const whose = (d) => d ?? 'the first deployment';
/** @param {number} ms */
const iso = (ms) => new Date(ms).toISOString();
/** @param {0 | 1 | 2} code @param {string} state @param {string} line @returns {Synced} */
const done = (code, state, line) => ({ code, state, line });
const LOST = done(0, 'lost', 'skipped: the record changed while it was read, a race lost: the next update reads it again');
/** @param {Pending} p @returns {Claim} */
const claimOf = (p) => ({ version: p.version, inputs: p.inputs, deployment: p.deployment, at: p.at });
/** The newer of the record's version and the job's own. @param {JobRecord} rec @param {Labels | null} job */
const ownerOf = (rec, job) => [rec.installed?.version, job?.version].filter((v) => v != null).sort((a, b) => compareVersions(String(b), String(a)))[0];
/** @param {Labels | null} job */
const labelsSaid = (job) => (job ? `${job.version ?? 'no version'}, ${job.inputs ?? 'no inputs'}` : 'no job');
/** @param {Labels | null} job @param {string} version */
function jobSays(job, version) {
  if (!job) return 'there is no job yet';
  if (job.version !== version) return `the job runs ${job.version ? `v${job.version}` : 'an unlabelled image'}`;
  return `the job runs v${version} of other inputs (${job.inputs})`;
}

/** The record as read, and its write at that generation: a 412 is a lost race, never a win. @param {Store} store @param {string} name @param {boolean} dryRun */
async function openRecord(store, name, dryRun) {
  const at = await store.read(name);
  let generation = at?.generation ?? null;
  const was = parsed(at?.body);
  const book = {
    /** @type {JobRecord} */
    rec: { installed: was?.installed ?? null, pending: was?.pending ?? null },
    /** @param {JobRecord} next */
    async write(next) {
      if (!dryRun) {
        const w = generation == null ? await store.create(name, JSON.stringify(next)) : await store.replace(name, JSON.stringify(next), generation);
        if (!w.ok) return false;
        generation = w.generation;
      }
      book.rec = next;
      return true;
    },
  };
  return book;
}

/** @param {{ store: Store, operation: string, region: string, deployment: string | null, version: string, now: () => number }} o @returns {import('../train/lease.mjs').Lifecycle<JobLease>} */
const jobLease = ({ store, operation, region, deployment, version, now }) => ({
  store,
  name: leaseName(region),
  parse: parsed,
  ours: (held) => held.operation === operation,
  body: (kept, nowMs) => ({ operation, holder: `${os.hostname()} (job-sync.mjs)`, deployment, version, taken_at: kept?.taken_at ?? iso(nowMs), expires_at: iso(nowMs + LEASE_MS) }),
  now,
});

/** @param {JobLease | null} held */
const heldSaid = (held) => (held ? `${whose(held.deployment)}'s update deploys v${held.version} under its lease until ${held.expires_at}` : 'another update won the race for its lease');

/**
 * Under a lease on the job: a pending claim reconciled against the job's labels, then a deploy only for a version not older
 * than the record's and the job's own, recorded pending before and installed only once its labels read back.
 * @param {{ env?: NodeJS.ProcessEnv, rt?: string, root?: string, store?: Store | null, describe?: () => Labels | null,
 *   deploy?: (o: { timeoutMs: number }) => Promise<{ status: number | null, why: string | null }>, now?: () => number,
 *   dryRun?: boolean, downgrade?: string | null, log?: (line: string) => void }} [o]
 * @returns {Promise<Synced>}
 */
export async function sync(o = {}) {
  const { env = process.env, rt = systemRoot(), now = Date.now, dryRun = false, downgrade = null, log = (l) => console.log(l) } = o;
  if (googleCloudOff(loadSettings({ env }))) return done(0, 'off', 'no cloud job: Google Cloud is off (RT_GCP_PROJECT=none)');
  const store = o.store === undefined ? storeOf(env) : o.store;
  if (!store) return done(0, 'off', 'not synced: the locks bucket is off (RT_LEASES_OFF=1)');
  const version = fs.readFileSync(path.join(rt, 'VERSION'), 'utf8').trim();
  if (downgrade && downgrade !== `v${version}`) return done(2, 'refused', `--downgrade --to ${downgrade}: this copy is v${version}, the one version it deploys`);
  const cfg = loadConfig({ env });
  const mine = { version, inputs: inputsOf(rt), deployment: deploymentOf(env) ?? null };
  const describe = o.describe ?? (() => jobLabels({ project: cfg.project, region: cfg.region, env }));
  const deploy = o.deploy ?? ((x) => runDeploy({ rt, root: o.root ?? productRoot(env), env, ...x }));
  const operation = `${os.hostname()}-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const lifecycle = jobLease({ store, operation, region: cfg.region, deployment: mine.deployment, version, now });
  if (!dryRun) {
    const got = await claimObject({ ...lifecycle, live: (held, nowMs) => Date.parse(String(held?.expires_at)) > nowMs });
    if (got.outcome === 'held') return done(0, 'busy', `skipped: ${heldSaid(got.lease)}`);
  }
  try {
    return await underLease();
  } finally {
    if (!dryRun) await releaseObject(lifecycle).catch(() => null);
  }

  async function underLease() {
    const book = await openRecord(/** @type {Store} */ (store), recordName(cfg.region), dryRun);
    const job = describe();
    const unsettled = await settle(book, job);
    if (unsettled) return unsettled;
    const owner = ownerOf(book.rec, job);
    if (owner && compareVersions(version, owner) < 0 && !downgrade) return done(0, 'older', `skipped: the job is v${owner}'s, newer than this copy's v${version}: the newest version owns it`);
    if (same(job, mine)) {
      if (!same(book.rec.installed, mine) && !(await book.write({ installed: { ...mine, at: iso(now()) }, pending: null }))) return LOST;
      return done(0, 'current', `current: the job runs v${version}, inputs ${mine.inputs}: nothing deployed`);
    }
    if (dryRun) return done(0, 'would', `would deploy v${version}, inputs ${mine.inputs}: ${jobSays(job, version)}`);
    return deployUnder(book, jobSays(job, version));
  }

  /** A claim left pending counts once its labels read back, never before: null once settled. @param {Awaited<ReturnType<typeof openRecord>>} book @param {Labels | null} job @returns {Promise<Synced | null>} */
  async function settle(book, job) {
    const p = book.rec.pending;
    if (!p) return null;
    if (Date.parse(p.deadline) > now()) return done(0, 'busy', `skipped: ${whose(p.deployment)}'s deployment of v${p.version}, started ${p.at}, may still land until ${p.deadline}`);
    const landed = same(job, p);
    if (!(await book.write({ installed: landed ? claimOf(p) : book.rec.installed, pending: null }))) return LOST;
    log(`the deployment of v${p.version} by ${whose(p.deployment)}, left pending: ${landed ? 'it landed, recorded installed' : 'it never landed, dropped'}`);
    return null;
  }

  /** @param {Awaited<ReturnType<typeof openRecord>>} book @param {string} why */
  async function deployUnder(book, why) {
    const started = now();
    /** @type {Pending} */
    const pending = { ...mine, at: iso(started), operation, deadline: iso(started + DEPLOY_LIMIT_MS + REMOTE_MARGIN_MS) };
    const before = book.rec.installed;
    if (!(await book.write({ installed: before, pending }))) return LOST;
    log(`deploying v${version} (${why}): recorded pending until ${pending.deadline}`);
    const timer = setInterval(() => void renewObject(lifecycle).catch(() => null), RENEW_MS);
    let ran;
    try {
      ran = await deploy({ timeoutMs: DEPLOY_LIMIT_MS });
    } finally {
      clearInterval(timer);
    }
    const job = describe();
    const landed = same(job, mine);
    const mayLand = !landed && ran.status === null;
    if (!(await book.write({ installed: landed ? claimOf(pending) : before, pending: mayLand ? pending : null }))) return done(1, 'lost', `the record changed under this update's lease: read ${recordName(cfg.region)} before deploying again`);
    if (landed && ran.status !== 0) return done(1, 'failed', `deployed v${version}, its labels read back, but deploy.sh ${ran.why ?? `exited ${ran.status}`}: its lines above say what to fix`);
    if (landed) return done(0, 'deployed', `deployed v${version}, inputs ${mine.inputs}, read back from the job's labels`);
    const kept = mayLand ? `: a deploy it sent may still land, so its claim stays pending until ${pending.deadline}` : '';
    return done(1, 'failed', `not deployed: deploy.sh ${ran.why ?? `exited ${ran.status}`}, and the job's labels read ${labelsSaid(job)}${kept}`);
  }
}

/** What --clean and --inputs print. @param {boolean} clean */
function answer(clean) {
  if (!clean) return inputsOf(systemRoot());
  const { tag, release } = cleanRelease(systemRoot());
  return `${tag}\t${release ?? ''}`;
}

if (isMain(import.meta.url)) {
  /** @type {{ 'dry-run'?: boolean, downgrade?: boolean, to?: string, inputs?: boolean, clean?: boolean } | null} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { 'dry-run': { type: 'boolean' }, downgrade: { type: 'boolean' }, to: { type: 'string' }, inputs: { type: 'boolean' }, clean: { type: 'boolean' } } }));
  } catch {
    a = null;
  }
  if (!a || Boolean(a.downgrade) !== (a.to !== undefined) || (a.to !== undefined && !TAG.test(a.to))) {
    console.error(USAGE);
    process.exit(2);
  }
  if (a.inputs || a.clean) {
    try {
      console.log(answer(Boolean(a.clean)));
    } catch (error) {
      console.error(`job-sync: ${firstLine(error)}`);
      process.exitCode = 1;
    }
  } else {
    /** @type {Synced} */
    let r;
    try {
      r = await sync({ dryRun: a['dry-run'], downgrade: a.downgrade ? a.to : null });
    } catch (error) {
      r = { code: 1, state: 'failed', line: `not synced: ${firstLine(error)}` };
    }
    console.log(r.line);
    console.log(JSON.stringify(r));
    process.exitCode = r.code;
  }
}
