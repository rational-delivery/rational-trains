import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { installRelease, pinned, putAll, releaseIn, unlayable } from './fixtures/laid-release.mjs';
import { lay } from '../../lib/lay.mjs';
import { AFTER_LOG, gitRunner, RECORD } from '../../lib/session-hook.mjs';
import { stateRoot } from '../../lib/settings.mjs';
import { releasesDir, systemRoot } from '../../lib/system-root.mjs';
import { argsOf, catchUp, NOT_ON_MAIN, RECONNECT } from '../../train/catch-up.mjs';
import { components, MOVES, partsBehind, stripOf } from '../../train/ops/core/components.mjs';
import { ACTIONS, offLine } from '../../train/ops/core/messages.mjs';
import { CATCH_UP, catchUpStep, upgradeOf } from '../../train/ops/core/upgrade.mjs';
import { caughtUp } from '../../train/ops/node/posts.mjs';
import { FACTORY_CLIENT, sessionsFolder } from '../../train/status/mcp-sessions.mjs';

const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const NODE = process.execPath;
const ID = ['-c', 'user.name=Stand In', '-c', 'user.email=stand-in@example.com'];
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (/** @type {string} */ file, /** @type {string} */ text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const SYSTEM_AT = (/** @type {string} */ version) => ({ 'rational-trains/lib/system-root.mjs': '', 'rational-trains/train/activate.mjs': '', 'rational-trains/train/status/mcp-server.mjs': '', 'rational-trains/VERSION': `${version}\n` });
const record = (/** @type {string} */ folder, /** @type {object} */ body) => write(path.join(folder, RECORD), `${JSON.stringify({ at: '2026-12-12T00:00:00.000Z', caller: 'tick', ...body })}\n`);
const headOf = (/** @type {string} */ dir) => git(dir, 'rev-parse', 'HEAD');

/** An origin whose main carries the controller at 0.8.4, a clone that pushes to it, and `make` for each primary checkout. */
function world() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'catch-up-')));
  dirs.push(dir);
  for (const [name, code] of [['in-use', 0], ['after', 0]]) write(path.join(dir, 'bin', `${name}.mjs`), `process.exit(${code});\n`);
  const origin = path.join(dir, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const up = path.join(dir, 'up');
  execFileSync('git', ['clone', '-q', origin, up], { stdio: 'ignore' });
  const commit = (/** @type {Record<string, string>} */ files, /** @type {string} */ message) => {
    for (const [f, text] of Object.entries(files)) write(path.join(up, f), text);
    git(up, 'add', '-A');
    git(up, 'commit', '-q', '-m', message);
    git(up, 'push', '-q', 'origin', 'HEAD:main');
  };
  commit({ VERSION: '1.0.0\n', 'rational-trains.product.conf': 'RT_VERSION_FILE=VERSION\n', ...SYSTEM_AT('0.8.4') }, 'one');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, XDG_CACHE_HOME: path.join(dir, 'cache'), GIT_CEILING_DIRECTORIES: dir };
  record(stateRoot(home), { version: '0.8.4', sha: git(up, 'rev-parse', 'HEAD') });
  return {
    dir,
    home,
    env,
    bin: (/** @type {string} */ name) => `${NODE} ${path.join(dir, 'bin', `${name}.mjs`)}`,
    /** @param {string} name @param {string} [settings] its rational-trains.env, the hook's opt-in left at no */
    make(name, settings = 'RT_PRIMARY_FOLLOWS_MAIN=no\n') {
      const primary = path.join(dir, name);
      execFileSync('git', ['clone', '-q', origin, primary], { stdio: 'ignore' });
      write(path.join(primary, 'rational-trains.env'), settings);
      fs.appendFileSync(path.join(primary, '.git', 'info', 'exclude'), 'rational-trains.env\n');
      return primary;
    },
    /** origin/main one release on, activated on this machine unless `activated` says not. */
    advance({ activated = true } = {}) {
      commit({ VERSION: '1.0.1\n', ...SYSTEM_AT('0.8.5') }, 'two');
      if (activated) record(stateRoot(home), { version: '0.8.5', sha: git(up, 'rev-parse', 'HEAD') });
    },
    head: () => git(up, 'rev-parse', 'HEAD'),
  };
}

