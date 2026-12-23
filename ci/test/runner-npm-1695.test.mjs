// Imported first: the made-up names, before the code it tests.
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DOCKERFILE, managerOf, NO_INSTALL, NPM_INSTALL, OLD_INSTALL_FILTERS, runnerTag, workspaceDirs } from '../runner-tag.mjs';
import { ConfigError } from '../../lib/settings.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { notHeld } from './fixtures/product.mjs';
import { product } from './run-side.mjs';

const root = productRoot();
const SCRIPT = path.join(systemRoot(), 'ci/runner-tag.mjs');
const FIRST_LINE = `RUN pnpm install --frozen-lockfile ${OLD_INSTALL_FILTERS.map((f) => `--filter "${f}"`).join(' ')} && pnpm store prune`;
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
const tagOf = (dir, env = {}) => runnerTag({ root: dir, env });
const committed = fs.readFileSync(path.join(root, DOCKERFILE), 'utf8');

/** The lines of a rendered Dockerfile that are not comments and name pnpm. @param {string} text */
const pnpmLines = (text) => text.split('\n').filter((l) => !l.startsWith('#') && /pnpm/.test(l));

function npmProduct() {
  const dir = tmp('rt-1695-npm-');
  write(dir, 'package.json', JSON.stringify({ name: 'rd-site', private: true, scripts: { build: 'astro build' }, dependencies: { astro: '^5.0.0' } }));
  write(dir, 'package-lock.json', JSON.stringify({ name: 'rd-site', lockfileVersion: 3, packages: { 'node_modules/astro': { version: '5.0.0' } } }));
  write(dir, DOCKERFILE, committed);
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  return dir;
}

test("#1695 the first product: pnpm, and its install line", { skip: notHeld('pnpm-lock.yaml') }, () => {
  const r = tagOf(root);
  assert.equal(r.manager, 'pnpm');
  assert.equal(r.dockerfile.split('\n').filter((l) => /^RUN (?:pnpm install|npm ci)\b/.test(l)).join('\n'), FIRST_LINE);
  assert.equal(managerOf(root), 'pnpm');
});

test('#1695 an npm product: npm ci, a tag from its lockfile, its own image', () => {
  const dir = npmProduct();
  const r = tagOf(dir);
  assert.equal(r.manager, 'npm');
  assert.equal(managerOf(dir), 'npm');
  assert.deepEqual(r.staged, ['package-lock.json', 'package.json']);
  assert.deepEqual([r.dockerfile.split('\n').at(-3), pnpmLines(r.dockerfile)], [NPM_INSTALL, []]);
  if (!notHeld('pnpm-lock.yaml')) assert.notEqual(r.tag, tagOf(root).tag, "not the checkout's own pnpm tag");
  assert.equal(tagOf(dir, { RT_INSTALL_FILTERS: 'none' }).tag, r.tag, 'none is the whole package, as unset');
  write(dir, 'package.json', JSON.stringify({ name: 'rd-site', private: true, scripts: { build: 'astro build --verbose' }, dependencies: { astro: '^5.0.0' } }));
  assert.equal(tagOf(dir).tag, r.tag, 'a script install does not run moves nothing');
  write(dir, 'package-lock.json', JSON.stringify({ name: 'rd-site', lockfileVersion: 3, packages: { 'node_modules/astro': { version: '5.0.1' } } }));
  const relocked = tagOf(dir).tag;
  assert.notEqual(relocked, r.tag, 'a changed lockfile is a new image');
  write(dir, 'package.json', JSON.stringify({ name: 'rd-site', private: true, dependencies: { astro: '^5.0.1' } }));
  assert.notEqual(tagOf(dir).tag, relocked, 'a changed dependency is a new image');
  write(dir, '.npmrc', 'engine-strict=true\n');
  const untracked = tagOf(dir);
  assert.deepEqual(untracked.staged, ['package-lock.json', 'package.json'], 'an untracked .npmrc never goes up');
  git(dir, 'add', '.npmrc');
  const withRc = tagOf(dir);
  assert.deepEqual(withRc.staged, ['package-lock.json', '.npmrc', 'package.json']);
  assert.notEqual(withRc.tag, untracked.tag);
});

