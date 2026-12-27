// Imported first: the made-up names and this file's own HOME, before the code it tests.
import '../../lib/test-names.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

import { systemRoot } from '../../lib/system-root.mjs';
import { append, trainStateRow } from '../../quality/journal.mjs';
import { profileFile } from '../../train/say.mjs';

const ROOT = systemRoot();
const DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2103-')));
const HOME = path.join(DIR, 'home');
const STATE = path.join(HOME, '.rational-trains');
const BOX = path.join(DIR, 'inbox');
const OP = 'op-2103abcd';
const TRAIN = 7201;
for (const dir of [STATE, BOX]) fs.mkdirSync(dir, { recursive: true });
Object.assign(process.env, { HOME, DISPATCH_STATE_DIR: STATE, RT_GCP_PROJECT: 'none', RT_TODO_LIST: '', NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT ?? 'child', PATH: `${path.join(ROOT, 'ci', 'test', 'fixtures', 'no-gh')}${path.delimiter}${process.env.PATH}` });
delete process.env.RT_QUALITY_OFF;
delete process.env.RT_INBOX;
fs.writeFileSync(profileFile(HOME), `${JSON.stringify({ id: OP })}\n`);

/** @param {string} name @param {string} [primary] a linked worktree of this checkout when named */
function checkout(name, primary) {
  const dir = path.join(DIR, name);
  fs.mkdirSync(dir, { recursive: true });
  if (!primary) {
    fs.mkdirSync(path.join(dir, '.git'));
    return dir;
  }
  const git = path.join(primary, '.git', 'worktrees', name);
  fs.mkdirSync(git, { recursive: true });
  fs.writeFileSync(path.join(git, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(dir, '.git'), `gitdir: ${git}\n`);
  return dir;
}

/** The plugin's server in its cache with the lib it reads a worktree's primary checkout through: an answer that reads a snapshot comes from a product's copy. */
function pluginServer() {
  const cache = path.join(DIR, 'plugin');
  fs.mkdirSync(path.join(cache, 'train', 'status'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'lib'), path.join(cache, 'lib'), { recursive: true });
  for (const file of ['mcp-server.mjs', 'copy-place.mjs']) fs.copyFileSync(path.join(ROOT, 'train', 'status', file), path.join(cache, 'train', 'status', file));
  return path.join(cache, 'train', 'status', 'mcp-server.mjs');
}

const PRIMARY = checkout('primary');
const WORKTREE = checkout('worktree', PRIMARY);
let SERVER = '';
const files = () => fs.readdirSync(BOX).filter((n) => n.endsWith('.json')).sort();

before(async () => {
  await append('trains', [trainStateRow({ train: TRAIN, state: 'running', source: 'test' })], { token: 'sqlite' });
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(PRIMARY, 'rational-trains', part), { recursive: true });
  fs.writeFileSync(path.join(PRIMARY, 'rational-trains.env'), `RT_INBOX=folder:${BOX}\n`);
  fs.writeFileSync(path.join(STATE, 'snapshot.json'), JSON.stringify({ schema: 2, at: new Date().toISOString(), by: 'reader', status: { trains: [{ train: TRAIN, state: 'running' }], waiting: [], sources: null } }));
  SERVER = pluginServer();
});

after(() => fs.rmSync(DIR, { recursive: true, force: true }));

/** @param {string} product @param {(params: any) => any} [answer] */
async function connect(product, answer) {
  const client = new Client({ name: 'status-2103-test', version: '1.0.0' }, { capabilities: answer ? { elicitation: { form: {} } } : {} });
  if (answer) client.setRequestHandler('elicitation/create', async (request) => answer(request.params));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER, '--product', product], env: /** @type {Record<string, string>} */ ({ ...process.env }), cwd: os.tmpdir(), stderr: 'ignore' }));
  return client;
}

const textOf = (/** @type {any} */ result) => result.content?.[0]?.text ?? '';
const SERVED = () => `${PRIMARY} (this worktree, ${WORKTREE}, holds no copy)`;

