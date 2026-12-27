// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { hashes, LAUNCHER_FILES } from '../copy-integrity.mjs';
import { copySystem } from './fixtures/product.mjs';
import { LAID_MANIFEST, laidCheck, sha256 } from '../../lib/laid.mjs';
import { lay } from '../../lib/lay.mjs';
import { tryHold } from '../../lib/lock.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../../lib/pin.mjs';
import { pollUntil } from '../../lib/supervise.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';

/** @typedef {import('../../lib/pin.mjs').Pin} Pin */

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lay-2749-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const LIMIT_MS = 120_000;
const LAY = path.join(systemRoot(), 'lib/lay.mjs');
const scratch = (/** @type {string} */ name) => fs.mkdtempSync(path.join(dir, `${name}-`));
/** @param {string} file @param {string} text @param {number} [mode] */
function put(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode === undefined ? undefined : { mode });
}
/** @param {string} cwd @param {string[]} args */
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** @param {string} root @param {string} rel */
const laid = (root, rel) => path.join(root, SYSTEM_FOLDER, rel);

/** @type {Record<string, string>} */
const OLD = { VERSION: '0.9.0\n', 'bin/rt': '#!/bin/sh\necho 0.9.0\n', 'lib/a.mjs': 'export const a = 0;\n', 'lib/gone.mjs': 'export const gone = 0;\n', 'zz/last.mjs': 'export const last = 0;\n' };
/** @type {Record<string, string>} */
const NEW = { VERSION: '0.9.1\n', 'bin/rt': '#!/bin/sh\necho 0.9.1\n', 'lib/a.mjs': 'export const a = 1;\n', 'lib/deep/b.mjs': 'export const b = 1;\n', 'zz/last.mjs': 'export const last = 1;\n' };

/** @param {string} version @param {Record<string, string>} files from the product's root → sha256 */
const manifestText = (version, files) => `${JSON.stringify({ name: SYSTEM_FOLDER, version, tag: `v${version}`, commit: 'c0ffee1234567', files }, null, 2)}\n`;
/** @param {string} version @param {string} manifest @returns {Pin} */
const pinOf = (version, manifest) => ({ release: version, manifest: sha256(manifest), source: PUBLIC_SOURCE });

/** A release as bin/install.sh lays it under `home`, and the pin that names it. @param {string} home @param {string} version @param {Record<string, string>} files @returns {Pin} */
function release(home, version, files) {
  const at = path.join(releasesDir(home), version);
  for (const [rel, text] of Object.entries(files)) put(laid(at, rel), text, rel.startsWith('bin/') ? 0o755 : 0o644);
  const manifest = manifestText(version, Object.fromEntries(Object.entries(files).map(([rel, text]) => [`${SYSTEM_FOLDER}/${rel}`, sha256(text)])));
  put(path.join(at, 'manifest.json'), manifest);
  return pinOf(version, manifest);
}

/** A product's checkout with its pin and what it ignores committed. @param {Pin} pin @param {string} [ignore] */
function product(pin, ignore = `${IGNORE_LINE}\n`) {
  const root = scratch('product');
  put(path.join(root, '.gitignore'), ignore);
  put(path.join(root, PIN_FILE), pinText(pin));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'the pin');
  return root;
}

/** Every entry under `at`: its kind, mode and time, and a file's bytes. @param {string} at @returns {string[]} */
const tree = (at) =>
  ['', .../** @type {string[]} */ (fs.readdirSync(at, { recursive: true })).sort()].map((rel) => {
    const file = path.join(at, rel);
    const s = fs.lstatSync(file);
    return [rel, s.mode.toString(8), s.isSymbolicLink() ? fs.readlinkSync(file) : s.isFile() ? `${s.mtimeMs} ${s.ino} ${sha256(fs.readFileSync(file))}` : 'folder'].join(' ');
  });

/** @param {string} root @param {Pin} pin @param {Parameters<typeof lay>[2]} o */
function said(root, pin, o) {
  /** @type {string[]} */
  const lines = [];
  return { ...lay(root, pin, { ...o, log: (line) => lines.push(line) }), lines };
}

