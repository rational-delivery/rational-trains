import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigError, parseEnvFile } from '../../lib/config.mjs';
import { backfill } from '../../quality/backfill-human.mjs';
import { verifyPreview } from '../../train/preview-verify.mjs';
import { parseCars, unreadableCars } from '../../train/release-queue.mjs';
import { watch } from '../../train/watchdog.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const SYSTEM = systemRoot();
const OLD_GUARD = /import\.meta\.url\s*===\s*`file:\/\/\$\{process\.argv\[1\]\}`/;

/** A temp folder with a space in its name, a HOME beside it, and a cleanup. */
function spaced() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'silent-874-'));
  const folder = path.join(dir, 'a folder with spaces');
  const home = path.join(dir, 'home');
  fs.mkdirSync(folder);
  fs.mkdirSync(home);
  return { dir, folder, home, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const node = (script, args, home) => spawnSync(process.execPath, [script, ...args], { env: { ...process.env, HOME: home, RT_QUALITY_OFF: '1' }, encoding: 'utf8', timeout: 60_000 });

// protects: no script of the system keeps the guard that compares a URL with a path
function* scripts(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'test') yield* scripts(full);
    } else if (/\.(mjs|js|m?ts)$/.test(entry.name)) yield full;
  }
}
test('#874: no script under rational-trains/ compares import.meta.url with file://argv[1]', () => {
  const left = [...scripts(SYSTEM)].filter((f) => OLD_GUARD.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(SYSTEM, f));
  assert.deepEqual(left, [], 'use isMain(import.meta.url) from lib/main.mjs');
});

test('#874: tile-check.mjs and versions.mjs run when reached through a symlink in a folder with a space', () => {
  const w = spaced();
  try {
    const tile = path.join(w.folder, 'tile-check.mjs');
    fs.symlinkSync(path.join(SYSTEM, 'quality/tile-check.mjs'), tile);
    const help = node(tile, ['--help'], w.home);
    assert.match(help.stdout + help.stderr, /usage: node rational-trains\/quality\/tile-check\.mjs/);
    const versions = path.join(w.folder, 'versions.mjs');
    fs.symlinkSync(path.join(SYSTEM, 'train/versions.mjs'), versions);
    const next = node(versions, ['next', '--manual', '--from', '0.5.19.2'], w.home);
    assert.equal(next.status, 0, next.stderr);
    assert.match(next.stdout, /^0\.5\.19\.3\b/);
  } finally {
    w.done();
  }
});

test('#874: watchdog refuses a --stale-min that is not a number', () => {
  const w = spaced();
  try {
    // A 310-digit number is Infinity: no limit at all.
    for (const bad of ['abc', '0', '-5', '', '9'.repeat(310)]) {
      const r = node(path.join(SYSTEM, 'train/watchdog.mjs'), [`--stale-min=${bad}`, '--dry-run'], w.home);
      assert.equal(r.status, 64, `--stale-min ${JSON.stringify(bad)}: ${r.stderr}`);
      assert.match(r.stderr, /--stale-min takes a number of minutes above 0/);
    }
    const ok = node(path.join(SYSTEM, 'train/watchdog.mjs'), ['--stale-min', '30', '--dry-run'], w.home);
    assert.equal(ok.status, 0, ok.stderr);
    for (const bad of [NaN, '30', 0, Infinity]) assert.throws(() => watch({ dir: w.dir, staleMin: bad, dryRun: true }), (e) => e instanceof RangeError && e.message.endsWith(bad === '30' ? 'not "30"' : `not ${bad}`), String(bad));
    assert.deepEqual(watch({ dir: w.dir, staleMin: 30, dryRun: true }), []);
  } finally {
    w.done();
  }
});

test('#874: preview-verify and prod-verify refuse a --timeout that is not a number', async () => {
  const never = () => assert.fail('nothing is read with a timeout that is not a number');
  for (const bad of [NaN, 0, -1, Infinity]) await assert.rejects(verifyPreview({ branch: 'train/0.5.20', sha: 'a'.repeat(40), timeoutMs: bad, listImpl: never, servesImpl: never, sleep: never }), RangeError, String(bad));
  const w = spaced();
  try {
    const preview = node(path.join(SYSTEM, 'train/preview-verify.mjs'), ['--branch', 'train/0.5.20', '--sha', 'a'.repeat(40), '--timeout', 'abc'], w.home);
    assert.equal(preview.status, 2, preview.stderr);
    assert.match(preview.stderr, /^usage: preview-verify\.mjs/);
    // A 310-digit timeout is Infinity, a wait with no end; --pr 0 names no car.
    for (const args of [['--timeout', 'abc'], ['--timeout', '9'.repeat(310)], ['--pr', '0']]) {
      const prod = node(path.join(SYSTEM, 'quality/prod-verify.mjs'), ['--version', '0.5.20.0', ...args], w.home);
      assert.equal(prod.status, 2, `${args.join(' ')}: ${prod.stderr}`);
      assert.match(prod.stderr, /^usage: prod-verify\.mjs/);
      const preview = node(path.join(SYSTEM, 'train/preview-verify.mjs'), ['--branch', 'train/0.5.20', '--sha', 'a'.repeat(40), ...args], w.home);
      assert.equal(preview.status, 2, `${args.join(' ')}: ${preview.stderr}`);
    }
  } finally {
    w.done();
  }
});