test('#1695 what the tag refuses: pnpm filters for npm, npm workspaces, two lockfiles or none', () => {
  const dir = npmProduct();
  assert.throws(() => tagOf(dir, { RT_INSTALL_FILTERS: '@rd/site...' }), (e) => e instanceof ConfigError && /installs with npm .*none or left out/.test(e.message));
  write(dir, 'package.json', JSON.stringify({ name: 'rd-site', workspaces: ['packages/*'] }));
  assert.throws(() => tagOf(dir), (e) => e instanceof ConfigError && /npm workspaces/.test(e.message));
  write(dir, 'pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  assert.throws(() => managerOf(dir), (e) => e instanceof ConfigError && /both pnpm-lock\.yaml and package-lock\.json/.test(e.message));
  const empty = tmp('rt-1695-none-');
  assert.throws(() => managerOf(empty), (e) => e instanceof ConfigError && /root has no product adapter/.test(e.message));
});

test('#1695 the CLI stages an npm product and writes its Dockerfile; one repository, the tag apart', () => {
  const dir = npmProduct();
  const out = tmp('rt-1695-stage-');
  const run = spawnSync(process.execPath, [SCRIPT, '--stage', path.join(out, 'manifests'), '--dockerfile', path.join(out, 'Dockerfile')], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: tmp('rt-1695-home-') },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), tagOf(dir).tag);
  assert.deepEqual(fs.readdirSync(path.join(out, 'manifests')).sort(), ['package-lock.json', 'package.json']);
  assert.match(fs.readFileSync(path.join(out, 'Dockerfile'), 'utf8'), new RegExp(`^${NPM_INSTALL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  assert.match(fs.readFileSync(path.join(systemRoot(), 'ci/cloud-test.sh'), 'utf8'), /^RUNNER=\$REGION-docker\.pkg\.dev\/\$PROJECT\/\$REPOSITORY\/app-test-runner$/m);
  assert.match(fs.readFileSync(path.join(systemRoot(), 'ci/lib.sh'), 'utf8'), /^ {2}image=\$\{registry:-\$RUNNER\}:\$tag$/m);
});

function bareProduct() {
  const dir = tmp('rt-604-bare-');
  write(dir, 'package.json', JSON.stringify({ name: 'colleague', private: true, scripts: { test: 'node --test' } }));
  write(dir, DOCKERFILE, committed);
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  return dir;
}

test('#604 RT_INSTALL_COMMAND=none: no lockfile asked for, npm, an image with no install line', () => {
  const dir = bareProduct();
  const none = { RT_INSTALL_COMMAND: 'none' };
  assert.equal(managerOf(dir, 'none'), 'npm');
  const r = tagOf(dir, none);
  assert.equal(r.manager, 'npm');
  assert.deepEqual(r.staged, ['package.json']);
  assert.deepEqual([r.dockerfile.split('\n').at(-3), pnpmLines(r.dockerfile)], [NO_INSTALL, []]);
  assert.doesNotMatch(r.dockerfile, /^RUN (?:pnpm install|npm ci)\b/m);
  assert.equal(tagOf(dir, { ...none, RT_INSTALL_FILTERS: 'none' }).tag, r.tag);
  assert.throws(() => tagOf(dir, { ...none, RT_INSTALL_FILTERS: 'colleague...' }), (e) => e instanceof ConfigError && /RT_INSTALL_COMMAND is none/.test(e.message));
  write(dir, 'package.json', JSON.stringify({ name: 'colleague', private: true, scripts: { test: 'node --test --verbose' } }));
  assert.equal(tagOf(dir, none).tag, r.tag, 'a script install does not run moves nothing');
  write(dir, 'package.json', JSON.stringify({ name: 'colleague', private: true, dependencies: { x: '1' } }));
  assert.notEqual(tagOf(dir, none).tag, r.tag);
  write(dir, 'rational-trains.product.conf', 'RT_INSTALL_COMMAND=none\n');
  const cli = spawnSync(process.execPath, [SCRIPT, '--manager'], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmp('rt-604-home-'), ...NAMES_ENV } });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout, 'npm\n');
});

function pnpmProduct(pin = 'pnpm@10.33.0') {
  const dir = tmp('rt-604-pnpm-');
  write(dir, 'package.json', JSON.stringify({ name: 'root', private: true, ...(pin ? { packageManager: pin } : {}) }));
  write(dir, 'pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  write(dir, 'pnpm-workspace.yaml', 'packages:\n  - "apps/*"\n');
  write(dir, 'apps/web/package.json', JSON.stringify({ name: '@x/app', dependencies: { vitest: '^3.0.0' } }));
  write(dir, DOCKERFILE, committed);
  git(dir, 'init', '-q');
  return dir;
}

// protects: an npm product's image carrying pnpm, a product with no JS lockfile built by a lockfile it lacks, or neither one built at all
test('[1936-a55318] npm renders npm ci with no pnpm; pnpm at the pin package.json names; a declared install by itself; neither is refused naming RT_INSTALL_COMMAND', () => {
  const npm = tagOf(npmProduct());
  assert.deepEqual([npm.manager, npm.dockerfile.split('\n').at(-3), pnpmLines(npm.dockerfile)], ['npm', 'RUN npm ci && npm cache clean --force', []]);
  assert.match(tagOf(pnpmProduct('pnpm@9.15.4+sha512.abc')).dockerfile, /^RUN npm install -g pnpm@9\.15\.4 && npm cache clean --force$/m, "the product's pin, never the system's");
  for (const pin of [null, 'npm@10.0.0', 'pnpm@^10', 'pnpm@10.33.0 && curl x']) {
    assert.throws(() => tagOf(pnpmProduct(pin)), (e) => e instanceof ConfigError && /packageManager is .*installs pnpm at the version the product pins there/.test(e.message), String(pin));
  }
  const bare = bareProduct();
  write(bare, 'deps.txt', 'left-pad==1.0.0\n');
  git(bare, 'add', '-A');
  const declared = tagOf(bare, { RT_INSTALL_COMMAND: 'make deps', RT_INSTALL_INPUTS: 'deps.txt' });
  assert.deepEqual([declared.dockerfile.split('\n').at(-3), pnpmLines(declared.dockerfile), declared.staged], ['RUN make deps', [], ['deps.txt']]);
  assert.throws(() => tagOf(bare), (e) => e instanceof ConfigError && /root has no product adapter.*Set RT_INSTALL_COMMAND/.test(e.message));
  assert.throws(() => tagOf(bare, { RT_PRODUCT_ADAPTER: 'none' }), (e) => e instanceof ConfigError && /RT_PRODUCT_ADAPTER is none.*Set RT_INSTALL_COMMAND/.test(e.message));
});

// protects: an adapter whose scripts run with pnpm rendering `pnpm install` on an image that never installed pnpm
test("#1936 C3 the image installs every manager but Node's own npm at its pin, whatever the adapter's scripts manager", () => {
  const dir = pnpmProduct();
  const js = JSON.parse(fs.readFileSync(path.join(root, `${systemPrefix()}lib/seams/js.adapter.json`), 'utf8'));
  write(dir, 'mine.adapter.json', JSON.stringify({ ...js, id: 'mine', scripts: 'pnpm' }));
  git(dir, 'add', '-A');
  const got = tagOf(dir, { RT_PRODUCT_ADAPTER: 'mine.adapter.json' });
  assert.equal(got.manager, 'pnpm');
  assert.match(got.dockerfile, /^RUN npm install -g pnpm@10\.33\.0 && npm cache clean --force$/m);
  const declared = tagOf(dir, { RT_PRODUCT_ADAPTER: 'mine.adapter.json', RT_INSTALL_COMMAND: 'pnpm install --frozen-lockfile', RT_INSTALL_INPUTS: 'pnpm-lock.yaml' });
  assert.match(declared.dockerfile, /^RUN npm install -g pnpm@10\.33\.0 && npm cache clean --force$/m, 'a declared pnpm command too');
});

test('#604 the key unset: the lockfile decides; no lockfile is refused naming the key; a command with no inputs naming RT_INSTALL_INPUTS (#457)', () => {
  const npm = npmProduct();
  const pnpm = pnpmProduct();
  assert.deepEqual([tagOf(npm).manager, tagOf(pnpm).manager], ['npm', 'pnpm']);
  assert.equal(tagOf(pnpm, { RT_INSTALL_COMMAND: '' }).tag, tagOf(pnpm).tag, 'empty is unset');
  const bare = bareProduct();
  assert.throws(() => managerOf(bare), (e) => e instanceof ConfigError && /root has no product adapter.*Set RT_INSTALL_COMMAND in rational-trains\.product\.conf \(or none/.test(e.message));
  for (const dir of [bare, npm]) assert.throws(() => tagOf(dir, { RT_INSTALL_COMMAND: 'make deps' }), (e) => e instanceof ConfigError && /RT_INSTALL_COMMAND is "make deps", and RT_INSTALL_INPUTS is unset/.test(e.message));
});

// protects: an RT_INSTALL_COMMAND set only where the run is launched lost at the Cloud Build boundary, its runner refusing a product with no lockfile
test('#604 an environment-only RT_INSTALL_COMMAND=none reaches the cloud run, which runs the product\'s test script with no lockfile', () => {
  const CLOUD_TEST = fs.readFileSync(path.join(root, `${systemPrefix()}ci/cloud-test.sh`), 'utf8');
  const BUILD = fs.readFileSync(path.join(root, `${systemPrefix()}ci/cloudbuild-tests.yaml`), 'utf8');
  const RUN_TESTS = fs.readFileSync(path.join(root, `${systemPrefix()}ci/run-tests.sh`), 'utf8').split('\n');
  const launcher = CLOUD_TEST.split('\n').find((l) => l.startsWith('install_command=$('));
  assert.ok(launcher, 'cloud-test.sh resolves the install command');
  assert.match(CLOUD_TEST, /~_INSTALL_COMMAND=\$install_command[~"]/);
  assert.match(CLOUD_TEST, / RUN_INSTALL_COMMAND=\$install_command /, 'the run on this machine too');
  assert.match(BUILD, /- 'RUN_INSTALL_COMMAND=\$\{_INSTALL_COMMAND\}'/);
  assert.match(BUILD, /^ {2}_INSTALL_COMMAND: ''$/m);
  assert.doesNotMatch(BUILD, /- 'RT_INSTALL_COMMAND=/, 'the lanes never see RT_INSTALL_COMMAND from the step');
  const at = RUN_TESTS.findIndex((l) => l.trimStart().startsWith('words=$('));
  const manager = at < 0 ? null : RUN_TESTS.slice(at, at + 2).join('\n');
  const suite = RUN_TESTS.find((l) => l.includes('"$pm" run "$suite_command")'));
  assert.ok(manager && suite);

  const dir = product({ recorded: false, tests: false, conf: 'RT_TEST_COMMAND=test\nRT_TEST_REPORT=none\n' });
  write(dir, 'app/package.json', JSON.stringify({ name: 'site', private: true, scripts: { test: 'node -e "console.log(\'product tests ran\')"' } }));
  const bash = (/** @type {string} */ code, /** @type {Record<string, string>} */ env) =>
    spawnSync('bash', ['-c', `set -uo pipefail\nsrc=${JSON.stringify(dir)}\nrt=rational-trains\napp=app\nlimit=()\nsuite_command=test\nmkdir -p report\n${code}`], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: dir, npm_config_update_notifier: 'false', ...NAMES_ENV, ...env },
    });
  const resolved = bash(`${launcher}\nprintf '%s' "$install_command"`, { RT_INSTALL_COMMAND: 'none' });
  assert.equal(resolved.status, 0, resolved.stderr);
  assert.equal(resolved.stdout, 'none');
  assert.equal(bash(`${launcher}\nprintf '%s' "$install_command"`, {}).stdout, '', 'unset crosses as empty');

  const ran = bash(`${manager}\n${suite}`, { RUN_INSTALL_COMMAND: resolved.stdout });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /product tests ran/);
  assert.deepEqual(['package-lock.json', 'pnpm-lock.yaml', 'node_modules'].filter((f) => fs.existsSync(path.join(dir, f))), []);
  const refused = bash(`${manager}\necho went-on`, { RUN_INSTALL_COMMAND: '' });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Set RT_INSTALL_COMMAND/);
  assert.doesNotMatch(refused.stdout, /went-on/);
});
