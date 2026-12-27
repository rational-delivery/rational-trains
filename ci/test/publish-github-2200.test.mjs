import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import { systemRoot } from '../../lib/system-root.mjs';
import { INSTALL_FILES } from '../../move/paths.mjs';
import { EXCLUDE_FILE, parseExclude, planExport, report } from '../../move/publish.mjs';

const ROOT = systemRoot();
const HYGIENE = 'ci/test/repository-hygiene-1978.test.mjs';
const KEPT = [
  '.github/SECURITY.md',
  '.github/ISSUE_TEMPLATE/bug-report.md',
  '.github/ISSUE_TEMPLATE/autopilot-train.md',
  '.github/ISSUE_TEMPLATE/ambulance-train.md',
  '.github/ISSUE_TEMPLATE/train-close-out.md',
];
const AUTOMATION = ['.github/dependabot.yml', '.github/workflows/macos-smoke.yml', '.github/workflows/sqlite-node.yml', '.github/workflows/future/nested.yml'];
const excludeList = () => parseExclude(fs.readFileSync(path.join(ROOT, EXCLUDE_FILE), 'utf8'), EXCLUDE_FILE);
const entries = (files) => files.map((file) => ({ file, id: file, type: 'blob', mode: '100644' }));
const exported = () => planExport(entries([...Object.keys(INSTALL_FILES), 'lib/boundary.mjs', ...KEPT, ...AUTOMATION]), excludeList());
const dryRunReport = (plan) => report({ tag: 'v1.2.3', commit: 'a'.repeat(40), ...plan, findings: [], passed: 0 });

function scratch(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2200-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('[2200-52b7a7] the dry-run plan and report leave Dependabot and every factory workflow out, each with its configured reason', () => {
  const result = exported();
  assert.deepEqual(result.missing, []);
  const lines = dryRunReport(result);
  const excluded = new Map(result.leftOut.map((entry) => [entry.path, entry.why]));
  const published = new Set(result.published.map((entry) => entry.path));
  for (const file of AUTOMATION) {
    assert.ok(!published.has(file), `${file} must not invite PRs or run Actions in the public mirror`);
    const entry = excludeList().find((entry) => entry.path.replace(/\/$/, '') === (file === '.github/dependabot.yml' ? file : '.github/workflows'));
    assert.ok(entry?.why.trim(), `${file} needs a reason in ${EXCLUDE_FILE}`);
    assert.equal(excluded.get(file), entry.why);
    assert.ok(lines.includes(`left out\t${file}\t${entry.why}`), `${file} and its reason must appear in the dry-run report`);
  }
});

test('[2200-35703e] the export retains the security policy and all four issue templates', () => {
  const result = exported();
  const published = new Set(result.published.map((entry) => entry.path));
  assert.deepEqual(KEPT.filter((file) => !published.has(file)), []);
  for (const file of KEPT) assert.ok(dryRunReport(result).includes(`published\t${file}`), file);
});

test('[2200-b33f51] the workflow hygiene check tolerates the published tree with no workflows directory', async (t) => {
  const plan = planExport(entries(['lib/boundary.mjs', 'lib/pin.mjs', 'lib/release.mjs', 'lib/system-root.mjs', HYGIENE]), excludeList());
  if (!plan.published.some((entry) => entry.path === HYGIENE)) {
    assert.ok(plan.leftOut.find((entry) => entry.path === HYGIENE)?.why.trim(), 'an excluded hygiene suite needs its reason');
    return;
  }
  const dir = scratch(t);
  for (const entry of plan.published) {
    const to = path.join(dir, entry.path);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(ROOT, entry.from), to);
  }
  assert.equal(fs.existsSync(path.join(dir, '.github/workflows')), false);
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const { run } = require('node:test');
    const stream = run({ files: [workerData.file], isolation: 'none', testNamePatterns: ['1978-5875d4'] });
    const results = [];
    stream.on('data', ({ type, data }) => {
      if (type === 'test:pass' || type === 'test:fail') {
        results.push({ type, name: data.name, error: data.details?.error?.message });
      }
    });
    stream.on('end', () => parentPort.postMessage(results));
  `, {
    eval: true,
    execArgv: [],
    workerData: { file: path.join(dir, HYGIENE) },
    env: { ...process.env, RT_PRODUCT_ROOT: dir, NODE_TEST_CONTEXT: '' },
  });
  t.after(() => worker.terminate());
  const results = await new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => reject(new Error(`hygiene worker exited before reporting: ${code}`)));
  });
  const cases = results.filter((result) => result.name.includes('1978-5875d4'));
  assert.equal(cases.length, 1, JSON.stringify(results));
  assert.deepEqual(cases.filter((result) => result.type !== 'test:pass'), [], 'a missing workflows directory must not fail the published hygiene check');
});
