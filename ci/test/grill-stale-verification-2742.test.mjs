import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { applyRun, subjectOf } from '../../train/grill.mjs';

// protects: [2742-38c7c3] a previous grill's same-numbered verification editing the new plan (integration)
function verifiedRun(t, verifiedAt) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'grill-stale-2742-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  fs.mkdirSync(path.join(folder, 'brief'));
  fs.writeFileSync(path.join(folder, 'answer.md'), '## Findings\n### G1 [P1] #601: new finding\n## Verdict\nGO WITH CHANGES\n');
  fs.writeFileSync(path.join(folder, 'verified.md'), JSON.stringify([
    { id: 'G1', title: 'finding', verdict: 'CONFIRMED', severity: 'P1', edit: { on: 601, mode: 'after', anchor: 'The plan.', text: 'Verified correction.' } },
  ]));
  fs.utimesSync(path.join(folder, 'verified.md'), verifiedAt, verifiedAt);
  fs.utimesSync(path.join(folder, 'answer.md'), 2_000, 2_000);
  const writes = [];
  const store = { read: () => 'The plan.', write: (...args) => writes.push(args), comment: (...args) => writes.push(args) };
  const apply = () => applyRun({ folder, subject: subjectOf('car:601'), runner: 'Codex, high', date: '2026-12-25', store });
  return { apply, writes };
}

test('[2742-38c7c3] apply refuses verification older than its answer before any edit or comment', (t) => {
  const run = verifiedRun(t, 1_000);
  let error;
  try {
    run.apply();
  } catch (caught) {
    error = caught;
  }
  assert.deepEqual(run.writes, [], 'stale verification must never edit the issue or post a comment');
  assert.ok(error instanceof Error, 'apply must refuse the stale verified.md');
  assert.match(error.message, /verified\.md/i);
  assert.match(error.message, /grill-brief\.mjs[^\n]*--verify/);
});

for (const verifiedAt of [2_000, 3_000]) {
  test(`[2742-38c7c3] verification at ${verifiedAt === 2_000 ? 'the same time as' : 'a later time than'} the answer remains applicable`, (t) => {
    const run = verifiedRun(t, verifiedAt);
    assert.doesNotThrow(run.apply);
    assert.equal(run.writes.length, 2, 'the verified edit and the summary are written');
    assert.match(run.writes[0][1], /Verified correction/);
  });
}
