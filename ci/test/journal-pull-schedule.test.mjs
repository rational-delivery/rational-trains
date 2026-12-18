import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { holdLock, recordInstall, stateDir } from '../../lib/files.mjs';
import { agentFile } from '../../lib/launchd.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { MIGRATIONS } from '../../lib/update-migrations.mjs';
import { cronLine, keyOfLine, labelFor, main, RECORD, reconcile, recordIn, removePull, runPull, scheduleVerdict, shellWords, targetsOn } from '../../train/journal-pull-schedule.mjs';
import { MACHINE } from '../../train/update-migrate.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1340-')));
const KEY = 'example-project.example_dataset';
const OTHER = 'example-project.other_dataset';
const SCRIPT = path.join(systemRoot(), 'train', 'journal-pull-schedule.mjs');
let homes = 0;

const done = (stdout = '', status = 0, stderr = '') => ({ status, stdout, stderr, error: null });

/** @param {{ crontab: string | null, writes: number }} state @param {string[]} args @param {string | undefined} input */
function crontabStandIn(state, args, input) {
  if (args[0] === '-l') return state.crontab == null ? done('', 1, 'no crontab for tester') : done(state.crontab);
  state.writes += 1;
  state.crontab = String(input ?? '');
  return done();
}

/** @param {Set<string>} loaded @param {string[]} args */
function launchctlStandIn(loaded, args) {
  const label = path.basename(String(args.at(-1))).replace(/\.plist$/, '');
  if (args[0] === 'print') return loaded.has(label) ? done('state = waiting\n') : done('', 113, 'Could not find service');
  if (args[0] === 'bootout') return loaded.delete(label) ? done() : done('', 113, 'Could not find service');
  if (args[0] === 'bootstrap') loaded.add(label);
  return done();
}

/** A temporary home, its crontab and launchd stood in: nothing of this machine's is read or written. */
function machine(platform = /** @type {'linux' | 'darwin'} */ ('linux')) {
  const home = path.join(dir, `home-${(homes += 1)}`);
  fs.mkdirSync(home, { recursive: true });
  const state = { crontab: /** @type {string | null} */ (null), writes: 0, loaded: new Set() };
  /** @type {import('../../train/journal-pull-schedule.mjs').Run} */
  const run = (cmd, args, o) => {
    if (cmd === 'crontab') return crontabStandIn(state, args, o?.input);
    if (cmd === 'launchctl') return launchctlStandIn(state.loaded, args);
    return assert.fail(`not stood in: ${cmd} ${args.join(' ')}`);
  };
  return { home, platform, run, state, m: { home, platform, run, crontab: 'crontab', dry: false } };
}

/** @param {string} home @param {string | null} deployment @param {string} [key] @param {string} [script] */
const me = (home, deployment, key = KEY, script = SCRIPT) => ({ dir: stateDir(home, deployment), own: { dataset: key, repo: `example-owner/${deployment ?? 'first'}`, first: deployment == null, source: `${key} example-owner/${deployment ?? 'first'}`, script, node: process.execPath } });

/** @param {ReturnType<typeof machine>} x */
const lines = (x) => (x.state.crontab ?? '').split('\n').filter(Boolean);

// protects: two pulls of one dataset on one machine, each reading BigQuery whole, or a second install adding a second line
test('#1340 Linux: two deployments on one dataset share one crontab line, twice is once, another dataset has its own', () => {
  const x = machine();
  x.state.crontab = '0 3 * * * /usr/bin/true  # a line of the person\'s own\n';
  reconcile(me(x.home, null), x.m);
  reconcile(me(x.home, 'rd'), x.m);
  assert.deepEqual(lines(x).map(keyOfLine), [null, KEY], 'one line for the dataset, the person\'s own kept');
  assert.equal(lines(x)[1], cronLine(x.home, { key: KEY, script: SCRIPT, node: process.execPath, every: 5 }));
  assert.match(lines(x)[1], /^\*\/5 \* \* \* \* PATH=\S+ \S+ \S+journal-pull-schedule\.mjs --run example-project\.example_dataset >> /);
  const writes = x.state.writes;
  assert.deepEqual(reconcile(me(x.home, 'rd'), x.m), [`the pull of ${KEY}: the crontab line is already there`]);
  assert.equal(x.state.writes, writes, 'a second install writes nothing');
  assert.deepEqual(targetsOn(x.home, KEY).map((t) => [t.repo, t.first]), [['example-owner/first', true], ['example-owner/rd', false]]);

  reconcile(me(x.home, 'other', OTHER), x.m);
  assert.deepEqual(lines(x).map(keyOfLine), [null, KEY, OTHER]);
});

