// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountSaid, carsSaid, COMMENTED } from '../../ci/test/fixtures/issue-gh.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { assembleCars, boundedScorecard, SCORECARD_MAX_AGE_MS, trainScorecard, updateTrainStatus } from '../../quality/train-status.mjs';
import { tryHold } from '../../lib/lock.mjs';

// #1454: five status posters of one train, about 3 GB each, took the box down on 2026-11-20.
const NOW = '2026-11-20T21:00:00.000Z';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1454-'));
const asked = (dir) => path.join(dir, 'status-485.pending');

function ghStub({ onWrite = () => {} } = {}) {
  const writes = [];
  const sub = () => carsSaid([{ number: 1, title: 'a car', state: 'OPEN' }]);
  const raw = (args) => {
    if (args[1] === 'user') return accountSaid('example-owner');
    if (args[1] !== 'comment') return '';
    (writes.push(args[2]), onWrite());
    return COMMENTED;
  };
  return { writes, sub, raw };
}

const quiet = async (fn) => {
  const errs = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (errs.push(String(s)), true);
  try {
    return [await fn(), errs.join('')];
  } finally {
    process.stderr.write = write;
  }
};

test('a refresh that finds a build of its train running writes nothing and leaves its request to it', async () => {
  const dir = tmp();
  const fd = tryHold(path.join(dir, 'status-485.lock'));
  assert.notEqual(fd, null);
  try {
    const gh = ghStub();
    const [r, said] = await quiet(() => updateTrainStatus(485, { post: true, gh: gh.sub, ghRaw: gh.raw, token: 't', queryImpl: async () => [], now: NOW, dir }));
    assert.deepEqual([r.ok, r.skipped, gh.writes], [true, true, []]);
    assert.ok(fs.readFileSync(asked(dir), 'utf8').length > 0);
    assert.match(said, /#485: another build runs; it writes this request too/);
  } finally {
    fs.closeSync(/** @type {number} */ (fd));
  }
});

test('a request made during a build is built again by its owner, with no later event', async () => {
  const dir = tmp();
  let builds = 0;
  const queryImpl = async (sql) => {
    if (sql.includes('cars_latest') && ++builds === 1) fs.writeFileSync(asked(dir), 'a newer request');
    return [];
  };
  const gh = ghStub();
  const [r] = await quiet(() => updateTrainStatus(485, { post: true, gh: gh.sub, ghRaw: gh.raw, token: 't', queryImpl, now: NOW, dir }));
  assert.equal(r.ok, true);
  assert.deepEqual([builds, gh.writes], [2, ['485']]);
});

// protects: a lock owner's later pass shows the newest heartbeat, not the one it was called with (#1498)
test('a pass after the first reads the beat from disk', async () => {
  const dir = tmp();
  const beatDir = tmp();
  const bodies = [];
  let builds = 0;
  const queryImpl = async (sql) => {
    if (sql.includes('cars_latest') && ++builds === 1) {
      fs.writeFileSync(path.join(beatDir, 'heartbeat-485.json'), JSON.stringify({ at: NOW, account: 'newer-account' }));
      fs.writeFileSync(asked(dir), 'a newer request');
    }
    return [];
  };
  const gh = ghStub();
  const raw = (args, body) => (args[0] === 'issue' && args[1] === 'comment' && bodies.push(body), gh.raw(args));
  await quiet(() => updateTrainStatus(485, { post: true, gh: gh.sub, ghRaw: raw, token: 't', queryImpl, now: NOW, dir, beatDir, beat: { at: NOW, account: 'older-account' } }));
  assert.equal(builds, 2);
  assert.match(bodies.at(-1), /newer-account/);
});

test('a request made in the handoff, after the last check, is built again too', async () => {
  const dir = tmp();
  let builds = 0;
  const gh = ghStub({ onWrite: () => gh.writes.length === 1 && fs.writeFileSync(asked(dir), 'asked while letting go') });
  const queryImpl = async (sql) => (sql.includes('cars_latest') && builds++, []);
  await quiet(() => updateTrainStatus(485, { post: true, gh: gh.sub, ghRaw: gh.raw, token: 't', queryImpl, now: NOW, dir }));
  assert.deepEqual([builds, gh.writes.length], [2, 2]);
});

test("a lock whose process has ended is taken, never waited on", async () => {
  const dir = tmp();
  const lock = path.join(dir, 'status-485.lock');
  const held = spawnSync(process.execPath, ['--input-type=module', '-e', `import { tryHold } from ${JSON.stringify(new URL('../../lib/lock.mjs', import.meta.url).href)}; process.exit(tryHold(${JSON.stringify(lock)}) == null ? 1 : 0);`]);
  assert.equal(held.status, 0);
  const gh = ghStub();
  await quiet(() => updateTrainStatus(485, { post: true, gh: gh.sub, ghRaw: gh.raw, token: 't', queryImpl: async () => [], now: NOW, dir }));
  assert.deepEqual(gh.writes, ['485']);
});

test('a lock that cannot be taken is no throw: the status is built without one', async () => {
  const gh = ghStub();
  const holdImpl = () => {
    throw new Error('flock could not run (spawnSync flock ENOENT)');
  };
  const [r, said] = await quiet(() => updateTrainStatus(485, { post: true, gh: gh.sub, ghRaw: gh.raw, token: 't', queryImpl: async () => [], now: NOW, dir: tmp(), holdImpl }));
  assert.deepEqual([r.ok, gh.writes], [true, ['485']]);
  assert.match(said, /#485: no lock \(flock could not run \(spawnSync flock ENOENT\)\); built without one/);
});

test("a train's scorecard is read once in its window, a failed read too", async () => {
  const dir = tmp();
  let reads = 0;
  let at = Date.parse(NOW);
  const clock = () => at;
  const ok = async (sql) => (reads++, sql.includes('v_train_scorecard') ? [{ train_issue: '9', started_at: null }] : []);
  const first = await trainScorecard(9, { token: 't', queryImpl: ok, gh: () => '[]', now: NOW, dir, clock });
  assert.match(first, /\*\*Scorecard so far\*\*/);
  assert.equal(await trainScorecard(9, { token: 't', queryImpl: ok, gh: () => '[]', now: NOW, dir, clock }), first);
  assert.equal(reads, 1);
  at += SCORECARD_MAX_AGE_MS;
  await trainScorecard(9, { token: 't', queryImpl: ok, gh: () => '[]', now: NOW, dir, clock });
  assert.equal(reads, 2);
  const failed = tmp();
  const down = async () => (reads++, Promise.reject(new Error('over its 120 s budget, stopped')));
  const [none, said] = await quiet(() => trainScorecard(9, { token: 't', queryImpl: down, now: NOW, dir: failed, clock }));
  const [again, told] = await quiet(() => trainScorecard(9, { token: 't', queryImpl: down, now: NOW, dir: failed, clock }));
  assert.deepEqual([none, again, reads], ['', '', 3]);
  assert.match(said, /the scorecard was not read \(over its 120 s budget, stopped\); the status goes out without it/);
  assert.match(told, /was not read at .* \(over its 120 s budget, stopped\); the status goes out without it until /);
});

// protects: the release's status shows the scorecard read after released_at, not the cached one (#1498)
test('a fresh scorecard read skips the cache and refills it', async () => {
  const dir = tmp();
  let reads = 0;
  const ok = async (sql) => (reads++, sql.includes('v_train_scorecard') ? [{ train_issue: '9', started_at: null }] : []);
  const clock = () => Date.parse(NOW);
  await trainScorecard(9, { token: 't', queryImpl: ok, gh: () => '[]', now: NOW, dir, clock });
  await trainScorecard(9, { token: 't', queryImpl: ok, gh: () => '[]', now: NOW, dir, clock, fresh: true });
  await trainScorecard(9, { token: 't', queryImpl: ok, gh: () => '[]', now: NOW, dir, clock });
  assert.equal(reads, 2);
});

// protects: a fresh request that finds the lock taken still reaches the build that holds it (#1498)
test('a fresh request drops the cached scorecard even when another build runs', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'scorecard-485.json'), JSON.stringify({ at: Date.now(), block: 'old' }));
  const fd = tryHold(path.join(dir, 'status-485.lock'));
  try {
    const gh = ghStub();
    await quiet(() => updateTrainStatus(485, { post: true, gh: gh.sub, ghRaw: gh.raw, token: 't', queryImpl: async () => [], now: NOW, dir, freshScorecard: true }));
    assert.equal(fs.existsSync(path.join(dir, 'scorecard-485.json')), false);
  } finally {
    fs.closeSync(/** @type {number} */ (fd));
  }
});