/** A hub stand-in at `url` that takes every restart, each POST kept in `posts`. @param {string | null} url */
function hubStandIn(url = 'http://127.0.0.1:1/') {
  /** @type {string[][]} */
  const posts = [];
  return {
    posts,
    hub: async () => (url ? { url } : null),
    /** @type {typeof fetch} */
    post: async (u, init) => {
      posts.push([String(u), String(init?.method)]);
      return new Response(JSON.stringify({ restarted: true }), { status: 202 });
    },
  };
}

/** @param {ReturnType<typeof world>} w @param {string} primary @param {object} [o] */
const run = (w, primary, o = {}) => catchUp({ env: w.env, cwd: primary, start: () => assert.fail('no after-move command here'), refresh: () => undefined, ...hubStandIn(), ...o });

// protects: [2211-4a3392] a person's work in progress, another branch or a diverged main moved under them, or a release run that this machine never activated
test('[2211-4a3392] catch-up fast-forwards a clean checkout, opted in or not, and refuses a dirty, off-main, diverged, busy or unactivated one with the reason, before any restart', async () => {
  const w = world();
  const clean = w.make('clean');
  const dirty = w.make('dirty');
  const other = w.make('other');
  const diverged = w.make('diverged');
  const busy = w.make('busy', `RT_PRIMARY_BUSY_COMMAND=${w.bin('in-use')}\n`);
  fs.appendFileSync(path.join(dirty, 'VERSION'), 'my edit\n');
  git(other, 'checkout', '-q', '-b', 'mine');
  git(diverged, 'commit', '-q', '--allow-empty', '-m', 'mine alone');
  w.advance();

  const moved = await run(w, clean);
  assert.equal(moved.code, 0);
  assert.equal(moved.lines[0], `the primary checkout ${clean}: moved to origin/main: 1 commit(s), 1.0.0 → 1.0.1`);
  assert.equal(headOf(clean), w.head());
  assert.equal((await run(w, clean)).lines[0], `the primary checkout ${clean}: holds origin/main already`);

  const cases = [
    [dirty, 'a tracked file there is changed or staged'],
    [other, 'it is on mine, not main'],
    [diverged, "it diverged from origin/main: 1 commit(s) of its own that origin/main lacks, 1 of origin/main's it lacks"],
    [busy, `it is in use (${w.bin('in-use')} exited 0)`],
  ];
  for (const [primary, why] of cases) {
    const before = headOf(primary);
    const stand = hubStandIn();
    const r = await run(w, primary, stand);
    assert.deepEqual([r.code, r.lines], [1, [`the primary checkout ${primary}: not moved to origin/main: ${why}`, "nothing else ran: this project's Factory Center, the plugin and the sessions are left as they are"]]);
    assert.equal(headOf(primary), before);
    assert.deepEqual(stand.posts, [], 'a refusal stops it before the restart');
  }
  assert.equal(fs.readFileSync(path.join(dirty, 'VERSION'), 'utf8'), '1.0.0\nmy edit\n', 'nothing stashed or reset');

  const u = world();
  const missing = u.make('missing');
  const failed = u.make('failed');
  const good = headOf(failed);
  u.advance({ activated: false });
  const file = path.join(stateRoot(u.home), RECORD);
  fs.rmSync(file);
  assert.equal((await run(u, missing)).lines[0], `the primary checkout ${missing}: not moved to origin/main: no release is recorded as activated on this machine (${file} is not there): node rational-trains/train/update.mjs --machine records it`);
  record(stateRoot(u.home), { version: '0.8.4', sha: good, failed: { version: '0.8.5', sha: u.head(), step: 'check', why: 'RT_X is newly red' } });
  const r = await run(u, failed);
  assert.equal(r.code, 1);
  assert.equal(r.lines[0], `the primary checkout ${failed}: not moved to origin/main: origin/main brings Rational Trains 0.8.5 at ${u.head().slice(0, 8)}, whose activation failed at its step check (RT_X is newly red): node rational-trains/train/update.mjs --machine`);
  assert.deepEqual([headOf(missing), headOf(failed)], [good, good]);
  const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'catch-up-plain-')));
  dirs.push(plain);
  assert.deepEqual(await catchUp({ env: { ...u.env, GIT_CEILING_DIRECTORIES: path.dirname(plain) }, cwd: plain, ...hubStandIn() }), { code: 1, lines: [`${plain} is in no deployment's repository: nothing to bring up`] });
});

