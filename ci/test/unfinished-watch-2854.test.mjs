import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { running } from '../../lib/supervise.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { runNode } from './fixtures/product.mjs';

const TOOL = path.join(systemRoot(), 'ci/unfinished.mjs');
const LIMIT_MS = 120_000;

const tmp = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unfinished-watch-2854-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** A lane whose one file waits on a child for ever, sent `signals` once that child is `sleep 600`: between its fork and its exec it is still listed as the shell. */
async function stopped(t, dir, report, signals) {
  fs.writeFileSync(path.join(dir, 'a.test.mjs'), 'sleep 600 &\necho "child $!"\nwait\n');
  const watcher = spawn(process.execPath, [TOOL, '--watch', report, 'ci', 'sh', '-c', 'sh a.test.mjs; :'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  const bound = setTimeout(() => watcher.kill('SIGKILL'), LIMIT_MS);
  let [out, err, pid] = ['', '', 0];
  t.after(() => {
    if (pid && running(pid)) process.kill(pid, 'SIGKILL');
  });
  const signalled = () => {
    if (watcher.exitCode !== null || watcher.signalCode !== null) {
      if (running(pid)) process.kill(pid, 'SIGKILL');
    } else if (spawnSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8', timeout: LIMIT_MS }).stdout?.trim() === 'sleep 600') {
      for (const signal of signals) watcher.kill(signal);
    } else setTimeout(signalled, 20);
  };
  watcher.stderr.on('data', (data) => (err += data));
  watcher.stdout.on('data', (data) => {
    out += data;
    if (pid || !/child \d+\n/.test(out)) return;
    pid = Number(/child (\d+)/.exec(out)[1]);
    signalled();
  });
  const [status] = await once(watcher, 'close');
  clearTimeout(bound);
  return { status, err, pid };
}

// protects: a second TERM, which timeout always sends, cutting the stop short, and a report that names no child (process)
test('[2854-662d42] --watch writes the live processes down at the stop, ends them, and the report names them', async (t) => {
  const dir = tmp(t);
  const { status, err, pid } = await stopped(t, dir, dir, ['SIGTERM', 'SIGTERM']);
  assert.deepEqual([status, err, running(pid)], [124, '', false]);

  fs.writeFileSync(path.join(dir, 'stopped.tsv'), 'ci\tci lane\t2760\t124\n');
  fs.writeFileSync(path.join(dir, 'ci-files.jsonl'), `${JSON.stringify({ path: 'a.test.mjs', started: true })}\n`);
  fs.writeFileSync(path.join(dir, 'ci-given.txt'), 'a.test.mjs\n');
  const said = runNode([TOOL, dir, '--end', '2760', '--limit', '3000'], { cwd: dir });
  assert.equal(said.status, 0, said.stderr);
  assert.match(said.stdout, /^== STOPPED the ci lane at 2760 s, .*1 test file had not ended \(a\.test\.mjs\); 0 had not started\n== {3}live processes of a\.test\.mjs:\n/);
  assert.match(said.stdout, new RegExp(`\n== {5}pid ${pid}, parent \\d+, \\d+ s, state \\S+: sleep 600\n`));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'unfinished.json'), 'utf8')).stopped[0].files.unfinished, ['a.test.mjs']);
});

// protects: a list that cannot be written down leaving the lane running (process)
test('[2854-66740f] --watch ends the lane with the same exit where its processes cannot be written down', async (t) => {
  const dir = tmp(t);
  const { status, err, pid } = await stopped(t, dir, path.join(dir, 'no-folder'), ['SIGTERM']);
  assert.deepEqual([status, running(pid)], [124, false]);
  assert.match(err, /^unfinished: the ci lane's processes were not listed: ENOENT/);
});

// protects: a lane's own verdict changed by the watcher around it (process)
test('#2854 --watch passes on the exit of a lane that ends by itself, a signal and a command that is not there', (t) => {
  const dir = tmp(t);
  const lane = (...command) => runNode([TOOL, '--watch', dir, 'ci', ...command]);
  assert.equal(lane('sh', '-c', 'exit 0').status, 0);
  assert.equal(lane('sh', '-c', 'exit 7').status, 7);
  assert.equal(lane('sh', '-c', 'kill -KILL $$').status, 137);
  const missing = lane(path.join(dir, 'no-command'));
  assert.deepEqual([missing.status, /cannot run: .*ENOENT/.test(missing.stderr)], [127, true]);
  assert.deepEqual(fs.readdirSync(dir), []);
  for (const args of [['--watch', dir, 'ci'], [dir, '--end', '2760']]) assert.match(runNode([TOOL, ...args]).stderr, /Error: unfinished\.mjs /);
});
