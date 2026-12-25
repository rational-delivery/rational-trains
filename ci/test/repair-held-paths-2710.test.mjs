import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { releasesDir } from '../../lib/system-root.mjs';
import { childEnv } from '../../train/ops/hub.mjs';
import { beginUpgrade, endUpgrade, readUpgrade, setEntry } from '../../train/upgrade-record.mjs';
import { keepRun } from '../../train/update-trial.mjs';
import { copySystem } from './fixtures/product.mjs';
import { endTmux, layTmux } from './fixtures/session-tmux.mjs';

const [N, N1] = ['9.0.0', '9.1.0'];
const BRANCH = `rational-trains/v${N1}`;
const CONF = 'rational-trains.product.conf';
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'held-paths-2710-')));
const laid = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'held-paths-2710-laid-')));
after(() => {
  endTmux(dir);
  fs.rmSync(dir, { recursive: true, force: true });
  if (!process.env.NODE_V8_COVERAGE) fs.rmSync(laid, { recursive: true, force: true });
});
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@example.invalid' });

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const VERSIONS = path.join(laid, 'versions');
const RELEASE = path.join(VERSIONS, N1, 'rational-trains');
copySystem(RELEASE, { tests: false });
write(path.join(RELEASE, 'VERSION'), `${N1}\n`);
write(path.join(RELEASE, '../manifest.json'), '{}');
const TOOL = path.join(RELEASE, 'train/upgrade-session.mjs');

let machines = 0;
/** A machine whose one deployment, shop, stopped with the update's trial kept, its checkout's origin a local repository. */
function machine() {
  const home = path.join(dir, `home-${++machines}`);
  const [origin, primary, at] = ['origin.git', 'product-shop', 'rational-trains-update-shop'].map((n) => path.join(home, n));
  fs.mkdirSync(path.dirname(releasesDir(home)), { recursive: true });
  fs.symlinkSync(VERSIONS, releasesDir(home));
  write(path.join(primary, CONF), 'RT_MIGRATIONS_DIR=db/migrations\n');
  write(path.join(primary, 'src/app.js'), 'export const n = 1;\n');
  write(path.join(primary, 'rational-trains/VERSION'), `${N}\n`);
  write(path.join(primary, '.gitignore'), 'rational-trains.env\n');
  git(home, 'init', '-q', '-b', 'main', primary);
  git(primary, 'add', '-A');
  git(primary, 'commit', '-qm', 'one');
  git(home, 'init', '-q', '--bare', '-b', 'main', origin);
  git(primary, 'remote', 'add', 'origin', origin);
  git(primary, 'push', '-q', '-u', 'origin', 'main');
  write(path.join(primary, 'rational-trains.env'), 'RT_DEPLOYMENT=shop\nRT_GCP_PROJECT=none\n');
  git(primary, 'worktree', 'add', '-q', '--detach', path.join(home, 'dispatcher-shop'));
  git(primary, 'worktree', 'add', '-q', '-b', BRANCH, at);
  write(path.join(at, 'rational-trains/VERSION'), `${N1}\n`);
  git(at, 'add', '-A');
  git(at, 'commit', '-qm', `Rational Trains ${N} → ${N1}`);
  keepRun(at, { pr: '7', url: 'https://example.test/example/shop/pull/7', head: git(at, 'rev-parse', 'HEAD'), checked: false, released: null, local: null, pin: false, back: false });
  write(path.join(home, '.claude/.credentials.json'), '{}');
  write(path.join(home, '.claude.json'), JSON.stringify({ projects: { [primary]: { hasTrustDialogAccepted: true } } }));
  const { bin, calls } = layTmux(home);
  const entry = {
    state: 'failed', stage: 'checks', from: N, to: N1, by: 'person', waits: null, pr: { number: 7, url: 'https://example.test/example/shop/pull/7' }, why: 'the cloud tests failed',
    command: 'rt upgrade --deployment shop', note: null, log: path.join(stateDir(home, 'shop'), 'upgrade.log'), tail: null, trial: { path: at, branch: BRANCH }, session: null,
  };
  write(entry.log, 'stage: checks\n');
  beginUpgrade(home, { to: N1, by: 'person', queued: { shop: { ...entry, state: 'queued' } }, kept: [] });
  setEntry(home, 'shop', entry);
  endUpgrade(home);
  const env = { ...childEnv(process.env), HOME: home, RT_PRODUCT_ROOT: primary, DISPATCH_TMUX: bin, DISPATCH_START_CHECK_MS: '0' };
  const tool = (...args) => {
    const r = spawnSync(process.execPath, [TOOL, '--deployment', 'shop', ...args], { env, encoding: 'utf8', timeout: 120_000 });
    return { code: r.status, ...JSON.parse(r.stdout.trim().split('\n').at(-1) || '{}'), err: r.stderr };
  };
  return { home, origin, primary, at, tool, entry: () => readUpgrade(home).deployments.shop, started: () => calls().filter((a) => a.includes('new-session')) };
}

const glob = (spec) => new RegExp(`^${spec.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 's');
/** Whether one of the session's refusals covers an edit of `file`: any refusal wins over what is allowed. */
const closed = ({ permissions: { deny } }, file) => deny.some((rule) => {
  const spec = /^Edit\(\/(.*)\)$/s.exec(rule)?.[1];
  return spec !== undefined && glob(spec).test(file);
});

// protects: [2710-99a06e] a repair session editing a path its owner closed since the checkout was last pulled (process)
test("[2710-99a06e] a path added to the owner's held paths on origin/main, not yet in the primary checkout, is closed to the repair session", () => {
  const m = machine();
  const other = path.join(m.home, 'elsewhere');
  git(m.home, 'clone', '-q', m.origin, other);
  fs.appendFileSync(path.join(other, CONF), 'RT_TRIPWIRE_PATHS=secret/**\n');
  git(other, 'commit', '-qam', 'the owner closes secret/');
  git(other, 'push', '-q', 'origin', 'main');
  assert.doesNotMatch(fs.readFileSync(path.join(m.primary, CONF), 'utf8'), /secret/, 'the primary checkout is behind');

  const r = m.tool();
  assert.equal(r.code, 0, JSON.stringify(r));
  const [args] = m.started();
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  assert.equal(closed(settings, path.join(m.at, 'src/app.js')), false, 'the product\'s own code stays open to the repair');
  assert.equal(closed(settings, path.join(m.at, 'secret/key.txt')), true, settings.permissions.deny.join('\n'));
});

// protects: [2710-99a06e] a repair session started while nobody can say which paths the owner holds on main (process)
test('[2710-99a06e] with origin/main unreadable no repair session is offered, and the instruction stands', () => {
  const m = machine();
  fs.renameSync(m.origin, `${m.origin}.away`);
  const offered = m.tool('--check');
  assert.equal(offered.ok, false, `offered: ${JSON.stringify(offered)}`);
  const r = m.tool();
  assert.deepEqual([r.code, r.ok, m.started()], [1, false, []], JSON.stringify(r));
  assert.deepEqual([m.entry().state, m.entry().command, m.entry().session], ['failed', 'rt upgrade --deployment shop', null]);
});
