import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { writesCarIssue } from '../../lib/car-issue.mjs';
import { refreshPlan } from '../../lib/plugin-refresh.mjs';
import { pluginVersion, readVersions } from '../../lib/plugin-version.mjs';
import { provenanceOf } from '../../lib/provenance.mjs';
import { compareReleases, isRelease, RELEASE_HEAD, RELEASE_TAG } from '../../lib/release.mjs';
import { envelope, upgrade, validate } from '../../lib/result-file.mjs';
import { COPIED, copyDir, olderCopy } from '../../lib/session-hook-install.mjs';
import { isNewer, ownVersion, pendingNames } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { due, MIGRATIONS, rangeArgs, readLedger, UPDATE_ID, updateId } from '../../lib/update-migrations.mjs';
import { order, rtVersion } from '../../lib/version.mjs';
import { runVersion } from '../../quality/gemini-runs.mjs';
import { planView } from '../../quality/journal-install.mjs';
import { newerStamp } from '../../quality/sqlite-views.mjs';
import { RUNNER_COLUMNS } from '../../quality/testRuns.mjs';
import { testRunEnvelope, writesRunner } from '../../quality/write-test-run.mjs';
import { argsOf } from '../../train/catch-up.mjs';
import { checkPlan } from '../../train/plan-check.mjs';
import { releasedSystemVersion } from '../../train/release-tag.mjs';
import { catalog, copyRelease } from '../../train/setup/plugin-settings.mjs';
import { sourceReleaseItems } from '../../train/source-release.mjs';
import { heldBy } from '../../train/status/writer.mjs';
import { outsideRange } from '../../train/update-migrate.mjs';
import { settingsStep } from '../../train/update-trial.mjs';
import { bumpSystem } from '../../train/versions.mjs';
import { changesBetween, compareVersions, TAG, versionAt } from '../copy-refresh.mjs';
import { compareVersions as comparePaths } from '../public-paths.mjs';
import { copySystem } from './fixtures/product.mjs';

// The root's product file says none; set before any version is read, since the line is read once per process.
process.env.RT_VERSION_LINE = 'none';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'release-fourth-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const put = (/** @type {string} */ f, /** @type {string} */ text) => {
  const file = path.join(dir, f);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const ORDERED = ['0.8.7', '0.8.7.1', '0.8.7.2', '0.8.7.10', '0.8.8'];
const REFUSED = ['0.8.7.0', '0.8.7.1.2', '0.8', '0.8.7.01', 'v0.8.7.1', ''];
const REPO = 'o/r';
const SHA = 'a'.repeat(40);

/** Each reader of one version: the version it read, or null where it took it for none. @type {Record<string, (v: string) => string | null>} */
const READERS = {
  'lib/version.mjs': (v) => rtVersion(put('VERSION', `${v}\n`)),
  'lib/settings.mjs': (v) => ownVersion(put('VERSION', `${v}\n`)),
  'lib/settings.mjs, the pending names': (v) => pendingNames(put('pending.json', JSON.stringify({ version: v, names: ['RT_X'] })), '0.8.6')?.version ?? null,
  'lib/plugin-version.mjs': (v) => (put('p/.claude-plugin/plugin.json', JSON.stringify({ version: v })), pluginVersion(path.join(dir, 'p')).version),
  'lib/plugin-refresh.mjs': (v) => refreshPlan({ root: path.join(dir, 'unpinned'), to: v }).target,
  'lib/plugin-refresh.mjs, the pin': (v) => {
    const { key, marketplace } = catalog();
    put('pinned/.claude/settings.json', JSON.stringify({ enabledPlugins: { [key]: true }, extraKnownMarketplaces: { [marketplace]: { source: { source: 'github', repo: REPO, ref: `v${v}` } } } }));
    return refreshPlan({ root: path.join(dir, 'pinned') }).target;
  },
  'lib/provenance.mjs': (v) => provenanceOf({ plugin_version: v }).plugin_version,
  'lib/car-issue.mjs': (v) => (writesCarIssue(v) ? v : null),
  'lib/update-migrations.mjs, an update': (v) => (UPDATE_ID.test(`0.8.6-${v}`) && UPDATE_ID.test(`${v}-0.8.9`) ? v : null),
  'lib/update-migrations.mjs, the ledger': (v) => readLedger(put('ledger.json', JSON.stringify({ migrated: v, applied: {}, history: [] }))).migrated ?? null,
  'ci/copy-refresh.mjs': (v) => versionAt(put('VERSION', `${v}\n`)),
  'ci/copy-refresh.mjs, a tag': (v) => TAG.exec(`v${v}`)?.[1] ?? null,
  'quality/write-test-run.mjs': (v) => (writesRunner(v) ? v : null),
  'quality/gemini-runs.mjs': (v) => runVersion({ rt_version: v }),
  'quality/sqlite-views.mjs': (v) => (newerStamp(v, null) ? v : null),
  'train/catch-up.mjs': (v) => argsOf(['--to', v])?.to ?? null,
  'train/release-tag.mjs': (v) => releasedSystemVersion({ sh: (_cmd, /** @type {string[]} */ args) => (args[1].startsWith(`${SHA}:`) ? v : '0.8.6'), sha: SHA, prefix: '' }),
  'train/setup/plugin-settings.mjs': (v) => {
    put('VERSION', `${v}\n`);
    try {
      return copyRelease(dir);
    } catch {
      return null;
    }
  },
};

