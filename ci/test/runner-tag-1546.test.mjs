// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DOCKERFILE, OLD_INSTALL_FILTERS, pnpmSelection, renderSystem, runnerTag, workspaceDirs } from '../runner-tag.mjs';
import { ConfigError } from '../../lib/settings.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { unlessReal } from './fixtures/stubs.mjs';

const root = productRoot();
const SCRIPT = path.join(systemRoot(), 'ci/runner-tag.mjs');
const OLD_FILTERS = OLD_INSTALL_FILTERS.join(' ');
const [APP, AGENT] = OLD_INSTALL_FILTERS.map((f) => f.replace(/\.\.\.$/, ''));
const SCOPE = APP.split('/')[0];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const committed = fs.readFileSync(path.join(systemRoot(), 'ci/test-runner.Dockerfile'), 'utf8');
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const gitInit = (dir) => {
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
};
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// The Dockerfile origin/main (7636ff13) rendered for the first product's shape before #1936. The tag, by the system's
// prefix, is this shape's under the neutral names (#2084): the same code gave 7636ff13's tag for the first product's
// names until then, so a tag that moves here is one that would move there. Moved on purpose by #2205's grammar step, #2227's oras, #2231's pins per architecture, #2534's browsers folder and #2893's procps.
const GOLDEN_DOCKERFILE_SHA256 = '2c063c7949e408a1b52754f300219a0c7abdfd8f679b0df2f58d7f2ee73256f2';
const GOLDEN_TAG = Object.freeze({ '': 'f6e370d71a3d2e4c', 'rational-trains/': '84bd791181110283' });

/** The first product's shape: a pnpm workspace pinning pnpm 10.33.0, its app and agent selected by the old filters, a site and a shared package. */
function firstShaped() {
  const dir = tmp('rt-1936-first-');
  write(dir, 'package.json', JSON.stringify({ name: 'acme', private: true, packageManager: 'pnpm@10.33.0', scripts: { postinstall: 'node tools/patch.mjs' }, devDependencies: { prettier: '^3.0.0' } }));
  write(dir, 'pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  write(dir, 'pnpm-workspace.yaml', "packages:\n  - 'apps/*'\n  - 'packages/*'\n");
  write(dir, 'apps/web/package.json', JSON.stringify({ name: APP, dependencies: { [`${SCOPE}/mail-templates`]: 'workspace:*', react: '^19.0.0' } }));
  write(dir, 'apps/agent/package.json', JSON.stringify({ name: AGENT, dependencies: { zod: '^4.0.0' } }));
  write(dir, 'apps/site/package.json', JSON.stringify({ name: `${SCOPE}/site`, dependencies: { astro: '^5.0.0' } }));
  write(dir, 'packages/mail-templates/package.json', JSON.stringify({ name: `${SCOPE}/mail-templates` }));
  write(dir, DOCKERFILE, committed);
  gitInit(dir);
  return dir;
}

function acme() {
  const dir = tmp('rt-1546-acme-');
  write(dir, 'pnpm-workspace.yaml', "packages:\n  - 'services/*'\n  - libs/core # the shared code\n  - '!services/old'\n");
  write(dir, 'pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  write(dir, 'package.json', JSON.stringify({ name: 'acme', private: true, packageManager: 'pnpm@10.33.0' }));
  write(dir, 'services/api/package.json', JSON.stringify({ name: '@acme/api', dependencies: { '@acme/core': 'workspace:*', express: '^5.0.0' } }));
  write(dir, 'services/web/package.json', JSON.stringify({ name: '@acme/web', dependencies: { react: '^19.0.0' } }));
  write(dir, 'services/old/package.json', JSON.stringify({ name: '@acme/old' }));
  write(dir, 'libs/core/package.json', JSON.stringify({ name: '@acme/core', dependencies: { zod: '^4.0.0' } }));
  write(dir, DOCKERFILE, committed);
  gitInit(dir);
  return dir;
}

const tagOf = (dir, env = {}) => runnerTag({ root: dir, env });

// protects: a system Dockerfile that still carries the first product's selectors or pins everyone's pnpm
test("[1936-15b86d] the system Dockerfile names none of the first product's packages and no pnpm version: two slots stand where they were", () => {
  assert.ok(!committed.includes(`${SCOPE}/`));
  assert.doesNotMatch(committed, /pnpm@\d/);
  assert.doesNotMatch(committed, /--filter/);
  assert.equal(committed.split('\n').filter((l) => l.startsWith('# runner-tag.mjs: ')).length, 2);
});

// protects: every image of the first product rebuilt, or rebuilt from another install, by the move of its selectors out of the system's file
// protects: [2084-79ec5b] a test whose ID and assertions stay as they were while its fixture takes the neutral names
test("[1936-cc963c] the first product's shape: its selectors (any order) or the facts off render origin/main's Dockerfile and tag, byte for byte", () => {
  const dir = firstShaped();
  for (const env of [{ RT_INSTALL_FILTERS: OLD_FILTERS }, { RT_INSTALL_FILTERS: [...OLD_INSTALL_FILTERS].reverse().join(' ') }, { RT_PRODUCT_FACTS: 'off' }, { RT_INSTALL_FILTERS: OLD_INSTALL_FILTERS[0], RT_PRODUCT_FACTS: 'off' }]) {
    const r = tagOf(dir, env);
    assert.equal(sha256(r.dockerfile), GOLDEN_DOCKERFILE_SHA256, JSON.stringify(env));
    assert.equal(r.tag, GOLDEN_TAG[/** @type {'' | 'rational-trains/'} */ (systemPrefix())], JSON.stringify(env));
    assert.deepEqual([r.manager, r.filters], ['pnpm', [...OLD_INSTALL_FILTERS]]);
  }
  const lines = tagOf(dir, { RT_INSTALL_FILTERS: OLD_FILTERS }).dockerfile.split('\n');
  assert.ok(lines.includes('RUN npm install -g pnpm@10.33.0 && npm cache clean --force'), 'pnpm at the version package.json pins');
  assert.equal(lines.at(-3), `RUN pnpm install --frozen-lockfile --filter "${APP}..." --filter "${AGENT}..." && pnpm store prune`);
});

