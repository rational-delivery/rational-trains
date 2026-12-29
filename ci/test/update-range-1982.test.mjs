import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { releaseMilestones } from '../../hooks/train-events.mjs';
import { releaseBox } from '../../hooks/train-pane.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { ledgerFile, writeLedger } from '../../lib/update-migrations.mjs';
import { inRange, supportedRange } from '../../lib/version.mjs';
import { main as bootstrap } from '../../train/setup/bootstrap.mjs';
import { outsideRange } from '../../train/update-migrate.mjs';
import { migrateStep, runCommand } from '../../train/update-trial.mjs';
import { update } from '../../train/update.mjs';
import { cacheFile, check, readingOf, sourceKey } from '../../train/watch/release-check.mjs';
import { copySystem } from './fixtures/product.mjs';
import * as v0716 from './fixtures/updaters/v0.7.16.mjs';
import * as v0717 from './fixtures/updaters/v0.7.17.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-range-1982-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const RELEASES = ['0.6.4', '0.6.9', '0.7.16', '0.7.17', '0.7.30', '0.7.47', '0.8.0', '0.8.2', '0.8.5', '0.9.0', '0.9.1', '1.0.0', '1.0.3', '1.1.0'];
const CHANGELOG = (versions) => `# Changelog\n\n${[...versions].reverse().map((v) => `## ${v} — 2026-12-01\n\n- **Release ${v}** (#1).\n`).join('\n')}`;
const SOURCE = 'example-owner/example-system';
const KEEP = /reinstall, keeping the journal: .*train\/uninstall\.mjs --root \S+ --keep-journal, then node .*train\/setup\/bootstrap\.mjs --root \S+(?: --source \S+)? --to v[\d.]+(?: --copy)?, then \/rt-setup/;

const TRIAL = path.join(dir, 'trial');
copySystem(path.join(TRIAL, SYSTEM_FOLDER), { tests: false });
fs.writeFileSync(path.join(TRIAL, SYSTEM_FOLDER, 'CHANGELOG.md'), CHANGELOG(RELEASES));
fs.writeFileSync(path.join(TRIAL, 'rational-trains.product.conf'), 'RT_APP_DIR=.\n');
fs.writeFileSync(path.join(TRIAL, 'rational-trains.copy'), `source ${SOURCE}\n`);
const HOME = path.join(dir, 'home');
fs.mkdirSync(HOME);
const TRIAL_ENV = { PATH: process.env.PATH, HOME, RT_DEPLOYMENT: '' };
const listing = (root) => fs.readdirSync(root, { recursive: true }).map(String).filter((f) => !f.startsWith(`${SYSTEM_FOLDER}${path.sep}`)).sort();
const snapshot = () => [listing(TRIAL), listing(HOME), fs.readFileSync(path.join(TRIAL, 'rational-trains.product.conf'), 'utf8')];

