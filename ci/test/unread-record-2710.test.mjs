import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { stateRoot } from '../../lib/files.mjs';
import { stateDbFile } from '../../lib/state-db.mjs';
import { pollUntil } from '../../lib/supervise.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from './fixtures/product.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unread-record-2710-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-C', cwd, ...args], { stdio: 'pipe' });
const NOT_READ = /the upgrade's record is not read/;
const REASON = /unable to open database file/;

/** A product that serves its own page, on a machine whose state.db is a folder, which no SQLite opens. */
function machine() {
  const [product, home] = ['product', 'home'].map((n) => path.join(dir, n));
  copySystem(path.join(product, 'rational-trains'), { tests: false });
  git(dir, 'init', '-q', '-b', 'main', product);
  git(product, 'add', '-A');
  git(product, 'commit', '-qm', 'one');
  fs.mkdirSync(stateDbFile(home), { recursive: true });
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  for (const tool of ['crontab', 'systemctl', 'launchctl', 'systemd-run']) fs.writeFileSync(path.join(bin, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(stateRoot(home), 'snapshot.json'), '{}');
  fs.utimesSync(path.join(stateRoot(home), 'snapshot.json'), new Date('2100-01-01'), new Date('2100-01-01'));
  const env = { ...process.env, HOME: home, XDG_CACHE_HOME: path.join(home, 'cache'), DISPATCH_CRONTAB: path.join(bin, 'crontab'), RT_TODO_LIST: '', PATH: [bin, path.join(systemRoot(), 'ci/test/fixtures/no-gh'), process.env.PATH].join(path.delimiter) };
  for (const name of ['RT_DEPLOYMENT', 'RT_PRODUCT_ROOT', 'DISPATCH_STATE_DIR']) delete env[name];
  return { product, env };
}

// protects: [2710-1dbed1] a state.db nobody can open ending the page's server at every read of the upgrade screen (process)
test("[2710-1dbed1] with a state.db that cannot be opened the upgrade screen's reads answer with the reason, a press starts nothing, and the server answers the next request", { timeout: 240_000 }, async (t) => {
  const { product, env } = machine();
  const child = spawn(process.execPath, [path.join(product, 'rational-trains/train/ops/server.mjs'), '--product', product, '--port', '0'], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    process.kill(-child.pid, 'SIGKILL');
    await once(child, 'exit');
  });
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += d));
  const at = await pollUntil(async () => /Factory Center on (http:\S+)/.exec(out)?.[1] ?? null, { timeoutMs: 60_000, everyMs: 50 });
  assert.ok(at.value, out);
  const ask = async (route, init) => {
    try {
      const r = await fetch(`${at.value}${route}`, { ...init, signal: AbortSignal.timeout(120_000) });
      return { status: r.status, text: await r.text() };
    } catch (error) {
      return assert.fail(`${route} got no answer (${error.cause?.code ?? error.message}); the server said:\n${out}`);
    }
  };
  const press = (body) => ask('upgrade', { method: 'POST', headers: { 'content-type': 'application/json', origin: new URL(at.value).origin }, body: JSON.stringify(body) });
  const screen = async () => {
    const { text } = await ask('upgrade.json');
    assert.match(text, NOT_READ);
    assert.match(text, REASON);
  };

  await screen();
  for (const body of [{ id: 'catch-up' }, { deployment: 'shop' }]) {
    const said = await press(body);
    assert.notEqual(said.status, 202, `${JSON.stringify(body)} started: ${said.text}`);
    assert.match(said.text, NOT_READ, JSON.stringify(body));
    assert.match(said.text, REASON, JSON.stringify(body));
  }
  await screen();
  assert.deepEqual([child.exitCode, child.signalCode], [null, null], out);
});
