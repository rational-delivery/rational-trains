// Imported first: the made-up names and this file's own HOME, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

import { applyHook, copyDir, entryCommand, hookPlan, MARK, promptCommand } from '../../lib/session-hook-install.mjs';
import { TOLD } from '../../lib/session-hook.mjs';
import { stateRoot } from '../../lib/files.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { behindLine, generationOf, settingsStamp } from '../../train/status/mcp-generation.mjs';
import { FACTORY_CLIENT, recordSession, sessionsFolder, startOf } from '../../train/status/mcp-sessions.mjs';

const ROOT = systemRoot();
const SERVER = path.join('rational-trains', 'train', 'status', 'mcp-server.mjs');
const RUNS = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
const tmp = (/** @type {string} */ name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `mcp-behind-${name}-`)));

/** A product with its own copy, its snapshot read under RT_GCP_PROJECT=none. */
function product() {
  const dir = tmp('product');
  fs.mkdirSync(path.join(dir, '.git'));
  for (const part of ['lib', 'quality', 'train', path.join('cloud-reviewer', 'lib'), 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, part), path.join(dir, 'rational-trains', part), { recursive: true });
  const state = path.join(/** @type {string} */ (process.env.HOME), '.rational-trains');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'snapshot.json'), JSON.stringify({ schema: 2, at: '2026-12-12T10:00:00.000Z', by: 'reader', status: { trains: [{ train: 7 }], waiting: [], sources: null } }));
  return dir;
}

/** @param {import('node:test').TestContext} t @param {string} dir @param {string | null} client */
function serve(t, dir, client) {
  const child = spawn(process.execPath, [path.join(dir, SERVER), '--product', dir], { env: { ...process.env, RT_GCP_PROJECT: 'none' }, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise((done) => child.once('close', done));
  /** @type {Map<number, (reply: any) => void>} */
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line);
    waiting.get(reply.id)?.(reply);
  });
  let id = 0;
  const rpc = (/** @type {string} */ method, /** @type {object} */ params) =>
    /** @type {Promise<any>} */ (
      new Promise((resolve) => {
        id += 1;
        waiting.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      })
    );
  t.after(() => (child.exitCode === null ? (child.stdin.end(), closed) : undefined));
  const ready = client ? rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: client, version: '1' } }) : Promise.resolve();
  return { child, closed, ready, ask: (/** @type {string} */ name, args = {}) => rpc('tools/call', { name, arguments: args }) };
}

// protects: [2212-4a5a1a] a session's status MCP answering on old code with nothing saying so, or advice its person cannot act on
test('[2212-4a5a1a] with its code behind its copy, each answer and each refusal names both versions and the reconnect; a server the Factory Center starts exits between calls and says so', { timeout: 120_000 }, async (t) => {
  const dir = product();
  const session = serve(t, dir, 'claude-code');
  await session.ready;
  assert.equal((await session.ask('status')).result.structuredContent.behind, undefined, 'its code is its copy: no line');
  fs.writeFileSync(path.join(dir, 'rational-trains', 'VERSION'), '99.0.0\n');
  const line = `this status server runs ${RUNS}, its copy is 99.0.0: reconnect it to load 99.0.0 (/mcp, then plugin:rational-trains:trains, Reconnect)`;
  const answer = await session.ask('status');
  assert.deepEqual([answer.result.structuredContent.behind, answer.result.structuredContent.status.trains], [line, [{ train: 7 }]]);
  assert.equal(JSON.parse(answer.result.content[0].text).behind, line, 'the text a client shows carries it too');
  const refused = await session.ask('train', { train: 99 });
  assert.deepEqual([refused.result.isError, refused.result.content[0].text.split('\n')], [true, ['train #99 is not in the snapshot; it names #7', line]]);
  assert.equal(session.child.exitCode, null, "a session's server stays: its client does not start it again");

  const dir2 = product();
  const center = serve(t, dir2, FACTORY_CLIENT);
  await center.ready;
  fs.writeFileSync(path.join(dir2, 'rational-trains', 'VERSION'), '99.0.0\n');
  const said = await center.ask('status');
  assert.equal(said.result.structuredContent.behind, `this status server runs ${RUNS}, its copy is 99.0.0: it exits once no call is open, and the Factory Center starts it again on 99.0.0`);
  const code = await Promise.race([center.closed.then(() => center.child.exitCode), new Promise((r) => setTimeout(() => r('still running'), 15_000).unref())]);
  assert.equal(code, 0, 'it exits by itself, between calls');
});