/** lib/lay.mjs as a command. @param {string[]} args @param {{ home: string, script?: string, cwd?: string, env?: NodeJS.ProcessEnv }} o */
function command(args, { home, script = LAY, cwd = dir, env = {} }) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, env: { ...process.env, ...env, HOME: home }, encoding: 'utf8', timeout: LIMIT_MS });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** It, started and watched, with `preload` run before it. @param {string} root @param {string} home @param {{ preload?: string, env?: NodeJS.ProcessEnv }} [o] */
function started(root, home, { preload = '', env = {} } = {}) {
  const file = path.join(scratch('preload'), 'preload.mjs');
  put(file, preload);
  const child = spawn(process.execPath, ['--import', pathToFileURL(file).href, LAY, '--root', root], { cwd: dir, env: { ...process.env, ...env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  const heard = { out: '', err: '' };
  child.stdout.on('data', (d) => (heard.out += d));
  child.stderr.on('data', (d) => (heard.err += d));
  const ended = once(child, 'close', { signal: AbortSignal.timeout(LIMIT_MS) }).then(([code, signal]) => ({ code, signal, ...heard }));
  return { ended, heard };
}

// protects: a pinned checkout run with a file, an executable bit or a module of its release missing, or its files in a commit (process)
test('[2749-46ee80] the installed release lays all of itself into a pinned checkout that has none of it, and what it laid runs there', () => {
  const home = scratch('home');
  const at = path.join(releasesDir(home), '0.9.9');
  copySystem(path.join(at, SYSTEM_FOLDER), { tests: false });
  const files = hashes(at);
  assert.ok(files.size > 500, `${files.size} files`);
  const manifest = manifestText('0.9.9', Object.fromEntries(files));
  put(path.join(at, 'manifest.json'), manifest);
  const root = product(pinOf('0.9.9', manifest));

  assert.deepEqual(command(['--root', root], { home, script: laid(at, 'lib/lay.mjs') }), { code: 0, out: `${root}/${SYSTEM_FOLDER} is release 0.9.9 now: ${files.size} written, 0 removed\n`, err: '' });
  const runs = (/** @type {string} */ from) => [...files.keys()].filter((rel) => fs.statSync(path.join(from, rel)).mode & 0o100);
  for (const [rel, sha] of files) assert.equal(sha256(fs.readFileSync(path.join(root, rel))), sha, rel);
  assert.ok(runs(at).includes(`${SYSTEM_FOLDER}/bin/install.sh`));
  assert.deepEqual(runs(root), runs(at));
  assert.equal(fs.readFileSync(path.join(root, LAID_MANIFEST), 'utf8'), manifest);
  assert.equal(git(root, 'status', '--porcelain', '--untracked-files=all'), '');
  assert.deepEqual(command([], { home, script: laid(root, 'lib/lay.mjs'), cwd: root }), { code: 0, out: `${root}/${SYSTEM_FOLDER} is release 0.9.9 already: nothing was written\n`, err: '' });
});

// protects: an edit that stays in a laid folder, or goes with no word of it, and a lay that writes when nothing differs (integration)
test('[2749-ac72c9] an edited, a missing and an extra file are put right and named, and the second call writes nothing', () => {
  const home = scratch('home');
  const pin = release(home, '0.9.1', NEW);
  const root = product(pin);
  assert.deepEqual(said(root, pin, { home }).lines, [`${root}/${SYSTEM_FOLDER} is release 0.9.1 now: 5 written, 0 removed`], 'a first lay replaces nothing');

  fs.appendFileSync(laid(root, 'lib/a.mjs'), '// mine\n');
  fs.rmSync(laid(root, 'VERSION'));
  put(laid(root, 'notes/mine/keep.md'), 'mine\n');
  const { state, manifest, ...differs } = laidCheck(root, pin);
  assert.deepEqual([state, manifest?.version, differs], ['differs', '0.9.1', { changed: ['rational-trains/lib/a.mjs'], added: ['rational-trains/notes/mine/keep.md'], missing: ['rational-trains/VERSION'] }]);
  assert.deepEqual(said(root, pin, { home }), {
    state: 'laid', release: '0.9.1', wrote: ['rational-trains/VERSION', 'rational-trains/lib/a.mjs'], removed: ['rational-trains/notes/mine/keep.md'],
    lines: [
      '3 of the files in rational-trains/ differed, and are laid again as release 0.9.1 has them:', '   changed rational-trains/lib/a.mjs', '   added rational-trains/notes/mine/keep.md', '   missing rational-trains/VERSION',
      `${root}/${SYSTEM_FOLDER} is release 0.9.1 now: 2 written, 1 removed`,
    ],
  });
  assert.deepEqual([laidCheck(root, pin).state, fs.existsSync(laid(root, 'notes'))], ['ok', false]);

  // An edit written into the folder's own manifest too, then a manifest that is none: neither goes without its name.
  fs.appendFileSync(laid(root, 'lib/a.mjs'), '// mine\n');
  const whole = fs.readFileSync(path.join(root, LAID_MANIFEST), 'utf8');
  fs.writeFileSync(path.join(root, LAID_MANIFEST), whole.replace(sha256(NEW['lib/a.mjs']), sha256(fs.readFileSync(laid(root, 'lib/a.mjs')))));
  assert.deepEqual(said(root, pin, { home }).lines.slice(1, -1), ['   changed rational-trains/manifest.json', '   changed rational-trains/lib/a.mjs']);
  fs.writeFileSync(path.join(root, LAID_MANIFEST), 'mine\n');
  assert.deepEqual(said(root, pin, { home }).lines.slice(1), ['   changed rational-trains/manifest.json', `${root}/${SYSTEM_FOLDER} is release 0.9.1 now: 0 written, 0 removed`]);

  const before = tree(path.join(root, SYSTEM_FOLDER));
  assert.deepEqual(said(root, pin, { home }), { state: 'current', release: '0.9.1', wrote: [], removed: [], lines: [] });
  assert.deepEqual(tree(path.join(root, SYSTEM_FOLDER)), before);
});

// protects: a hard link, by which one edit changes the installed release and every checkout of it (integration)
test('[2749-b4a2da] a file edited in place in one laid folder leaves the installed release and another checkout as they were', () => {
  const home = scratch('home');
  const pin = release(home, '0.9.1', NEW);
  const [one, two] = [product(pin), product(pin)];
  for (const root of [one, two]) lay(root, pin, { home });
  const kept = () => [releasesDir(home), path.join(two, SYSTEM_FOLDER)].flatMap(tree);
  const before = kept();
  for (const rel of Object.keys(NEW)) fs.writeFileSync(laid(one, rel), 'edited\n', { flag: 'r+' });
  fs.writeFileSync(path.join(one, LAID_MANIFEST), 'edited\n', { flag: 'r+' });
  assert.deepEqual(kept(), before);
  assert.deepEqual([laidCheck(one, pin).state, laidCheck(two, pin).state], ['differs', 'ok']);
});

/** A checkout on 0.9.0, whole, whose pin names 0.9.1, installed beside it: every file that differs is still to be written. */
function moving() {
  const home = scratch('home');
  const [old, pin] = [release(home, '0.9.0', OLD), release(home, '0.9.1', NEW)];
  const root = product(pin);
  lay(root, old, { home });
  return { home, root, pin, old, from: path.join(releasesDir(home), '0.9.1') };
}
/** @typedef {ReturnType<typeof moving>} Moving */

/** Refused with `why`, in one line, and nothing under rational-trains/ or where it leads is touched. @param {string} name @param {Moving & { also?: string }} m @param {RegExp} why @param {Pin | null} [pin] */
function refuses(name, { home, root, pin: named, also }, why, pin = named) {
  const at = () => [path.join(root, SYSTEM_FOLDER), ...(also ? [also] : [])].flatMap(tree);
  const before = at();
  assert.throws(() => lay(root, pin, { home, fetch: false }), (/** @type {any} */ e) => {
    assert.equal(e.name, 'LayError', `${name}: ${e.stack}`);
    assert.match(e.message, why, name);
    assert.ok(!e.message.includes('\n'), `${name}: one line`);
    return true;
  }, name);
  assert.deepEqual(at(), before, name);
}

// protects: a laid folder made of files no pin vouches for, committed with a car's work, or written through a link into another place (integration)
test('[2749-1a347b] what is not the pin\'s, damaged, tracked, not ignored or a link is refused with the folder as it was', () => {
  const swapped = moving();
  fs.appendFileSync(path.join(swapped.from, 'manifest.json'), '\n');
  const now = sha256(fs.readFileSync(path.join(swapped.from, 'manifest.json')));
  refuses("a manifest that is not the pin's", swapped, new RegExp(`the installed release 0\\.9\\.1 is not the one rational-trains\\.pin names: its manifest\\.json is sha256:${now}, and the pin's is sha256:${swapped.pin.manifest}: nothing is written; where the pin is right, remove .*/versions/0\\.9\\.1, then run this again`));

  const edited = moving();
  fs.appendFileSync(laid(edited.from, 'lib/a.mjs'), ' ');
  refuses('a damaged installed file', edited, /versions\/0\.9\.1\/rational-trains\/lib\/a\.mjs is not as its release has it, so the installed release is damaged: .*remove .*\/versions\/0\.9\.1, then run this again/);
  const short = moving();
  fs.rmSync(laid(short.from, 'lib/a.mjs'));
  refuses('an installed file that is gone', short, /lib\/a\.mjs is not there, so the installed release is damaged/);

  const mixed = moving();
  refuses("a release with the laid one's digest", mixed, /^rational-trains\.pin names release 0\.9\.2 with the digest of release 0\.9\.0: nothing is written/, { ...mixed.old, release: '0.9.2' });
  refuses("an installed release with another one's digest", mixed, /^rational-trains\.pin names release 0\.9\.0 with the digest of release 0\.9\.1: nothing is written/, { ...mixed.pin, release: '0.9.0' });

  const tracked = moving();
  git(tracked.root, 'add', '-f', `${SYSTEM_FOLDER}/VERSION`);
  refuses('a folder git tracks', tracked, /git tracks rational-trains\/ in .*: take it out of git \(git rm -r --cached rational-trains\)/);
  const open = moving();
  put(path.join(open.root, '.gitignore'), '*.json\n');
  refuses('one git does not ignore', open, /git does not ignore rational-trains\/ in .*: add the line \/rational-trains\/ to its \.gitignore/);

  const linked = moving();
  const elsewhere = scratch('elsewhere');
  put(path.join(elsewhere, 'a.mjs'), 'theirs\n');
  fs.rmSync(laid(linked.root, 'lib'), { recursive: true });
  fs.symlinkSync(elsewhere, laid(linked.root, 'lib'));
  refuses('a link on the way', { ...linked, also: elsewhere }, /rational-trains\/lib is a symbolic link, and nothing is written through one: .*remove it, then run this again/);
  const whole = moving();
  const moved = path.join(scratch('elsewhere'), 'laid');
  fs.renameSync(path.join(whole.root, SYSTEM_FOLDER), moved);
  fs.symlinkSync(moved, path.join(whole.root, SYSTEM_FOLDER));
  refuses('the folder itself a link', { ...whole, also: moved }, /rational-trains is a symbolic link, and nothing is written through it/);
  assert.equal(laidCheck(whole.root, whole.old).state, 'differs', 'never read through it either');

  const none = moving();
  refuses('no pin', none, /has no rational-trains\.pin, so no release is named/, null);
  const own = moving();
  put(path.join(own.root, 'lib/system-root.mjs'), '');
  fs.rmSync(path.join(own.root, SYSTEM_FOLDER), { recursive: true });
  assert.throws(() => lay(own.root, own.pin, { home: own.home }), /is the system's own checkout, which runs its own tree/);
  assert.equal(fs.existsSync(path.join(own.root, SYSTEM_FOLDER)), false);
});

// protects: a manifest that names a file outside the laid folder, or one the check never sees, written there (integration)
test('a manifest that names anything but files of its own folder is refused, though the pin names it', () => {
  for (const rel of ['rational-trains/../outside.mjs', '/etc/outside', 'outside.mjs', 'rational-trains/node_modules/x/index.js', LAID_MANIFEST]) {
    const m = moving();
    const text = manifestText('0.9.1', { [rel]: sha256('x\n') });
    put(path.join(m.from, 'manifest.json'), text);
    put(path.join(m.from, 'outside.mjs'), 'x\n');
    refuses(rel, m, /manifest\.json does not name files under rational-trains\/ alone/, pinOf('0.9.1', text));
    assert.equal(fs.existsSync(path.join(m.root, 'outside.mjs')), false);
  }
  const m = moving();
  put(path.join(m.from, 'manifest.json'), 'not json\n');
  refuses('no manifest at all', m, /does not name files/, pinOf('0.9.1', 'not json\n'));
});

// protects: a refusal met half way, after the first files were already replaced (integration)
test('[2749-32ea3a] a damaged source late in the order, or a link met late, leaves the whole destination, its manifest included', () => {
  const damaged = moving();
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(damaged.from, 'manifest.json'), 'utf8')).files).at(-1), 'rational-trains/zz/last.mjs');
  fs.appendFileSync(laid(damaged.from, 'zz/last.mjs'), ' ');
  refuses('the last source', damaged, /zz\/last\.mjs is not as its release has it/);

  const linked = moving();
  const elsewhere = path.join(scratch('elsewhere'), 'last.mjs');
  fs.renameSync(laid(linked.root, 'zz/last.mjs'), elsewhere);
  fs.symlinkSync(elsewhere, laid(linked.root, 'zz/last.mjs'));
  refuses('the last file of the folder', { ...linked, also: path.dirname(elsewhere) }, /zz\/last\.mjs is a symbolic link/);
  const manifest = moving();
  const kept = path.join(scratch('elsewhere'), 'manifest.json');
  fs.renameSync(path.join(manifest.root, LAID_MANIFEST), kept);
  fs.symlinkSync(kept, path.join(manifest.root, LAID_MANIFEST));
  refuses('the manifest', { ...manifest, also: path.dirname(kept) }, /manifest\.json is a symbolic link/);

  assert.equal(laidCheck(damaged.root, damaged.old).state, 'ok');
});

