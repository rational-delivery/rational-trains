// Imported first: the made-up names and this file's own HOME, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

import { stateDir } from '../../lib/files.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { insertRows, readyJournal } from '../../quality/sqlite-journal.mjs';

const ROOT = systemRoot();
const SERVER = path.join('rational-trains', 'train', 'status', 'mcp-server.mjs');
const NAMED = 'named-2212';
/** The settings these tests write in the files, never inherited from the run's own environment. */
const OURS = ['RT_GCP_PROJECT', 'RT_DATASET', 'RT_REPO_OWNER', 'RT_REPO_NAME', 'RT_DEPLOYMENT'];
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

/** Each deployment's journal holds one notice per repository, its text naming both, so an answer says which settings it read. */
let seeded = false;
function journals() {
  if (seeded) return;
  seeded = true;
  let n = 0;
  for (const deployment of [null, NAMED]) {
    const db = readyJournal(openDatabase(path.join(stateDir(os.homedir(), deployment), 'journal.db')));
    const rows = ['one', 'two', 'mine'].map((name) => ({ notification_id: `${deployment ?? 'unnamed'}:${name}`, recorded_at: '2026-12-12T10:00:00.000Z', source: 'dispatch', kind: 'report', severity: 'info', train_issue: 2212, text: `${deployment ?? 'unnamed'} ${name}`, pushed: null, push_error: null, repo: `acme/${name}` }));
    insertRows('notifications', rows, { idOf: () => String((n += 1)), db });
  }
}

/** The plugin's server alone in its cache, as in the 1853 test. */
function pluginServer() {
  const cache = tmp('plugin');
  fs.mkdirSync(path.join(cache, 'train', 'status'), { recursive: true });
  for (const file of ['mcp-server.mjs', 'copy-place.mjs']) fs.copyFileSync(path.join(ROOT, 'train', 'status', file), path.join(cache, 'train', 'status', file));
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

/** @param {import('node:test').TestContext} t @param {string} server @param {string} product @param {NodeJS.ProcessEnv} [env] */
function serve(t, server, product, env = {}) {
  const outer = Object.fromEntries(Object.entries(process.env).filter(([k]) => !OURS.includes(k)));
  const child = spawn(process.execPath, [server, '--product', product], { env: { ...outer, ...env }, cwd: path.dirname(server), stdio: ['pipe', 'pipe', 'ignore'] });
  /** @type {Map<number, (reply: any) => void>} */
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line);
    waiting.get(reply.id)?.(reply);
  });
  let id = 0;
  const ask = (/** @type {string} */ name) =>
    /** @type {Promise<any>} */ (
      new Promise((resolve) => {
        id += 1;
        waiting.set(id, resolve);
        child.stdin.write(`${JSON.stringify(call(id, name))}\n`);
      })
    );
  t.after(() => (child.exitCode === null ? new Promise((done) => { child.once('close', done); child.stdin.end(); }) : undefined));
  return ask;
}

/** The notices a journal call answers with, by their text, or its refusal. @param {(name: string) => Promise<any>} ask */
async function notices(ask) {
  const reply = await ask('notifications');
  return reply.result?.isError ? textOf(reply) : reply.result.structuredContent.notifications.map((/** @type {any} */ r) => r.text);
}

/** @param {string} dir @param {string} file @param {string | null} text */
const write = (dir, file, text) => (text === null ? fs.rmSync(path.join(dir, file), { force: true }) : fs.writeFileSync(path.join(dir, file), text));
const team = (/** @type {string} */ dir, /** @type {string | null} */ text) => write(dir, 'rational-trains.product.conf', text);
const own = (/** @type {string} */ dir, /** @type {string | null} */ text) => write(dir, 'rational-trains.env', text);
const REPO = (/** @type {string} */ name) => `RT_REPO_OWNER=acme\nRT_REPO_NAME=${name}\n`;

