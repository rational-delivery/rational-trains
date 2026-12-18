import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { markObsolete, OBSOLETE_FILE, obsoleteOf } from '../../lib/deployment-obsolete.mjs';
import { OWN_STATE, stateDir } from '../../lib/files.mjs';
import { machinePath, TEST_REAL_HOME } from '../../lib/settings.mjs';
import { loadSqlite } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { runner } from '../../train/command-result.mjs';
import { tagOf } from '../../train/dispatch-cron.mjs';
import { keyOfLine, reconcile, runPull, targetsOn } from '../../train/journal-pull-schedule.mjs';
import { discover, hubOf, listed, serve } from '../../train/ops/hub.mjs';
import { main as uninstall } from '../../train/uninstall.mjs';
import { update } from '../../train/update.mjs';
import { movedOf, OBSOLETE_FILE as WATCHDOG_FILE, watch } from '../../train/watchdog.mjs';

const ROOT = systemRoot();
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-moved-2420-')));
const KEY = 'example-project.example_dataset';
const MARK = { to: 'the studio mac', now: new Date('2026-12-13T09:30:00Z'), by: 'andy@laptop' };
const SAID = /it moved to the studio mac on 2026-12-13 \(marked by andy@laptop\)/;
let homes = 0;

const fresh = (/** @type {string} */ name) => {
  const home = path.join(dir, `${name}-${(homes += 1)}`);
  fs.mkdirSync(home, { recursive: true });
  return home;
};

/** Every file under a folder with its bytes' hash: what a skipped reader must leave as it was. @param {string} root */
const tree = (root) => Object.fromEntries((fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())).map((e) => {
  const file = path.join(e.parentPath ?? e.path, e.name);
  return [path.relative(root, file), crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')];
}));

/** A journal with one table, its rows counted, and a stand-in pull that adds a row to each target it is given. @param {string} file */
const journal = (file) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new (loadSqlite().DatabaseSync)(file);
  db.exec('CREATE TABLE IF NOT EXISTS rides (car TEXT)');
  db.close();
};
const rows = (/** @type {string} */ file) => {
  const db = new (loadSqlite().DatabaseSync)(file, { readOnly: true });
  try {
    return Number(/** @type {any} */ (db.prepare('SELECT count(*) AS n FROM rides').get()).n);
  } finally {
    db.close();
  }
};
const advancing = async (/** @type {{ file: string }[]} */ targets) => {
  for (const t of targets) {
    const db = new (loadSqlite().DatabaseSync)(t.file);
    db.exec("INSERT INTO rides VALUES ('pulled')");
    db.close();
  }
  return { failed: [] };
};

/** A crontab kept in memory, every other command refused. */
function crontab() {
  const state = { text: '' };
  /** @type {import('../../train/journal-pull-schedule.mjs').Run} */
  const run = (cmd, args, o) => {
    if (cmd !== 'crontab') return assert.fail(`not stood in: ${cmd} ${args.join(' ')}`);
    if (args[0] !== '-l') state.text = String(o?.input ?? '');
    return { status: 0, stdout: args[0] === '-l' ? state.text : '', stderr: '', error: null };
  };
  return { state, run, m: { home: '', platform: /** @type {'linux'} */ ('linux'), run, crontab: 'crontab', dry: false } };
}

/** @param {string} home @param {string | null} deployment */
const record = (home, deployment) => ({ dir: stateDir(home, deployment), own: { dataset: KEY, repo: `example-owner/${deployment ?? 'first'}`, first: deployment == null, source: `${KEY} example-owner/${deployment ?? 'first'}`, script: path.join(ROOT, 'train', 'journal-pull-schedule.mjs'), node: process.execPath } });

/** @param {string} home @param {string | null} deployment */
const targetOf = (home, deployment) => ({ file: path.join(stateDir(home, deployment), 'journal.db'), repo: `example-owner/${deployment ?? 'first'}`, first: deployment == null, source: KEY });

