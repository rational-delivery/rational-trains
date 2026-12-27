// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { pathTrips, predictTrips } from '../../train/tripwire-scope.mjs';
import { espreeAt } from '../static/comment-only.mjs';

const ROOT = systemRoot();
const QUEUE = /^train\/(?:release-queue|queue-[^/]+)\.mjs$/;
const FROM = /^(?:Import|ExportNamed|ExportAll)Declaration$|^ImportExpression$/;
const espree = espreeAt(ROOT);

/** The relative modules a file imports at run time: a JSDoc type is a comment, so the parser leaves it out. @param {string} file @returns {string[]} */
function importsOf(file) {
  /** @type {Set<string>} */
  const found = new Set();
  const walk = (/** @type {any} */ node) => {
    if (FROM.test(node.type) && typeof node.source?.value === 'string' && node.source.value.startsWith('.')) found.add(path.posix.join(path.posix.dirname(file), node.source.value));
    for (const value of Object.values(node)) for (const child of [value].flat()) if (child && typeof child === 'object') walk(child);
  };
  walk(espree.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' }));
  return [...found].filter((f) => f.endsWith('.mjs') && fs.existsSync(path.join(ROOT, f)));
}

/** @type {Map<string, string[]>} */
const read = new Map();

/** Every module `file` reaches, itself not counted. @param {string} file */
function reachOf(file) {
  const seen = new Set([file]);
  for (const f of seen) {
    if (!read.has(f)) read.set(f, importsOf(f));
    for (const next of read.get(f) ?? []) seen.add(next);
  }
  return [...seen].slice(1);
}

// protects: a reviewer importing the queue again, for a parser or a report (integration)
test('[2119-5d982b] no module of cloud-reviewer/ imports the release queue or one of its queue-* modules', () => {
  const files = fs.readdirSync(path.join(ROOT, 'cloud-reviewer'), { recursive: true, encoding: 'utf8' }).map((f) => `cloud-reviewer/${f}`).filter((f) => f.endsWith('.mjs') && !/\/(?:test|node_modules)\//.test(f));
  assert.ok(files.includes('cloud-reviewer/car-report.mjs'));
  assert.deepEqual(files.flatMap((f) => importsOf(f).filter((i) => QUEUE.test(i)).map((i) => `${f} imports ${i}`)), []);
});

// protects: the queue coming back into a reviewer's reach through a module between them (integration)
test("[2119-a6c5f6] the car report reaches under 200 files, Sonnet's runner under 160, and no reviewer the release queue", () => {
  const [report, runner, verify] = ['car-report', 'claude-pr', 'verify-findings'].map((f) => reachOf(`cloud-reviewer/${f}.mjs`));
  assert.ok(report.length < 200, `car-report.mjs reaches ${report.length}`);
  assert.ok(runner.length < 160, `claude-pr.mjs reaches ${runner.length}`);
  for (const reach of [report, runner, verify]) {
    assert.ok(reach.includes('lib/car-issue.mjs'));
    assert.ok(!reach.includes('train/release-queue.mjs'));
  }
});

// protects: the lock's reading or the queue's decision loading the other side again (integration)
test('[2119-f807d3] the reports reach no module of the queue, and the queue still decides on their reading', () => {
  assert.deepEqual(reachOf('train/locked-reports.mjs').filter((f) => QUEUE.test(f)), []);
  assert.ok(importsOf('train/queue-locked-tests.mjs').includes('train/locked-reports.mjs'));
  assert.ok(importsOf('train/release-queue.mjs').includes('train/queue-locked-tests.mjs'));
});

// protects: a later car changing the code that left queue-*.mjs past the tripwire (unit)
test('[2119-778bf6] a change of a module that took the queue\'s code trips the merge policy as queue-locked-tests.mjs does, at the root and in a copy', () => {
  const moved = ['train/queue-locked-tests.mjs', 'train/locked-reports.mjs', 'lib/car-issue.mjs', 'lib/paths-of-tests.mjs'];
  for (const prefix of ['', 'rational-trains/']) {
    const where = { prefix, migrations: null, extra: [] };
    assert.deepEqual(moved.map((f) => pathTrips(where)(`${prefix}${f}`)), moved.map(() => 'policy'));
    assert.deepEqual(predictTrips({ touches: moved.map((f) => `${prefix}${f}`), decisions: null, ...where }).map((t) => t.kind), moved.map(() => 'policy'));
  }
});
