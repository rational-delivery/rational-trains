// Imported first: the made-up names and this file's own HOME, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

import { systemRoot } from '../../lib/system-root.mjs';

const ROOT = systemRoot();
const AT = '2026-11-29T13:23:00.000Z';
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `status-1853-${name}-`));
const call = (/** @type {number} */ id, /** @type {string} */ name) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } });

/** The plugin's server alone in its cache: an answer that reads a snapshot can only come from the product's copy. */
function pluginCache() {
  const cache = tmp('plugin');
  fs.mkdirSync(path.join(cache, 'train', 'status'), { recursive: true });
  const server = path.join(cache, 'train', 'status', 'mcp-server.mjs');
  for (const file of ['mcp-server.mjs', 'copy-place.mjs']) fs.copyFileSync(path.join(ROOT, 'train', 'status', file), path.join(cache, 'train', 'status', file));
  return { cache, server };
}

/** @param {string} dir */
function layCopy(dir) {
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
  return snapshotIn();
}

/** @param {string[]} [deployment] @param {number[]} [trains] */
function snapshotIn(deployment = [], trains = []) {
  const state = path.join(/** @type {string} */ (process.env.HOME), '.rational-trains', ...deployment);
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'snapshot.json'), JSON.stringify({ schema: 2, at: AT, by: 'reader', status: { trains: trains.map((train) => ({ train })), waiting: [], sources: null } }));
  return path.join(state, 'snapshot.json');
}

/** @param {import('node:test').TestContext} t @param {string} server @param {string} product @param {string} cwd */
function serve(t, server, product, cwd) {
  const child = spawn(process.execPath, [server, '--product', product], { env: { ...process.env, RT_GCP_PROJECT: 'none' }, cwd, stdio: ['pipe', 'pipe', 'ignore'] });
  /** @type {Map<number, (reply: any) => void>} */
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line);
    waiting.get(reply.id)?.(reply);
  });
  const ask = (/** @type {any} */ msg) =>
    new Promise((resolve) => {
      waiting.set(msg.id, resolve);
      child.stdin.write(`${JSON.stringify(msg)}\n`);
    });
  t.after(() => (child.exitCode === null ? new Promise((done) => { child.once('close', done); child.stdin.end(); }) : undefined));
  return ask;
}

const textOf = (/** @type {any} */ reply) => reply.result.content[0].text;

// protects: [1853-b19b83] the session rt-setup ran in, whose status server started before the copy, never reading it
test('[1853-b19b83] a status server launched with no product copy answers the next call from the copy once one is laid, with no restart', async (t) => {
  const { cache, server } = pluginCache();
  const product = tmp('product');
  fs.mkdirSync(path.join(product, '.git'));
  const ask = serve(t, server, product, cache);
  const before = /** @type {any} */ (await ask(call(1, 'status')));
  assert.equal(before.result.isError, true);
  const listed = /** @type {any} */ (await ask({ jsonrpc: '2.0', id: 2, method: 'tools/list' }));
  assert.ok(listed.result.tools.some((/** @type {any} */ t) => t.name === 'status'));

  const file = layCopy(product);
  const after = /** @type {any} */ (await ask(call(3, 'status')));
  assert.equal(after.result.isError, undefined, textOf(after));
  assert.equal(after.result.structuredContent.snapshot.file, file);
  assert.deepEqual(after.result.structuredContent.status.trains, []);
  const again = /** @type {any} */ (await ask(call(4, 'waiting')));
  assert.deepEqual(again.result.structuredContent.waiting, []);
});

// protects: the late copy's tools kept on the unnamed deployment's snapshot after the wizard names the deployment (#1853 C1)
test('#1853 a copy read before the wizard names the deployment reads the named deployment\'s snapshot at the call after', async (t) => {
  const { cache, server } = pluginCache();
  const product = tmp('named-late');
  fs.mkdirSync(path.join(product, '.git'));
  const ask = serve(t, server, product, cache);
  assert.match(textOf(await ask(call(1, 'status'))), /holds no copy of Rational Trains yet/);
  const unnamed = layCopy(product);
  const before = /** @type {any} */ (await ask(call(2, 'status')));
  assert.equal(before.result.structuredContent.snapshot.file, unnamed, textOf(before));

  const named = snapshotIn(['deployments', 'late-1853'], [7]);
  fs.writeFileSync(path.join(product, 'rational-trains.env'), 'RT_DEPLOYMENT=late-1853\n');
  const after = /** @type {any} */ (await ask(call(3, 'status')));
  assert.equal(after.result.structuredContent.snapshot.file, named, textOf(after));
  assert.deepEqual(after.result.structuredContent.status.trains, [{ train: 7 }]);
});

// protects: [1853-12d77c] a refusal that sends someone whose copy is already there to install or update it
test('[1853-12d77c] while the product has no copy, the refusal says none is there yet and that the next call reads it, never "install or update"', async (t) => {
  const { cache, server } = pluginCache();
  const product = tmp('bare');
  fs.mkdirSync(path.join(product, '.git'));
  const ask = serve(t, server, product, cache);
  const text = textOf(await ask(call(1, 'status')));
  assert.match(text, /holds no copy of Rational Trains yet/);
  assert.match(text, /rt-setup lays it, and this server reads it at the next call/);
  assert.doesNotMatch(text, /install or update/);
});

// protects: [1853-f45c20] a person told to open a new session only after the proof train has arrived
test('[1853-f45c20] rt-setup says to open a new session in the folder right after bootstrap, in both copies of the skill', () => {
  for (const file of ['skills/rt-setup/SKILL.md', '.claude/skills/rt-setup/SKILL.md']) {
    const skill = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const bootstrap = skill.slice(skill.indexOf('0. **No system here yet**'), skill.indexOf('1. **Check the machine, then read.**'));
    assert.match(bootstrap, /\*\*Right after its run\*\* \(exit 0 or 3, #1853\).*open a new Claude Code session in this folder/, file);
    assert.ok(bootstrap.indexOf('Right after its run') < bootstrap.indexOf("Its `Next:` lines"), `${file}: said before the push and the merge`);
  }
});