// protects: [2548-e3ff96] a reader that takes a hotfix for no version, or a malformed number for a release
test('each reader of the system\'s version reads a hotfix and refuses what is no release', () => {
  for (const [name, read] of Object.entries(READERS)) {
    assert.deepEqual(ORDERED.map(read), ORDERED, name);
    for (const v of REFUSED) assert.equal(read(v), null, `${name}: ${JSON.stringify(v)}`);
  }
  for (const v of ORDERED) assert.deepEqual([RELEASE_TAG.exec(`v${v}`)?.[1], RELEASE_HEAD.exec(`## ${v} — 2026-12-18`)?.[1]], [v, v]);
  assert.equal(RELEASE_HEAD.exec('## 0.8.7.1.2 — x'), null);
  assert.ok(!isRelease(null) && !isRelease(['0.8.7']));
});

// protects: [2548-e3ff96] a hotfix ordered equal to its release, so an update, a view or a copy never moves to it
test('each order of two versions puts a hotfix after its release and before the next', () => {
  const pending = (/** @type {string} */ a, /** @type {string} */ b) => (pendingNames(put('pending.json', JSON.stringify({ version: a, names: [] })), b) ? 1 : -1);
  const system = (/** @type {string} */ v) => path.dirname(put(`sys-${v}/VERSION`, `${v}\n`));
  const copy = (/** @type {string} */ a, /** @type {string} */ b) => (olderCopy(system(b), system(a)) === b ? 1 : -1);
  const now = Date.now();
  const writer = (/** @type {string} */ a, /** @type {string} */ b) => (heldBy({ at: new Date(now - 1000).toISOString(), by: 'station', schema: 3, writer: { version: a, sha: null } }, { schema: 3, writer: { version: b, sha: null }, now }) ? 1 : -1);
  const orders = { compareReleases, compareVersions, comparePaths, order, isNewer: (/** @type {string} */ a, /** @type {string} */ b) => (isNewer(a, b) ? 1 : -1), newerStamp: (/** @type {string} */ a, /** @type {string} */ b) => (newerStamp(a, b) ? 1 : -1), pending, copy, writer };
  for (const [name, compare] of Object.entries(orders)) {
    for (const [i, v] of ORDERED.entries()) for (const later of ORDERED.slice(i + 1)) assert.ok(compare(later, v) > 0 && compare(v, later) < 0, `${name}: ${v} < ${later}`);
  }
  for (const compare of [compareReleases, comparePaths, order]) assert.equal(compare('0.8.7.1', '0.8.7.1'), 0);
});

