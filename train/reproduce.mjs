#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/reproduce.mjs --version v<version> [--snapshot <file>] [--dir <path>] [--source <owner/repo>] [--from <url|path>]
// A sandbox at a released version: a fresh HOME and product repository under --dir, the release's copy from its artifact,
// a run's settings snapshot replayed without its secrets, the journal SQLite; then the copy's system smoke there, through
// the launcher it prints. 0 the smoke passed, 1 a step or the smoke failed, 2 usage or refused.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { copiedFiles, fetchRelease, Refused, TAG, versionAt } from '../ci/copy-refresh.mjs';
import { isMain } from '../lib/main.mjs';
import { systemRepo } from '../lib/product.mjs';
import { ENV_FILE, NONE, PRODUCT_FILE, REGISTRY } from '../lib/settings.mjs';
import { PUBLIC_SOURCE, SYSTEM_FOLDER } from '../lib/system-root.mjs';

const USAGE = 'node rational-trains/train/reproduce.mjs --version v<version> [--snapshot <file>] [--dir <path>] [--source <owner/repo>] [--from <url|path>]';
const TIMEOUT_MS = 300_000;
/** Whatever the snapshot says, so nothing reaches a real project. */
const FORCED = Object.freeze({ RT_GCP_PROJECT: NONE });
/** The facts a product's file must give for the smoke, where the snapshot gives none. */
const SANDBOX_FACTS = Object.freeze({ RT_APP_DIR: '.', RT_QA_DIR: NONE, RT_FLAG_REGISTRY: NONE });
/** An absolute path, alone or after `folder:`, `name=` or a comma, never a URL's `//`: a sandbox writes under its folder alone. */
const ABSOLUTE = /(?:^|[=:,\s])\/(?!\/)/;
const SECRETS = new Set(REGISTRY.filter((e) => e.secret).flatMap((e) => [e.variable, e.was]).filter(Boolean));
const TO = /** @type {const} */ ({ env: 'env', probe: 'env', local: 'local', project: 'project' });

/** @typedef {{ variable?: unknown, level?: unknown, value?: unknown, secret_set?: unknown, digest?: unknown }} Row */
/** @typedef {{ env: Record<string, string>, local: Record<string, string>, project: Record<string, string>, secrets: string[], left: string[] }} Plan */

/** A settings_snapshots export: a JSON array or one row per line, of one digest. @param {string} file */
export function readSnapshot(file) {
  /** @type {Row[]} */
  let rows;
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    rows = text.startsWith('[') ? JSON.parse(text) : text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
    if (!Array.isArray(rows)) throw new Error('not a list of rows');
  } catch (error) {
    throw new Refused(`${file} is not a settings_snapshots export (a JSON array, or one JSON row per line): ${/** @type {Error} */ (error).message}`);
  }
  const digests = [...new Set(rows.map((r) => String(r?.digest ?? '')))];
  if (digests.length > 1) throw new Refused(`${file} holds ${digests.length} settings digests (${digests.join(', ')}): export the rows of one`);
  return { digest: digests[0] || null, rows };
}

/** Why a row with a value stays out of the sandbox, or null. @param {string} variable @param {string} value @param {unknown} level @param {ReadonlySet<string>} known */
function leftOut(variable, value, level, known) {
  if (!variable) return 'the row names no variable';
  if (!known.has(variable)) return 'not a setting of this release';
  if (Object.hasOwn(FORCED, variable)) return `${FORCED[/** @type {keyof typeof FORCED} */ (variable)]} in every sandbox`;
  if (ABSOLUTE.test(value)) return `it names a path outside the sandbox (${value})`;
  if (!Object.hasOwn(TO, String(level))) return `its level ${JSON.stringify(level)} is none a sandbox replays`;
  if (/[\r\n\0]/.test(value) || (value.includes('"') && value.includes("'"))) return 'its value does not fit one quoted line';
  return null;
}

/**
 * Each row's home in the sandbox: the environment (an env or a probe row), a local file or the product's file; a secret
 * is named and never set, a system row comes with the copy's own defaults.
 * @param {readonly Row[]} rows @param {ReadonlySet<string>} known the release's own variables @returns {Plan}
 */
