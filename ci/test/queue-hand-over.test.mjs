// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { carResult, run as carResultRun } from '../../train/car-result.mjs';
import { builtFrom, checkHandOver, handOverRefusal, storesOf } from '../../train/queue-hand-over.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { CHANGELOG, entry, inDir, repo, shIn, trainCar, wn, WHATSNEW } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';

const CAR = 9;
const PR = 9;
const TARGET = 'train/0.5.x';
const COMMAND = `train/car-result.mjs --car ${CAR} --pr ${PR} --status ready`;
/** @type {string[]} */
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

const down = async () => {
  throw new Error('storage: 503');
};
const quiet = () => {};

/** A car into its train's branch, its note in the root's layout, and an inbox of its own. @param {{ moved?: boolean }} [o] */
function car(o) {
  const c = trainCar(o);
  made.push(c.dir);
  c.w('changelog.d/9.md', '**Change:** feature\n\n- **A car.** It does a thing (#9).\n');
  c.g('add', '-A');
  c.g('commit', '-qm', "the car's kind");
  const dir = path.join(c.dir, 'inbox');
  const env = { RT_QUALITY_OFF: '', RT_INBOX: `folder:${dir}` };
  const head = () => c.g('rev-parse', 'HEAD').trim();
  return { ...c, env, head, box: inbox(folderTransport(dir), { warn: quiet }) };
}
/** @typedef {ReturnType<typeof car>} Car */

/** What a lane's car-result.mjs run puts. @param {Car} c @param {string[]} said @param {string} [head] @param {Date} [now] */
async function handBack(c, said, head = c.head(), now = new Date('2026-12-24T10:00:00Z')) {
  const r = await carResultRun(['--car', String(CAR), '--pr', String(PR), '--head', head, ...said], { env: c.env, box: c.box, now });
  assert.equal(JSON.parse(String(r.out)).ok, true, JSON.stringify(r));
}

/** The queue as its command runs it, the journal and the clock stood in for. @param {Car} c @param {{ rows?: { head: string, detail: string, car_issue?: number | string | null }[], testsFail?: boolean, authority?: any, env?: NodeJS.ProcessEnv }} [o] */
async function queue(c, { rows = [], testsFail = false, authority, env = c.env } = {}) {
  const { sh, calls } = shIn(c.work, { testsFail });
  /** @type {string[]} */
  const lines = [];
  /** @type {any} */
  const handOver = (/** @type {any} */ o) => checkHandOver({ ...o, env, stores: storesOf({ car: o.car, pr: o.pr, env, queryImpl: async () => rows, token: () => 't' }) });
  const out = /** @type {any} */ (await inDir(c.work, () => releaseCar({ pr: PR, target: TARGET, train: 7, sh, handOver, authority, recordImpl: async () => ({ ok: true }), log: (l) => lines.push(l), headWaitMs: 0 })).catch((error) => error));
  return { out, lines, merged: calls.some((x) => x[0] === 'gh' && x[2] === 'merge'), tested: calls.some((x) => String(x[0]).endsWith('ci/cloud-test.sh')) };
}

// protects: [2620-1670d7] [2620-b4c81a] a car merged on its lane's prose, or a hand-over just written not counted until the station's tick
test('[2620-1670d7] a car with no hand-over is refused with the command that writes one, and [2620-b4c81a] the file that command puts lets it through before the journal has it', async () => {
  const c = car({ moved: true });
  const refused = await queue(c);
  assert.deepEqual([refused.out.step, refused.merged, refused.tested], ['start', false, false]);
  assert.match(refused.out.message, new RegExp(`^#9 has no hand-over at PR #9's head ${c.head().slice(0, 12)} `));
  assert.ok(refused.out.message.includes(COMMAND), refused.out.message);

  await handBack(c, COMMAND.split(' ').slice(-2));
  const red = await queue(c, { testsFail: true });
  assert.deepEqual([red.out.step, red.merged], ['cloud tests on the tree being merged', false], red.out.message);
  assert.equal((await queue(c)).merged, true, 'the same command again passes on the same hand-over');
});

