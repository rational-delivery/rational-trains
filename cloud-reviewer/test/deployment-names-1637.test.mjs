import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigError, displayName, LOCAL_FILES, loadSettings, localFilesOf, namesOf, shownName, OLD_MACHINE_NAMES } from '../../lib/settings.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { cacheDir, OLD_CACHES } from '../../lib/files.mjs';
import { stallText } from '../../train/arrival.mjs';
import { reviewsDir as checkoutReviewsDir } from '../lib/pr-checkout.mjs';
import { storeFile } from '../../quality/train-reviews.mjs';
import { dashboardUrl } from '../../quality/dashboard-link.mjs';
import { renderReport, summarise } from '../../ci/report.mjs';
import { targetLock } from '../../train/release-lock.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { unnamedCopy } from '../../ci/test/fixtures/product.mjs';

const root = productRoot();
const RT = systemRoot();
const D = 'rational-delivery';
const cacheHome = () => process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache');
const envWith = (extra = {}) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'RT_DEPLOYMENT')), ...extra });

function sandbox({ envFile = null, files = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'names-1637-'));
  const checkout = path.join(dir, 'checkout');
  const local = path.join(dir, 'home', '.config', 'rt-train');
  fs.mkdirSync(path.join(checkout, '.git'), { recursive: true });
  fs.mkdirSync(local, { recursive: true });
  if (envFile != null) fs.writeFileSync(path.join(checkout, 'rational-trains.env'), envFile);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(local, name), text);
  const settings = (env = {}) => loadSettings({ env, root: checkout, repoRoot: checkout, localDir: local });
  return { dir, checkout, local, settings, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('#1637: the reviews cache is one function, its own folder per deployment', () => {
  const plain = path.join(cacheHome(), 'rt-reviews');
  assert.equal(reviewsDir(null), plain);
  assert.equal(reviewsDir(), plain, 'the setting unset: the first deployment');
  assert.equal(checkoutReviewsDir, reviewsDir, "pr-checkout.mjs's is the same function");
  assert.equal(storeFile(1647), path.join(plain, 'train-1647.json'));
  assert.equal(reviewsDir(D), path.join(cacheHome(), `rt-reviews-${D}`));
  assert.equal(storeFile(1647, reviewsDir(D)), path.join(cacheHome(), `rt-reviews-${D}`, 'train-1647.json'));
  for (const bad of ['Rational', '../x', 'a/b']) assert.throws(() => reviewsDir(bad), ConfigError, bad);

  const builders = [];
  const names = [...Object.values(OLD_CACHES), ...Object.keys(OLD_CACHES).map((k) => `rt-${k}`)];
  const built = new RegExp(`['"\`](?:${names.join('|')})['"\`/]`);
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!['node_modules', 'test'].includes(e.name)) walk(p);
      } else if (/\.(?:mjs|js|m?ts|sh)$/.test(e.name) && built.test(fs.readFileSync(p, 'utf8'))) builders.push(path.relative(root, p));
    }
  };
  walk(RT);
  assert.deepEqual(builders, [`${systemPrefix()}lib/boundary.mjs`, `${systemPrefix()}lib/files.mjs`], 'the boundary lists the old names; files.mjs alone builds them');
});

// protects: #453 a named deployment never reads the first's cache, and a machine's old folder serves one more release
test('#453: every cache is rt-<what>[-<deployment>], the old folder used while it is the only one', () => {
  const env = { XDG_CACHE_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'caches-453-')) };
  try {
    const at = (name) => path.join(env.XDG_CACHE_HOME, name);
    assert.deepEqual(Object.keys(OLD_CACHES).map((what) => cacheDir(what, { env, deployment: null })), ['rt-cloud-test', 'rt-cloud-e2e', 'rt-quality', 'rt-reviews'].map(at));
    assert.equal(cacheDir('cloud-test', { env, deployment: D }), at(`rt-cloud-test-${D}`));
    fs.mkdirSync(at(OLD_CACHES['cloud-test']));
    fs.mkdirSync(at(`${OLD_CACHES.reviews}-${D}`));
    assert.equal(cacheDir('cloud-test', { env, deployment: null }), at(OLD_CACHES['cloud-test']), 'only the old folder: a run in flight keeps its record');
    assert.equal(cacheDir('cloud-test', { env, deployment: D }), at(`rt-cloud-test-${D}`), "never the first deployment's old folder");
    assert.equal(cacheDir('reviews', { env, deployment: D }), at(`${OLD_CACHES.reviews}-${D}`));
    fs.mkdirSync(at('rt-cloud-test'));
    assert.equal(cacheDir('cloud-test', { env, deployment: null }), at('rt-cloud-test'), 'the new folder once it is there');
    assert.throws(() => cacheDir(/** @type {any} */ ('nope'), { env, deployment: null }), /no cache is named "nope"/);
    assert.throws(() => cacheDir('quality', { env, deployment: 'Bad' }), ConfigError);

    const cli = (what, extra = {}) => spawnSync(process.execPath, [path.join(RT, 'lib', 'files.mjs'), '--cache', what], { encoding: 'utf8', env: envWith({ ...env, ...extra }) });
    assert.equal(cli('cloud-e2e', { RT_DEPLOYMENT: D }).stdout, `${at(`rt-cloud-e2e-${D}`)}\n`);
    assert.equal(cli('nope').status, 4);
  } finally {
    fs.rmSync(env.XDG_CACHE_HOME, { recursive: true, force: true });
  }
});

