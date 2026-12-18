// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { decide, idOf, LOCK_FILE, memoryOf, MEMORY_FILE, messagesOf, sendPush, takeWriteLock, transitionsOf } from '../../train/notify-decisions.mjs';
import { build, FILE, gather, INPUTS_FILE, settle, SNAPSHOT_SQL, writeSnapshot } from '../../train/snapshot.mjs';
import { DISPOSABLE } from '../../train/uninstall.mjs';

const AT = '2026-11-10T12:00:00.000Z';
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `notify-836-${name}-`));
const go = (train, what = '1 of 3 go boxes unticked') => ({ kind: 'go', train, car: null, what, since: null });
const manual = (train, what) => ({ kind: 'manual', train, car: null, what, since: AT });
const refused = (train, car, what) => ({ kind: 'refused', train, car, what, since: AT });
const snap = (waiting, ok = true, readAt = null) => ({ status: { sources: { journal: { ok, read_at: readAt } }, waiting } });

/** A channel that answers each push with the next of `answers`, true once they run out. */
function channel(answers = []) {
  const sent = [];
  return { sent, send: (/** @type {string} */ m) => (sent.push(m), answers.length ? answers.shift() : true) };
}

// protects: a go stays the same wait while its boxes are ticked one by one; a manual step and a refusal are their own words.
test('#836 a wait\'s identity holds while its count changes', () => {
  assert.equal(idOf(go(841, '3 of 5 go boxes unticked')), idOf(go(841, '1 of 5 go boxes unticked')));
  assert.equal(idOf({ kind: 'gate', train: 841, car: 836, what: 'weekly 8% < 10%', since: null }), idOf({ kind: 'gate', train: 841, car: 836, what: 'weekly 7% < 10%', since: null }));
  assert.notEqual(idOf(manual(841, 'step: Flip the flag')), idOf(manual(841, 'step: Apply the cron')));
  assert.notEqual(idOf(refused(841, 836, 'git push')), idOf(refused(841, 837, 'git push')));
  const told = { told: { [idOf(go(1))]: go(1), [idOf(manual(2, 'step: a'))]: manual(2, 'step: a') }, pending: [], at: null };
  assert.deepEqual(transitionsOf([go(1, 'changed'), refused(3, 4, 'x')], told), { fresh: [refused(3, 4, 'x')], cleared: [manual(2, 'step: a')] });
});

// protects: a push decided on a stale local copy: a wait it shows new, or one it no longer shows, is old evidence (#1336)
test('#1336 a stale journal decides nothing: its transitions wait for a fresh read, which then pushes them once', () => {
  const dir = tmp('stale');
  const c = channel();
  decide(snap([go(841)]), { dir, send: c.send });
  const stale = { status: { sources: { journal: { ok: true, read_at: AT, stale: true, synced_at: '2026-11-10T11:40:00.000Z' } }, waiting: [manual(841, 'step: a')] } };
  assert.deepEqual(decide(stale, { dir, send: c.send }), { sent: [], failed: [], decided: false, stale: '2026-11-10T11:40:00.000Z' });
  assert.equal(c.sent.length, 1, 'neither the new step nor the go it no longer shows is pushed');
  decide(snap([manual(841, 'step: a')]), { dir, send: c.send });
  assert.equal(c.sent.length, 3, 'the fresh read pushes both, once');
});

// protects: the fixture pairs push exactly the new items, once, and nothing on an unchanged pair.
test('#836 a pair of snapshots pushes exactly what is new, once', () => {
  const dir = tmp('pairs');
  const c = channel();
  decide(snap([go(841)]), { dir, send: c.send });
  assert.deepEqual(c.sent, ['⏳ DECIDE #841 waits for you (1 new):\n#841 go: 1 of 3 go boxes unticked']);
  decide(snap([go(841, '2 of 3 go boxes unticked'), refused(841, 836, 'git push --force'), manual(830, 'step: Flip the flag')]), { dir, send: c.send });
  assert.equal(c.sent.length, 3, '#994: one push per train');
  assert.deepEqual(c.sent.slice(1), ['⛔ BLOCK #841 waits for you (1 new):\n#841 car #836 refused: a refused command stopped it', '⏳ DECIDE #830 waits for you (1 new):\n#830 manual: step: Flip the flag']);
  decide(snap([go(841), refused(841, 836, 'git push --force'), manual(830, 'step: Flip the flag')]), { dir, send: c.send });
  assert.equal(c.sent.length, 3, 'an unchanged pair pushes nothing');
  assert.deepEqual(Object.keys(memoryOf(dir).told).sort(), ['go:841', 'manual:830::step: Flip the flag', 'refused:841:836:git push --force']);
});

