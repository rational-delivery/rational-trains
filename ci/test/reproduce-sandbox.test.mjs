import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { buildArtifact } from '../../train/release-artifact.mjs';
import { readSnapshot, replayPlan, reproduce } from '../../train/reproduce.mjs';
import { Refused } from '../copy-refresh.mjs';
import { COPY_FILE } from '../copy-integrity.mjs';
import { copySystem } from './fixtures/product.mjs';
import { commitAnswer } from './fixtures/gh-answers.mjs';

const SOURCE = 'example-owner/example-repo';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reproduce-945-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
const VERSION = fs.readFileSync(path.join(SYSTEM, 'VERSION'), 'utf8').trim();
const TAG = `v${VERSION}`;
git(SYSTEM, 'init', '-q', '-b', 'main');
git(SYSTEM, 'add', '-A');
git(SYSTEM, 'commit', '-qm', VERSION);
git(SYSTEM, 'tag', '-a', TAG, '-m', VERSION);
const STORE = path.join(dir, 'releases');
const BUILT = buildArtifact({ tag: TAG, out: path.join(STORE, TAG), from: SYSTEM });

const gh = (args) => {
  if (args[0] === 'api') return commitAnswer(git(SYSTEM, 'rev-parse', `${TAG}^{commit}`));
  const at = path.join(STORE, args[2]);
  if (args[1] === 'view') return JSON.stringify({ isDraft: false, assets: fs.readdirSync(at).map((name) => ({ name })) });
  for (const name of fs.readdirSync(at)) fs.copyFileSync(path.join(at, name), path.join(args[args.indexOf('--dir') + 1], name));
  return '';
};
const lines = () => {
  const said = [];
  return Object.assign((line) => said.push(line), { said });
};
const tree = (root) =>
  fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .map((e) => path.join(e.parentPath, e.name))
    .sort()
    .map((f) => [f, fs.statSync(f).isFile() ? `${fs.readFileSync(f, 'utf8')}@${fs.statSync(f).mtimeMs}` : 'dir']);
/** @param {import('node:test').TestContext} t @param {Record<string, string>} vars */
function callerHas(t, vars) {
  const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  t.after(() => {
    for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  });
}
const enter = (sandbox, ...args) => spawnSync(sandbox.launcher, args, { encoding: 'utf8' });