// protects: [1951-b347eb] [2158-c9d0fc] [2212-7817f5] journal tools answering from the settings the session started with, or refusing for good, after rational-trains.env or the product file was made, changed or removed
test('[2212-7817f5] [1951-b347eb] [2158-c9d0fc] on each launch path, a journal call after the settings files were made, changed or removed answers under the settings as they are now: repository, deployment and store', { timeout: 300_000 }, async (t) => {
  snapshot();
  snapshot(['deployments', NAMED]);
  journals();
  const paths = {
    'the copy launched as the server': (/** @type {string} */ product) => (layCopy(product), serve(t, path.join(product, SERVER), product)),
    "the plugin's server handing over to a copy already there": (/** @type {string} */ product) => (layCopy(product), serve(t, pluginServer(), product)),
    "the plugin's server loading a copy laid after its launch": (/** @type {string} */ product) => ((ask) => (layCopy(product), ask))(serve(t, pluginServer(), product)),
  };
  for (const [launch, start] of Object.entries(paths)) {
    const product = checkout();
    own(product, 'RT_GCP_PROJECT=none\n');
    const ask = start(product);
    /** @type {[string, () => void, string[] | RegExp][]} */
    const steps = [
      ['no repository named yet', () => {}, /RT_REPO_OWNER|repository/],
      ['the product file made', () => team(product, REPO('one')), ['unnamed one']],
      ["the product file's team key changed", () => team(product, REPO('two')), ['unnamed two']],
      ['the product file removed', () => team(product, null), /RT_REPO_OWNER|repository/],
      ['rational-trains.env names a deployment', () => (team(product, REPO('one')), own(product, `RT_GCP_PROJECT=none\nRT_DEPLOYMENT=${NAMED}\n`)), [`${NAMED} one`]],
      ['the store moved to BigQuery', () => (team(product, `${REPO('one')}RT_GCP_PROJECT=example-project\nRT_DATASET=team_one\n`), own(product, `RT_DEPLOYMENT=${NAMED}\n`)), /gcloud gave no access token/],
    ];
    for (const [what, change, expected] of steps) {
      change();
      const got = await notices(ask);
      if (expected instanceof RegExp) assert.match(String(got), expected, `${launch}, ${what}`);
      else assert.deepEqual(got, expected, `${launch}, ${what}`);
    }
    assert.equal((await ask('status')).result.isError, undefined, `${launch}: the snapshot tools still answer`);
  }
});

// protects: [1951-b347eb] a server launched with its copy kept reading the unnamed deployment's snapshot after the wizard named it
test("[1951-b347eb] a server launched with the copy there reads the named deployment's snapshot once rational-trains.env names it", { timeout: 120_000 }, async (t) => {
  snapshot();
  snapshot(['deployments', 'named-1951'], [7]);
  for (const server of [(/** @type {string} */ product) => path.join(product, SERVER), pluginServer]) {
    const product = checkout();
    layCopy(product);
    const ask = serve(t, server(product), product, { RT_GCP_PROJECT: 'none' });
    const trains = async () => (await ask('status')).result.structuredContent?.status.trains;
    assert.deepEqual(await trains(), []);
    fs.writeFileSync(path.join(product, 'rational-trains.env'), 'RT_DEPLOYMENT=named-1951\n');
    assert.deepEqual(await trains(), [{ train: 7 }], server.name);
  }
});

// protects: [1951-6ea830] [2212-7817f5] a worktree's journal tools reading a settings file it no longer reads, or missing its primary checkout's change or its own override made or removed
test("[1951-6ea830] [2212-7817f5] a linked worktree's journal tools answer under the file they read now: the primary checkout's changed, its own override made or removed; a primary file it does not read changes nothing", { timeout: 120_000 }, async (t) => {
  snapshot();
  journals();
  const env = (/** @type {string} */ name) => `${REPO(name)}# ${name}\n`;
  const cases = {
    "the primary's file changed, no override": { before: { primary: 'one' }, change: { primary: 'two' }, reads: 'two' },
    'an override made': { before: { primary: 'one' }, change: { own: 'mine' }, reads: 'mine' },
    'the override removed': { before: { primary: 'one', own: 'mine' }, change: { own: null }, reads: 'one' },
    "the primary's file changed under an override": { before: { primary: 'one', own: 'mine' }, change: { primary: 'two' }, reads: 'mine' },
  };
  for (const [what, { before, change, reads }] of Object.entries(cases)) {
    const primary = checkout();
    const worktree = checkout(primary);
    layCopy(worktree);
    /** @param {{ primary?: string, own?: string | null }} files */
    const put = (files) => {
      if (files.primary) own(primary, env(files.primary));
      if (files.own !== undefined) own(worktree, files.own && env(files.own));
    };
    put(before);
    const ask = serve(t, path.join(worktree, SERVER), worktree, { RT_GCP_PROJECT: 'none' });
    assert.deepEqual(await notices(ask), [`unnamed ${before.own ?? before.primary}`], `${what}: before`);
    put(change);
    assert.deepEqual(await notices(ask), [`unnamed ${reads}`], what);
    assert.equal((await ask('status')).result.isError, undefined, what);
  }
});
