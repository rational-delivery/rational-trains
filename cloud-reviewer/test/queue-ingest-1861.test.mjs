import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { append } from '../../quality/journal.mjs';
import { carVerdict } from '../../train/done-ids.mjs';
import { checkDoneIds, doneIdsRefusal, ingestLine } from '../../train/queue-done-ids.mjs';
import { carNoteRefusal } from '../../train/queue-notes.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { oneSide } from '../../ci/test/fixtures/product.mjs';
import { trackerAnswer } from '../../ci/test/fixtures/tracker-gh.mjs';
import { CHANGELOG, entry, inDir, repo, shIn, trainCar, WHATSNEW, wn } from './fixtures/queue-car.mjs';

process.env.RT_GCP_PROJECT = 'none';

const CAR = 4242;
const ON = { RT_QUALITY_OFF: '' };
const EDITED = '2026-11-23T10:00:00Z';
const LATER = '2026-11-23T11:00:00Z';
const ID = `${CAR}-a3f9c2`;
const LIST = { done_ids: '1', [`done:${ID}`]: 'test' };
const edited = () => `${EDITED}\n`;
const noGit = () => assert.fail('no repository read');
const SYSTEM_CAR = (/** @type {number} */ car) => ({ issues: { [car]: { labels: [{ name: 'rational-trains' }] } } });
const isIngestion = (/** @type {string[]} */ args) => args.includes('--refresh');
const lastThree = (/** @type {string[][]} */ ran) => ran.map((args) => args.slice(-3));

/** A stand-in journal: the car's rows `before` until the stand-in ingestion writes `after`. @param {number} car @param {Record<string, string>} before @param {Record<string, string>} [after] */
function station(car, before, after = before) {
  let own = before;
  /** @type {number[]} */
  const asked = [];
  const rows = async () => [...Object.entries(own).map(([input, value]) => ({ train_issue: '7', input: `car:${car}:${input}`, value })), { train_issue: '7', input: 'car:4243:done_ids', value: 'none' }];
  const ingest = (/** @type {number} */ train) => {
    asked.push(train);
    own = after;
  };
  return { asked, rows, ingest };
}