const SAYS_LOCK = "import fs from 'node:fs';\nconst open = fs.openSync;\nfs.openSync = (file, ...rest) => {\n  if (String(file).endsWith('rt-lay.lock')) process.stderr.write('at the lock\\n');\n  return open(file, ...rest);\n};\n";
/** @param {ReturnType<typeof started>[]} lays each with SAYS_LOCK */
async function atLock(lays) {
  const waiting = await pollUntil(() => (lays.every((c) => c.heard.err.includes('at the lock\n')) ? true : null), { timeoutMs: LIMIT_MS, everyMs: 20 });
  assert.equal(waiting.timedOut, false);
}

// protects: two processes that write one folder at once, each over the other's files (process)
test('[2749-c5ca09] two calls that wait at the lock together lay once: the second finds the folder whole', async () => {
  const home = scratch('home');
  const pin = release(home, '0.9.1', NEW);
  const root = product(pin);
  const held = tryHold(path.join(root, '.git/rt-lay.lock'));
  assert.ok(held !== null);
  const both = [started(root, home, { preload: SAYS_LOCK }), started(root, home, { preload: SAYS_LOCK })];
  await atLock(both);
  assert.equal(fs.existsSync(path.join(root, SYSTEM_FOLDER)), false, 'neither writes while the lock is held');
  fs.closeSync(held);
  const ends = await Promise.all(both.map((c) => c.ended));
  assert.deepEqual(ends.map((e) => e.code), [0, 0], ends.map((e) => e.err).join('\n'));
  const at = `${root}/${SYSTEM_FOLDER} is release 0.9.1`;
  assert.deepEqual(ends.map((e) => e.out).sort(), [`${at} already: nothing was written\n`, `${at} now: 5 written, 0 removed\n`]);
  assert.equal(laidCheck(root, pin).state, 'ok');
});

