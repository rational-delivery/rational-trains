// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { laySnippet } from '../../lib/pin-line.mjs';
import { callersOf } from '../pin-callers.mjs';
import { putAll } from './fixtures/laid-release.mjs';

const CALL = 'node rational-trains/ci/gate.mjs';
const pad = (text, n) => text.split('\n').map((line) => `${' '.repeat(n)}${line}`).join('\n');
const script = `  script:\n    - |\n${pad(laySnippet(), 6)}\n    - ${CALL}\n`;
const workflow = (steps) => `on: push\njobs:\n  gate:\n    runs-on: ubuntu-latest\n    steps:\n${steps}`;
const layStep = `      - run: |\n${pad(laySnippet(), 10)}\n`;

function read(t, text, file = '.gitlab-ci.yml') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-callers-2802-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  putAll(root, { [file]: text });
  execFileSync('git', ['init', '-q', root], { stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSync('git', ['-C', root, 'add', '--', file], { stdio: ['ignore', 'pipe', 'pipe'] });
  return callersOf(root);
}

function expectCall(t, text, state, { file = '.gitlab-ci.yml', needle = CALL } = {}) {
  const got = read(t, text, file);
  const line = text.slice(0, text.lastIndexOf(needle)).split('\n').length;
  assert.deepEqual(got[state].map((c) => [c.file, c.line]), [[file, line]], JSON.stringify(got));
  assert.equal(got[state === 'ready' ? 'blockers' : 'ready'].length, 0, JSON.stringify(got));
}

// protects: CI called ready although inherited setup moves the lay into another folder (integration)
for (const [name, before] of [
  ['legacy top level', 'before_script:\n  - cd apps\n'],
  ['default', 'default:\n  before_script:\n    - cd apps\n'],
  ['extends', '.base:\n  before_script:\n    - cd apps\n'],
]) {
  test(`[2802-4bb0bf] ${name} before_script changing folder blocks a job with its own lay snippet`, (t) => {
    expectCall(t, `${before}gate:\n${name === 'extends' ? '  extends: .base\n' : ''}${script}`, 'blockers');
  });
}

test('[2802-4bb0bf] unresolved extends does not prove a job even with a lay in its own script', (t) => {
  expectCall(t, `include: remote-template.yml\ngate:\n  extends: .external\n${script}`, 'blockers');
});

test('[2802-4bb0bf] a job before_script overrides the inherited directory change', (t) => {
  for (const before of ['before_script:\n  - cd apps\n', 'default:\n  before_script:\n    - cd apps\n']) {
    expectCall(t, `${before}gate:\n  before_script: []\n${script}`, 'ready');
  }
});

const defaultLay = `default:\n  before_script:\n    - |\n${pad(laySnippet(), 6)}\n`;
for (const [name, inherit] of [
  ['false inline', '  inherit: { default: false }\n'],
  ['allowlist inline', '  inherit: { default: [image] }\n'],
  ['false block', '  inherit:\n    default: false\n'],
  ['allowlist block', '  inherit:\n    default:\n      - image\n'],
]) {
  test(`[2802-1e5a08] ${name} excludes a lay present only in default.before_script`, (t) => {
    expectCall(t, `${defaultLay}gate:\n${inherit}  script:\n    - ${CALL}\n`, 'blockers');
  });
}

test('[2802-1e5a08] an inherited default lay proves the call when before_script is allowed', (t) => {
  for (const inherit of ['', '  inherit:\n    default: true\n', '  inherit:\n    default:\n      - before_script\n']) {
    expectCall(t, `${defaultLay}gate:\n${inherit}  script:\n    - ${CALL}\n`, 'ready');
  }
});

// protects: an inline checkout erasing the laid folder without holding the following call (integration)
test('[2802-29f49f] an inline checkout after the lay blocks the following call', (t) => {
  const call = `      - run: ${CALL}\n`;
  expectCall(t, workflow(`      - { uses: actions/checkout@v4 }\n${layStep}${call}`), 'ready', { file: '.github/workflows/ci.yml' });
  expectCall(t, workflow(`${layStep}      - { uses: actions/checkout@v4 }\n${call}`), 'blockers', { file: '.github/workflows/ci.yml' });
});

// protects: a whole path segment without a trailing slash escaping the pin's CI check (integration)
for (const [name, step, needle] of [
  ['workspace working-directory', '      - run: pwd\n        working-directory: ${{ github.workspace }}/rational-trains\n', 'working-directory:'],
  ['npm prefix', '      - run: npm ci --prefix rational-trains\n', 'npm ci'],
  ['make directory', '      - run: make -C rational-trains\n', 'make -C'],
  ['cwd', '      - uses: acme/run@v1\n        with:\n          cwd: rational-trains\n', 'cwd:'],
]) {
  test(`[2802-53beed] ${name} without a trailing slash is a call`, (t) => {
    expectCall(t, workflow(step), 'blockers', { file: '.github/workflows/ci.yml', needle });
  });
}

test('[2802-53beed] addresses, other repositories, installed releases and rational-trains.env are not calls', (t) => {
  const text = workflow([
    '      - uses: acme/rational-trains/lint@v1',
    '      - uses: acme/rational-trains@v1',
    '      - run: cat rational-trains.env',
    '      - run: curl https://example.com/acme/rational-trains',
    '      - run: curl https://example.com/acme/rational-trains/releases/latest',
    '      - run: node ~/.local/share/rational-trains/versions/0.9.1/rational-trains/ci/gate.mjs',
    '',
  ].join('\n'));
  assert.deepEqual(read(t, text, '.github/workflows/ci.yml'), { blockers: [], notices: [], ready: [] });
});