// protects: what clears is said in one push, never again, and says what still waits.
test('#836 a clearance is one push', () => {
  const dir = tmp('cleared');
  const c = channel();
  decide(snap([go(841), go(842)]), { dir, send: c.send });
  decide(snap([go(842)]), { dir, send: c.send });
  decide(snap([go(842)]), { dir, send: c.send });
  assert.deepEqual(c.sent.slice(2), ['✅ #841: 1 no longer waits for you; nothing waits for you now.'], "#994: #842's wait is #842's, not #841's");
  decide(snap([]), { dir, send: c.send });
  assert.equal(c.sent.at(-1), '✅ #842: 1 no longer waits for you; nothing waits for you now.');
  assert.equal(c.sent.length, 4);
  assert.deepEqual(messagesOf([], [], []), []);
});

// protects: a failed push is sent again at the next write though nothing changed, and only a delivered one is remembered.
test('#836 a failed delivery is retried with the waiting unchanged, then never again', () => {
  const dir = tmp('retry');
  const c = channel([false, false]);
  assert.equal(decide(snap([go(841)]), { dir, send: c.send }).failed.length, 1);
  assert.deepEqual(memoryOf(dir).told, {});
  assert.deepEqual(memoryOf(dir).pending.map((p) => [p.id, p.change, p.tries]), [['go:841', 'new', 1]]);
  decide(snap([go(841)]), { dir, send: c.send });
  assert.deepEqual(memoryOf(dir).pending.map((p) => [p.id, p.tries, p.first_at]), [['go:841', 2, memoryOf(dir).pending[0].first_at]]);
  assert.equal(decide(snap([go(841)]), { dir, send: c.send }).sent.length, 1);
  assert.deepEqual([Object.keys(memoryOf(dir).told), memoryOf(dir).pending], [['go:841'], []]);
  decide(snap([go(841)]), { dir, send: c.send });
  assert.equal(c.sent.length, 3, 'two failures, one delivery, then nothing');
});

// protects: a snapshot whose journal was not read carries its waits or has none: neither is a clearance.
test('#836 a snapshot whose journal was not read decides nothing', () => {
  const dir = tmp('unread');
  const c = channel();
  decide(snap([go(841)]), { dir, send: c.send });
  assert.equal(decide(snap([], false), { dir, send: c.send }).decided, false);
  assert.equal(decide({}, { dir, send: c.send }).decided, false);
  assert.equal(c.sent.length, 1);
});

// protects: a writer whose journal read is older than the last decision's (it waited for the lock) never re-pushes a cleared wait.
test('#836 an older journal read than the last decision decides nothing', () => {
  const dir = tmp('older');
  const c = channel();
  decide(snap([go(841)], true, '2026-11-10T12:00:00.000Z'), { dir, send: c.send });
  decide(snap([], true, '2026-11-10T12:02:00.000Z'), { dir, send: c.send });
  assert.equal(decide(snap([go(841)], true, '2026-11-10T12:01:00.000Z'), { dir, send: c.send }).decided, false);
  assert.equal(c.sent.length, 2);
  assert.equal(memoryOf(dir).read_at, '2026-11-10T12:02:00.000Z');
});

