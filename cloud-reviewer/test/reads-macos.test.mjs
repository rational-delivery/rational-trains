import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { etimeSeconds, loopsOf, psRows } from '../../train/conductor-pane.mjs';
import { bootIdOf } from '../../train/host-clock.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const RT = systemRoot();
const TIMEOUT = path.join(RT, 'lib/timeout.mjs');
const GATE = path.join(RT, 'train/gate.sh');
const darwin = { skip: process.platform !== 'darwin' && 'darwin only' };
const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const stub = (dir, name, body) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
const bounded = (...args) => spawnSync(process.execPath, [TIMEOUT, ...args], { encoding: 'utf8', timeout: 30_000 });
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Every program on PATH but the ones named, as on a Mac without coreutils. */
function pathWithout(names, dir) {
  const seen = new Set(names);
  for (const from of String(process.env.PATH).split(path.delimiter)) {
    let entries = [];
    try {
      entries = fs.readdirSync(from);
    } catch {
      continue;
    }
    for (const name of entries.filter((n) => !seen.has(n))) {
      seen.add(name);
      fs.symlinkSync(path.join(from, name), path.join(dir, name));
    }
  }
  return dir;
}

// protects: GNU timeout's exits where the Mac has none: the command's own status, 124 at the limit, 125 and 127
test('#190 lib/timeout.mjs: the command\'s status, 124 at the limit, its own errors', () => {
  assert.equal(bounded('5', 'sh', '-c', 'exit 7').status, 7);
  const started = Date.now();
  assert.equal(bounded('0.5', 'sh', '-c', 'sleep 20').status, 124);
  assert.ok(Date.now() - started < 10_000, 'stopped at the limit');
  assert.equal(bounded('x', 'true').status, 125);
  assert.equal(bounded('5').status, 125);
  assert.equal(bounded('5', path.join(os.tmpdir(), 'no-such-command-190')).status, 127);
});