// protects: [2212-7817f5] a call answered by a generation other than the one it picked, or left waiting on one that ended
test('[2212-7817f5] a generation retired while a call holds it answers that call whole, then ends; a call after its end is refused at once', { timeout: 60_000 }, async () => {
  const dir = product();
  const copy = path.join(dir, SERVER);
  const g = generationOf(copy, { ...process.env, RT_GCP_PROJECT: 'none' }, 'one');
  const release = g.hold();
  g.retire();
  assert.deepEqual((await g.call('status', {})).status.trains, [{ train: 7 }], 'the call that held it answers');
  release();
  await assert.rejects(g.call('status', {}), /its worker stopped/);
  assert.deepEqual([behindLine(copy, RUNS, false), behindLine(copy, 'unknown', false)], [null, null], 'its code is its copy, or unknown: no line');
  const env = path.join(dir, 'rational-trains.env');
  fs.writeFileSync(env, '# one\n');
  const one = await settingsStamp(dir);
  fs.writeFileSync(env, '# one\n');
  assert.equal(await settingsStamp(dir), one, 'the same bytes start no generation');
  fs.writeFileSync(env, '# two\n');
  assert.notEqual(await settingsStamp(dir), one, 'new bytes start one');
});

const DYING = `import { threadId } from 'node:worker_threads';
const tool = (name) => ({ name, description: name, inputSchema: { type: 'object' }, annotations: {} });
export const statusTools = async () => ({ list: [tool('status'), tool('die')], call: async (name) => (name === 'die' ? process.exit(3) : { thread: threadId }) });
`;