// protects: the push stays optional: no command, or notify.sh's no topic (exit 2), is a no-op that is never retried.
test('#836 no push channel is a no-op, never a retry', () => {
  const dir = tmp('off');
  const c = channel([null]);
  decide(snap([go(841)]), { dir, send: c.send });
  decide(snap([go(841)]), { dir, send: c.send });
  assert.equal(c.sent.length, 1);
  assert.deepEqual(memoryOf(dir).pending, []);
  assert.equal(sendPush('x', { env: { WATCHDOG_NOTIFY_CMD: '' } }), null, 'an empty WATCHDOG_NOTIFY_CMD: no channel (#2378)');
  assert.equal(sendPush('x', { env: {} }), false, 'no WATCHDOG_NOTIFY_CMD and no conductor: not pushed (#2378)');
  const status = (/** @type {number} */ s) => sendPush('x', { env: { WATCHDOG_NOTIFY_CMD: 'notify.sh' }, spawn: /** @type {any} */ (() => ({ status: s })) });
  assert.deepEqual([status(0), status(1), status(2)], [true, false, null]);
});

const DRAFT = [{ train_issue: '1903', state: 'draft', state_at: '1761814000', kind: null, short_name: 'Draft', version: null }];
const writer = (dir, by, c, o = {}) => writeSnapshot({ by, dir, env: { RT_INBOX: 'folder:/nowhere/inbox' }, queryImpl: async (sql) => (sql === SNAPSHOT_SQL ? DRAFT : []), versionsImpl: () => null, closeoutImpl: () => null, inboxImpl: async () => [], now: () => new Date(AT), send: c.send, warn: () => {}, ...o });

// protects: a current BigQuery read past an hour-old copy held back as stale, its new waits and clearances never pushed (#1486)
test('#1486 a read from BigQuery past an hour-old copy decides: a new wait, then its clearance, each pushed', async () => {
  const dir = tmp('cloud');
  const c = channel();
  const hour = '2026-11-10T11:00:00.000Z';
  const freshnessImpl = () => ({ store: /** @type {const} */ ('bigquery'), synced_at: hour, stale: false, why: `the local copy was last synced ${hour}, over 15 minutes ago: read from BigQuery` });
  const goIs = (/** @type {string} */ value) => async (/** @type {any} */ sql) => (sql === SNAPSHOT_SQL ? DRAFT : /train_inputs/.test(sql?.bigquery ?? '') ? [{ train_issue: '1903', input: 'go', value, said_at: AT }] : []);
  const read = await writer(dir, 'dispatcher', c, { queryImpl: goIs('x-'), freshnessImpl });
  assert.deepEqual(read.errors, []);
  const journal = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8')).status.sources.journal;
  assert.deepEqual([journal.store, journal.synced_at, journal.stale], ['bigquery', hour, false]);
  assert.deepEqual(c.sent, ['⏳ DECIDE #1903 waits for you (1 new):\n#1903 go: 1 of 2 go boxes unticked']);
  await writer(dir, 'dispatcher', c, { queryImpl: goIs('xx'), freshnessImpl, now: () => new Date('2026-11-10T12:01:00.000Z') });
  assert.equal(c.sent.length, 2, 'the clearance pushed too');
});

// protects: the dispatcher's and the heartbeat's writes at once publish and decide one at a time, so the owner is told once.
test('#836 concurrent writers of a deployment push a new wait once, under the write lock', async () => {
  const dir = tmp('writers');
  fs.writeFileSync(path.join(dir, INPUTS_FILE), JSON.stringify({ '1903|go': 'x-' }));
  const held = await takeWriteLock(dir);
  const sent = [];
  const c = { send: (/** @type {string} */ m) => (assert.ok(fs.existsSync(path.join(dir, LOCK_FILE)), 'decided under the lock'), sent.push(m), true) };
  const both = Promise.all([writer(dir, 'dispatcher', c), writer(dir, 'heartbeat', c), writer(dir, 'reader', c)]);
  await new Promise((r) => setTimeout(r, 600));
  assert.deepEqual(sent, [], 'nobody decides while another writer holds the lock');
  held?.();
  const outs = await both;
  assert.ok(outs.every((o) => o.local === path.join(dir, FILE)));
  assert.deepEqual(sent, ['⏳ DECIDE #1903 waits for you (1 new):\n#1903 go: 1 of 2 go boxes unticked']);
  assert.equal(fs.existsSync(path.join(dir, LOCK_FILE)), false);
  assert.ok(fs.existsSync(path.join(dir, MEMORY_FILE)));
});

