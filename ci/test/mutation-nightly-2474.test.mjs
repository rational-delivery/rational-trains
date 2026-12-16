import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

import { night } from '../mutation-nightly.mjs';
import { nightOf, writeJson } from '../static/mutator.mjs';

const HOURS = 8;
const BUDGET = HOURS * 3_600_000;
const SOURCES = Array.from({ length: 12 }, (_, i) => `lib/m${i}.mjs`);
const SHARE = SOURCES.filter((file) => nightOf(file, 2) === 0);
const OTHER = SOURCES.filter((file) => nightOf(file, 2) === 1);
const LONG = SHARE[0];
const REASON = 'stopped by the limit';
const COUNTS = { sites: 2, killed: 1, survived: 1, uncovered: 0 };

// The storage field for exclusions is private; its persisted per-file kind and reason are the contract.
function holding(document, file) {
  return Object.values(document).find((value) => value && typeof value === 'object' && typeof value[file]?.reason === 'string')?.[file];
}

function harness(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2474-night-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 16) });
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  const tick = (ms) => {
    elapsed += ms;
    t.mock.timers.tick(ms);
  };
  const ledger = path.join(root, 'ledger.json');
  const out = path.join(root, 'report.json');
  const calls = [];

  // The same whole-code manifest as the real mutator, with a clock-controlled timeout or completed files.
  async function launch({ stopAt, duration = BUDGET } = {}) {
    const printed = [];
    const mutate = async (argv) => {
      const { values } = parseArgs({ args: argv, options: {
        whole: { type: 'boolean' }, report: { type: 'string' }, share: { type: 'string' }, night: { type: 'string' },
        hours: { type: 'string' }, out: { type: 'string' }, file: { type: 'string', multiple: true },
      } });
      const files = values.file;
      calls.push(files);
      assert.equal(Number(values.hours), HOURS);
      const manifest = { commit: null, share: { night: Number(values.night) - 1, of: Number(values.share) },
        inventory: files, completed: [], pending: {}, perFile: {}, findings: [], finished: false };
      for (const [i, file] of files.entries()) {
        if (file === stopAt) {
          tick(duration);
          manifest.pending[file] = { kind: 'limit', reason: REASON };
          for (const later of files.slice(i + 1)) manifest.pending[later] = { kind: 'limit', reason: `not started: the limit was reached at ${file}` };
          writeJson(values.out, manifest);
          break;
        }
        tick(1);
        manifest.completed.push(file);
        manifest.perFile[file] = { ...COUNTS };
        manifest.findings.push({ rule: 'mutant-survived', severity: 'warning', file, line: 1, description: '+ -> - in fixture' });
        writeJson(values.out, manifest);
      }
      writeJson(values.out, { ...manifest, finished: true });
      return 0;
    };
    const code = await night({ ledger, out, root, report: '/fake/coverage', share: 2, hours: HOURS,
      sources: SOURCES, mutate, print: (line) => printed.push(line) });
    return { code, printed: printed.join('\n'), ledger: JSON.parse(fs.readFileSync(ledger, 'utf8')), out: JSON.parse(fs.readFileSync(out, 'utf8')) };
  }
  return { launch, calls };
}

test('[2474-41c9a6] a first file that consumes the full budget is red and persisted as too-long without any completed files', async (t) => {
  const h = harness(t);
  const first = await h.launch({ stopAt: LONG });
  assert.deepEqual(h.calls, [SHARE], 'the timeout occurred in the first file of a multi-file share');
  assert.equal(first.code, 1, 'a whole night lost to one file must be red, so the launcher notifies');
  assert.deepEqual([first.ledger.night, first.ledger.pass, first.ledger.done], [0, 1, {}]);
  const exclusion = holding(first.ledger, LONG);
  assert.equal(exclusion?.kind, 'too-long');
  assert.ok(exclusion.reason.includes(REASON), 'keep the original timeout reason');
  assert.equal(first.out.complete, false);
  assert.deepEqual(first.out.perFile, {});
  assert.equal(holding(first.out, LONG)?.reason, exclusion.reason, 'the report retains the exclusion and its reason');
  assert.ok(first.printed.includes(LONG) && first.printed.includes(exclusion.reason));
  assert.match(first.printed, new RegExp(`0 of ${SHARE.length} files finished`));
  for (const file of SHARE.slice(1)) assert.equal(first.ledger.pending[file].kind, 'limit', 'unstarted files remain retryable');
});

test('[2474-41c9a6] consecutive nights skip the excluded file, retain its reason, finish the rest before advancing and retry it next pass', async (t) => {
  const h = harness(t);
  const first = await h.launch({ stopAt: LONG });
  const second = await h.launch({ stopAt: SHARE[2], duration: BUDGET - 1 });
  assert.deepEqual(h.calls[1], SHARE.slice(1), 'the next night starts past the too-long file');
  assert.deepEqual([second.ledger.night, second.ledger.pass], [0, 1], 'another unfinished file keeps this share in place');
  assert.deepEqual(Object.keys(second.ledger.done), [SHARE[1]], 'the excluded file never counts as mutated');
  assert.deepEqual(Object.keys(second.out.perFile), [SHARE[1]]);
  assert.equal(second.out.complete, false);
  const exclusion = holding(second.ledger, LONG);
  assert.equal(exclusion?.kind, 'too-long');
  assert.equal(exclusion.reason, holding(first.ledger, LONG).reason, 'the reason survives another budget-limited night');
  assert.equal(holding(second.out, LONG)?.reason, exclusion.reason);
  assert.equal(second.ledger.pending[SHARE[2]].kind, 'limit', 'a file reached after completed work is not excluded');

  const third = await h.launch();
  assert.deepEqual(h.calls[2], SHARE.slice(2), 'only the unfinished, nonexcluded files retry');
  assert.equal(third.ledger.night, 1, 'advance after every other file in the share finishes');
  assert.equal(third.ledger.pass, 1);
  assert.deepEqual(Object.keys(third.ledger.done), SHARE.slice(1));
  assert.deepEqual(Object.keys(third.out.perFile), SHARE.slice(1));
  assert.equal(third.out.complete, false, 'a share with an excluded file is never reported fully completed');
  assert.match(third.printed, new RegExp(`${SHARE.length - 1} of ${SHARE.length} files finished`));
  assert.doesNotMatch(third.printed, /, the share complete(?:\n|$)/);
  assert.equal(holding(third.out, LONG)?.reason, exclusion.reason);
  assert.equal(holding(third.ledger, LONG)?.reason, exclusion.reason, 'retain the exclusion for the entire pass');

  const fourth = await h.launch();
  assert.deepEqual(h.calls[3], OTHER);
  assert.deepEqual([fourth.ledger.night, fourth.ledger.pass, fourth.ledger.done], [0, 2, {}]);
  assert.equal(fourth.ledger.passed.files, SOURCES.length - 1, 'the pass counts only actually mutated files');
  assert.equal(fourth.ledger.passed.survived, SOURCES.length - 1, 'survivors count only completed files');

  const fifth = await h.launch();
  assert.deepEqual(h.calls[4], SHARE, 'the next pass makes the excluded file eligible again');
  assert.equal(fifth.code, 0);
  assert.equal(fifth.out.complete, true);
  assert.deepEqual(Object.keys(fifth.out.perFile), SHARE);
  assert.equal(holding(fifth.ledger, LONG), undefined, 'no stale timeout after a successful retry');
});