// protects: [2548-e3ff96] a command, a check or a plan that stops on a hotfix's number
test('the commands, the trial\'s skew, the source\'s release and the plan check take a hotfix', async () => {
  const bin = path.join(dir, 'nobin');
  fs.mkdirSync(bin);
  const cli = (/** @type {string} */ file, /** @type {string[]} */ ...args) => spawnSync(process.execPath, [path.join(systemRoot(), file), ...args], { encoding: 'utf8', env: { PATH: bin, HOME: dir } });
  const commands = {
    'quality/prod-verify.mjs': (/** @type {string} */ v) => ['--copy-update', v, '--sha', SHA, '--timeout', '1'],
    'train/update-migrate.mjs': (/** @type {string} */ v) => ['--settings', '--root', dir, '--from', '0.8.7', '--to', v],
    'move/publish.mjs': (/** @type {string} */ v) => ['--dry-run', '--tag', `v${v}`, '--repo', dir],
  };
  for (const [file, args] of Object.entries(commands)) {
    const refused = /^usage: |^node .* --to <version> |--tag takes a release tag/;
    assert.doesNotMatch(cli(file, ...args('0.8.7.1')).stderr, refused, file);
    assert.match(cli(file, ...args('0.8.7.0')).stderr, refused, file);
  }
  const released = cli('train/update-release.mjs', '--from', '0.8.7', '--to', '0.8.7.0', '--source', REPO, '--dry-run');
  assert.equal(released.status, 2, released.stderr);

  const skew = settingsStep(new Map(), new Map([['the session hook (the primary checkout follows main)', 'not installed as it should be (its copy is 0.8.7.1, older than 0.8.7.2): node x']]));
  assert.deepEqual([skew.ok, skew.skew.length], [true, 1]);

  const account = path.dirname(path.dirname(put('account/plugins/known_marketplaces.json', JSON.stringify({ [catalog().marketplace]: { source: { source: 'github', repo: REPO, ref: 'v0.8.7.1' } } }))));
  const held = (/** @type {string} */ tags) => sourceReleaseItems({ root: null, gh: () => tags }, 'o/r#1', () => [account])[1].check();
  assert.match(String((await held('refs/tags/v0.8.7\nrefs/tags/v0.8.7.1\n')).note), /holds v0\.8\.7\.1/);
  assert.match(String((await held('refs/tags/v0.8.7\n')).note), /holds no v0\.8\.7\.1/);

  const planned = (/** @type {string} */ version, /** @type {string} */ main) => checkPlan({ version, touches: {}, baseline: null }, { head: () => SHA, files: () => [], version: () => main, recent: () => [] }).version;
  assert.deepEqual([planned('0.8.7.1', '0.8.7').ok, planned('0.8.8', '0.8.7.1').ok, planned('0.8.7.2', '0.8.7').ok], [true, true, false]);

  const log = '## 0.9.0 — c\n\n- nine\n\n## 0.8.7.1 — b\n\n- hotfix\n\n## 0.8.7 — a\n\n- seven\n';
  assert.deepEqual(changesBetween(log, '0.8.6', '0.9.0').map((e) => e.version), ['0.8.7', '0.8.7.1', '0.9.0']);
  const changelog = put('CHANGELOG.md', log);
  assert.equal(outsideRange({ from: '0.8.7.1', to: '0.9.0' }, dir, changelog), null, 'the last release of the line before may be a hotfix');
});

