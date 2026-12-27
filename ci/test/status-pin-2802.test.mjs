// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';

import { lay } from '../../lib/lay.mjs';
import { releasesDir, systemRoot } from '../../lib/system-root.mjs';
import { main as serve } from '../../train/status/mcp-server.mjs';
import { installRelease, pinned, putAll } from './fixtures/laid-release.mjs';

const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function serverFiles() {
  const files = {};
  const collect = (rel) => {
    for (const entry of fs.readdirSync(path.join(systemRoot(), rel), { withFileTypes: true })) {
      const next = path.posix.join(rel, entry.name);
      if (entry.isDirectory() && !['test', 'fixtures', 'node_modules'].includes(entry.name)) collect(next);
      else if (entry.isFile() && entry.name.endsWith('.mjs')) files[next] = fs.readFileSync(path.join(systemRoot(), next), 'utf8');
    }
  };
  for (const rel of ['lib', 'train', 'quality', 'cloud-reviewer/lib']) collect(rel);
  for (const rel of ['VERSION', 'settings.defaults.conf']) files[rel] = fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
  return files;
}

async function world(t) {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'status-pin-2802-')));
  const home = os.homedir();
  let close = async () => {};
  t.after(async () => {
    await close();
    fs.rmSync(top, { recursive: true, force: true });
    fs.rmSync(path.join(home, '.rational-trains/snapshot.json'), { force: true });
    fs.rmSync(path.join(releasesDir(home), '0.9.1'), { recursive: true, force: true });
  });
  const primary = path.join(top, 'primary');
  const worktree = path.join(top, 'worktree');
  putAll(primary, { 'app.mjs': 'export {};\n', '.gitignore': '/rational-trains/\n' });
  git(primary, 'init', '-q', '-b', 'main');
  git(primary, 'add', '.');
  git(primary, 'commit', '-qm', 'the product before setup');
  git(primary, 'worktree', 'add', '-q', '-b', 'session', worktree);
  const files = serverFiles();
  putAll(path.join(primary, 'rational-trains'), files);
  putAll(home, { '.rational-trains/snapshot.json': JSON.stringify({ schema: 2, at: '2026-12-27T09:00:00Z', by: 'test', status: { trains: [{ train: 7 }], waiting: [], sources: null } }) });
  const env = { ...process.env, HOME: home, RT_TEST_REAL_HOME: home, RT_PRODUCT_ROOT: worktree, RT_GCP_PROJECT: 'none' };
  delete env.RT_DEPLOYMENT;
  const input = new PassThrough();
  let rest = '';
  const output = new Writable({ write(chunk, _encoding, done) {
    const lines = (rest + chunk.toString()).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) if (line) output.emit('reply', JSON.parse(line));
    done();
  } });
  const warnings = [];
  const running = serve({ argv: ['--product', worktree], env, cwd: worktree, input, output, warn: (line) => warnings.push(line) });
  close = async () => {
    input.end();
    assert.equal(await running, 0, warnings.join('\n'));
  };
  let id = 0;
  const rpc = async (method, params) => {
    const reply = once(output, 'reply', { signal: t.signal });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })}\n`);
    return (await reply)[0];
  };
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  const status = () => rpc('tools/call', { name: 'status', arguments: {} });
  const first = await status();
  assert.equal(first.result.isError, undefined, JSON.stringify(first));
  assert.deepEqual(first.result.structuredContent.status.trains, [{ train: 7 }]);
  assert.ok(first.result.structuredContent.served_from.includes(primary), JSON.stringify(first));
  return { worktree, home, files, status };
}

// protects: a server handed to the primary forgetting the worktree whose release appears during the session (process)
for (const kind of ['pin', 'copy']) {
  test(`[2802-74aecf] a server handed to the primary serves its worktree's own ${kind} once added`, { timeout: 120_000 }, async (t) => {
    const w = await world(t);
    if (kind === 'pin') {
      const pin = installRelease(w.home, '0.9.1', { ...w.files, VERSION: '0.9.1\n' });
      putAll(w.worktree, pinned(pin));
      assert.equal(lay(w.worktree, pin, { home: w.home, fetch: false }).state, 'laid');
    } else {
      putAll(path.join(w.worktree, 'rational-trains'), { ...w.files, VERSION: '0.9.1\n' });
    }
    const reply = await w.status();
    assert.equal(reply.result.isError, undefined, JSON.stringify(reply));
    const answer = reply.result.structuredContent;
    assert.deepEqual(answer.status.trains, [{ train: 7 }]);
    assert.equal(answer.snapshot.writer.reader, '0.9.1', JSON.stringify(answer));
    assert.equal(answer.served_from, undefined, 'the answer now comes from the worktree itself');
  });
}

test('[2802-74aecf] a pin added to the worktree before its lay stops fallback to the primary', { timeout: 120_000 }, async (t) => {
  const w = await world(t);
  const pin = installRelease(w.home, '0.9.1', w.files);
  putAll(w.worktree, pinned(pin));
  const reply = await w.status();
  assert.equal(reply.result.isError, true, JSON.stringify(reply));
  assert.ok(reply.result.content[0].text.includes(w.worktree), JSON.stringify(reply));
  assert.match(reply.result.content[0].text, /rt lay/);
});