test('[2420-72fa8e] the shared pull leaves an obsolete journal as it was, as the invoking deployment and as a discovered target, while the live journals advance', async () => {
  const home = fresh('pull');
  const x = crontab();
  x.m.home = home;
  for (const d of [null, 'rd', 'moved']) {
    reconcile(record(home, d), x.m);
    journal(targetOf(home, d).file);
  }
  markObsolete(stateDir(home, 'moved'), MARK);
  assert.deepEqual(targetsOn(home, KEY).map((t) => t.repo), ['example-owner/first', 'example-owner/rd'], 'a marked record is read as gone');
  const backup = tree(stateDir(home, 'moved'));
  const said = [];
  /** @type {string[][]} */
  const pulled = [];
  const pullImpl = async (/** @type {any[]} */ targets) => (pulled.push(targets.map((t) => t.repo)), advancing(targets));

  assert.equal(await runPull({ home, key: KEY, own: targetOf(home, null), log: (l) => said.push(l), token: () => 't', pullImpl }), 0);
  assert.deepEqual(pulled.at(-1), ['example-owner/first', 'example-owner/rd'], 'the obsolete deployment is no discovered target');
  assert.equal(await runPull({ home, key: KEY, own: targetOf(home, 'moved'), log: (l) => said.push(l), token: () => 't', pullImpl }), 0);
  assert.deepEqual(pulled.at(-1), ['example-owner/first', 'example-owner/rd'], 'nor the invoking target when it is obsolete');
  assert.deepEqual([rows(targetOf(home, null).file), rows(targetOf(home, 'rd').file)], [2, 2], 'the live journals advanced twice');
  assert.deepEqual(tree(stateDir(home, 'moved')), backup, 'the backup journal and its folder are as they were');
  assert.equal(rows(targetOf(home, 'moved').file), 0);

  const alone = fresh('pull-alone');
  journal(targetOf(alone, 'moved').file);
  markObsolete(stateDir(alone, 'moved'), MARK);
  let asked = false;
  assert.equal(await runPull({ home: alone, key: KEY, own: targetOf(alone, 'moved'), log: (l) => said.push(l), token: () => 't', pullImpl: async () => ((asked = true), { failed: [] }) }), 0);
  assert.equal(asked, false, 'no pull at all when every target is obsolete');
  assert.match(String(said.at(-1)), /^SKIP .* every deployment here on example-project\.example_dataset is obsolete/);
});

// Every executable the ticks could reach records its call and fails.
const TOOL = String.raw`#!${process.execPath}
require('node:fs').appendFileSync(process.env.OBSOLETE_2420_CALLS, require('node:path').basename(process.argv[1]) + ' ' + process.argv.slice(2).join(' ') + '\n');
process.exit(1);
`;

/** A temporary home whose stand-ins lead its PATH, the deployment `shop`'s state folder with a stale heartbeat. */
function machine() {
  const home = fresh('machine');
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  for (const name of ['git', 'flock', 'crontab', 'gh', 'tmux', 'ps', 'claude', 'signal', 'gate', 'notify']) fs.writeFileSync(path.join(bin, name), TOOL, { mode: 0o755 });
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  const state = stateDir(home, 'shop');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'heartbeat-12.json'), JSON.stringify({ at: '2026-12-13T08:00:00Z', train: 12, line: 'car #5 in review', inProgress: [{ car: 5 }], repo: 'example-owner/example-repo' }));
  const calls = `${home}.calls.txt`;
  fs.writeFileSync(calls, '');
  const env = {
    ...NAMES_ENV, PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: home, [TEST_REAL_HOME]: home, RT_DEPLOYMENT: 'shop', RT_GCP_PROJECT: 'none', OBSOLETE_2420_CALLS: calls,
    DISPATCH_STATE_DIR: path.join(home, 'dispatch-files'), DISPATCH_LOG: path.join(home, 'dispatcher.log'), DISPATCH_CHECKOUT: home, DISPATCH_WORKTREE: path.join(home, 'absent-dispatcher'),
    DISPATCH_CRONTAB: path.join(bin, 'crontab'), DISPATCH_GH: path.join(bin, 'gh'), DISPATCH_TMUX: path.join(bin, 'tmux'), DISPATCH_PS: path.join(bin, 'ps'), DISPATCH_GIT: path.join(bin, 'git'),
    DISPATCH_SIGNAL: path.join(bin, 'signal'), DISPATCH_GATE: path.join(bin, 'gate'), DISPATCH_CLAUDE: path.join(bin, 'claude'), WATCHDOG_NOTIFY_CMD: path.join(bin, 'notify'),
  };
  return { home, state, env, calls: () => fs.readFileSync(calls, 'utf8'), mark: () => markObsolete(state, MARK) };
}