/** A hub on a port of its own: each POST's path kept, answered `status` with `body`. @param {number} status @param {string} body */
async function hubServer(status, body) {
  /** @type {string[]} */
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.writeHead(status, { 'content-type': status === 202 ? 'application/json' : 'text/plain' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(null)));
  const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/`;
  return { url, asked, close: () => new Promise((resolve) => server.close(() => resolve(null))) };
}

// protects: [2211-cf361e] the page's server left on its old copy after the move, or a restart said done that the hub never took
test("[2211-cf361e] after the checkout, the hub restarts this project's Factory Center by its own route, each step saying what it did; no hub, a refusing hub and the page's own run say so", async () => {
  const w = world();
  const primary = w.make('p', 'RT_DEPLOYMENT=rd\n');
  w.advance();
  record(path.join(stateRoot(w.home), 'deployments', 'rd'), { version: '0.8.5', sha: w.head() });
  const stand = hubStandIn('http://127.0.0.1:9/');
  const done = await run(w, primary, stand);
  assert.deepEqual(done.lines.slice(0, 2), [`the primary checkout ${primary}: moved to origin/main: 1 commit(s), 1.0.0 → 1.0.1`, "this project's Factory Center (rd): the hub on http://127.0.0.1:9/ restarted it: its next page load starts the moved copy"]);
  assert.deepEqual(stand.posts, [['http://127.0.0.1:9/d/rd/restart', 'POST']]);
  assert.equal(done.code, 0);

  const idle = await hubServer(202, JSON.stringify({ restarted: false }));
  const refusing = await hubServer(404, 'no such project here: / lists them\n');
  try {
    const none = await catchUp({ env: w.env, cwd: primary, hub: async () => ({ url: idle.url }) });
    assert.deepEqual([none.code, none.lines[1], idle.asked], [0, `this project's Factory Center (rd): the hub on ${idle.url} had none running: its next page load starts the moved copy`, ['POST /d/rd/restart']]);
    const no = await catchUp({ env: w.env, cwd: primary, hub: async () => ({ url: refusing.url }) });
    assert.deepEqual([no.code, no.lines[1]], [1, `this project's Factory Center (rd): the hub on ${refusing.url} did not restart it (HTTP 404: no such project here: / lists them)`]);
  } finally {
    await Promise.all([idle.close(), refusing.close()]);
  }
  const gone = await catchUp({ env: w.env, cwd: primary, hub: async () => ({ url: 'http://127.0.0.1:9/' }), post: async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:9'); } });
  assert.deepEqual([gone.code, gone.lines[1]], [1, "this project's Factory Center (rd): the hub on http://127.0.0.1:9/ did not answer (connect ECONNREFUSED 127.0.0.1:9)"]);
  const alone = await run(w, primary, hubStandIn(null));
  assert.deepEqual([alone.code, alone.lines[1]], [0, "this project's Factory Center (rd): no Factory Center hub runs on this machine, so none is restarted; a server started on its own is restarted where it runs"]);
  const page = hubStandIn();
  const inPage = await run(w, primary, { ...page, inPage: true });
  assert.equal(inPage.lines[1], "this project's Factory Center (rd): this page's server runs this step: the hub restarts it on its moved copy within a minute of the step's end");
  assert.deepEqual(page.posts, [], 'the server that runs the step is never ended under it');
});

/** One status server's record, as mcp-sessions.mjs writes it. @param {ReturnType<typeof world>} w @param {object} s */
const session = (w, s) => write(path.join(sessionsFolder(w.home, w.env), `${/** @type {any} */ (s).pid}.json`), JSON.stringify({ start: 's', client: 'claude-code', state: stateRoot(w.home), at: '2026-12-12T00:00:00.000Z', ...s }));