test('#874: --allow-overlap with a word that is no car number is a usage error', () => {
  assert.deepEqual(unreadableCars('#711, 712'), []);
  assert.deepEqual(unreadableCars(''), []);
  assert.deepEqual(unreadableCars('abc'), ['abc']);
  assert.deepEqual(unreadableCars('711,x 0'), ['x', '0']);
  assert.deepEqual(parseCars('#711, 712 x'), [711, 712], 'parseCars itself stays lenient');
  const w = spaced();
  try {
    const touches = node(path.join(SYSTEM, 'train/touches.mjs'), ['--train', '884', '--car', '874', '--allow-overlap', 'abc'], w.home);
    assert.equal(touches.status, 64, touches.stderr);
    assert.match(touches.stderr, /--allow-overlap takes car numbers, not "abc"/);
    const queue = node(path.join(SYSTEM, 'train/release-queue.mjs'), ['--pr', '5', '--allow-overlap', 'abc'], w.home);
    assert.equal(queue.status, 2, queue.stderr);
    assert.match(queue.stderr, /--allow-overlap takes car numbers, not "abc"/);
    const gate = spawnSync('bash', [path.join(SYSTEM, 'train/gate.sh'), '--train', '884', '--car', '874', '--allow-overlap', 'abc'], { env: { ...process.env, HOME: w.home }, encoding: 'utf8' });
    assert.equal(gate.status, 64, gate.stderr);
    assert.match(gate.stderr, /--allow-overlap takes car numbers, not: abc/);
  } finally {
    w.done();
  }
});

test('#874: gate.sh reads --lanes-running 08 as eight lanes', () => {
  const w = spaced();
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_')));
    const r = spawnSync('bash', [path.join(SYSTEM, 'train/gate.sh'), '--check', '--lanes-running', '08'], { env: { ...env, HOME: w.home, GATE_NO_BOARD: '1', GATE_LEFT_PCT: '45', GATE_WEEKLY_LEFT_PCT: '50', GATE_LOADAVG: '0.5 0.5 0.5', GATE_RUNS_FILE: path.join(w.dir, 'runs.jsonl') }, encoding: 'utf8' });
    assert.doesNotMatch(r.stderr, /value too great for base|unbound variable/, r.stderr);
    assert.equal(r.stdout.trim().split('\n').at(-1), 'GATE: WAIT (<50% of the 5-hour window left, with 8 lane(s) running)', r.stdout + r.stderr);
    assert.equal(r.status, 2);
  } finally {
    w.done();
  }
});

test('#874: backfill-human refuses a --pr that is no PR number before any query', async () => {
  const queries = [];
  const queryImpl = async (sql) => (queries.push(sql), []);
  await assert.rejects(backfill({ prs: ['abc'], token: 't', queryImpl, log: () => {} }), /--pr takes PR numbers, not "abc"/);
  await assert.rejects(backfill({ prs: ['12', '1.5'], token: 't', queryImpl, log: () => {} }), /not "1\.5"/);
  assert.deepEqual(queries, []);
  await backfill({ prs: ['12'], token: 't', queryImpl, log: () => {} });
  assert.match(queries[0], /WHERE pr IN \(12\)/);
});

test('#874: parseEnvFile takes the quotes off a quoted value with a comment after it', () => {
  assert.deepEqual(parseEnvFile('RT_A="v" # a note\nRT_B=\'w\'   # another\nRT_C="x # not a note"\nRT_D="y"\nRT_E="it\'s"\n'), { RT_A: 'v', RT_B: 'w', RT_C: 'x # not a note', RT_D: 'y', RT_E: "it's" });
  for (const line of ['RT_A="val\\" # note"', 'RT_A="a"b"', 'RT_A="open', "RT_A='a' extra"]) {
    assert.throws(() => parseEnvFile(`${line}\n`, '/x/rational-trains.env'), (e) => e instanceof ConfigError && /\/x\/rational-trains\.env, line 1: a quoted value must close its quote once/.test(e.message), line);
  }
});
