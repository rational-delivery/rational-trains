// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main as carEvidence } from '../car-evidence.mjs';
import { main as ciStatus } from '../ci-status.mjs';
import { rowsFor, RUNNER_SINCE, testRunEnvelope } from '../../quality/write-test-run.mjs';

const X = 'abc1234'.padEnd(40, '0');
const BRANCH = 'feat/2168-ci-runner';
const FORGE = 'forge-of-2168';
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const cacheFile = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2168-ci-'));
  made.push(dir);
  return path.join(dir, 'cloud-test', 'feat-2168-ci-runner.json');
};
const SOURCE = Object.freeze({ kind: 'ci', checks: Object.freeze(['test']), timeoutMinutes: 30, host: FORGE });
const host = () => [{ name: 'test', sha: X, state: 'passed', conclusion: 'success', url: 'https://ci.example/test' }];
const quiet = { print: () => {}, warn: () => {}, say: () => {} };

/** The record either entrypoint left, and the journal's run row and released result file read from it. @param {string} file */
function readBack(file) {
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  const rows = rowsFor({ cache: file, pr: 2168 });
  return { record, row: rows.runs[0], file: testRunEnvelope(rows, { repo: 'example-owner/example-product', version: RUNNER_SINCE }).rows.test_runs[0] };
}

// protects: [2168-75edba] a CI reading whose record, row or result file says nothing of where its tests ran
test('[2168-75edba] both CI entrypoints write runner ci on the declared forge into the shared cache, and the run row and result file carry it', async () => {
  const fromStatus = cacheFile();
  assert.equal(await ciStatus(['--sha', X, '--branch', BRANCH], { ...quiet, source: () => SOURCE, host, cacheOf: async () => fromStatus }), 0);
  const fromEvidence = cacheFile();
  const io = { ...quiet, source: () => SOURCE, git: (/** @type {string[]} */ args) => ({ 'branch --show-current': BRANCH, 'rev-parse HEAD': X })[args.join(' ')], prOf: () => ({ number: 2168, head: X }), host, clock: { now: () => 0, sleep: async () => assert.fail('a settled reading never waits') }, cacheOf: () => fromEvidence, writeRun: async () => ({ ok: true, runId: 'r' }) };
  assert.equal(await carEvidence([], io), 0);
  for (const [what, file] of [['ci-status.mjs --branch', fromStatus], ['car-evidence.mjs', fromEvidence]]) {
    const { record, row, file: put } = readBack(file);
    assert.deepEqual([record.source, record.runner, record.runnerLocation], ['ci', 'ci', FORGE], what);
    assert.deepEqual([row.source, row.runner, row.runner_location, row.fell_back_from], ['ci', 'ci', FORGE, null], what);
    assert.deepEqual([put.runner, put.runner_location], ['ci', FORGE], what);
  }
});