// protects: [1982-ae85c9] the Kubernetes-like range, an update from too far back let through, or one in reach refused
test('[1982-ae85c9] within the line and from the last of the line before are accepted; an earlier release of that line or two lines back is refused before any change', () => {
  const rows = [
    ['0.8.0', '0.8.5', true],
    ['0.9.0', '0.9.1', true],
    ['0.8.5', '0.9.0', true],
    ['0.8.5', '0.9.1', true],
    ['0.8.2', '0.9.1', false],
    ['0.8.0', '0.9.0', false],
    ['0.7.47', '0.9.0', false],
    ['0.9.1', '1.0.0', true],
    ['0.9.0', '1.0.3', false],
    ['0.8.5', '1.0.0', false],
    ['1.0.3', '1.1.0', true],
    ['1.0.0', '1.1.0', false],
    ['0.7.10', '0.7.47', true],
  ];
  const changelog = path.join(TRIAL, SYSTEM_FOLDER, 'CHANGELOG.md');
  for (const [from, to, accepted] of rows) {
    assert.equal(inRange(from, supportedRange(to, RELEASES)), accepted, `${from} → ${to}`);
    const why = outsideRange({ from, to }, TRIAL, changelog);
    if (accepted) assert.equal(why, null, `${from} → ${to}`);
    else assert.ok(why?.startsWith(`${from} → ${to} is outside the releases ${to} updates from (any ${to.split('.').slice(0, 2).join('.')} release`) && KEEP.test(why), `${from} → ${to}: ${why}`);
  }
  assert.match(String(outsideRange({ from: '0.8.2', to: '0.9.1' }, TRIAL, changelog)), /\(any 0\.9 release, or 0\.8\.5, the last of 0\.8\)/);
  for (const [from, to, copy] of [['0.8.2', '0.9.1', true], ['0.7.16', '0.8.0', false]]) assert.equal(outsideRange({ from, to }, TRIAL, changelog)?.includes(`--to v${to} --copy, then`), copy, `a committed copy stays one, by a word that ${to} knows`);
  assert.equal(supportedRange('0.7.47', RELEASES), null, 'a target before 0.8.0 declares no range');
  assert.equal(outsideRange({ from: '0.9.1', to: '0.8.5' }, TRIAL, changelog), null, "a rollback is #953's");

  for (const [from, to] of [['0.8.2', '0.9.1'], ['0.7.47', '0.9.0']]) {
    for (const mode of [['--settings', '--root', TRIAL], ['--prepare', '--stage', path.join(dir, 'stage')], ['--machine']]) {
      const before = snapshot();
      const r = spawnSync(process.execPath, [path.join(TRIAL, SYSTEM_FOLDER, 'train/update-migrate.mjs'), ...mode, '--from', from, '--to', to], { cwd: TRIAL, encoding: 'utf8', env: { ...TRIAL_ENV, RT_PRODUCT_ROOT: TRIAL } });
      const out = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '');
      assert.deepEqual([r.status, out.ok, out.refused], [1, false, true], `${mode[0]} ${from} → ${to}: ${r.stdout}${r.stderr}`);
      assert.match(out.why, KEEP);
      assert.deepEqual(snapshot(), before, `${mode[0]} ${from} → ${to}: nothing written`);
      assert.equal(fs.existsSync(path.join(dir, 'stage')), false);
    }
  }
  const refused = migrateStep(TRIAL, '0.8.0', '0.9.0', runCommand, TRIAL_ENV);
  assert.deepEqual([refused.ok, refused.refused], [false, true], refused.lines.join('\n'));
  assert.match(refused.lines.join('\n'), /^the settings migration: 0\.8\.0 → 0\.9\.0 is outside the releases 0\.9\.0 updates from/);
});

