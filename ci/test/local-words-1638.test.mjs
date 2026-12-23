import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderStatus } from '../../quality/ride.mjs';
import { qualityGaps, QUALITY_GAPS, writesHere } from '../../train/ops/core/quality.mjs';

const PAGE = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../train/ops/index.html'), 'utf8');
const answer = (write) => ({ ok: true, data: { journal: { store: 'sqlite', write } } });

// protects: a cloud deployment reading its SQLite cache keeps the cloud words; only a journal written here drops them
test('[1638-064f7b] the page reads the deployment from the write store the MCP names, never from the read store', () => {
  assert.equal(writesHere({ calls: { tests_trend: answer('sqlite') } }), true);
  assert.equal(writesHere({ calls: { tests_trend: answer('bigquery') } }), false);
  assert.equal(writesHere({ calls: { status: { ok: true, data: {} }, tests_trend: answer('sqlite') } }), true, 'an answer with no journal is skipped');
  assert.equal(writesHere({ calls: {} }), false, 'unread is the cloud wording, as before');
});

// protects: the Trains column, the Cost per car legend and the Tests chart's heading say tests, not cloud tests, on this machine
test("[1638-064f7b] the page's test words follow on_machine: the Trains column, the Cost per car legend, the Tests by day heading", () => {
  assert.match(PAGE, /const testsWord = \(\) => \(V\.on_machine \? 'tests' : 'cloud tests'\);/);
  assert.equal(PAGE.match(/'cloud tests'/g)?.length, 1, 'cloud tests is said only through testsWord');
  assert.match(PAGE, /<th class="num">\$\{testsWord\(\)\}<\/th><th title="reviews and tests, at API prices">reviews and tests<\/th>/);
  assert.match(PAGE, /\['test_usd', testsWord\(\), 'var\(--amber\)'\]/);
  assert.match(PAGE, /\$\{d\.costs \? ` · \$\{testsWord\(\)\} \$\{sumOf\(d\.costs\.test, /);
  assert.match(PAGE, /\$\{V\.on_machine \? 'Tests' : 'Tests in the cloud'\}, by day/);
});

// protects: a close-out without Google Cloud has a step 0 that does not call cloud-sweep.sh, in both copies of the template
test('[1638-ffeebb] close-out step 0 names the local layout check, ops-layout.mjs, in both copies of the template', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const steps = ['.github/ISSUE_TEMPLATE/train-close-out.md', 'train/setup/templates/train-close-out.md'].map((file) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    return text.slice(text.indexOf('**0. '), text.indexOf('  - **P1 and P2:**', text.indexOf('**0. ')));
  });
  assert.equal(steps[0], steps[1]);
  const local = steps[0].slice(steps[0].indexOf('**Without Google Cloud**'));
  assert.match(local, /RT_GCP_PROJECT=none/);
  assert.match(local, /`node rational-trains\/ci\/ops-layout\.mjs --out <dir>\n\s+--playwright <the folder playwright is installed in>`/);
  assert.doesNotMatch(local.slice(local.indexOf('`node rational-trains/ci/ops-layout')), /cloud-sweep\.sh/);
});

// protects: on this machine the status comment's test summary and Cost so far keep every amount and unknown, with no Cloud Build words
test('[1638-6d6310] the local train status names its test cost "tests" in both lines and keeps the cloud wording elsewhere', () => {
  const cars = [{ issue: 81, title: 'Words', state: 'OPEN', pr: 91, tests: [{ run_id: 'r1', verdict: 'PASSED', cost_usd: 0.2 }, { run_id: 'r2', verdict: 'FAILED', cost_usd: null }], reviews: { sonnet: { kept: 1, real: 1, false: 0, rounds: 1, cost: 0.5 } } }];
  const lines = (onMachine) => renderStatus({ train: 80, repoUrl: 'https://github.com/o/r', cars, updated: '2026-11-29T12:00:00Z', onMachine }).split('\n');
  const here = lines(true);
  assert.ok(here.includes('**Tests on this machine:** 2 runs, 1 passed (50%) · tests $0.20 + 1 unknown'), here.join('\n'));
  assert.match(here.find((l) => l.startsWith('**Cost so far:**')), /^\*\*Cost so far:\*\* Sonnet \$0\.50 \(.+\) · tests \$0\.20 \+ 1 unknown$/);
  assert.doesNotMatch(here.join('\n'), /Cloud Build|in the cloud|billing export/);
  const cloud = lines(false);
  assert.ok(cloud.includes("**Tests in the cloud:** 2 runs, 1 passed (50%) · Cloud Build $0.20 + 1 unknown (each run's billed minutes at the catalogue rate; the billing export has no per-build line)"));
  assert.match(cloud.find((l) => l.startsWith('**Cost so far:**')), / · Cloud Build \$0\.20 \+ 1 unknown$/);
});

// protects: the billing rows stay the cloud's as they were, and each is marked, not dropped, on this machine
test("[1638-bd6aff] the billing gaps are kept unchanged in the cloud and marked ➖ not this deployment's on this machine", () => {
  assert.equal(qualityGaps(false), QUALITY_GAPS);
  const here = qualityGaps(true);
  assert.deepEqual(here.map((g) => g.view), QUALITY_GAPS.map((g) => g.view));
  for (const g of here) assert.ok(g.why.startsWith("➖ not this deployment's"), g.why);
});
