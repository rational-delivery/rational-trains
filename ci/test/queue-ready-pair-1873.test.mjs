// Imported first: the made-up names and a HOME of its own, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeHost } from '../../lib/code-host/fake.mjs';
import { stateDir } from '../../lib/files.mjs';
import { beat } from '../../train/heartbeat.mjs';
import { admit, heartbeatLeases, leases, localStore, main as leaseMain, queueLanes } from '../../train/lease.mjs';
import { docsPageItems, reachOf } from '../../train/plan-lint.mjs';
import { heldMark, heldPast, markHeld } from '../../train/queue-held.mjs';
import { baselinePlaces, docsPages, isInfoPath } from '../../train/queue-order.mjs';
import { PR_HEAD_FIELDS, releaseCar, startCheck, touchesCheck } from '../../train/release-queue.mjs';
import { standIn } from '../../train/touches.mjs';
import { inDir, repo, shIn } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';
import { oneSide } from './fixtures/product.mjs';
import { restCarsSaid } from './fixtures/issue-gh.mjs';
import { trackerAnswer } from './fixtures/tracker-gh.mjs';

const TRAIN = 7;
const BRANCH = 'train/0.5.x';
const READY = 'Ready for Deployment';
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

const SHARED = ['export const a = 1;', '', 'export const b = 2;', '', 'export const c = 3;', '', 'export const d = 4;', ''].join('\n');

function pair({ same = false } = {}) {
  const r = repo();
  made.push(r.dir);
  r.g('checkout', '-qb', BRANCH);
  r.w('src/shared.js', SHARED);
  r.g('add', '-A');
  r.g('commit', '-qm', 'the shared file');
  r.g('push', '-q', 'origin', BRANCH);
  const car = (/** @type {number} */ n, /** @type {[string, string]} */ [from, to]) => {
    r.g('checkout', '-q', BRANCH);
    r.g('checkout', '-qb', `feat/${n}-car`);
    r.w('src/shared.js', SHARED.replace(from, to));
    r.w(`changelog.d/${n}.md`, `${oneSide() ? '**Change:** fix\n\n' : ''}- **Car ${n}.** It changes the shared file (#${n}).\n`);
    r.g('add', '-A');
    r.g('commit', '-qm', `car ${n}`);
  };
  car(9, ['a = 1', 'a = 9']);
  car(10, same ? ['a = 1', 'a = 10'] : ['d = 4', 'd = 10']);
  return r;
}

function github(/** @type {string} */ work, /** @type {number} */ car) {
  const other = car === 9 ? 10 : 9;
  const { sh, calls } = shIn(work, { headRefName: `feat/${car}-car` });
  const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: work, encoding: 'utf8' }).trim();
  /** @type {(cmd: string, args: string[], opts?: object) => string} */
  const wrapped = (cmd, args, opts) => {
    if (cmd === 'gh' && args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName: `feat/${car}-car`, headRefOid: head(), title: `fix: car ${car} (#${car})` });
    const tracked = cmd === 'gh' ? trackerAnswer(args, { cars: [9, 10] }) : null;
    if (tracked !== null) return tracked;
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return JSON.stringify([{ number: 100 + other, title: `fix: car ${other} (#${other})`, headRefName: `feat/${other}-car` }]);
    if (cmd === 'gh' && args[0] === 'api' && args.some((a) => /\/pulls\/\d+\/files/.test(a))) return `src/shared.js\nchangelog.d/${other}.md\n`;
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'merge') {
      calls.push([cmd, ...args]);
      execFileSync('git', ['push', '-q', 'origin', `${args.at(-1)}:refs/heads/${BRANCH}`], { cwd: work, stdio: 'ignore' });
      return '';
    }
    return sh(cmd, args, opts);
  };
  return { sh: wrapped, calls };
}

async function queue(/** @type {ReturnType<typeof repo>} */ r, /** @type {number} */ car, /** @type {any} */ lanes = undefined) {
  r.g('checkout', '-q', `feat/${car}-car`);
  const { sh, calls } = github(r.work, car);
  /** @type {string[]} */
  const lines = [];
  const out = await inDir(r.work, () => releaseCar({ pr: 100 + car, target: BRANCH, train: TRAIN, releaseDate: () => '2026-10-08', sh, readStatusImpl: () => ({ status: READY }), tag: () => null, headWaitMs: 0, recordImpl: async () => ({ ok: true }), log: (l) => lines.push(l), lanes })).catch((error) => error);
  return { out, lines, merged: calls.some((c) => c[0] === 'gh' && c[2] === 'merge') };
}

