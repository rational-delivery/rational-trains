import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { formatBaseline, logLines, readBaseline, releaseLines, releaseLowering, releaseSection, update, verdict } from '../static/ratchet.mjs';

const RUN = '2026-12-23T09-00-00Z_train-2426_abc1234_0a1b2c';
const adapters = { folder: null, revision: null, digest: null, source: null, tampered: null, tools: new Map(), shadows: [], names: [] };
const classes = [{ class: 'mutation', metric: 'mutant-survived', unit: 'findings', direction: 'lower' }];

function fixture(t, { baselineMode = 'affected', resultMode = baselineMode, complete = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-mutation-baseline-2656-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const baselineDir = [path.join(root, 'baseline')];
  const reportDir = path.join(root, 'report');
  fs.mkdirSync(baselineDir[0]);
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  const file = path.join(baselineDir[0], 'mutmut.json');
  const reading = { commit: 'abc1234', date: '2026-12-22', version: '1', config: null, scope: { mode: baselineMode } };
  fs.writeFileSync(file, formatBaseline({ tool: 'mutmut', mode: 'enforce', rules: { 'mutant-survived': 9 }, reportOnly: {}, reading }));
  const result = {
    status: 'ok', version: '1', config: null, scope: { mode: resultMode }, classes,
    rules: { 'mutant-survived': { count: 2, places: ['src/a.py:3', 'src/a.py:7'] } },
    metrics: { caught: 8, survived: 2, unviable: 0, timed_out: 0, skipped: 0, failed: 0, sample: resultMode === 'full' ? 'whole' : 'changed', complete, baseline: 'passed' },
  };
  fs.writeFileSync(path.join(reportDir, 'static/mutmut.json'), JSON.stringify(result));
  return { reportDir, baselineDir, file };
}

// protects: an approved sample change lowering a mutation baseline from only part of its sample (integration)
for (const named of [false, true]) {
  for (const baselineMode of ['affected', 'full']) {
    test(`[2656-87f40b] --update --raise keeps an incomplete sample's baseline with ${named ? 'a named tool' : 'no tool named'} and baseline mode ${baselineMode}`, (t) => {
      const f = fixture(t, { baselineMode, resultMode: 'affected', complete: false });
      const before = fs.readFileSync(f.file, 'utf8');
      update({ ...f, tools: named ? ['mutmut'] : null, raise: true, record: {}, run: RUN });
      assert.equal(readBaseline(f.baselineDir, 'mutmut').rules['mutant-survived'], 9, '--raise cannot waive an incomplete sample');
      assert.equal(fs.readFileSync(f.file, 'utf8'), before, 'an incomplete sample rewrites no baseline or reading');
      const complete = fixture(t, { baselineMode, resultMode: 'affected', complete: true });
      const done = update({ ...complete, tools: named ? ['mutmut'] : null, raise: true, record: {}, run: RUN });
      assert.equal(done.ok, true);
      assert.equal(readBaseline(complete.baselineDir, 'mutmut').rules['mutant-survived'], 2, 'a complete approved sample can be taken');
    });
  }
}

// protects: a release silently passing over an enforced mutation tool instead of naming it and its reason (integration)
for (const complete of [true, false]) {
  test(`[2656-554fdc] the release log and PR name a mutation baseline skipped for ${complete ? 'another sample' : 'an incomplete sample'}`, (t) => {
    const f = fixture(t, { baselineMode: 'full', resultMode: complete ? 'affected' : 'full', complete });
    const before = fs.readFileSync(f.file, 'utf8');
    const lowering = { run: RUN, ...releaseLowering({ ...f, record: {}, run: RUN }) };
    assert.deepEqual(lowering.lowered, []);
    assert.equal(fs.readFileSync(f.file, 'utf8'), before);
    const why = complete ? /mutmut[^\n]*another kind of sample/i : /mutmut[^\n]*incomplete/i;
    assert.match(releaseLines(lowering).join('\n'), why, 'the release log names the skipped enforced tool and reason');
    assert.match(releaseSection(lowering), why, 'the release PR names the skipped enforced tool and reason');
  });
}

// protects: whole-code mutation slack blocking a release after its earlier car sample could not lower it (integration)
test('[2656-554fdc] whole-code mutation slack passes a release and prints how to lower it', (t) => {
  const f = fixture(t, { baselineMode: 'full' });
  const v = verdict({ ...f, release: true, adapters, record: { classes: {}, problem: null } });
  assert.equal(v.tools[0].state, 'ok');
  assert.deepEqual(v.tools[0].increases, []);
  assert.equal(v.verdict, 'PASSED', 'whole-code mutation slack is advisory at release');
  const log = logLines(v, { run: RUN }).join('\n');
  assert.match(log, /mutant-survived/);
  assert.match(log, /\b9\b/);
  assert.match(log, /\b2\b/);
  assert.match(log, /ratchet\.mjs --update mutmut --run /);
  assert.ok(log.includes(RUN), 'the lowering command names this run');
});