/** @param {ReturnType<typeof spawnSync>} r */
const linesOf = (r) => String(r.stdout).split('\n').filter(Boolean);
/** The calls past the settings loader's own read of its checkout. @param {string} calls */
const past = (calls) => calls.split('\n').filter((l) => l && l !== 'git rev-parse --show-toplevel');

// protects: [2420-b2c446] the scheduled tick of a deployment that moved taking the lock, fetching or activating its release here
test('[2420-2afd53] the scheduled shell tick of an obsolete deployment says why in one line and takes no lock, fetch or activation', () => {
  const x = machine();
  x.mark();
  const before = tree(x.home);
  const r = spawnSync('bash', [path.join(ROOT, 'train', 'dispatch.sh'), '--tick'], { env: x.env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, String(r.stderr));
  assert.equal(linesOf(r).length, 1);
  assert.match(linesOf(r)[0], /\| tick: skipped, this deployment is obsolete: /);
  assert.match(linesOf(r)[0], SAID);
  assert.deepEqual(past(x.calls()), [], 'no git fetch, flock or any other stand-in was run');
  const after = tree(x.home);
  assert.deepEqual(Object.keys(after).filter((f) => !(f in before)), ['dispatcher.log'], 'only its one log line is written, no lock');
  assert.deepEqual(Object.fromEntries(Object.entries(after).filter(([f]) => f in before)), before);

  // protects: [2420-293caa] the shell tick of an unmarked deployment reaching its git as before
  const y = machine();
  const control = spawnSync('bash', [path.join(ROOT, 'train', 'dispatch.sh'), '--tick'], { env: y.env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(control.status, 1);
  assert.match(y.calls(), /^git -C \S+ rev-parse --path-format=absolute --git-common-dir$/m, 'without the mark the tick goes on to its worktree');
});

// protects: [2420-b2c446] the direct Node tick of a deployment that moved starting watchers, ingesting or writing its snapshot here
test('[2420-2afd53] the direct Node tick of an obsolete deployment says why in one line and ingests, records and writes nothing', () => {
  const x = machine();
  x.mark();
  const before = tree(x.home);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'train', 'dispatch.mjs'), '--tick'], { env: x.env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, String(r.stderr));
  assert.deepEqual(linesOf(r).length, 1);
  assert.match(linesOf(r)[0], /^tick: skipped, this deployment is obsolete: /);
  assert.match(linesOf(r)[0], SAID);
  assert.deepEqual(past(x.calls()), []);
  assert.deepEqual(tree(x.home), before, 'no snapshot, journal row, inbox or lock written');

  // protects: [2420-293caa] an unmarked deployment's Node tick reaching its signal as before
  const y = machine();
  const control = spawnSync(process.execPath, [path.join(ROOT, 'train', 'dispatch.mjs'), '--tick'], { env: y.env, encoding: 'utf8', timeout: 120_000 });
  assert.doesNotMatch(String(control.stdout), /tick: skipped/);
  assert.match(y.calls(), /^signal /m, 'without the mark the tick reads its signal');
});

// protects: [2420-b2c446] the installed watchdog pushing a silent conductor of a deployment that lives elsewhere now
test('[2420-d173eb] the installed watchdog reads the mark with no source checkout: one line, no push, no comment, its heartbeat untouched', () => {
  const x = machine();
  const copy = path.join(x.home, '.local', 'lib', 'rt-train', 'shop');
  fs.mkdirSync(path.join(copy, 'watch'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'train', 'watchdog.mjs'), path.join(copy, 'watchdog.mjs'));
  fs.copyFileSync(path.join(ROOT, 'train', 'watch', 'schedule-line.mjs'), path.join(copy, 'watch', 'schedule-line.mjs'));
  assert.equal(fs.existsSync(path.join(copy, '..', 'lib', 'files.mjs')), false, 'no checkout beside the copy');
  const control = spawnSync(process.execPath, [path.join(copy, 'watchdog.mjs')], { env: x.env, encoding: 'utf8', cwd: x.home, timeout: 60_000 });
  assert.match(x.calls(), /^notify /m, 'unmarked, the copy pushes the silence');
  assert.match(String(control.stdout), /^== #12/m);

  const y = machine();
  fs.cpSync(copy, path.join(y.home, '.local', 'lib', 'rt-train', 'shop'), { recursive: true });
  y.mark();
  const before = tree(y.state);
  const r = spawnSync(process.execPath, [path.join(y.home, '.local', 'lib', 'rt-train', 'shop', 'watchdog.mjs')], { env: y.env, encoding: 'utf8', cwd: y.home, timeout: 60_000 });
  assert.equal(r.status, 0, String(r.stderr));
  assert.deepEqual(linesOf(r).length, 1);
  assert.match(linesOf(r)[0], /^watchdog: skipped, this deployment is obsolete: it moved to the studio mac on 2026-12-13, /);
  assert.equal(y.calls(), '', 'no push, no comment, no crontab read');
  assert.deepEqual(tree(y.state), before);
});

// protects: [2420-d173eb] the watchdog's own copy of the mark reading other than the readers' module
test('#2420 the watchdog\'s copy of the mark reads every mark as lib/deployment-obsolete.mjs does', () => {
  assert.equal(WATCHDOG_FILE, OBSOLETE_FILE);
  assert.ok(OWN_STATE.test(OBSOLETE_FILE), "--move-state carries the first deployment's mark with its state");
  const folder = fresh('parity');
  const file = path.join(folder, OBSOLETE_FILE);
  assert.deepEqual([movedOf(folder), obsoleteOf(folder)], [null, null]);
  for (const text of ['{"to":"the studio mac","at":"2026-12-13T09:30:00Z","by":"andy"}', '{"to":"  a\\nb  ","at":7}', 'not json', '', '[]', `{"to":"${'x'.repeat(300)}"}`]) {
    fs.writeFileSync(file, text);
    assert.deepEqual(movedOf(folder), obsoleteOf(folder), text);
    assert.ok(obsoleteOf(folder), 'a mark that does not read still marks');
  }
  assert.match(fs.readFileSync(path.join(ROOT, 'train', 'dispatch.sh'), 'utf8'), new RegExp(`"\\$own/${OBSOLETE_FILE.replace('.', '\\.')}"`), 'the shell tick reads the same file');
});

test('[2420-b2c446] the update and the watchdog of an obsolete deployment do nothing and say why in one line', async () => {
  const home = fresh('update');
  const state = stateDir(home, 'shop');
  markObsolete(state, MARK);
  const said = [];
  const refused = () => assert.fail('the update ran a command');
  const code = await update({ root: path.join(home, 'absent-product'), home, deployment: 'shop', env: { HOME: home, DISPATCH_STATE_DIR: path.join(home, 'dispatch-files') }, log: (l) => said.push(l), run: /** @type {any} */ (refused), gh: refused });
  assert.equal(code, 0);
  assert.equal(said.length, 1);
  assert.match(said[0], /^update: skipped, this deployment is obsolete: /);
  assert.match(said[0], SAID);

  fs.writeFileSync(path.join(state, 'heartbeat-12.json'), JSON.stringify({ at: '2026-12-13T08:00:00Z', train: 12, line: 'x', inProgress: [{ car: 5 }] }));
  const pushed = [];
  const notify = (/** @type {any[]} */ ...a) => (pushed.push(a), true);
  assert.deepEqual(watch({ dir: state, deployment: 'shop', now: new Date('2026-12-13T12:00:00Z'), notify, alarm: () => assert.fail('the schedule was read'), clock: null }), []);
  assert.deepEqual(pushed, []);
});

const noSchedule = () => ({ status: 1, stdout: '', stderr: 'no crontab here', error: null });

/** @param {number} port @param {string} at @returns {Promise<{ status: number, body: string }>} */
const get = (port, at) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: at }, (res) => {
    let body = '';
    res.on('data', (d) => (body += d));
    res.on('end', () => resolve({ status: Number(res.statusCode), body }));
  }).on('error', reject);
});

