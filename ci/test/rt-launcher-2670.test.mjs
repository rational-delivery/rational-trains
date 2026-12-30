import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as system from '../../lib/system-root.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { PLATFORMS } from '../../train/node-release.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-launcher-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const scratch = (name) => fs.mkdtempSync(path.join(dir, `${name}-`));
const own = (rel) => path.join(system.systemRoot(), rel);
const LAUNCHER = own('bin/rt');
/** bin/rt as 0.8.9 and 0.8.10 installed it. */
const LAUNCHER_1 = own('ci/test/fixtures/rt-launcher-1.sh');
const INSTALL = `curl -fsSL https://github.com/${system.PUBLIC_SOURCE}/releases/latest/download/install.sh | sh`;
const SHELLS = [['dash'], ['bash', '--posix']];
const NODE = '24.1.2';
const which = (tool) => spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
};
const nodeRecord = (version, sum = () => '0'.repeat(64)) => ({ version, archives: Object.fromEntries(PLATFORMS.map((p) => [`node-v${version}-${p}.tar.gz`, sum(p)])) });
/** The real Node under a made-up version, which says so to what it starts. */
const nodeText = (version) => `#!/bin/sh\n[ "$1" != --version ] || { echo v${version}; exit; }\nRAN=${version} exec '${process.execPath}' "$@"\n`;
/** A release's command that says which one ran, how, and what a bare node is for it. */
const SAYS = `import { execFileSync } from 'node:child_process';
console.log(JSON.stringify({ file: import.meta.filename, args: process.argv.slice(2), node: process.env.RAN, bare: execFileSync('node', ['--version'], { encoding: 'utf8' }).trim() }));\n`;

/** A release's tree: a legacy one has neither the launcher's Node side nor the Node record. */
function tree(root, version, { legacy = false, node = NODE, floor = '24' } = {}) {
  write(path.join(root, 'VERSION'), `${version}\n`);
  write(path.join(root, 'package.json'), `${JSON.stringify({ engines: { node: `>=${floor}` }, devDependencies: { '@types/node': '^99.0.0' } }, null, 2)}\n`);
  write(path.join(root, 'lib/system-root.mjs'), '');
  write(path.join(root, 'train/doctor.mjs'), SAYS);
  if (legacy) return;
  write(path.join(root, 'train/rt.mjs'), SAYS);
  write(path.join(root, 'lib/node-release.json'), `${JSON.stringify(nodeRecord(node), null, 2)}\n`);
}

/** A machine with a shell's own tools and neither Node nor git; the launcher is run on it by each shell in turn. */
function machine() {
  const [home, tools] = [scratch('home'), scratch('tools')];
  for (const tool of ['sh', 'cat', 'cp', 'dirname', 'grep', 'gzip', 'mkdir', 'mv', 'rm', 'rmdir', 'sed', 'sleep', 'sort', 'tail', 'tar', 'uname', 'chmod', 'sha256sum', 'shasum'].filter(which)) fs.symlinkSync(which(tool), path.join(tools, tool));
  const versions = path.join(home, '.local/share/rational-trains/versions');
  const runtime = (version) => write(path.join(versions, `../runtimes/node-${version}/bin/node`), nodeText(version), 0o755);
  const install = (version, { runtimeLaid = true, ...o } = {}) => {
    const at = path.join(versions, version, 'rational-trains');
    tree(at, version, o);
    const node = nodeRecord(o.node ?? NODE);
    write(path.join(versions, version, 'manifest.json'), `${JSON.stringify({ name: 'rational-trains', version, node, files: {} }, null, 2)}\n`);
    if (runtimeLaid) runtime(node.version);
    return at;
  };
  const onPath = (version) => write(path.join(tools, 'node'), nodeText(version), 0o755);
  const run = (cwd, args, { env = {}, shells = SHELLS, launcher = LAUNCHER } = {}) => {
    const said = shells.map(([shell, ...flags]) => {
      const r = spawnSync(which(shell), [...flags, launcher, ...args], { cwd, env: { HOME: home, PATH: tools, ...env }, encoding: 'utf8', timeout: 60_000 });
      return { status: r.status, out: r.stdout, err: r.stderr };
    });
    for (const other of said) assert.deepEqual(other, said[0], 'dash and bash --posix answer alike');
    return said[0];
  };
  const ran = (...args) => {
    const r = run(...args);
    assert.deepEqual([r.status, r.err], [0, '']);
    return JSON.parse(r.out);
  };
  return { home, tools, versions, runtime, install, onPath, run, ran };
}