// protects: [1829-54eff2] a build already reading caching the pre-release scorecard after a fresh request dropped it
test('[1829-54eff2] a scorecard read begun before a fresh request never writes its block back', async () => {
  const dir = tmp();
  const clock = () => Date.parse(NOW);
  /** @type {() => void} */
  let release = () => {};
  const held = new Promise((resolve) => (release = () => resolve(undefined)));
  const slow = async (sql) => (await held, sql.includes('v_train_scorecard') ? [{ train_issue: '485', started_at: null }] : []);
  const running = trainScorecard(485, { token: 't', queryImpl: slow, gh: () => '[]', now: NOW, dir, clock });
  const fd = tryHold(path.join(dir, 'status-485.lock'));
  try {
    const gh = ghStub();
    await quiet(() => updateTrainStatus(485, { post: true, gh: gh.sub, ghRaw: gh.raw, token: 't', queryImpl: async () => [], now: NOW, dir, freshScorecard: true }));
  } finally {
    fs.closeSync(/** @type {number} */ (fd));
  }
  release();
  assert.match(await running, /\*\*Scorecard so far\*\*/, 'the running build still shows what it read');
  assert.equal(fs.existsSync(path.join(dir, 'scorecard-485.json')), false, 'but keeps none of it');
  let reads = 0;
  const after = async (sql) => (reads++, sql.includes('v_train_scorecard') ? [{ train_issue: '485', started_at: null }] : []);
  await trainScorecard(485, { token: 't', queryImpl: after, gh: () => '[]', now: NOW, dir, clock });
  await trainScorecard(485, { token: 't', queryImpl: after, gh: () => '[]', now: NOW, dir, clock });
  assert.equal(reads, 1, 'a read begun after the drop keeps its block');
  fs.writeFileSync(path.join(dir, 'scorecard-485.json'), JSON.stringify({ at: Date.parse(NOW), block: 'pre-release', mark: null }));
  await trainScorecard(485, { token: 't', queryImpl: after, gh: () => '[]', now: NOW, dir, clock });
  assert.equal(reads, 2, 'a block written under an older mark, past the check, is never read');
});