// protects: a lay that says its release is laid where the checkout moved to another while it waited (process)
test('a lay whose release is whole once the lock is free still refuses where the checkout pins another by then', async () => {
  const { home, root, pin, old, from } = moving();
  const held = tryHold(path.join(root, '.git/rt-lay.lock'));
  assert.ok(held !== null);
  const waits = started(root, home, { preload: SAYS_LOCK });
  await atLock([waits]);
  fs.rmSync(path.join(root, SYSTEM_FOLDER), { recursive: true });
  fs.cpSync(path.join(from, SYSTEM_FOLDER), path.join(root, SYSTEM_FOLDER), { recursive: true });
  fs.copyFileSync(path.join(from, 'manifest.json'), path.join(root, LAID_MANIFEST));
  assert.equal(laidCheck(root, pin).state, 'ok');
  put(path.join(root, PIN_FILE), pinText(old));
  fs.closeSync(held);
  const { code, out, err } = await waits.ended;
  assert.deepEqual([code, out], [1, ''], err);
  assert.match(err, /rational-trains\.pin in .* changed while this waited: it named release 0\.9\.1 \(.*\), and names release 0\.9\.0 \(.*\) now\. Nothing is written; run this again/);
});

// protects: a folder half of one release and half of another taken for whole, or left so for good (process)
test('[2749-c5ca09] a lay killed half way reads as different, and the next one lays it whole with nothing left over', async () => {
  const { home, root, pin, old } = moving();
  const preload = "import fs from 'node:fs';\nconst rename = fs.renameSync;\nlet left = 2;\nfs.renameSync = (from, to) => (left-- ? rename(from, to) : process.kill(process.pid, 'SIGKILL'));\n";
  const { signal, err } = await started(root, home, { preload }).ended;
  assert.equal(signal, 'SIGKILL', err);
  const files = /** @type {string[]} */ (fs.readdirSync(path.join(root, SYSTEM_FOLDER), { recursive: true }));
  assert.deepEqual([files.includes('manifest.json'), files.filter((f) => /\.\d+$/.test(f)).length], [false, 1], files.join(', '));
  assert.deepEqual([laidCheck(root, pin).state, laidCheck(root, old).state], ['differs', 'differs']);

  assert.equal(lay(root, pin, { home }).state, 'laid');
  assert.equal(laidCheck(root, pin).state, 'ok');
  const whole = product(pin);
  lay(whole, pin, { home });
  const names = (/** @type {string} */ at) => fs.readdirSync(path.join(at, SYSTEM_FOLDER), { recursive: true }).sort();
  assert.deepEqual(names(root), names(whole));
});

