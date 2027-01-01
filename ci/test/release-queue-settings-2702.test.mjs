import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { copySystem } from './fixtures/product.mjs';

function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-settings-2702-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...args) => execFileSync('git', args, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (name, text) => {
    const file = path.join(work, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  g('init', '-q', '--bare', path.join(dir, 'origin.git'));
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 'test@example.invalid');
  g('config', 'user.name', 'Test');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  w('VERSION', '0.5.1.0\n');
  w('apps/web/package.json', '{"version":"0.5.1"}\n');
  w('CHANGELOG.md', '# Changelog\n');
  g('add', '--', 'VERSION', 'apps/web/package.json', 'CHANGELOG.md');
  g('commit', '-qm', 'base');
  return { dir, work, g, w };
}

const RUN = `
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { releaseCar, liveSh, PR_HEAD_FIELDS } from './work/rational-trains/train/release-queue.mjs';
import { trackerAnswer } from '${new URL('./fixtures/tracker-gh.mjs', import.meta.url)}';

const calls = [];
const logs = [];
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const entry = git('rev-parse', 'HEAD').trim();
let published = null;
const execute = (cmd, args, opts) => {
  calls.push([cmd, ...args]);
  if (cmd === 'gh') {
    if (args[0] === 'pr' && args[1] === 'merge') return git('push', '-q', 'origin', 'HEAD:refs/heads/train/0.5.x');
    if (args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName: 'feat/9-car', headRefOid: entry, title: 'fix: a car (#9)' });
    if (args.includes('headRefName')) return 'feat/9-car';
    if (args.includes('headRefOid')) return published ?? entry;
    if (args.includes('state')) return 'MERGED';
    return trackerAnswer(args) ?? '';
  }
  if (cmd === 'git' && args[0] === 'push') {
    published = git('rev-parse', 'HEAD').trim();
    return git(...args);
  }
  if (cmd.endsWith('ci/cloud-test.sh')) return '';
  if (cmd === 'node' && args[0].endsWith('train/preview-verify.mjs')) return '';
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
};
const bounded = liveSh({ exec: execute, waits: [], sleep: () => {} });
const sh = (cmd, args, opts) => {
  if (cmd.endsWith('ci/cloud-test.sh') || (cmd === 'node' && args[0].endsWith('train/preview-verify.mjs'))) return execute(cmd, args, opts);
  return bounded(cmd, args, opts);
};
try {
  const result = await releaseCar({ pr: 19, train: 8, target: 'train/0.5.x', sh,
    localTests: true, recordImpl: () => {}, log: (line) => logs.push(line) });
  fs.writeFileSync(process.argv[2], JSON.stringify({ result, calls, logs, entry, head: git('rev-parse', 'HEAD').trim() }));
} catch (error) {
  fs.writeFileSync(process.argv[2], JSON.stringify({ error: error.message, step: error.step, calls, logs, entry, head: git('rev-parse', 'HEAD').trim() }));
}
`;

function runQueue(t, { unknown = false } = {}) {
  const r = repo(t);
  const system = copySystem(path.join(r.work, 'rational-trains'), { tests: false, skip: (rel) => rel.split('/')[0].startsWith('.') });
  const settings = path.join(system, 'lib/settings.mjs');
  const defaults = path.join(system, 'settings.defaults.conf');
  const newerSettings = fs.readFileSync(settings, 'utf8');
  const newerDefaults = fs.readFileSync(defaults, 'utf8');
  const olderSettings = newerSettings.replace(/, \{ key: 'releaseFetch', variable: 'RT_RELEASE_FETCH'[^\n]*?readers: Object\.freeze\(\[[^\n]*?\]\) \}/, '');
  assert.notEqual(olderSettings, newerSettings, 'the car predates the releaseFetch registry entry');
  fs.writeFileSync(settings, olderSettings);
  fs.writeFileSync(defaults, newerDefaults.replace(/^RT_RELEASE_FETCH=.*\n/gm, ''));
  r.w('rational-trains.product.conf', 'RT_APP_DIR=apps/web\nRT_VERSION_LINE=0.5\nRT_VERSION_MANIFEST=apps/web/package.json\nRT_NOTES_CLIENT=none\nRT_NOTES_GENERATE=none\n');
  r.g('add', '--', 'rational-trains', 'rational-trains.product.conf');
  r.g('commit', '-qm', 'the release before releaseFetch');
  r.g('checkout', '-qb', 'feat/9-car');
  r.w('src/car.js', 'export const car = 1;\n');
  r.w('changelog.d/9.md', '- A bug fix (#9).\n');
  r.g('add', '--', 'src/car.js', 'changelog.d/9.md');
  r.g('commit', '-qm', 'the car, cut before releaseFetch');
  const carHead = r.g('rev-parse', 'HEAD').trim();
  r.g('checkout', '-qb', 'train/0.5.x', 'main');
  fs.writeFileSync(settings, newerSettings);
  fs.writeFileSync(defaults, `${newerDefaults}${unknown ? '\nRT_QUEUE_UNKNOWN_2702=off\n' : ''}`);
  r.g('add', '--', 'rational-trains/lib/settings.mjs', 'rational-trains/settings.defaults.conf');
  r.g('commit', '-qm', 'another car adds releaseFetch to the train');
  r.g('push', '-q', 'origin', 'train/0.5.x');
  r.g('checkout', '-q', 'feat/9-car');
  assert.equal(r.g('rev-parse', 'HEAD').trim(), carHead, 'the car has not been advanced by hand');
  const home = path.join(r.dir, 'home');
  fs.mkdirSync(home);
  const runner = path.join(r.dir, 'run.mjs');
  const resultFile = path.join(r.dir, 'result.json');
  fs.writeFileSync(runner, RUN);
  const out = spawnSync(process.execPath, [runner, resultFile], { cwd: r.work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000,
    env: { ...NAMES_ENV, PATH: process.env.PATH, HOME: home, RT_GCP_PROJECT: 'none', RT_QUALITY_OFF: '1', RT_LEASES_OFF: '1', RT_LEDGER_OFF: '1' } });
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.ok(fs.existsSync(resultFile), out.stderr);
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  return { ...result, carHead, pushed: r.g('ls-remote', 'origin', 'refs/heads/feat/9-car').trim() };
}

// protects: [2702-merged-settings] an old car refusing a setting that the merged train registry knows (integration)
test('[2702-merged-settings] an older car releases after merging a train that added a setting', (t) => {
  const out = runQueue(t);
  assert.equal(out.error, undefined, JSON.stringify(out, null, 2));
  assert.ok(out.calls.some(([cmd]) => cmd.endsWith('ci/cloud-test.sh')), 'the merged tree was tested');
  assert.ok(out.calls.some(([cmd, verb]) => cmd === 'git' && verb === 'push'), 'the queue published the car');
  assert.ok(out.calls.some(([cmd, verb, action]) => cmd === 'gh' && verb === 'pr' && action === 'merge'), 'the queue merged the car');
  assert.notEqual(out.head, out.carHead, 'the queue brought the train branch in');
  assert.ok(out.pushed.startsWith(out.head), 'the remote car branch holds the tested merged tree');
  assert.equal(out.result.targetSha, out.head);
});

// protects: [2702-unknown-setting] reading merged settings must still refuse an unregistered name before push (integration)
test('[2702-unknown-setting] a setting unknown to both trees holds the queue before publication', (t) => {
  const out = runQueue(t, { unknown: true });
  assert.match(out.error ?? '', /RT_QUEUE_UNKNOWN_2702/, 'the refusal identifies the genuinely unknown setting');
  assert.ok(!out.calls.some(([cmd, verb]) => cmd === 'git' && verb === 'push'), 'no candidate was pushed');
  assert.ok(!out.calls.some(([cmd, verb, action]) => cmd === 'gh' && verb === 'pr' && action === 'merge'), 'no merge was requested');
  assert.equal(out.pushed, '', 'the remote has no published car branch');
  assert.equal(out.head, out.carHead, 'the queue restored the car after its refusal');
});
