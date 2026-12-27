import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { prose, refsIn } from '../../move/issues.mjs';
import { SYSTEM_ISSUES } from '../../train/deployment.mjs';
import { TEMPLATE_DIR, TEMPLATES } from '../../lib/issue-templates.mjs';
import { releaseBody } from '../../train/train-release.mjs';
import { PUBLIC_SOURCE } from '../../lib/system-root.mjs';
import { scorecardSection } from '../../quality/history.mjs';
import { renderHistory } from '../../quality/summary.mjs';
import { relinkTrain, trainRun, trainSection } from '../../quality/train-reviews.mjs';

const read = (/** @type {string} */ name) => fs.readFileSync(path.join(systemRoot(), TEMPLATE_DIR, name), 'utf8');

// protects: a product's train issue whose "why" links lead to its own unrelated issues, or to a repository nobody there reads
test('the installed templates cite no bare #N, and every qualified reference is the system repository', () => {
  for (const name of TEMPLATES) {
    const text = read(name);
    assert.deepEqual(refsIn(text).refs, [], `${name} cites a bare #N, which GitHub links to the product's own issue`);
    const qualified = [...prose(text).matchAll(/([\w.-]+\/[\w.-]+)#\d+/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(qualified)].filter((repo) => repo !== SYSTEM_ISSUES), [], name);
  }
  assert.match(prose(read('autopilot-train.md')), new RegExp(`hands the merges over\\*\\* \\(${SYSTEM_ISSUES}#601\\)`));
});

// protects: the release PR, filed in the product, citing a system decision as the product's own issue
test("the release PR's bare references are the train and its cars, nothing else", () => {
  for (const kind of ['train', 'manual']) {
    const body = releaseBody({ train: 41, name: 'Proof', version: '1.0.3.0', branch: 'train/1.0.3', cars: [42, 43], kind });
    assert.deepEqual([...new Set(refsIn(body).refs)].sort(), [41, 42, 43], body);
  }
});

// protects: a product's Quality history linking a system page the product does not hold, or citing a system issue bare
test("the Quality history links the system's own pages and cites no bare #N but the product's own train", () => {
  const results = [{ pr: 101, merge: 'a'.repeat(40), title: 'a car', model: 'm', effort: 'high', gate: 'PASS', kept: [], dropped: [], stray: [], readable: 1, changedRead: 1, seconds: 60, costUsd: 0.5 }];
  const body = [
    renderHistory({ reviewers: [{ train_issue: '100', reviewer: 'sonnet', model: 'm', cars: '1', kept: '1' }] }),
    scorecardSection([{ train_issue: '100', released: true }]),
    trainSection(relinkTrain({ train: 100, runs: [trainRun({ reviewer: 'codex', results, runAt: '2026-10-15T01:00:00.000Z' })] })),
  ].join('\n');
  const pages = [...body.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/blob\/main\/docs\//g)].map((m) => m[1]);
  assert.equal(pages.length, 4, body);
  assert.deepEqual([...new Set(pages)], [PUBLIC_SOURCE]);
  assert.deepEqual([...new Set(refsIn(body).refs)], [100], body);
});
