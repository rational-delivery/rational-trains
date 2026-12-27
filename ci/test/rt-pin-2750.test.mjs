// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LAID_MANIFEST, laidCheck, sha256 } from '../../lib/laid.mjs';
import { lay } from '../../lib/lay.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../../lib/pin.mjs';
import { COPY_FILE, PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';

/** @typedef {import('../../lib/pin.mjs').Pin} Pin */
/** @typedef {{ status: number | null, out: string, err: string }} Said */

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-pin-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const scratch = (/** @type {string} */ name) => fs.mkdtempSync(path.join(dir, `${name}-`));
const own = (/** @type {string} */ rel) => path.join(systemRoot(), rel);
const read = (/** @type {string} */ file) => fs.readFileSync(file, 'utf8');
const LAUNCHER = own('bin/rt');
/** bin/rt as 0.8.9 and 0.8.10 installed it, which stays on a machine until `rt upgrade` renews it. */
const LAUNCHER_1 = own('ci/test/fixtures/rt-launcher-1.sh');
const SHELLS = [['dash'], ['bash', '--posix']];
const NODE_DIR = path.dirname(process.execPath);

/** @param {string} file @param {string} text @param {number} [mode] */
function put(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode === undefined ? undefined : { mode });
}
/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** @param {string} root @param {string} rel */
const laid = (root, rel) => path.join(root, SYSTEM_FOLDER, rel);

/** A command that says which release's it is, where it ran from, how, and which product it was given. @param {string} release */
const says = (release) => `console.log(JSON.stringify({ release: '${release}', file: import.meta.filename, args: process.argv.slice(2), given: process.env.RT_PRODUCT_ROOT ?? null }));\n`;
// The table's one command of a checkout is the doctor, which answers after a failed lay too; `says` is one that does not.
const RT = read(own('train/rt.mjs')).replace('\n  check: {', "\n  says: { about: 'a command of the checkout', argv: (_checkout, args) => ['says.mjs', ...args] },\n  check: {");
assert.ok(RT.includes('says.mjs'));

/** The files of a release that rt, the lay and the installer need, under rational-trains/. @param {string} version @param {Record<string, string | null>} [more] null takes one out */
function filesOf(version, more = {}) {
  const real = ['bin/install.sh', 'lib/code-host/github/release-source.sh', 'cloud-reviewer/lib/main.mjs', 'settings.defaults.conf', ...fs.readdirSync(own('lib')).filter((f) => f.endsWith('.mjs')).map((f) => `lib/${f}`)];
  const files = { ...Object.fromEntries(real.map((rel) => [rel, read(own(rel))])), VERSION: `${version}\n`, 'package.json': '{ "engines": { "node": ">=24" } }\n', 'train/rt.mjs': RT, 'train/doctor.mjs': says(version), 'train/says.mjs': says(version), 'train/setup/wizard.mjs': says(version), ...more };
  return /** @type {Record<string, string>} */ (Object.fromEntries(Object.entries(files).filter(([, text]) => text !== null)));
}

/** A release as bin/install.sh lays it under `home`, and the pin that names it. @param {string} home @param {string} version @param {Record<string, string | null>} [more] @returns {Pin} */
function install(home, version, more) {
  const at = path.join(releasesDir(home), version);
  const files = filesOf(version, more);
  for (const [rel, text] of Object.entries(files)) put(laid(at, rel), text);
  const manifest = `${JSON.stringify({ name: SYSTEM_FOLDER, version, commit: 'c0ffee1234567', files: Object.fromEntries(Object.entries(files).map(([rel, text]) => [`${SYSTEM_FOLDER}/${rel}`, sha256(text)])) }, null, 2)}\n`;
  put(path.join(at, 'manifest.json'), manifest);
  return { release: version, manifest: sha256(manifest), source: PUBLIC_SOURCE };
}

/** A product's checkout with `text` as its pin. @param {string} text */
function pinned(text) {
  const root = scratch('a product');
  put(path.join(root, '.gitignore'), `${IGNORE_LINE}\n`);
  put(path.join(root, PIN_FILE), text);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'the pin');
  return root;
}
const product = (/** @type {Pin} */ pin) => pinned(pinText(pin));