// protects: [1873-c52c6f] two Ready cars holding each other at the queue, or a conflict in the shared file merged past
test('[1873-c52c6f] two Ready cars sharing a file both merge with the plain queue command in either order, and a conflict in it stops the second with the file named', async () => {
  for (const order of [[9, 10], [10, 9]]) {
    const r = pair();
    const [first, second] = order;
    const one = await queue(r, first);
    assert.equal(one.merged, true, `#${first} first: ${one.out?.message ?? ''}\n${one.lines.join('\n')}`);
    assert.ok(one.lines.includes(`== touches: shares src/shared.js with #${second} (Ready): released first, #${second} brings it in at its own release`), one.lines.join('\n'));
    const two = await queue(r, second);
    assert.equal(two.merged, true, `#${second} second: ${two.out?.message ?? ''}`);
    const landed = r.g('show', `origin/${BRANCH}:src/shared.js`);
    assert.match(landed, /a = 9;[\s\S]*d = 10;/, `both changes on ${BRANCH}, ${order.join(' then ')}`);
  }

  const r = pair({ same: true });
  assert.equal((await queue(r, 9)).merged, true);
  const stopped = await queue(r, 10);
  assert.equal(stopped.merged, false);
  assert.equal(stopped.out.step, `bring origin/${BRANCH} in`);
  assert.equal(stopped.out.message, `bring origin/${BRANCH} in: conflicts outside the release files: src/shared.js`);
  assert.equal(r.g('status', '--porcelain').trim(), '', 'the merge was aborted for the lane to resolve');
});

// protects: [1873-9af89c] a docs page or a static-analysis baseline shared with a car in progress holding a release or a start
test('[1873-9af89c] a docs-only overlap and the shared static-analysis baselines read as info, never a hold, at the queue and at a lane start', () => {
  const [base] = baselinePlaces();
  const baseline = base ? `${base}eslint.json` : null;
  assert.equal(isInfoPath('docs/designs/train-lanes.md', { prefix: '' }), true);
  assert.equal(isInfoPath('instructions/trains.md', { prefix: '' }), true);
  assert.equal(isInfoPath('rational-trains/docs/x.png', { prefix: 'rational-trains/' }), true);
  assert.equal(isInfoPath('skills/train-review/SKILL.md', { prefix: '' }), false, 'a skill is read as code');
  assert.equal(isInfoPath('src/routes/docs/+page.svelte', { prefix: '' }), false);
  assert.equal(isInfoPath('docs/a.md ~ train/b.mjs', { prefix: '' }), false);
  assert.equal(isInfoPath('ci/static/system-baseline/eslint.json', { baselines: ['ci/static/system-baseline/'], prefix: '' }), true);
  assert.equal(isInfoPath('ci/static/system-baseline/eslint.mjs', { baselines: ['ci/static/system-baseline/'], prefix: '' }), false);

  const files = ['docs/designs/train-lanes.md', ...(baseline ? [baseline] : []), 'train/mine.mjs'];
  const host = fakeHost({ prs: [{ number: 50, head: 'a'.repeat(40), state: 'OPEN', title: 'fix: five (#5)', branch: 'feat/5-five', files: [{ path: 'docs/designs/train-lanes.md' }, ...(baseline ? [{ path: baseline }] : [])] }] });
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => ((cmd === 'gh' ? trackerAnswer(args, { cars: [5, 9] }) : null) ?? assert.fail(`${cmd} ${args.join(' ')}`));
  /** @type {string[]} */
  const logs = [];
  const r = touchesCheck({ pr: 90, issue: 9, train: TRAIN, target: null, files, sh, readStatusImpl: () => ({ status: 'In Progress' }), host, hot: [], release: { list: [] }, log: (l) => logs.push(l) });
  assert.deepEqual([r.info.map((m) => m.car), r.allowed, r.readyFirst], [[5], [], []], 'in progress, and still no hold');
  assert.equal(logs[0], `== touches: info: shares ${files.slice(0, -1).join(', ')} with #5 (In Progress): docs or a static-analysis baseline, which the merge brings in; no hold`);

  const plan = ['**Version:** 0.5.x', '', '| # | car | depends on | touches |', '|---|---|---|---|', '| 1 | #5 | — | `docs/designs/train-lanes.md`, `instructions/trains.md` |', '| 2 | #9 | — | `docs/designs/train-lanes.md`, `instructions/trains.md`, `train/mine.mjs` |'].join('\n');
  const start = startCheck({ train: TRAIN, car: 9, ...standIn({ body: plan, cars: [5, 9], statuses: { 5: 'In Progress' } }) });
  assert.deepEqual([start.overlaps.map((m) => m.car), start.held], [[5], []], "a lane's start is not held by docs pages either");
});