// protects: the files of another folder replaced and removed through a link put in place while a lay waits, downloads or writes (process)
test('a link that takes the place of a folder after the first look is not written through', () => {
  const m = published();
  const old = release(m.home, '0.9.0', OLD);
  /** @param {(root: string) => string} place what becomes a link @param {RegExp} when the line said just before @param {RegExp} why */
  const swaps = (place, when, why) => {
    const root = product(m.pin);
    lay(root, old, { home: m.home });
    fs.appendFileSync(laid(root, 'VERSION'), 'mine\n');
    const theirs = path.join(scratch('theirs'), 'folder');
    /** @type {string[]} */
    let before = [];
    const log = (/** @type {string} */ line) => {
      if (before.length || !when.test(line)) return;
      fs.renameSync(place(root), theirs);
      fs.symlinkSync(theirs, place(root));
      before = tree(theirs);
    };
    assert.throws(() => lay(root, m.pin, { home: m.home, env: m.env, log }), (/** @type {any} */ e) => e.name === 'LayError' && why.test(e.message));
    assert.ok(before.length, 'the folder was swapped');
    assert.deepEqual(tree(theirs), before);
  };
  swaps((root) => path.join(root, SYSTEM_FOLDER), /^fetching/, /rational-trains is a symbolic link, and nothing is written through it: nothing is changed/);
  swaps((root) => path.join(root, SYSTEM_FOLDER), /^1 of the files/, /is laid in part \(.*rational-trains became a symbolic link meanwhile\): run this again/);
  swaps((root) => laid(root, 'lib'), /^1 of the files/, /is laid in part \(.*rational-trains\/lib became a symbolic link meanwhile\)/);
  // Nothing is removed from zz/: only a write meets this link.
  swaps((root) => laid(root, 'zz'), /^1 of the files/, /is laid in part \(.*rational-trains\/zz became a symbolic link meanwhile\)/);
});

