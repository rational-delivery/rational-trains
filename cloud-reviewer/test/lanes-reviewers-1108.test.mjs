import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFocus, reviewReading } from '../claude-pr.mjs';
import { finishTrain, postedBefore, postMark } from '../lib/train-run.mjs';

const NONE = 'FAIL (reviewed without reading any file)';
const round = (o = {}) => ({ gate: 'PASS (no findings)', readable: 2, changedRead: 2, changedFiles: ['a.js', 'b.js'], costUsd: 0.4, seconds: 30, ...o });
const standIn = (...answers) => {
  const focuses = [];
  const review = async (focus) => (focuses.push(focus), answers[focuses.length - 1]);
  return { review, focuses };
};

// protects: a Sonnet round that read no file recorded as the car's gate, so the conductor re-runs it by hand (#1108)
test('#1108 a Sonnet round with 0 files read is run once more with --focus naming the changed files', async () => {
  const s = standIn(round({ gate: NONE, changedRead: 0 }), round());
  const said = [];
  const r = await reviewReading(s.review, { reviewer: 'sonnet', focus: 'the money path', say: (l) => said.push(l) });
  assert.deepEqual(s.focuses, ['the money path', readFocus(['a.js', 'b.js'], 'the money path')]);
  assert.match(s.focuses[1], /^the money path\. Open each changed file with Read before you judge it: a\.js, b\.js$/);
  assert.equal(r.gate, 'PASS (no findings)');
  assert.equal(r.costUsd, 0.8);
  assert.deepEqual(r.rerun, { gate: NONE, costUsd: 0.4, seconds: 30 });
  assert.match(said[0], /run once more with --focus naming the changed files \(2\)/);
});

// protects: the gate's rule loosened by the re-run, or a run that cannot read re-run without end
test('#1108 the re-run is once, Sonnet only, and only for a round that read nothing', async () => {
  const twice = standIn(round({ gate: 'FAIL (read none of the 2 changed files)', changedRead: 0 }), round({ gate: NONE, changedRead: 0 }));
  const r = await reviewReading(twice.review, { reviewer: 'sonnet', say() {} });
  assert.equal(twice.focuses.length, 2);
  assert.equal(r.gate, NONE, 'a second empty read still fails');
  for (const [reviewer, first] of [['deepseek', round({ gate: NONE, changedRead: 0 })], ['sonnet', round()], ['sonnet', round({ gate: 'FAIL (exit 1, result: error (API 429), empty answer)', changedRead: 0 })], ['sonnet', round({ gate: NONE, readable: 0, changedRead: 0, changedFiles: [] })]]) {
    const once = standIn(first);
    assert.equal(await reviewReading(once.review, { reviewer, say() {} }), first);
    assert.equal(once.focuses.length, 1, `${reviewer} ${first.gate}`);
  }
});

// protects: two starts of one close-out review posting it twice, its one finding as L1 and L2 (#1108)
test('#1108 two starts of one train review post one comment and record one run', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'train-post-1108-'));
  try {
    const comments = [];
    const ghPost = (args, body) => {
      if (args[0] === 'api') return comments.map((c) => JSON.stringify(c)).join('\n');
      comments.push({ url: `https://example.test/c#issuecomment-${comments.length + 1}`, body });
      return comments.at(-1).url;
    };
    let records = 0;
    const record = async () => ((records += 1), { run: null, file: null });
    const to = 'c'.repeat(40);
    const results = [{ pr: 901, merge: 'a'.repeat(40), title: 'x', gate: 'PASS', kept: [], dropped: [], usage: null, costUsd: 0.1 }];
    const start = () => finishTrain({ results, to, trainIssue: 9108, reviewer: 'claude', source: 'claude-train', model: 'm', effort: 'xhigh', title: 'Claude train review (m, xhigh)', letter: 'L', harnessLine: null, out, post: '9108', started: Date.now(), record, ghPost });
    await start();
    const again = await start();
    assert.equal(comments.length, 1);
    assert.equal(records, 1);
    assert.ok(comments[0].body.startsWith('### Claude train review'), 'its head as the status brief reads it');
    assert.ok(comments[0].body.endsWith(postMark('claude', to)));
    assert.equal(again.skipped, 'https://example.test/c#issuecomment-1');
    assert.equal(postedBefore('9108', postMark('claude', 'd'.repeat(40)), { ghPost }), null, 'another end is another run');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