// protects: [1873-692d5a] [2362-2cc63f] a Ready car held at the queue keeping its lane past a beat, or an old hold freeing a lane its fix took again
test('[1873-692d5a] a Ready car held past a heartbeat holds no lease, takes one again through the cap when its queue run starts, and a fix spanning beats keeps its lane', async () => {
  const dir = stateDir();
  const store = localStore({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'leases-1873-')), 'leases.db') });
  const T0 = Date.parse('2026-12-10T08:00:00Z');
  const at = (/** @type {number} */ min) => T0 + min * 60_000;
  let clock = at(0);
  const now = () => clock;
  /** @type {Record<string, any>[]} */
  const journal = [];
  const write = async (/** @type {Record<string, any>[]} */ rows) => (journal.push(...rows), { ok: true });
  const statuses = { 9: READY, 12: 'In Progress' };
  const beatAt = async (/** @type {number} */ min) => {
    clock = at(min);
    const s = await beat(TRAIN, {
      gh: () => restCarsSaid([9, 12]), readStatusImpl: (n) => ({ status: statuses[n] }), primeImpl: () => {}, statusImpl: async () => {}, dir, clock: null, load: null, now: () => new Date(clock), fresh: null, loops: () => ({}),
      leasesImpl: ({ since, ...o }) => heartbeatLeases({ ...o, store, now, write, cap: async () => 2, parked: async () => new Map(), held: async () => heldPast(o.train, since, { dir }) }),
    });
    return s.leases ?? [];
  };
  const own = async (/** @type {number} */ car) => (await leases({ store })).filter((l) => l.lease?.car === car).map((l) => l.lane);
  const lanes = queueLanes({ store, cap: async () => 2, dir, now, write, deployment: () => null });
  const log = () => {};

  assert.equal((await admit({ store, lane: '1', train: TRAIN, car: 9, cap: 2, ttlMs: 60 * 60_000, now, deployment: null })).outcome, 'taken');
  await beatAt(5);
  clock = at(10);
  await lanes.stop({ train: TRAIN, car: 9, pr: 109, log });
  assert.deepEqual(heldMark({ train: TRAIN, car: 9, dir }), { since: new Date(at(10)).toISOString(), lane: '1', pr: 109 });
  assert.match((await beatAt(15)).join('\n'), /^lane 1: renewed for car #9 until /, 'held for less than one beat: kept');
  const left = Date.parse(String((await leases({ store })).find((l) => l.lease?.car === 9)?.lease?.expires_at)) - at(30);
  assert.deepEqual(await beatAt(30), ['lane 1: released (car #9 is held at the release queue)'], 'the first beat after one interval frees it');
  assert.ok(left >= 10 * 60_000, `with ${Math.round(left / 60_000)} minutes of its TTL left: deleted, not left to run out`);
  assert.deepEqual(await own(9), []);
  assert.ok(journal.some((row) => row.stage === 'lease_released' && row.car_issue === 9), 'its release journalled');
  assert.equal((await admit({ store, lane: '1', train: TRAIN, car: 12, cap: 2, now, deployment: null })).outcome, 'taken', 'its lane goes to the next car');

  clock = at(40);
  await lanes.start({ train: TRAIN, car: 9, log });
  assert.deepEqual([await own(9), heldMark({ train: TRAIN, car: 9, dir })], [['q9'], null], 'taken again through the cap before its queue run, on a lane of its own');
  assert.ok(journal.some((row) => row.stage === 'lease_taken' && row.car_issue === 9 && row.lane === 'q9'));
  markHeld({ train: TRAIN, car: 13, lane: '2', dir });
  await assert.rejects(lanes.start({ train: TRAIN, car: 13, log }), { step: 'start', message: "lanes: car #13 was held at the queue and its lane freed; train #7's cap of 2 lanes is full (lane 1: car #12, lane q9: car #9); run the queue again once one is free" });
  assert.equal(heldMark({ train: TRAIN, car: 13, dir })?.lane, '2', 'a refused admission keeps the mark');

  clock = at(41);
  await lanes.stop({ train: TRAIN, car: 9, pr: 109, log });
  clock = at(42);
  const quiet = process.stdout.write;
  process.stdout.write = () => true;
  try {
    assert.equal(await leaseMain(['take', '--lane', '3', '--train', String(TRAIN), '--car', '9', '--cap', '3', '--ttl-min', '60'], { store, now }), 0);
  } finally {
    process.stdout.write = quiet;
  }
  assert.deepEqual([await own(9), heldMark({ train: TRAIN, car: 9, dir })], [['3'], null], "its fix's lane, the queue's given back and the mark cleared");
  markHeld({ train: TRAIN, car: 9, lane: '3', since: new Date(at(41)).toISOString(), dir });
  for (const min of [50, 70, 90, 110]) assert.ok((await beatAt(min)).some((l) => l.startsWith('lane 3: renewed for car #9 until ')), `the fix spans the beat at minute ${min}: an older hold never frees the lane it took after`);
  assert.deepEqual(await own(9), ['3']);
});