// protects: [2211-09082d] a session left on the old status MCP in silence, told what it does not need, or told to reconnect where a reconnect loads its worktree's older copy again
test("[2211-09082d] it lists each open session whose status MCP runs other code than the copy on main, with what it needs by the checkout it serves, and none of the Factory Center's or another deployment's", async () => {
  const w = world();
  const primary = w.make('p');
  const old = path.join(w.dir, 'p-wt-7');
  git(primary, 'worktree', 'add', '-q', '-b', 'feat/7', old);
  const none = await run(w, primary);
  assert.equal(none.lines.at(-1), "the sessions: no open session's status MCP is behind 0.8.4");
  w.advance();
  session(w, { pid: 101, version: '0.8.5' });
  session(w, { pid: 103, version: null });
  session(w, { pid: 102, version: '0.8.4' });
  session(w, { pid: 107, version: '0.8.4' });
  session(w, { pid: 104, version: '0.8.4', client: FACTORY_CLIENT });
  session(w, { pid: 105, version: '0.8.4', state: path.join(w.dir, 'elsewhere') });
  session(w, { pid: 106, version: '0.8.4' });
  const dirs = new Map([[102, primary], [107, path.join(old, 'rational-trains')]]);
  const r = await run(w, primary, { alive: (/** @type {number} */ pid) => (pid === 106 ? null : 's'), where: (/** @type {number} */ pid) => dirs.get(pid) ?? null });
  assert.deepEqual(r.lines.slice(-4), [
    'the sessions whose status MCP is behind 0.8.5: 3',
    `  pid 102, on 0.8.4: ${RECONNECT}`,
    '  pid 103: open a new session: its status MCP does not say its version',
    `  pid 107, on 0.8.4: its checkout ${old} holds 0.8.4, so a reconnect loads 0.8.4: that checkout reaches 0.8.5 by its own merge of main`,
  ]);
  assert.equal(r.code, 0);
});

// protects: a button for a release main does not hold yet read as done, so the person never learns the update is still unmerged
test('--to: main short of the release asked for is said last and exits 3; main holding it, or a newer one, is done', async () => {
  const w = world();
  const primary = w.make('p');
  const short = await run(w, primary, { to: '0.8.5' });
  assert.deepEqual([short.code, short.lines.at(-1)], [NOT_ON_MAIN, 'origin/main holds 0.8.4, not 0.8.5: its update is not merged yet, so this machine is on main\'s; run this again once main holds 0.8.5']);
  for (const to of ['0.8.4', '0.8.3']) assert.equal((await run(w, primary, { to })).code, 0, to);
  assert.deepEqual([argsOf(['--to', '0.8.5']), argsOf(['--to', 'main'])], [{ dryRun: false, inPage: false, repo: null, to: '0.8.5' }, null]);
});

// protects: [2211-2b02cc] a look at what catch-up would do that fetches, moves, restarts or tidies anything
test('[2211-2b02cc] --dry-run fetches, moves, restarts and removes nothing, and says what it would do, from the command line too', async () => {
  const w = world();
  const primary = w.make('p', `RT_PRIMARY_AFTER_MOVE_COMMAND=${w.bin('after')}\n`);
  w.advance();
  git(primary, 'fetch', '-q', 'origin');
  const head = headOf(primary);
  const tracking = git(primary, 'rev-parse', 'origin/main');
  session(w, { pid: 106, version: '0.8.3' });
  session(w, { pid: 108, version: '0.8.4' });
  const real = gitRunner(w.env);
  /** @type {string[]} */
  const asked = [];
  /** @type {import('../../lib/session-hook.mjs').Run} */
  const watched = (file, args, o) => {
    asked.push(args[2]);
    return real(file, args, o);
  };
  const stand = hubStandIn();
  const r = await run(w, primary, { ...stand, run: watched, dryRun: true, alive: (/** @type {number} */ pid) => (pid === 106 ? null : 's'), where: () => primary, start: () => assert.fail('nothing starts'), refresh: () => assert.fail('nothing refreshes') });
  assert.deepEqual(r, { code: 0, lines: [
    `the primary checkout ${primary}: would move to origin/main as last fetched: 1 commit(s), 1.0.0 → 1.0.1; then ${w.bin('after')} would run in the background`,
    "this project's Factory Center (first): would ask the hub on http://127.0.0.1:1/ to restart it (POST http://127.0.0.1:1/d/first/restart)",
    "the plugin: decided once the checkout holds 0.8.5, which this dry run does not move it to",
    'the sessions whose status MCP is behind 0.8.5: 1',
    `  pid 108, on 0.8.4: ${RECONNECT}`,
  ] }, 'a session in the primary is told what the run would make true: a reconnect loads main\'s copy');
  assert.ok(!asked.includes('fetch') && !asked.includes('merge'), asked.join(' '));
  assert.deepEqual([headOf(primary), git(primary, 'rev-parse', 'origin/main'), git(primary, 'status', '--porcelain'), stand.posts], [head, tracking, '', []]);
  assert.ok(fs.existsSync(path.join(sessionsFolder(w.home, w.env), '106.json')), "a dead session's record is kept");

  const cli = spawnSync(NODE, [path.join(systemRoot(), 'train', 'catch-up.mjs'), '--dry-run', '--repo', primary], { encoding: 'utf8', env: w.env });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(cli.stdout.split('\n').slice(0, 2), [`the primary checkout ${primary}: would move to origin/main as last fetched: 1 commit(s), 1.0.0 → 1.0.1; then ${w.bin('after')} would run in the background`, "this project's Factory Center (first): no Factory Center hub runs on this machine, so none is restarted; a server started on its own is restarted where it runs"]);
  assert.equal(headOf(primary), head);
  assert.deepEqual([argsOf(['--dry-run', '--repo', '/x']), argsOf(['--force'])], [{ dryRun: true, inPage: false, repo: '/x', to: null }, null]);
  assert.equal(spawnSync(NODE, [path.join(systemRoot(), 'train', 'catch-up.mjs'), '--force'], { encoding: 'utf8', env: w.env }).status, 2);
});

