import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { formatBaseline, readBaseline, verdict } from '../static/ratchet.mjs';
import { raisesOf } from '../static/raises.mjs';

const RATCHET = fileURLToPath(new URL('../static/ratchet.mjs', import.meta.url));
const APPROVAL = 'https://github.com/example-owner/example-repo/issues/2656#issuecomment-4242';
const adapters = { folder: null, revision: null, digest: null, source: null, tampered: null, tools: new Map(), shadows: [], names: [] };
const classes = [{ class: 'mutation', metric: 'mutant-survived', unit: 'findings', direction: 'lower' }];

function fixture(t, mode, rules = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-mutation-approval-2656-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const baselineDir = [path.join(root, 'baseline')];
  fs.mkdirSync(baselineDir[0]);
  const file = path.join(baselineDir[0], 'mutmut.json');
  const git = (args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (trailer) => {
    git(['add', 'baseline/mutmut.json']);
    const message = path.join(root, 'commit-message.txt');
    fs.writeFileSync(message, `record the sample\n${trailer ? `\n${trailer}\n` : ''}`);
    git(['commit', '-q', '--file', message]);
  };
  const baseline = { tool: 'mutmut', mode: 'enforce', rules, reportOnly: {}, reading: { commit: 'abc1234', date: '2026-12-22', version: '1', config: null, scope: { mode } } };
  fs.writeFileSync(file, formatBaseline(baseline));
  git(['init', '-q', '-b', 'main']);
  commit();
  const mergeBase = git(['rev-parse', 'HEAD']);
  const raises = () => raisesOf({ root, baselineDirs: baselineDir, files: ['baseline/mutmut.json'], mergeBase, git, repoUrl: 'https://github.com/example-owner/example-repo', copy: null, served: { mutmut: classes } });
  const reportDir = path.join(root, 'report');
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  const result = (mode, count = 0) => fs.writeFileSync(path.join(reportDir, 'static/mutmut.json'), JSON.stringify({
    status: 'ok', version: '1', config: null, scope: { mode }, classes,
    rules: count ? { 'mutant-survived': { count, places: [] } } : {},
    metrics: { caught: 10, survived: count, unviable: 0, timed_out: 0, skipped: 0, failed: 0, sample: mode === 'full' ? 'whole' : 'changed', complete: true, baseline: 'passed' },
  }));
  const judge = () => verdict({ reportDir, baselineDir, adapters, record: { classes: {}, problem: null }, changed: { files: ['baseline/mutmut.json'], raises: raises() } });
  return { root, reportDir, baselineDir, file, baseline, commit, raises, result, judge };
}

// protects: a mutation baseline losing its hold through a reading-mode change without an approval (integration)
for (const [before, after] of [['affected', 'full'], ['full', 'affected']]) {
  test(`[2656-25b92e] changing only the mutation reading from ${before} to ${after} requires its commit's approval trailer`, (t) => {
    const f = fixture(t, before, { 'mutant-survived': 1 });
    f.result(before, 40);
    assert.equal(f.judge().verdict, 'FAILED', 'forty survivors exceed the original baseline of one');
    fs.writeFileSync(f.file, formatBaseline({ ...f.baseline, reading: { ...f.baseline.reading, scope: { mode: after } } }));
    f.commit();
    const unapproved = f.raises().filter((r) => !r.approved);
    assert.ok(unapproved.some((r) => r.tool === 'mutmut'), 'a sample-only change is an unapproved raise');
    assert.equal(f.judge().verdict, 'FAILED', 'changing the sample cannot silently un-hold forty survivors');
  });

  test(`[2656-25b92e] an approved ${before} to ${after} update with empty rules prints a trailer that approves its commit`, (t) => {
    const f = fixture(t, before);
    f.result(after);
    const cli = spawnSync(process.execPath, [RATCHET, '--update', 'mutmut', '--report', f.reportDir, '--baseline', f.baselineDir[0], '--raise', '--approved', APPROVAL], {
      cwd: f.root, encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, RT_PRODUCT_FACTS: 'off', RT_GATES: 'mutmut', RT_ANALYSIS_CLASSES: 'none' },
    });
    assert.equal(cli.status, 0, `${cli.stdout}\n${cli.stderr}`);
    const taken = readBaseline(f.baselineDir, 'mutmut');
    assert.deepEqual({ ...taken.rules }, {}, 'no rule count rose');
    assert.equal(taken.reading.scope.mode, after, 'the sample mode changed');
    const trailer = cli.stdout.match(/^Ratchet-Raise-Approved: .+$/m)?.[0];
    assert.equal(trailer, `Ratchet-Raise-Approved: ${APPROVAL}`, 'sample-only raises need the printed trailer too');
    f.commit(trailer);
    const raises = f.raises();
    assert.ok(raises.some((r) => r.tool === 'mutmut'), 'the approval check sees the sample-only raise even with empty rules');
    assert.ok(raises.every((r) => r.approved && r.approval === APPROVAL), 'committing the printed trailer approves the sample change');
    assert.equal(f.judge().verdict, 'PASSED');
  });
}