// protects: [2620-1670d7] a car refused once the station has claimed its file, or a row of the journal alone read as no hand-over
test('a hand-over claimed from the inbox, or in the journal alone, lets the car through', async () => {
  const c = car();
  for (const car_issue of [undefined, null, '9']) assert.equal((await queue(c, { rows: [{ head: c.head(), detail: 'ready', car_issue }] })).merged, true, String(car_issue));
  const claimed = car();
  await handBack(claimed, ['--status', 'ready']);
  for (const name of await claimed.box.list()) await claimed.box.claim(name);
  assert.equal((await queue(claimed)).merged, true);
});

// protects: [2620-2af14b] a commit pushed after the hand-over merged on it
test('[2620-2af14b] a hand-over at another head is refused, naming both commits, whichever store holds it', async () => {
  const c = car();
  const old = c.head();
  await handBack(c, ['--status', 'ready']);
  c.g('commit', '-q', '--allow-empty', '-m', 'one more fix');
  const head = c.head();
  const stale = await queue(c);
  assert.deepEqual([stale.out.step, stale.merged], ['start', false]);
  const said = `#9's hand-over is stale: it is at ${old.slice(0, 12)}, and PR #9's head is ${head.slice(0, 12)}: `;
  assert.ok(stale.out.message.startsWith(said) && stale.out.message.includes(COMMAND), stale.out.message);
  const journal = await handOverRefusal({ car: CAR, pr: PR, target: TARGET, head, sh: () => `${head} ${'b'.repeat(40)}\n`, files: [], log: quiet, env: c.env, stores: storesOf({ car: CAR, pr: PR, env: c.env, open: () => inbox(folderTransport(path.join(c.dir, 'none'))), queryImpl: async () => [{ head: old, detail: 'ready' }], token: () => 't' }) });
  assert.ok(journal?.startsWith(said), String(journal));
});

// protects: [2620-a1c5dc] a car its lane stopped merged, or refused with no word why
test('[2620-a1c5dc] a blocked hand-over is refused with its reason, until the lane hands back ready at the same head', async () => {
  const c = car();
  await handBack(c, ['--status', 'blocked', '--block', 'locked test: contested three times']);
  const blocked = await queue(c, { rows: [{ head: c.head(), detail: 'ready' }] });
  assert.deepEqual([blocked.out.step, blocked.merged], ['start', false]);
  assert.ok(blocked.out.message.startsWith(`#9's hand-over at ${c.head().slice(0, 12)} is blocked: locked test: contested three times: `), blocked.out.message);
  await handBack(c, ['--status', 'ready'], c.head(), new Date('2026-12-24T11:00:00Z'));
  assert.equal((await queue(c)).merged, true);
  const wordless = await handOverRefusal({ car: CAR, pr: PR, target: TARGET, head: c.head(), sh: () => '\n', files: [], log: quiet, env: c.env, stores: { journal: async () => ({ head: c.head(), status: '', block: null }) } });
  assert.match(String(wordless), /is of no status: /);
});

/** A minute walked by the reader's own waits. @param {Record<string, any>} stores */
async function looks(stores) {
  let at = 0;
  /** @type {string[]} */
  const lines = [];
  const head = 'a'.repeat(40);
  const refusal = await handOverRefusal({ car: CAR, pr: PR, target: TARGET, head, sh: () => `${head}\n`, files: [], env: { RT_QUALITY_OFF: '' }, stores, log: (l) => lines.push(l), clock: () => at, sleep: async (ms) => void (at += ms) });
  return { refusal, lines, waited: at };
}