// protects: [1982-6ad6a0] the one-time bridge, 0.7.17's updater refused the way to 0.8, or 0.7.16 let through
test("[1982-6ad6a0] an update to 0.8.x is accepted from 0.7.17 on through the bridge, 0.7.17's own updater included; from 0.7.16 it is refused, and its updater is pointed to the reinstall by the new bootstrap", async () => {
  for (const from of ['0.7.17', '0.7.30', '0.7.47']) for (const to of ['0.8.0', '0.8.5']) assert.ok(inRange(from, supportedRange(to, RELEASES)), `${from} → ${to}`);
  for (const to of ['0.8.0', '0.8.5']) assert.equal(inRange('0.7.16', supportedRange(to, RELEASES)), false, `0.7.16 → ${to}`);
  assert.match(String(outsideRange({ from: '0.7.16', to: '0.8.0' }, TRIAL, path.join(TRIAL, SYSTEM_FOLDER, 'CHANGELOG.md'))), /^0\.7\.16 → 0\.8\.0 is outside the releases 0\.8\.0 updates from \(any 0\.8 release, or 0\.7\.17 or later, the bridge to 0\.8\)/);

  assert.ok('migrate' in v0717.STEPS && !('migrate' in v0716.STEPS), "0.7.17's trial runs the target's settings migration; 0.7.16's runs none");
  const far = snapshot();
  const stopped = v0717.migrateStep(TRIAL, '0.7.17', '0.9.0', TRIAL_ENV);
  assert.equal(stopped.ok, false, stopped.lines.join('\n'));
  assert.match(stopped.lines.join('\n'), /^the settings migration: 0\.7\.17 → 0\.9\.0 is outside the releases 0\.9\.0 updates from \(any 0\.9 release, or 0\.8\.5, the last of 0\.8\): reinstall, keeping the journal/);
  assert.ok(stopped.lines.join('\n').includes(`git clone -q --branch v0.9.0 https://github.com/${SOURCE}.git ${path.join(dir, `${SYSTEM_FOLDER}-v0.9.0`)}, then`), 'the source the copy records');
  assert.deepEqual(snapshot(), far, "0.7.17's updater stopped by the target before any write");
  const bridged = v0717.migrateStep(TRIAL, '0.7.17', '0.8.0', TRIAL_ENV);
  assert.equal(bridged.ok, true, bridged.lines.join('\n'));

  const product = path.join(dir, 'legacy');
  fs.mkdirSync(product);
  git(product, 'init', '-q', '-b', 'main');
  git(product, 'remote', 'add', 'origin', 'https://github.com/example-owner/example-product.git');
  const io = (copy) => {
    fs.mkdirSync(path.join(product, SYSTEM_FOLDER, 'train'), { recursive: true });
    fs.writeFileSync(path.join(product, SYSTEM_FOLDER, 'VERSION'), `${copy}\n`);
    fs.writeFileSync(path.join(product, SYSTEM_FOLDER, 'train/update.mjs'), '');
    git(product, 'add', '-A');
    git(product, 'commit', '-qm', copy);
    const said = [];
    const gh = (args) => (String(args[2]).endsWith('/git/matching-refs/tags/v') ? ['0.7.16', '0.7.17', '0.7.47', '0.8.0'].map((v) => `refs/tags/v${v}`).join('\n') : assert.fail(args.join(' ')));
    return { said, io: { say: (l) => said.push(l), gh, tty: false, ask: async () => false, run: () => ({ status: 0 }) } };
  };
  const old = io('0.7.16');
  assert.equal(await bootstrap(['--root', product, '--source', SOURCE], { io: old.io }), 2);
  assert.match(old.said.join('\n'), new RegExp(`refused, nothing written: installed 0\\.7\\.16, and 0\\.7\\.16 → 0\\.8\\.0 is outside the releases 0\\.8\\.0 updates from \\(any 0\\.8 release, or 0\\.7\\.17 or later, the bridge to 0\\.8\\): reinstall, keeping the journal: node ${systemRoot()}/train/uninstall\\.mjs --root ${product} --keep-journal, then node ${systemRoot()}/train/setup/bootstrap\\.mjs --root ${product} --source ${SOURCE} --to v0\\.8\\.0, then /rt-setup`));
  const bridge = io('0.7.17');
  assert.equal(await bootstrap(['--root', product, '--source', SOURCE], { io: bridge.io }), 2);
  assert.match(bridge.said.join('\n'), /refused, nothing written: installed: update with node rational-trains\/train\/update\.mjs$/);
});

const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
git(SYSTEM, 'init', '-q', '-b', 'main');
for (const [i, v] of ['0.7.16', '0.7.17', '0.7.47', '0.8.0'].entries()) {
  fs.writeFileSync(path.join(SYSTEM, 'VERSION'), `${v}\n`);
  fs.writeFileSync(path.join(SYSTEM, 'CHANGELOG.md'), CHANGELOG(['0.7.16', '0.7.17', '0.7.47', '0.8.0'].slice(0, i + 1)));
  git(SYSTEM, 'add', '-A');
  git(SYSTEM, 'commit', '-qm', v);
  git(SYSTEM, 'tag', '-a', `v${v}`, '-m', v);
}