test("#1546 other filters: a different tag, and the Dockerfile installs them alone, with no note of the first product's", () => {
  const dir = firstShaped();
  const one = tagOf(dir, { RT_INSTALL_FILTERS: `${APP}...` });
  assert.notEqual(one.tag, GOLDEN_TAG[/** @type {'' | 'rational-trains/'} */ (systemPrefix())]);
  assert.match(one.dockerfile, new RegExp(`^RUN pnpm install --frozen-lockfile --filter "${esc(APP)}\\.\\.\\." && pnpm store prune$`, 'm'));
  assert.doesNotMatch(one.dockerfile, new RegExp(`${esc(AGENT)}|marketing site`));
  assert.notEqual(tagOf(dir, { RT_INSTALL_FILTERS: `${AGENT}...` }).tag, one.tag);
  assert.equal(tagOf(dir, { RT_INSTALL_FILTERS: `${APP}...` }).tag, one.tag, 'the same filters, the same tag');
});

test('#1546 a made-up workspace: the filters are the install line\'s, every manifest the tag\'s', () => {
  const dir = acme();
  const every = ['package.json', 'services/api/package.json', 'services/web/package.json', 'libs/core/package.json'];
  assert.deepEqual(workspaceDirs(dir), ['services/api', 'services/web', 'libs/core']);
  const api = tagOf(dir, { RT_INSTALL_FILTERS: '@acme/api...' });
  assert.match(api.dockerfile, /--frozen-lockfile --filter "@acme\/api\.\.\." && pnpm store prune$/m);
  assert.deepEqual([api.hashed, api.staged.slice(2)], [every, every]);
  for (const value of ['./services/web', '@acme/*', '...@acme/core', '!@acme/web', '!...@acme/core']) assert.deepEqual(tagOf(dir, { RT_INSTALL_FILTERS: value }).hashed, every, value);
  write(dir, 'services/web/package.json', JSON.stringify({ name: '@acme/web', dependencies: { react: '^20.0.0' }, scripts: { postinstall: 'node patch.js' } }));
  assert.notEqual(tagOf(dir, { RT_INSTALL_FILTERS: '@acme/api...' }).tag, api.tag, 'a manifest the lockfile names moves the tag');
  assert.notEqual(tagOf(dir, { RT_INSTALL_FILTERS: '@acme/web' }).tag, tagOf(dir, { RT_INSTALL_FILTERS: '@acme/api...' }).tag);
  const unset = tagOf(dir);
  assert.deepEqual([unset.filters, unset.hashed], [[], every]);
  assert.match(unset.dockerfile, /^RUN pnpm install --frozen-lockfile && pnpm store prune$/m, 'unset: the whole workspace');
  assert.equal(tagOf(dir, { RT_INSTALL_FILTERS: 'none' }).tag, unset.tag, 'none is unset');
});

