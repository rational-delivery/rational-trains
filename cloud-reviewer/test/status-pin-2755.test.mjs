// @ts-check
// Imported first: the made-up names and this file's own HOME, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

import { LAID_MANIFEST, sha256 } from '../../lib/laid.mjs';
import { PIN_FILE, pinText } from '../../lib/pin.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { copyIn } from '../../train/status/copy-place.mjs';

const ROOT = systemRoot();
const DIR = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2755-')));
after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const HOME = path.join(DIR, 'home');
const STATE = path.join(HOME, '.rational-trains');
const SERVER_REL = path.join('train', 'status', 'mcp-server.mjs');
const env = /** @type {Record<string, string>} */ ({ ...process.env, HOME, DISPATCH_STATE_DIR: STATE, RT_GCP_PROJECT: 'none' });

/** @param {string} file @param {string} text */
function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
put(path.join(STATE, 'snapshot.json'), JSON.stringify({ schema: 2, at: new Date().toISOString(), by: 'reader', status: { trains: [{ train: 7201 }], waiting: [], sources: null } }));

/** The plugin's server in its cache, never a product's. */
const SERVER = path.join(DIR, 'plugin', SERVER_REL);
fs.cpSync(path.join(ROOT, 'lib'), path.join(DIR, 'plugin', 'lib'), { recursive: true });
for (const file of ['mcp-server.mjs', 'copy-place.mjs']) put(path.join(path.dirname(SERVER), file), fs.readFileSync(path.join(ROOT, 'train', 'status', file), 'utf8'));

const MANIFEST = '{"version":"0.9.1","files":{}}\n';
const PIN = { release: '0.9.1', manifest: sha256(MANIFEST), source: 'example-owner/example-system' };

/** The system's files as `root`'s rational-trains/. @param {string} root */
function layFiles(root) {
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(root, 'rational-trains', part), { recursive: true });
}

/** A primary checkout whose committed copy would answer, and a linked worktree of it with `pin`. @param {string} name @param {string} pin */
function worktreeOf(name, pin) {
  const [primary, worktree] = [path.join(DIR, `${name}-primary`), path.join(DIR, `${name}-worktree`)];
  const own = path.join(primary, '.git', 'worktrees', name);
  put(path.join(own, 'commondir'), '../..\n');
  put(path.join(worktree, '.git'), `gitdir: ${own}\n`);
  layFiles(primary);
  put(path.join(worktree, PIN_FILE), pin);
  return worktree;
}

/** @param {string} product */
async function session(product) {
  const client = new Client({ name: 'status-2755-test', version: '1.0.0' }, { capabilities: {} });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER, '--product', product], env, cwd: os.tmpdir(), stderr: 'ignore' }));
  const status = async () => {
    const r = /** @type {any} */ (await client.callTool({ name: 'status', arguments: {} }));
    return { refused: r.isError ? String(r.content[0].text) : null, answer: r.structuredContent };
  };
  return { status, close: () => client.close() };
}

// protects: [2755-0a3604] a pinned worktree answered by its primary checkout's release, or by a folder that is another release (process)
test("a pinned worktree is served from its own laid release alone, and says rt lay until that is there", { timeout: 180_000 }, async () => {
  const worktree = worktreeOf('unlaid', pinText(PIN));
  const say = `${worktree} is pinned to release 0.9.1, which is not laid in its rational-trains/: run \`rt lay\` there, and this server reads it at the next call, no restart needed`;
  const s = await session(worktree);
  try {
    assert.equal((await s.status()).refused, say);
    layFiles(worktree);
    assert.equal((await s.status()).refused, say, 'a folder with no manifest is not known to be the release');
    put(path.join(worktree, LAID_MANIFEST), MANIFEST);
    const laid = await s.status();
    assert.equal(laid.refused, null);
    assert.deepEqual([laid.answer.status.trains.map((/** @type {any} */ t) => t.train), laid.answer.served_from], [[7201], undefined], 'its own, so no other checkout is named');
    const next = MANIFEST.replace('0.9.1', '0.9.2');
    put(path.join(worktree, PIN_FILE), pinText({ ...PIN, release: '0.9.2', manifest: sha256(next) }));
    assert.equal((await s.status()).refused, say.replace('0.9.1', '0.9.2'), 'the pin moved on, the folder did not');
    const server = path.join(worktree, 'rational-trains', SERVER_REL);
    const was = fs.readFileSync(server, 'utf8');
    put(server, "export const statusTools = async () => ({ list: [{ name: 'status', inputSchema: { type: 'object' } }], call: async () => ({ tools: '0.9.2' }) });\n");
    put(path.join(worktree, LAID_MANIFEST), next);
    assert.equal((await s.status()).answer?.tools, '0.9.2', "the next release's tools answer in the same session, its settings unchanged");
    put(server, was);
  } finally {
    await s.close();
  }
  put(path.join(worktree, PIN_FILE), pinText(PIN));
  put(path.join(worktree, LAID_MANIFEST), MANIFEST);
  const once = spawnSync(process.execPath, [SERVER, '--product', worktree, '--call', 'status'], { env, cwd: os.tmpdir(), encoding: 'utf8' });
  assert.equal(once.status, 0, once.stderr);
  assert.equal(JSON.parse(once.stdout).status.served_from, undefined);
});