// protects: an uninstalled or local deployment still pulled every 5 minutes, or the last one's line left behind
test('#1340 Linux: the line goes with its dataset\'s last deployment; an uninstalled one counts as gone; a local journal takes none', () => {
  const x = machine();
  reconcile(me(x.home, null), x.m);
  reconcile(me(x.home, 'rd'), x.m);
  reconcile({ dir: stateDir(x.home, null), own: null }, x.m);
  assert.deepEqual(lines(x).map(keyOfLine), [KEY], 'rd still pulls it');
  assert.equal(recordIn(stateDir(x.home, null)), null);
  recordInstall(x.home, 'rd', { repo: 'example-owner/rd' });
  fs.writeFileSync(path.join(stateDir(x.home, 'rd'), 'install.json'), JSON.stringify({ id: 'abcdef01', repo: 'example-owner/rd', at: 'x', removed: '2026-11-20T00:00:00Z' }));
  assert.deepEqual(targetsOn(x.home, KEY), [], 'an uninstalled deployment is pulled no more');
  reconcile(me(x.home, 'other', OTHER), x.m);
  assert.deepEqual(lines(x).map(keyOfLine), [OTHER], 'a dataset no live deployment pulls loses its line at the next install');
});

// protects: the pull of the deployments left on a dataset running the removed one's copy, which goes with it
test('#1340 a removal hands the dataset\'s entry to another live deployment\'s copy; the uninstall\'s step does the same', () => {
  const x = machine();
  const theirs = path.join(dir, 'rd-copy', 'train', 'journal-pull-schedule.mjs');
  reconcile(me(x.home, 'rd', KEY, theirs), x.m);
  reconcile(me(x.home, null), x.m);
  assert.ok(lines(x)[0].includes(SCRIPT), 'the last install runs its own copy');
  reconcile({ dir: stateDir(x.home, null), own: null }, x.m);
  assert.deepEqual([lines(x).length, lines(x)[0].includes(theirs)], [1, true], "rd's copy runs it now");
  reconcile(me(x.home, null), x.m);
  assert.ok(removePull({ home: x.home, deployment: null, run: x.run, platform: 'linux' }).some((l) => l.includes('added to the crontab')));
  assert.ok(lines(x)[0].includes(theirs));
});

// protects: the macOS install laying a second agent, or none, for one dataset
test('#1340 macOS: one LaunchAgent per dataset, every 5 minutes; twice is once; the last removal unloads it', () => {
  const x = machine('darwin');
  reconcile(me(x.home, null), x.m);
  const file = agentFile(x.home, labelFor(KEY));
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /<key>StartInterval<\/key>\n\t<integer>300<\/integer>/);
  assert.match(text, /<string>--run<\/string>\n\t\t<string>example-project\.example_dataset<\/string>/);
  assert.ok(x.state.loaded.has(labelFor(KEY)));
  assert.equal(reconcile(me(x.home, 'rd'), x.m).at(-1), `the pull of ${KEY}: the LaunchAgent is already there: ${file}`);
  assert.deepEqual(reconcile(me(x.home, 'rd'), x.m), [`the pull of ${KEY}: the LaunchAgent is already there: ${file}`]);
  reconcile({ dir: stateDir(x.home, 'rd'), own: null }, x.m);
  assert.ok(fs.existsSync(file), 'the first deployment still pulls it');
  reconcile({ dir: stateDir(x.home, null), own: null }, x.m);
  assert.ok(!fs.existsSync(file) && !x.state.loaded.has(labelFor(KEY)));
});

