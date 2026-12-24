import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { holdLock, upgradeLock } from '../../lib/files.mjs';
import { processPlaces } from '../../lib/platform.mjs';
import { processesUnder } from '../../lib/processes.mjs';
import { stateDbFile } from '../../lib/state-db.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { hubPlaces } from '../../train/machine.mjs';
import { prune } from '../../train/release-prune.mjs';
import { renewLauncher } from '../../train/upgrade.mjs';
import { beginUpgrade, endUpgrade } from '../../train/upgrade-record.mjs';

const ROOT = systemRoot();
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prune-2679-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
};
const names = (at) => (fs.existsSync(at) ? fs.readdirSync(at).sort() : []);
const quiet = () => ({ places: [], args: new Map() });
/** Release 9.N.0 runs on Node 24.N.0, so what goes and what stays reads the same in both folders. */
const nodeFor = (version) => version.replace('9.', '24.');
const pair = (...versions) => [versions, versions.map((v) => `node-${nodeFor(v)}`)];

/** A home of its own with `installed` releases, a scheduled deployment per entry of `copies` (null: one that says no release) and rt upgrade's `record`. */
function machine(copies, installed, record = {}) {
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const data = path.join(home, '.local/share/rational-trains');
  for (const v of installed) {
    write(path.join(data, 'versions', v, 'rational-trains/VERSION'), `${v}\n`);
    write(path.join(data, 'versions', v, 'manifest.json'), JSON.stringify({ version: v, node: { version: nodeFor(v) } }));
    write(path.join(data, `runtimes/node-${nodeFor(v)}/bin/node`), '');
  }
  const system = (id) => path.join(home, `dispatcher-${id}/rational-trains`);
  for (const [id, v] of Object.entries(copies)) {
    write(path.join(system(id), 'train/dispatch.sh'), '');
    if (v) write(path.join(system(id), 'VERSION'), `${v}\n`);
    execFileSync('git', ['init', '-q', path.dirname(system(id))]);
  }
  const lines = Object.keys(copies).map((id) => `4-59/20 * * * * ${system(id)}/train/dispatch.sh --tick >> /dev/null 2>&1  # #706 train dispatcher${id === 'first' ? '' : `, deployment ${id}`}\n`);
  write(path.join(home, 'bin/crontab'), `#!/bin/sh\ncat <<'END'\n${lines.join('')}END\n`, 0o755);
  if (Object.keys(record).length) {
    const entry = ([id, [state, from, to]]) => [id, { state, stage: state === 'updated' ? null : 'checks', from, to, by: 'person', waits: null, pr: null, why: null, command: null, note: null, log: '', tail: null }];
    beginUpgrade(home, { to: '9.9.0', by: 'person', kept: [], queued: Object.fromEntries(Object.entries(record).map(entry)) });
    endUpgrade(home);
  }
  const env = { ...process.env, HOME: home, DISPATCH_CRONTAB: path.join(home, 'bin/crontab') };
  return {
    home, data, env, system,
    at: (...rel) => path.join(data, ...rel),
    left: () => [names(path.join(data, 'versions')), names(path.join(data, 'runtimes'))],
    prune: (o = {}) => prune({ home, env, live: quiet, ...o }),
    link: (node) => fs.symlinkSync(`runtimes/node-${node}`, path.join(data, 'node')),
  };
}
const minors = (...ns) => ns.map((n) => `9.${n}.0`);

