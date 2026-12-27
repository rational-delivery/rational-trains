// A product's cloud run over a stand-in product: run-tests.sh's side jobs, run for real in bash with a stand-in pnpm,
// no network. Not a test file: the lanes run *.test.mjs only.
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { NAMES_ENV } from '../../lib/test-names.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from './fixtures/product.mjs';
import { checksBlock } from './fixtures/checks.mjs';

export const root = productRoot();
/** @param {string} rel */
export const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
/** @type {string[]} */
const made = [];
/** @param {string} prefix */
export const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

export const COMMIT = 'abcdef1234567';
export const SOURCE = 'example-owner/example-repo';

const STUB_LIB = ['lib/product.mjs', 'lib/release.mjs', 'lib/settings.mjs', 'lib/env-names.mjs', 'lib/pin.mjs', 'lib/system-root.mjs', 'settings.defaults.conf', 'ci/v8-lcov.mjs'];

/**
 * A product's checkout with a copy of this system; `stub`: one passing test per lane; `tests` false: no test/ folder.
 * @param {{ recorded?: boolean, stub?: boolean, tests?: boolean, conf?: string }} [options]
 */
export function product({ recorded = true, stub = false, tests = true, conf = '' } = {}) {
  const dir = tmp('rt-1810-product-');
  if (stub) {
    for (const file of STUB_LIB) fs.cpSync(path.join(systemRoot(), file), path.join(dir, 'rational-trains', file));
    fs.writeFileSync(path.join(dir, 'rational-trains/lib/test-names.mjs'), '');
    for (const lane of ['cloud-reviewer', 'ci']) {
      fs.mkdirSync(path.join(dir, `rational-trains/${lane}/test`), { recursive: true });
      fs.writeFileSync(path.join(dir, `rational-trains/${lane}/test/a.test.mjs`), "import { test } from 'node:test';\ntest('a', () => {});\n");
    }
  } else {
    copySystem(path.join(dir, 'rational-trains'), { tests });
  }
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'site', scripts: { build: 'astro build' } }));
  fs.writeFileSync(path.join(dir, 'app/package.json'), JSON.stringify({ name: 'site', scripts: {} }));
  fs.writeFileSync(path.join(dir, 'rational-trains.product.conf'), `RT_APP_DIR=app\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_TEST_COMMAND=none\n${conf}`);
  if (recorded) copyIntegrity(dir, '--write', '--source', SOURCE, '--commit', COMMIT);
  return dir;
}

/** copy-integrity.mjs as a command, from `dir`'s own copy. @param {string} dir @param {...string} args */
export function copyIntegrity(dir, ...args) {
  const r = spawnSync(process.execPath, ['rational-trains/ci/copy-integrity.mjs', ...args, '--root', dir], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir } });
  assert.ok([0, 1].includes(r.status ?? -1), r.stderr);
  return r;
}

/**
 * run-tests.sh's lane decision and side jobs (`system_lane() {` to `side=$!`) over `dir`, with a stand-in pnpm.
 * @param {string} dir @param {Record<string, string>} env
 */
export function side(dir, env) {
  const lines = read(`${systemPrefix()}ci/run-tests.sh`).split('\n');
  const from = lines.indexOf('system_lane() { # system_lane <name> <test dir>');
  const to = lines.indexOf('side=$!');
  const decision = lines.find((l) => l.startsWith('system_lanes=$('));
  assert.ok(from >= 0 && to > from && decision);
  const bin = tmp('rt-1810-bin-');
  fs.writeFileSync(path.join(bin, 'pnpm'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  const report = path.join(dir, 'report');
  fs.mkdirSync(report, { recursive: true });
  const code = `set -uo pipefail\nsrc=${JSON.stringify(dir)}\nrt=rational-trains\napp=app\npm=pnpm\n${decision}\n${checksBlock()}\n${lines.slice(from, to + 1).join('\n')}\nwait "$side"\nwait "$format"\necho "$system_lanes" > report/system-lanes\n`;
  const out = spawnSync('bash', ['-c', code], { cwd: dir, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, ...NAMES_ENV, ...env } });
  assert.equal(out.status, 0, out.stderr);
  /** @param {string} f */
  const at = (f) => (fs.existsSync(path.join(report, f)) ? fs.readFileSync(path.join(report, f), 'utf8').trim() : null);
  return { report, statuses: Object.fromEntries(['reviewer', 'ci', 'smoke', 'copy'].map((s) => [s, at(`${s}.status`)])), systemLanes: at('system-lanes'), at };
}

/** report.mjs's environment as run-tests.sh sets it. @param {Record<string, string | null>} statuses @param {Record<string, string>} [extra] */
export const summaryEnv = (statuses, extra = {}) => ({ LINT_STATUS: 'absent', FORMAT_STATUS: 'absent', TYPECHECK_STATUS: 'absent', REVIEWER_STATUS: statuses.reviewer, CI_STATUS: statuses.ci, SUITE_COMMAND: 'none', VITEST_STATUS: 'none', RUN_SECONDS: '10', ...extra });
export const options = () => ({ baselineDir: tmp('rt-1810-baseline-'), changed: null, release: false, typingContext: null });