// protects: two pulls of one dataset at once, the second replacing windows the first is writing
test('#1340 a run while another holds the dataset\'s lock is skipped; a run pulls every live deployment of the dataset in one call', async () => {
  const x = machine();
  reconcile(me(x.home, 'rd'), x.m);
  reconcile(me(x.home, 'other', OTHER), x.m);
  const own = { file: path.join(stateDir(x.home, null), 'journal.db'), repo: 'example-owner/first', first: true, source: `${KEY} example-owner/first` };
  /** @type {any[][]} */
  const calls = [];
  const pullImpl = async (/** @type {any[]} */ targets) => (calls.push(targets), { failed: [] });
  const said = [];
  assert.equal(await runPull({ home: x.home, key: KEY, own, log: (l) => said.push(l), token: () => 't', pullImpl }), 0);
  assert.deepEqual(calls.map((t) => t.map((/** @type {any} */ y) => y.repo)), [['example-owner/first', 'example-owner/rd']], 'one call, the other dataset left out');
  fs.mkdirSync(path.join(x.home, '.rational-trains'), { recursive: true });
  const fd = holdLock(path.join(x.home, '.rational-trains', `journal-pull-${KEY}.lock`));
  assert.ok(fd != null);
  try {
    assert.equal(await runPull({ home: x.home, key: KEY, own, log: (l) => said.push(l), token: () => 't', pullImpl }), 0);
  } finally {
    fs.closeSync(/** @type {number} */ (fd));
  }
  assert.equal(calls.length, 1, 'the overlapping run pulled nothing');
  assert.match(String(said.at(-1)), /^SKIP {2}a pull of example-project\.example_dataset still runs/);
});

// protects: a scheduled run that left a journal turned local out and still read OK (#1444 C3)
test('#1444 a run whose pull refused a copy, a journal written here since, fails and names it', async () => {
  const x = machine();
  const own = { file: path.join(stateDir(x.home, null), 'journal.db'), repo: 'example-owner/first', first: true, source: `${KEY} example-owner/first` };
  const pullImpl = async () => ({ failed: [], refused: ['/home/x/.rational-trains/deployments/rd/journal.db'] });
  const said = [];
  assert.equal(await runPull({ home: x.home, key: KEY, own, log: (l) => said.push(l), token: () => 't', pullImpl }), 1);
  assert.match(String(said.at(-1)), /^FAIL {2}\S+ 1 journal\(s\) from example-project\.example_dataset, failed: \/home\/x\/\.rational-trains\/deployments\/rd\/journal\.db$/);
});

// protects: the deployment check reading a missing or broken schedule as fine
test('#1340 the check: ⚠️ never installed, ✅ its line runs this copy, ❌ the line removed or commented out since', () => {
  const x = machine();
  const v = () => scheduleVerdict({ home: x.home, deployment: 'rd', key: KEY, mac: false, crontab: () => x.state.crontab, run: x.run, fix: 'FIX' });
  assert.deepEqual(v(), { ok: true, warn: true, note: "not installed yet: FIX, or the update's machine step" });
  reconcile(me(x.home, 'rd'), x.m);
  assert.deepEqual([v().ok, v().warn], [true, undefined], v().note);
  x.state.crontab = (x.state.crontab ?? '').replace(/^/, '# ');
  assert.deepEqual(v(), { ok: false, note: 'not in the crontab: FIX' });
  x.state.crontab = '';
  assert.equal(v().ok, false);
  assert.equal(scheduleVerdict({ home: x.home, deployment: 'rd', key: OTHER, mac: false, crontab: () => '', run: x.run, fix: 'FIX' }).note, "recorded for another dataset than this deployment's: FIX");
});