export function replayPlan(rows, known) {
  /** @type {Plan} */
  const plan = { env: {}, local: {}, project: {}, secrets: [], left: [] };
  for (const row of rows) {
    const { variable: v, level, value: raw, secret_set: set } = row ?? {};
    const variable = String(v ?? '');
    if (set != null || SECRETS.has(variable)) {
      if ([true, 'true', 1, '1'].includes(/** @type {any} */ (set)) || raw != null) plan.secrets.push(variable);
      continue;
    }
    if (raw == null || level === 'system') continue;
    const value = String(raw);
    const why = leftOut(variable, value, level, known);
    if (why) plan.left.push(`${variable || '(no name)'}: ${why}`);
    else plan[TO[/** @type {keyof typeof TO} */ (String(level))]][variable] = value;
  }
  plan.secrets.sort();
  return plan;
}

/** @param {string} s */
const shellQuoted = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
/** @param {Record<string, string>} vars */
const envLines = (vars) => Object.entries(vars).map(([k, v]) => `${k}=${v.includes('"') ? `'${v}'` : `"${v}"`}\n`).join('');
/** @param {import('node:child_process').SpawnSyncReturns<string>} r */
const failure = (r) => (r.stderr || String(r.error ?? '')).trim().split('\n')[0];

/** The release's variables, as its own settings loader names them. @param {string} product @param {Record<string, string>} env */
function knownTo(product, env) {
  const r = spawnSync(process.execPath, [path.join(product, SYSTEM_FOLDER, 'lib/settings.mjs'), '--names'], { cwd: product, env, encoding: 'utf8', timeout: TIMEOUT_MS });
  if (r.status !== 0) throw new Error(`the release's settings loader does not name its settings: ${failure(r)}`);
  const { names = [], was = [] } = JSON.parse(r.stdout);
  return new Set([...names, ...was]);
}

/**
 * The release's copy into the product's rational-trains/, from its artifact as a copy refresh reads it.
 * @param {{ tag: string, source: string, dir: string, product: string, from?: string, gh?: import('../ci/copy-refresh.mjs').Gh, log: (line: string) => void }} o
 */