test('#1546 refusals: a selector naming no package, a refused value, a Dockerfile without one of each slot', () => {
  const dir = acme();
  const [manager, install] = committed.split('\n').filter((l) => l.startsWith('# runner-tag.mjs: '));
  assert.throws(() => tagOf(dir, { RT_INSTALL_FILTERS: '@acme/nope...' }), (e) => e instanceof ConfigError && /no package of the workspace/.test(e.message));
  assert.throws(() => tagOf(dir, { RT_INSTALL_FILTERS: '@acme/api" --unsafe' }), ConfigError);
  assert.throws(() => renderSystem(`FROM node\n${install}\n`, null, 'RUN true'), /0 lines/);
  assert.throws(() => renderSystem(`FROM node\n${manager}\n${install}\n${install}\n`, null, 'RUN true'), /2 lines/);
  assert.equal(renderSystem(`FROM node\n${manager}\n\nWORKDIR /app\n${install}\n`, null, 'RUN echo $1 $&'), 'FROM node\nWORKDIR /app\nRUN echo $1 $&\n', 'no manager, and the install as written');
  write(dir, 'pnpm-workspace.yaml', "packages: ['services/*', libs/core, \"!services/old\"] # flow\n");
  assert.deepEqual(workspaceDirs(dir), ['services/api', 'services/web', 'libs/core']);
  write(dir, 'pnpm-workspace.yaml', 'packages:\n  # the services\n  - services/*\n\ncatalog:\n  zod: ^4.0.0\n');
  assert.deepEqual(workspaceDirs(dir), ['services/api', 'services/old', 'services/web']);
  for (const text of ['packages: services/*\n', 'packages:\n  - [services/*]\n', 'packages: []\n', 'packages:\n']) {
    write(dir, 'pnpm-workspace.yaml', text);
    assert.throws(() => workspaceDirs(dir), (e) => e instanceof ConfigError && /stops rather than hash no package/.test(e.message), JSON.stringify(text));
  }
});

test('#1546 the CLI stages the manifests and writes the Dockerfile the tag was made from; the wrappers use it', () => {
  const dir = acme();
  const out = tmp('rt-1546-stage-');
  const home = tmp('rt-1546-home-');
  const run = spawnSync(process.execPath, [SCRIPT, '--stage', path.join(out, 'manifests'), '--dockerfile', path.join(out, 'Dockerfile')], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: home, RT_INSTALL_FILTERS: '@acme/api...' },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), tagOf(dir, { RT_INSTALL_FILTERS: '@acme/api...' }).tag);
  assert.match(fs.readFileSync(path.join(out, 'Dockerfile'), 'utf8'), /--filter "@acme\/api\.\.\."/);
  for (const rel of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json', 'services/web/package.json', 'libs/core/package.json']) assert.ok(fs.existsSync(path.join(out, 'manifests', rel)), rel);
  const bad = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, RT_INSTALL_FILTERS: '@acme/nope' } });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^runner-tag: RT_INSTALL_FILTERS has "@acme\/nope"/);
  for (const rel of [`${systemPrefix()}ci/lib.sh`, `${systemPrefix()}ci/coverage-daily-build.json`]) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.match(text, /runner-tag\.mjs"? --stage \S+ --dockerfile \S+/, rel);
    assert.doesNotMatch(text, /cp rational-trains\/ci\/test-runner\.Dockerfile/, rel);
  }
});

// A workspace shaped to tell pnpm's selectors apart: a → b → c, d → a, the root → c (a dev dependency), e alone.
function graph() {
  const dir = tmp('rt-1588-graph-');
  write(dir, 'pnpm-workspace.yaml', "packages:\n  - 'pkgs/*'\n# a top-level comment between items\n  - 'later/*'\n");
  write(dir, 'pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  write(dir, 'package.json', JSON.stringify({ name: 'ws-root', version: '1.0.0', private: true, packageManager: 'pnpm@10.33.0', devDependencies: { c: 'workspace:*' } }));
  write(dir, 'pkgs/a/package.json', JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { b: 'workspace:*' } }));
  write(dir, 'pkgs/b/package.json', JSON.stringify({ name: 'b', version: '1.0.0', dependencies: { c: 'workspace:*' } }));
  write(dir, 'pkgs/c/package.json', JSON.stringify({ name: 'c', version: '1.0.0' }));
  write(dir, 'pkgs/d/package.json', JSON.stringify({ name: 'd', version: '1.0.0', dependencies: { a: 'workspace:*' } }));
  write(dir, 'later/e/package.json', JSON.stringify({ name: 'e', version: '1.0.0' }));
  write(dir, DOCKERFILE, committed);
  gitInit(dir);
  return dir;
}
const packagesOf = (dir) => [{ dir: '.', pkg: JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) }, ...workspaceDirs(dir).map((d) => ({ dir: d, pkg: JSON.parse(fs.readFileSync(path.join(dir, d, 'package.json'), 'utf8')) }))];
/** What pnpm 10.33.0 selected on graph(), recorded with `pnpm ls --depth -1 --parseable --filter <selector>`. */
const PNPM_SAYS = {
  'a^...': ['pkgs/b', 'pkgs/c'],
  '...^b': ['pkgs/a', 'pkgs/d'],
  '!a^...': ['.', 'later/e', 'pkgs/a', 'pkgs/d'],
  '!...^b': ['.', 'later/e', 'pkgs/b', 'pkgs/c'],
  'ws-root': ['.'],
  './': ['.'],
  '.': ['.'],
  'ws-root...': ['.', 'pkgs/c'],
  '...^c': ['.', 'pkgs/a', 'pkgs/b', 'pkgs/d'],
  '!a': ['.', 'later/e', 'pkgs/b', 'pkgs/c', 'pkgs/d'],
  './pkgs/a': ['pkgs/a'],
};