// protects: [2679-7cafd3] a rollback, the hub or a deployment left with no release or no Node to run on (integration)
test('what a deployment runs, the one before it, the newest, the hub\'s and their Nodes are kept, and the others go', () => {
  const m = machine({ first: '9.4.0', shop: '9.7.0' }, minors(0, 1, 2, 3, 4, 5, 6, 7, 8, 9), { first: ['updated', '9.2.0', '9.4.0'], shop: ['updated', '9.6.0', '9.7.0'] });
  write(hubPlaces(m.home).record, JSON.stringify({ release: '9.1.0' }));
  write(m.at('runtimes/node-24.50.0/bin/node'), '');
  write(m.at('runtimes/node-24.51.0/bin/node'), '');
  write(path.join(m.system('shop'), 'lib/node-release.json'), JSON.stringify({ version: '24.51.0' }));
  m.link('24.0.0');
  const r = m.prune();
  assert.equal(r.ok, true, r.lines.join('\n'));
  const [versions, runtimes] = pair(...minors(1, 2, 3, 4, 6, 7, 9));
  assert.deepEqual(m.left(), [versions, ['node-24.0.0', 'node-24.51.0', ...runtimes].sort()], 'the link\'s Node stays with its release gone, and so does the one a copy names');
  assert.deepEqual([r.lines.length, names(m.at())], [6, ['node', 'runtimes', 'versions']], 'three releases and three Nodes, and nothing half removed is left');
  assert.deepEqual([m.prune().lines, names(m.at())], [[], ['node', 'runtimes', 'versions']], 'a second run finds nothing');
});

// protects: a deployment left with nothing to go back to because no record says what ran before (integration)
test('where the release before is not on record every older one is kept, and one an upgrade has not finished with keeps both', () => {
  const m = machine({ shop: '9.3.0' }, minors(1, 2, 3, 4, 5), { shop: ['updated', '9.3.0', '9.3.0'] });
  m.prune();
  assert.deepEqual(m.left(), pair(...minors(1, 2, 3, 5)));
  for (const state of ['waiting', 'failed', 'running']) {
    const u = machine({ shop: '9.3.0', blog: '9.6.0' }, minors(0, 1, 2, 3, 4, 5, 6, 7), { shop: [state, '9.3.0', '9.4.0'], blog: ['updated', '9.5.0', '9.6.0'] });
    u.prune();
    assert.deepEqual(u.left(), pair(...minors(0, 1, 2, 3, 4, 5, 6, 7)), state);
  }
});