// protects: a test (or an update's machine step under one) writing this machine's real crontab
test('#1340 under a test, the command touches no schedule unless DISPATCH_CRONTAB stands in; the 0.7.34 machine step installs through it', () => {
  const said = [];
  return main(['--install'], { log: (l) => said.push(l) }).then((code) => {
    assert.equal(code, 0);
    assert.match(said.join('\n'), /under a test, so no schedule is touched/);
    assert.deepEqual(MIGRATIONS.find((e) => e.version === '0.7.34')?.machine, ['journal-pull']);
    const home = path.join(dir, `home-${(homes += 1)}`);
    const tab = path.join(home, 'tab');
    const crontab = path.join(home, 'crontab');
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(crontab, `#!/bin/sh\nif [ "$1" = -l ]; then cat '${tab}' 2>/dev/null || { echo 'no crontab for tester' >&2; exit 1; }; else cat > '${tab}'; fi\n`, { mode: 0o755 });
    const env = { ...process.env, HOME: home, RT_DEPLOYMENT: 'rd', DISPATCH_CRONTAB: crontab, RT_PLATFORM_STANDIN: 'linux' };
    const once = MACHINE['journal-pull']({ home, deployment: 'rd', env });
    assert.match(once, /recorded this deployment's pull of example-project\.example_dataset/);
    assert.match(MACHINE['journal-pull']({ home, deployment: 'rd', env }), /the crontab line is already there$/);
    assert.deepEqual(fs.readFileSync(tab, 'utf8').trim().split('\n').map(keyOfLine), [KEY]);
    assert.ok(fs.existsSync(path.join(stateDir(home, 'rd'), RECORD)));
    const off = spawnSync(process.execPath, [SCRIPT, '--install'], { env: { ...env, RT_GCP_PROJECT: 'none' }, encoding: 'utf8' });
    assert.equal(off.status, 0, off.stderr);
    assert.match(off.stdout, /took this deployment's pull of example-project\.example_dataset out[\s\S]*its crontab line removed[\s\S]*the journal is local here/);
    assert.equal(fs.readFileSync(tab, 'utf8'), '');
  });
});

// protects: the deployments left on a dataset losing their pull when the one whose copy runs it moves to another dataset (#1445 C4)
test("#1445 a reinstall on another dataset hands the old dataset's entry to a deployment still on it", () => {
  const x = machine();
  const theirs = path.join(dir, 'other-copy', 'train', 'journal-pull-schedule.mjs');
  reconcile(me(x.home, 'other', KEY, theirs), x.m);
  reconcile(me(x.home, 'rd'), x.m);
  assert.ok(lines(x)[0].includes(SCRIPT), "rd's copy runs the shared entry");
  reconcile(me(x.home, 'rd', OTHER), x.m);
  const of = (/** @type {string} */ key) => lines(x).find((l) => keyOfLine(l) === key) ?? '';
  assert.ok(of(KEY).includes(theirs), `the old dataset's entry runs the copy of a deployment on it: ${of(KEY)}`);
  assert.ok(of(OTHER).includes(SCRIPT));
});

// protects: the check reading a crontab line whose quoted script path holds a space as broken (#1445 L6)
test('#1445 the check reads a quoted script path with a space as the shell does', () => {
  const x = machine();
  const spaced = path.join(dir, 'a copy', 'train', 'journal-pull-schedule.mjs');
  fs.mkdirSync(path.dirname(spaced), { recursive: true });
  fs.writeFileSync(spaced, '');
  reconcile(me(x.home, 'rd', KEY, spaced), x.m);
  const v = scheduleVerdict({ home: x.home, deployment: 'rd', key: KEY, mac: false, crontab: () => x.state.crontab, run: x.run, fix: 'FIX' });
  assert.deepEqual([v.ok, v.warn], [true, undefined], v.note);
  assert.deepEqual(shellWords("a 'b c'd\\ e 'it'\\''s'"), ['a', 'b cd e', "it's"]);
});

// protects: a failed install of the pull recorded in the ledger as applied, so no later update runs it again (#1445 L5)
test('#1445 the 0.7.34 machine step throws when the install fails', () => {
  const home = path.join(dir, `home-${(homes += 1)}`);
  const crontab = path.join(home, 'crontab');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(crontab, "#!/bin/sh\nif [ \"$1\" = -l ]; then echo 'no crontab for tester' >&2; exit 1; fi\necho 'crontab: refused' >&2; exit 1\n", { mode: 0o755 });
  const env = { ...process.env, HOME: home, RT_DEPLOYMENT: 'rd', DISPATCH_CRONTAB: crontab, RT_PLATFORM_STANDIN: 'linux' };
  assert.throws(() => MACHINE['journal-pull']({ home, deployment: 'rd', env }), /the journal's pull is not installed \(FAIL {2}the journal's pull schedule: crontab - failed/);
});