// protects: [2620-c5a76f] an outage read as a missing hand-over, or the machine's release lock held for as long as it lasts
test('[2620-c5a76f] stores that cannot be read are read again within a minute, then the car is held and not refused', async () => {
  const none = async () => null;
  for (const [stores, named] of /** @type {[Record<string, any>, string][]} */ ([[{ inbox: down, journal: down }, 'inbox: storage: 503; journal: storage: 503'], [{ inbox: none, journal: down }, 'journal: storage: 503'], [{ inbox: down, journal: none }, 'inbox: storage: 503']])) {
    const { refusal, lines, waited } = await looks(stores);
    assert.equal(refusal, `#9's hand-over could not be read (${named}): the car is held at its start, not refused; nothing was released; run the queue again`);
    assert.ok(waited > 0 && waited < 60_000 && lines.length === waited / 10_000, `${lines.length} looks in ${waited} ms`);
    assert.ok(lines.every((l) => l.startsWith(`== hand-over: ${named}: reading again in 10 s`)), lines.join('\n'));
  }
  await assert.rejects(checkHandOver({ car: CAR, pr: PR, target: TARGET, head: 'a'.repeat(40), sh: () => '\n', files: [], env: { RT_QUALITY_OFF: '' }, stores: { inbox: down }, log: quiet, clock: (() => { let t = 0; return () => (t += 55_000); })(), sleep: async () => {} }), (/** @type {any} */ e) => e.step === 'start' && /held at its start, not refused/.test(e.message));
});

// protects: a store back within the minute, or the other store's answer, not used
test('a store that answers within the minute, or the other store alone, lets the car through, and a read again is given what is left of the minute', async () => {
  const ready = async (/** @type {(h: string) => boolean} */ at) => (at('a'.repeat(40)) ? { head: 'a'.repeat(40), status: 'ready', block: null } : null);
  /** @type {(number | undefined)[]} */
  const limits = [];
  const back = async (/** @type {(h: string) => boolean} */ at, /** @type {number | undefined} */ limit) => (limits.push(limit), limits.length < 3 ? down() : ready(at));
  assert.deepEqual([(await looks({ inbox: back })).refusal, limits], [null, [undefined, 50_000, 40_000]]);
  const other = await looks({ inbox: down, journal: ready });
  assert.deepEqual([other.refusal, other.waited], [null, 0]);
});

// protects: a re-read of a store that hangs outlasting the minute under the release lock
test('a read again is stopped at its limit in both stores', async () => {
  /** @type {any[]} */
  const fetches = [];
  const open = /** @type {any} */ ((/** @type {any} */ o) => (fetches.push(o.fetchImpl), inbox(folderTransport(path.join(os.tmpdir(), 'none-2620')))));
  const stores = storesOf({ car: CAR, pr: PR, env: {}, open, queryImpl: /** @type {any} */ (async (/** @type {string} */ sql, /** @type {any} */ o) => (fetches.push(o.fetchImpl), assert.equal(o.from, 'write'), assert.match(sql, /stage = 'handed_back' AND pr = 9 /), [])), token: () => 't' });
  for (const limit of [undefined, 5]) for (const read of Object.values(stores)) assert.equal(await read(() => true, limit), null);
  assert.deepEqual(fetches.map((f) => typeof f), ['undefined', 'undefined', 'function', 'function']);
  const real = globalThis.fetch;
  try {
    globalThis.fetch = /** @type {any} */ ((/** @type {string} */ _url, /** @type {RequestInit} */ { signal }) => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason))));
    const alive = setInterval(quiet, 1000);
    const init = { signal: new AbortController().signal };
    await Promise.all([assert.rejects(fetches[2]('https://x', init), /timeout/), assert.rejects(fetches[3]('https://x'), /timeout/)]).finally(() => clearInterval(alive));
  } finally {
    globalThis.fetch = real;
  }
});

// protects: [2620-11335f] a train's release held for a hand-over no lane writes
test('[2620-11335f] a release PR into main passes with no hand-over', async () => {
  const r = repo();
  made.push(r.dir);
  r.g('checkout', '-qb', 'train/0.1.11');
  for (const [f, text] of [
    ['VERSION', '0.1.11.0\n'],
    ['apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n'],
    ['apps/web/src/utils/changelog.generated.json', '["0.1.11"]\n'],
    ['CHANGELOG.md', CHANGELOG([entry('0.1.11', 'ours'), entry('0.1.10', 'ten')])],
    ['apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')])],
  ]) r.w(f, text);
  r.g('add', '-A');
  r.g('commit', '-qm', 'the release');
  const { sh, calls } = shIn(r.work);
  const out = await inDir(r.work, () => releaseCar({ pr: 10, train: 7, sh, handOver: () => assert.fail('a release is asked for a hand-over'), tag: () => null, headWaitMs: 0, recordImpl: async () => ({ ok: true }), log: quiet }));
  assert.equal(/** @type {any} */ (out).version, '0.1.11.0');
  assert.ok(calls.some((x) => x[0] === 'gh' && x[2] === 'merge'));
});

