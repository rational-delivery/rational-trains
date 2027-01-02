// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { installRelease, pinned, putAll, releaseIn } from './fixtures/laid-release.mjs';
import { PIN_FILE } from '../../lib/pin.mjs';
import { AFTER_LOG, gitRunner, RECORD, sessionStart } from '../../lib/session-hook.mjs';
import { COPIED, copyDir, entryCommand } from '../../lib/session-hook-install.mjs';
import { stateRoot } from '../../lib/settings.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';

/** @typedef {import('./fixtures/laid-release.mjs').Files} Files */
/** @typedef {import('../../lib/session-hook.mjs').Run} Run */
/** @typedef {Partial<Parameters<typeof sessionStart>[0]>} Options */

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hook-pin-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const own = (/** @type {string} */ rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
/** What the launcher, the lay and the plugin's refresh read of a release. @type {Files} */
const SYSTEM = Object.fromEntries(['train/rt.mjs', 'settings.defaults.conf', '.claude-plugin/marketplace.json', ...fs.readdirSync(path.join(systemRoot(), 'lib')).filter((f) => f.endsWith('.mjs')).map((f) => `lib/${f}`)].map((rel) => [rel, own(rel)]));
const MARKETPLACE = JSON.parse(SYSTEM['.claude-plugin/marketplace.json']).name;
const AFTER = 'node after.mjs';
const REFRESH = 'node rational-trains/lib/plugin-refresh.mjs --refresh';
const INSTALL = `curl -fsSL https://github.com/${PUBLIC_SOURCE}/releases/latest/download/install.sh | sh`;
/** @type {Files} a committed copy, as releaseAt() tells one */
const COPY = { 'rational-trains/lib/system-root.mjs': '', 'rational-trains/train/activate.mjs': '', 'rational-trains/VERSION': '0.9.0\n', '.gitignore': 'rational-trains.env\n' };
const pinOf = (/** @type {import('../../lib/pin.mjs').Pin} */ pin) => ({ ...pinned(pin), '.gitignore': `/${SYSTEM_FOLDER}/\nrational-trains.env\n` });

/** @param {string} at @param {string[]} args */
const git = (at, ...args) => execFileSync('git', ['-C', at, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const headOf = (/** @type {string} */ at) => git(at, 'rev-parse', 'HEAD');

/** A machine with the launcher and releases 0.9.1 and 0.9.2, and a product whose primary checkout is at `files`, its origin beside it. @param {(one: import('../../lib/pin.mjs').Pin) => Files} files */
function world(files) {
  const at = fs.mkdtempSync(path.join(dir, 'w-'));
  const [home, up, primary, state] = ['home', 'up', 'primary', 'state'].map((n) => path.join(at, n));
  const [one, two] = ['0.9.1', '0.9.2'].map((v) => installRelease(home, v, SYSTEM));
  const launcher = path.join(home, '.local/bin/rt');
  putAll(home, { '.local/bin/rt': own('bin/rt') });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path.join(at, 'origin.git')]);
  execFileSync('git', ['clone', '-q', path.join(at, 'origin.git'), up], { stdio: 'ignore' });
  /** origin/main's next commit holding `next` and no other file of the system, activated here unless `activated` says not. @param {Files} next */
  const advance = (next, { activated = true } = {}) => {
    fs.rmSync(path.join(up, SYSTEM_FOLDER), { recursive: true, force: true });
    fs.rmSync(path.join(up, PIN_FILE), { force: true });
    putAll(up, next);
    git(up, 'add', '-A');
    git(up, 'commit', '-q', '--allow-empty', '-m', 'next');
    git(up, 'push', '-q', 'origin', 'HEAD:main');
    if (activated) for (const root of [state, stateRoot(home)]) putAll(root, { [RECORD]: `${JSON.stringify({ sha: headOf(up) })}\n` });
  };
  const settings = JSON.stringify({ extraKnownMarketplaces: { [MARKETPLACE]: { source: { source: 'github', repo: PUBLIC_SOURCE, ref: 'v0.9.1' } } } });
  advance({ 'rational-trains.product.conf': `RT_VERSION_FILE=VERSION\nRT_PRIMARY_AFTER_MOVE_COMMAND=${AFTER}\n`, VERSION: '1.0.0\n', '.claude/settings.json': settings, ...files(one) });
  execFileSync('git', ['clone', '-q', path.join(at, 'origin.git'), primary], { stdio: 'ignore' });
  putAll(primary, { 'rational-trains.env': 'RT_PRIMARY_FOLLOWS_MAIN=yes\n' });
  const env = { PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, HOME: home, RT_CLAUDE_ACCOUNTS: 'main=~/.claude' };
  const folder = (/** @type {string} */ checkout, /** @type {string} */ rel = '') => path.join(checkout, SYSTEM_FOLDER, rel);
  return { at, home, primary, state, env, one, two, launcher, advance, folder };
}

/** A session started in `from`: what it says, and what it started, each with the release the primary held then. @param {ReturnType<typeof world>} w @param {string} [from] @param {Options} [o] */
function session(w, from = w.primary, o = {}) {
  /** @type {string[]} */
  const started = [];
  const note = (/** @type {string} */ what) => () => void started.push(`${what} on ${releaseIn(w.primary)}`);
  const out = sessionStart({ env: { ...w.env, CLAUDE_PROJECT_DIR: from }, cwd: '/', state: w.state, start: note('after'), refresh: note('refresh'), follow: () => assert.fail('nothing goes to the background here'), ...o });
  return { out, said: out?.systemMessage ?? null, started };
}
/** @param {ReturnType<typeof world>} w @returns {Run} */
const gitAlone = (w) => (file, args, o) => (assert.equal(file, 'git', 'no lay is started here'), gitRunner(w.env)(file, args, o));
const movedIn = (/** @type {ReturnType<typeof world>} */ w) => `Rational Trains: the primary checkout ${w.primary} moved to origin/main: 1 commit(s), `;

// protects: a primary moved to a release nobody activated here, its copy deleted by the merge (integration)
test('[2764-cdd459] a pin commit this deployment has not activated does not move the primary, nor does one whose pin is not read', () => {
  const w = world(() => COPY);
  const before = headOf(w.primary);
  const stays = (/** @type {RegExp} */ why, /** @type {Options} */ o = {}) => {
    const { said, started } = session(w, w.primary, o);
    assert.match(said ?? '', why);
    assert.deepEqual([headOf(w.primary), releaseIn(w.primary), started], [before, '0.9.0', []]);
  };
  w.advance(pinOf(w.one), { activated: false });
  stays(/was not moved to origin\/main: origin\/main brings Rational Trains 0\.9\.1 at [0-9a-f]{8}, not activated on this machine yet: /);
  const real = gitRunner(w.env);
  /** @type {Run} */
  const silent = (file, args, o) => (args.some((a) => a.endsWith(`:${PIN_FILE}`)) ? { status: null, stdout: '', stderr: '', error: 'spawnSync git ETIMEDOUT' } : real(file, args, o));
  stays(/brings Rational Trains of no known version at /, { run: silent });
  fs.rmSync(path.join(w.state, RECORD));
  stays(/no release is recorded as activated on this machine \(.* is not there\): rt upgrade records it/);
  w.advance({ ...pinOf(w.one), [PIN_FILE]: 'RT_PIN_RELEASE=0.9.1\n' }, { activated: false });
  putAll(w.state, { [RECORD]: `${JSON.stringify({ sha: before })}\n` });
  stays(/brings Rational Trains of no known version at /);
});

// protects: the after-move command or the plugin's refresh run on no release, or on the one before (integration)
test("[2764-c13301] moved from the copy to a pin, and from a pin to the next, the primary holds the pinned release before its after-move command and the plugin's refresh start", () => {
  const w = world(() => COPY);
  w.advance(pinOf(w.one));
  const first = session(w);
  assert.deepEqual(first.started, ['after on 0.9.1', 'refresh on 0.9.1']);
  assert.ok(first.said?.startsWith(movedIn(w)), String(first.said));
  assert.ok(first.said?.includes(`; release 0.9.1 was laid in its rational-trains/; ${AFTER} runs in the background, its log ${path.join(w.state, AFTER_LOG)}; the plugin`), String(first.said));
  assert.equal(git(w.primary, 'status', '--porcelain'), '');

  fs.appendFileSync(w.folder(w.primary, 'VERSION'), 'mine\n');
  w.advance(pinOf(w.two));
  const next = session(w, w.primary, { env: { ...w.env, CLAUDE_PROJECT_DIR: w.primary, RT_VERSION: '0.9.9' } });
  assert.deepEqual(next.started, ['after on 0.9.2', 'refresh on 0.9.2']);
  assert.match(next.said ?? '', /; release 0\.9\.2 was laid in its rational-trains\/, where 1 of the files differed \(changed rational-trains\/VERSION\); /, 'an edit laid over is named');

  w.advance({ ...pinOf(w.two), 'notes.txt': 'the same pin\n' });
  const same = session(w);
  assert.deepEqual([same.started, same.said?.includes('laid')], [['after on 0.9.2', 'refresh on 0.9.2'], false], 'a folder that is right adds nothing');
});

// protects: the product's install run by a release that is not there, or a lay that failed said as one that waits (integration)
test('a release that cannot be laid after a move starts neither, says why and names both', () => {
  const w = world(() => COPY);
  w.advance(pinOf({ ...w.one, manifest: '0'.repeat(64) }));
  const { said, started } = session(w);
  assert.deepEqual(started, []);
  assert.match(said ?? '', /; release 0\.9\.1 is not laid in its rational-trains\/: the installed release 0\.9\.1 is not the one rational-trains\.pin names: /);
  assert.ok(said?.endsWith(`; not started, for you to run once it is laid: ${AFTER}, then ${REFRESH}`), String(said));
});

// protects: files of the laid release left as somebody's changes once main goes back to a copy, or no release at all after a refusal (integration)
test('moved back from a pin to a committed copy the primary holds that copy alone; a merge that refuses leaves the laid folder as it was', () => {
  const w = world(pinOf);
  session(w);
  assert.equal(releaseIn(w.primary), '0.9.1');
  putAll(w.primary, { 'rational-trains/node_modules/a/index.js': 'kept\n' });
  w.advance(COPY);
  const real = gitRunner(w.env);
  /** @type {Run} */
  const refusing = (file, args, o) => (args.includes('merge') ? { status: 1, stdout: '', stderr: 'error: cannot lock ref' } : real(file, args, o));
  const refused = session(w, w.primary, { run: refusing });
  assert.match(refused.said ?? '', /was not moved to origin\/main: git merge --ff-only refused \(error: cannot lock ref\)/);
  assert.ok(!refused.said?.includes('laid'), String(refused.said));
  assert.deepEqual([releaseIn(w.primary), fs.existsSync(w.folder(w.primary, 'node_modules/a/index.js'))], ['0.9.1', true]);

  const moved = session(w);
  assert.ok(moved.said?.startsWith(movedIn(w)), String(moved.said));
  assert.deepEqual([releaseIn(w.primary), git(w.primary, 'status', '--porcelain')], ['0.9.0', '']);
  assert.deepEqual(/** @type {string[]} */ (fs.readdirSync(w.folder(w.primary), { recursive: true })).sort(), ['VERSION', 'lib', 'lib/system-root.mjs', 'train', 'train/activate.mjs']);
  assert.equal(fs.existsSync(path.join(w.primary, '.git', 'rt-laid-aside')), false);
});

// protects: a session at work on no release, or on an edited one, in silence; or a line at every start (integration)
test('[2764-0f2c7d] a worktree whose folder is missing or differs has it laid with one line, the primary too; one that is right says nothing', () => {
  const w = world(() => COPY);
  w.advance(pinOf(w.one));
  session(w);
  const wt = path.join(w.at, 'a worktree');
  git(w.primary, 'worktree', 'add', '-q', '-b', 'feat/7', wt);
  assert.equal(session(w, wt).said, `Rational Trains: this session's checkout ${wt}: release 0.9.1 was laid in its rational-trains/`);
  assert.equal(releaseIn(wt), '0.9.1');
  assert.deepEqual([session(w, wt).out, session(w).out], [null, null]);

  putAll(wt, { 'rational-trains/VERSION': 'mine\n', 'rational-trains/notes.md': 'mine\n' });
  assert.equal(session(w, wt).said, `Rational Trains: this session's checkout ${wt}: release 0.9.1 was laid in its rational-trains/, where 2 of the files differed (changed rational-trains/VERSION, added rational-trains/notes.md)`);
  assert.deepEqual([releaseIn(wt), fs.existsSync(w.folder(wt, 'notes.md'))], ['0.9.1', false]);

  fs.rmSync(w.folder(w.primary), { recursive: true });
  assert.equal(session(w, wt).said, `Rational Trains: the primary checkout ${w.primary}: release 0.9.1 was laid in its rational-trains/`);
  fs.writeFileSync(path.join(wt, PIN_FILE), 'RT_PIN_RELEASE=0.9.1\n');
  assert.equal(session(w, wt).said, `Rational Trains: this session's checkout ${wt}: its release is not laid: ${PIN_FILE}, line 1: RT_PIN_RELEASE is not v<x.y.z> or v<x.y.z.w>`);
});

// protects: a session held by a download of minutes, or left on no release with nobody told (process)
test('[2764-b847d5] a release that is not installed never holds a start: its lay goes on detached, the line says so and names what did not start', async () => {
  const w = world(() => COPY);
  const [go, done, log] = [path.join(w.at, 'go'), path.join(w.at, 'done'), path.join(w.state, AFTER_LOG)];
  fs.writeFileSync(w.launcher, `#!/bin/sh\n# @rt-launcher@\nwhile [ ! -f '${go}' ]; do sleep 0.05; done\necho "$PWD $* \${RT_VERSION:-}"\n: > '${done}'\n`);
  w.advance(pinOf({ ...w.one, release: '0.9.7' }));
  const { said, started } = session(w, w.primary, { env: { ...w.env, CLAUDE_PROJECT_DIR: w.primary, RT_VERSION: '0.9.9' }, run: gitAlone(w), follow: undefined });
  assert.equal(fs.existsSync(done), false);
  assert.deepEqual([started, headOf(w.primary)], [[], git(w.primary, 'rev-parse', 'origin/main')]);
  assert.ok(said?.endsWith(`; release 0.9.7 is not installed on this machine, so its rational-trains/ follows in the background, its log ${log}; not started, for you to run once it is laid: ${AFTER}, then ${REFRESH}`), String(said));
  fs.writeFileSync(go, '');
  for (const end = Date.now() + 60_000; !fs.existsSync(done) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
  assert.equal(fs.readFileSync(log, 'utf8').split('\n').at(-2), `${w.primary} lay --root ${w.primary} `);
});

// protects: a line at every start, and a catch-up that never goes on, once a laid release is no longer installed (integration)
test('a folder that is right says nothing where its release is not installed any more; a missing one goes to the background', () => {
  const w = world(pinOf);
  session(w);
  fs.rmSync(path.join(releasesDir(w.home), '0.9.1'), { recursive: true });
  assert.equal(session(w).out, null);
  /** @type {string[][]} */
  const followed = [];
  /** @type {number[]} */
  const waits = [];
  /** @type {Run} */
  const timed = (file, args, o) => (file === 'sh' && waits.push(o.timeout), gitRunner(w.env)(file, args, o));
  const goesOn = () => assert.match(session(w, w.primary, { run: timed, follow: ({ args }) => void followed.push(args) }).said ?? '', /: release 0\.9\.1 is not installed on this machine, so its rational-trains\/ follows in the background, /);
  fs.appendFileSync(w.folder(w.primary, 'VERSION'), 'mine\n');
  goesOn();
  assert.deepEqual(waits, [5_000], "an edited folder's check is short: another session's download holds its lock");
  fs.rmSync(w.folder(w.primary), { recursive: true });
  goesOn();
  assert.equal(waits.length, 1, 'a missing folder is not asked about');
  assert.deepEqual(followed, [1, 2].map(() => [w.launcher, 'lay', '--root', w.primary]));
});

// protects: a lay cut off by the hook's own 60 seconds and never finished (integration)
test('a lay that does not end in time goes on in the background, and none starts once the time is spent', () => {
  const w = world(pinOf);
  const real = gitRunner(w.env);
  /** @type {number[]} */
  const given = [];
  /** @type {string[][]} */
  const followed = [];
  /** @type {Run} */
  const slow = (file, args, o) => (file === 'sh' ? (given.push(o.timeout), { status: null, stdout: '', stderr: '', error: 'spawnSync sh ETIMEDOUT' }) : real(file, args, o));
  let clock = 0;
  const o = { run: slow, now: () => clock, follow: (/** @type {{ args: string[] }} */ f) => void followed.push(f.args) };
  const line = `Rational Trains: the primary checkout ${w.primary}: release 0.9.1 was not laid in time, so its rational-trains/ follows in the background, its log ${path.join(w.state, AFTER_LOG)}`;
  assert.equal(session(w, w.primary, o).said, line);
  /** @type {Run} */
  const spent = (file, args, p) => {
    if (args.includes('fetch')) clock = 60_000;
    return slow(file, args, p);
  };
  assert.ok(session(w, w.primary, { ...o, run: spent }).said?.endsWith(line));
  assert.deepEqual([given, followed], [[20_000], [1, 2].map(() => [w.launcher, 'lay', '--root', w.primary])]);
  const broken = session(w, w.primary, { ...o, follow: () => { throw new Error('no space left'); } });
  assert.match(broken.said ?? '', /and its lay did not start in the background \(no space left\): run rt lay in /);
});

// protects: an import the installed copy lacks, which ends every session's hook in silence (process)
test('[2764-b81777] the installed copy, alone in its folder, handles a pin commit: with no launcher or another rt it says how to install one, with one it lays; exit 0 each time', () => {
  const w = world(() => COPY);
  for (const rel of COPIED) putAll(copyDir(w.home), { [rel]: own(rel) });
  const hook = () => {
    // Without the entry's `|| true`, which hides a copy that does not load.
    const r = spawnSync('sh', ['-c', entryCommand(copyDir(w.home)).replace(/ \|\| true .*$/, '')], { cwd: w.primary, encoding: 'utf8', env: { ...w.env, CLAUDE_PROJECT_DIR: w.primary } });
    assert.deepEqual([r.status, r.stderr], [0, '']);
    return r.stdout ? JSON.parse(r.stdout).systemMessage : null;
  };
  const real = fs.readFileSync(w.launcher, 'utf8');
  fs.rmSync(w.launcher);
  const lacks = `release 0.9.1 is not laid or checked in its rational-trains/: the launcher rt is not in ${path.join(w.home, '.local', 'bin')}; ${INSTALL} installs it`;
  w.advance(pinOf(w.one));
  assert.ok(hook().endsWith(`; ${lacks}; not started, for you to run once it is laid: ${AFTER}, then ${REFRESH}`));
  fs.writeFileSync(w.launcher, '#!/bin/sh\necho another program\n');
  assert.equal(hook(), `Rational Trains: the primary checkout ${w.primary}: ${lacks}`);
  assert.equal(releaseIn(w.primary), null);

  putAll(w.home, { '.local/bin/rational-trains': real });
  assert.equal(hook(), `Rational Trains: the primary checkout ${w.primary}: release 0.9.1 was laid in its rational-trains/`);
  assert.equal(releaseIn(w.primary), '0.9.1');
  assert.equal(hook(), null);
});

// protects: a session left with no release in its folder because the App's file cannot be used, which a lay never needs (integration)
test("a move refused for the factory's own account still lays the pinned release, here and in the session's worktree", () => {
  const w = world(pinOf);
  const wt = path.join(w.at, 'wt');
  git(w.primary, 'worktree', 'add', '-q', '-b', 'feat/8', wt);
  const file = path.join(w.home, 'app.json');
  fs.writeFileSync(file, '{}', { mode: 0o644 });
  const said = session(w, wt, { env: { ...w.env, CLAUDE_PROJECT_DIR: wt, RT_GITHUB_APP_FILE: file } }).said?.split('\n') ?? [];
  assert.match(said[0], /was not moved to origin\/main: .*app\.json/);
  assert.deepEqual(said.slice(1).map((line) => /release 0\.9\.1 was laid in its rational-trains\//.test(line)), [true, true]);
  assert.deepEqual([releaseIn(w.primary), releaseIn(wt)], ['0.9.1', '0.9.1']);
});

// protects: a product with a committed copy given a lay, a line or a wait it never had (integration)
test("[2764-285a55] with a committed copy the hook's output is what it was, and the launcher is never started", () => {
  const w = world(() => COPY);
  const o = { run: gitAlone(w) };
  const wt = path.join(w.at, 'wt');
  git(w.primary, 'worktree', 'add', '-q', '-b', 'feat/7', wt);
  assert.deepEqual([session(w, w.primary, o).out, session(w, wt, o).out], [null, null]);
  w.advance({ ...COPY, VERSION: '1.0.1\n', 'rational-trains/lib/plugin-refresh.mjs': '', 'rational-trains/.claude-plugin/marketplace.json': SYSTEM['.claude-plugin/marketplace.json'] });
  const { out, started } = session(w, wt, o);
  assert.deepEqual(out, { systemMessage: `${movedIn(w)}1.0.0 → 1.0.1; ${AFTER} runs in the background, its log ${path.join(w.state, AFTER_LOG)}; the plugin's refresh to its pin v0.9.1 runs in the background, its log ${path.join(w.state, 'plugin-refresh.log')}` });
  assert.deepEqual(started, ['after on 0.9.0', 'refresh on 0.9.0']);
});
