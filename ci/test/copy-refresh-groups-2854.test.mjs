import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { running } from '../../lib/supervise.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const quote = (s) => `'${s.replaceAll("'", "'\\''")}'`;
const kill = (pid) => {
  try { process.kill(pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
};
const readReady = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};

const ACTOR = `import { spawn } from 'node:child_process';
import fs from 'node:fs';
if (process.argv[2] === 'helper') {
  process.on('SIGTERM', () => {});
  console.log('2854 helper output before the timeout');
  fs.writeFileSync(process.env.READY_2854 + '.next', JSON.stringify({ git: Number(process.env.GIT_PID_2854), helper: process.pid }));
  fs.renameSync(process.env.READY_2854 + '.next', process.env.READY_2854);
  setInterval(() => {}, 60000);
} else if (process.argv.includes('fetch')) {
  process.on('SIGTERM', () => {
    if (process.env.PARENT_2854 === 'exits') process.exit(0);
  });
  console.error('2854 fetch output before the timeout');
  spawn(process.execPath, [import.meta.filename, 'helper'], { stdio: 'inherit', env: { ...process.env, GIT_PID_2854: String(process.pid) } });
  setInterval(() => {}, 60000);
}
`;

async function stalledFetch(t, parent) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-fetch-groups-2854-'));
  const readyFile = path.join(dir, 'ready.json');
  const actor = path.join(dir, 'actor.mjs');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(actor, ACTOR);
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(actor)} "$@"\n`, { mode: 0o755 });
  const fetchModule = pathToFileURL(path.join(systemRoot(), 'ci/copy-refresh.mjs')).href;
  const entry = path.join(dir, 'fetch.mjs');
  fs.writeFileSync(entry, `import { fetchTag } from ${JSON.stringify(fetchModule)};
try {
  await fetchTag({ from: 'fixture://never-answers', tag: 'v0.2.0', dir: ${JSON.stringify(dir)}, timeout: 10000 });
  process.send({ error: null });
} catch (error) {
  process.send({ error: error.message });
}
process.disconnect();
`);
  const child = spawn(process.execPath, [entry], {
    detached: true,
    env: { ...process.env, NODE_TEST_CONTEXT: 'child', PATH: `${bin}${path.delimiter}${process.env.PATH}`, READY_2854: readyFile, PARENT_2854: parent },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let output = '';
  let message;
  let actors;
  let rescued = false;
  child.stdout.on('data', (data) => output += data);
  child.stderr.on('data', (data) => output += data);
  child.on('message', (data) => message = data);
  const cleanup = () => {
    actors ??= readReady(readyFile);
    for (const pid of Object.values(actors ?? {})) kill(pid);
    try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    if (child.exitCode === null && child.signalCode === null) kill(child.pid);
  };
  t.after(() => {
    cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code));
  });
  const watchdog = setTimeout(() => { rescued = true; cleanup(); }, 60000);
  try {
    const status = await closed;
    actors = readReady(readyFile);
    assert.ok(actors?.helper && actors?.git, `the forced fetch reached its helper\n${output}`);
    assert.equal(rescued, false, `fetchTag did not return after its deadline; the external watchdog stopped its group\n${output}`);
    assert.equal(status, 0, output);
    assert.match(message?.error ?? '', /git[\s\S]*fetch[\s\S]*(?:within|timeout|timed out|deadline|limit)/i, `the failure names the fetch and its deadline: ${JSON.stringify(message)}\n${output}`);
    const alive = Object.entries(actors).filter(([, pid]) => running(pid));
    assert.deepEqual(alive, [], `fetchTag reported its timeout while its processes were still alive: ${JSON.stringify(alive)}`);
  } finally {
    clearTimeout(watchdog);
  }
}

// protects: [2854-1064dc] a timed-out fetch leaving helpers alive or retaining their output pipes (process)
for (const parent of ['resists', 'exits']) {
  test(`[2854-1064dc] fetch timeout stops a TERM-resistant helper when its parent ${parent === 'exits' ? 'exits on' : 'resists'} TERM`, async (t) => {
    await stalledFetch(t, parent);
  });
}
