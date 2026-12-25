import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DOCKERFILE, OLD_INSTALL_FILTERS, runnerTag } from '../runner-tag.mjs';
import { JS } from '../../lib/seams/product-adapter.mjs';
import { ConfigError } from '../../lib/settings.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const SCRIPT = path.join(systemRoot(), 'ci/runner-tag.mjs');
const TEMPLATE = fs.readFileSync(path.join(systemRoot(), 'ci/test-runner.Dockerfile'), 'utf8');
const LOCK = "lockfileVersion: '9.0'\n";
const write = (dir, rel, content) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), content);
};
const tagOf = (dir, env = {}) => runnerTag({ root: dir, env });

function fixture(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2006-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries({ [DOCKERFILE]: TEMPLATE, ...files })) write(dir, rel, content);
  execFileSync('git', ['init', '-q', dir], { stdio: 'ignore' });
  return dir;
}

const singlePackage = (t) => fixture(t, {
  'package.json': JSON.stringify({ name: 'single-package', private: true, packageManager: 'pnpm@10.33.0' }),
  'pnpm-lock.yaml': LOCK,
});

const YARN_ENV = { RT_PRODUCT_ADAPTER: 'yarn.adapter.json' };
const yarnProduct = (t, pin = 'yarn@1.22.22') => fixture(t, {
  'package.json': JSON.stringify({ name: 'yarn-product', private: true, packageManager: pin, dependencies: { 'left-pad': '1.3.0' } }),
  'yarn.lock': '# yarn lockfile v1\n',
  'yarn.adapter.json': JSON.stringify({ ...JS, lockfiles: JS.lockfiles.map((lock) => ({ ...lock, installs: lock.file === 'yarn.lock' })) }),
});

let cliUnavailable = false;
try {
  execFileSync('git', ['--version']);
} catch (error) {
  if (error.code !== 'EPERM' || error.status !== 0 || !error.stdout?.toString().startsWith('git version ')) throw error;
  cliUnavailable = 'sandbox refuses the synchronous Git input pipe used by runner-tag CLI';
}

const cli = (dir, env = {}) => spawnSync(process.execPath, [SCRIPT, '--stage', path.join(dir, 'stage')], {
  cwd: dir,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
  timeout: 60_000,
  env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
});

// protects: a single-package pnpm product crashing on an absent workspace file or staging that absent file (integration)
test('[2006-dd2a9c] a pnpm product without a workspace file gets a tag and stages only its lockfile and manifest', (t) => {
  const dir = singlePackage(t);
  assert.equal(fs.existsSync(path.join(dir, 'pnpm-workspace.yaml')), false);
  const result = tagOf(dir);
  assert.match(result.tag, /^[0-9a-f]{16}$/);
  assert.equal(result.manager, 'pnpm');
  assert.deepEqual(result.hashed, ['package.json']);
  assert.deepEqual(result.staged, ['pnpm-lock.yaml', 'package.json']);
});

// protects: --stage attempting to copy a workspace file a single-package product does not have (process)
test('[2006-dd2a9c] --stage succeeds without copying pnpm-workspace.yaml', { skip: cliUnavailable }, (t) => {
  const dir = singlePackage(t);
  const run = cli(dir);
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  assert.match(run.stdout, /^[0-9a-f]{16}\n$/);
  assert.equal(run.stdout.trim(), tagOf(dir).tag);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'stage')).sort(), ['package.json', 'pnpm-lock.yaml']);
  for (const rel of ['package.json', 'pnpm-lock.yaml']) assert.deepEqual(fs.readFileSync(path.join(dir, 'stage', rel)), fs.readFileSync(path.join(dir, rel)));
});