// protects: a check that stops with an error because another process is laying the folder it reads (integration)
test('a file that becomes a folder between the listing and the read is a difference, never an error', (t) => {
  const home = scratch('home');
  const pin = release(home, '0.9.1', { ...NEW, 'tool/index.mjs': 'a folder\n' });
  const root = product(pin);
  lay(root, pin, { home });
  fs.rmSync(laid(root, 'tool'), { recursive: true });
  put(laid(root, 'tool'), 'a file\n');
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (/** @type {any} */ file, /** @type {any} */ options) => {
    if (file === laid(root, 'tool') && fs.statSync(file).isFile()) {
      fs.rmSync(file);
      fs.mkdirSync(file);
    }
    return read(file, options);
  });
  const { state, changed, added, missing } = laidCheck(root, pin);
  assert.deepEqual([state, changed, added, missing], ['differs', [], ['rational-trains/tool'], ['rational-trains/tool/index.mjs']]);
  assert.equal(fs.statSync(laid(root, 'tool')).isDirectory(), true, 'the file was swapped');
});

/** curl as bin/install.sh calls it: an address is a file under $SOURCE, each one asked for kept in its log. */
const CURL = `#!/bin/sh
out=''
while [ $# -gt 0 ]; do
  case $1 in
    -o) out=$2; shift 2 ;;
    --proto | --connect-timeout | --retry) shift 2 ;;
    -*) shift ;;
    *) url=$1; shift ;;
  esac
done
printf '%s\\n' "\${url##*/}" >>"$SOURCE/log"
[ -z "$out" ] || exec cp "$SOURCE/\${url##*/}" "$out"
exec cat "$SOURCE/\${url##*/}"
`;

/** A machine with no release on it, and 0.9.1 where its curl reads. */
function published() {
  const [home, source, bin] = [scratch('home'), scratch('source'), scratch('bin')];
  put(path.join(bin, 'curl'), CURL, 0o755);
  const pin = release(source, '0.9.1', NEW);
  const made = path.join(releasesDir(source), '0.9.1');
  const copy = 'rational-trains-0.9.1-copy.tar.gz';
  execFileSync('tar', ['-czf', path.join(source, copy), '-C', made, SYSTEM_FOLDER]);
  fs.copyFileSync(path.join(made, 'manifest.json'), path.join(source, 'manifest.json'));
  put(path.join(source, 'SHA256SUMS'), [copy, 'manifest.json'].map((name) => `${sha256(fs.readFileSync(path.join(source, name)))}  ${name}\n`).join(''));
  const env = { ...process.env, SOURCE: source, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const asked = () => (fs.existsSync(path.join(source, 'log')) ? fs.readFileSync(path.join(source, 'log'), 'utf8').trim().split('\n') : []);
  return { home, source, pin, env, asked, root: product(pin) };
}

// protects: a pin that names a release nobody installed: never laid, or fetched where no download was allowed (process)
test('[2749-c0ca78] a release that is not installed is fetched by the installer, and with fetch off, or from another source, it is refused', () => {
  const m = published();
  const refused = (/** @type {Parameters<typeof lay>[2]} */ o, /** @type {RegExp} */ why, /** @type {boolean} */ notInstalled, pin = m.pin) =>
    assert.throws(() => lay(m.root, pin, { home: m.home, env: m.env, ...o }), (/** @type {any} */ e) => e.name === 'LayError' && why.test(e.message) && !e.message.includes('\n') && e.notInstalled === notInstalled);
  refused({ fetch: false }, /^release 0\.9\.1 is not installed on this machine/, true);
  refused({}, /takes it from example-owner\/example-repo, where the installer reads rational-delivery\/rational-trains alone/, false, { ...m.pin, source: 'example-owner/example-repo' });
  assert.deepEqual([m.asked(), fs.existsSync(path.join(m.root, SYSTEM_FOLDER))], [[], false]);

  fs.renameSync(path.join(m.source, 'SHA256SUMS'), path.join(m.source, 'aside'));
  refused({}, /^release 0\.9\.1 is not installed: https:.*SHA256SUMS could not be read: nothing is laid; run this again/, false);
  assert.equal(fs.existsSync(path.join(m.root, SYSTEM_FOLDER)), false);
  fs.renameSync(path.join(m.source, 'aside'), path.join(m.source, 'SHA256SUMS'));

  const { lines, ...ended } = said(m.root, m.pin, { home: m.home, env: m.env });
  assert.deepEqual([ended.state, ended.wrote.length, lines], ['laid', 5, ['fetching 0.9.1', `${m.root}/${SYSTEM_FOLDER} is release 0.9.1 now: 5 written, 0 removed`]]);
  assert.equal(laidCheck(m.root, m.pin).state, 'ok');
  assert.equal(fs.existsSync(path.join(m.home, '.local/bin')), false, 'the launcher is not touched');
  assert.equal(lay(product(m.pin), m.pin, { home: m.home, env: m.env, fetch: false }).state, 'laid', 'installed now');
});

// protects: a lay that fails because the hub happens to be fetching (process)
test('a lay waits out another install, then fetches its own', async () => {
  const m = published();
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' });
  put(path.join(m.home, '.local/share/rational-trains/install.lock/pid'), `${other.pid}\n`);
  const run = started(m.root, m.home, { env: m.env });
  // The installer reads the sums before it asks for the lock, so a second reading follows a first refusal.
  const again = await pollUntil(() => (m.asked().filter((name) => name === 'SHA256SUMS').length > 1 ? true : null), { timeoutMs: LIMIT_MS, everyMs: 50 });
  other.kill('SIGKILL');
  assert.equal(again.timedOut, false, run.heard.err);
  assert.deepEqual(await run.ended, { code: 0, signal: null, out: `fetching 0.9.1\n${m.root}/${SYSTEM_FOLDER} is release 0.9.1 now: 5 written, 0 removed\n`, err: '' });
});

// protects: a move to a release where a file is now a folder stopped for good, and an edit lost among the files the move replaces (integration)
test('from one release to the next a file may become a folder and a folder a file, and only what was edited is named, 20 files at most', () => {
  const home = scratch('home');
  const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`docs/${String(i).padStart(2, '0')}.md`, `${i}\n`]));
  const old = release(home, '0.9.0', { ...OLD, ...many, tool: 'a file\n', 'part/one.mjs': '1\n', 'part/two/three.mjs': '3\n' });
  const pin = release(home, '0.9.1', { ...NEW, ...Object.fromEntries(Object.keys(many).map((rel) => [rel, 'new\n'])), 'tool/index.mjs': 'a folder\n', part: 'a file\n' });
  const root = product(pin);
  lay(root, old, { home });
  fs.appendFileSync(laid(root, 'docs/07.md'), 'mine\n');
  fs.mkdirSync(laid(root, 'part/empty'));
  const { lines, removed } = said(root, pin, { home });
  assert.deepEqual(lines.slice(0, -1), ['1 of the files in rational-trains/ differed, and are laid again as release 0.9.1 has them:', '   changed rational-trains/docs/07.md']);
  assert.deepEqual(removed.toSorted(), ['lib/gone.mjs', 'part/one.mjs', 'part/two/three.mjs', 'tool'].map((rel) => `${SYSTEM_FOLDER}/${rel}`));
  assert.deepEqual([laidCheck(root, pin).state, fs.readFileSync(laid(root, 'part'), 'utf8'), fs.readFileSync(laid(root, 'tool/index.mjs'), 'utf8')], ['ok', 'a file\n', 'a folder\n']);

  fs.rmSync(path.join(root, LAID_MANIFEST));
  put(path.join(root, LAID_MANIFEST, 'mine.md'), 'mine\n');
  assert.deepEqual([lay(root, pin, { home }).removed, laidCheck(root, pin).state], [['rational-trains/manifest.json/mine.md'], 'ok'], "a folder in the manifest's own place");

  for (const rel of Object.keys(many)) fs.appendFileSync(laid(root, rel), 'mine\n');
  const again = said(root, pin, { home }).lines;
  assert.deepEqual([again.length, again[0].slice(0, 2), again.at(-2)], [23, '25', '   … and 5 more']);
});