test("#1588 the selection is pnpm's: `^` leaves the package out, and the root is one", () => {
  const dir = graph();
  const packages = packagesOf(dir);
  for (const [selector, said] of Object.entries(PNPM_SAYS)) assert.deepEqual([...pnpmSelection(packages, [selector])].sort(), [...said].sort(), selector);
  assert.deepEqual([...pnpmSelection(packages, ['a...', '!b'])].sort(), ['pkgs/a', 'pkgs/c']);

  const acmeDir = acme();
  const tag = () => tagOf(acmeDir, { RT_INSTALL_FILTERS: '!@acme/api^...' });
  const before = tag();
  assert.ok(before.hashed.includes('services/api/package.json'), 'the app pnpm installs is hashed');
  write(acmeDir, 'services/api/package.json', JSON.stringify({ name: '@acme/api', dependencies: { '@acme/core': 'workspace:*', express: '^5.0.0' }, scripts: { postinstall: 'node patch.js' } }));
  assert.notEqual(tag().tag, before.tag, 'a changed postinstall of the installed app is a new image');

  for (const value of ['ws-root a...', './ a...', 'ws-root...']) {
    const r = tagOf(dir, { RT_INSTALL_FILTERS: value });
    assert.equal(r.hashed.filter((h) => h === 'package.json').length, 1, value);
    assert.match(r.dockerfile, new RegExp(`--filter "${value.split(' ')[0].replace(/[.*]/g, '\\$&')}"`), value);
  }
  assert.throws(() => tagOf(dir, { RT_INSTALL_FILTERS: 'ws-nope' }), (e) => e instanceof ConfigError && /no package of the workspace \(the root's package\.json or pnpm-workspace\.yaml's\)/.test(e.message));
});

test('#1588 a top-level comment between the workspace list items ends nothing', () => {
  const dir = graph();
  assert.deepEqual(workspaceDirs(dir), ['pkgs/a', 'pkgs/b', 'pkgs/c', 'pkgs/d', 'later/e']);
  const unset = tagOf(dir);
  assert.ok(unset.hashed.includes('later/e/package.json'), 'the item after the comment is hashed');
  write(dir, 'later/e/package.json', JSON.stringify({ name: 'e', version: '1.0.0', dependencies: { zod: '^4.0.0' } }));
  assert.notEqual(tagOf(dir).tag, unset.tag, 'its manifest moves the tag');
  write(dir, 'pnpm-workspace.yaml', "packages:\n  - 'pkgs/a'\n#  - 'pkgs/b' (commented out)\n  # another\n  - 'pkgs/c'\ncatalog:\n  - 'later/*'\n");
  assert.deepEqual(workspaceDirs(dir), ['pkgs/a', 'pkgs/c']);
});

test('#1588 pnpm itself, asked on the same layout, selects what pnpmSelection says', { skip: unlessReal('pnpm') }, (t) => {
  const version = spawnSync('pnpm', ['--version'], { encoding: 'utf8' });
  if (version.status !== 0) {
    t.skip('pnpm is not on this PATH: the recorded selections above still hold the code');
    return;
  }
  const dir = graph();
  const packages = packagesOf(dir);
  for (const selector of Object.keys(PNPM_SAYS)) {
    const run = spawnSync('pnpm', ['ls', '--depth', '-1', '--parseable', '--filter', selector], { cwd: dir, encoding: 'utf8', env: { ...process.env, npm_config_update_notifier: 'false' } });
    assert.equal(run.status, 0, `${selector}: ${run.stderr}`);
    const real = fs.realpathSync(dir);
    const said = run.stdout
      .split('\n')
      .filter((l) => l.startsWith(real))
      .map((l) => path.relative(real, l) || '.')
      .sort();
    assert.deepEqual(said, [...pnpmSelection(packages, [selector])].sort(), `pnpm ${version.stdout.trim()} --filter ${selector}`);
  }
});