function product(at) {
  const base = fs.mkdtempSync(path.join(dir, 'case-'));
  const [origin, repo, home] = ['origin.git', 'product', 'home'].map((n) => path.join(base, n));
  git(base, 'init', '-q', '--bare', '-b', 'main', origin);
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'app.js'), 'product\n');
  const laid = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/copy-refresh.mjs'), '--root', repo, '--to', `v${at}`, '--source', SOURCE, '--from', SYSTEM], { encoding: 'utf8' });
  assert.equal(laid.status, 0, laid.stderr);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', `the copy at ${at}`);
  git(repo, 'remote', 'add', 'origin', 'https://github.com/example-owner/example-product.git');
  git(repo, 'config', 'url.' + origin + '.insteadOf', 'https://github.com/example-owner/example-product.git');
  git(repo, 'push', '-q', 'origin', 'main');
  fs.mkdirSync(home);
  const env = { ...process.env, HOME: home, DISPATCH_CHECKOUT: repo };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT', 'DISPATCH_WORKTREE']) delete env[k];
  const calls = [];
  const gh = (args) => {
    calls.push(args.slice(0, 2).join(' '));
    const url = String(args.find((a) => String(a).startsWith('repos/')) ?? '');
    if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) return git(SYSTEM, 'tag', '-l', 'v*').split('\n').map((t) => `refs/tags/${t}`).join('\n');
    const tag = /contents\/CHANGELOG\.md\?ref=(v[\d.]+)$/.exec(url)?.[1];
    if (tag) return git(SYSTEM, 'show', `${tag}:CHANGELOG.md`);
    throw new Error(`gh: unexpected ${args.join(' ')}`);
  };
  const files = (root) => (fs.existsSync(root) ? fs.readdirSync(root, { recursive: true }).map(String).sort() : []);
  const state = () => [git(repo, 'rev-parse', 'HEAD'), git(repo, 'status', '--porcelain'), git(repo, 'branch', '-a'), git(repo, 'worktree', 'list').split('\n').length, git(origin, 'branch', '--list'), files(home), fs.readdirSync(base).sort()];
  return { repo, home, env, gh, calls, state };
}

// protects: [1982-d4df2d] a refused update that changed something, or named no remedy or another one
test('[1982-d4df2d] an update outside the range is refused with the one remedy, the reinstall that keeps the journal, and nothing changed', async () => {
  const p = product('0.7.16');
  for (const check of [false, true]) {
    const before = p.state();
    const out = [];
    const code = await update({ root: p.repo, gh: p.gh, run: runCommand, env: p.env, home: p.home, deployment: null, from: SYSTEM, log: (l) => out.push(l), yes: true, check });
    const text = out.join('\n');
    assert.equal(code, 2, text);
    assert.match(text, /refused: 0\.7\.16 → 0\.8\.0 is outside the releases 0\.8\.0 updates from \(any 0\.8 release, or 0\.7\.17 or later, the bridge to 0\.8\); nothing was changed/);
    const left = text.slice(text.indexOf('What is left for you'));
    const clone = path.join(path.dirname(p.repo), `${SYSTEM_FOLDER}-v0.8.0`);
    assert.ok(left.includes(`reinstall, keeping the journal: git clone -q --branch v0.8.0 https://github.com/${SOURCE}.git ${clone}, then node ${path.join(clone, 'train/uninstall.mjs')} --root ${p.repo} --keep-journal, then node ${path.join(clone, 'train/setup/bootstrap.mjs')} --root ${p.repo} --source ${SOURCE} --to v0.8.0, then /rt-setup`), text);
    assert.equal(left.match(/reinstall/g)?.length, 1, `one remedy: ${left}`);
    assert.deepEqual(p.state(), before, `nothing changed (check: ${check})`);
    assert.ok(!p.calls.some((c) => c.startsWith('pr ')), p.calls.join('\n'));
  }

  const lags = product('0.7.17');
  writeLedger(ledgerFile(lags.home, null), (l) => Object.assign(l, { update: { from: '0.7.16', to: '0.7.17' } }));
  const before = lags.state();
  const out = [];
  assert.equal(await update({ root: lags.repo, gh: lags.gh, run: runCommand, env: lags.env, home: lags.home, deployment: null, from: SYSTEM, log: (l) => out.push(l), yes: true }), 2, out.join('\n'));
  assert.match(out.join('\n'), /refused: the machine still migrates from 0\.7\.16, and 0\.7\.16 → 0\.8\.0 is outside .*; nothing was changed/);
  assert.match(out.join('\n'), /What is left for you:\n.*the machine step of an earlier update, 0\.7\.16 → 0\.7\.17, is left: .*\n.*then this update again/);
  assert.deepEqual(lags.state(), before);
});

