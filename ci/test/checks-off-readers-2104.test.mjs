import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SIDE_LABELS } from '../../lib/boundary.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const OFF = { RT_APP_DIR: '.', RT_LINT: 'none', RT_FORMAT_CHECK: 'none', RT_TYPECHECK: 'none', RT_STATIC_BASELINES: 'none' };
const ON = { RT_LINT: 'cmd:true', RT_FORMAT_CHECK: 'cmd:true', RT_TYPECHECK: 'cmd:true', RT_STATIC_BASELINES: 'baselines' };
const TOPIC = 'reader-private-topic';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-off-readers-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.config/rt-train'), { recursive: true });
  const board = { data: {} };
  const env = { ...process.env, ...OFF, HOME: home, RT_BOARD_NUMBER: '2', RT_PRODUCT_FACTS: 'on' };
  delete env.WATCHDOG_NOTIFY_CMD;
  const run = (file, args, more = {}) => new Promise((resolve, reject) => {
    const worker = new Worker(`
      const { workerData } = require('node:worker_threads');
      const cp = require('node:child_process');
      cp.execFileSync = (command, args) => {
        if (command === 'gh' && args[0] === 'project' && args[1] === 'view') return 'PVT_fixture2104';
        // #2311: the title searches and the board's items, metadata alone, empty.
        if (command === 'gh' && args[1] === 'graphql' && args.some((a) => a.includes('search(query:'))) return '{"data":{"search":{"issueCount":0,"pageInfo":{"hasNextPage":false},"nodes":[]}}}';
        if (command === 'gh' && args[1] === 'graphql' && args.some((a) => a.includes('on ProjectV2 { items('))) return '{"data":{"node":{"items":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}';
        if (command === 'gh' && args[0] === 'api' && args[1] === 'graphql') return JSON.stringify(workerData.board);
        // #2216: readAll over REST, an empty board.
        const url = command === 'gh' && args[0] === 'api' ? args.find((a, i) => i > 0 && !a.startsWith('-')) || '' : '';
        if (url.startsWith('search/issues?')) return JSON.stringify(args.includes('--slurp') ? [{ total_count: 0, incomplete_results: false, items: [] }] : { total_count: 0, incomplete_results: false, items: [] });
        if (/^users\\/[^/]+$/.test(url)) return JSON.stringify({ type: 'User' });
        if (/projectsV2\\/\\d+\\/(fields|items)\\?|labels=blocks-trains|\\/sub_issues\\?/.test(url)) return '[[]]';
        throw new Error('unexpected external command: ' + command);
      };
      cp.spawnSync = () => { throw new Error('the reader must not start another process'); };
      require('node:module').syncBuiltinESMExports();
      process.argv = [process.execPath, workerData.file, ...workerData.args];
      import(require('node:url').pathToFileURL(workerData.file).href).catch((error) => { console.error(error); process.exitCode = 1; });
    `, { eval: true, execArgv: [], env: { ...env, ...more }, stdout: true, stderr: true, workerData: { file: path.join(ROOT, file), args, board } });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { void worker.terminate(); reject(new Error('the reader did not finish')); }, 15_000);
    worker.stdout.on('data', (data) => { stdout += data; });
    worker.stderr.on('data', (data) => { stderr += data; });
    worker.on('error', (error) => { clearTimeout(timer); reject(error); });
    worker.on('exit', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
  return { root, home, run };
}

test('[2104-5c5cf8] the signal prints one checks-off line after settings and omits it when every check runs', async (t) => {
  const { run } = fixture(t);
  const result = await run('train/signal.mjs', ['--json']);
  assert.equal(result.status, 5, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).outcome, 'idle', 'the signal tick completed');
  assert.match(result.stderr, /^== settings:/m);
  const lines = result.stderr.split('\n').filter((s) => s.startsWith('== checks off:'));
  assert.equal(lines.length, 1, result.stderr);
  for (const variable of ['RT_LINT', 'RT_FORMAT_CHECK', 'RT_TYPECHECK', 'RT_STATIC_BASELINES']) assert.ok(lines[0].includes(`${variable}=none`), lines[0]);
  assert.ok(result.stderr.indexOf('== settings:') < result.stderr.indexOf('== checks off:'));
  const enabled = await run('train/signal.mjs', ['--json'], ON);
  assert.equal(enabled.status, 5, enabled.stdout + enabled.stderr);
  assert.doesNotMatch(enabled.stderr, /^== checks off:/m);
});