// protects: the packages a person installed there, or a cloud run's own inputs, taken for edits and removed (integration)
test("node_modules and the launcher's files are neither checked nor removed, and an executable bit that was lost comes back", () => {
  const home = scratch('home');
  const pin = release(home, '0.9.1', NEW);
  const root = product(pin);
  lay(root, pin, { home });
  const theirs = [laid(root, 'node_modules/x/index.js'), laid(root, 'lib/node_modules/y.js'), path.join(root, LAUNCHER_FILES[0])];
  for (const file of theirs) put(file, 'theirs\n');
  fs.symlinkSync(home, laid(root, 'node_modules/linked'));
  assert.equal(lay(root, pin, { home }).state, 'current');
  fs.chmodSync(laid(root, 'bin/rt'), 0o644);
  fs.rmSync(laid(root, 'VERSION'));
  assert.deepEqual(lay(root, pin, { home }).wrote, ['rational-trains/VERSION', 'rational-trains/bin/rt']);
  assert.equal(fs.statSync(laid(root, 'bin/rt')).mode & 0o100, 0o100);
  assert.deepEqual(theirs.map((file) => fs.readFileSync(file, 'utf8')), theirs.map(() => 'theirs\n'));
});

// protects: a cloud run's static adapters, copied beside their record, taken for a changed folder and removed, or a file hidden among them (integration)
test('in a tree with no git the static adapters their record names are not counted, and one more file is', () => {
  const home = scratch('home');
  const pin = release(home, '0.9.1', NEW);
  const root = scratch('bundle');
  lay(root, pin, { home });
  put(laid(root, 'ci/static-adapters.json'), JSON.stringify({ files: ['own/lint.mjs'] }));
  put(laid(root, 'ci/static-adapters/own/lint.mjs'), 'theirs\n');
  assert.equal(laidCheck(root, pin).state, 'ok');
  put(laid(root, 'ci/static-adapters/own/more.mjs'), 'planted\n');
  assert.deepEqual(laidCheck(root, pin).added, ['rational-trains/ci/static-adapters/own/more.mjs']);
  assert.deepEqual([lay(root, pin, { home }).removed, fs.readFileSync(laid(root, 'ci/static-adapters/own/lint.mjs'), 'utf8')], [['rational-trains/ci/static-adapters/own/more.mjs'], 'theirs\n']);
  git(root, 'init', '-q');
  assert.deepEqual(laidCheck(root, pin).added, ['rational-trains/ci/static-adapters/own/lint.mjs'], 'no checkout holds them');
});

