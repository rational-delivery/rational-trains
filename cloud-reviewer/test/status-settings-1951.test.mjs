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
import { SETTINGS_MOVED } from '../../train/status/mcp-server.mjs';

const ROOT = systemRoot();
const SERVER = path.join('rational-trains', 'train', 'status', 'mcp-server.mjs');
const tmp = (/** @type {string} */ name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `status-1951-${name}-`)));
const call = (/** @type {number} */ id, /** @type {string} */ name) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } });
const textOf = (/** @type {any} */ reply) => String(reply.result?.content?.[0]?.text ?? reply.error?.message);

/** @param {string} dir */
function layCopy(dir) {
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
}

/** @param {string[]} [deployment] @param {number[]} [trains] */
function snapshot(deployment = [], trains = []) {
  const state = path.join(/** @type {string} */ (process.env.HOME), '.rational-trains', ...deployment);
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'snapshot.json'), JSON.stringify({ schema: 2, at: '2026-12-02T10:00:00.000Z', by: 'reader', status: { trains: trains.map((train) => ({ train })), waiting: [], sources: null } }));
}

/** The plugin's server alone in its cache, as in the 1853 test. */
function pluginServer() {
  const cache = tmp('plugin');
  fs.mkdirSync(path.join(cache, 'train', 'status'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'train', 'status', 'mcp-server.mjs'), path.join(cache, 'train', 'status', 'mcp-server.mjs'));
  return path.join(cache, 'train', 'status', 'mcp-server.mjs');
}

