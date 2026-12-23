import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeReport } from '../report.mjs';
import { productAdapters } from '../static/registry.mjs';
import { runStage } from '../static/run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// protects: a scanner's secret reaching the saved result and page, while composed descriptions keep their places (integration)
test('[2656-7c0192] SARIF messages stay out of results and report.html while adapter descriptions still reach both', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-sarif-2656-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.git'));
  const [folder, staticDir, baselineDir, reportDir] = ['analysers', path.join(root, 'static'), [path.join(root, 'baseline')], path.join(root, 'report')];
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const fixture = fs.readFileSync(path.join(here, 'fixtures/seams/static/bandit.sarif'), 'utf8');
  const messages = JSON.parse(fixture).runs[0].results.map((r) => r.message.text);
  write(path.join(root, folder, 'bandit.sarif'), fixture);
  write(path.join(root, folder, 'bandit.json'), {
    contract: 1, kind: 'declaration', seam: 'static', adapter: { id: 'bandit', version: '1' },
    invoke: { profile: 'command', argv: ['cat', './bandit.sarif'] }, enforcement: 'enforce',
    spec: { tool: 'bandit', format: 'sarif' },
  });
  const description = 'adapter composed: + becomes -';
  fs.mkdirSync(staticDir);
  write(path.join(root, folder, 'lib/adapter.mjs'), fs.readFileSync(path.join(here, 'fixtures/seams/adapter.mjs'), 'utf8'));
  write(path.join(root, folder, 'lib/result.json'), {
    kind: 'result', seam: 'static', tool: { version: '1', config: null }, state: 'passed',
    payload: { rules: { survived: { count: 1, places: ['src/math.py:7'], descriptions: [{ place: 'src/math.py:7', text: description }] } }, total: 1, metrics: {} },
  });
  write(path.join(root, folder, 'composed.json'), {
    contract: 1, kind: 'declaration', seam: 'static', adapter: { id: 'composed', version: '1' },
    invoke: { profile: 'command', argv: [process.execPath, './lib/adapter.mjs', './lib/result.json'] }, enforcement: 'enforce',
    spec: { tool: 'composed', format: 'findings' },
  });
  for (const tool of ['bandit', 'composed']) write(path.join(baselineDir[0], `${tool}.json`), { tool, mode: 'report', rules: {} });
  const sha = 'a'.repeat(40);
  const adapters = productAdapters({ root, folder, record: null, git: () => Buffer.from(`${sha}\n${sha}\n`) });
  const results = await runStage({ root, staticDir, baselineDir, reportDir, adapters, changed: null, record: {}, log: () => {} });
  assert.deepEqual(results.map((r) => [r.tool, r.status]).sort(), [['bandit', 'ok'], ['composed', 'ok']], JSON.stringify(results));
  const resultText = fs.readFileSync(path.join(reportDir, 'static/bandit.json'), 'utf8');
  const bandit = JSON.parse(resultText);
  assert.deepEqual(bandit.rules.B105.places, ['app/settings.py:4']);
  assert.equal(bandit.total, 4);
  const composed = JSON.parse(fs.readFileSync(path.join(reportDir, 'static/composed.json'), 'utf8'));
  assert.deepEqual(composed.rules.survived.descriptions, [{ place: 'src/math.py:7', text: description }]);
  for (const lane of ['lint', 'typecheck', 'reviewer', 'ci', 'vitest']) write(path.join(reportDir, `${lane}.txt`), '');
  const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', VITEST_STATUS: '0', SUITE_COMMAND: 'test', SUITE_REPORT: 'none' };
  writeReport(reportDir, env, { baselineDir, adapters, changed: null, release: false, typingContext: null, record: { classes: {}, problem: null } });
  const html = fs.readFileSync(path.join(reportDir, 'report.html'), 'utf8');
  assert.ok(html.includes(description));
  assert.ok(html.includes('src/math.py:7'));
  assert.ok(html.includes('app/settings.py:4'));
  assert.equal(resultText.includes('changeme'), false, 'the fixture password must not reach the result');
  assert.equal(html.includes('changeme'), false, 'the fixture password must not reach the page');
  for (const message of messages) {
    assert.equal(resultText.includes(message), false, 'no SARIF finding message belongs in the result');
    assert.equal(html.includes(message), false, 'no SARIF finding message belongs on the page');
  }
});