// protects: [2548-4199e1] the installed session hook failing at its first import, which its own "|| true" hides, or a copy never refreshed to a hotfix
test('the session hook\'s entries run from the installed copy alone, and the copy follows 0.8.7, 0.8.7.1 and 0.8.7.2', () => {
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const crontab = put('bin/crontab', '#!/bin/sh\nexit 0\n');
  fs.chmodSync(crontab, 0o755);
  const env = { PATH: process.env.PATH, HOME: home, DISPATCH_CRONTAB: crontab };
  const repo = path.join(dir, 'primary');
  execFileSync('git', ['init', '-q', repo]);
  const system = copySystem(path.join(dir, 'system'), { tests: false });
  const copy = copyDir(home);
  for (const version of ['0.8.7', '0.8.7.1', '0.8.7.2']) {
    fs.writeFileSync(path.join(system, 'VERSION'), `${version}\n`);
    const installed = spawnSync(process.execPath, [path.join(system, 'lib/session-hook-install.mjs'), '--install', '--repo', repo, '--follows', 'yes'], { encoding: 'utf8', env });
    assert.match(installed.stdout, new RegExp(`wrote the hook's copy \\(${version.replaceAll('.', '\\.')}\\)`), installed.stderr);
    assert.equal(fs.readFileSync(path.join(copy, 'VERSION'), 'utf8').trim(), version);
    for (const entry of ['--session-start', '--prompt']) {
      const run = spawnSync(process.execPath, [path.join(copy, 'lib/session-hook.mjs'), entry], { cwd: dir, encoding: 'utf8', input: '{}', env });
      assert.deepEqual([run.status, run.stderr], [0, ''], `${version} ${entry}`);
    }
  }
  const laid = fs.readdirSync(copy, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(copy, path.join(e.parentPath, e.name)));
  assert.deepEqual(laid.sort(), [...COPIED].sort(), 'nothing but the copied files is there for them to import');
});

// protects: [2548-ac1961] a hotfix's result files losing the car or the runner without a word
test('a result file made at a hotfix keeps car_issue and every runner column', () => {
  const run = { run_id: 'r1', source: 'build', pr: 7, car_issue: 2548, branch: 'feat/2548-x', verdict: 'PASSED', from_summary: true, recorded_at: '2026-12-18T10:00:00.000Z', started_at: '2026-12-18T09:00:00.000Z', runner: 'local', runner_location: 'box', fell_back_from: 'image', fallback_reason: 'no docker' };
  const made = (/** @type {string} */ version) => testRunEnvelope({ runs: [run], files: [], coverage: [], findings: [], events: [] }, { repo: REPO, version, provenance: { plugin_version: version } });
  const at = made('0.8.7.1');
  assert.deepEqual(validate(at), []);
  assert.deepEqual([at.rt_version, at.plugin_version], ['0.8.7.1', '0.8.7.1']);
  const columns = ['car_issue', ...RUNNER_COLUMNS];
  for (const version of ['0.8.7', '0.8.7.1']) assert.deepEqual(columns.map((c) => made(version).rows.test_runs[0][c]), columns.map((c) => run[/** @type {keyof typeof run} */ (c)]), version);
  const future = { ...at, rt_version: '0.8.7.2', rows: { test_runs: [{ ...at.rows.test_runs[0], not_here_yet: 1 }] } };
  assert.deepEqual([upgrade(future, { reader: '0.8.7.1' }).ahead, upgrade(future, { reader: '0.8.7.2' }).ahead], [['test_runs.not_here_yet'], []], 'two hotfixes are two releases');
  assert.throws(() => envelope({ kind: 'test-run', repo: REPO, subject: { run_id: 'r1', source: 'build' }, rows: at.rows, producer: 'x', version: '0.8.7.0' }), /rt_version "0\.8\.7\.0"/);
});

// protects: [2548-ca58ab] a skill that stops on the hotfix's plugin beside a product's 0.8.7 copy
test('a plugin at 0.8.7.1 beside a copy at 0.8.7 exits 3, never 2', () => {
  put('plugin/.claude-plugin/plugin.json', '{ "name": "rational-trains", "version": "0.8.7.1" }');
  put('product/rational-trains.copy', 'source o/r\n');
  put('product/rational-trains/VERSION', '0.8.7\n');
  const [product, plugin] = [path.join(dir, 'product'), path.join(dir, 'plugin')];
  const read = readVersions({ root: product, pluginRoot: plugin });
  assert.deepEqual([read.state, read.within], ['plugin-ahead', true], read.line);
  const run = spawnSync(process.execPath, [path.join(systemRoot(), 'lib/plugin-version.mjs'), '--root', product, '--plugin-root', plugin], { encoding: 'utf8' });
  assert.equal(run.status, 3, run.stdout + run.stderr);
});