/** Each unknown: what makes it, and the words that name it. */
const UNKNOWN = [
  ['a version', (m) => fs.rmSync(path.join(m.system('shop'), 'VERSION')), /shop's release is not read \(.*VERSION\)/],
  ['the link', (m) => write(m.at('node'), ''), /rational-trains\/node is not the installer's link/],
  ['a link in a circle', (m) => fs.symlinkSync('node', m.at('node')), /rational-trains\/node is not read/],
  ['the process list', () => ({ live: () => null }), /which processes run here/],
  ['a process of a Node', () => ({ live: () => ({ places: [{ pid: 77, own: true, cwd: null, programs: [] }], args: new Map([[77, ['node', 'x.mjs']]]) }) }), /process 77 /],
  ['a process with no command line', () => ({ live: () => ({ places: [{ pid: process.pid, own: true, cwd: null, programs: [] }], args: new Map() }) }), new RegExp(`process ${process.pid} `)],
  ['a folder', (m) => (fs.rmSync(m.at('versions/9.1.0/manifest.json')), fs.mkdirSync(m.at('versions/9.1.0/manifest.json'))), /versions\/9\.1\.0\/manifest\.json is not read/],
  ['the runtimes', (m) => (fs.renameSync(m.at('runtimes'), m.at('elsewhere')), fs.symlinkSync('elsewhere', m.at('runtimes'))), /runtimes is no folder/],
  ['the hub', (m) => write(hubPlaces(m.home).record, '{'), /factory-hub-service\.json is not read/],
  ["the upgrade's record", (m) => write(stateDbFile(m.home), 'no database'), /not a database|is not read/],
];
for (const [what, breaks, words] of UNKNOWN) {
  // protects: [2679-ecaca8] an unknown read as unused, whose folder is then deleted (integration)
  test(`${what} that cannot be read removes nothing, and is named`, () => {
    const m = machine({ shop: '9.3.0' }, minors(1, 2, 3));
    const o = breaks(m);
    const before = m.left();
    const r = m.prune(o && 'live' in o ? o : {});
    assert.deepEqual([r.ok, m.left()], [false, before]);
    assert.match(r.lines.join('\n'), words);
    assert.match(r.lines[0], /^nothing was removed: /);
  });
}

/** Two releases and their Nodes, of which nothing uses the first. */
const unused = () => machine({ shop: '9.3.0' }, minors(0, 2, 3), { shop: ['updated', '9.2.0', '9.3.0'] });

// protects: [2679-274ec6] a job killed by the removal of the release or the Node it runs from, with its cwd elsewhere (process)
test('a live process keeps the release its script is in and the Node it runs on, wherever it works', async () => {
  const m = unused();
  const [node, script] = [m.at('runtimes/node-24.50.0/bin/node'), m.at('versions/9.0.0/rational-trains/job.mjs')];
  fs.mkdirSync(path.dirname(node), { recursive: true });
  fs.copyFileSync(process.execPath, node);
  fs.chmodSync(node, 0o755);
  write(script, "process.stdin.resume();\nconsole.log('ready');\n");
  const job = spawn(node, [script], { argv0: 'node', cwd: '/', stdio: ['pipe', 'pipe', 'inherit'] });
  const ended = once(job, 'exit');
  try {
    await once(job.stdout, 'data', { signal: AbortSignal.timeout(60_000) });
    const r = prune({ home: m.home, env: m.env });
    const [versions, runtimes] = pair(...minors(0, 2, 3));
    assert.deepEqual([r.ok, m.left()], [true, [versions, [...runtimes, 'node-24.50.0']]], r.lines.join('\n'));
  } finally {
    job.stdin.end();
    job.kill();
  }
  await ended;
  assert.equal(prune({ home: m.home, env: m.env }).ok, true);
  assert.deepEqual(m.left(), pair(...minors(2, 3)));
});

// protects: a release deleted under a process that started while the prune looked, or a machine whose systemd --user stops every prune (integration)
test('a process that began meanwhile gets its folder back, and one closed to its user is judged by its command line', () => {
  const m = unused();
  const place = (pid, more) => ({ pid, own: true, cwd: '/', programs: [], ...more });
  const closed = place(5, { cwd: null });
  const systemd = [[5, ['/usr/lib/systemd/systemd', '--user']]];
  const looks = [
    { places: [closed], args: new Map(systemd) },
    { places: [closed, place(9)], args: new Map([...systemd, [9, ['sh', m.at('versions/9.0.0/rational-trains/bin/rt')]]]) },
  ];
  const r = m.prune({ live: () => looks.shift() });
  assert.deepEqual([r.ok, m.left()], [true, pair(...minors(0, 2, 3))], 'the release and the Node it names');
  assert.match(r.lines[0], /^kept release 9\.0\.0: process 9 has just begun/);

  const lost = unused();
  const once = [quiet()];
  assert.equal(lost.prune({ live: () => once.shift() ?? null }).ok, false);
  assert.deepEqual(lost.left(), pair(...minors(0, 2, 3)), 'a second look that is not read puts everything back');
});

const by = (pid, ...argv) => () => ({ places: [{ pid, own: true, cwd: '/', programs: [] }], args: new Map([[pid, argv]]) });

// protects: #2695 C1 and C3 a release deleted under a job started through a person's own link, or under an upgrade to it that holds no lock yet (integration)
test('a release a process reaches through a link, or names as its target, stays, and goes back where it began meanwhile', () => {
  const uses = [(m) => (fs.symlinkSync(m.at('versions/9.0.0/rational-trains'), path.join(m.home, 'current')), [path.join(m.home, 'current/job.mjs')]), () => ['upgrade', '--to', 'v9.0.0'], () => ['--to=9.0.0']];
  for (const use of uses) {
    for (const looks of [1, 0]) {
      const m = unused();
      const live = by(9, 'node', ...use(m));
      const before = Array(1 - looks).fill(quiet);
      const r = m.prune({ live: () => (before.shift() ?? live)() });
      assert.deepEqual([r.ok, m.left()], [true, pair(...minors(0, 2, 3))], r.lines.join('\n'));
    }
  }
});

// protects: #2695 C2 and R2S1 a release a killed prune had moved out deleted under a job that names its old path, or put back half deleted (integration)
test('what a killed prune left goes, and what a process still names goes back with its Node', () => {
  const cut = () => {
    const m = unused();
    fs.mkdirSync(m.at('pruned'));
    fs.renameSync(m.at('versions/9.0.0'), m.at('pruned/9.0.0'));
    fs.renameSync(m.at('runtimes/node-24.0.0'), m.at('pruned/node-24.0.0'));
    write(m.at('install.lock/pid'), `${2 ** 30}\n`);
    return m;
  };
  const used = cut();
  assert.equal(used.prune({ live: by(9, 'node', used.at('versions/9.0.0/rational-trains/job.mjs')) }).ok, true);
  assert.deepEqual([used.left(), names(used.at())], [pair(...minors(0, 2, 3)), ['runtimes', 'versions']], 'and the dead holder\'s lock was taken over');
  const unread = cut();
  assert.equal(unread.prune({ live: () => null }).ok, false);
  assert.deepEqual(names(unread.at('pruned')), ['9.0.0', 'node-24.0.0']);
  const half = cut();
  fs.renameSync(half.at('pruned/9.0.0'), half.at('pruned/half-9.0.0'));
  half.prune({ live: by(9, 'node', half.at('versions/9.0.0/rational-trains/job.mjs')) });
  assert.deepEqual([half.left(), names(half.at())], [pair(...minors(2, 3)), ['runtimes', 'versions']], 'one whose deletion had begun never goes back');
  const free = cut();
  assert.equal(free.prune().ok, true);
  assert.deepEqual([free.left(), names(free.at())], [pair(...minors(2, 3)), ['runtimes', 'versions']]);
});

// protects: #2695 R2S1 a deletion cut short that leaves half a release under a name the next prune gives back (integration)
test('a folder whose deletion fails halfway is left under its second name, and the next prune deletes it', (t) => {
  const m = unused();
  const rm = fs.rmSync;
  t.mock.method(fs, 'rmSync', (at, o) => {
    if (!String(at).includes('9.0.0')) return rm(at, o);
    rm(path.join(at, 'rational-trains'), { recursive: true, force: true });
    throw new Error('cut short');
  });
  const r = m.prune();
  assert.equal(r.ok, false);
  assert.match(r.lines.join('\n'), /release 9\.0\.0 .*pruned and stays there: cut short/);
  assert.deepEqual(names(m.at('pruned')), ['half-9.0.0']);
  write(m.at('versions/9.1.0/manifest.json'), '{}');
  const again = m.prune();
  assert.deepEqual([again.ok, m.left()[0]], [false, minors(2, 3)], 'one that cannot go holds no other back');
  assert.match(again.lines[0], /half-9\.0\.0 is not removed: cut short/);
  t.mock.restoreAll();
  assert.equal(m.prune({ live: by(9, '9.0.0') }).ok, true);
  assert.deepEqual([m.left(), names(m.at())], [pair(...minors(2, 3)), ['runtimes', 'versions']]);
});

// protects: [2679-c65daa] a person's own folder, or what a link of theirs leads to, deleted (integration)
test('a foreign folder, a file and a link inside versions/ and runtimes/ are left', () => {
  const m = unused();
  const theirs = path.join(m.home, 'mine');
  write(path.join(theirs, 'manifest.json'), '{}');
  write(path.join(theirs, 'bin/node'), '');
  fs.symlinkSync(theirs, m.at('versions/9.1.0'));
  fs.symlinkSync(theirs, m.at('runtimes/node-24.1.0'));
  write(m.at('versions/notes/manifest.json'), '{}');
  write(m.at('versions/9.0.1'), 'a file');
  write(m.at('versions/9.0.2/mine.txt'), 'no installed release');
  write(m.at('runtimes/node-24.0.2/mine.txt'), 'no installed Node');
  assert.equal(m.prune().ok, true);
  assert.deepEqual(m.left(), [['9.0.1', '9.0.2', '9.1.0', '9.2.0', '9.3.0', 'notes'], ['node-24.0.2', 'node-24.1.0', 'node-24.2.0', 'node-24.3.0']]);
  assert.deepEqual(names(theirs), ['bin', 'manifest.json']);
});

// protects: a release removed under an install, an upgrade or an activation that is laying or moving to it (integration)
test('an install, an upgrade and an activation that run hold the prune off, and it leaves no lock behind', () => {
  const m = unused();
  const before = m.left();
  const refused = (words) => {
    const r = m.prune();
    assert.deepEqual([r.ok, m.left()], [false, before]);
    assert.match(r.lines[0], words);
  };
  write(m.at('install.lock/pid'), '1\n');
  refused(/install\.lock/);
  fs.rmSync(m.at('install.lock'), { recursive: true });
  for (const [file, words] of [[upgradeLock(m.home), /rt upgrade/], [path.join(path.dirname(upgradeLock(m.home)), 'activation.lock'), /activation/]]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = holdLock(file);
    refused(words);
    fs.closeSync(fd);
  }
  assert.equal(m.prune().ok, true);
  assert.deepEqual([m.left(), fs.existsSync(m.at('install.lock'))], [pair(...minors(2, 3)), false]);
});

const launcher = (n, more = '') => `#!/bin/sh\n# @rt-launcher@\nmain() {\n  launcher=${n}\n}\n${more}`;

// protects: [2679-f4a219] an older launcher put back, a person's own rt overwritten, or a running sh cut short by a write in place (integration)
test('the launcher is replaced by a rename when the release\'s is newer, and never when it is older or the file is not ours', () => {
  const m = unused();
  const bin = (name) => path.join(m.home, '.local/bin', name);
  const release = m.at('versions/9.3.0/rational-trains');
  const read = (name) => fs.readFileSync(bin(name), 'utf8');
  write(path.join(release, 'bin/rt'), launcher(10, '# new\n'));
  write(bin('rt'), launcher(9), 0o755);
  write(bin('rational-trains'), '#!/bin/sh\n# launcher=1, another program\n');
  const [running, inode] = [fs.openSync(bin('rt'), 'r'), fs.statSync(bin('rt')).ino];
  assert.equal(renewLauncher(m.home, release).length, 1);
  assert.deepEqual([read('rt'), fs.statSync(bin('rt')).mode & 0o777], [launcher(10, '# new\n'), 0o755]);
  assert.notEqual(fs.statSync(bin('rt')).ino, inode);
  assert.equal(fs.readFileSync(running, 'utf8'), launcher(9), 'a sh that runs the old file reads on in it');
  fs.closeSync(running);
  assert.equal(read('rational-trains'), '#!/bin/sh\n# launcher=1, another program\n');

  for (const [has, why] of [[launcher(11), 'older'], [launcher(10), 'the same'], [launcher('x'), 'no number']]) {
    write(bin('rt'), has);
    assert.deepEqual([renewLauncher(m.home, release), read('rt')], [[], has], why);
  }
  fs.rmSync(bin('rt'));
  write(path.join(m.home, 'dotfiles/rt'), launcher(1));
  fs.symlinkSync(path.join(m.home, 'dotfiles/rt'), bin('rt'));
  assert.deepEqual([renewLauncher(m.home, release), read('rt')], [[], launcher(1)], "a person's own link");
  assert.deepEqual(names(path.join(m.home, '.local/bin')), ['rational-trains', 'rt'], 'no half-written file is left');
  assert.match(fs.readFileSync(path.join(ROOT, 'bin/rt'), 'utf8'), /^# @rt-launcher@$[^]*^ *launcher=\d+$/m, 'the real one is read the same way');
});

// protects: [2679-4f0762] a dry run that removes, or writes a lock (process)
test('rt prune --dry-run names what would go and removes nothing, and rt prune then removes it', () => {
  const m = unused();
  const rt = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'train/rt.mjs'), 'prune', ...args], { env: m.env, encoding: 'utf8', timeout: 120_000 });
  const all = () => fs.readdirSync(m.home, { recursive: true }).sort();
  const before = all();
  const dry = rt('--dry-run');
  assert.deepEqual([dry.status, dry.stderr, all()], [0, '', before]);
  assert.match(dry.stdout, /^would remove release 9\.0\.0 .*\nwould remove Node 24\.0\.0 /m);
  assert.doesNotMatch(dry.stdout, /would remove .*(?:9|24)\.[23]\.0/);
  assert.equal(rt('--all').status, 2);
  assert.deepEqual(all(), before);
  const r = rt();
  assert.deepEqual([r.status, m.left()], [0, pair(...minors(2, 3))], r.stderr);
  fs.rmSync(path.join(m.system('shop'), 'VERSION'));
  const stopped = rt();
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /^rt prune: nothing was removed: shop's release is not read/);
});