/** A git checkout holding a tree where `at` says: '' for the system's own, rational-trains for a product's copy. */
function checkout(at, version, o) {
  const root = scratch('a checkout');
  write(path.join(root, '.git/HEAD'), 'ref: refs/heads/main\n');
  if (version) tree(path.join(root, at), version, o);
  return root;
}

// protects: [2670-2d8178] a launcher that dash and bash --posix read differently, or that needs a Node to say what it picks (process)
test('[2670-7a4f6f] rt version names the release, its rule and the Node in each case, with no Node on the machine', () => {
  const m = machine();
  const [factory, product, bare] = [checkout('', '0.9.5'), checkout('rational-trains', '0.8.8', { legacy: true }), checkout('')];
  const lines = (cwd, env) => {
    const r = m.run(cwd, ['version'], { env });
    assert.deepEqual([r.status, r.err], [0, '']);
    return r.out.trimEnd().split('\n');
  };
  assert.deepEqual(lines(bare), ['launcher  5', `release   none is installed: ${INSTALL}`]);
  for (const v of ['0.9.2', '0.9.10', '0.9.9']) m.install(v, { runtimeLaid: false });
  const none = `node      none that is 24 or newer (no Node on the PATH): ${INSTALL}`;
  const at = (v) => path.join(m.versions, v, 'rational-trains');
  const cases = [
    [product, { RT_VERSION: 'v0.9.2' }, `release   0.9.2 (RT_VERSION names it)  ${at('0.9.2')}`],
    [factory, {}, `release   0.9.5 (this is the system's own checkout)  ${factory}`],
    [product, {}, `release   0.8.8 (this checkout's copy)  ${product}/rational-trains`],
    [bare, {}, `release   0.9.10 (the newest installed release)  ${at('0.9.10')}`],
    [m.home, {}, `release   0.9.10 (the newest installed release)  ${at('0.9.10')}`],
  ];
  for (const [cwd, env, release] of cases) assert.deepEqual(lines(cwd, env), ['launcher  5', release, none]);
  m.runtime(NODE);
  for (const [cwd, env, release] of cases) assert.deepEqual(lines(cwd, env), ['launcher  5', release, `node      ${NODE}  ${path.join(m.versions, `../runtimes/node-${NODE}/bin/node`).replace('versions/../', '')}`]);
  assert.match(lines(bare, { RT_VERSION: '0.9.11' })[1], /^release {3}0\.9\.11 \(RT_VERSION names it\), not installed/);
  assert.ok(!fs.existsSync(path.join(m.versions, '0.9.11')));
});

// protects: rt upgrade finding nothing to run in a product whose copy is older than the launcher (process)
test("[2670-9b8662] the machine's commands run the newest installed release and the others the copy's, RT_VERSION over both", () => {
  const m = machine();
  m.install('0.9.1');
  const newest = m.install('0.9.2');
  const product = checkout('rational-trains', '0.8.8', { legacy: true });
  for (const command of ['setup', 'check', 'upgrade', 'prune', 'lay', 'tick']) {
    assert.deepEqual(m.ran(product, [command, '--all', 'a b']), { file: `${newest}/train/rt.mjs`, args: [`--checkout=${product}`, command, '--all', 'a b'], node: NODE, bare: `v${NODE}` });
  }
  assert.deepEqual(m.ran(product, ['doctor', '--json']), { file: `${product}/rational-trains/train/doctor.mjs`, args: ['--json'], node: NODE, bare: `v${NODE}` });
  for (const command of ['check', 'doctor']) assert.equal(m.ran(product, [command], { env: { RT_VERSION: '0.9.1' } }).file, `${m.versions}/0.9.1/rational-trains/train/rt.mjs`);
  assert.deepEqual(m.ran(m.home, ['doctor']).args, ['doctor']);
  assert.deepEqual(m.run(product, ['status']), { status: 1, out: '', err: "rt: release 0.8.8 (this checkout's copy) is older than rt, and answers rt doctor and rt version alone\n" });
  m.install('0.8.7', { legacy: true });
  assert.deepEqual(m.ran(product, ['doctor', '--json'], { env: { RT_VERSION: '0.8.7' } }).args, ['--root', product, '--json']);
});