test('[2420-45b1d4] the hub lists an obsolete deployment greyed, "moved, backup", where and when, and starts no server for it', async (t) => {
  const home = fresh('hub');
  const checkout = path.join(home, 'rt-dispatcher-moved');
  fs.mkdirSync(path.join(checkout, 'rational-trains', 'train', 'ops'), { recursive: true });
  fs.writeFileSync(path.join(checkout, 'rational-trains', 'train', 'ops', 'server.mjs'), 'process.exit(1);\n');
  fs.writeFileSync(path.join(checkout, 'rational-trains', 'train', 'ops', 'index.html'), "<script>fetch('view.json')</script>");
  const schedule = `4-59/20 * * * * '${checkout}/rational-trains/train/dispatch.sh' --tick >> /dev/null 2>&1  ${tagOf('moved')}\n`;
  /** @type {any} */
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (cmd === 'crontab' ? { status: 0, stdout: schedule, stderr: '', error: null } : cmd === 'git' && args.includes('--show-toplevel') ? { status: 0, stdout: `${checkout}\n`, stderr: '', error: null } : noSchedule());
  const env = { DISPATCH_CRONTAB: 'crontab' };
  const folder = stateDir(home, 'moved');
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(path.dirname(machinePath(home, 'dispatch-moved.env')), { recursive: true });
  fs.writeFileSync(machinePath(home, 'dispatch-moved.env'), '');

  // protects: [2420-293caa] an unmarked deployment listing ready, as before
  const [unmarked] = discover({ home, env, run }).projects;
  assert.equal(listed(unmarked, folder).state, 'ready');

  markObsolete(folder, MARK);
  const p = listed(unmarked, folder);
  assert.deepEqual([p.state, p.server], ['obsolete', null]);
  assert.match(String(p.why), /^Moved, backup: /);
  assert.match(String(p.why), SAID);

  const hub = hubOf({ home, env, run, asked: [listed(unmarked)] });
  const up = await serve(hub, 0);
  assert.ok('server' in up);
  t.after(() => up.server.close());
  const list = JSON.parse((await get(up.port, '/deployments.json')).body).deployments;
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].id, list[0].state, list[0].url], ['moved', 'obsolete', null], 'no link: the page greys a row with none');
  assert.match(list[0].why, SAID);
  const opened = await get(up.port, '/d/moved/');
  assert.equal(opened.status, 404);
  assert.match(opened.body, /Moved, backup/);
  assert.equal(hub.kids.size, 0, 'no Factory Center started for it');
  assert.match(fs.readFileSync(path.join(ROOT, 'train', 'ops', 'hub.html'), 'utf8'), /d\.url \? `a class="row" href="\$\{esc\(d\.url\)\}"` : 'div class="row off"'/, 'a row with no link is the greyed one');
});