test('[2104-b617f6] the signal names a missing push channel and its remedy, and stays quiet when both settings are present', async (t) => {
  const { home, run } = fixture(t);
  const result = await run('train/signal.mjs', ['--json']);
  assert.equal(result.status, 5, result.stdout + result.stderr);
  const lines = result.stderr.split('\n').filter((s) => s.startsWith('== pushes are off'));
  assert.equal(lines.length, 1, result.stderr);
  assert.match(lines[0], /WATCHDOG_NOTIFY_CMD unset/);
  assert.match(lines[0], /switch them on with node rational-trains\/train\/setup\/wizard\.mjs --only machine-install$/);
  fs.writeFileSync(path.join(home, '.config/rt-train/notify.env'), `NTFY_TOPIC=${TOPIC}\n`);
  const enabled = await run('train/signal.mjs', ['--json'], { WATCHDOG_NOTIFY_CMD: 'notify.sh' });
  assert.equal(enabled.status, 5, enabled.stdout + enabled.stderr);
  assert.doesNotMatch(enabled.stderr, /^== pushes are off|reader-private-topic/m);
});

test('[2104-b898f9] make-up lint reports one train-level checks warning and keeps a valid train ready', async (t) => {
  const { root, run } = fixture(t);
  const file = path.join(root, 'make-up.json');
  const facts = {
    train: 42, line: '0.5',
    head: { kind: 'standard', state: 'draft', stateWord: 'draft', version: '0.5.4', shortName: 'Fixture', manual: 'none' },
    whatsNew: { found: true, text: 'A fixture change.' }, lanes: 1,
    plan: { order: [41], depends: { 41: [] }, touches: { 41: [] }, cells: { 41: '—' }, noTouchesCell: [] },
    subIssues: [{ number: 41, open: true }],
    cars: { 41: { title: 'Fixture car', open: true, effort: 'high', size: { lines: 20 }, labels: [SIDE_LABELS.system, 'P1'], milestone: 'Phase 1', onBoard: true, status: 'Todo' } },
    vehicles: [], prs: [], files: [], manualSteps: [],
    check: { head: 'c0ffee00', stale: [], unplaced: [], version: { main: '0.5.3' } },
  };
  fs.writeFileSync(file, JSON.stringify(facts));
  const result = await run('train/plan-lint.mjs', ['--stand-in', file, '--json']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const lint = JSON.parse(result.stdout);
  assert.equal(lint.ready, true);
  assert.equal(lint.errors, 0);
  assert.match(lint.line, /make-up: ready for the go/);
  const warnings = lint.sections.flatMap((s) => s.items).filter((i) => /checks off:/.test(i.text));
  assert.equal(warnings.length, 1, result.stdout);
  assert.equal(warnings[0].level, 'warn');
  for (const variable of ['RT_LINT', 'RT_FORMAT_CHECK', 'RT_TYPECHECK', 'RT_STATIC_BASELINES']) assert.ok(warnings[0].text.includes(`${variable}=none`), warnings[0].text);
  assert.match(warnings[0].text, /break-in car first/);
  assert.match(warnings[0].text, /owner keeps them off on purpose/);
  const enabled = await run('train/plan-lint.mjs', ['--stand-in', file, '--json'], ON);
  assert.equal(enabled.status, 0, enabled.stdout + enabled.stderr);
  assert.equal(JSON.parse(enabled.stdout).sections.flatMap((s) => s.items).filter((i) => /checks off:/.test(i.text)).length, 0);
});
