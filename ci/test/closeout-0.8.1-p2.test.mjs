// Imported first: the made-up names and this file's own HOME, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { resolveRelease } from '../../cloud-reviewer/codex-train.mjs';
import { config } from '../../lib/config.mjs';
import { fakeHost } from '../../lib/code-host/fake.mjs';
import { stateFolder } from '../../lib/settings.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { TRAINS_RECORDED_CASE } from '../../quality/check-views/trains.mjs';
import { stateDir } from '../../train/beat-file.mjs';
import { runner } from '../../lib/command-result.mjs';
import { install, lockOf, lockReason } from '../../train/dispatch-cron.mjs';
import { beat, lanesFile } from '../../train/heartbeat.mjs';
import { trainRelease } from '../../train/train-release.mjs';
import { EXIT, main as waitMain } from '../../train/wait-for.mjs';
import { restCarsSaid } from './fixtures/issue-gh.mjs';

const ROOT = systemRoot();
const REPO = config().repo;
const made = /** @type {string[]} */ ([]);
const tmp = (/** @type {string} */ name) => made[made.push(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `closeout-p2-2191-${name}-`)))) - 1];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (/** @type {string} */ dir, /** @type {Record<string, string>} */ files) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
};
const viewSql = (/** @type {string} */ store, /** @type {string} */ name) => fs.readFileSync(path.join(ROOT, 'quality', store, `${name}.sql`), 'utf8');
const cteOf = (/** @type {string} */ sql, /** @type {string} */ name) => sql.slice(sql.indexOf(`${name} AS (`), sql.indexOf('\n),', sql.indexOf(`${name} AS (`)));

/** @param {() => boolean | Promise<boolean>} done @param {string} what */
async function until(done, what, ms = 30_000) {
  for (const end = Date.now() + ms; !(await done()); await new Promise((r) => setTimeout(r, 100))) if (Date.now() > end) throw new Error(`not in ${ms / 1000} s: ${what}`);
}