// protects: a crashed writer's lock is taken over; a lock held past the wait writes nothing and decides no push (#1414).
test('#836 a stale lock is taken, a held one is waited for and then passed', async () => {
  const dir = tmp('stale');
  fs.writeFileSync(path.join(dir, LOCK_FILE), '');
  const old = new Date(Date.now() - 10 * 60_000);
  fs.utimesSync(path.join(dir, LOCK_FILE), old, old);
  const taken = await takeWriteLock(dir, { waitMs: 0 });
  assert.ok(taken);
  const warned = [];
  const c = channel();
  fs.writeFileSync(path.join(dir, INPUTS_FILE), JSON.stringify({ '1903|go': '-' }));
  const out = await writer(dir, 'dispatcher', c, { lockWaitMs: 300, warn: (/** @type {string} */ l) => warned.push(l) });
  assert.deepEqual([out.local, fs.existsSync(path.join(dir, FILE))], [null, false]);
  assert.deepEqual(c.sent, []);
  assert.match(warned.join('\n'), /snapshot\.write\.lock was not taken \(another writer held it too long, or the folder cannot be written\): nothing written/);
  taken?.();
  await writer(dir, 'dispatcher', c);
  assert.equal(c.sent.length, 1);
});

// protects: a batch of slow pushes outliving its lock, so a second writer decides beside it, or a holder removing another's lock (#1000 C5)
test('#1000 a batch of pushes past the stale age keeps its lock, and a writer removes only its own', async () => {
  const dir = tmp('slow');
  let now = Date.now();
  const clock = () => now;
  const lock = await takeWriteLock(dir, { clock });
  assert.ok(lock);
  /** @type {Promise<unknown>[]} */
  const others = [];
  const send = () => {
    now += 61_000;
    others.push(takeWriteLock(dir, { waitMs: 0, clock }));
    return true;
  };
  assert.equal(decide(snap([go(1), go(2), go(3), go(4)]), { dir, send, hold: lock.hold }).sent.length, 4);
  assert.ok(now - Date.now() > 180_000, 'the batch ran past LOCK_STALE_MS');
  assert.deepEqual(await Promise.all(others), [null, null, null, null], 'no second writer took the lock mid-batch');
  const old = new Date(Date.now() - 10 * 60_000);
  fs.utimesSync(path.join(dir, LOCK_FILE), old, old);
  const next = await takeWriteLock(dir, { waitMs: 0 });
  assert.ok(next, "a crashed writer's lock is still taken over");
  lock();
  assert.ok(fs.existsSync(path.join(dir, LOCK_FILE)), "the first writer's unlock leaves the second's lock");
  next();
  assert.equal(fs.existsSync(path.join(dir, LOCK_FILE)), false);
});

// protects: an older writer that takes over a newer one's trains publishing its own stale waits under the newer read time (#907 C6/L3/C15/L11)
test('#907 two interleaved writers: the older takes the newer one\'s status whole, and pushes no clearance', async () => {
  const dir = tmp('settle');
  const c = channel();
  const goIs = (/** @type {string} */ value) => async (/** @type {any} */ sql) => (sql === SNAPSHOT_SQL ? DRAFT : /train_inputs/.test(sql?.bigquery ?? '') ? [{ train_issue: '1903', input: 'go', value, said_at: '2026-11-10T11:00:00Z' }] : []);
  const older = await gather({ by: 'heartbeat', dir, queryImpl: goIs('xx'), now: () => new Date(AT), versionsImpl: () => null, closeoutImpl: () => null, inboxImpl: async () => [] });
  await writer(dir, 'dispatcher', c, { queryImpl: goIs('x-'), now: () => new Date('2026-11-10T12:01:00.000Z') });
  const newer = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'));
  const snapshot = build(...settle(older.rows, older.state, newer));
  decide(snapshot, { dir, send: c.send });
  assert.deepEqual(c.sent, ['⏳ DECIDE #1903 waits for you (1 new):\n#1903 go: 1 of 2 go boxes unticked']);
  assert.deepEqual([snapshot.status.sources.journal, snapshot.status.waiting], [newer.status.sources.journal, newer.status.waiting]);
});