// protects: an unread pin taken for none, so another checkout's release answers (process)
test('a pin that is not read serves nothing, and says why', { timeout: 60_000 }, () => {
  const worktree = worktreeOf('malformed', 'RT_PIN_RELEASE=latest\n');
  const r = spawnSync(process.execPath, [SERVER, '--product', worktree, '--call', 'status'], { env, cwd: os.tmpdir(), encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(JSON.parse(r.stdout).status.error, `the release ${worktree} is pinned to is not read (${PIN_FILE}, line 1: RT_PIN_RELEASE is not v<x.y.z> or v<x.y.z.w>): put that right and run \`rt lay\` there, and this server reads it at the next call, no restart needed`);
});

// protects: a checkout answered by another one's release where it names its own, or by none where another holds it (integration)
test('copyIn gives a pinned checkout its laid release or the reason, and any other its own copy, else its primary checkout\'s', async () => {
  const serve = (/** @type {string} */ root) => (put(path.join(root, 'rational-trains', SERVER_REL), ''), path.join(root, 'rational-trains', SERVER_REL));
  /** A primary checkout and a linked worktree of it, neither holding the system. @param {string} name */
  const pair = (name) => {
    const [primary, worktree] = ['main', 'linked'].map((which) => path.join(DIR, `in-${name}-${which}`));
    put(path.join(primary, '.git', 'worktrees', name, 'commondir'), '../..\n');
    put(path.join(worktree, '.git'), `gitdir: ${path.join(primary, '.git', 'worktrees', name)}\n`);
    return { primary, worktree };
  };
  const unlaid = (/** @type {string} */ root) => `${root} is pinned to release 0.9.1, which is not laid in its rational-trains/: run \`rt lay\` there, and this server reads it at the next call, no restart needed`;

  const own = pair('own');
  serve(own.primary);
  put(path.join(own.worktree, PIN_FILE), pinText(PIN));
  assert.deepEqual(await copyIn(own.worktree), { copy: null, from: own.worktree, why: unlaid(own.worktree) });
  put(path.join(own.worktree, LAID_MANIFEST), MANIFEST);
  assert.equal((await copyIn(own.worktree)).why, unlaid(own.worktree), 'its manifest is there, its server is not');
  const copy = serve(own.worktree);
  assert.deepEqual(await copyIn(own.worktree), { copy, from: own.worktree, why: '', laid: PIN.manifest });
  put(path.join(own.worktree, LAID_MANIFEST), MANIFEST.replace('0.9.1', '0.9.0'));
  assert.equal((await copyIn(own.worktree)).why, unlaid(own.worktree), 'another release is laid');
  put(path.join(own.worktree, PIN_FILE), 'mine\n');
  const unread = await copyIn(own.worktree);
  assert.equal(unread.copy, null);
  assert.match(unread.why, /is pinned to is not read \(rational-trains\.pin, line 1: not a KEY=value line\): put that right/);

  const theirs = pair('theirs');
  assert.match((await copyIn(theirs.worktree)).why, /^neither \S+-linked nor its primary checkout \S+-main holds a copy/);
  put(path.join(theirs.primary, PIN_FILE), pinText(PIN));
  assert.deepEqual(await copyIn(theirs.worktree), { copy: null, from: theirs.worktree, why: unlaid(theirs.primary), laid: undefined });
  put(path.join(theirs.primary, LAID_MANIFEST), MANIFEST);
  const laid = serve(theirs.primary);
  assert.deepEqual([(await copyIn(theirs.worktree)).copy, (await copyIn(theirs.worktree)).from], [laid, theirs.primary]);

  // The system's own checkout runs its own tree, whatever a pin there says.
  const system = path.join(DIR, 'in-system');
  put(path.join(system, 'lib', 'system-root.mjs'), '');
  put(path.join(system, SERVER_REL), '');
  put(path.join(system, PIN_FILE), pinText(PIN));
  assert.equal((await copyIn(system)).copy, path.join(system, SERVER_REL));
});
