import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, HAND, tick } from '../../train/dispatch.mjs';
import { RECOVERY, RESUMED_STAGE, resumeArgs } from '../../train/conductor-start.mjs';
import { heartbeatFile } from '../../train/beat-file.mjs';
import { COMMENTED, issueSaid } from './fixtures/issue-gh.mjs';

const STARTED = new Date('2026-12-11T03:00:00Z');
const BEAT = '2026-12-11T04:50:00.000Z';
const BACK = new Date('2026-12-11T05:20:00Z');
const RED = [4, '#698 🔴 red: 1. #708 (Cart 0.5.3) is running\n'];
const NO_REPO = { head: () => 'c0ffee00'.padEnd(40, '0'), files: () => [], resolve: () => null, version: () => null };
const MOVED_REPO = { ...NO_REPO, head: () => 'beef0000'.padEnd(40, '0') };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One machine: a home, a real checkout folder, tmux and GitHub stood in; `reboot()` loses the conductor as a host restart does. */
function machine(more = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-2257-'));
  const checkout = path.join(home, 'primary');
  fs.mkdirSync(checkout);
  const env = { HOME: home, DISPATCH_CHECKOUT: checkout, DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_PS: 'PS', DISPATCH_CLAUDE: '/home/x/.local/bin/claude', DISPATCH_START_CHECK_MS: '0', ...more };
  const w = { home, checkout, c: config(env), up: false, staysUp: true, state: 'ready', signal: [0, "#708 🟢 green: Cart 0.5.3 may start (Owner's go and all six conditions hold)\n"], calls: /** @type {string[][]} */ ([]), envs: /** @type {any[]} */ ([]), comments: /** @type {string[]} */ ([]), notices: /** @type {string[]} */ ([]), rows: /** @type {any[]} */ ([]) };
  const r = (status, stdout = '', stderr = '') => ({ status, stdout, stderr, error: null });
  const tmux = {
    'has-session': () => r(w.up ? 0 : 1, '', w.up ? '' : 'no server running'),
    'new-session': (opts) => (w.envs.push(opts.env ?? null), (w.up = w.staysUp), r(0)),
    'list-sessions': () => (w.up ? r(0, 'train-708\n') : r(1, '', 'no server running on /tmp/tmux-1000/rt-trains\n')),
    'capture-pane': () => r(0, ''),
  };
  const signal = { '--set-state': (args) => ((w.state = args[2]), r(0)), '--weekly-window': () => r(0, 'default\n') };
  const gh = { view: () => r(0, issueSaid(`**Short name:** T\n**State:** ${w.state}\n`)), comment: (opts) => (w.comments.push(opts.input), r(0, COMMENTED)) };
  const stood = {
    SIGNAL: (args) => signal[args[0]]?.(args) ?? r(w.signal[0], w.signal[1]),
    GH: (args, opts) => gh[args[1]]?.(opts),
    TMUX: (args, opts) => tmux[args[2]]?.(opts),
    GATE: () => r(0, 'GATE: GO\n'),
  };
  w.run = (cmd, args, opts = {}) => {
    w.calls.push([cmd, ...args]);
    return stood[cmd]?.(args, opts) ?? r(1, '', 'not stood in');
  };
  w.notify = (m) => (w.notices.push(m), true);
  w.start = (boot) => HAND.start(w.c, w.run, w.notify, 708, '🟢', { dry: false, now: STARTED, sleep: () => {}, repo: () => NO_REPO, go: null, boot, journal: (row) => w.rows.push(row) });
  w.tick = (boot, now, over = {}) => tick({ c: w.c, run: w.run, notify: w.notify, sleep: () => {}, now, repo: () => NO_REPO, journal: (row) => w.rows.push(row), boot, ...over });
  w.lock = () => JSON.parse(fs.readFileSync(path.join(w.c.stateDir, 'dispatch-lock.json'), 'utf8'));
  w.launches = () => w.calls.filter((x) => x[0] === 'TMUX' && x[3] === 'new-session');
  w.reboot = () => {
    w.up = false;
    w.signal = RED;
  };
  w.beat = (at) => {
    fs.mkdirSync(w.c.beatDir, { recursive: true });
    fs.writeFileSync(heartbeatFile(708, w.c.beatDir), JSON.stringify({ train: 708, at, line: '3 of 5 done' }));
  };
  w.done = () => fs.rmSync(home, { recursive: true, force: true });
  return w;
}