// protects: skill answered by the checkout's release, which may not know it, or refused under RT_VERSION by the release it names (process)
test('[2864-0a77d5] this launcher gives skill to the newest release, RT_VERSION passed on, and an older one to the checkout\'s own', () => {
  const m = machine();
  m.install('0.9.1');
  const newest = m.install('0.9.2');
  const product = checkout('rational-trains', '0.9.1');
  const by = (root) => ({ file: `${root}/train/rt.mjs`, args: [`--checkout=${product}`, 'skill', 'train-groom'], node: NODE, bare: `v${NODE}` });
  for (const env of [{}, { RT_VERSION: '0.9.1' }, { RT_VERSION: '0.8.1' }]) assert.deepEqual(m.ran(product, ['skill', 'train-groom'], { env }), by(newest));
  assert.deepEqual(m.ran(product, ['skill', 'train-groom'], { launcher: LAUNCHER_1 }), by(`${product}/rational-trains`));
  const [now, older] = [LAUNCHER, LAUNCHER_1].map((file) => Number(/^ *launcher=(\d+)$/m.exec(fs.readFileSync(file, 'utf8'))[1]));
  assert.ok(now > older && now > 4, `${now} is over each number a release without skill has`);
});

// protects: a copy run on another release's Node where its own is laid, or on one below its floor (process)
test('rt doctor finds a Node for a new copy, a legacy copy and the factory with no other Node on the PATH', () => {
  const m = machine();
  m.install('0.9.1', { node: '24.0.5' });
  m.install('0.9.2');
  m.runtime('24.9.0');
  const node = (cwd) => m.ran(cwd, ['doctor']).node;
  assert.equal(node(checkout('rational-trains', '0.9.3', { node: '24.9.0' })), '24.9.0');
  assert.equal(node(checkout('', '0.9.3', { node: '24.9.0' })), '24.9.0');
  assert.equal(node(checkout('rational-trains', '0.9.1', { legacy: true })), '24.0.5');
  assert.equal(node(checkout('rational-trains', '0.8.8', { legacy: true })), NODE);
  assert.equal(node(checkout('rational-trains', '0.9.3', { node: '24.7.7' })), NODE);
  const ahead = checkout('rational-trains', '0.8.8', { legacy: true, floor: '24.2' });
  assert.match(m.run(ahead, ['doctor']).err, /^rt: release 0\.8\.8 needs Node 24\.2 or newer, and none is here \(no Node on the PATH\)/);
  m.onPath('25.0.0-nightly1');
  assert.equal(node(ahead), '25.0.0-nightly1');
});

/** A release's files and its Node in one folder, and a curl that takes each address's last name from there. */
function source(m, version, node) {
  const [at, made] = [scratch('source'), scratch('made')];
  const tar = (name, folder) => execFileSync('tar', ['-czf', path.join(at, name), '-C', made, folder]);
  const sha256 = (name) => createHash('sha256').update(fs.readFileSync(path.join(at, name))).digest('hex');
  tree(path.join(made, 'rational-trains'), version, { node });
  tar(`rational-trains-${version}-copy.tar.gz`, 'rational-trains');
  for (const p of PLATFORMS) {
    write(path.join(made, `node-v${node}-${p}/bin/node`), nodeText(node), 0o755);
    tar(`node-v${node}-${p}.tar.gz`, `node-v${node}-${p}`);
  }
  write(path.join(at, 'manifest.json'), `${JSON.stringify({ name: 'rational-trains', version, node: nodeRecord(node, (p) => sha256(`node-v${node}-${p}.tar.gz`)), files: {} }, null, 2)}\n`);
  write(path.join(at, 'SHA256SUMS'), ['manifest.json', `rational-trains-${version}-copy.tar.gz`].map((name) => `${sha256(name)}  ${name}\n`).join(''));
  write(path.join(m.tools, 'curl'), `#!/bin/sh\nout=''\nwhile [ $# -gt 0 ]; do case $1 in -o) out=$2; shift ;; http*) name=\${1##*/} ;; esac; shift; done\n[ -f '${at}'/"$name" ] || exit 22\nif [ -n "$out" ]; then exec cp '${at}'/"$name" "$out"; fi\nexec cat '${at}'/"$name"\n`, 0o755);
}

