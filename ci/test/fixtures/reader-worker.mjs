// A reader of the settings (signal.mjs, plan-lint.mjs) run whole in a worker, its GitHub an empty board (#2104).
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
export const OFF = { RT_APP_DIR: '.', RT_LINT: 'none', RT_FORMAT_CHECK: 'none', RT_TYPECHECK: 'none', RT_STATIC_BASELINES: 'none' };
export const ON = { RT_LINT: 'cmd:true', RT_FORMAT_CHECK: 'cmd:true', RT_TYPECHECK: 'cmd:true' };

/**
 * `run(file, args, env, { answers, now })`: answers, each a command, a part of one of its arguments and what it prints; now,
 * the day the reader reads.
 */
export function readerWorker(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-off-readers-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.config/rt-train'), { recursive: true });
  const board = { data: {} };
  const env = { ...process.env, ...OFF, HOME: home, RT_BOARD_NUMBER: '2', RT_PRODUCT_FACTS: 'on' };
  delete env.WATCHDOG_NOTIFY_CMD;
  const run = (file, args, more = {}, { answers = [], now = null } = {}) => new Promise((resolve, reject) => {
    const worker = new Worker(`
      const { workerData } = require('node:worker_threads');
      const cp = require('node:child_process');
      if (workerData.now) {
        const Real = Date;
        globalThis.Date = class extends Real {
          constructor(...given) { super(...(given.length ? given : [workerData.now])); }
          static now() { return Real.parse(workerData.now); }
        };
      }
      cp.execFileSync = (command, args) => {
        for (const [name, part, text] of workerData.answers) if (command === name && args.some((a) => a.includes(part))) return text;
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
    `, { eval: true, execArgv: [], env: { ...env, ...more }, stdout: true, stderr: true, workerData: { file: path.join(ROOT, file), args, board, answers, now } });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { void worker.terminate(); reject(new Error('the reader did not finish')); }, 15_000);
    worker.stdout.on('data', (data) => { stdout += data; });
    worker.stderr.on('data', (data) => { stderr += data; });
    worker.on('error', (error) => { clearTimeout(timer); reject(error); });
    worker.on('exit', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
  /** The signal's own tick, its stderr's lines. */
  const signal = async (more, o) => {
    const r = await run('train/signal.mjs', ['--json'], more, o);
    assert.equal(r.status, 5, r.stdout + r.stderr);
    assert.equal(JSON.parse(r.stdout).outcome, 'idle', 'the signal tick completed');
    return r.stderr.split('\n');
  };
  return { root, home, run, signal };
}