// protects: [1982-759c56] a copy outside the newest release's range told only "update" by the notice, the pane or the toast
test("[1982-759c56] the release notice says when the copy is outside the newest release's range, with the reinstall", async () => {
  const at = path.join(dir, 'notice');
  fs.mkdirSync(path.join(at, 'plugin/.claude-plugin'), { recursive: true });
  fs.copyFileSync(path.join(systemRoot(), '.claude-plugin/marketplace.json'), path.join(at, 'plugin/.claude-plugin/marketplace.json'));
  const adapter = { name: 'https://github.com/acme/rt.git', repo: 'acme/rt', pinned: null, tags: async () => RELEASES.slice(0, 8).map((v, i) => `${String(i).padStart(40, '0')}\trefs/tags/v${v}`).join('\n'), changelog: async () => null };
  const read = async (running, now, { adapter: of = adapter, root = at } = {}) => {
    fs.writeFileSync(path.join(at, 'plugin/.claude-plugin/plugin.json'), JSON.stringify({ name: 'rational-trains', version: running }));
    return check({ pluginRoot: path.join(at, 'plugin'), home: path.join(at, 'home'), account: path.join(at, 'account'), now, adapter: of, root });
  };
  const outside = await read('0.7.16', new Date('2026-12-04T12:00:00.000Z'));
  assert.equal(outside.latest, '0.8.2');
  assert.match(String(outside.outside), /^0\.7\.16 → 0\.8\.2 is outside the releases 0\.8\.2 updates from \(any 0\.8 release, or 0\.7\.17 or later, the bridge to 0\.8\): reinstall, keeping the journal: .*--keep-journal/);
  assert.deepEqual(JSON.parse(fs.readFileSync(cacheFile(path.join(at, 'home'), adapter), 'utf8')).range, { line: '0.8', prior: '0.7', last: '0.7.47', bridge: '0.7.17' });
  for (const running of ['0.7.17', '0.8.0']) assert.equal('outside' in (await read(running, new Date('2026-12-04T12:01:00.000Z'))), false, running);

  const other = /** @type {any} */ ({ name: 'x', repo: null, pinned: null });
  const reading = readingOf({ running: '0.8.2', cache: { source: sourceKey(other), latest: '0.9.1', range: supportedRange('0.9.1', RELEASES) }, adapter: other, cat: { marketplace: 'm', key: 'k' } });
  assert.match(String(reading.outside), /^0\.8\.2 → 0\.9\.1 is outside the releases 0\.9\.1 updates from \(any 0\.9 release, or 0\.8\.5, the last of 0\.8\)/);
  const newer = { ...adapter, name: 'https://github.com/acme/newer.git', tags: async () => RELEASES.slice(0, 11).map((v, i) => `${String(i).padStart(40, '0')}\trefs/tags/v${v}`).join('\n') };
  const remedy = async () => String((await read('0.8.2', new Date('2026-12-04T12:02:00.000Z'), { adapter: newer })).outside).includes('--to v0.9.1 --copy, then');
  assert.equal(await remedy(), true, 'a committed copy stays one');
  fs.writeFileSync(path.join(at, 'rational-trains.pin'), '');
  assert.equal(await remedy(), false, 'a pinned product stays on its pin');
  const E = new Proxy({}, { get: (_, type) => (props) => ({ type, props }) });
  const texts = (n) => (n == null || typeof n !== 'object' ? (n == null ? [] : [String(n)]) : Array.isArray(n) ? n.flatMap(texts) : texts(n.props?.children));
  assert.ok(texts(releaseBox(E, { data: outside })).includes(`⚠ ${outside.outside}`), 'the pane says it');
  assert.ok(!texts(releaseBox(E, { data: { ...outside, outside: undefined } })).some((t) => t.startsWith('⚠')), 'in range, the pane says nothing of it');
  assert.match(releaseMilestones(outside)[0].text, /Rational Trains 0\.8\.2 is available · you run 0\.7\.16: outside its supported range, reinstall keeping the journal/);
});