// protects: the Factory Center restarted, or the plugin refreshed, on a checkout whose pinned release is not there yet
test('a pinned checkout has its release laid by the move, or where it is gone; a release not laid yet stops the steps after it, and --dry-run says it and lays nothing', async () => {
  const w = world();
  const primary = w.make('p', `RT_PRIMARY_AFTER_MOVE_COMMAND=${w.bin('after')}\n`);
  putAll(w.home, { '.local/bin/rt': '#!/bin/sh\n# @rt-launcher@\n' });
  /** @param {import('../../lib/pin.mjs').Pin} pin */
  const pinMain = (pin) => {
    const up = path.join(w.dir, 'up');
    fs.rmSync(path.join(up, 'rational-trains'), { recursive: true, force: true });
    putAll(up, pinned(pin));
    git(up, 'add', '-A');
    git(up, 'commit', '-q', '-m', 'a pin');
    git(up, 'push', '-q', 'origin', 'HEAD:main');
    record(stateRoot(w.home), { sha: w.head() });
    git(primary, 'fetch', '-q', 'origin');
  };
  const real = gitRunner(w.env);
  /** @type {string[]} */
  const did = [];
  /** @type {import('../../lib/session-hook.mjs').Run} */
  const laying = (file, args, o) => {
    if (file !== 'sh') return real(file, args, o);
    /** @type {string[]} */
    const lines = [];
    try {
      lay(args[3], undefined, { home: w.home, fetch: !args.includes('--no-fetch'), log: (line) => lines.push(line) });
      return { status: 0, stdout: lines.join('\n'), stderr: '' };
    } catch (error) {
      return { status: /** @type {any} */ (error).notInstalled ? 3 : 1, stdout: '', stderr: String(error) };
    }
  };
  const step = async (/** @type {object} */ o = {}) => {
    did.length = 0;
    const stand = hubStandIn();
    const r = await run(w, primary, { ...stand, run: laying, start: () => did.push(`after on ${releaseIn(primary)}`), follow: () => did.push('background'), plugin: () => ({ ok: true, line: 'refreshed' }), ...o });
    return { code: r.code, first: r.lines[0].replace(`the primary checkout ${primary}: `, ''), second: r.lines[1], posts: stand.posts.length };
  };
  const later = `; not started, for you to run once it is laid: ${w.bin('after')}, then node rational-trains/lib/plugin-refresh.mjs --refresh`;

  pinMain(installRelease(w.home, '0.9.1'));
  const would = await step({ dryRun: true });
  assert.deepEqual([would.code, would.first], [0, `would move to origin/main as last fetched: 1 commit(s), 1.0.0 → 1.0.0; release 0.9.1 would be laid in its rational-trains/; then ${w.bin('after')} would run in the background`]);
  assert.deepEqual([releaseIn(primary), did], ['0.8.4', []]);
  const moved = await step();
  assert.deepEqual([moved.code, moved.posts, did], [0, 1, ['after on 0.9.1']], moved.first);
  assert.match(moved.first, /; release 0\.9\.1 was laid in its rational-trains\/; /);
  assert.equal((await step({ dryRun: true })).first, 'holds origin/main already');

  fs.rmSync(path.join(primary, 'rational-trains'), { recursive: true });
  assert.equal((await step({ dryRun: true })).first, 'holds origin/main already; release 0.9.1 would be laid in its rational-trains/');
  assert.equal(releaseIn(primary), null);
  assert.deepEqual([await step(), releaseIn(primary)], [{ ...moved, first: 'holds origin/main already; release 0.9.1 was laid in its rational-trains/' }, '0.9.1']);

  fs.rmSync(path.join(releasesDir(w.home), '0.9.1'), { recursive: true });
  assert.deepEqual(await step(), { ...moved, first: 'holds origin/main already' }, 'a release laid here needs no installed one');

  pinMain(unlayable('0.9.7'));
  const dry = await step({ dryRun: true });
  assert.deepEqual([dry.code, dry.first, dry.posts, did], [0, `would move to origin/main as last fetched: 1 commit(s), 1.0.0 → 1.0.0; release 0.9.7 would be laid in its rational-trains/ in the background, as it is not installed on this machine${later}; the run itself would stop here until that release is laid`, 0, []]);
  const log = path.join(stateRoot(w.home), AFTER_LOG);
  const waits = `release 0.9.7 is not installed on this machine, so its rational-trains/ follows in the background, its log ${log}`;
  assert.deepEqual([await step(), did], [{ code: 1, first: `moved to origin/main: 1 commit(s), 1.0.0 → 1.0.0; ${waits}${later}`, second: 'nothing else ran: run this again once that release is laid', posts: 0 }, ['background']]);
  assert.deepEqual([(await step()).first, did], [`holds origin/main already; ${waits}`, ['background']]);
});