// protects: a prune after a failed upgrade, or an upgrade that fails because its prune did (process)
test('rt upgrade renews the launcher and prunes after a run in which none failed, and a prune that stops is a line', () => {
  const upgrade = (m) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'train/upgrade.mjs'), '--all', '--to', 'v9.3.0'], { env: { ...m.env, RT_VERSION: '9.3.0' }, encoding: 'utf8', timeout: 120_000 });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const rt = (m) => path.join(m.home, '.local/bin/rt');
  const ready = () => {
    const m = machine({ shop: '9.3.0', blog: '9.3.0' }, minors(0, 2, 3), { shop: ['updated', '9.2.0', '9.3.0'], blog: ['updated', '9.2.0', '9.3.0'] });
    write(m.at('versions/9.3.0/rational-trains/bin/rt'), launcher(2));
    write(rt(m), launcher(1), 0o755);
    return m;
  };
  const passes = ready();
  const ok = upgrade(passes);
  assert.deepEqual([ok.code, ok.err, passes.left(), fs.readFileSync(rt(passes), 'utf8')], [0, '', pair(...minors(2, 3)), launcher(2)]);
  assert.match(ok.out, /removed release 9\.0\.0/);

  const failed = ready();
  fs.rmSync(path.join(failed.system('blog'), 'VERSION'));
  assert.equal(upgrade(failed).code, 1);
  assert.deepEqual([failed.left(), fs.readFileSync(rt(failed), 'utf8')], [pair(...minors(0, 2, 3)), launcher(1)]);

  const stopped = ready();
  write(stopped.at('versions/9.0.0/manifest.json'), '{');
  const r = upgrade(stopped);
  assert.deepEqual([r.code, stopped.left()], [0, pair(...minors(0, 2, 3))], r.err);
  assert.match(r.out, /^rt prune: nothing was removed: .*9\.0\.0\/manifest\.json is not read/m);
});

