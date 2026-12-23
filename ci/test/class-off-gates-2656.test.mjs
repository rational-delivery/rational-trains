import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { logLines, verdict } from '../static/ratchet.mjs';

const adapters = { folder: null, revision: null, digest: null, source: null, tampered: null, tools: new Map(), shadows: [], names: [] };
const classes = [{ class: 'lint', metric: '*', unit: 'findings', direction: 'lower' }];

// protects: a class policy passing while RT_GATES switches its only holding tool off (integration)
for (const policy of ['ratchet', 'gate']) {
  test(`[2656-6add81] ${policy} fails naming lint when RT_GATES leaves out its only holding tool`, (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-class-off-2656-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const baselineDir = [path.join(root, 'baseline')];
    const reportDir = path.join(root, 'report');
    fs.mkdirSync(baselineDir[0]);
    fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
    fs.writeFileSync(path.join(baselineDir[0], 'eslint.json'), JSON.stringify({ tool: 'eslint', mode: 'enforce', rules: { style: 0 } }));
    fs.writeFileSync(path.join(reportDir, 'static/eslint.json'), JSON.stringify({ status: 'ok', rules: { style: { count: 0, places: [] } }, metrics: {}, classes }));
    fs.writeFileSync(path.join(reportDir, 'static-classes.json'), JSON.stringify([{ tool: 'eslint', classes }, { tool: 'lint', classes }]));
    const record = { classes: { lint: { policy, ...(policy === 'gate' ? { limit: 0 } : {}) } }, problem: null };
    const checks = { lint: { present: true, status: 0, errors: 0, warnings: 0 }, typecheck: { present: false, status: 0 } };
    const judge = (gates) => verdict({ reportDir, baselineDir, adapters, record, checks, gates });
    assert.equal(judge(null).verdict, 'PASSED', 'the enabled holding tool satisfies the policy');
    const v = judge('tests lint');
    assert.equal(v.tools.find((row) => row.tool === 'eslint').state, 'off');
    assert.equal(v.classes.find((row) => row.class === 'lint').state, 'measured', 'the app check still reads lint');
    assert.equal(v.verdict, 'FAILED', 'the app check alone cannot hold the class policy');
    const lint = v.classes.find((row) => row.class === 'lint');
    assert.equal(lint.failed, true);
    assert.ok(lint.idle, 'the policy is idle');
    assert.match(logLines(v).join('\n'), new RegExp(`the ${policy} of lint holds nothing, which fails the run`));
  });
}