// protects: [2191-abfda9] a keep after an owner ruling, which records the ruled commit, taking the developer's own test edits out of the A/B as the author's
test('[2191-abfda9] v_locked_tests: a kept row naming the developer\'s commit leaves its test edits counted; the author\'s locked commits stay out, in both stores', () => {
  for (const store of ['views', 'views-sqlite']) assert.match(cteOf(viewSql(store, 'v_locked_tests'), 'authored'), /WHERE [`"]commit[`"] IS NOT NULL AND state = 'locked' AND IFNULL\(harness, ''\) != 'owner'/, store);
  const T = (/** @type {string} */ hm) => `2026-12-07T${hm}:00.000Z`;
  const commit = (/** @type {string} */ sha, /** @type {object} */ o = {}) => ({ pr: 9801, head: 'h9801', sha, parents: 1, recorded_at: T('10:00'), source: 'fixture', ...o });
  const lock = (/** @type {number} */ revision, /** @type {string} */ state, /** @type {string} */ sha, /** @type {string} */ harness) => ({ car_issue: 9702, revision, path: 'ci/test/x.test.mjs', state, commit: sha, harness, recorded_at: T(`0${revision}:00`), source: 'locked-test', billing: 'subscription' });
  const db = fixtureJournal({
    rows: {
      cars: [{ pr: 9801, car_issue: 9702, train_issue: 9790, branch: 'fix/9702-x', opened_at: T('08:00'), merged_at: T('10:00'), recorded_at: T('10:00'), source: 'fixture', set_bug_fix: true, set_locked_test: 'locked' }],
      car_commits: [commit('a1'), commit('a1', { path: 'ci/test/x.test.mjs', status: 'modified', additions: 40, deletions: 0 }), commit('d1'), commit('d1', { path: 'ci/test/x.test.mjs', status: 'modified', additions: 6, deletions: 2 }), commit('d1', { path: 'lib/fix.mjs', status: 'modified', additions: 30, deletions: 5 })],
      car_diffs: [{ pr: 9801, head: 'h9801', path: 'lib/fix.mjs', status: 'modified', additions: 30, deletions: 5, recorded_at: T('10:00'), source: 'fixture' }],
      locked_tests: [lock(1, 'locked', 'a1', 'codex'), lock(2, 'kept', 'd1', 'claude-code')],
    },
    asRows: { v_railgun: [{ repo: REPO, car_issue: 9702, release_pr: false, go_to_ready_min: 60 }] },
  });
  try {
    const [row] = db.query('SELECT test_lines_added, test_lines_deleted, keeps FROM v_locked_tests WHERE car_issue = 9702');
    assert.deepEqual([row.test_lines_added, row.test_lines_deleted, row.keeps].map(Number), [6, 2, 1], "the developer's d1, named by the keep, counted; the author's a1 left out");
  } finally {
    db.close();
  }
});

// protects: [2191-83ec7a] the Codex release review's cost, recorded on the release PR, missing from the train's review cost and to-pay figures
test('[2191-83ec7a] v_trains adds a codex-release run on the release PR to the train\'s review cost and to-pay figures, in both stores', () => {
  for (const store of ['views', 'views-sqlite']) assert.match(cteOf(viewSql(store, 'v_trains'), 'whole'), /WHERE \(pr IS NULL OR source = 'codex-release'\) AND train_issue IS NOT NULL AND source NOT IN \('grill', 'review'\)/, store);
  const mine = (/** @type {object[]} */ rows) => rows.map((r) => ({ repo: REPO, ...r }));
  const read = (/** @type {object[]} */ whole) => {
    const c = TRAINS_RECORDED_CASE;
    const db = fixtureJournal({
      rows: { trains: c.recorded },
      asRows: { v_cars: mine(c.cars).map((r) => ({ ...r, live_at: r.live_at == null ? null : Date.parse(r.live_at) / 1000 })), car_events_latest: mine(c.events), review_runs_latest: mine(whole), findings_latest: mine(c.findings) },
    });
    try {
      const [row] = db.query('SELECT review_cost_usd, review_cost_unknown, to_pay_usd, to_pay_unknown FROM v_trains WHERE train_issue = 9001');
      return Object.values(row).map((v) => Math.round(Number(v) * 1e4) / 1e4);
    } finally {
      db.close();
    }
  };
  const before = read(TRAINS_RECORDED_CASE.whole);
  const after = read([...TRAINS_RECORDED_CASE.whole, { pr: 9300, train_issue: 9001, cost_usd: 4, billing: 'platform key', source: 'codex-release' }, { pr: 9300, train_issue: 9001, cost_usd: null, billing: 'platform key', source: 'codex-release' }]);
  assert.deepEqual(after, [before[0] + 4, before[1] + 1, before[2] + 4, before[3] + 1]);
});

/** @param {number} port @param {string} pathname @returns {Promise<string>} */
const get = (port, pathname) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: pathname }, (res) => {
    let body = '';
    res.on('data', (d) => (body += d));
    res.on('end', () => resolve(body));
  }).on('error', reject);
});