/** A product checkout deployed here as `shop`, its pull of the dataset recorded and scheduled. */
function product() {
  const home = fresh('product');
  const root = path.join(home, 'example-product');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'rational-trains.env'), 'RT_DEPLOYMENT=shop\n');
  fs.writeFileSync(path.join(root, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_PRODUCT_LABEL=example-product\n');
  fs.writeFileSync(path.join(root, '.gitignore'), 'rational-trains.env\n');
  for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-qm', 'product']]) execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, stdio: 'ignore' });
  const x = crontab();
  x.m.home = home;
  reconcile(record(home, 'shop'), x.m);
  journal(targetOf(home, 'shop').file);
  fs.writeFileSync(path.join(stateDir(home, 'shop'), 'heartbeat-12.json'), '{}');
  const said = [];
  const none = { status: 1, stdout: '', stderr: 'not stood in', error: null };
  /** @type {any} */
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o = {}) => (cmd === 'crontab' ? x.run(cmd, args, o) : ['tmux', 'gh', 'systemctl', 'launchctl'].includes(cmd) ? none : runner(cmd, args, o));
  const env = { PATH: process.env.PATH, HOME: home, [TEST_REAL_HOME]: home, DISPATCH_CRONTAB: 'crontab', RT_CLAUDE_ACCOUNTS: 'main=~/.claude', TMUX_TMPDIR: path.join(home, 'tmux') };
  return { home, root, x, said, go: (/** @type {string[]} */ argv) => uninstall(['--root', root, ...argv], { env, home, run, say: (l) => said.push(l) }) };
}