// protects: the TERM reaches the command's whole group, so a wait loop's sleep never outlives the gate
test('#190 lib/timeout.mjs: a grandchild is gone after the limit', async () => {
  const dir = tmpDir('timeout-190-');
  try {
    const pidFile = path.join(dir, 'pid');
    assert.equal(bounded('1', 'sh', '-c', `sleep 30 & echo $! > ${pidFile}; wait`).status, 124);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(alive(pid), false, `sleep ${pid} still runs`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: -k ends a command that ignores TERM
test('#190 lib/timeout.mjs: -k sends KILL to a command that ignores TERM', () => {
  const started = Date.now();
  const r = bounded('-k', '1', '1', 'sh', '-c', 'trap "" TERM; sleep 30');
  assert.equal(r.status, 124);
  assert.ok(Date.now() - started < 15_000, `ended after ${Date.now() - started} ms`);
});

function gateBox() {
  const dir = tmpDir('gate-190-');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  stub(bin, 'sysctl', 'case "$2" in hw.logicalcpu) echo 8 ;; vm.loadavg) [ -n "$STUB_LOADAVG" ] || exit 1; echo "$STUB_LOADAVG" ;; *) exit 1 ;; esac');
  const PATH = `${bin}:${pathWithout(['nproc', 'timeout', 'sysctl'], fs.mkdtempSync(path.join(dir, 'path-')))}`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_')));
  const runs = path.join(dir, 'runs.jsonl');
  const base = { ...env, PATH, GATE_NO_BOARD: '1', GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '50', GATE_LOADAVG_FILE: path.join(dir, 'no-loadavg'), GATE_RUNS_FILE: runs };
  const gate = (extra = {}) => spawnSync('bash', [GATE, '--check'], { env: { ...base, ...extra }, encoding: 'utf8', timeout: 120_000 });
  return { gate, runs, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const lastLine = (r) => r.stdout.trim().split('\n').at(-1);

// protects: with no nproc, /proc/loadavg or timeout the gate still reads the load and gives its line
test('#190 gate.sh --check reads the cores and the load from sysctl, and its row goes through lib/timeout.mjs', () => {
  const b = gateBox();
  try {
    const r = b.gate({ STUB_LOADAVG: '{ 1.50 1.20 1.00 }' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(lastLine(r), 'GATE: GO');
    assert.match(r.stdout, /^load 1\.50 1\.20 1\.00 .*\/ 8 cores;/m);
    assert.equal(JSON.parse(fs.readFileSync(b.runs, 'utf8').trim().split('\n').at(-1)).verdict, 'GO', 'the row was written, with no timeout on PATH');
  } finally {
    b.done();
  }
});

// protects: no load source is a STOP line and exit 3, never a gate that dies with no line
test('#190 gate.sh --check with no load source says STOP', () => {
  const b = gateBox();
  try {
    const r = b.gate();
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.match(lastLine(r), /^GATE: STOP \(load unreadable \(no \S+no-loadavg, and sysctl vm\.loadavg gave nothing\)\)$/);
    assert.equal(JSON.parse(fs.readFileSync(b.runs, 'utf8').trim().split('\n').at(-1)).stop_check, 'load', "#956: the STOP's check, one word");
  } finally {
    b.done();
  }
});

// protects: BSD ps has no etimes; its etime is read in both of its forms
test('#190 the etime parser', () => {
  assert.deepEqual(['05:07', '1:02:03', '2-01:00:00', '00:00'].map(etimeSeconds), [307, 3723, 176_400, 0]);
  for (const bad of ['', '90000', '1:2:3:4', 'a:00', '1-05:07']) assert.equal(etimeSeconds(bad), null, bad);
});

// What macOS's `ps -A -o pid=,ppid=,etime=,args=` prints under a conductor's pane (pid 4242), a wait loop in it.
const BSD_PS = [
  '    1     0 5-03:12:44 /sbin/launchd',
  '  612     1   02:30:00 /Applications/iTerm.app/Contents/MacOS/iTerm2',
  ' 4242   612   01:10:05 /Users/x/.local/bin/claude --model claude-sonnet-5-5',
  ` 4400  4242      27:00 /bin/bash -c -l source /Users/x/.claude/shell-snapshots/snapshot-bash.sh && eval 'until ! pgrep -f "ci/cloud-sweep.sh" >/dev/null; do sleep 20; done' < /dev/null`,
  ' 4401  4400      00:05 sleep 20',
].join('\n');

// protects: the wait-loop notice and the doorbell lookup on a Mac
test('#190 walkPanes finds the loop in a recorded BSD ps output', () => {
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    return cmd === 'PS' ? { status: 0, stdout: `${BSD_PS}\n` } : { status: 0, stdout: '4242\n' };
  };
  assert.deepEqual(loopsOf({ tmux: 'TMUX', ps: 'PS', deployment: null }, run, 708), [{ pid: 4400, seconds: 1620, selfMatching: true }]);
  assert.ok(calls.includes('PS -A -o pid=,ppid=,etime=,args='), calls.join('\n'));
});

function packBox() {
  const dir = tmpDir('pack-190-');
  const repo = path.join(dir, 'repo');
  const extra = path.join(dir, 'extra');
  const tmp = path.join(dir, 'tmp');
  for (const file of ['ci/lib.sh', 'cloud-reviewer/lib/scrub.mjs', 'lib/env-names.mjs', 'lib/gcloud.mjs', 'lib/pin.mjs', 'lib/release.mjs', 'lib/settings.mjs', 'lib/system-root.mjs']) {
    fs.mkdirSync(path.join(repo, path.dirname(file)), { recursive: true });
    fs.copyFileSync(path.join(RT, file), path.join(repo, file));
  }
  const write = (root, file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  write(repo, 'a.txt', 'a\n');
  write(repo, 'dir/b.txt', 'b\n');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['add', '-A'], { cwd: repo });
  write(repo, 'untracked.txt', 'u\n');
  write(extra, 'ci/flag-context.json', '{"extra":1}\n');
  write(extra, 'top.json', '{}\n');
  fs.mkdirSync(tmp);
  const pack = () => spawnSync('bash', ['-c', '. ci/lib.sh; pack_source "$1" "$2"', '_', tmp, extra], { cwd: repo, encoding: 'utf8' });
  const listed = () => execFileSync('tar', ['-tzf', path.join(tmp, 'source.tgz')], { encoding: 'utf8' }).split('\n').filter(Boolean).sort();
  return { dir, repo, tmp, pack, listed, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const PACKED = ['a.txt', 'ci/flag-context.json', 'ci/lib.sh', 'cloud-reviewer/lib/scrub.mjs', 'dir/b.txt', 'lib/env-names.mjs', 'lib/gcloud.mjs', 'lib/pin.mjs', 'lib/release.mjs', 'lib/settings.mjs', 'lib/system-root.mjs', 'top.json', 'untracked.txt'];

// protects: the cloud upload's file list, with find -print0 and the archive built in three steps
test('#190 pack_source: the same file list, the extra files at their paths, no ._ entry', () => {
  const b = packBox();
  try {
    const r = b.pack();
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(b.listed(), PACKED);
    assert.equal(execFileSync('tar', ['-xzOf', path.join(b.tmp, 'source.tgz'), 'ci/flag-context.json'], { encoding: 'utf8' }), '{"extra":1}\n');
    assert.equal(fs.existsSync(path.join(b.tmp, 'source.tar')), false, 'the plain archive is not left behind');
  } finally {
    b.done();
  }
});

const epochOf = (env = process.env, shell = 'bash') => {
  const line = fs.readFileSync(path.join(RT, 'train/watch/train-watch'), 'utf8').split('\n').find((l) => l.startsWith('epoch_of() {'));
  assert.ok(line, 'train-watch has a one-line epoch_of()');
  return (at) => spawnSync(shell, ['-c', `${line}\nepoch_of "$1"`, '_', at], { env, encoding: 'utf8' });
};
const AT = '2026-10-09T18:24:00Z';

// protects: train-watch's times where date has no -d
test('#190 epoch_of gives the epoch when date refuses -d', () => {
  const dir = tmpDir('date-190-');
  try {
    const date = execFileSync('sh', ['-c', 'command -v date'], { encoding: 'utf8' }).trim();
    stub(dir, 'date', `for a in "$@"; do [ "$a" = -d ] && exit 1; done\nexec ${date} "$@"`);
    const epoch = epochOf({ ...process.env, PATH: `${dir}:${process.env.PATH}` });
    assert.equal(epoch(AT).stdout.trim(), String(Date.parse(AT) / 1000));
    assert.equal(epoch('2026-10-09T18:24:00.250Z').stdout.trim(), String(Date.parse(AT) / 1000));
    const bad = epoch('garbage');
    assert.notEqual(bad.status, 0);
    assert.equal(bad.stdout, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a restart told from a sleep on a Mac, by its boot session
test("#190 the boot id falls back to sysctl's kern.bootsessionuuid", () => {
  const dir = tmpDir('boot-190-');
  try {
    stub(dir, 'sysctl', '[ "$2" = kern.bootsessionuuid ] && echo 5F0C2B1A-0000-4000-8000-000000000190');
    const file = path.join(dir, 'no-boot-id');
    assert.equal(bootIdOf({ file, sysctl: path.join(dir, 'sysctl') }), '5F0C2B1A-0000-4000-8000-000000000190');
    assert.equal(bootIdOf({ file, sysctl: path.join(dir, 'no-sysctl') }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the gate on macOS's own bash 3.2 and BSD tools
test('#190 darwin: gate.sh --check under /bin/bash prints a GATE line', darwin, () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_')));
  const r = spawnSync('/bin/bash', [GATE, '--check'], { env: { ...env, GATE_NO_BOARD: '1', GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '50', GATE_RUNS_FILE: path.join(os.tmpdir(), `gate-190-${process.pid}.jsonl`) }, encoding: 'utf8', timeout: 120_000 });
  assert.match(r.stdout, /^load [0-9.]+ [0-9.]+ [0-9.]+ \/ \d+ cores;/m, r.stdout + r.stderr);
  assert.match(lastLine(r), /^GATE: (GO|WAIT|STOP)\b/);
});

// protects: the BSD date branch itself, with no node on PATH to fall back on
test('#190 darwin: epoch_of with the real BSD date', darwin, () => {
  assert.equal(epochOf({ PATH: '/bin:/usr/bin' }, '/bin/bash')(AT).stdout.trim(), String(Date.parse(AT) / 1000));
});

// protects: BSD ps's real output reads as rows
test('#190 darwin: the ps call parses', darwin, () => {
  const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,etime=,args='], { encoding: 'utf8' });
  const rows = psRows(out);
  assert.equal(rows.length, out.split('\n').filter((l) => l.trim()).length);
  assert.ok(rows.some((p) => p.pid === process.pid));
});

// protects: a file with extended attributes adds no ._ entry the cloud run would collect
test("#190 darwin: pack_source's archive has no ._ entry", darwin, () => {
  const b = packBox();
  try {
    execFileSync('xattr', ['-w', 'com.example.rt190', 'x', path.join(b.repo, 'a.txt')]);
    assert.equal(b.pack().status, 0);
    assert.deepEqual(b.listed(), PACKED);
  } finally {
    b.done();
  }
});