function repoCiting(ids = [ID]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-ingest-'));
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  sh('git', ['init', '-q']);
  fs.mkdirSync(path.join(dir, 'test'));
  fs.writeFileSync(path.join(dir, 'test/held.test.mjs'), ids.map((id) => `test('[${id}] the item', () => {});\n`).join(''));
  sh('git', ['add', '-A']);
  sh('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'tests']);
  return { dir, sh, head: sh('git', ['rev-parse', 'HEAD']).trim() };
}

test('[1861-fb18f1] a car with no Done-when row yet, or rows older than its last edit, passes the queue check after one ingestion of its train: no person, no tick', async () => {
  const r = repoCiting();
  try {
    /** @type {string[]} */
    const lines = [];
    const added = station(CAR, {}, { ...LIST, done_revision: EDITED });
    await checkDoneIds({ car: CAR, train: 7, head: r.head, sh: r.sh, rows: added.rows, edited, ingest: added.ingest, env: ON, log: (l) => lines.push(l) });
    assert.deepEqual(added.asked, [7]);
    assert.deepEqual(lines, ["== done-when IDs: train #7's journal holds no row for #4242: ingesting train #7 once, then reading again", '== done-when IDs: 1 of 1 held (1 by tests, 0 no test)']);

    const second = `${CAR}-b4e0d3`;
    const both = repoCiting([ID, second]);
    try {
      const stale = station(CAR, { ...LIST, done_revision: EDITED }, { done_ids: '2', [`done:${ID}`]: 'test', [`done:${second}`]: 'test', done_revision: LATER });
      /** @type {string[]} */
      const said = [];
      assert.equal(await doneIdsRefusal({ car: CAR, train: 7, head: both.head, sh: both.sh, rows: stale.rows, edited: () => LATER, ingest: stale.ingest, env: ON, log: (l) => said.push(l) }), null, "an item added since the last tick: the #1838 hold met by the ingestion's own revision, judged on its rows alone");
      assert.deepEqual([stale.asked, said.at(-1)], [[7], '== done-when IDs: 2 of 2 held (2 by tests, 0 no test)']);
    } finally {
      fs.rmSync(both.dir, { recursive: true, force: true });
    }
    const written = station(CAR, { ...LIST, done_revision: EDITED });
    assert.equal(await doneIdsRefusal({ car: CAR, train: 7, head: r.head, sh: r.sh, rows: written.rows, edited, ingest: written.ingest, env: ON, log: () => {} }), null);
    assert.deepEqual(written.asked, [], 'rows already written: no ingestion');

    /** @type {string[][]} */
    const ran = [];
    const tick = station(CAR, {}, { ...LIST, done_revision: EDITED });
    const queueSh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (isIngestion(args) ? (ran.push(args), tick.ingest(7), '') : r.sh(cmd, args));
    await checkDoneIds({ car: CAR, train: 7, head: r.head, sh: queueSh, rows: tick.rows, edited, env: ON, log: () => {} });
    assert.deepEqual(lastThree(ran), [['--refresh', '--train', '7']], "the queue's own shell runs it, once");
    assert.ok(ran[0].some((a) => a.endsWith('dispatch-tick.lock')), 'under the tick lock');
    assert.ok(ran[0].some((a) => a.endsWith('train/ingest.mjs')), "the station's ingest.mjs");
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('[1861-e23feb] a car the ingestion writes no row for is still refused, its line naming the ingestion; a list still older than its last edit stays held, a failed ingestion holds, and the lane never ingests', async () => {
  const empty = station(CAR, {});
  /** @type {string[]} */
  const lines = [];
  await assert.rejects(checkDoneIds({ car: CAR, train: 7, head: 'h', sh: noGit, rows: empty.rows, edited, ingest: empty.ingest, env: ON, log: (l) => lines.push(l) }), (/** @type {any} */ error) => {
    assert.equal(error.step, 'start');
    assert.equal(error.message, `train #7's journal holds no row for #4242, even after \`${ingestLine(7)}\`: nothing was released; run the queue again`);
    assert.match(error.message, /`node \S*ingest\.mjs --refresh --train 7`/);
    return true;
  });
  assert.deepEqual([empty.asked, lines.length], [[7], 1], 'one ingestion, never a second');

  const stale = station(CAR, { ...LIST, done_revision: EDITED });
  assert.equal(await doneIdsRefusal({ car: CAR, train: 7, head: 'h', sh: noGit, rows: stale.rows, edited: () => LATER, ingest: stale.ingest, env: ON, log: () => {} }), `#4242's Done-when list is not ingested since its last edit (${LATER}; the journal's rows are of ${EDITED}), even after \`${ingestLine(7)}\`: nothing was released; run the queue again`);
  const blank = station(CAR, { ...LIST, done_revision: EDITED });
  assert.match(String(await doneIdsRefusal({ car: CAR, train: 7, head: 'h', sh: noGit, rows: blank.rows, edited: () => '', ingest: blank.ingest, env: ON, log: () => {} })), /\(none read; .*\): the station's next tick reads it; nothing was released/);
  assert.deepEqual(blank.asked, [], 'no edit time read, nothing an ingestion mends');
  const failing = () => assert.fail('flock: timed out\nmore');
  assert.equal(await doneIdsRefusal({ car: CAR, train: 7, head: 'h', sh: noGit, rows: station(CAR, {}).rows, edited, ingest: failing, env: ON, log: () => {} }), `train #7's journal holds no row for #4242, and train #7 could not be ingested (\`${ingestLine(7)}\`: flock: timed out): nothing was released; run the queue again`);

  /** @type {string[]} */
  const out = [];
  const lane = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (isIngestion(args) ? assert.fail('the lane never ingests') : noGit());
  assert.equal(await carVerdict({ car: CAR, train: 7, sh: lane, rows: station(CAR, {}).rows, edited, env: ON, out: (l) => out.push(l) }), 1);
  assert.match(out[0], /holds no row for #4242 yet; the station's next tick writes them/);
});

// protects: a fix car held at its **Bug fix:** line for a row the station had not rewritten yet
test('#1861 the Bug fix line: a row that refuses the car is read again after one ingestion of its train; a second miss names the ingestion, and no row is not checked, as before', () => {
  const note = (/** @type {string} */ kind) => (/** @type {string} */ cmd, /** @type {string[]} */ args) => (cmd === 'gh' ? trackerAnswer(args, SYSTEM_CAR(9)) : `**Change:** ${kind}\n\n- a thing (#9)\n`);
  /** @param {string} kind @param {(string | null)[]} reads @param {Record<string, any>} [o] */
  const check = (kind, reads, o = {}) => {
    /** @type {number[]} */
    const asked = [];
    const left = [...reads];
    const bugFix = () => (left.length ? (left.shift() ?? null) : assert.fail('read twice at most'));
    const why = carNoteRefusal({ sh: note(kind), target: 'train/0.9.45', issue: 9, status: [['A', 'changelog.d/9.md']], head: 'abc', copy: false, prefix: '', train: 7, ingest: (t) => asked.push(t), bugFix, env: ON, log: () => {}, ...o });
    return { why, asked, unread: left.length };
  };
  const again = `then run the queue again, which ingests train #7 first (\`${ingestLine(7)}\`); nothing was released`;
  assert.deepEqual(check('fix', ['no', 'yes']), { why: null, asked: [7], unread: 0 }, 'the line added at the hold');
  assert.deepEqual(check('feature', ['yes', 'no']), { why: null, asked: [7], unread: 0 }, 'the line dropped at the hold');
  for (const [kind, said] of [['fix', 'yes'], ['feature', 'no']]) assert.deepEqual(check(kind, [said]), { why: null, asked: [], unread: 0 }, `${kind} with ${said}: read once`);
  assert.deepEqual(check('breaking', []), { why: null, asked: [], unread: 0 });
  const no = check('fix', ['no', 'no']);
  assert.ok(String(no.why).endsWith(`add the line to #9's head lines, ${again}`), String(no.why));
  assert.deepEqual(no.asked, [7]);
  assert.ok(String(check('fix', ['refused', 'refused']).why).endsWith(`fix it on #9, ${again}`));
  assert.ok(String(check('feature', ['yes', 'yes']).why).endsWith(`if it mends nothing, ${again}`));
  /** @type {string[]} */
  const lines = [];
  assert.deepEqual(check('fix', [null], { log: (/** @type {string} */ l) => lines.push(l) }), { why: null, asked: [], unread: 0 });
  assert.deepEqual(check('fix', ['no', null], { log: (/** @type {string} */ l) => lines.push(l) }), { why: null, asked: [7], unread: 0 });
  const unchecked = "== the Bug fix line: no station has read #9's yet (one older than #1739 writes none): not checked";
  assert.deepEqual(lines, [unchecked, "== the Bug fix line: #9's newest row says no: ingesting train #7 once, then reading again", unchecked]);
  assert.match(String(check('fix', ['no'], { train: null }).why), /add the line to #9's head lines, let a tick ingest it, then run the queue again; nothing was released$/, 'no train, no ingestion');
  const failed = check('fix', ['no'], { ingest: () => assert.fail('flock: timed out') });
  assert.equal(failed.why, `#9's **Bug fix:** line could not be read again: train #7 could not be ingested (\`${ingestLine(7)}\`: flock: timed out): run the queue again; nothing was released`);

  /** @type {string[][]} */
  const ran = [];
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (isIngestion(args) ? (ran.push(args), '') : note('fix')(cmd, args));
  const left = ['no', 'yes'];
  assert.equal(carNoteRefusal({ sh, target: 'train/0.9.45', issue: 9, status: [['A', 'changelog.d/9.md']], head: 'abc', copy: false, prefix: '', train: 7, bugFix: () => left.shift() ?? null, env: ON, log: () => {} }), null);
  assert.deepEqual(lastThree(ran), [['--refresh', '--train', '7']], "the queue's own shell runs it");
});

// protects: a fix car added after the last tick riding unmarked, its Bug fix line judged before the Done-when hold wrote its row; the queue's train handed to that step
test('#1861 into a train branch the queue judges the Bug fix line after the Done-when hold ingested the train, ingests once more before it holds the car, and the hold names the ingestion', async () => {
  const head = 'b'.repeat(40);
  /** @type {string[][]} */
  const ran = [];
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    if (isIngestion(args)) return (ran.push(args), '');
    if (args.includes('MERGE_HEAD')) throw new Error('no merge');
    if (cmd === 'gh') return args[0] === 'pr' ? JSON.stringify({ headRefOid: head, headRefName: 'fix/9861-a-defect', title: 'fix: a defect (#9861)' }) : trackerAnswer(args, SYSTEM_CAR(9861));
    if (args[0] === 'rev-parse' && args[1] === 'HEAD') return head;
    if (args[0] === 'merge-base') return 'c'.repeat(40);
    if (args[0] === 'diff') return 'A\tchangelog.d/9861.md\n';
    if (args[0] === 'show' && args[1] === `${head}:changelog.d/9861.md`) return '**Change:** fix\n\n- a defect mended (#9861)\n';
    if (args[0] === 'show') throw new Error('no such file');
    return '';
  };
  /** @type {string[]} */
  const seen = [];
  const doneIds = async () => {
    seen.push('doneIds');
    await append('train_inputs', [{ event_id: 'q9861', train_issue: 9739, input: 'car:9861:bug_fix', value: 'no', said_at: '2026-11-30T10:00:00.000Z' }], { token: 'sqlite' });
  };
  const was = process.env.RT_QUALITY_OFF;
  process.env.RT_QUALITY_OFF = '0';
  try {
    await assert.rejects(releaseCar({ pr: 9861, target: 'train/0.9.45', train: 9739, dryRun: true, sh, doneIds, log: () => {} }), (/** @type {any} */ error) => {
      assert.equal(error.step, 'start');
      assert.ok(String(error.message).endsWith(`add the line to #9861's head lines, then run the queue again, which ingests train #9739 first (\`${ingestLine(9739)}\`); nothing was released`), error.message);
      return true;
    });
  } finally {
    process.env.RT_QUALITY_OFF = was;
  }
  assert.deepEqual(seen, ['doneIds'], "the row the Done-when hold's ingestion wrote is the one judged");
  assert.deepEqual(lastThree(ran), [['--refresh', '--train', '9739']]);
});

// protects: the queue's merge of a car into its train branch, and of a release into main, with the check that ingests wired in
test('#1861 the queue merges a car added after the last tick into its train branch, one ingestion through its own shell; a release into main reads no row and merges', async () => {
  const car = trainCar({ moved: true });
  const main = repo();
  try {
    car.w('test/car.test.mjs', "test('[9-a3f9c2] it does the thing', () => {});\n");
    if (oneSide()) car.w('changelog.d/9.md', '**Change:** feature\n\n- **A car.** It does a thing (#9).\n');
    car.g('add', '-A');
    car.g('commit', '-qm', 'its test, and its kind where the system is the root (#1747)');
    const tick = station(9, {}, { done_ids: '1', 'done:9-a3f9c2': 'test', done_revision: EDITED });
    const { sh, calls } = shIn(car.work);
    /** @type {string[][]} */
    const ran = [];
    const queueSh = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ opts) => (isIngestion(args) ? (ran.push(args), tick.ingest(7), '') : sh(cmd, args, opts));
    /** @type {string[]} */
    const lines = [];
    const doneIds = (/** @type {any} */ o) => checkDoneIds({ ...o, rows: tick.rows, edited, env: ON, log: (l) => lines.push(l) });
    const out = await inDir(car.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', target: 'train/0.5.x', train: 7, sh: queueSh, doneIds, log: () => {} }));
    assert.equal(out.version, null);
    assert.ok(calls.some((c) => c[0] === 'gh' && c[2] === 'merge'), 'merged into the train branch');
    assert.deepEqual(lastThree(ran), [['--refresh', '--train', '7']]);
    assert.deepEqual(lines, ["== done-when IDs: train #7's journal holds no row for #9: ingesting train #7 once, then reading again", '== done-when IDs: 1 of 1 held (1 by tests, 0 no test)']);

    main.g('checkout', '-qb', 'car');
    main.w('src/car.js', 'export const car = 1;\n');
    main.w('VERSION', '0.1.11.0\n');
    main.w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n');
    main.w('apps/web/src/utils/changelog.generated.json', '["0.1.11"]\n');
    main.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'ours'), entry('0.1.10', 'ten')]));
    main.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')]));
    main.g('add', '-A');
    main.g('commit', '-qm', 'the release');
    const into = shIn(main.work);
    const never = () => assert.fail('a release into main reads no row and ingests nothing');
    const released = await inDir(main.work, () => releaseCar({ pr: 9, releaseDate: () => '2026-10-08', sh: into.sh, doneIds: (/** @type {any} */ o) => checkDoneIds({ ...o, rows: never, ingest: never, env: ON }), log: () => {} }));
    assert.equal(released.version, '0.1.11.0');
    assert.ok(into.calls.some((c) => c[0] === 'gh' && c[2] === 'merge'), 'merged into main');
  } finally {
    fs.rmSync(car.dir, { recursive: true, force: true });
    fs.rmSync(main.dir, { recursive: true, force: true });
  }
});