test('[2420-5c9631] the uninstall offers the obsolete mark in place of removing the state, and --obsolete keeps the state as the backup', { skip: os.platform() === 'darwin' && 'a crontab stand-in' }, () => {
  const p = product();
  assert.equal(p.go(['--dry-run']), 0, p.said.join('\n'));
  assert.ok(p.said.some((l) => /moved to another machine\? In place of this removal, --obsolete <where it moved> keeps its state here as the backup/.test(l)), p.said.join('\n'));

  p.said.length = 0;
  const kept = tree(stateDir(p.home, 'shop'));
  assert.equal(p.go(['--obsolete', 'the studio mac', '--dry-run']), 0, p.said.join('\n'));
  assert.deepEqual([obsoleteOf(stateDir(p.home, 'shop')), tree(stateDir(p.home, 'shop'))], [null, kept], 'a dry run writes nothing');

  p.said.length = 0;
  assert.equal(p.go(['--obsolete', 'the studio mac']), 0, p.said.join('\n'));
  assert.match(p.said[0], /^uninstall: marked shop obsolete, moved to the studio mac \(/);
  assert.equal(obsoleteOf(stateDir(p.home, 'shop'))?.to, 'the studio mac');
  for (const name of ['journal.db', 'heartbeat-12.json']) assert.ok(name in tree(stateDir(p.home, 'shop')), `${name} kept`);
  assert.equal(fs.existsSync(path.join(p.root, 'rational-trains.env')), true, "the deployment's settings kept");
  assert.equal(p.go(['--obsolete', 'elsewhere']), 0);
  assert.match(String(p.said.at(-1)), /is marked obsolete already: it moved to the studio mac/);
});

// protects: [2420-72fa8e] the dataset's schedule left running a pull for a backup alone, or taken from the live deployment beside it
test('#2420 marking the last deployment of a dataset obsolete removes its schedule; with a live one beside it the entry is handed over', { skip: os.platform() === 'darwin' && 'a crontab stand-in' }, () => {
  const p = product();
  assert.deepEqual(p.x.state.text.split('\n').filter(Boolean).map(keyOfLine), [KEY]);
  assert.equal(p.go(['--obsolete', 'the studio mac']), 0, p.said.join('\n'));
  assert.equal(p.x.state.text, '', 'no deployment here pulls the dataset: its line is gone');

  const q = product();
  const theirs = path.join(dir, 'rd-copy', 'train', 'journal-pull-schedule.mjs');
  reconcile({ ...record(q.home, 'rd'), own: { ...record(q.home, 'rd').own, script: theirs } }, q.x.m);
  reconcile(record(q.home, 'shop'), q.x.m);
  assert.equal(q.x.state.text.includes(theirs), false, "shop's copy ran it before the mark");
  assert.equal(q.go(['--obsolete', 'the studio mac']), 0, q.said.join('\n'));
  const left = q.x.state.text.split('\n').filter(Boolean);
  assert.deepEqual([left.length, keyOfLine(left[0]), left[0].includes(theirs)], [1, KEY, true], "rd's copy runs the dataset's one pull now");
});