function install({ tag, source, dir, product, from, gh, log }) {
  const { tree, commit, digest } = fetchRelease({ source, tag, dir, from, gh, log });
  const version = versionAt(path.join(tree, 'VERSION'));
  if (`v${version}` !== tag) throw new Error(`${tag}'s VERSION reads ${version ?? 'nothing'}`);
  for (const rel of copiedFiles(tree)) {
    fs.mkdirSync(path.dirname(path.join(product, SYSTEM_FOLDER, rel)), { recursive: true });
    fs.copyFileSync(path.join(tree, rel), path.join(product, SYSTEM_FOLDER, rel));
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { commit, digest };
}

/** The launcher: its command, else bash, in the product with `env` alone. @param {string} file @param {string} product @param {Record<string, string>} env */
function writeLauncher(file, product, env) {
  const vars = Object.entries(env).map(([k, v]) => shellQuoted(`${k}=${v}`));
  const script = ['#!/bin/sh', "# usage: enter [command [args...]]: the command (bash by default) in the sandbox's product, with this environment alone", `cd ${shellQuoted(product)} || exit 1`, '[ $# -gt 0 ] || set -- bash', `exec /usr/bin/env -i ${vars.join(' ')} "$@"`];
  fs.writeFileSync(file, `${script.join('\n')}\n`, { mode: 0o755 });
  return (/** @type {string[]} */ args) => spawnSync(file, args, { env: {}, encoding: 'utf8', timeout: TIMEOUT_MS });
}

/** @param {{ digest: string | null }} snap @param {Plan} plan @returns {string[]} */
const replayLines = (snap, plan) => [
  `settings: snapshot ${snap.digest ?? '(no digest)'} replayed, ${Object.keys(plan.env).length} in the environment, ${Object.keys(plan.local).length} in ${ENV_FILE}, ${Object.keys(plan.project).length} in ${PRODUCT_FILE}`,
  `secrets left unset: ${plan.secrets.join(', ') || 'none was set'}`,
  ...plan.left.map((line) => `left out: ${line}`),
];

/** A new or empty folder and its parts; Refused where it holds anything. @param {string | null} dir */
function folders(dir) {
  if (dir && fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Refused(`${dir} is not empty: a sandbox is made in a new or empty folder`);
  const root = dir ? path.resolve(dir) : fs.mkdtempSync(path.join(os.tmpdir(), 'rt-reproduce-'));
  const [home, product, tmp, fetched] = ['home', 'product', 'tmp', 'fetch'].map((d) => path.join(root, d));
  for (const d of [home, product, tmp, fetched]) fs.mkdirSync(d, { recursive: true });
  return { root, home, product, tmp, fetched };
}

/**
 * @param {{ tag: string, snapshot?: string | null, dir?: string | null, source?: string | null, from?: string, gh?: import('../ci/copy-refresh.mjs').Gh, log?: (line: string) => void }} o
 * @returns {{ dir: string, home: string, product: string, launcher: string, plan: Plan, ok: boolean }}
 */
export function reproduce({ tag, snapshot = null, dir = null, source = null, from, gh, log = console.log }) {
  if (!TAG.test(tag)) throw new Refused(`--version takes a release tag of the system, v<major>.<minor>.<patch>: ${JSON.stringify(tag)}`);
  const snap = snapshot ? readSnapshot(snapshot) : null;
  const { root, home, product, tmp, fetched } = folders(dir);
  const src = source ?? systemRepo() ?? PUBLIC_SOURCE;
  const { commit, digest } = install({ tag, source: src, dir: fetched, product, from, gh, log });

  const bare = { PATH: [path.dirname(process.execPath), process.env.PATH ?? ''].join(path.delimiter), HOME: home, TMPDIR: tmp };
  const plan = snap ? replayPlan(snap.rows, knownTo(product, bare)) : replayPlan([], new Set());
  const given = new Set(Object.keys({ ...plan.env, ...plan.local, ...plan.project }));
  const own = Object.fromEntries(Object.entries(SANDBOX_FACTS).filter(([k]) => !given.has(k)));
  fs.writeFileSync(path.join(product, PRODUCT_FILE), envLines({ ...own, ...plan.project }));
  if (Object.keys(plan.local).length) fs.writeFileSync(path.join(product, ENV_FILE), envLines(plan.local));
  const launcher = path.join(root, 'enter');
  const inSandbox = writeLauncher(launcher, product, { ...plan.env, ...bare, RT_PRODUCT_ROOT: product, CLOUDSDK_CONFIG: path.join(home, '.config', 'gcloud'), CLOUDSDK_CORE_CHECK_GCE_METADATA: 'false', GCE_METADATA_HOST: 'metadata.invalid', ...FORCED });
  const git = inSandbox(['git', 'init', '-q', '-b', 'main']);
  const record = git.status === 0 ? inSandbox([process.execPath, path.join(SYSTEM_FOLDER, 'ci/copy-integrity.mjs'), '--write', '--source', src, '--commit', commit, '--root', product]) : git;
  if (record.status !== 0) throw new Error(`the sandbox's product is not set up: ${failure(record)}`);

  log(`reproduce: ${tag} of ${src} at ${commit.slice(0, 12)}${digest ? `, artifact sha256:${digest}` : ''}, in ${root}`);
  for (const line of snap ? replayLines(snap, plan) : []) log(line);
  if (Object.keys(own).length) log(`the sandbox's own, not the snapshot's: ${Object.entries(own).map(([k, v]) => `${k}=${v}`).join(' ')}`);
  log(`the journal: SQLite under the sandbox's HOME (RT_GCP_PROJECT=${NONE})`);
  const smoke = inSandbox([process.execPath, path.join(SYSTEM_FOLDER, 'ci/system-smoke.mjs'), '--root', product]);
  log(`${smoke.stdout}${smoke.stderr}`.trim() || `system smoke: no output (exit ${smoke.status})`);
  log(`sandbox: ${root}`);
  log(`enter: ${launcher}   (env -i HOME=${home} RT_PRODUCT_ROOT=${product} RT_GCP_PROJECT=${NONE} …; a command, else bash, in the product)`);
  return { dir: root, home, product, launcher, plan, ok: smoke.status === 0 };
}

if (isMain(import.meta.url)) {
  /** @type {Record<string, string | undefined>} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { version: { type: 'string' }, snapshot: { type: 'string' }, dir: { type: 'string' }, source: { type: 'string' }, from: { type: 'string' } } }));
  } catch {
    a = {};
  }
  if (!a.version) {
    console.error(USAGE);
    process.exit(2);
  }
  try {
    process.exit(reproduce({ tag: a.version, snapshot: a.snapshot, dir: a.dir, source: a.source, from: a.from }).ok ? 0 : 1);
  } catch (error) {
    console.error(`reproduce: ${/** @type {Error} */ (error).message}`);
    process.exit(error instanceof Refused ? 2 : 1);
  }
}