// protects: [2191-c4e4ac] a standalone Factory Center ending on a settings line its loader refuses, or adopting half of a refused change (a new deployment with the old direction)
test('[2191-c4e4ac] a standalone Factory Center keeps its deployment and to-do place through a refused RT_TODO_LIST or RT_PRODUCT_DOC, and adopts the change once it is corrected and the settings change again', { timeout: 180_000 }, async () => {
  const dir = tmp('standalone');
  const home = tmp('standalone-home');
  fs.mkdirSync(path.join(dir, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
  const place = (/** @type {string} */ name) => `git ${path.join(dir, name)} rt/todo TODO.md`;
  const settings = path.join(dir, 'rational-trains.env');
  const product = path.join(dir, 'rational-trains.product.conf');
  fs.writeFileSync(settings, `RT_TODO_LIST="${place('first')}"\n`);
  const env = { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', PATH: `${path.join(ROOT, 'ci', 'test', 'fixtures', 'no-gh')}${path.delimiter}${process.env.PATH}` };
  delete env.RT_TODO_LIST;
  delete env.RT_DEPLOYMENT;
  const child = spawn(process.execPath, [path.join(dir, 'rational-trains', 'train', 'ops', 'server.mjs'), '--product', dir, '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const running = () => child.exitCode === null && child.signalCode === null;
  const record = (/** @type {string | null} */ deployment) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(stateFolder(home, deployment), 'ops-center.json'), 'utf8'));
    } catch {
      return null;
    }
  };
  const refusals = () => out.split('\n').filter((l) => / and were refused: it keeps the ones it runs on/.test(l)).length;
  const quiet = () => new Promise((r) => setTimeout(r, 4000));
  try {
    await until(() => /Factory Center on http:\/\/127\.0\.0\.1:\d+\//.test(out), `the server's address: ${out}`);
    const port = Number(/Factory Center on http:\/\/127\.0\.0\.1:(\d+)\//.exec(out)?.[1]);
    const destination = async () => JSON.parse(await get(port, '/view.json')).views?.todo?.destination ?? null;
    await until(async () => (await destination().catch(() => null)) === place('first'), `the first place on the To-do tab: ${out}`, 60_000);

    fs.writeFileSync(settings, `RT_DEPLOYMENT=beta-2191\nRT_TODO_LIST="not a place"\n`);
    await until(() => refusals() === 1 || !running(), `the refusal of RT_TODO_LIST: ${out}`);
    await quiet();
    assert.ok(running(), `the server runs on: ${out}`);
    assert.deepEqual([record('beta-2191'), await destination()], [null, place('first')], 'neither the deployment nor the to-do place moved');
    fs.writeFileSync(settings, `RT_DEPLOYMENT=beta-2191\nRT_TODO_LIST="${place('second')}"\n`);
    await until(() => record('beta-2191')?.todo?.destination === place('second'), `the corrected settings adopted: ${out}`, 60_000);

    fs.writeFileSync(product, 'RT_PRODUCT_DOC=direction.txt\n');
    fs.writeFileSync(settings, `RT_DEPLOYMENT=gamma-2191\nRT_TODO_LIST="${place('third')}"\n`);
    await until(() => refusals() === 2 || !running(), `the refusal of RT_PRODUCT_DOC: ${out}`);
    await quiet();
    assert.ok(running(), `the server runs on: ${out}`);
    assert.deepEqual([record('gamma-2191'), record('beta-2191')?.todo?.destination, await destination()], [null, place('second'), place('second')], 'a valid deployment and to-do change beside a refused direction: none adopted');
    fs.writeFileSync(product, 'RT_PRODUCT_DOC=none\n');
    await until(() => record('gamma-2191')?.todo?.destination === place('third'), `the change adopted once the product file, a settings file too (#2158), is corrected: ${out}`, 60_000);
    assert.equal(refusals(), 2);
  } finally {
    child.kill();
    await until(() => !running(), 'the server stops');
  }
});

// protects: [2191-ffa569] a wait that timed out before its folder existed left open in the ledger for good, its key changed once the folder appeared
test('[2191-ffa569] a wait on a file in a folder still missing, behind a linked folder, keeps its key once the folder appears: its event closes the timeout recorded before', async () => {
  const top = tmp('wait');
  const home = path.join(top, 'home');
  fs.mkdirSync(path.join(top, 'real'));
  fs.symlinkSync(path.join(top, 'real'), path.join(top, 'link'));
  const env = { ...process.env, HOME: home, RT_TEST_REAL_HOME: home };
  delete env.RT_DEPLOYMENT;
  const ledger = () => JSON.parse(fs.readFileSync(path.join(stateDir(home, null), 'waits.json'), 'utf8'));
  const args = ['--file', path.join('link', 'later', 'done.txt'), '--timeout', '1s', '--train', '2191'];
  const saved = ['HOME', 'RT_TEST_REAL_HOME', 'RT_DEPLOYMENT'].map((name) => [name, process.env[name]]);
  Object.assign(process.env, { HOME: home, RT_TEST_REAL_HOME: home });
  delete process.env.RT_DEPLOYMENT;
  try {
    const run = (/** @type {number} */ exit) => waitMain(args, { env, cwd: top, wait: async () => ({ exit, line: `stand-in ${exit}` }), repoOf: () => 'example-org/example-product', print: () => {} });
    assert.equal(await run(EXIT.timeout), EXIT.timeout);
    assert.deepEqual(Object.values(ledger().waits).map((w) => w.timeouts), [1], 'the timeout is recorded');
    fs.mkdirSync(path.join(top, 'real', 'later'));
    fs.writeFileSync(path.join(top, 'real', 'later', 'done.txt'), 'done\n');
    assert.equal(await run(EXIT.event), EXIT.event);
    assert.deepEqual(ledger().waits, {}, 'its event closed the same wait');
    assert.equal(Object.keys(ledger().ended).length, 1);
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

// protects: [2191-30a7a0] a reopened car's lane given back, or its beat counted done, by a beat with no board on the read copy's stale Done
test('[2191-30a7a0] with the board off, a lane\'s car the read copy calls Done keeps its lane unless the write store reads Done too; an unread one keeps it', async () => {
  const lanesAfter = async (/** @type {(cars: number[]) => Promise<Record<string, string>>} */ fresh) => {
    const dir = tmp('beat');
    fs.writeFileSync(lanesFile(2098, dir), JSON.stringify({ 1: 2191, 2: 2192 }));
    const s = await beat(2098, { dir, fresh, gh: () => restCarsSaid([2191, 2192]), readStatusImpl: (/** @type {number} */ n) => ({ status: n === 2191 ? 'Done' : 'In Progress' }), primeImpl: () => {}, statusImpl: async () => {}, leasesImpl: async () => [], account: null, systemName: () => null, clock: null, load: null });
    return [JSON.parse(fs.readFileSync(lanesFile(2098, dir), 'utf8')), s.done, s.inProgress.map((/** @type {{ car: number }} */ p) => p.car)];
  };
  /** @type {number[][]} */
  const asked = [];
  assert.deepEqual(await lanesAfter(async (cars) => (asked.push(cars), { 2191: 'In Progress' })), [{ 1: 2191, 2: 2192 }, 0, [2191, 2192]], 'reopened: its lane kept, and the beat counts it in progress');
  assert.deepEqual(asked, [[2191]], 'only the Done car is read again');
  assert.deepEqual(await lanesAfter(async () => ({ 2191: 'Done' })), [{ 2: 2192 }, 1, [2192]], 'Done in the write store too: its lane given back');
  assert.deepEqual(await lanesAfter(async () => Promise.reject(new Error('the store is down'))), [{ 1: 2191, 2: 2192 }, 1, [2192]], "unread: its lane kept, the copy's Status counted");
});

// protects: [2191-6e98a0] the --install cure failing on a dispatcher's worktree removed by hand while git still holds it locked
test('[2191-6e98a0] --install over a removed but locked dispatcher worktree unlocks and prunes it, makes it again and locks it again', () => {
  const top = tmp('install');
  const [bare, repo, wt] = ['origin.git', 'primary', 'rt-dispatcher'].map((n) => path.join(top, n));
  git(top, 'init', '-q', '--bare', '-b', 'main', bare);
  git(top, 'init', '-q', '-b', 'main', repo);
  write(repo, { [`${systemPrefix()}train/dispatch.sh`]: '#!/bin/sh\n' });
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'the dispatcher');
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'worktree', 'add', '-q', '--detach', wt, 'origin/main');
  git(repo, 'worktree', 'lock', '--reason', 'a person\'s own lock', wt);
  fs.rmSync(wt, { recursive: true, force: true });
  assert.equal(lockOf(runner, repo, wt), "a person's own lock", 'git still holds the removed worktree locked');
  /** @type {string[]} */
  const others = [];
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => (cmd === 'git' ? runner(cmd, args, o) : (others.push(cmd), { status: 0, stdout: '', stderr: '' }));
  const c = { repo, worktree: wt, crontab: 'crontab-stand-in', cronLog: path.join(top, 'cron.log'), log: path.join(top, 'dispatch.log'), deployment: null, home: path.join(top, 'home'), stateDir: path.join(top, 'state'), env: {} };
  const said = install(c, run, { processOnly: [] });
  assert.match(said, /== the removed dispatcher's worktree .* was still locked: unlocked and pruned, to be made again/);
  assert.match(said, /== made the dispatcher's worktree .*, detached at origin\/main/);
  assert.ok(fs.existsSync(path.join(wt, systemPrefix(), 'train', 'dispatch.sh')), 'made again');
  assert.equal(lockOf(runner, repo, wt), lockReason(null), 'locked again');
  assert.ok(others.length > 0 && others.every((cmd) => cmd !== 'git'), 'the schedule went through the stand-in alone');
});

// protects: [2191-1bc833] a release record committing or deleting a person's untracked file under status.showUntrackedFiles=no
test('[2191-1bc833] the train release refuses a worktree with an untracked file under status.showUntrackedFiles=no', () => {
  const repo = tmp('release');
  git(repo, 'init', '-q', '-b', 'train/0.9.9');
  git(repo, 'config', 'status.showUntrackedFiles', 'no');
  write(repo, { VERSION: '0.9.8\n' });
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'base');
  write(repo, { 'notes/mine.txt': 'a person\'s own file\n' });
  assert.equal(git(repo, 'status', '--porcelain'), '', 'git status alone hides it');
  /** @type {string[]} */
  const ran = [];
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (ran.push([cmd, ...args].join(' ')), execFileSync(cmd, args, { cwd: repo, encoding: 'utf8' }));
  assert.throws(() => trainRelease({ train: 2098, sh, copy: false }), /^Error: the worktree has uncommitted changes$/);
  assert.deepEqual(ran, ['git status --porcelain --untracked-files=all']);
});

// protects: [2191-231cbf] the release review's brief based at a late car's merge, so the release commit before it falls out of the reviewed diff
test('[2191-231cbf] the release brief starts before the train\'s first release commit, so a car merged after it leaves the release commit in the diff', () => {
  const dir = tmp('brief');
  const work = path.join(dir, 'work');
  git(dir, 'init', '-q', '--bare', 'origin.git');
  fs.mkdirSync(work);
  git(work, 'init', '-q', '-b', 'main');
  write(work, { VERSION: '0.9.0\n', 'src/a.js': 'export const a = 1;\n' });
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'base');
  git(work, 'remote', 'add', 'origin', path.join(dir, 'origin.git'));
  git(work, 'push', '-q', 'origin', 'main');
  git(work, 'checkout', '-qb', 'train/0.9.1');
  const merge = (/** @type {number} */ n, /** @type {Record<string, string>} */ files) => {
    git(work, 'checkout', '-qb', `fix/${n}-car`);
    write(work, files);
    git(work, 'add', '-A');
    git(work, 'commit', '-qm', `car ${n}`);
    git(work, 'checkout', '-q', 'train/0.9.1');
    git(work, 'merge', '-q', '--no-ff', `fix/${n}-car`, '-m', `Merge pull request #${n} from example-owner/fix/${n}-car`, '-m', `Car ${n} (#${n})`);
    return git(work, 'rev-parse', 'HEAD');
  };
  const firstMerge = merge(11, { 'src/a.js': 'export const a = 2;\n' });
  write(work, { VERSION: '0.9.1\n' });
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'v0.9.1 release: train #2098, Publish Ready; the notes merged since: #11');
  const release = git(work, 'rev-parse', 'HEAD');
  const lateMerge = merge(12, { 'src/b.js': 'export const b = 1;\n' });
  git(work, 'push', '-q', 'origin', 'train/0.9.1');
  const host = fakeHost({ prs: [{ number: 50, head: lateMerge, state: 'OPEN', title: 'v0.9.1: train #2098', branch: 'train/0.9.1', base: 'main' }] });
  const [brief] = resolveRelease({ pr: 50, host, repo: work }).train;
  assert.deepEqual([brief.base, brief.merge], [firstMerge, lateMerge], 'based at the release commit\'s first parent, not at the late merge');
  assert.ok(git(work, 'rev-list', `${brief.base}..${brief.merge}`).split('\n').includes(release), 'the release commit is in the reviewed range');
  assert.ok(String(brief.focus).includes(`at its last car merge (${firstMerge.slice(0, 7)}), the parent of its first release commit`), String(brief.focus));
});