// protects: a start with no record a resume can replay, or one that names no session of its own
test('[2257-ea0582] the start records its Claude session, folder, account, options and boot, and the resume replays them with --resume', () => {
  const w = machine();
  try {
    assert.match(String(w.start('boot-a')), /^STARTED #708/);
    const r = w.lock().recovery;
    const [launch] = w.launches();
    assert.deepEqual({ v: r.v, host: r.host, dir: r.dir, account: r.account, boot: r.boot, profile: r.profile }, { v: RECOVERY, host: 'claude', dir: w.checkout, account: null, boot: 'boot-a', profile: null });
    assert.match(r.session, UUID);
    assert.deepEqual(r.argv, launch.slice(1, -1), 'the record is the launch, its prompt aside');
    assert.equal(launch[launch.indexOf('--session-id') + 1], r.session, 'the conductor runs in the session the record names');

    w.reboot();
    w.beat(BEAT);
    // The account's settings and main move under the lost conductor: the resume reads neither.
    w.c = config({ ...w.c.env, DISPATCH_CHECKOUT: path.join(w.home, 'moved'), CLAUDE_CONFIG_DIR: path.join(w.home, 'other-profile'), RT_CLAUDE_ACCESS: 'api-key', DISPATCH_CLAUDE: '/opt/other/claude' });
    const before = w.calls.length;
    const line = w.tick('boot-b', BACK, { repo: () => MOVED_REPO });
    const resumed = w.launches().at(-1).slice(1);
    assert.match(line, /RESUMED #708's conductor after a host restart, down 30 min: Claude session [0-9a-f-]{36}, tmux train-708/);
    assert.deepEqual(resumed.slice(0, -1), resumeArgs(r, '').slice(0, -1), 'the recorded launch, word for word');
    assert.equal(resumed[resumed.indexOf('--resume') + 1], r.session);
    assert.deepEqual([resumed.includes('--session-id'), resumed[resumed.indexOf('-c') + 1], resumed.includes('--settings'), resumed.includes('/opt/other/claude')], [false, w.checkout, false, false]);
    assert.deepEqual([w.envs.at(-1), resumed.some((a) => a.includes('CLAUDE_CONFIG_DIR'))], [{ CLAUDE_CONFIG_DIR: undefined }, false], "tmux gets the start's environment, not the resuming tick's profile, and the login shell is left to set its own");
    assert.match(resumed.at(-1), /^продолжай #708: the host restarted, and the train dispatcher resumed this session of yours after 30 min down \(#2257\)\. It is not a fresh start/);
    assert.equal(w.calls.slice(before).filter((x) => x[0] === 'git').length, 0, 'no checkout moved, no main fetched');
  } finally {
    w.done();
  }
  const inherited = machine({ CLAUDE_CONFIG_DIR: '/profiles/work' });
  try {
    inherited.start('boot-a');
    inherited.reboot();
    inherited.c = config({ ...inherited.c.env, CLAUDE_CONFIG_DIR: '/profiles/other' });
    inherited.tick('boot-b', BACK);
    assert.deepEqual([inherited.envs, inherited.lock().recovery.inherited], [[null, { CLAUDE_CONFIG_DIR: '/profiles/work' }], '/profiles/work'], 'the profile the start inherited is handed to its resume');
  } finally {
    inherited.done();
  }
});

// protects: a train standing for hours after a reboot until a person resumes its conductor by hand
test('[2257-82815e] a running train whose conductor a host restart took is resumed on the next tick, with a comment, a journal row and a push', () => {
  const w = machine();
  try {
    w.start('boot-a');
    w.reboot();
    w.beat(BEAT);
    const [comments, notices] = [w.comments.length, w.notices.length];
    w.tick('boot-b', BACK);
    assert.equal(w.up, true, 'the conductor is back');
    assert.equal(w.comments.length, comments + 1);
    assert.match(w.comments.at(-1), /^🔁 \*\*The dispatcher resumed #708's conductor after a host restart\*\* at 2026-12-11 05:20 UTC, down 30 min \(last seen 2026-12-11 04:50 UTC\): the same Claude session `[0-9a-f-]{36}`/);
    assert.deepEqual(w.notices.slice(notices), ['Train dispatcher: #708 resumed after a host restart, down 30 min (its own Claude session, tmux train-708).']);
    const row = w.rows.find((x) => x.stage === RESUMED_STAGE);
    assert.deepEqual([row?.train_issue, row?.source, row?.ts, /^down 30 min · Claude session /.test(row?.detail)], [708, 'dispatcher', BACK.toISOString(), true]);
    assert.deepEqual([w.lock().resumedBoot, w.lock().resumedAt, w.lock().train], ['boot-b', BACK.toISOString(), 708], 'the lock holds, its resume recorded');
  } finally {
    w.done();
  }
});

// protects: a crash in a boot that never restarted resumed as if the host had, so a person never hears of it
test('[2257-b61c40] a conductor gone without a host restart is not resumed, and the stale-lock message is posted as today', () => {
  const w = machine();
  try {
    w.start('boot-a');
    w.reboot();
    const line = w.tick('boot-a', BACK);
    assert.equal(w.launches().length, 1, 'nothing launched again');
    assert.match(line, /\| STALE lock #708: #708 is running but tmux train-708 is gone; reported; not replaced$/);
    assert.match(w.comments.at(-1), /^⚠️ \*\*The dispatcher's lock is stale:\*\* #708's conductor .* is gone while #708 is still `running`\. .* Not resumed \(#2257\): the host has not restarted since its start: a crash\. .*dispatch\.sh --unlock`\./s);
    assert.equal(typeof w.lock().gone, 'string', 'the crash is marked on the lock');
    const comments = w.comments.length;
    w.tick('boot-b', new Date(BACK.getTime() + 3_600_000));
    assert.deepEqual([w.launches().length, w.comments.length], [1, comments], 'a restart after the crash resumes nothing, and the report is not said again');
  } finally {
    w.done();
  }
  const byHand = machine();
  try {
    byHand.start('boot-a');
    byHand.reboot();
    fs.mkdirSync(byHand.c.beatDir, { recursive: true });
    fs.writeFileSync(heartbeatFile(708, byHand.c.beatDir), JSON.stringify({ train: 708, at: '2026-12-11T05:10:00.000Z', line: 'resumed by hand', clock: { bootId: 'boot-b' } }));
    byHand.tick('boot-b', BACK);
    assert.equal(byHand.launches().length, 1, 'never a second conductor beside one resumed by hand');
    assert.match(byHand.comments.at(-1), /Not resumed \(#2257\): its heartbeat of 2026-12-11T05:10:00\.000Z was written in this boot: a conductor resumed by hand is at work\./);
  } finally {
    byHand.done();
  }
  const legacy = machine();
  try {
    legacy.start('boot-a');
    const { recovery, ...old } = legacy.lock();
    assert.ok(recovery);
    fs.writeFileSync(path.join(legacy.c.stateDir, 'dispatch-lock.json'), `${JSON.stringify(old)}\n`);
    legacy.reboot();
    legacy.tick('boot-b', BACK);
    assert.equal(legacy.launches().length, 1);
    assert.match(legacy.comments.at(-1), /^⚠️ \*\*The dispatcher's lock is stale:\*\*.* Not resumed \(#2257\): its lock holds no recovery record of this version \(a start before #2257\)\./s);
    assert.equal(legacy.lock().gone, undefined, "a lock before #2257 is left as it was");
  } finally {
    legacy.done();
  }
});

// protects: a conductor that dies again after its resume restarted in a loop, or a resume that failed tried every tick
test('[2257-01158e] a second loss in the same boot is not resumed again, and a resume that dies at once falls back to the stale lock', () => {
  const w = machine();
  try {
    w.start('boot-a');
    w.reboot();
    w.tick('boot-b', BACK);
    w.up = false;
    const line = w.tick('boot-b', new Date(BACK.getTime() + 20 * 60_000));
    assert.equal(w.launches().length, 2, 'one start, one resume');
    assert.match(line, /STALE lock #708/);
    assert.match(w.comments.at(-1), /Not resumed \(#2257\): it was resumed once in this boot already, at 2026-12-11T05:20:00\.000Z\./);
    w.tick('boot-c', new Date(BACK.getTime() + 90 * 60_000));
    assert.equal(w.launches().length, 2, "a loss once said is a person's, whatever boots after it");
  } finally {
    w.done();
  }
  const dies = machine();
  try {
    dies.start('boot-a');
    dies.reboot();
    dies.staysUp = false;
    assert.match(dies.tick('boot-b', BACK), /STALE lock #708: .*; reported; not replaced$/);
    assert.match(dies.comments.at(-1), /Its one resume in this boot, at 2026-12-11 05:20 UTC, did not stay up \(its session ended at once; #2257\)\./);
    const said = dies.comments.length;
    assert.match(dies.tick('boot-b', new Date(BACK.getTime() + 20 * 60_000)), /STALE lock #708: .*; reported 2026-12-11T05:20:00\.000Z; not replaced$/);
    assert.deepEqual([dies.launches().length, dies.comments.length], [2, said], 'tried once in this boot, said once');
    dies.tick('boot-c', new Date(BACK.getTime() + 90 * 60_000));
    assert.deepEqual([dies.launches().length, dies.comments.length], [2, said], 'a resume that died is a person\'s, whatever boots after it');
  } finally {
    dies.done();
  }
});
