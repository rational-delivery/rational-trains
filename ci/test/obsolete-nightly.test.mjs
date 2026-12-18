import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { markObsolete, obsoleteOf } from '../../lib/deployment-obsolete.mjs';
import { stateDir } from '../../lib/files.mjs';
import { TEST_REAL_HOME } from '../../lib/settings.mjs';
import { nightOf } from '../../lib/test-executor/schedule.mjs';
import { runner } from '../../train/command-result.mjs';
import { watchdogPlaces } from '../../train/machine.mjs';
import { main as uninstall } from '../../train/uninstall.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-obsolete-nightly-2525-')));
const MARK = { to: 'the studio mac', now: new Date('2026-12-13T09:30:00Z'), by: 'andy@laptop' };
let homes = 0;
const fresh = (/** @type {string} */ name) => {
  const home = path.join(dir, `${name}-${(homes += 1)}`);
  fs.mkdirSync(home, { recursive: true });
  return home;
};

/** The night for deployment `shop` under a stand-in home, every command it would run recorded and stopped at the first. @param {string} home */
function night(home) {
  /** @type {string[][]} */
  const calls = [];
  /** @type {string[]} */
  const said = [];
  const exec = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    calls.push([cmd, ...args]);
    throw new Error('the night ran');
  };
  const settings = /** @type {any} */ ({ get: (/** @type {string} */ k) => (k === 'deployment' ? 'shop' : undefined) });
  const go = () => nightOf('night', { settings, env: { HOME: home }, root: home, exec: /** @type {any} */ (exec), say: (l) => said.push(l) });
  return { calls, said, go };
}

// protects: [2525] a deployment that moved away still fetching, testing and collecting its journal every night here
test('#2525 a nightly run of an obsolete deployment is skipped with its one line, and runs as before otherwise', () => {
  const home = fresh('night');
  const live = night(home);
  assert.throws(live.go, /the night ran/, 'no mark: the night runs');
  assert.deepEqual(live.calls[0]?.slice(0, 5), ['git', '-C', home, 'remote', 'get-url'], 'as before: its first command is the fetch check');

  markObsolete(stateDir(home, 'other'), MARK);
  const beside = night(home);
  assert.throws(beside.go, /the night ran/, "another deployment's mark leaves this one's night running");

  markObsolete(stateDir(home, 'shop'), MARK);
  const moved = night(home);
  assert.equal(moved.go(), 0);
  assert.deepEqual(moved.calls, [], 'no command run: no fetch, no test run, no journal collection');
  assert.equal(moved.said.length, 1, moved.said.join('\n'));
  assert.match(moved.said[0], /^nightly test runs: skipped, this deployment is obsolete: it moved to the studio mac on 2026-12-13 \(marked by andy@laptop\)/);
});

const git = (/** @type {string} */ cwd, /** @type {string[]} */ args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'ignore' });