// protects: the run order, a car's own events and its reviewers' sums (#1498)
test('assembleCars orders, filters and sums each car', () => {
  const issues = [{ number: 1, title: 'a', state: 'OPEN' }, { number: 2, title: 'b', state: 'CLOSED' }, { number: 3, title: 'c', state: 'OPEN' }];
  const prOf = new Map([[1, { pr: 11, branch: 'b1', opened_at: '2026-11-20T10:00:00Z' }], [2, { pr: 12, opened_at: '2026-11-20T09:00:00Z' }]]);
  const reviews = [{ pr: 11, reviewer: 'sonnet', rounds: 1, kept: 2, real: 1, false_: 1, cost: 0.5, cost_unknown: 0 }, { pr: 11, reviewer: 'sonnet', rounds: 1, kept: 1, real: 1, false_: 0, cost: null, cost_unknown: 1 }];
  const events = [{ event_id: 'x', pr: 11, stage: 'issue_opened', detail: '#9', ts: NOW }, { event_id: 'y', pr: 11, stage: 'pr_opened', ts: NOW }];
  const tests = [{ run_id: 'r', pr: null, branch: 'b1', started_at: NOW, wall_seconds: 60, commit: 'c', verdict: 'PASS' }];
  const cars = assembleCars(issues, { prOf, reviews, events, tests }, { order: [1] });
  assert.deepEqual(cars.map((c) => c.issue), [1, 2, 3]);
  assert.deepEqual(cars[0].events.map((e) => e.stage), ['pr_opened', 'tests_start', 'tests_end']);
  assert.deepEqual([cars[0].reviews.sonnet.rounds, cars[0].reviews.sonnet.kept, cars[0].reviews.sonnet.costUnknown], [2, 3, 1]);
  assert.deepEqual([cars[1].closed, cars[2].pr], [true, null]);
  assert.deepEqual(assembleCars(issues, { prOf, reviews: [], events: [], tests: [] }).map((c) => c.issue), [2, 1, 3]);
  const failed = [{ pr: 11, reviewer: 'sonnet', gate: 'FAIL: HTTP 402' }, { pr: 11, reviewer: 'kimi', gate: 'FAIL' }];
  const [withFailed] = assembleCars(issues, { prOf, reviews, events, tests, failed }, { order: [1] });
  assert.deepEqual([withFailed.reviews.sonnet.rounds, withFailed.reviews.sonnet.failed, withFailed.reviews.kimi], [1, 'balance', undefined]);
});

/** A stand-in history.mjs: its readScorecard() is `body`. */
function history(body) {
  const file = path.join(tmp(), 'history.mjs');
  fs.writeFileSync(file, `export async function readScorecard() {\n${body}\n}\n`);
  return pathToFileURL(file).href;
}

test('the bounded read returns the rows, its big integers as text', async () => {
  const rows = await boundedScorecard({ history: history("return [{ train_issue: '9', n: 12345678901234567890n }];") });
  assert.deepEqual(rows, [{ train_issue: '9', n: '12345678901234567890' }]);
});

test('a read past its heap is stopped, and so is one past its time', async () => {
  const heap = { ms: 60_000, rssMb: 4096, heapMb: 32 };
  await assert.rejects(boundedScorecard({ budget: heap, history: history('const a = []; for (;;) a.push(new Array(1e5).fill(Math.random()));') }), /over its 32 MB heap/);
  const time = { ms: 500, rssMb: 4096, heapMb: 64 };
  await assert.rejects(boundedScorecard({ budget: time, history: history('setInterval(() => {}, 1000); return new Promise(() => {});') }), /over its 0\.5 s budget, stopped/);
});
