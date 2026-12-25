import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { GATE_NAMES, loadSettings, PRODUCT_FILE, parseEnvFile } from '../../lib/settings.mjs';
import { questions, step } from '../../train/setup/steps/40-product.mjs';
import { summarise, summaryLines } from '../report.mjs';

const NOTE = "RT_GATES names services, a retired gate that enforces nothing (#493): declare the product's services tests as a lane in RT_TEST_LANES and name lanes in RT_GATES, so their failure fails the run";

function product(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2332-gates-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries({
    'package.json': '{"name":"example-product","version":"1.0.0","scripts":{}}',
    VERSION: '1.0.0\n', 'CHANGELOG.md': '# Changelog\n',
    [PRODUCT_FILE]: 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n',
  })) fs.writeFileSync(path.join(root, file), text);
  const io = {
    root, home: root, env: {}, dryRun: false, tty: false,
    run: () => ({ status: 0, stdout: '', stderr: '' }),
    gh: () => assert.fail('setup asked GitHub'), say() {},
    settings: () => loadSettings({ env: {}, root: null, localDir: null, repoRoot: root }),
  };
  const facts = step.detect(io, { facts: {}, steps: [] });
  assert.equal(facts.refused, undefined);
  return { root, io, facts };
}

// protects: setup inviting a retired gate that silently enforces nothing (integration)
test('[2332-40f9d2] the RT_GATES question lists the current gates and no retired gate', (t) => {
  const { facts } = product(t);
  const question = questions(facts).find((q) => q.id === 'RT_GATES');
  assert.ok(question);
  for (const name of GATE_NAMES.gates) assert.match(question.text, new RegExp(`\\b${name}\\b`));
  for (const name of GATE_NAMES.retired) assert.doesNotMatch(question.text, new RegExp(`\\b${name}\\b`));
  assert.equal(question.valid('tests services'), true);
});

// protects: accepting a retired gate without its warning, or changing the report's established warning (integration)
test('[2332-40f9d2] tests services is written and its existing report warning is said once on apply', (t) => {
  const { root, io, facts } = product(t);
  const result = step.apply(facts, { RT_GATES: 'tests services', RT_INSTALL_COMMAND: 'none', anchor: 'yes' }, io, { facts: {}, steps: [] });
  assert.equal(result.status, 0, JSON.stringify(result.lines));
  const written = parseEnvFile(fs.readFileSync(path.join(root, PRODUCT_FILE), 'utf8'), PRODUCT_FILE);
  assert.equal(written.RT_GATES, 'tests services');
  const report = summaryLines(summarise(root, {}, { gates: 'tests services', changed: null, release: false }));
  assert.deepEqual(report.filter((line) => line.includes('a retired gate')), [`   GATES ${NOTE}`]);
  assert.deepEqual(result.lines.filter((line) => line.text.includes('a retired gate')), [{ mark: '⚠️', text: NOTE }]);
});