/** A product deployed here as `shop`, its dispatcher's worktree a real worktree of it holding a copy of the system's readers. */
function product() {
  const home = fresh('product');
  const root = path.join(home, 'example-product');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'rational-trains.env'), 'RT_DEPLOYMENT=shop\n');
  fs.writeFileSync(path.join(root, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_PRODUCT_LABEL=example-product\n');
  fs.writeFileSync(path.join(root, '.gitignore'), 'rational-trains.env\n');
  for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-qm', 'product']]) git(root, args);
  const wt = path.join(home, 'dispatcher-shop');
  git(root, ['worktree', 'add', '-q', '--detach', wt]);
  const copy = (/** @type {string} */ rel, /** @type {string} */ text) => {
    fs.mkdirSync(path.dirname(path.join(wt, 'rational-trains', rel)), { recursive: true });
    fs.writeFileSync(path.join(wt, 'rational-trains', rel), text);
  };
  const watchdog = path.join(watchdogPlaces({ home, deployment: 'shop' }).dir, 'watchdog.mjs');
  fs.mkdirSync(path.dirname(watchdog), { recursive: true });
  fs.writeFileSync(watchdog, "export const OBSOLETE_FILE = 'obsolete.json';\n");
  const tab = { text: '' };
  const none = { status: 1, stdout: '', stderr: 'not stood in', error: null };
  /** @type {any} */
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o = {}) => {
    if (cmd !== 'crontab') return ['tmux', 'gh', 'systemctl', 'launchctl'].includes(cmd) ? none : runner(cmd, args, o);
    if (args[0] !== '-l') tab.text = String(o?.input ?? '');
    return { status: 0, stdout: args[0] === '-l' ? tab.text : '', stderr: '', error: null };
  };
  const env = { PATH: process.env.PATH, HOME: home, [TEST_REAL_HOME]: home, DISPATCH_CRONTAB: 'crontab', DISPATCH_WORKTREE: wt, RT_CLAUDE_ACCOUNTS: 'main=~/.claude', TMUX_TMPDIR: path.join(home, 'tmux') };
  /** @type {string[]} */
  const said = [];
  return { home, root, wt, tab, copy, said, go: (/** @type {string[]} */ argv) => uninstall(['--root', root, ...argv], { env, home, run, say: (l) => said.push(l) }) };
}

// protects: [2525] a marking that promises the nightly runs, tick or update skip a deployment whose installed copy cannot read the mark
test('#2525 marking a deployment obsolete names every scheduled thing that skips it, and says when the installed copy predates the mark', { skip: os.platform() === 'darwin' && 'a crontab stand-in' }, () => {
  const p = product();
  p.copy('train/dispatch.mjs', "import { exitIfObsolete } from '../lib/deployment-obsolete.mjs';\n");
  p.copy('train/update.mjs', 'export const update = () => 0;\n');
  p.copy('lib/test-executor/schedule.mjs', "import { obsoleteOf } from '../deployment-obsolete.mjs';\n");
  const launcher = path.join(p.root, 'rational-trains', 'lib', 'test-executor', 'schedule.mjs');
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.writeFileSync(launcher, 'export const runNight = () => 0;\n');
  p.tab.text = `0 3 * * * PATH=/usr/bin RT_DEPLOYMENT=shop /usr/bin/node '${launcher}' --run night >> /tmp/n.log 2>&1  # #2237 nightly runs, deployment shop\n`;
  assert.equal(p.go(['--obsolete', 'the studio mac', '--dry-run']), 0, p.said.join('\n'));
  assert.match(p.said[0], /^uninstall: would mark shop obsolete, .*: the hub greys it, its tick, watchdog, update and this machine's nightly test runs skip it/);
  const old = p.said.filter((l) => l.includes('predates the mark'));
  assert.equal(old.length, 1, p.said.join('\n'));
  assert.ok(old[0].includes(`predates the mark for its update (${path.join(p.wt, 'rational-trains', 'train', 'update.mjs')}), nightly test runs (${launcher}): these still run; update it first`), `${old[0]}\nthe launcher the crontab line calls is judged, never the dispatcher's own copy`);
  assert.doesNotMatch(old[0], /tick|watchdog/, 'the readers that hold the mark are not named');
  assert.equal(obsoleteOf(stateDir(p.home, 'shop')), null, 'a dry run writes nothing');

  p.said.length = 0;
  p.tab.text = '';
  p.copy('train/update.mjs', "import { obsoleteOf } from '../lib/deployment-obsolete.mjs';\n");
  p.copy('lib/test-executor/schedule.mjs', 'export const runNight = () => 0;\n');
  assert.equal(p.go(['--obsolete', 'the studio mac']), 0, p.said.join('\n'));
  assert.match(p.said[0], /^uninstall: marked shop obsolete, .*nightly test runs skip it/);
  assert.deepEqual(p.said.filter((l) => l.includes('predates')), [], 'no nightly line in the crontab: an old launcher that nothing runs is not named');
  assert.equal(obsoleteOf(stateDir(p.home, 'shop'))?.to, 'the studio mac');
});
