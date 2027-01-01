import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ROOT, SYSTEM_BASELINE_DIR } from '../static/ratchet.mjs';
import { inDir } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { coverageCache } from '../../train/queue-crap.mjs';
import { stopComment } from '../../train/queue-stop.mjs';
import { PR_HEAD_FIELDS, releaseCar } from '../../train/release-queue.mjs';
import { trackerAnswer } from './fixtures/tracker-gh.mjs';

// protects: [2742-5820af] the queue truncating crapper's refusal before naming the function to fix (integration)
test('[2742-5820af] the queue own step message and train comment preserve the new function name', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crapper-message-2742-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const head = 'a'.repeat(40);
  const branch = 'fix/9-car';
  const cacheHome = fs.mkdtempSync(path.join(os.tmpdir(), 'crapper-message-cache-2742-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = cacheHome;
  t.after(() => {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(cacheHome, { recursive: true, force: true });
  });
  const baseline = path.join(path.relative(ROOT, SYSTEM_BASELINE_DIR), 'crapper.json');
  fs.mkdirSync(path.dirname(path.join(root, baseline)), { recursive: true });
  fs.writeFileSync(path.join(root, baseline), JSON.stringify({
    tool: 'crapper', mode: 'enforce', rules: { 'crap-over-30': 0 },
    functions: { run: '2026-12-24T10-00-00-000Z_train-0.8.10_abcdef1_123456', commit: head, uncovered: 0, list: [] },
  }));
  const calls = [];
  const files = [`${systemPrefix()}ci/run-tests.sh`, 'changelog.d/9.md'];
  let built = false;
  const sh = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === `${systemPrefix()}ci/cloud-test.sh` && args.includes('--coverage')) {
      built = true;
      const file = coverageCache(branch);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({
        run: '2026-12-25T10-00-00-000Z_feat-9-car_abcdef1_123456', commit: head,
        coverageBuild: true, exit: 1, staticAnalysis: { tools: [{
          tool: 'crapper', mode: 'enforce', state: 'ok', failed: true,
          increases: [{ rule: 'crap-over-30', count: 1, baseline: 0 }],
          metrics: { files: 10, files_uncovered: 0 },
          functions: [{ namespace: 'lib.checkout', name: 'settleInvoice', file: 'lib/checkout.mjs', line: 17, crap: 42 }],
        }] },
      }));
      return '';
    }
    if (cmd === `${systemPrefix()}ci/cloud-test.sh` || cmd === 'node') return '';
    if (cmd === 'gh') {
      if (args.includes(PR_HEAD_FIELDS)) return JSON.stringify({ headRefName: branch, headRefOid: head, title: 'fix: coverage machinery (#9)' });
      return trackerAnswer(args) ?? '';
    }
    assert.equal(cmd, 'git', 'all commands stay in the fixture');
    if (args[0] === 'rev-parse') {
      if (args.includes('MERGE_HEAD') || args.includes('--git-path')) return '';
      if (args.includes('origin/train/0.5.x')) return 'b'.repeat(40);
      return args.includes('--abbrev-ref') ? branch : head;
    }
    if (args[0] === 'branch') return branch;
    if (args[0] === 'merge-base') return 'b'.repeat(40);
    if (args[0] === 'show') return args[1].endsWith(':changelog.d/9.md') ? '**Change:** fix\n\nA coverage fix (#9).\n' : '{"version":"0.1.10"}';
    if (args[0] === 'diff') {
      if (args.includes('--name-status')) return files.map((file) => `A\t${file}`).join('\n');
      if (args.includes('--name-only') && !args.includes('--')) return files.join('\n');
      return '';
    }
    return '';
  };
  const error = await inDir(root, () => releaseCar({
    pr: 9, train: 7, target: 'train/0.5.x', sh, log: () => {},
    crapHeldImpl: () => true, recordImpl: async () => ({ ok: true }),
    testSourceImpl: () => ({ kind: 'cloud' }), headWaitMs: 0,
  })).catch((caught) => caught);
  assert.equal(built, true, 'the queue reached its coverage gate');
  assert.equal(error.step, 'crapper on a coverage build of the tree being merged', error.stack);
  assert.match(error.message, /lib\.checkout\/settleInvoice/, 'the function must survive the real queue step message limit');
  assert.match(stopComment(9, error.message, 'Nothing was merged.'), /lib\.checkout\/settleInvoice/);
  assert.ok(!calls.some(([cmd, ...args]) => cmd === 'gh' && args[1] === 'merge'));
});
