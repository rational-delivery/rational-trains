// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { stateDir } from '../../lib/files.mjs';
import { TEST_REAL_HOME } from '../../lib/settings.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { querySync } from '../../quality/journal-sync.mjs';
import { journalFile } from '../../quality/sqlite-schema.mjs';
import { primeStatuses, readStatus } from '../../quality/statuses.mjs';
import { beat } from '../../train/heartbeat.mjs';
import { waitingRead } from '../../train/queue-journal.mjs';
import { touchesCheck } from '../../train/release-queue.mjs';
import { standIn } from '../../train/touches.mjs';
import { restCarsSaid } from './fixtures/issue-gh.mjs';

process.env.RT_BOARD_NUMBER = 'none';
const ROOT = systemRoot();
const LIMIT_MS = 120_000;
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2711-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const HOME = path.join(dir, 'home');
const FILE = journalFile(stateDir(HOME, null));
const env = { ...process.env, HOME, [TEST_REAL_HOME]: HOME, RT_GCP_PROJECT: 'none', RT_QUALITY_OFF: '0' };
const [TRAIN, CAR, OTHER, THIRD] = [702, 871, 863, 881];
const ASKED = 'SELECT detail, stage FROM car_events';

const moved = spawnSync(process.execPath, ['--input-type=module', '-e', `import { moveStatus } from './quality/statuses.mjs'; console.log(JSON.stringify(await moveStatus(${OTHER}, 'Ready for Deployment', { source: 'test' })));`], { cwd: ROOT, env, encoding: 'utf8', timeout: LIMIT_MS });
assert.equal(JSON.parse(moved.stdout).moved, true, moved.stderr);

/** A clock only its sleep moves. */
function standin(/** @type {(slept: number) => void} */ onSleep = () => {}) {
  let clock = 0;
  const lines = /** @type {string[]} */ ([]);
  const sleep = (/** @type {number} */ ms) => {
    clock += ms;
    onSleep(clock);
  };
  return { lines, busy: { forMs: 600_000, everyMs: 5_000, now: () => clock, sleep, log: (/** @type {string} */ l) => void lines.push(l) } };
}