// protects: #453 the stall hint sends a named deployment to its own dispatcher worktree
test("#453: the stall notice's kick names this deployment's dispatcher worktree", () => {
  const said = (deployment) => stallText({ number: 9, name: null, releasedAt: null, since: '2026-11-07T00:00:00Z', minutes: 90, missing: ['retrospective'], conductor: 'none', deployment }).comment;
  assert.ok(said(null).includes('`../rt-dispatcher/'));
  assert.ok(said(D).includes(`\`../rt-dispatcher-${D}/`));
});

test("#1637: a named deployment's own dispatch file, notify.env shared", () => {
  assert.deepEqual([...localFilesOf()], ['dispatch.env', 'notify.env']);
  assert.equal(localFilesOf(null), LOCAL_FILES);
  assert.deepEqual([...localFilesOf(D)], [`dispatch-${D}.env`, 'notify.env']);
  assert.throws(() => localFilesOf('a/b'), ConfigError);

  const s = sandbox({ files: { 'dispatch.env': 'DISPATCH_IDLE_MINUTES=11\n', [`dispatch-${D}.env`]: 'DISPATCH_IDLE_MINUTES=22\n', 'notify.env': 'NTFY_SERVER=https://ntfy.example.test\n' } });
  try {
    const unset = s.settings({});
    assert.deepEqual(unset.filesOf('local').slice(-2), [path.join(s.local, 'dispatch.env'), path.join(s.local, 'notify.env')]);
    assert.equal(unset.get('idleMinutes'), '11');
    const named = s.settings({ RT_DEPLOYMENT: D });
    assert.deepEqual(named.filesOf('local').slice(-2), [path.join(s.local, `dispatch-${D}.env`), path.join(s.local, 'notify.env')]);
    assert.equal(named.get('idleMinutes'), '22', "the deployment's own file");
    assert.equal(named.get('ntfyServer'), 'https://ntfy.example.test', 'notify.env: shared');
    assert.throws(() => s.settings({ RT_DEPLOYMENT: 'Not A Name' }).get('idleMinutes'), (e) => e instanceof ConfigError && e.variable === 'RT_DEPLOYMENT', "a refused name never reads ACME's dispatch.env");
  } finally {
    s.done();
  }

  const f = sandbox({ envFile: `RT_DEPLOYMENT=${D}\n`, files: { 'dispatch.env': 'DISPATCH_IDLE_MINUTES=11\n', [`dispatch-${D}.env`]: 'DISPATCH_IDLE_MINUTES=22\n' } });
  try {
    assert.equal(f.settings({}).get('idleMinutes'), '22');
    assert.equal(f.settings({}).get('deployment'), D);
  } finally {
    f.done();
  }
});