// protects: a missing workspace file and an empty workspace file sharing a runner image tag (integration)
test('[2006-52ddb2] adding an empty pnpm-workspace.yaml changes the single-package tag', (t) => {
  const dir = singlePackage(t);
  const absent = tagOf(dir);
  write(dir, 'pnpm-workspace.yaml', '');
  const empty = tagOf(dir);
  assert.match(empty.tag, /^[0-9a-f]{16}$/);
  assert.notEqual(empty.tag, absent.tag);
  assert.deepEqual(empty.staged, ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json']);
  fs.rmSync(path.join(dir, 'pnpm-workspace.yaml'));
  assert.equal(tagOf(dir).tag, absent.tag);
});

// protects: optional workspace-file handling rebuilding existing workspace products' runner images (integration)
test('[2006-8eb3b1] the acme and first-product workspace fixtures keep their exact tags', (t) => {
  const acme = fixture(t, {
    'pnpm-workspace.yaml': "packages:\n  - 'services/*'\n  - libs/core # the shared code\n  - '!services/old'\n",
    'pnpm-lock.yaml': LOCK,
    'package.json': JSON.stringify({ name: 'acme', private: true, packageManager: 'pnpm@10.33.0' }),
    'services/api/package.json': JSON.stringify({ name: '@acme/api', dependencies: { '@acme/core': 'workspace:*', express: '^5.0.0' } }),
    'services/web/package.json': JSON.stringify({ name: '@acme/web', dependencies: { react: '^19.0.0' } }),
    'services/old/package.json': JSON.stringify({ name: '@acme/old' }),
    'libs/core/package.json': JSON.stringify({ name: '@acme/core', dependencies: { zod: '^4.0.0' } }),
  });
  const acmeGolden = {
    '': ['1b94e692e891b8e2', '29d007138be630a1'],
    'rational-trains/': ['98e3d2de7c3c13a0', '7f03def4144d479a'],
  }[systemPrefix()];
  assert.equal(tagOf(acme).tag, acmeGolden[0]);
  assert.equal(tagOf(acme, { RT_INSTALL_FILTERS: '@acme/api...' }).tag, acmeGolden[1]);

  const [app, agent] = OLD_INSTALL_FILTERS.map((filter) => filter.replace(/\.\.\.$/, ''));
  const scope = app.split('/')[0];
  const first = fixture(t, {
    'package.json': JSON.stringify({ name: 'acme', private: true, packageManager: 'pnpm@10.33.0', scripts: { postinstall: 'node tools/patch.mjs' }, devDependencies: { prettier: '^3.0.0' } }),
    'pnpm-lock.yaml': LOCK,
    'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  - 'packages/*'\n",
    'apps/web/package.json': JSON.stringify({ name: app, dependencies: { [`${scope}/mail-templates`]: 'workspace:*', react: '^19.0.0' } }),
    'apps/agent/package.json': JSON.stringify({ name: agent, dependencies: { zod: '^4.0.0' } }),
    'apps/site/package.json': JSON.stringify({ name: `${scope}/site`, dependencies: { astro: '^5.0.0' } }),
    'packages/mail-templates/package.json': JSON.stringify({ name: `${scope}/mail-templates` }),
  });
  const golden = { '': 'ca6fb23a43fb9d4e', 'rational-trains/': 'b07f5f9ef4cbdcee' }[systemPrefix()];
  for (const env of [{ RT_INSTALL_FILTERS: OLD_INSTALL_FILTERS.join(' ') }, { RT_PRODUCT_FACTS: 'off' }]) assert.equal(tagOf(first, env).tag, golden);
});

// protects: a declared yarn installing adapter reading pnpm files instead of hashing its own inputs (integration)
test('[2006-e77e96] a declared yarn adapter tags its own lockfile and package.json with no pnpm files', (t) => {
  const dir = yarnProduct(t);
  const original = tagOf(dir, YARN_ENV);
  assert.match(original.tag, /^[0-9a-f]{16}$/);
  assert.equal(original.manager, 'yarn');
  assert.deepEqual(original.staged, ['yarn.lock', 'package.json']);
  assert.deepEqual(original.hashed, ['package.json']);
  assert.match(original.dockerfile, /^RUN yarn install --frozen-lockfile$/m);
  write(dir, 'yarn.lock', '# yarn lockfile v1\n# changed resolution\n');
  const relocked = tagOf(dir, YARN_ENV);
  assert.notEqual(relocked.tag, original.tag);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  write(dir, 'package.json', JSON.stringify({ ...pkg, dependencies: { 'left-pad': '1.2.0' } }));
  assert.notEqual(tagOf(dir, YARN_ENV).tag, relocked.tag);
});

// protects: --stage for a declared yarn adapter copying or reading nonexistent pnpm files (process)
test('[2006-e77e96] the yarn CLI stages yarn.lock and package.json alone', { skip: cliUnavailable }, (t) => {
  const dir = yarnProduct(t);
  const run = cli(dir, YARN_ENV);
  assert.equal(run.error, undefined);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  assert.equal(run.stdout.trim(), tagOf(dir, YARN_ENV).tag);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'stage')).sort(), ['package.json', 'yarn.lock']);
  for (const rel of ['package.json', 'yarn.lock']) assert.deepEqual(fs.readFileSync(path.join(dir, 'stage', rel)), fs.readFileSync(path.join(dir, rel)));
});

// protects: a yarn installing adapter with a different manager's pin failing as raw ENOENT (integration)
test('[2006-0fb2f4] a yarn lockfile with a pnpm packageManager pin is refused as a ConfigError', (t) => {
  const dir = yarnProduct(t, 'pnpm@10.33.0');
  assert.throws(() => tagOf(dir, YARN_ENV), (error) => error instanceof ConfigError && /packageManager.*pnpm@10\.33\.0.*installs yarn/.test(error.message));
});

// protects: a mismatched manager's pin printing a raw stack trace from the tag CLI (process)
test('[2006-0fb2f4] the yarn pin mismatch exits 1 with one runner-tag line and no stack trace', { skip: cliUnavailable }, (t) => {
  const dir = yarnProduct(t, 'pnpm@10.33.0');
  const run = cli(dir, YARN_ENV);
  assert.equal(run.error, undefined);
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /^runner-tag: package\.json's packageManager is "pnpm@10\.33\.0": [^\r\n]*installs yarn[^\r\n]*\n$/);
  assert.equal(fs.existsSync(path.join(dir, 'stage')), false);
});
