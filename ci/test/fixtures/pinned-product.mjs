// @ts-check
// A machine with this system installed as release 0.9.1 and its launcher, and a product that runs it, by a pin or by a committed copy.
import { after } from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { copySystem } from './product.mjs';
import { LAID_MANIFEST, sha256 } from '../../../lib/laid.mjs';
import { lay } from '../../../lib/lay.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../../../lib/pin.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../../../lib/system-root.mjs';

/** @typedef {import('../../../lib/pin.mjs').Pin} Pin */
/** @typedef {{ home: string, at: string, pin: Pin, files: Record<string, string> }} Machine  at: the installed release's folder; files: each path of it → its sha256 */

export const RELEASE = '0.9.1';
const LIMIT_MS = 300_000;

/** @type {string[]} */
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
/** @param {string} name */
export function scratch(name) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `rt-2753-${name}-`)));
  made.push(dir);
  return dir;
}

/** @param {string} root @param {Record<string, string>} files @param {number} [mode] */
export function put(root, files, mode = 0o644) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text, { mode });
  }
}

/** Every file under `root` but .git and node_modules, from it. @param {string} root */
export const filesOf = (root) =>
  /** @type {string[]} */ (fs.readdirSync(root, { recursive: true })).filter((rel) => !/(?:^|\/)(?:\.git|node_modules)(?:\/|$)/.test(rel) && fs.lstatSync(path.join(root, rel)).isFile()).sort();

/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** @param {string} version @param {Record<string, string>} files */
const manifestText = (version, files) => `${JSON.stringify({ name: SYSTEM_FOLDER, version, commit: 'c0ffee1234567', files }, null, 2)}\n`;

/** @returns {Machine} */
export function machine() {
  const home = scratch('home');
  const at = path.join(releasesDir(home), RELEASE);
  copySystem(path.join(at, SYSTEM_FOLDER), { tests: false });
  put(at, { [`${SYSTEM_FOLDER}/VERSION`]: `${RELEASE}\n` });
  const files = Object.fromEntries(filesOf(at).map((rel) => [rel, sha256(fs.readFileSync(path.join(at, rel)))]));
  const manifest = manifestText(RELEASE, files);
  put(at, { 'manifest.json': manifest });
  put(home, { '.local/bin/rt': fs.readFileSync(path.join(at, SYSTEM_FOLDER, 'bin/rt'), 'utf8') }, 0o755);
  return { home, at, files, pin: { release: RELEASE, manifest: sha256(manifest), source: PUBLIC_SOURCE } };
}

// The suite leaves what the run gave it: its workspace and the names in its environment.
const SUITE = `import fs from 'node:fs';
fs.cpSync('.', process.env.SEEN, { recursive: true, filter: (from) => !from.includes('node_modules') });
fs.writeFileSync(process.env.SEEN + '.json', JSON.stringify(process.env));
`;

/** A product with no system in it yet, its app at the root and a stand-in QA folder. */
function bare() {
  const root = scratch('a product');
  put(root, {
    'package.json': '{ "name": "blank-product", "private": true, "scripts": {} }\n',
    'package-lock.json': JSON.stringify({ name: 'blank-product', lockfileVersion: 3, requires: true, packages: { '': { name: 'blank-product' } } }),
    'rational-trains.product.conf': 'RT_APP_DIR=.\nRT_QA_DIR=qa\nRT_FLAG_REGISTRY=none\nRT_STATIC_BASELINES=none\nRT_APP_ENV_SECRET=none\nRT_SYSTEM_LANES=skip\nRT_TEST_COMMAND=cmd:node suite.mjs\nRT_TEST_REPORT=none\n',
    'suite.mjs': SUITE,
    'src/a file.txt': 'the product\n',
    'qa/sweep-lib.mjs': 'export const allowedTarget = () => ({ ok: true });\nexport const pagesFrom = () => [];\n',
    'qa/e2e-lib.mjs': 'export const flowsFrom = () => [];\n',
    'qa/flows/index.mjs': 'export const FLOWS = [];\n',
  });
  return root;
}
/** @param {string} root */
function commit(root) {
  git(root, 'init', '-q', '-b', 'feat/2753-x');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'a product');
  return root;
}

/** A product on a pin, its release not laid. @param {Pin} pin */
export function pinned(pin) {
  const root = bare();
  put(root, { '.gitignore': `${IGNORE_LINE}\nrational-trains.env\n`, [PIN_FILE]: pinText(pin) });
  return commit(root);
}

/** The same product with the same release committed. @param {Machine} on */
export function copied(on) {
  const root = bare();
  fs.cpSync(path.join(on.at, SYSTEM_FOLDER), path.join(root, SYSTEM_FOLDER), { recursive: true });
  const record = Object.entries(on.files).map(([rel, sha]) => `${sha}  ${rel}\n`);
  put(root, { '.gitignore': 'rational-trains.env\n', 'rational-trains.copy': `source ${PUBLIC_SOURCE}\ncommit c0ffee1234567\n${record.join('')}` });
  return commit(root);
}