test("#1637 #470: the titles the owner reads carry the display name, else the deployment's, else the repository's, never ACME", () => {
  assert.equal(shownName('trains'), 'trains');
  assert.equal(shownName('tests', { repo: 'shop-app' }), 'shop-app tests');
  assert.equal(shownName('quality', { deployment: D, repo: 'shop-app' }), `${D} quality`);
  assert.equal(shownName('trains', { name: 'Acme', deployment: D, repo: 'shop-app' }), 'Acme trains');
  assert.equal(displayName({ name: '  ', deployment: D }), D, 'a blank name is no name');
  assert.throws(() => shownName('trains', { deployment: 'x y' }), ConfigError);
  assert.deepEqual(namesOf(() => ({ get systemName() { throw new ConfigError('unset', 'RT_SYSTEM_NAME'); }, deployment: null, repoName: 'shop-app' })), { name: null, deployment: null, repo: 'shop-app' });
  assert.deepEqual(namesOf(() => { throw new Error('no settings'); }), { name: null, deployment: null, repo: null });

  const cfg = { project: 'example-project', table: (v) => `\`example-project.ds.${v}\``, deployment: null };
  const first = new URL(dashboardUrl('v_cars', cfg)).searchParams;
  assert.equal(first.get('r.reportName'), 'quality');
  assert.equal(first.get('ds.datasourceName'), 'quality: v_cars');
  assert.equal(new URL(dashboardUrl('v_cars', { ...cfg, systemName: 'Acme', repoName: 'shop-app' })).searchParams.get('r.reportName'), 'Acme quality');
  const own = new URL(dashboardUrl('v_cars', { ...cfg, deployment: D })).searchParams;
  assert.equal(own.get('r.reportName'), `${D} quality`);
  assert.equal(own.get('ds.datasourceName'), `${D} quality: v_cars`);

  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'report-1637-'));
  try {
    const plain = summarise(run, {});
    assert.equal('deployment' in plain, false, "the first deployment's summary is the one it always was");
    assert.match(renderReport(plain), /<title>Example Trains tests /, "the first deployment's: its RT_SYSTEM_NAME");
    assert.match(renderReport(plain), /<h1>Example Trains tests: /);
    const named = summarise(run, { RUN_DEPLOYMENT: D });
    assert.equal(named.deployment, D);
    assert.match(renderReport(named), /<h1>Example Trains tests: /, 'the display name wins over the deployment\'s');
    assert.equal('deployment' in summarise(run, { RUN_DEPLOYMENT: '../x' }), false, 'a value that is not a name is left out');
  } finally {
    fs.rmSync(run, { recursive: true, force: true });
  }
  assert.match(fs.readFileSync(path.join(RT, 'ci/cloud-test.sh'), 'utf8'), /deployment=\$\(node \$rt\/lib\/files\.mjs --deployment\)[^\n]*\n[\s\S]*~_DEPLOYMENT=\$deployment"/);
  assert.match(fs.readFileSync(path.join(RT, 'ci/cloudbuild-tests.yaml'), 'utf8'), /- 'RUN_DEPLOYMENT=\$\{_DEPLOYMENT\}'[\s\S]*\n {2}_DEPLOYMENT: ''\n/);
});

test("#1637, #2824: the release queue's lock is the machine's, named by repository and target, never by the deployment", () => {
  const plain = targetLock('acme/shop', 'main');
  assert.equal(path.dirname(plain), path.join(os.homedir(), '.rational-trains'));
  assert.match(path.basename(plain), /^release-acme-shop-main-[0-9a-f]{16}\.lock$/);
  process.env.RT_DEPLOYMENT = D;
  try {
    assert.equal(targetLock('acme/shop', 'main'), plain);
  } finally {
    delete process.env.RT_DEPLOYMENT;
  }
});