/** The child's answers in turn, the last one again and again. @param {any[]} answers */
function children(...answers) {
  const asked = /** @type {string[]} */ ([]);
  const run = /** @type {any} */ ((/** @type {string} */ _node, /** @type {string[]} */ _args, /** @type {{ input: string }} */ o) => {
    asked.push(o.input);
    return answers[Math.min(asked.length, answers.length) - 1];
  });
  return { asked, run };
}
const BUSY = { status: 75, stdout: '', stderr: 'database is locked\n' };
const answer = (/** @type {Record<number, string>} */ stages) => ({ status: 0, stderr: '', stdout: `${JSON.stringify({ rows: Object.entries(stages).map(([n, stage]) => ({ detail: `#${n}`, stage, ts: '2026-12-24T10:00:00Z' })), journal: null })}\n` });

const TOUCH = 'train/gate.sh';
const PLAN = {
  body: ['| # | car | depends on | touches |', '|---|---|---|---|', ...[CAR, OTHER, THIRD].map((n, i) => `| ${i + 1} | #${n}: a car | — | \`${n === THIRD ? 'lib/' : TOUCH}\` |`)].join('\n'),
  cars: [CAR, OTHER, THIRD],
};
const check = (/** @type {any} */ run, /** @type {any} */ busy) => {
  const { sh, host, tracker } = standIn(PLAN);
  return touchesCheck({ pr: 9, issue: CAR, train: TRAIN, target: 'train/0.8.10', files: [TOUCH], sh, host, tracker, journal: { read: waitingRead({ spawn: run, ...busy }) } });
};

// protects: a queue run lost to a pull that ends a minute later (integration)
test('[2711-64e8fa] a read of a journal another connection holds gets its rows once the lock is released, and says it waited', () => {
  const holder = openDatabase(FILE);
  holder.exec('BEGIN IMMEDIATE');
  const { lines, busy } = standin(() => holder.exec('COMMIT'));
  const spawnHere = /** @type {any} */ ((/** @type {string} */ node, /** @type {string[]} */ args, /** @type {any} */ o) => spawnSync(node, args, { ...o, env }));
  try {
    assert.deepEqual([...querySync(ASKED, { spawn: spawnHere, busy })], [{ detail: `#${OTHER}`, stage: 'status_ready' }]);
  } finally {
    if (holder.isTransaction) holder.exec('ROLLBACK');
  }
  assert.deepEqual(lines, ['the journal is busy: reading it again every 5 s, for up to 600 s', 'the journal was read after 5 s: going on']);
});

// protects: a queue that holds the release lock for ever, or releases on Statuses it never read (unit)
test('[2711-a8a5e6] a lock held past the limit ends in the error with the time waited, and the touches check releases nothing', () => {
  const { lines, busy } = standin();
  const { asked, run } = children(BUSY);
  assert.throws(() => check(run, busy), { step: 'start', message: `the touches check could not read train #${TRAIN}'s cars (the journal could not be read: database is locked (waited 600 s)): nothing was released; run the queue again` });
  assert.equal(asked.length, 121);
  assert.equal(lines.length, 1, 'no word of going on');
});

// protects: a failure no wait can mend waited for, or a reader that never asked to wait made to (unit)
test('[2711-53e4ae] any other failure, and a read without `busy`, is read once and never again', () => {
  const denied = { status: 1, stdout: '', stderr: 'Access Denied: dataset\n' };
  for (const [answers, asBusy, reads, message] of /** @type {const} */ ([
    [[denied], true, 1, 'the journal could not be read: Access Denied: dataset'],
    [[{ status: null, signal: 'SIGTERM', stdout: '', stderr: '', error: new Error('spawnSync node ETIMEDOUT') }], true, 1, 'the journal could not be read: spawnSync node ETIMEDOUT'],
    [[BUSY], false, 1, 'the journal could not be read: database is locked'],
    [[BUSY, denied], true, 2, 'the journal could not be read: Access Denied: dataset (waited 5 s)'],
  ])) {
    const { asked, run } = children(...answers);
    assert.throws(() => querySync(ASKED, { spawn: run, ...(asBusy ? { busy: standin().busy } : {}) }), { message });
    assert.equal(asked.length, reads, message);
  }
  const exits = /** @type {(number | null)[]} */ ([]);
  const real = /** @type {any} */ ((/** @type {string} */ node, /** @type {string[]} */ args, /** @type {any} */ o) => {
    const r = spawnSync(node, args, { ...o, env });
    exits.push(r.status);
    return r;
  });
  assert.throws(() => querySync('SELECT 1 FROM no_such_table', { spawn: real, busy: standin().busy }), /no such table/);
  assert.deepEqual(exits, [1]);
});

// protects: a car that went back to work during the wait released over, on the Status read before it (unit)
test('[2711-3fdea2] a car moved from Ready to In Progress while the queue waits is read afresh, and its overlap holds the queue', () => {
  const before = children(answer({ [OTHER]: 'status_ready', [THIRD]: 'status_ready' }));
  primeStatuses([OTHER, THIRD], { read: (/** @type {string} */ sql) => querySync(sql, { spawn: before.run }) });
  assert.equal(readStatus(OTHER, { on: false }).status, 'Ready for Deployment');
  const { asked, run } = children(BUSY, answer({ [OTHER]: 'status_in_progress', [THIRD]: 'status_ready' }));
  assert.throws(() => check(run, standin().busy), { step: 'start', message: new RegExp(`holds PR #9: it shares files with #${OTHER} \\(In Progress, its planned touches\\): ${TOUCH}`) });
  assert.equal(asked.length, 2, 'one read for every car, made again whole after the wait');
  for (const n of [OTHER, THIRD]) assert.ok(asked[1].includes(`'#${n}'`));
});

// protects: a beat that hangs for ten minutes on a busy journal, and the watchdog's alarm after it (unit)
test("[2711-9b7ef5] the heartbeat's Status read does not wait", async (t) => {
  const { asked, run } = children(BUSY, answer({ [OTHER]: 'status_ready' }));
  const real = childProcess.spawnSync;
  t.after(() => {
    childProcess.spawnSync = real;
    syncBuiltinESMExports();
  });
  childProcess.spawnSync = run;
  syncBuiltinESMExports();
  const s = await beat(TRAIN, { gh: /** @type {any} */ (() => restCarsSaid([OTHER])), dir: fs.mkdtempSync(path.join(dir, 'beat-')), load: () => ({ avg: [1, 1, 1], cores: 8 }), leasesImpl: async () => [], account: () => null, fresh: null });
  assert.deepEqual([s.error, asked.length], ['the journal could not be read: database is locked', 1]);
});

// protects: [2711-9b7ef5] the gate killing the start check in the middle of the wait it promises (process)
test("[2711-4d2882] the gate's start check waits out a lock held past its former 120 s, and gives GO", async () => {
  const bin = fs.mkdtempSync(path.join(dir, 'bin-'));
  const slept = path.join(bin, 'slept');
  // The check's own process holds the lock on a second connection; its first sleep is 125 s of stood-in time and releases it.
  const lock = path.join(bin, 'lock.mjs');
  fs.writeFileSync(lock, `import fs from 'node:fs';
if (process.argv[1]?.endsWith('touches.mjs')) {
  const { openDatabase } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib/sqlite.mjs')).href)});
  const holder = openDatabase(${JSON.stringify(FILE)});
  holder.exec('BEGIN IMMEDIATE');
  Atomics.wait = () => {
    if (holder.isTransaction) holder.exec('COMMIT');
    fs.writeFileSync(${JSON.stringify(slept)}, '125');
    return 'timed-out';
  };
}
`);
  // \`timeout\` on that same clock: a command that slept past its limit was killed, and its output with it.
  fs.writeFileSync(path.join(bin, 'timeout'), `#!/bin/sh
limit=$1; shift
out=$("$@" 2>&1); code=$?
if [ -f "${slept}" ]; then
  past=$(cat "${slept}"); rm "${slept}"
  [ "$past" -gt "$limit" ] && exit 124
fi
printf '%s\\n' "$out"
exit $code
`, { mode: 0o755 });
  const plan = path.join(bin, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({ ...PLAN, journal: true }));
  const bare = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('GATE_')));
  const gate = spawn('bash', [path.join(ROOT, 'train/gate.sh'), '--train', String(TRAIN), '--car', String(THIRD)], {
    env: { ...bare, RT_QUALITY_OFF: '1', PATH: `${bin}${path.delimiter}${process.env.PATH}`, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(lock).href}`.trim(), GATE_LEFT_PCT: '50', GATE_NO_BOARD: '1', GATE_LOADAVG: '0.10 0.10 0.10', GATE_TOUCHES_STAND_IN: plan },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let said = '';
  for (const stream of [gate.stdout, gate.stderr]) stream.on('data', (d) => (said += d));
  const [code] = await once(gate, 'close', { signal: AbortSignal.timeout(LIMIT_MS) });
  assert.match(said, /^== the journal is busy: reading it again every 5 s, for up to 600 s$/m);
  assert.match(said, /^== the journal was read after \d+ s: going on$/m);
  assert.match(said, new RegExp(`^touches: clear: car #${THIRD}'s 1 planned touch overlaps no car in progress$`, 'm'));
  assert.deepEqual([code, /^GATE: GO$/m.test(said)], [0, true], said);
});