// protects: [2093-ffe05f] every status tool, say_to_conductor among them, refusing in a worktree whose primary checkout holds the copy
test("[2093-ffe05f] a linked worktree with no copy answers status and say_to_conductor's preview from its primary checkout's deployment, naming the primary checkout", { timeout: 120_000 }, async () => {
  const client = await connect(WORKTREE);
  try {
    const status = /** @type {any} */ (await client.callTool({ name: 'status', arguments: {} }));
    assert.equal(status.isError, undefined, textOf(status));
    assert.deepEqual([status.structuredContent.served_from, status.structuredContent.snapshot.file, status.structuredContent.status.trains.map((/** @type {any} */ t) => t.train)], [SERVED(), path.join(STATE, 'snapshot.json'), [TRAIN]]);
    const preview = /** @type {any} */ (await client.callTool({ name: 'say_to_conductor', arguments: { train: TRAIN, text: 'From the worktree.' } }));
    assert.equal(preview.isError, undefined, textOf(preview));
    assert.deepEqual([preview.structuredContent.sent, preview.structuredContent.preview.train, preview.structuredContent.served_from], [false, TRAIN, SERVED()]);
  } finally {
    await client.close();
  }
});

// protects: [2093-cb0757] a message from a worktree going to an inbox other than the deployment's
test("[2093-cb0757] a confirmed say_to_conductor from that worktree writes to the inbox say.mjs in the primary checkout writes to", { timeout: 120_000 }, async () => {
  const client = await connect(WORKTREE, () => ({ action: 'accept', content: { send: true } }));
  const was = files();
  try {
    const text = 'Hold the release (worktree).';
    const preview = /** @type {any} */ (await client.callTool({ name: 'say_to_conductor', arguments: { train: TRAIN, text } }));
    const sent = /** @type {any} */ (await client.callTool({ name: 'say_to_conductor', arguments: { train: TRAIN, text, code: preview.structuredContent.code } }));
    assert.equal(sent.isError, undefined, textOf(sent));
    assert.equal(sent.structuredContent.sent, true);
  } finally {
    await client.close();
  }
  const fromWorktree = files().filter((n) => !was.includes(n));
  assert.equal(fromWorktree.length, 1, 'one message in the folder the primary checkout names');
  const before2 = files();
  await new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(PRIMARY, 'rational-trains', 'train', 'say.mjs'), '--train', String(TRAIN), 'Hold the release (primary).'], { cwd: PRIMARY, env: process.env }, (error, stdout, stderr) => (error ? reject(new Error(`${error.message}\n${stdout}\n${stderr}`)) : resolve(stdout)));
  });
  assert.equal(files().filter((n) => !before2.includes(n)).length, 1, 'say.mjs in the primary checkout writes to the same folder');
});

// protects: [2093-550c39] a refusal that names only the worktree, or sends a worktree to rt-setup without the way a message still goes
test('[2093-550c39] with no copy in the worktree nor its primary checkout, the refusal names both and the say.mjs command; a folder that is no worktree refuses as before', { timeout: 120_000 }, async () => {
  const bare = checkout('bare-primary');
  const linked = checkout('bare-worktree', bare);
  const plain = checkout('plain');
  for (const [product, said] of /** @type {const} */ ([
    [linked, `neither ${linked} nor its primary checkout ${bare} holds a copy of Rational Trains (rational-trains/train/status/mcp-server.mjs): /rational-trains:rt-setup lays it; from a checkout that has one, \`node rational-trains/train/say.mjs --train <N> "<text>"\` sends a message`],
    [plain, `${plain} holds no copy of Rational Trains yet (rational-trains/train/status/mcp-server.mjs): /rational-trains:rt-setup lays it, and this server reads it at the next call, no restart needed`],
  ])) {
    const client = await connect(product);
    try {
      const answer = /** @type {any} */ (await client.callTool({ name: 'status', arguments: {} }));
      assert.deepEqual([answer.isError, textOf(answer)], [true, said]);
      if (product !== linked) continue;
      for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(bare, 'rational-trains', part), { recursive: true });
      const late = /** @type {any} */ (await client.callTool({ name: 'status', arguments: {} }));
      assert.equal(late.isError, undefined, `a copy laid in the primary checkout after the launch serves the next call (#1853): ${textOf(late)}`);
      assert.equal(late.structuredContent.served_from, `${bare} (this worktree, ${linked}, holds no copy)`);
    } finally {
      await client.close();
    }
  }
});
