// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { handBackAtHead, handBackOfCar, journalHandBack, KIND, watch, watchLines } from '../../train/lane-watch.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'train', 'car-result.mjs');
const NOW = new Date('2026-12-09T12:00:00Z');
const OLD = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const PROCS = [{ pid: 100, ppid: 1, seconds: 18_000, args: '/home/x/.local/bin/claude', cwd: '/home/x/conductor' }];
const IN_PROGRESS = [{ car: 2199, lane: '3', status: 'In Progress' }];
const AFTER = new Date(NOW.getTime() - 170 * 60_000).toISOString();
const BEFORE = new Date(NOW.getTime() - 200 * 60_000).toISOString();

/** @param {(car: number) => { status: string, at: string | null } | null} handBack */
const watchWith = (handBack) =>
  watch({ procs: PROCS, root: 100, prefix: 'rational-trains-wt-', lanes: { 3: 2199 }, inProgress: IN_PROGRESS, now: NOW, io: { mtime: () => null, prUpdated: () => null, logsAt: () => null, activity: () => ({ at: NOW.getTime() - 175 * 60_000, unread: [] }), handBack } });
const silent = (w) => w.flags.filter((f) => f.kind === KIND.silent);

test('[2199-3a3d8b] a car whose latest hand-back is blocked raises no silent-lane flag, however long it is quiet', () => {
  const w = watchWith(() => ({ status: 'blocked', at: AFTER }));
  assert.deepEqual([silent(w), w.unknown], [[], []]);
});

test('[2199-02c5e6] a car handed back ready, or with no hand-back, is flagged silent as before', () => {
  for (const back of [{ status: 'ready', at: AFTER }, null]) {
    const flags = silent(watchWith(() => back));
    assert.deepEqual(flags.map((f) => [f.car, f.lane, f.minutes]), [[2199, '3', 175]], JSON.stringify(back));
  }
});

// protects: a block answered at the same head, the car quiet since its activity after it, is a silence again (review S1)
test('a block older than the car\'s last activity no longer hides its silence', () => {
  assert.deepEqual(silent(watchWith(() => ({ status: 'blocked', at: BEFORE }))).map((f) => f.car), [2199]);
});

// protects: a block whose inbox file expired is still read from the journal (review C1)
test('with no inbox file at that PR and head, the journal\'s hand-back is the answer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-watch-2199-'));
  try {
    const asked = [];
    const journal = async (pr, head) => (asked.push([pr, head]), { status: 'blocked', at: AFTER });
    const box = inbox(folderTransport(dir), { warn: () => {} });
    assert.deepEqual(await handBackAtHead({ car: 2199, pr: 20, head: HEAD, repo: 'x/y', box, journal }), { status: 'blocked', at: AFTER });
    assert.deepEqual(asked, [[20, HEAD]]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[2199-ad7e3f] an unreadable hand-back lists the car as unknown, never as quiet', () => {
  const w = watchWith(() => {
    throw new Error('the inbox is down');
  });
  assert.deepEqual(silent(w), []);
  assert.deepEqual(w.unknown, [{ lane: '3', car: 2199, sources: ['its hand-back'] }]);
  assert.ok(watchLines(w).includes('#2199: its silence not judged (its hand-back not read)'));
});

/** @param {string} dir @param {{ pr: number, head: string }} at */
const put = (dir, { pr, head }) => {
  const r = spawnSync(process.execPath, [SCRIPT, '--car', '2199', '--pr', String(pr), '--head', head, '--status', 'blocked', '--block', 'the owner decides'], { env: { ...process.env, RT_INBOX: `folder:${dir}` }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};

/** @param {string} dir @param {{ pr: number | null, head: string, git?: number }} now */
const lookup = (dir, { pr, head, git = 0 }) => {
  const run = (cmd, args, o) => (cmd === 'git' ? { status: git, stdout: args.includes('--abbrev-ref') ? 'fix/2199-lane-watch\n' : `${head}\n`, stderr: '' } : spawnSync(cmd, args, o));
  return handBackOfCar(2199, '/nowhere', { gh: () => JSON.stringify(pr ? [{ number: pr }] : []), run: /** @type {any} */ (run), env: { ...process.env, RT_INBOX: `folder:${dir}` } });
};

test('the lookup reads the hand-back at the current PR and head only: an older head or PR never suppresses silence', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-watch-2199-'));
  try {
    put(dir, { pr: 20, head: OLD });
    assert.equal(lookup(dir, { pr: 20, head: HEAD }), null, 'an old blocked head, then a new head with no hand-back');
    put(dir, { pr: 19, head: HEAD });
    assert.equal(lookup(dir, { pr: 20, head: HEAD }), null, "a previous PR's block");
    assert.equal(lookup(dir, { pr: null, head: HEAD }), null, 'no PR yet');
    put(dir, { pr: 20, head: HEAD });
    assert.equal(lookup(dir, { pr: 20, head: HEAD })?.status, 'blocked', 'a block at the current head');
    assert.throws(() => lookup(dir, { pr: 20, head: HEAD, git: 128 }), /head of #2199 was not read/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an inbox the child cannot read, or a PR that cannot be listed, throws', () => {
  const run = /** @type {any} */ ((cmd) => (cmd === 'git' ? { status: 0, stdout: `${HEAD}\n`, stderr: '' } : { status: 3, stdout: '', stderr: 'lane watch: the hand-backs were not read (EACCES)\n' }));
  assert.throws(() => handBackOfCar(2199, '/nowhere', { gh: () => '[{"number":20}]', run, env: process.env }), /hand-backs of #2199 were not read \(lane watch: the hand-backs were not read \(EACCES\)\)/);
  const down = () => {
    throw new Error('gh: not signed in');
  };
  assert.throws(() => handBackOfCar(2199, '/nowhere', { gh: down, run, env: process.env }), /not signed in/);
});

test('[2267-ba9151] the journal\'s hand-back: none with quality off or a bad head, none without a row, its time with ts or null', async () => {
  const asked = [];
  const rows = (found) => async (sql) => (asked.push(sql), found);
  assert.equal(await journalHandBack(20, HEAD, { off: () => true, read: rows([{ detail: 'ready' }]) }), null);
  assert.equal(await journalHandBack(20, 'not-a-sha', { off: () => false, read: rows([{ detail: 'ready' }]) }), null);
  assert.deepEqual(asked, []);
  assert.equal(await journalHandBack(20, HEAD, { off: () => false, read: rows([]) }), null);
  assert.match(asked[0], new RegExp(`stage = 'handed_back' AND pr = 20 AND head = '${HEAD}'`));
  assert.deepEqual(await journalHandBack(20, HEAD, { off: () => false, read: rows([{ detail: 'blocked: tests red', ts: AFTER }]) }), { status: 'blocked', at: AFTER });
  assert.deepEqual(await journalHandBack(20, HEAD, { off: () => false, read: rows([{ detail: null }]) }), { status: '', at: null });
});