/** The queue's Authority not given: the tested candidate is published and nothing merges. */
const parked = { tested: async () => null, park: async () => ({ step: '7:m1' }), merged: async () => {} };

// protects: [2620-b1d823] a held car refused at the candidate the queue published for it, or a lane's commit on it merged unspoken
test("[2620-b1d823] the queue's own published candidate passes on the hand-over it was built from, and a lane's later commit on top does not", async () => {
  const c = car({ moved: true });
  const handed = c.head();
  await handBack(c, ['--status', 'ready']);
  const held = await queue(c, { authority: parked });
  const candidate = c.head();
  assert.deepEqual([held.out.held?.step, held.merged, candidate === handed], ['7:m1', false, false], held.out.message);
  const again = await queue(c);
  assert.equal(again.merged, true, again.out.message);
  assert.ok(again.lines.includes(`== hand-over: #9 is handed back ready at ${handed.slice(0, 12)}, which the queue built ${candidate.slice(0, 12)} from`), again.lines.join('\n'));
  c.g('commit', '-q', '--allow-empty', '-m', 'a fix on top');
  const later = await queue(c);
  assert.equal(later.merged, false);
  assert.match(later.out.message, new RegExp(`stale: it is at ${handed.slice(0, 12)}, and PR #9's head is ${c.head().slice(0, 12)}`));
});

// protects: [2620-b1d823] a lane's change hidden in a merge or under the queue's words taken for the queue's own commit
test("[2620-b1d823] only a merge of the target as git makes it, and the queue's commit of the release files alone, are the queue's", () => {
  const c = car({ moved: true });
  const sh = shIn(c.work).sh;
  const heads = () => builtFrom({ sh, head: c.head(), target: TARGET, files: ['VERSION'] });
  const handed = c.head();
  const commit = (/** @type {string} */ file, /** @type {string} */ words) => {
    c.w(file, `${words}\n`);
    c.g('add', '-A');
    c.g('commit', '-qm', words);
  };
  const words = 'chore: release v0.5.1 through the queue (#614)';
  assert.deepEqual(heads(), [handed]);
  c.g('merge', '-q', '--no-edit', `origin/${TARGET}`);
  const merge = c.head();
  commit('VERSION', words);
  assert.deepEqual(heads(), [c.head(), merge, handed]);
  commit('VERSION', 'fix: the version by hand');
  assert.equal(heads().length, 1, "a lane's own words");
  commit('src/car.js', words);
  assert.equal(heads().length, 1, "the queue's words over the car's file");
  c.g('reset', '-q', '--hard', merge);
  c.w('src/car.js', 'export const car = 2;\n');
  c.g('commit', '-qa', '--amend', '--no-edit');
  assert.equal(heads().length, 1, 'a merge that changes more than the target brought');
});

// protects: [2620-9d3561] every car refused where the journal is off, since car-result.mjs writes nothing there
test('[2620-9d3561] with RT_QUALITY_OFF=1 a car passes with no hand-over, and the queue says why', async () => {
  const c = car();
  const off = await queue(c, { env: { ...c.env, RT_QUALITY_OFF: '1' } });
  assert.equal(off.merged, true, off.out.message);
  assert.ok(off.lines.includes('== the hand-over check is off: RT_QUALITY_OFF=1 writes no hand-over, so none is asked for (#2620)'), off.lines.join('\n'));
});

// protects: another car's, PR's or repository's file read as this car's hand-over
test("only this car's hand-over for this PR of this repository counts, in the inbox and in the journal", async () => {
  const c = car();
  const head = c.head();
  for (const other of [{ car: 8 }, { pr: 8 }, { repo: `${REPO}-fork` }]) assert.equal((await c.box.put(carResult({ car: CAR, pr: PR, head, status: 'ready', repo: REPO, ...other }))).ok, true);
  assert.match((await queue(c)).out.message, /^#9 has no hand-over/);
  assert.match((await queue(c, { rows: [{ head, detail: 'ready', car_issue: 8 }] })).out.message, /^#9 has no hand-over/);
});