// protects: [2212-7817f5] a generation whose worker died refusing every later call until the settings change
test('[2212-7817f5] once a generation\'s worker dies, the next call answers from a new one', { timeout: 60_000 }, async (t) => {
  const dir = tmp('dying');
  fs.mkdirSync(path.join(dir, '.git'));
  const cache = tmp('plugin');
  fs.mkdirSync(path.join(cache, 'train', 'status'), { recursive: true });
  for (const file of ['mcp-server.mjs', 'copy-place.mjs']) fs.copyFileSync(path.join(ROOT, 'train', 'status', file), path.join(cache, 'train', 'status', file));
  const child = spawn(process.execPath, [path.join(cache, 'train', 'status', 'mcp-server.mjs'), '--product', dir], { env: { ...process.env, RT_GCP_PROJECT: 'none' }, stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => (child.exitCode === null ? (child.stdin.end(), new Promise((done) => child.once('close', done))) : undefined));
  /** @type {Map<number, (reply: any) => void>} */
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => ((reply) => waiting.get(reply.id)?.(reply))(JSON.parse(line)));
  let id = 0;
  const ask = (/** @type {string} */ name) => /** @type {Promise<any>} */ (new Promise((resolve) => { id += 1; waiting.set(id, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } })}\n`); }));
  assert.match(String((await ask('status')).result.content[0].text), /holds no copy of Rational Trains yet/);
  const system = path.join(dir, 'rational-trains');
  for (const part of ['lib', 'VERSION', 'settings.defaults.conf', path.join('train', 'status', 'mcp-generation.mjs')]) fs.cpSync(path.join(ROOT, part), path.join(system, part), { recursive: true });
  fs.writeFileSync(path.join(system, 'train', 'status', 'mcp-server.mjs'), DYING);
  const said = (await ask('status')).result;
  assert.equal(said.isError, undefined, JSON.stringify(said));
  const first = said.structuredContent.thread;
  assert.match(String((await ask('die')).result.content[0].text), /its worker stopped/);
  const next = (await ask('status')).result;
  assert.equal(next.isError, undefined, JSON.stringify(next));
  assert.notEqual(next.structuredContent.thread, first, 'a new generation answers');
});

/** The installed command as Claude Code runs it: a shell, the prompt's JSON on stdin. @param {string} command @param {object} input @param {NodeJS.ProcessEnv} env */
const prompt = (command, input, env) => {
  const r = spawnSync('sh', ['-c', command], { input: JSON.stringify(input), env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
};

// protects: [2212-74fda9] the reconnect advice never reaching a session that stayed open across the update, or said on every prompt
test('[2212-74fda9] the update registers the prompt hook on a machine that had only SessionStart; the open session\'s next prompt says it once per session and pair of versions', { timeout: 120_000 }, async (t) => {
  const home = /** @type {string} */ (process.env.HOME);
  const claude = path.join(home, '.claude');
  const dir = copyDir(home);
  fs.mkdirSync(claude, { recursive: true });
  fs.writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup|resume', hooks: [{ type: 'command', command: entryCommand(dir), timeout: 90 }] }] } }));
  for (const f of ['lib/session-hook.mjs', 'lib/release.mjs', 'lib/settings.mjs', 'lib/env-names.mjs', 'lib/system-root.mjs', 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(ROOT, f), path.join(dir, f));
  const repo = tmp('repo');
  spawnSync('git', ['init', '-q', repo]);
  fs.writeFileSync(path.join(repo, 'rational-trains.env'), 'RT_PRIMARY_FOLLOWS_MAIN=yes\n');

  const applied = applyHook(hookPlan({ env: process.env, home, schedule: '', repo: { checkout: repo, follows: true } }));
  assert.ok(applied.lines.some((l) => l.startsWith(`wrote the hook's copy`)), applied.lines.join('\n'));
  const hooks = JSON.parse(fs.readFileSync(path.join(claude, 'settings.json'), 'utf8')).hooks;
  assert.deepEqual(hooks.UserPromptSubmit, [{ hooks: [{ type: 'command', command: promptCommand(dir), timeout: 10 }] }]);
  assert.ok(fs.existsSync(path.join(dir, 'train', 'status', 'mcp-sessions.mjs')), 'its new dependency copied');
  const command = hooks.UserPromptSubmit[0].hooks[0].command;
  assert.ok(command.includes(MARK));

  const checkout = product();
  const mcp = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
  t.after(() => mcp.kill());
  await new Promise((r) => setTimeout(r, 300));
  const folder = sessionsFolder(home);
  recordSession(folder, { pid: /** @type {number} */ (mcp.pid), version: '0.1.0', client: 'claude-code', state: stateRoot(home) });
  assert.ok(startOf(/** @type {number} */ (mcp.pid)));
  const env = { ...process.env, CLAUDE_PROJECT_DIR: checkout };
  const one = { session_id: 'session-one', cwd: checkout, hook_event_name: 'UserPromptSubmit', prompt: 'hello' };
  const said = prompt(command, one, env);
  const text = `Rational Trains: this session's status MCP runs 0.1.0, its copy is ${RUNS}: reconnect it to load ${RUNS} (/mcp, then plugin:rational-trains:trains, Reconnect); the conversation stays as it is.`;
  assert.deepEqual(said, { systemMessage: text, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } });
  assert.equal(prompt(command, one, env), null, 'once per pair');
  assert.equal(prompt(command, { ...one, session_id: 'session-two' }, env)?.systemMessage, text, 'once per session');
  const primary = tmp('primary');
  const linked = path.join(tmp('linked'), 'wt');
  for (const args of [['init', '-q', primary], ['-C', primary, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'one'], ['-C', primary, 'worktree', 'add', '-q', linked]]) assert.equal(spawnSync('git', args).status, 0, args.join(' '));
  for (const [root, version] of [[primary, RUNS], [linked, '77.0.0']]) {
    fs.mkdirSync(path.join(root, 'rational-trains', 'train', 'status'), { recursive: true });
    fs.writeFileSync(path.join(root, 'rational-trains', 'train', 'status', 'mcp-server.mjs'), '');
    fs.writeFileSync(path.join(root, 'rational-trains', 'VERSION'), `${version}\n`);
  }
  fs.mkdirSync(path.join(linked, 'sub'));
  assert.match(prompt(command, { ...one, session_id: 'session-sub' }, { ...env, CLAUDE_PROJECT_DIR: path.join(linked, 'sub') })?.systemMessage ?? '', /its copy is 77\.0\.0/, "a folder below a linked worktree reads the worktree's own copy, not its primary's");
  fs.writeFileSync(path.join(checkout, 'rational-trains', 'VERSION'), '99.0.0\n');
  assert.match(prompt(command, one, env)?.systemMessage ?? '', /runs 0\.1\.0, its copy is 99\.0\.0/, 'a new pair is said again');
  assert.ok(fs.existsSync(path.join(stateRoot(home), TOLD)));

  recordSession(folder, { pid: /** @type {number} */ (mcp.pid), version: '99.0.0', client: 'claude-code', state: stateRoot(home) });
  assert.equal(prompt(command, { ...one, session_id: 'session-three' }, env), null, 'its code is its copy: nothing to say');
});