/** @param {string} [primary] a linked worktree of this checkout when named */
function checkout(primary) {
  const dir = tmp('product');
  if (!primary) {
    fs.mkdirSync(path.join(dir, '.git'));
    return dir;
  }
  const git = path.join(primary, '.git', 'worktrees', path.basename(dir));
  fs.mkdirSync(git, { recursive: true });
  fs.writeFileSync(path.join(git, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(dir, '.git'), `gitdir: ${git}\n`);
  return dir;
}

/** @param {import('node:test').TestContext} t @param {string} server @param {string} product */
function serve(t, server, product) {
  const child = spawn(process.execPath, [server, '--product', product], { env: { ...process.env, RT_GCP_PROJECT: 'none' }, cwd: path.dirname(server), stdio: ['pipe', 'pipe', 'ignore'] });
  /** @type {Map<number, (reply: any) => void>} */
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line);
    waiting.get(reply.id)?.(reply);
  });
  let id = 0;
  const ask = (/** @type {string} */ name) =>
    new Promise((resolve) => {
      id += 1;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify(call(id, name))}\n`);
    });
  t.after(() => (child.exitCode === null ? new Promise((done) => { child.once('close', done); child.stdin.end(); }) : undefined));
  return ask;
}

/** @param {(name: string) => Promise<any>} ask @param {() => void} change */
async function afterChange(ask, change) {
  assert.notEqual(textOf(await ask('size_effect')), SETTINGS_MOVED, 'the first journal call reads the settings as they are');
  change();
  const journal = textOf(await ask('size_effect'));
  const status = await ask('status');
  return { journal, status: status.result.isError ? textOf(status) : 'answered' };
}

const comment = (/** @type {string} */ dir, /** @type {string} */ text) => fs.writeFileSync(path.join(dir, 'rational-trains.env'), `# ${text}\n`);

// protects: [1951-b347eb] journal tools answering from the product the session started on after setup wrote rational-trains.env
test('[1951-b347eb] on each launch path, a journal call after rational-trains.env changed says to open a new session, and the snapshot tools still answer', { timeout: 120_000 }, async (t) => {
  snapshot();
  const paths = {
    'the copy launched as the server': () => {
      const product = checkout();
      layCopy(product);
      comment(product, 'before');
      return { product, ask: serve(t, path.join(product, SERVER), product) };
    },
    "the plugin's server handing over to a copy already there": () => {
      const product = checkout();
      layCopy(product);
      comment(product, 'before');
      return { product, ask: serve(t, pluginServer(), product) };
    },
    "the plugin's server loading a copy laid after its launch": () => {
      const product = checkout();
      const ask = serve(t, pluginServer(), product);
      layCopy(product);
      return { product, ask };
    },
  };
  for (const [launch, start] of Object.entries(paths)) {
    const { product, ask } = start();
    const got = await afterChange(ask, () => comment(product, 'written by setup, a while after'));
    assert.deepEqual(got, { journal: SETTINGS_MOVED, status: 'answered' }, launch);
  }
});

const team = (/** @type {string} */ dir, /** @type {string | null} */ dataset) => (dataset ? fs.writeFileSync(path.join(dir, 'rational-trains.product.conf'), `RT_DATASET=${dataset}\n`) : fs.rmSync(path.join(dir, 'rational-trains.product.conf')));

// protects: [2158-c9d0fc] journal tools answering from cached settings after the product file, which may now set the repository, the project, the dataset and the cloud mode, was made, changed or removed
test('[2158-c9d0fc] on each launch path, a journal call after rational-trains.product.conf was made, changed or removed says to open a new session, and the snapshot tools still answer', { timeout: 300_000 }, async (t) => {
  snapshot();
  const cases = { made: [null, 'team_one'], changed: ['team_one', 'team_two'], removed: ['team_one', null] };
  for (const [what, [before, after]] of Object.entries(cases)) {
    const paths = {
      'the copy launched as the server': (/** @type {string} */ product) => (layCopy(product), serve(t, path.join(product, SERVER), product)),
      "the plugin's server handing over to a copy already there": (/** @type {string} */ product) => (layCopy(product), serve(t, pluginServer(), product)),
      "the plugin's server loading a copy laid after its launch": (/** @type {string} */ product) => ((ask) => (layCopy(product), ask))(serve(t, pluginServer(), product)),
    };
    for (const [launch, start] of Object.entries(paths)) {
      const product = checkout();
      if (before) team(product, before);
      const got = await afterChange(start(product), () => team(product, after));
      assert.deepEqual(got, { journal: SETTINGS_MOVED, status: 'answered' }, `${what}, ${launch}`);
    }
  }
});

// protects: [1951-b347eb] a server launched with its copy kept reading the unnamed deployment's snapshot after the wizard named it
test("[1951-b347eb] a server launched with the copy there reads the named deployment's snapshot once rational-trains.env names it", { timeout: 120_000 }, async (t) => {
  snapshot();
  snapshot(['deployments', 'named-1951'], [7]);
  for (const server of [(/** @type {string} */ product) => path.join(product, SERVER), pluginServer]) {
    const product = checkout();
    layCopy(product);
    const ask = serve(t, server(product), product);
    const trains = async () => /** @type {any} */ (await ask('status')).result.structuredContent?.status.trains;
    assert.deepEqual(await trains(), []);
    fs.writeFileSync(path.join(product, 'rational-trains.env'), 'RT_DEPLOYMENT=named-1951\n');
    assert.deepEqual(await trains(), [{ train: 7 }], server.name);
  }
});

// protects: [1951-6ea830] the change detector missing a worktree's settings read from its primary checkout, or a worktree override made or removed
test("[1951-6ea830] a linked worktree's journal tools refuse when the primary checkout's settings it reads change, or its own override is made or removed; never for a primary file it does not read", { timeout: 120_000 }, async (t) => {
  snapshot();
  const cases = {
    "the primary's file changed, no override": { before: { primary: 'one' }, change: { primary: 'two, changed' }, refused: true },
    'an override made': { before: { primary: 'one' }, change: { own: 'mine' }, refused: true },
    'the override removed': { before: { primary: 'one', own: 'mine' }, change: { own: null }, refused: true },
    "the primary's file changed under an override": { before: { primary: 'one', own: 'mine' }, change: { primary: 'two, never read' }, refused: false },
  };
  for (const [what, { before, change, refused }] of Object.entries(cases)) {
    const primary = checkout();
    const worktree = checkout(primary);
    layCopy(worktree);
    /** @param {{ primary?: string, own?: string | null }} files */
    const write = (files) => {
      if (files.primary) comment(primary, files.primary);
      if (files.own) comment(worktree, files.own);
      if (files.own === null) fs.rmSync(path.join(worktree, 'rational-trains.env'));
    };
    write(before);
    const got = await afterChange(serve(t, path.join(worktree, SERVER), worktree), () => write(change));
    assert.equal(got.status, 'answered', what);
    assert.equal(got.journal === SETTINGS_MOVED, refused, `${what}: ${got.journal}`);
  }
});