// protects: a refusal only the inbox holds read as gone because the inbox could not be read (#907 C16)
test('#907 an inbox not read clears no refusal', () => {
  const dir = tmp('inbox');
  const c = channel();
  const read = (/** @type {any[]} */ waiting, /** @type {boolean} */ inbox) => ({ status: { sources: { journal: { ok: true, read_at: null }, inbox: { ok: inbox } }, waiting } });
  decide(read([refused(841, 836, 'git push --force')], true), { dir, send: c.send });
  decide(read([], false), { dir, send: c.send });
  assert.equal(c.sent.length, 1);
  decide(read([], true), { dir, send: c.send });
  assert.match(String(c.sent[1]), /^✅ #841: 1 no longer waits/);
});

// protects: an uninstall leaving the push's memory or its write lock behind in the deployment's state folder.
test('#836 the uninstall removes what the pushes keep', () => {
  assert.ok(DISPOSABLE.test(MEMORY_FILE) && DISPOSABLE.test(LOCK_FILE));
});

// protects: a push that carries a command's words or a long line again, which the owner reads on a phone (#994)
test('#994 a push names the train, the car and the kind, never a command, each line short', () => {
  const dir = tmp('short');
  const c = channel();
  const long = 'x'.repeat(200);
  decide(snap([refused(961, 934, 'git -C /home/x/wt commit -am "..." && ci/cloud-test.sh car-934'), manual(961, long)]), { dir, send: c.send });
  assert.equal(c.sent.length, 1);
  assert.doesNotMatch(c.sent[0], /git -C|cloud-test/);
  assert.ok(c.sent[0].split('\n').every((l) => l.length <= 100), c.sent[0]);
  decide(snap([]), { dir, send: c.send });
  assert.equal(c.sent[1], '✅ #961: 2 no longer wait for you; nothing waits for you now.');
});

test('[1823-1d641b] a line cut at an emoji ends on a whole character', () => {
  const dir = tmp('emoji');
  const c = channel();
  const what = `${'x'.repeat(78)}🚂🚂 and more`;
  decide(snap([manual(1823, what)]), { dir, send: c.send });
  const line = c.sent[0].split('\n')[1];
  assert.equal(line, `#1823 manual: ${'x'.repeat(78)}🚂…`);
  assert.ok(line.isWellFormed(), 'no lone surrogate');
});

test('[1823-c1b9fd] a lane that rewords its block each round makes no new and cleared pair', () => {
  const dir = tmp('blocked');
  const c = channel();
  const blocked = (/** @type {string} */ what) => ({ kind: 'blocked', train: 1784, car: 1823, what, since: AT });
  decide(snap([blocked('locked test contested three times')]), { dir, send: c.send });
  decide(snap([blocked('a check refused the change twice: lint')]), { dir, send: c.send });
  assert.deepEqual(c.sent, ['⛔ BLOCK #1784 waits for you (1 new):\n#1784 car #1823 blocked: locked test contested three times']);
  assert.notEqual(idOf(blocked('x')), idOf({ ...blocked('x'), car: 1824 }), "another car's block is its own");
  const before = tmp('blocked-before');
  fs.writeFileSync(path.join(before, MEMORY_FILE), JSON.stringify({ told: { 'blocked:1784:1823:old words': blocked('old words') }, pending: [], at: AT, read_at: null }));
  decide(snap([blocked('new words')]), { dir: before, send: c.send });
  assert.equal(c.sent.length, 1, 'a block told under its words before #1823 is not told again');
});

// protects: one train's clearance counting another train's waits, or two trains' clearances said as one (#994, the grill's G4)
test('#994 a clearance is per train and counts only that train', () => {
  const dir = tmp('per-train');
  const c = channel();
  decide(snap([go(961), go(962), manual(962, 'step: a')]), { dir, send: c.send });
  decide(snap([manual(962, 'step: a')]), { dir, send: c.send });
  assert.deepEqual(c.sent.slice(2), ['✅ #961: 1 no longer waits for you; nothing waits for you now.', '✅ #962: 1 no longer waits for you; 1 still waits.']);
});
