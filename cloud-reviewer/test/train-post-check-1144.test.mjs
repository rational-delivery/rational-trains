import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { finishTrain, postMark } from '../lib/train-run.mjs';

const to = 'c'.repeat(40);
const results = () => [{ pr: 901, merge: 'a'.repeat(40), title: 'x', gate: 'PASS', kept: [], dropped: [], usage: null, costUsd: 0.1 }];
const finish = (out, ghPost, record) => finishTrain({ results: results(), to, trainIssue: 9144, reviewer: 'claude', source: 'claude-train', model: 'm', effort: 'xhigh', title: 'Claude train review (m, xhigh)', letter: 'L', harnessLine: null, out, post: '9144', started: Date.now(), record, ghPost });

const inTmp = async (/** @type {(out: string) => Promise<void>} */ body) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'train-post-1144-'));
  try {
    await body(out);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
};

// protects: a gh error in the duplicate check losing a train review that ran, its record and report.md (#1144)
test('#1144 a failed duplicate check still records the run, writes report.md and posts, and says the post was not checked', () =>
  inTmp(async (out) => {
    const comments = [];
    const ghPost = (args, body) => {
      if (args[0] === 'api') throw new Error('gh: HTTP 502');
      comments.push(body);
      return 'https://example.test/c#issuecomment-1';
    };
    let records = 0;
    const done = await finish(out, ghPost, async () => ((records += 1), { run: null, file: null }));
    assert.equal(records, 1);
    assert.ok(fs.readFileSync(path.join(out, 'report.md'), 'utf8').startsWith('### Claude train review'));
    assert.equal(comments.length, 1);
    assert.ok(comments[0].endsWith(postMark('claude', to)));
    assert.match(done.postUnchecked, /HTTP 502/);
    assert.equal(done.skipped, undefined);
  }));

// protects: a gh that fails for the post too still keeps the record and report.md the review made (#1144)
test('#1144 when the post fails after a failed check, the record and report.md are kept', () =>
  inTmp(async (out) => {
    let records = 0;
    const ghPost = () => {
      throw new Error('gh: not logged in');
    };
    await assert.rejects(finish(out, ghPost, async () => ((records += 1), { run: null, file: null })), /not logged in/);
    assert.equal(records, 1);
    assert.ok(fs.existsSync(path.join(out, 'report.md')));
  }));