// protects: [1873-692d5a] a beat deleting a lease renewed since its read, a retry postponing the release, a refusal before the car's checks marking nothing
test('[1873-692d5a] a beat deletes only the lease as it read it, a retry keeps the hold\'s first time, and a refusal before the checks still marks the car', async () => {
  const dir = stateDir();
  const store = localStore({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'leases-1873-race-')), 'leases.db') });
  const T0 = Date.parse('2026-12-10T12:00:00Z');
  let clock = T0;
  const now = () => clock;
  const write = async () => ({ ok: true });
  assert.equal((await admit({ store, lane: '1', train: TRAIN, car: 9, cap: 2, ttlMs: 60 * 60_000, now, deployment: null })).outcome, 'taken');
  const first = new Date(T0 + 60_000).toISOString();
  markHeld({ train: TRAIN, car: 9, lane: '1', since: first, dir });

  clock = T0 + 20 * 60_000;
  let raced = false;
  const racing = { ...store, remove: async (/** @type {string} */ name, /** @type {string} */ generation) => {
    if (!raced) {
      raced = true;
      await queueLanes({ store, cap: async () => 2, dir, now, write, deployment: () => null }).start({ train: TRAIN, car: 9, log: () => {} });
    }
    return store.remove(name, generation);
  } };
  const lines = await heartbeatLeases({ train: TRAIN, statuses: { 9: READY }, store: racing, now, write, cap: async () => 2, held: async () => new Map([[9, first]]) });
  assert.deepEqual(lines, ['lane 1: car #9 is held at the release queue, and its lease was lost'], 'its next queue run renewed it between the read and the delete');
  assert.deepEqual((await leases({ store })).map((l) => [l.lane, l.lease?.car]), [['1', 9]]);

  markHeld({ train: TRAIN, car: 9, lane: '1', since: first, dir });
  const retry = queueLanes({ store, cap: async () => 2, dir, now, write, deployment: () => null });
  await retry.start({ train: TRAIN, car: 9, log: () => {} });
  clock = T0 + 21 * 60_000;
  await retry.stop({ train: TRAIN, car: 9, pr: 109, log: () => {}, error: { merged: false } });
  assert.equal(heldMark({ train: TRAIN, car: 9, dir })?.since, first, 'its lane only renewed: the hold keeps its first time');

  const r = pair();
  r.g('checkout', '-q', 'feat/9-car');
  r.w('VERSION', '0.1.11.0\n');
  r.g('commit', '-qam', 'a version by mistake');
  /** @type {any[]} */
  const stops = [];
  const lanes = { start: async () => {}, stop: async (/** @type {any} */ o) => void stops.push([o.car, o.error?.step]) };
  const refused = await queue(r, 9, lanes);
  assert.match(refused.out.message, /carries no version and no notes, but this one changes VERSION/);
  assert.deepEqual(stops, [[9, 'start']], 'the car is known before its first refusal');
});

// protects: [1873-a4e1d5] two cars of a train updating one docs page meeting unwarned at the queue
test('[1873-a4e1d5] the plan lint warns when two cars that could run at once name one docs page in their issue text', () => {
  assert.deepEqual(docsPages('Updates `docs/designs/broker-import.md` and src/x.js; see skills/a/SKILL.md', ['instructions/trains.md'], ''), ['docs/designs/broker-import.md', 'instructions/trains.md']);
  const page = 'docs/designs/broker-import.md';
  const order = [2605, 2607, 2608, 2609];
  const plan = { order, depends: { 2608: [2607] }, touches: { 2605: ['src/a.js'], 2607: ['src/b.js'], 2608: ['src/c.js'], 2609: [page] } };
  const cars = { 2605: { body: `Update \`${page}\` (17 lines).` }, 2607: { body: `Update \`${page}\` (20 lines).` }, 2608: { body: `Update \`${page}\`.` }, 2609: { body: 'Its page is in its touches.' } };
  const items = docsPageItems({ plan, cars }, reachOf(order, plan.depends), order);
  assert.ok(items.every((i) => i.level === 'warn'), 'a warning, never a refusal');
  assert.deepEqual(items.map((i) => i.text.split(':').slice(0, 2).join(':')), [2607, 2608, 2609, 2609, 2609].map((b, i) => `\`${page}\`: #${[2605, 2605, 2605, 2607, 2608][i]} and #${b} both name it and could run at once`), 'a pair chained by depends on is not warned');
});