// protects: [2548-6085f1] the hotfix's views replaced on every install, or a newer hotfix's taken by an older copy
test('a view\'s ownership label reads back in four parts', () => {
  const live = (/** @type {string} */ label) => ({ type: 'VIEW', fields: [], labels: { rt_version: label }, query: 'SELECT 1', streaming: false, etag: '"e"' });
  const plan = (/** @type {string} */ label, /** @type {string} */ mine) => planView('v', 'SELECT 1', live(label), mine).action;
  assert.deepEqual([plan('0_8_7_1', '0.8.7.1'), plan('0_8_7_2', '0.8.7.1'), plan('0_8_8', '0.8.7.1')], ['same', 'keep', 'keep']);
  assert.deepEqual([plan('0_8_7', '0.8.7.1'), plan('0_8_7', '0.8.7')], ['replace', 'same']);
  assert.equal(plan('0.8.7.1', '0.8.7.1'), plan('not a version', '0.8.7.1'), 'a label is never dotted');
});

// protects: [2548-8d5675] an update through the hotfix that skips a machine step or runs one twice
test('an update to 0.8.8 runs the same steps from 0.8.7 and from 0.8.7.1, each once', () => {
  const later = [...MIGRATIONS, { ...MIGRATIONS[0], version: '0.8.8', machine: ['a-step'] }];
  const steps = (/** @type {string} */ from, /** @type {string} */ to) => due(from, to, later).flatMap((m) => m.machine.map((s) => `${m.version} ${s}`));
  assert.deepEqual(steps('0.8.7', '0.8.8'), ['0.8.8 a-step']);
  assert.deepEqual(steps('0.8.7.1', '0.8.8'), ['0.8.8 a-step']);
  assert.deepEqual(steps('0.8.7', '0.8.7.1'), [], 'the hotfix itself brings none');
});

// protects: [2548-e3ff96] an older release's migration tool handed a number it refuses, or a newer one a range cut short
test('a range reaches the tool of a release before 0.8.7.1 in three parts, and a later one whole', () => {
  const range = { from: '0.8.7.1', to: '0.8.7' };
  assert.deepEqual(rangeArgs(range, '0.8.7'), ['--from', '0.8.7', '--to', '0.8.7']);
  assert.deepEqual(rangeArgs({ from: '0.8.7.2', to: '0.8.7.1' }, '0.8.7.1'), ['--from', '0.8.7.2', '--to', '0.8.7.1']);
  assert.deepEqual([updateId({ from: '0.8.7.1', to: '0.8.8' }), updateId({ from: '0.8.6', to: '0.8.7' })], ['0.8.7-0.8.8', '0.8.6-0.8.7'], 'a ledger an older release reads');
});

// protects: [2548-76935e] a hotfix numbered as a train, or the train after it as a hotfix
test('train-release --system-bump hotfix gives the next fourth digit, and the default the next third part', () => {
  assert.deepEqual([bumpSystem('0.8.7', 'hotfix'), bumpSystem('0.8.7.1', 'hotfix'), bumpSystem('0.8.7.1'), bumpSystem('0.8.7.1', 'minor'), bumpSystem('0.8.7.1', 'major')], ['0.8.7.1', '0.8.7.2', '0.8.8', '0.9.0', '1.0.0']);
  const root = copySystem(path.join(dir, 'hotfix'), { tests: false });
  execFileSync('git', ['init', '-q', root]);
  fs.writeFileSync(path.join(root, 'VERSION'), '0.8.7\n');
  for (const f of fs.readdirSync(path.join(root, 'changelog.d'))) if (/^\d/.test(f)) fs.rmSync(path.join(root, 'changelog.d', f));
  fs.writeFileSync(path.join(root, 'changelog.d/2548.md'), '**Change:** fix\n\n- **A hotfix** (#2548).\n');
  const run = spawnSync(process.execPath, [path.join(root, 'train/train-release.mjs'), '--system', '--system-bump', 'hotfix'], { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: dir } });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual([fs.readFileSync(path.join(root, 'VERSION'), 'utf8'), JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin/plugin.json'), 'utf8')).version], ['0.8.7.1\n', '0.8.7.1']);
  assert.match(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), /^## 0\.8\.7\.1 — /m);
});