// protects: the move off a committed copy refused by the rule that guards the copy, and any other caller laying over one (integration)
test('overCopy alone lays over a folder git tracks, where git ignores it', () => {
  const home = scratch('home');
  const pin = release(home, '0.9.1', NEW);
  const root = product(pin);
  put(laid(root, 'VERSION'), '0.9.1\n');
  put(laid(root, 'old.mjs'), 'the copy\n');
  git(root, 'add', '-f', SYSTEM_FOLDER);
  git(root, 'commit', '-qm', 'the copy');
  assert.throws(() => lay(root, pin, { home }), /git tracks rational-trains\//);
  assert.deepEqual([lay(root, pin, { home, overCopy: true }).removed, laidCheck(root, pin).state], [['rational-trains/old.mjs'], 'ok']);
  put(path.join(root, '.gitignore'), '');
  assert.throws(() => lay(root, pin, { home, overCopy: true }), /git does not ignore rational-trains\//);
});

// protects: two worktrees of one repository that wait for each other, and a tree with no git that cannot be laid (process)
test("each checkout's lock is in its own git folder, and a tree with no git takes one in the temporary folder", () => {
  const home = scratch('home');
  const pin = release(home, '0.9.1', NEW);
  const root = product(pin);
  const [wt, tmp, bare] = [path.join(dir, 'a-worktree'), scratch('tmp'), scratch('bare')];
  git(root, 'worktree', 'add', '-q', '--detach', wt);
  const held = tryHold(path.join(root, '.git/rt-lay.lock'));
  assert.ok(held !== null);
  assert.equal(lay(wt, pin, { home, env: { ...process.env, GIT_DIR: path.join(root, '.git'), GIT_WORK_TREE: root } }).state, 'laid', "with a hook's GIT_DIR too");
  fs.closeSync(held);
  assert.ok(fs.existsSync(path.join(root, '.git/worktrees/a-worktree/rt-lay.lock')));
  assert.equal(git(wt, 'status', '--porcelain', '--untracked-files=all'), '');

  put(path.join(bare, PIN_FILE), pinText(pin));
  assert.equal(command(['--root', bare], { home, env: { TMPDIR: tmp } }).code, 0);
  assert.equal(laidCheck(bare, pin).state, 'ok');
  assert.match(fs.readdirSync(tmp).join(), /^rt-lay-[0-9a-f]{16}\.lock$/);

  put(path.join(bare, '.git'), 'gitdir: /nowhere\n');
  assert.throws(() => lay(bare, pin, { home }), /^LayError: git does not answer in .* \(fatal: .*\): nothing is laid; run this again once git status works there$/);
});

// protects: a script that takes a failed lay, or a mistyped folder, for one that is done (process)
test('the command exits 0 laid or with no pin, 1 failed, 2 on a wrong option or folder, and 3 with --no-fetch and no release installed', () => {
  const home = scratch('home');
  const pin = release(home, '0.9.1', NEW);
  const root = product(pin);
  const run = (/** @type {string[]} */ ...args) => command(args, { home });
  for (const args of [['--all'], ['here'], ['--root'], ['--root', '']]) assert.deepEqual([run(...args).code, run(...args).err], [2, 'usage: node rational-trains/lib/lay.mjs [--root DIR] [--no-fetch]\n'], args.join(' '));
  const nowhere = run('--root', path.join(root, 'nowhere'));
  assert.deepEqual([nowhere.code, nowhere.err], [2, `lay: ${root}/nowhere is no folder: --root names a checkout\n`]);

  const bare = scratch('bare');
  assert.deepEqual(run('--root', bare), { code: 0, out: `${bare} has no rational-trains.pin: there is nothing to lay\n`, err: '' });
  put(path.join(bare, PIN_FILE), 'RT_PIN_RELEASE=latest\n');
  assert.deepEqual([run('--root', bare).code, run('--root', bare).err], [1, 'lay: rational-trains.pin, line 1: RT_PIN_RELEASE is not v<x.y.z> or v<x.y.z.w>\n']);

  put(path.join(root, PIN_FILE), pinText({ ...pin, release: '0.9.2' }));
  const absent = run('--root', root, '--no-fetch');
  assert.deepEqual([absent.code, absent.out], [3, '']);
  assert.match(absent.err, /^lay: release 0\.9\.2 is not installed on this machine.*\n$/);
  put(path.join(root, PIN_FILE), pinText({ ...pin, manifest: '0'.repeat(64) }));
  assert.equal(run('--root', root).code, 1);
  put(path.join(root, PIN_FILE), pinText(pin));
  assert.equal(run('--root', root, '--no-fetch').code, 0);
});
