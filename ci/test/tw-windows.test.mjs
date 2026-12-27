import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TW = fileURLToPath(new URL('../../train/watch/tw', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-windows-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (file, text, mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
};

// protects: #824 C18 a fish or zsh default-shell parsing the bash-only loop and leaving dead panes
test('#824 tw hands tmux the view loop as bash -c arguments, so the default shell never parses it', () => {
  const sys = path.join(dir, 'system');
  write(path.join(sys, 'train', 'watch', 'train-watch'), '#!/usr/bin/env bash\n', 0o755);
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'tmux.log');
  write(path.join(bin, 'crontab'), `#!/usr/bin/env bash\necho "* * * * * '${sys}/train/dispatch.sh' --tick >> /l 2>&1 # #706 train dispatcher"\n`, 0o755);
  write(path.join(bin, 'tmux'), `#!/usr/bin/env bash\n[ "$1" = -u ] && shift\nprintf '%s\\0' "$@" >> '${log}'; printf '\\n' >> '${log}'\ncase "$3" in has-session) exit 1 ;; new-session|new-window) echo '@1' ;; esac\nexit 0\n`, 0o755);
  const r = spawnSync('bash', [TW, 'start'], { encoding: 'utf8', env: { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`, TW_SOCKET: 'test', SHELL: '/usr/bin/fish' } });
  assert.equal(r.status, 0, r.stderr);
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => l.split('\0').slice(0, -1));
  const started = calls.find((c) => c[2] === 'new-session');
  assert.ok(started, calls.map((c) => c.join(' ')).join('\n'));
  const at = started.indexOf('#{window_id}') + 1;
  assert.deepEqual(started.slice(at, at + 2), ['bash', '-c']);
  assert.equal(started.length, at + 3, 'the loop is one argument after bash -c');
  assert.match(started[at + 2], /^while true; do RT_DEPLOYMENT=.* .*\/train\/watch\/train-watch; rc=\$\?;/);
  assert.equal(spawnSync('bash', ['-n', '-c', started[at + 2]]).status, 0, 'the loop parses as bash');
});

// protects: a pinned deployment's tab closed with no message while its folder waits to be laid (process)
test("tw keeps the tab of a pinned worktree whose folder is not laid, and leaves out one whose committed copy is gone", () => {
  const [pin, copy] = ['pinned-wt', 'copied-wt'].map((name) => path.join(dir, 'laid', name));
  write(path.join(pin, 'rational-trains.pin'), 'release 0.8.11\n');
  write(path.join(copy, 'rational-trains.copy'), 'source example-owner/example-system\n');
  const bin = path.join(dir, 'laid', 'bin');
  const lines = [[pin, 'shop'], [copy, 'copy']].map(([wt, name]) => `4 * * * * '${wt}/rational-trains/train/dispatch.sh' --tick >> /l 2>&1  # #706 train dispatcher, deployment ${name}`);
  write(path.join(bin, 'cron.txt'), `${lines.join('\n')}\n`);
  write(path.join(bin, 'crontab'), `#!/bin/sh\ncat '${bin}/cron.txt'\n`, 0o755);
  const tw = (/** @type {string[]} */ ...args) => spawnSync('bash', [TW, ...args], { encoding: 'utf8', env: { ...process.env, HOME: path.join(dir, 'laid'), PATH: `${bin}:${process.env.PATH}`, RT_PLATFORM_STANDIN: 'linux' } });
  const view = (/** @type {string} */ wt) => `${wt}/rational-trains/train/watch/train-watch`;
  const r = tw('-l');
  assert.deepEqual(r.stdout.trim().split('\n').map((l) => l.split('\t').slice(1)), [['shop', view(pin)]], r.stderr);
  assert.equal(r.stderr.trim(), `tw: copy's ${view(copy)} is not there to run: its tab is left out`);
  assert.deepEqual([tw('listed', 'shop', view(pin)).status, tw('listed', 'copy', view(copy)).status], [0, 1], "the loop's own question, which closes the tab");
});

const WATCH = fileURLToPath(new URL('../../train/watch/train-watch', import.meta.url));
const HERE = path.dirname(WATCH);
const SPEND = { requests: 412, tokens: { input: 1200, cache_write: 2_500_000, cache_read: 91_000_000, output: 64_000 }, usd: 38.5, unpriced: 0 };
const MACHINE = {
  windows: { account: 'main', read_at: '2026-11-18T10:00:00.000Z', five_hour: { left: -2.5, resets_at: '2026-11-18T12:00:00.000Z', none: false }, seven_day: { left: null, resets_at: null, none: true } },
  windows_why: null,
  reserves: { five_hour: 20, weekly: 0, lanes: 2 },
  reserves_why: null,
  conductors: [{ train: 1285, active_at: '2026-11-18T09:58:00.000Z', attached: false, active_why: null, spend: SPEND, spend_why: null }],
};
const snapOf = (machine) => ({ at: new Date().toISOString(), status: { machine, trains: [{ train: 1285, roles: { conductor: { model: 'claude-opus-5-5', effort: 'high' } } }] } });

/** The view's own read_view, run on a snapshot file: the variables it sets, as bash reads them. */
function readView(snap, train = 1285) {
  const file = path.join(dir, `snap-${train}.json`);
  write(file, JSON.stringify(snap));
  const src = fs.readFileSync(WATCH, 'utf8');
  const fn = src.slice(src.indexOf('read_view() {'), src.indexOf('\n}\n', src.indexOf('read_view() {')) + 3);
  const vars = ['W5V', 'W5R', 'W5N', 'WKV', 'WKR', 'WKN', 'WREAD', 'WINWHY', 'R5', 'RW', 'ACTIVE_AT', 'COST'];
  const r = spawnSync('bash', ['-c', `HERE='${HERE}'; SNAPSHOT='${file}'\n${fn}\nread_view ${train}\n${vars.map((v) => `printf '%s=%s\\n' ${v} "$${v}"`).join('\n')}`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return Object.fromEntries(r.stdout.trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}

// protects: #1279 tw's windows, reserves, spend and pane activity read from the snapshot, an empty field never shifting the next
test('#1279 tw reads the usage windows, the reserves, the spend and the pane activity from the snapshot', () => {
  const v = readView(snapOf(MACHINE));
  assert.deepEqual([v.W5V, v.W5R, v.W5N, v.WKV, v.WKN, v.WREAD], ['-2.5', '2026-11-18T12:00:00.000Z', '', '', '1', '2026-11-18T10:00:00.000Z']);
  assert.deepEqual([v.R5, v.RW], ['20', ''], 'a weekly reserve of 0 is the weekly check off');
  assert.equal(v.ACTIVE_AT, '2026-11-18T09:58:00.000Z');
  assert.equal(v.COST, '412 requests · in 1k · cache write 2.5M · cache read 91.0M · out 64k · ≈ $38.50 at API list prices · conductor asked for: opus-5-5 (high)');

  const unread = readView(snapOf({ ...MACHINE, windows: null, windows_why: 'no usage reading of account main on this machine', reserves: { five_hour: 10, weekly: 12, lanes: 0 }, conductors: [{ ...MACHINE.conductors[0], active_at: null, spend: { ...SPEND, usd: null, unpriced: 3 } }] }));
  assert.deepEqual([unread.W5V, unread.W5N, unread.WINWHY, unread.R5, unread.RW, unread.ACTIVE_AT], ['', '', 'no usage reading of account main on this machine', '10', '12', '']);
  assert.match(unread.COST, / · no price: 3 requests unpriced · /);
  assert.equal(readView(snapOf(MACHINE), 900).COST, 'no spend: the snapshot has no conductor of train #900 on this machine');
  assert.deepEqual(Object.values(readView({ at: new Date().toISOString(), status: {} })).filter(Boolean), [], 'a snapshot from before #1265: nothing set');
});

// protects: #1279 a pane quiet by the snapshot while the view saw it change, or a view just opened on a long-quiet pane
test('#1279 the quiet counts from the newer of the snapshot\'s activity and a change the view saw', () => {
  const src = fs.readFileSync(WATCH, 'utf8');
  const region = (from) => src.slice(src.indexOf(from), src.indexOf('\n}\n', src.indexOf(from)) + 3);
  const last = (vars) => spawnSync('bash', ['-c', `${region('epoch_of() {')}\n${region('last_active() {')}\n${vars}\nlast_active`], { encoding: 'utf8' }).stdout.trim();
  const at = '2026-11-18T09:58:00Z';
  const t = Date.parse(at) / 1000;
  assert.equal(last(`ACTIVE_AT=${at}; LAST_CHANGE=; WATCH_FROM=${t + 600}`), String(t), 'opened later: the snapshot\'s moment, not the opening');
  assert.equal(last(`ACTIVE_AT=${at}; LAST_CHANGE=${t + 60}; WATCH_FROM=${t + 10}`), String(t + 60));
  assert.equal(last(`ACTIVE_AT=; LAST_CHANGE=; WATCH_FROM=${t + 10}`), String(t + 10));

  assert.doesNotMatch(src, /gate\.sh|"\$GATE"|train-cost\.mjs/, 'no gate check and no cost counter of its own');
});
