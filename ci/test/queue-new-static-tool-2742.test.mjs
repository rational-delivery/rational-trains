import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { judgeTool } from '../static/ratchet.mjs';
import { materialize, productAdapters, TRUSTED_FILE } from '../static/registry.mjs';
import { runStage } from '../static/run.mjs';
import { runCloudTests } from '../../train/queue-static.mjs';

const FOLDER = '.rational/static';
const TOOL = 'newtool';
const declaration = {
  contract: 1, kind: 'declaration', seam: 'static', adapter: { id: TOOL, version: '1.0.0' },
  invoke: { profile: 'command', argv: [process.execPath, './check.mjs'] },
  enforcement: 'enforce', spec: { tool: TOOL, format: 'findings' },
};

// protects: [2742-2030ef] adding an enforced adapter holding its own car forever, or an unread trusted copy being exempted (integration)
async function uploaded(t, damage = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'new-static-tool-2742-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value));
  };
  put(`${FOLDER}/${TOOL}.json`, declaration);
  put(`${FOLDER}/check.mjs`, 'throw new Error("a branch declaration must not run itself");\n');
  put(`baseline/${TOOL}.json`, { tool: TOOL, mode: 'enforce', rules: { violations: 0 } });
  fs.mkdirSync(path.join(root, 'system-adapters'));
  const file = path.join(root, TRUSTED_FILE);
  const record = materialize({
    folder: FOLDER, rev: 'a'.repeat(40), file,
    git: (args) => {
      assert.equal(args[0], 'ls-tree', 'the merge base has no product declarations yet');
      return Buffer.from('');
    },
    tested: { commit: 'b'.repeat(40), tree: 'c'.repeat(40) },
  });
  assert.equal(record.error, undefined, 'an empty merge-base copy was read successfully');
  if (damage === 'missing') fs.rmSync(file);
  if (damage === 'unreadable') put(TRUSTED_FILE, { ...record, error: 'git could not read the merge base: fixture read failure' });
  if (damage === 'changed') put(`${TRUSTED_FILE.replace(/\.json$/, '')}/${FOLDER}/extra.json`, '{}');
  if (damage === 'no-branch-declaration') fs.rmSync(path.join(root, FOLDER, `${TOOL}.json`));
  const reportDir = path.join(root, 'report');
  const baselineDir = [path.join(root, 'baseline')];
  const adapters = productAdapters({ root, folder: FOLDER });
  const results = await runStage({
    root, staticDir: path.join(root, 'system-adapters'), baselineDir, reportDir, adapters,
    only: [TOOL], log: () => {}, gates: null, changed: null, record: {},
  });
  assert.equal(results.length, 1);
  const tool = judgeTool(TOOL, { reportDir, baselineDir, gates: null, record: {} });
  let runs = 0;
  let cache = null;
  const lines = [];
  const run = () => runCloudTests({
    target: 'train/0.8.10', cacheFile: 'fixture', readCache: () => cache, log: (line) => lines.push(line),
    sh: () => {
      runs += 1;
      cache = { run: `r${runs}`, verdict: 'PASSED', exit: 0, staticAnalysis: { tools: [tool] } };
      return '';
    },
  });
  return { run, lines, runs: () => runs };
}

test('[2742-2030ef] a new enforced tool whose merge-base copy was read successfully passes the queue and is named', async (t) => {
  const queue = await uploaded(t);
  assert.doesNotThrow(queue.run);
  assert.equal(queue.runs(), 1, 'a second run cannot install a declaration absent from the merge base');
  assert.match(queue.lines.join('\n'), /newtool/, 'the queue explains which new tool is exempted');
});

for (const damage of ['missing', 'unreadable', 'changed', 'no-branch-declaration']) {
  test(`[2742-2030ef] ${damage} adapter evidence still holds the car`, async (t) => {
    const queue = await uploaded(t, damage);
    assert.throws(queue.run, /newtool/);
    assert.equal(queue.runs(), 2);
  });
}