// protects: a process missed on macOS, or one whose cwd alone was read (unit)
test('the inventory reads each process\'s folder and programs, and says which it could not read', () => {
  const said = (stdout) => () => ({ status: 0, stdout });
  const lsof = said('p10\nfcwd\nn/\nftxt\nn/data/runtimes/node-24.0.0/bin/node\nftxt\nn/usr/lib/dyld\np11\nfcwd\nn/work\n');
  const ps = said('   10   501 S\n   11   501 S+\n   12   501 S\n   13     0 Ss\n   14   501 Z\n');
  const places = processPlaces({ platform: 'darwin', lsof, ps, self: 11, uid: 501 });
  assert.deepEqual(places, [
    { pid: 10, own: true, cwd: '/', programs: ['/data/runtimes/node-24.0.0/bin/node', '/usr/lib/dyld'] },
    { pid: 11, own: true, cwd: '/work', programs: [] },
    { pid: 12, own: true, cwd: null, programs: [] },
    { pid: 13, own: false, cwd: null, programs: [] },
  ]);
  assert.equal(processPlaces({ platform: 'darwin', lsof, ps, self: 99, uid: 501 }), null);
  assert.equal(processPlaces({ platform: 'linux', proc: path.join(dir, 'no-proc') }), null);
  const under = (at, args) => processesUnder(at, { cwds: () => places, args: () => new Map(args), self: 1 }).map((p) => p.pid);
  assert.deepEqual(under('/data/runtimes/node-24.0.0', []), [10], 'with no command line too');
  assert.deepEqual(under('/data/versions/9.0.0', [[13, 'node /data/versions/9.0.0/x.mjs']]), [13]);
  const own = processPlaces().find((p) => p.pid === process.pid);
  assert.deepEqual([own.own, own.cwd, own.programs.includes(fs.realpathSync(process.execPath))], [true, fs.realpathSync(process.cwd()), true]);
});