/** rt, as a person types it in `cwd`. @param {string} home @param {string} cwd @param {string[]} args @param {{ env?: NodeJS.ProcessEnv, launcher?: string, shell?: string[] }} [o] @returns {Said} */
function rt(home, cwd, args, { env = {}, launcher = LAUNCHER, shell = ['sh'] } = {}) {
  const r = spawnSync(shell[0], [...shell.slice(1), launcher, ...args], { cwd, env: { ...process.env, RT_VERSION: undefined, RT_PRODUCT_ROOT: undefined, PATH: `${NODE_DIR}${path.delimiter}${process.env.PATH}`, ...env, HOME: home }, encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, out: r.stdout, err: r.stderr };
}
/** What the command said of itself: its own output is one line and nothing else. @param {Said} r */
function ran({ status, out, err }) {
  assert.equal(status, 0, err);
  return JSON.parse(out);
}
/** @param {string} root @param {string} release @param {string} [name] */
const fromLaid = (root, release, name = 'says') => ({ release, file: laid(root, `train/${name}.mjs`), args: name === 'doctor' ? ['--root', root] : [], given: null });

/** Every file under `at` with its time and content. @param {string} at */
const tree = (at) =>
  /** @type {string[]} */ (fs.readdirSync(at, { recursive: true })).sort().map((rel) => {
    const s = fs.lstatSync(path.join(at, rel));
    return s.isFile() ? `${rel} ${s.mtimeMs} ${sha256(fs.readFileSync(path.join(at, rel)))}` : rel;
  });

// protects: rt version in a pinned checkout naming the newest release, or what an edited laid folder says of itself (process)
test("[2750-9ef377] rt version names the pin's release and its rule, with no Node, and writes nothing", () => {
  const home = scratch('home');
  const tools = scratch('tools');
  for (const tool of ['cat', 'sed', 'sort', 'tail']) fs.symlinkSync(execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim(), path.join(tools, tool));
  const [pin] = [install(home, '0.9.1'), install(home, '0.9.2')];
  const [root, absent] = [product(pin), product({ ...pin, release: '0.9.0.1' })];
  put(laid(root, 'lib/system-root.mjs'), '');
  put(laid(root, 'VERSION'), '0.0.1\n');
  fs.mkdirSync(path.join(root, 'src'));
  const was = [home, root, absent].map(tree);
  const at = path.join(releasesDir(home), '0.9.1', SYSTEM_FOLDER);
  for (const [name, ...flags] of SHELLS) {
    const shell = [execFileSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim(), ...flags];
    const lines = (/** @type {string} */ cwd) => {
      const r = rt(home, cwd, ['version'], { env: { PATH: tools }, shell });
      assert.deepEqual([r.status, r.err], [0, '']);
      return r.out.split('\n');
    };
    for (const cwd of [root, path.join(root, 'src')]) {
      const [launcher, release, node] = lines(cwd);
      assert.deepEqual([launcher, release], ['launcher  4', `release   0.9.1 (this checkout's pin)  ${at}`]);
      assert.match(node, /^node {6}none that is 24 or newer \(no Node on the PATH\)/);
    }
    assert.equal(lines(absent)[1], "release   0.9.0.1 (this checkout's pin), not installed: the first command run on it fetches it");
  }
  assert.deepEqual([home, root, absent].map(tree), was);
});

// protects: code nobody released run in a pinned checkout, by a command or by rt itself (process)
test("[2750-3a2c93] a command runs the pinned release's file where the laid one was edited, and only its own words are its output", () => {
  const home = scratch('home');
  const [pin] = [install(home, '0.9.1'), install(home, '0.9.2')];
  const root = product(pin);
  const first = rt(home, root, ['says']);
  assert.deepEqual(ran(first), fromLaid(root, '0.9.1'));
  assert.match(first.err, /rational-trains is release 0\.9\.1 now: \d+ written, 0 removed\n$/);
  assert.deepEqual(rt(home, root, ['says']), { status: 0, out: first.out, err: '' });

  for (const rel of ['train/says.mjs', 'train/rt.mjs', 'lib/lay.mjs']) fs.writeFileSync(laid(root, rel), "console.log('edited');\n");
  const again = rt(home, root, ['says', '--root', '/elsewhere']);
  assert.deepEqual(ran(again), { ...fromLaid(root, '0.9.1'), args: ['--root', '/elsewhere'] });
  assert.match(again.err, /^3 of the files in rational-trains\/ differed[^]*\n {3}changed rational-trains\/train\/says\.mjs\n/);
  assert.equal(laidCheck(root, pin).state, 'ok');
  assert.deepEqual(rt(home, root, ['doctor', '--root', dir]).out, `${JSON.stringify({ ...fromLaid(root, '0.9.1', 'doctor'), args: ['--root', root, '--root', dir] })}\n`);
});

/** A curl that reads each address's last name from a folder that holds release `version`, and the pin of it. @param {string} version */
function published(version) {
  const [source, bin] = [scratch('source'), scratch('bin')];
  const pin = install(source, version);
  const at = path.join(releasesDir(source), version);
  const copy = `rational-trains-${version}-copy.tar.gz`;
  execFileSync('tar', ['-czf', path.join(source, copy), '-C', at, SYSTEM_FOLDER]);
  fs.copyFileSync(path.join(at, 'manifest.json'), path.join(source, 'manifest.json'));
  put(path.join(source, 'SHA256SUMS'), [copy, 'manifest.json'].map((name) => `${sha256(fs.readFileSync(path.join(source, name)))}  ${name}\n`).join(''));
  put(path.join(bin, 'curl'), `#!/bin/sh\nout=''\nwhile [ $# -gt 0 ]; do case $1 in -o) out=$2; shift ;; http*) name=\${1##*/} ;; esac; shift; done\necho "$name" >>'${source}/log'\n[ -f '${source}'/"$name" ] || exit 22\nif [ -n "$out" ]; then exec cp '${source}'/"$name" "$out"; fi\nexec cat '${source}'/"$name"\n`, 0o755);
  return { pin, env: { PATH: [bin, NODE_DIR, process.env.PATH].join(path.delimiter) }, asked: () => fs.existsSync(path.join(source, 'log')) };
}

// protects: a checkout run on another checkout's release, or on the newest where its own is not here yet (process)
test('[2750-2ec8e8] a pinned release that is not installed is fetched, laid and run, and each checkout runs its own', () => {
  const home = scratch('home');
  const { pin, env } = published('0.9.1');
  const [one, two] = [product(pin), product(install(home, '0.9.2'))];
  const first = rt(home, one, ['says'], { env });
  assert.deepEqual(ran(first), fromLaid(one, '0.9.1'));
  assert.match(first.err, /^rt: release 0\.9\.1 is not installed: fetching it\n/);
  assert.deepEqual(ran(rt(home, two, ['says'], { env })), fromLaid(two, '0.9.2'));
  assert.deepEqual(rt(home, one, ['says'], { env }), { ...first, err: '' });

  const none = rt(scratch('home'), one, ['says'], { env });
  assert.deepEqual([none.status, none.out], [1, '']);
  assert.match(none.err, /^rt: release 0\.9\.1 is not installed, and no installed release can fetch it\. Install the newest first: curl /);
});

// protects: a reproduction on another release that changes the checkout it is run in (process)
test('[2750-0a476a] RT_VERSION runs the release it names and leaves the laid folder as it was', () => {
  const home = scratch('home');
  const [pin] = [install(home, '0.9.1'), install(home, '0.9.2')];
  const root = product(pin);
  lay(root, pin, { home });
  fs.writeFileSync(laid(root, 'train/says.mjs'), 'edited\n');
  const was = tree(root);
  const r = rt(home, root, ['says'], { env: { RT_VERSION: '0.9.2' } });
  assert.deepEqual([ran(r).file, r.err], [path.join(releasesDir(home), '0.9.2', SYSTEM_FOLDER, 'train/says.mjs'), '']);
  assert.deepEqual(tree(root), was);
});

// protects: a command run on a folder that could not be checked, or a person with no doctor to ask why (process)
test('[2750-ecd06a] a failed lay stops a command with its reason, and the doctor still answers', () => {
  const home = scratch('home');
  const pin = install(home, '0.9.1');
  const root = product(pin);
  const from = path.join(releasesDir(home), '0.9.1', SYSTEM_FOLDER);
  /** @param {RegExp} why */
  const stops = (why) => {
    for (const name of ['says', 'setup']) {
      const r = rt(home, root, [name]);
      assert.deepEqual([r.status, r.out], [1, ''], name);
      assert.match(r.err, why, name);
      assert.equal(r.err.trimEnd().split('\n').length, 1, r.err);
    }
    const doctor = rt(home, root, ['doctor']);
    assert.deepEqual(ran(doctor), { release: '0.9.1', file: path.join(from, 'train/doctor.mjs'), args: ['--root', root], given: null });
    assert.match(doctor.err, why);
    assert.equal(fs.existsSync(path.join(root, SYSTEM_FOLDER)), false);
  };
  fs.appendFileSync(path.join(from, 'VERSION'), '\n');
  stops(/^rt(?: setup)?: .*\/VERSION is not as its release has it, so the installed release is damaged: /);
  put(path.join(root, PIN_FILE), 'RT_PIN_RELEASE=v0.9.1\n');
  stops(/^rt(?: setup)?: rational-trains\.pin: RT_PIN_MANIFEST is missing/);
});

// protects: a machine whose launcher was not renewed left on an edited, an older or another release's code, or stuck on half a lay (process)
test("[2750-a11e40] launcher 1 in a pinned checkout, laid and not laid, ends on the pinned release", () => {
  const o = { launcher: LAUNCHER_1 };
  const home = scratch('home');
  // Two releases whose modules differ: the older one's lay needs a file the pinned one does not have.
  const old = install(home, '0.9.0', { 'lib/gone.mjs': 'export {};\n', 'lib/lay.mjs': `import './gone.mjs';\n${read(own('lib/lay.mjs'))}`, 'train/says.mjs': null });
  const pin = install(home, '0.9.1');
  install(home, '0.9.2');
  const ends = (/** @type {string} */ root, /** @type {NodeJS.ProcessEnv} */ env = {}, at = home) => {
    assert.deepEqual(ran(rt(at, root, ['says'], { ...o, env })), fromLaid(root, '0.9.1'));
    assert.equal(laidCheck(root, pin).state, 'ok');
  };
  const root = product(pin);
  ends(root);
  // No edited module runs on the way, and a missing one stops nothing.
  for (const rel of ['lib/system-root.mjs', 'lib/release.mjs', 'lib/lay.mjs', 'cloud-reviewer/lib/main.mjs', 'train/says.mjs']) fs.writeFileSync(laid(root, rel), `console.log('edited');\n${read(laid(root, rel))}`);
  ends(root);
  fs.rmSync(laid(root, 'lib/pin.mjs'));
  ends(root);

  const moved = product(pin);
  lay(moved, old, { home });
  ends(moved);

  for (const command of ['says', 'lay']) {
    const half = product(pin);
    lay(half, old, { home });
    // As a lay killed after its removals leaves it.
    for (const rel of [path.join(half, LAID_MANIFEST), laid(half, 'lib/gone.mjs')]) fs.rmSync(rel);
    const healed = rt(home, half, [command], o);
    assert.equal(healed.status, 0, healed.err);
    assert.equal(laidCheck(half, pin).state, 'ok', command);
  }

  // A first lay cut off before train/: launcher 1 takes the folder for an older copy, and the documented way on finishes it.
  const cut = product(pin);
  put(laid(cut, 'lib/system-root.mjs'), read(own('lib/system-root.mjs')));
  assert.match(rt(home, cut, ['says'], o).err, /is older than rt/);
  assert.equal(rt(home, cut, ['lay'], { ...o, env: { RT_VERSION: '0.9.1' } }).status, 0);
  ends(cut);

  const { pin: far, env } = published('0.9.1');
  assert.equal(far.manifest, pin.manifest);
  const other = scratch('home');
  // Whose table has not the pinned release's command.
  install(other, '0.9.2', { 'train/rt.mjs': read(own('train/rt.mjs')) });
  ends(product(pin), env, other);
});

// protects: a pin that names nothing passed over for the newest release, and a committed copy laid over or checked (process)
test('[2750-05152a] a malformed pin stops with its file named, and a committed copy runs as it is', () => {
  const home = scratch('home');
  const pin = install(home, '0.9.1');
  const text = pinText(pin);
  const line = 'RT_PIN_RELEASE=v0.9.1\n';
  for (const bad of ['', text.replace(line, ''), text + line, `${text}RT_PIN_RELEASE=\n`, ...['0.9.1', 'v0.9', 'v0.9.1 ', '"v0.9.1"', 'v../0.9.1', 'v0.9.1\r'].map((v) => text.replace('v0.9.1', v))]) {
    const root = pinned(bad);
    for (const args of [['version'], ['says'], ['doctor']]) {
      for (const shell of SHELLS) assert.deepEqual(rt(home, root, args, { shell }), { status: 1, out: '', err: `rt: ${root}/${PIN_FILE} names no release: it needs the line RT_PIN_RELEASE=v<release>, once\n` }, JSON.stringify(bad));
    }
  }

  const copy = scratch('a copy');
  for (const [rel, body] of Object.entries(filesOf('0.8.8'))) put(laid(copy, rel), body);
  put(path.join(copy, COPY_FILE), '{}\n');
  git(copy, 'init', '-q');
  fs.appendFileSync(laid(copy, 'VERSION'), '\n');
  const was = tree(path.join(copy, SYSTEM_FOLDER));
  for (const [name, args] of [['says', []], ['doctor', ['--root', copy]]]) assert.deepEqual(rt(home, copy, [String(name)]), { status: 0, out: `${JSON.stringify({ release: '0.8.8', file: laid(copy, `train/${name}.mjs`), args, given: null })}\n`, err: '' });
  assert.equal(ran(rt(home, copy, ['setup'])).file, laid(copy, 'train/setup/wizard.mjs'));
  assert.deepEqual(tree(path.join(copy, SYSTEM_FOLDER)), was);
});

// protects: a product's CI that cannot lay before its first call, or that downloads where it asked not to (process)
test('rt lay lays the checkout it is called in or given, and with --no-fetch it downloads nothing', () => {
  const home = scratch('home');
  const { pin, env, asked } = published('0.9.1');
  install(home, '0.9.2');
  const root = product(pin);
  const refused = rt(home, root, ['lay', '--no-fetch'], { env });
  assert.deepEqual([refused.status, refused.out, asked(), fs.existsSync(path.join(root, SYSTEM_FOLDER))], [3, '', false, false]);
  assert.match(refused.err, /^lay: release 0\.9\.1 is not installed on this machine/);
  const broken = pinned('');
  for (const cwd of [home, broken]) {
    const given = rt(home, cwd, ['lay', '--root', root], { env });
    assert.deepEqual([given.status, laidCheck(root, pin).state], [0, 'ok'], given.err);
  }
  assert.deepEqual(rt(home, root, ['lay'], { env }), { status: 0, out: `${root}/${SYSTEM_FOLDER} is release 0.9.1 already: nothing was written\n`, err: '' });

  const [system, copy] = [scratch('system'), scratch('copy')];
  put(path.join(system, 'lib/system-root.mjs'), '');
  put(laid(copy, 'lib/system-root.mjs'), '');
  put(path.join(copy, COPY_FILE), '{}\n');
  for (const at of [system, copy]) {
    git(at, 'init', '-q');
    const was = tree(at);
    assert.deepEqual(rt(home, at, ['lay']), { status: 0, out: `${at} has no ${PIN_FILE}: there is nothing to lay\n`, err: '' });
    assert.deepEqual(tree(at), was);
  }
});

// protects: a second first install in a product that is on a pin, or a wizard started from a folder nobody checked (process)
test('rt setup in a pinned product lays its release and starts its wizard, wherever it is called', () => {
  const home = scratch('home');
  const [pin] = [install(home, '0.9.1'), install(home, '0.9.2')];
  const root = product(pin);
  const wizard = (/** @type {string[]} */ args) => ({ release: '0.9.1', file: laid(root, 'train/setup/wizard.mjs'), args, given: null });
  assert.deepEqual(ran(rt(home, root, ['setup', '--quick'])), wizard(['--quick']));
  fs.writeFileSync(laid(root, 'train/setup/wizard.mjs'), "console.log('edited');\n");
  assert.deepEqual(ran(rt(home, home, ['setup', '--root', root])), wizard(['--root', root]));
});

/** This release's own rt.mjs, as a launcher of a machine whose newest release it is hands a checkout over. @param {string} home @param {string} checkout @param {string[]} args @returns {Said} */
function newest(home, checkout, ...args) {
  const r = spawnSync(process.execPath, [own('train/rt.mjs'), `--checkout=${checkout}`, ...args], { cwd: checkout, env: { ...process.env, RT_VERSION: undefined, RT_PRODUCT_ROOT: undefined, HOME: home }, encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

// protects: a pinned checkout's command answered by the release the launcher happened to start (process)
test("another release's rt.mjs sends a pinned checkout's command on to the pinned release, installed or only laid", () => {
  const home = scratch('home');
  const pin = install(home, '0.9.1');
  const root = product(pin);
  // This release's table has no such command: the pinned one's has.
  assert.deepEqual(ran(newest(home, root, 'says', 'a b')), { ...fromLaid(root, '0.9.1'), args: ['a b'] });
  assert.equal(laidCheck(root, pin).state, 'ok');

  // The release removed from the machine, and the folder it was laid into whole.
  const bare = scratch('home');
  assert.deepEqual(newest(bare, root, 'doctor'), { status: 0, out: `${JSON.stringify(fromLaid(root, '0.9.1', 'doctor'))}\n`, err: '' });
  const unknown = newest(bare, root, 'says');
  assert.deepEqual([unknown.status, unknown.out], [2, '']);
  assert.match(unknown.err, /^rt: this release has no command 'says'\n/);
  assert.deepEqual(newest(bare, root, 'lay', '--no-fetch'), { status: 0, out: `${root}/${SYSTEM_FOLDER} is release 0.9.1 already: nothing was written\n`, err: '' });
});

// protects: a setup that installs a second copy into a product on a pin or with one, or that writes into a folder that is no product (process)
test("this release's rt setup starts the wizard the product holds, the pinned one laid first, and its own first install only where there is none", () => {
  const home = scratch('home');
  const root = product(install(home, '0.9.1'));
  const wizard = (/** @type {string} */ at, /** @type {string[]} */ args) => ({ release: '0.9.1', file: laid(at, 'train/setup/wizard.mjs'), args, given: null });
  assert.deepEqual(ran(newest(home, root, 'setup', '--quick')), wizard(root, ['--quick']));

  const copy = scratch('a copy');
  put(laid(copy, 'train/setup/wizard.mjs'), says('0.9.1'));
  put(path.join(copy, COPY_FILE), '{}\n');
  git(copy, 'init', '-q');
  // The product named wins over the checkout it is called in.
  assert.deepEqual(ran(newest(home, root, 'setup', '--root', copy)), wizard(copy, ['--root', copy]));

  const empty = scratch('no product');
  const refused = newest(home, empty, 'setup');
  assert.equal(refused.status, 2, refused.out + refused.err);
  assert.deepEqual(fs.readdirSync(empty), []);

  put(path.join(root, PIN_FILE), 'RT_PIN_RELEASE=v0.9.1\n');
  const unread = newest(home, root, 'setup');
  assert.deepEqual([unread.status, unread.out], [1, '']);
  assert.match(unread.err, /^rt setup: rational-trains\.pin: RT_PIN_MANIFEST is missing/);
});