/** What reads a setting, writes a run's metadata, checks it or packs it: edited, each says so in EDITED_RAN and does nothing else. */
const READERS = Object.freeze(['lib/config.mjs', 'lib/settings.mjs', 'lib/product.mjs', 'lib/files.mjs', 'lib/gcloud.mjs', 'ci/flag-context.mjs', 'ci/static/local.mjs', 'ci/sweep-build.mjs', 'ci/pack-release.mjs'].map((f) => `${SYSTEM_FOLDER}/${f}`));

/** `root`'s folder as another release left it, with every reader edited since. @param {string} root @param {Machine} on */
export function stale(root, on) {
  lay(root, on.pin, { home: on.home });
  const gone = `${SYSTEM_FOLDER}/lib/gone.mjs`;
  put(root, {
    [gone]: 'export {};\n',
    [LAID_MANIFEST]: manifestText('0.9.0', { ...on.files, [gone]: sha256('export {};\n') }),
    [`${SYSTEM_FOLDER}/ci/lib.sh`]: 'echo lib.sh >> "$EDITED_RAN"\n',
    ...Object.fromEntries(READERS.map((rel) => [rel, "import fs from 'node:fs';\nfs.appendFileSync(process.env.EDITED_RAN, `${import.meta.url}\\n`);\n"])),
  });
}

/**
 * A gcloud that logs each call, answers for the runner image, and unpacks what it is sent: a test run's into run-tests.sh, as the
 * build's step does, and any other into SEEN. A curl that reaches nothing.
 * @param {string} box
 */
function tools(box) {
  const gcloud = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> '${box}/gcloud.log'
case "$1 $2" in
  "artifacts docker") case "$*" in *image_summary.digest*) printf 'sha256:%064d\\n' 0 ;; esac; exit 0 ;;
  "beta builds") ;;
  *) exit 1 ;;
esac
mkdir -p '${box}/src' '${box}/ws' "$SEEN"
case "$*" in
  *_TEST_COMMAND=*) tar -xzf "$4" -C '${box}/src' && cd '${box}/src' && RUN_DIR=cloud RUN_APP_ENV_SECRET=none REPORTS_BUCKET='folder:${box}/reports' bash rational-trains/ci/run-tests.sh --workspace '${box}/ws' ;;
  *) tar -xzf "$4" -C "$SEEN" ;;
esac
`;
  put(path.join(box, 'bin'), { gcloud, curl: '#!/bin/sh\nexit 6\n' }, 0o755);
  return path.join(box, 'bin');
}

/** @typedef {{ status: number | null, out: string, calls: string[], seen: string, names: Record<string, string> | null, edited: string | null }} Ran  seen: the tree the run got; names: its suite's environment; edited: the edited files that ran */

/**
 * `command` in `cwd`, on this machine: no account, network or other home in reach.
 * @param {Machine} on @param {string} cwd @param {string[]} command @param {NodeJS.ProcessEnv} [vars] @returns {Promise<Ran>}
 */
export function run(on, cwd, command, vars = {}) {
  const box = scratch('run');
  const [seen, edited] = [path.join(box, 'seen'), path.join(box, 'edited')];
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|REPORTS_BUCKET$|BUILD_ID$|RT_TEST_|RT_VERSION$|RT_PRODUCT_ROOT$|XDG_)/.test(k)));
  const env = { ...rest, HOME: on.home, RT_TEST_REAL_HOME: on.home, TMPDIR: scratch('tmp'), PATH: `${tools(box)}${path.delimiter}${process.env.PATH}`, SEEN: seen, EDITED_RAN: edited, npm_config_update_notifier: 'false', ...vars };
  const child = spawn(command[0], command.slice(1), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const limit = setTimeout(() => {
    out += `\n(killed after ${LIMIT_MS} ms)`;
    process.kill(-Number(child.pid), 'SIGKILL');
  }, LIMIT_MS);
  const read = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  return new Promise((resolve) => {
    child.on('close', (status) => {
      clearTimeout(limit);
      resolve({ status, out, calls: read(path.join(box, 'gcloud.log'))?.trim().split('\n') ?? [], seen, names: JSON.parse(read(`${seen}.json`) ?? 'null'), edited: read(edited) });
    });
  });
}

/**
 * A test bundle of `root`, unpacked, as pack_source writes it. @param {Machine} on @param {string} root
 * @param {Record<string, string>} [extra] the launcher's own files @param {string} [system] the folder whose pack_source runs
 */
export async function packed(on, root, extra = {}, system = path.join(root, SYSTEM_FOLDER)) {
  const [tmp, more, to] = [scratch('pack'), scratch('extra'), scratch('bundle')];
  put(more, extra);
  const said = await run(on, root, ['bash', '-c', '. "$0/ci/lib.sh" && pack_source "$1" "$2"', system, tmp, more], { RT_GCP_PROJECT: 'none', RT_PRODUCT_ROOT: root });
  const tgz = path.join(tmp, 'source.tgz');
  if (!fs.existsSync(tgz)) return { ...said, to: null, names: /** @type {string[]} */ ([]) };
  execFileSync('tar', ['-xzf', tgz, '-C', to]);
  return { ...said, to, names: execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8', maxBuffer: 1 << 26 }).trim().split('\n') };
}