// protects: a reproduction on a release that is not here running another one in its place (process)
test('[2670-5e1560] a release RT_VERSION names is laid from the source by the newest installed one, then run', () => {
  for (const shell of SHELLS) {
    const m = machine();
    source(m, '0.9.1', '24.0.5');
    const env = { RT_VERSION: '0.9.1' };
    const alone = m.run(m.home, ['doctor'], { env });
    assert.deepEqual([alone.status, alone.out, alone.err], [1, '', `rt: release 0.9.1 is not installed, and no installed release can fetch it. Install the newest first: ${INSTALL}\n`]);
    const newest = m.install('0.9.2');
    for (const rel of ['bin/install.sh', 'lib/code-host/github/release-source.sh']) write(path.join(newest, rel), fs.readFileSync(own(rel), 'utf8'));
    const lock = path.join(m.versions, '../install.lock');
    write(path.join(lock, 'pid'), `${process.pid}\n`);
    const held = m.run(m.home, ['doctor'], { env });
    assert.deepEqual([held.status, held.out], [1, '']);
    assert.match(held.err, /another install is running \(process \d+, its lock \S+\/install\.lock\)[^]*\nrt: release 0\.9\.1 was not laid, for the reason above\. If another install is running, run this again once it ends\n$/);
    fs.rmSync(lock, { recursive: true });

    const first = m.run(m.home, ['doctor'], { env, shells: [shell] });
    assert.deepEqual([first.status, JSON.parse(first.out)], [0, { file: `${m.versions}/0.9.1/rational-trains/train/rt.mjs`, args: ['doctor'], node: '24.0.5', bare: 'v24.0.5' }], first.err);
    assert.match(first.err, /^rt: release 0\.9\.1 is not installed: fetching it\n/);
    assert.ok(!fs.existsSync(path.join(m.home, '.local/bin')));
    assert.equal(m.ran(m.home, ['doctor'], { env }).node, '24.0.5');
    assert.equal(m.run(m.home, ['doctor'], { env: { RT_VERSION: '../0.9.1' } }).err, "rt: RT_VERSION takes a release, as 0.8.9: '../0.9.1' is none\n");
  }
});

// protects: a release started on a Node too old for it (process)
test('[2670-1ff91f] with no runtime laid and an older Node on the PATH it says the install line and starts nothing', () => {
  const m = machine();
  m.install('0.9.2', { runtimeLaid: false });
  m.onPath('22.20.0');
  const stopped = { status: 1, out: '', err: `rt: release 0.9.2 needs Node 24 or newer, and none is here (the PATH's Node is 22.20.0). Install it with the newest release: ${INSTALL}\n` };
  assert.deepEqual(m.run(m.home, ['doctor']), stopped);
  m.onPath('24.0.0');
  assert.equal(m.ran(m.home, ['doctor']).node, '24.0.0');
});

