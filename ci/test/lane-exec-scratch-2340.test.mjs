import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { NAMES_ENV } from '../../lib/test-names.mjs';
import { executorCommand } from '../../train/lane-exec.mjs';
import { copySystem } from './fixtures/product.mjs';

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-exec-scratch-2340-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// protects: Codex receiving a scratch path without permission to write there (unit)
test('[2340-a19c00] the Codex adapter grants the persistent scratch folder separately from turn temp', (t) => {
  const dir = folder(t);
  const scratch = path.join(dir, 'lanes/2340/work');
  const tmp = path.join(dir, 'turn-temp');
  const [command, args] = executorCommand({ executor: 'codex', worktree: path.join(dir, 'wt'), turnFile: path.join(dir, 'turn.json'), answer: path.join(dir, 'answer.md'), model: 'test-model', effort: 'high', tmp, scratch });
  assert.equal(command, 'codex');
  const grants = args.flatMap((arg, index) => arg === '--add-dir' ? [args[index + 1]] : []);
  assert.ok(grants.includes(tmp), 'the temporary directory remains writable');
  assert.ok(grants.includes(scratch), 'the lane scratch directory must also be writable');
});

// protects: a driver dropping the lane scratch path or erasing scratch files on a turn or restart (process)
test('[2340-a19c00] the executor receives its scratch path and rule and retains notes across turns and driver restarts', async (t) => {
  const dir = folder(t);
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  const worktree = path.join(dir, 'wt');
  const scratch = path.join(dir, 'lanes/2340/work');
  const tmp = path.join(dir, 'tmp');
  const home = path.join(dir, 'home');
  for (const folder of [worktree, scratch, tmp, home]) fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(scratch, 'note'), 'seed');
  const executor = path.join(dir, 'executor.mjs');
  fs.writeFileSync(executor, `
    import fs from 'node:fs';
    import path from 'node:path';
    const [file, answer] = process.argv.slice(2);
    const input = JSON.parse(fs.readFileSync(file, 'utf8'));
    const prompt = fs.readFileSync(0, 'utf8');
    const note = input.scratch ? path.join(input.scratch, 'note') : null;
    const previous = note && fs.existsSync(note) ? fs.readFileSync(note, 'utf8') : null;
    if (note) fs.writeFileSync(note, previous + '|' + input.turn);
    fs.writeFileSync(file.replace(/json$/, 'seen'), JSON.stringify({ input, prompt, previous, tmp: process.env.TMPDIR }));
    fs.writeFileSync(answer, JSON.stringify({ status: 'done', commit: 'fix(#2340): scratch regression', summary: 'done', fixed: [], refused: [], block: null }));
  `);
  const runner = path.join(dir, 'driver.mjs');
  fs.writeFileSync(runner, `
    import { main } from './rational-trains/train/lane-exec.mjs';
    for (const number of process.argv.slice(2)) {
      const code = await main(['--turn', '--car', '2340', '--worktree', ${JSON.stringify(worktree)}, '--base', 'origin/train/9.9.2340', '--executor', 'command', '--command', ${JSON.stringify(executor)}, '--scratch', ${JSON.stringify(scratch)}, '--number', number], {
        env: process.env,
        issue: () => ({ title: 'Lane scratch', body: '**Developer effort:** high', text: 'Lane scratch', labels: ['rational-trains'] }),
        branch: () => 'fix/2340-scratch', rates: {}, write: async () => ({ ok: true }),
      });
      if (code !== 0) { process.exitCode = code; break; }
    }
  `);
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: tmp, ...NAMES_ENV, RT_GCP_PROJECT: 'none', RT_QUALITY_OFF: '1', RT_LEASES_OFF: '1', RT_LEDGER_OFF: '1' };
  const run = async (turns) => {
    const child = spawn(process.execPath, [runner, ...turns.map(String)], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => { if (child.exitCode == null && child.signalCode == null) child.kill('SIGKILL'); });
    let output = '';
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    const [code] = await once(child, 'close', { signal: AbortSignal.timeout(60_000) });
    assert.equal(code, 0, output);
  };
  await run([1, 2]);
  await run([3]);
  for (const turn of [1, 2, 3]) {
    const seen = JSON.parse(fs.readFileSync(path.join(worktree, 'node_modules/.lane', `turn-${turn}.seen`), 'utf8'));
    assert.equal(seen.input.scratch, scratch);
    assert.ok(seen.prompt.includes(scratch), 'the executor prompt names the absolute scratch path');
    assert.match(seen.prompt, /scratch/i);
    assert.match(seen.prompt, /(?:script|mutation|index|note)/i);
    assert.match(seen.prompt, /(?:never|only|every|all)/i);
    assert.equal(seen.previous, ['seed', 'seed|1', 'seed|1|2'][turn - 1]);
    assert.notEqual(seen.tmp, scratch);
    assert.ok(seen.tmp.startsWith(tmp + path.sep));
  }
  assert.equal(fs.readFileSync(path.join(scratch, 'note'), 'utf8'), 'seed|1|2|3');
});