// protects: a reproduction that installs other bytes than the release's artifact, or a sandbox that does not start
test('#945 a sandbox at a fixture release installs its artifact into a fresh product and passes its system smoke', () => {
  const log = lines();
  const sandbox = reproduce({ tag: TAG, dir: path.join(dir, 'bare'), source: SOURCE, gh, log });
  assert.equal(sandbox.ok, true, log.said.join('\n'));
  assert.equal(log.said[0], `reproduce: ${TAG} of ${SOURCE} at ${git(SYSTEM, 'rev-parse', `${TAG}^{commit}`).slice(0, 12)}, artifact sha256:${BUILT.digest}, in ${sandbox.dir}`);
  assert.ok(log.said.includes("the sandbox's own, not the snapshot's: RT_APP_DIR=. RT_QA_DIR=none RT_FLAG_REGISTRY=none"), log.said.join('\n'));
  assert.match(log.said.join('\n'), /\nsystem smoke: ok, \d+ checks\nsandbox: .*\nenter: .*\/enter {3}\(env -i HOME=/);
  assert.equal(fs.readFileSync(path.join(sandbox.product, SYSTEM_FOLDER, 'VERSION'), 'utf8').trim(), VERSION);
  assert.match(fs.readFileSync(path.join(sandbox.product, COPY_FILE), 'utf8'), new RegExp(`^source ${SOURCE}\n`));
  assert.deepEqual(fs.readdirSync(sandbox.dir).sort(), ['enter', 'home', 'product', 'tmp']);
  assert.equal(git(sandbox.product, 'rev-parse', '--show-toplevel').trim(), fs.realpathSync(sandbox.product));
});

// protects: a sandbox inheriting the caller's settings, credentials or project, a secret replayed, or the caller's HOME written
test("#945 a snapshot's entries replay at their level over conflicting caller values; secrets are named and unset, the project none", (t) => {
  const callerHome = path.join(dir, 'caller-home');
  const callerLocal = path.join(callerHome, '.config', 'rt-train');
  fs.mkdirSync(callerLocal, { recursive: true });
  fs.writeFileSync(path.join(callerLocal, 'dispatch.env'), 'RT_SONNET_EFFORT=low\nRT_CAR_MAX_CODE_LINES=900\n');
  const watched = fs.mkdtempSync(path.join(dir, 'caller-tmp-'));
  callerHas(t, { HOME: callerHome, TMPDIR: watched, RT_LOCAL_SETTINGS_DIR: callerLocal, RT_TIME_ZONE: 'Europe/Berlin', RT_SONNET_EFFORT: 'low', RT_GCP_PROJECT: 'caller-project', ANTHROPIC_API_KEY: 'caller-key', GH_TOKEN: 'caller-token' });
  const before = tree(callerHome);
  const rows = [
    { variable: 'RT_TIME_ZONE', level: 'env', value: 'UTC' },
    { variable: 'RT_REPO_OWNER', level: 'probe', value: 'snapshot-owner' },
    { variable: 'RT_SONNET_EFFORT', level: 'local', value: 'xhigh' },
    { variable: 'RT_CAR_MAX_CODE_LINES', level: 'project', value: '400' },
    { variable: 'RT_GCP_PROJECT', level: 'local', value: 'real-project-945' },
    { variable: 'RT_NOT_A_SETTING_945', level: 'env', value: 'x' },
    { variable: 'ANTHROPIC_API_KEY', level: 'local', value: null, secret_set: true },
    { variable: 'GH_TOKEN', level: 'none', value: null, secret_set: false },
  ].map((r) => ({ digest: 'abcdef0123456789', key: r.variable, source: 'environment', recorded_at: '2026-11-11T00:00:00Z', ...r }));
  const snapshot = path.join(dir, 'snapshot.jsonl');
  fs.writeFileSync(snapshot, rows.map((r) => JSON.stringify(r)).join('\n'));
  const log = lines();

  const sandbox = reproduce({ tag: TAG, snapshot, dir: path.join(dir, 'replayed'), source: SOURCE, gh, log });
  assert.equal(sandbox.ok, true, log.said.join('\n'));
  assert.ok(log.said.includes('secrets left unset: ANTHROPIC_API_KEY'), log.said.join('\n'));
  assert.ok(log.said.includes('left out: RT_GCP_PROJECT: none in every sandbox') && log.said.includes('left out: RT_NOT_A_SETTING_945: not a setting of this release'), log.said.join('\n'));
  const shown = enter(sandbox, process.execPath, `${SYSTEM_FOLDER}/lib/settings.mjs`, '--show');
  assert.equal(shown.status, 0, shown.stderr);
  for (const want of [/^RT_TIME_ZONE +UTC \(env\)/m, /^RT_REPO_OWNER +snapshot-owner \(env\)/m, /^RT_SONNET_EFFORT +xhigh \(local\)/m, /^RT_CAR_MAX_CODE_LINES +400 \(project\)/m, /^RT_GCP_PROJECT +none \(env\)/m, /^ANTHROPIC_API_KEY +\(not set\)/m]) assert.match(shown.stdout, want);
  const env = enter(sandbox, '/usr/bin/env').stdout;
  assert.match(env, new RegExp(`^HOME=${sandbox.home}$`, 'm'));
  assert.doesNotMatch(env, /caller|^GH_TOKEN=|^ANTHROPIC_API_KEY=|^RT_LOCAL_SETTINGS_DIR=|^RT_TEST_/m);
  assert.deepEqual(tree(callerHome), before);
  assert.deepEqual(fs.readdirSync(watched), []);
});

// protects: a snapshot of two runs replayed as one, a sandbox laid over a folder that holds something, a secret's value replayed, or one that writes outside it
test('#945 two digests, an unreadable snapshot and a folder not empty are refused unwritten; a secret given a value stays unset, a path outside is left out', () => {
  const two = path.join(dir, 'two.json');
  fs.writeFileSync(two, JSON.stringify([{ digest: 'a', variable: 'RT_TIME_ZONE', level: 'env', value: 'UTC' }, { digest: 'b', variable: 'RT_TIME_ZONE', level: 'env', value: 'UTC' }]));
  assert.throws(() => readSnapshot(two), (e) => e instanceof Refused && /holds 2 settings digests \(a, b\)/.test(e.message));
  fs.writeFileSync(path.join(dir, 'bad.json'), '[{');
  assert.throws(() => readSnapshot(path.join(dir, 'bad.json')), Refused);
  const full = path.join(dir, 'full');
  fs.mkdirSync(full);
  fs.writeFileSync(path.join(full, 'kept'), 'x');
  assert.throws(() => reproduce({ tag: TAG, dir: full, source: SOURCE, gh }), (e) => e instanceof Refused && /is not empty/.test(e.message));
  assert.deepEqual(fs.readdirSync(full), ['kept']);
  assert.throws(() => reproduce({ tag: 'main', dir: path.join(dir, 'never'), source: SOURCE, gh }), Refused);
  assert.equal(fs.existsSync(path.join(dir, 'never')), false);
  const rows = [
    { variable: 'RT_TIME_ZONE', level: 'env', value: 'a"b\'c' },
    { variable: 'RT_TIME_ZONE', level: 'system', value: 'UTC' },
    { variable: 'RT_INBOX', level: 'local', value: 'folder:/srv/inbox' },
    { variable: 'RT_CLAUDE_ACCOUNTS', level: 'local', value: 'main=/home/someone/.claude' },
    { variable: 'WATCHDOG_NOTIFY_CMD', level: 'local', value: 'curl -d @- ntfy.example' },
    { variable: 'RT_PRODUCTION_URL', level: 'project', value: 'https://example.com/app' },
    { variable: 'RT_INBOX', level: 'project', value: 'folder:~/inbox' },
  ];
  const known = new Set(rows.map((r) => r.variable));
  assert.deepEqual(replayPlan(rows, known), {
    env: {},
    local: {},
    project: { RT_PRODUCTION_URL: 'https://example.com/app', RT_INBOX: 'folder:~/inbox' },
    secrets: ['WATCHDOG_NOTIFY_CMD'],
    left: ['RT_TIME_ZONE: its value does not fit one quoted line', 'RT_INBOX: it names a path outside the sandbox (folder:/srv/inbox)', 'RT_CLAUDE_ACCOUNTS: it names a path outside the sandbox (main=/home/someone/.claude)'],
  });
});

// protects: [1810-dd2865] L5: a snapshot row naming no variable dropped from the replay with no left-out line
test('[1810-dd2865] a snapshot row naming no variable is left out with its line, never taken for a secret', () => {
  const plan = replayPlan([{ variable: null, level: 'local', value: 'x' }, { level: 'project', value: 'y' }, { variable: 'RT_TIME_ZONE', level: 'env', value: 'UTC' }], new Set(['RT_TIME_ZONE']));
  assert.deepEqual([plan.secrets, plan.left, plan.env], [[], ['(no name): the row names no variable', '(no name): the row names no variable'], { RT_TIME_ZONE: 'UTC' }]);
});