// protects: the release picked by where the launcher lies, or by the primary checkout in a worktree (process)
test('[2670-127aeb] called through a link, from a subfolder and from a linked worktree it finds the checkout it is called in', () => {
  const m = machine();
  m.install('0.9.2');
  const [primary, worktree] = [scratch('primary'), path.join(scratch('linked'), 'worktree')];
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', primary, ...args], { stdio: 'ignore' });
  git('init', '-q');
  tree(path.join(primary, 'rational-trains'), '0.9.1');
  git('add', '-A');
  git('commit', '-qm', 'one');
  git('worktree', 'add', '-q', worktree);
  const links = scratch('links');
  const launcher = path.join(links, 'rt');
  fs.symlinkSync(LAUNCHER, launcher);
  for (const root of [primary, worktree]) {
    const link = path.join(links, path.basename(root));
    fs.symlinkSync(root, link);
    fs.mkdirSync(path.join(root, 'a folder/deep/.git'), { recursive: true });
    for (const cwd of [root, path.join(root, 'a folder/deep'), path.join(root, 'rational-trains/train'), path.join(link, 'a folder')]) {
      assert.deepEqual(m.ran(cwd, ['doctor'], { launcher }), { file: `${root}/rational-trains/train/rt.mjs`, args: [`--checkout=${root}`, 'doctor'], node: NODE, bare: `v${NODE}` });
    }
  }
});

// protects: a person typing rt and getting Request Tracker's (unit)
test('[2670-bbcfca] the doctor names another rt that comes first on the PATH, and is silent where no launcher is laid', () => {
  const ours = fs.readFileSync(LAUNCHER, 'utf8');
  const row = (at, files) => CORE.find((c) => c.id === 'launcher').run(/** @type {any} */ ({ home: '/h', read: (file) => files[file] ?? null, run: () => ({ status: at ? 0 : 1, stdout: at, stderr: '' }) }));
  const [rt, long] = ['/h/.local/bin/rt', '/h/.local/bin/rational-trains'];
  const theirs = { '/usr/bin/rt': '#!/usr/bin/perl\n' };
  const first = '/usr/bin/rt comes first on the PATH, and is another program';
  assert.deepEqual(row('/usr/bin/rt', { ...theirs, [rt]: ours, [long]: ours }), { level: 'warn', found: first, fix: 'put ~/.local/bin before /usr/bin on your PATH, or call the launcher as ~/.local/bin/rational-trains' });
  assert.deepEqual(row(rt, { [rt]: '#!/bin/sh\n', [long]: ours }), { level: 'warn', found: '~/.local/bin/rt comes first on the PATH, and is another program', fix: 'call the launcher as ~/.local/bin/rational-trains' });
  assert.deepEqual(row(rt, { [rt]: ours, [long]: ours }), { level: 'ok', found: '~/.local/bin/rt' });
  assert.equal(row('/usr/bin/rt', theirs), null);
  assert.equal(row('', { [rt]: ours }), null);
});

// protects: the release's side dropping the checkout, the person's arguments or the exit (process)
test('train/rt.mjs gives the doctor the checkout and its exit back, and lists its commands for one it does not know', () => {
  const root = scratch('release');
  write(path.join(root, 'train/rt.mjs'), fs.readFileSync(own('train/rt.mjs'), 'utf8'));
  write(path.join(root, 'train/doctor.mjs'), 'console.log(process.argv.slice(2).join("|")); process.exitCode = 3;\n');
  const rt = (...args) => {
    const r = spawnSync(process.execPath, [path.join(root, 'train/rt.mjs'), ...args], { encoding: 'utf8', timeout: 60_000 });
    return [r.status, r.stdout, r.stderr];
  };
  assert.deepEqual(rt('--checkout=/a b', 'doctor', '--root', '/c', '--json'), [3, '--root|/a b|--root|/c|--json\n', '']);
  assert.deepEqual(rt('doctor'), [3, '\n', '']);
  const [status, out, err] = rt('--checkout=/a', 'constructor');
  assert.deepEqual([status, out], [2, '']);
  assert.match(err, /^rt: this release has no command 'constructor'\nusage: rt [^]*\n {2}doctor +\S[^]*\n {2}version +\S/);
  assert.deepEqual(rt('--checkout=/a').slice(0, 1), [0]);
});

// protects: the launcher looking for releases where the system does not lay them (unit)
test("the launcher's folder is the system's own", () => {
  const m = machine();
  assert.equal(m.versions, system.releasesDir(m.home));
  const at = m.install('0.9.2');
  assert.ok(m.run(m.home, ['version']).out.includes(at));
});