const PAGE = fs.readFileSync(path.join(systemRoot(), 'train', 'ops', 'index.html'), 'utf8');
const HOP = { source: 'example-owner/example-system', from: '0.8.1', to: '0.8.5', latest: '0.8.5', current: false, releases: ['0.8.5'], unpublished: 0, more: 0, changelog: '', you: [{ id: 'update', text: 'Update the copy to v0.8.5', command: 'node rational-trains/train/update.mjs --to v0.8.5', button: true }], system: [], new: [] };
const R = (/** @type {string} */ name, /** @type {string} */ version) => ({ name, label: `the ${name}`, version, applies: true });

// protects: the one way to bring this machine up to date missing from the upgrade screen, or offered beside the checkout's own pull
test("the upgrade screen offers Finish update as one button and its command, after the hop's steps, for a release out or a part it moves behind", () => {
  const step = catchUpStep('cd /p && node /p/rational-trains/train/catch-up.mjs --to 0.8.5', '0.8.5');
  assert.deepEqual([step.id, step.command, step.label, step.button], [CATCH_UP, 'cd /p && node /p/rational-trains/train/catch-up.mjs --to 0.8.5', 'Finish update', true]);
  assert.match(catchUpStep('', null).text, /^Press Finish update: it brings this checkout and the plugin to main's release and /);
  const out = upgradeOf({ hop: HOP, catchUp: step, runs: { [CATCH_UP]: { to: '0.8.5', state: 'done', why: 'moved', at: 'x' } } });
  assert.deepEqual(out?.you.map((s) => [s.id, s.state, s.label]), [['update', 'waiting', undefined], [CATCH_UP, 'done', 'Finish update']]);
  const current = { ...HOP, from: '0.8.5', current: true, you: [] };
  const parts = partsBehind(components([R('copy', '0.8.5'), R('checkout', '0.8.1'), R('plugin', '0.8.1')]).list);
  assert.deepEqual(upgradeOf({ hop: current, parts, catchUp: catchUpStep('', '0.8.5') })?.you.map((s) => s.id), [CATCH_UP, 'part:plugin:0.8.1'], "the checkout's row is the catch-up's");
  assert.deepEqual(upgradeOf({ hop: current, parts: partsBehind(components([R('copy', '0.8.5'), R('hub', '0.8.1')]).list), catchUp: step })?.you.map((s) => s.id), ['part:hub:0.8.1'], 'no part of its own behind: not offered');
  assert.equal(upgradeOf({ hop: current, catchUp: step }), null);
  assert.match(PAGE, /catchUp: UPGRADE\.read\?\.catch_up \?\? null/);
  assert.match(PAGE, /\$\{esc\(s\.label \?\? \(s\.state === 'done' \? 'Run again' : 'Run'\)\)\}<\/button>\$\{s\.label \? `<code>\$\{esc\(s\.command\)\}<\/code><button class="copy" data-copy="\$\{esc\(s\.command\)\}"/, 'a named button shows its command to copy beside it');
  const posts = fs.readFileSync(path.join(systemRoot(), 'train', 'ops', 'node', 'posts.mjs'), 'utf8');
  assert.match(posts, /if \(id === CATCH_UP\) return catchUpRun\(c, hop\);/);
  assert.match(posts, /const catchUpWords = \(to\) => \[CATCH_UP_TOOL, \.\.\.\(to \? \['--to', to\] : \[\]\)\];/);
  assert.match(posts, /const step = catchUpOf\(c, hop\);\n {2}const \[file, \.\.\.rest\] = catchUpWords\(step\.to\);\n {2}return \{ to: step\.to, step, run: \[process\.execPath, \[file, \.\.\.\(c\.hub \? \['--in-page'\] : \[\]\), \.\.\.rest\]\], where: where\(c\), root: c\.product, refused: null \};/, "the server runs its own copy's catch-up for the button's release, never a command from the request");
  const many = Array.from({ length: 12 }, (_, i) => `  pid ${i + 1}, on 0.8.4: reconnect`).join('\n');
  assert.deepEqual(caughtUp(0, `checkout\nserver\nheader\n${many}\n`, ''), { state: 'done', why: `checkout\nserver\nheader\n${many}` }, 'every line, never the last eight');
  assert.deepEqual(caughtUp(3, 'checkout\norigin/main holds 0.8.4, not 0.8.5\n', ''), { state: 'waiting', why: 'checkout\norigin/main holds 0.8.4, not 0.8.5' });
  assert.deepEqual(caughtUp(1, 'checkout: not moved\n', 'boom\n'), { state: 'refused', why: 'checkout: not moved\nboom' });
});

// protects: the strip still sending a person to a new session for a status MCP behind, past #2212's reload and the catch-up's list
test("the strip and the part's move for a status MCP behind point at the catch-up and its list of sessions", () => {
  const C = components([R('copy', '0.8.5'), { ...R('mcp', '0.8.4'), label: 'the status MCP of 1 open session' }]);
  const s = stripOf({ gap: null, since: null, now: 0, hub: true, list: C.list, reference: C.reference, seen: () => false });
  assert.deepEqual([s?.text, s?.upgrade], ['The status MCP of 1 open session runs 0.8.4, the copy is 0.8.5: the upgrade screen says what each session behind needs, a reconnect that keeps the conversation.', true]);
  assert.doesNotMatch(MOVES.mcp.text, /new session|Rewind/);
  assert.match(MOVES.mcp.text, /Finish update/);
  assert.match(PAGE, /\$\{s\.upgrade \? ' <a class="upl" href="#upgrade">Open the upgrade screen<\/a>' : ''\}/);
});

// protects: POST /upgrade, which runs commands, unprobed behind a proxy, or its probe taken from another page's address
test("POST /upgrade is one of the probed actions, page-only as Say and Close, and its buttons go off with the header's line where a proxy refuses it", () => {
  assert.equal(ACTIONS.upgrade, "an upgrade step's Run");
  assert.equal(offLine(new Map([['upgrade', { why: 'HTTP 405' }]]), ['refresh', 'upgrade'], '/<action>'), "Behind this proxy: an upgrade step's Run is off (HTTP 405); Refresh works. The view updates by itself; the rest work on the machine, or once the proxy passes POST /<action>.");
  assert.match(PAGE, /^const SHOWN = PID == null \? \['refresh', 'say', 'train-quality', 'finding', 'upgrade'\] : \['refresh', 'say', 'restart', 'train-quality', 'finding', 'upgrade'\];$/m);
  assert.match(PAGE, /if \(OFF\.has\('upgrade'\)\) for \(const b of \$\('#upgrade'\)\.querySelectorAll\('button\[data-step\], button\[data-hand\]'\)\) \{ b\.disabled = true; b\.title = offSaid\(\); \}/);
  assert.match(PAGE, /if \(!p\.ok && p\.off\) turnOff\(\[\{ action: 'upgrade', \.\.\.p \}\]\);/);
  const server = fs.readFileSync(path.join(systemRoot(), 'train', 'ops', 'server.mjs'), 'utf8');
  assert.match(server, /if \(\['say', 'finding', 'upgrade'\]\.includes\(action\) && !fromPage\(req\)\) return json\(res, 403/);
});