function standInCurl(dir) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const log = path.join(dir, 'curl-args');
  fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > ${JSON.stringify(log)}\ncat > /dev/null\nexit 0\n`, { mode: 0o755 });
  return { bin, title: () => fs.readFileSync(log, 'utf8').split('\n').find((l) => l.startsWith('Title: ')) };
}

test("#1637: a push's title starts with the deployment's name", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-1637-'));
  try {
    const curl = standInCurl(dir);
    const unnamed = unnamedCopy(path.join(dir, 'product'), ['train/notify.sh']);
    const conf = path.join(dir, 'notify.env');
    fs.writeFileSync(conf, 'NTFY_TOPIC=stand-in-topic-1637\n');
    const push = (extra) => {
      const env = envWith({ HOME: dir, PATH: `${curl.bin}:${process.env.PATH}`, NTFY_TOPIC: '', NTFY_TOKEN: '', RT_REPO_NAME: '', RT_SYSTEM_NAME: '', ...extra });
      const r = spawnSync('bash', [path.join(unnamed, 'train/notify.sh')], { input: 'train #1647: a test message', encoding: 'utf8', env, timeout: 60_000 });
      assert.equal(r.status, 0, r.stderr);
      return curl.title();
    };
    assert.equal(push({ RT_NOTIFY_ENV: conf }), 'Title: trains');
    assert.equal(push({ RT_NOTIFY_ENV: conf, RT_DEPLOYMENT: D }), `Title: ${D} trains`);
    assert.equal(push({ RT_NOTIFY_ENV: conf, RT_DEPLOYMENT: 'Bad Name\r\nX: y' }), 'Title: trains');
    assert.equal(push({ NTFY_TOPIC: 'stand-in-topic-1637' }), 'Title: trains');
    assert.equal(push({ NTFY_TOPIC: 'stand-in-topic-1637', RT_DEPLOYMENT: D }), `Title: ${D} trains`);
    assert.equal(push({ NTFY_TOPIC: 'stand-in-topic-1637', RT_DEPLOYMENT: D, RT_SYSTEM_NAME: 'Acme Shop' }), 'Title: Acme Shop trains', '#470: the display name first');
    assert.equal(push({ RT_NOTIFY_ENV: conf, RT_DEPLOYMENT: D, RT_SYSTEM_NAME: 'Acme Shop' }), 'Title: Acme Shop trains', '#470: an installed copy reads it from its sender');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[1823-f8d143] a display name with non-ASCII letters titles the push as an RFC 2047 word, never the fallback', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-1823-'));
  try {
    const curl = standInCurl(dir);
    const unnamed = unnamedCopy(path.join(dir, 'product'), ['train/notify.sh']);
    const push = (name, locale = 'C') => {
      const env = envWith({ HOME: dir, PATH: `${curl.bin}:${process.env.PATH}`, NTFY_TOPIC: 'stand-in-topic-1823', NTFY_TOKEN: '', RT_REPO_NAME: '', RT_DEPLOYMENT: D, RT_SYSTEM_NAME: name, LC_ALL: locale });
      const r = spawnSync('bash', [path.join(unnamed, 'train/notify.sh')], { input: 'train #1823: a test message', encoding: 'utf8', env, timeout: 60_000 });
      assert.equal(r.status, 0, r.stderr);
      return curl.title();
    };
    const word = (/** @type {string} */ name) => `Title: =?UTF-8?B?${Buffer.from(`${name} trains`).toString('base64')}?=`;
    assert.equal(push('Café'), word('Café'));
    assert.equal(push('Поезда 🚂', 'C.UTF-8'), word('Поезда 🚂'), 'whatever the locale');
    assert.equal(push('Acme Shop'), 'Title: Acme Shop trains', 'printable ASCII goes as it is');
    assert.equal(push('Café\tX: y'), `Title: ${D} trains`, 'a control character still gives way');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#1637: train-watch follows the deployment's socket and beats, its name in the header", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-1637-'));
  try {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    const sockets = path.join(dir, 'sockets');
    fs.writeFileSync(path.join(bin, 'tmux'), `#!/usr/bin/env bash\nprintf '%s\\n' "$2" >> ${JSON.stringify(sockets)}\nexit 1\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'gh'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'crontab'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
    const beat = (folder) => {
      fs.mkdirSync(folder, { recursive: true });
      const at = new Date().toISOString();
      fs.writeFileSync(path.join(folder, 'snapshot.json'), JSON.stringify({ schema: 1, at, journal: { ok: true }, trains: [], beats: [{ train: 5, at, line: `beat in ${path.basename(folder)}` }] }));
    };
    beat(path.join(dir, '.rational-trains'));
    beat(path.join(dir, '.rational-trains', 'deployments', D));
    const watch = (extra, ...args) => {
      fs.rmSync(sockets, { force: true });
      const r = spawnSync('bash', [path.join(RT, 'train/watch/train-watch'), ...args], { encoding: 'utf8', timeout: 60_000, env: envWith({ HOME: dir, TERM: 'xterm', COLUMNS: '80', ...extra }) });
      const asked = fs.existsSync(sockets) ? [...new Set(fs.readFileSync(sockets, 'utf8').trim().split('\n'))] : [];
      return { ...r, asked };
    };

    const plain = watch({}, '5', '-s');
    assert.deepEqual(plain.asked, ['rt-trains', OLD_MACHINE_NAMES.socket]);
    assert.match(plain.stdout, /^train #5: no conductor is running/m);
    assert.match(plain.stdout, /^last heartbeat .*: beat in \.rational-trains$/m);

    const own = watch({ RT_DEPLOYMENT: D, RT_SYSTEM_NAME: D }, '5', '-s');
    assert.deepEqual(own.asked, [`rt-trains-${D}`, `${OLD_MACHINE_NAMES.socket}-${D}`]);
    assert.match(own.stdout, new RegExp(`^${D} · train #5: no conductor is running`, 'm'));
    assert.match(own.stdout, new RegExp(`^last heartbeat .*: beat in ${D}$`, 'm'));

    assert.deepEqual(watch({ RT_DEPLOYMENT: D }, '-l').asked, [`rt-trains-${D}`, `${OLD_MACHINE_NAMES.socket}-${D}`]);
    const refused = watch({ RT_DEPLOYMENT: 'Not/A/Name' }, '5', '-s');
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /this deployment's name is refused/);
    assert.deepEqual(refused.asked, [], 'no socket asked: never the first deployment in its place');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
