// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { laySnippet } from '../../lib/pin-line.mjs';
import { callersOf } from '../pin-callers.mjs';
import { putAll } from './fixtures/laid-release.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-callers-edges-2802-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const GITLAB = '.gitlab-ci.yml';
const GITHUB = '.github/workflows/ci.yml';
const CALL = 'node rational-trains/ci/x.mjs';
const indented = (/** @type {string} */ text, /** @type {number} */ by) => text.split('\n').map((l) => `${' '.repeat(by)}${l}`).join('\n');
const LAY = `    - |\n${indented(laySnippet(), 6)}\n`;
const SCRIPT = `  script:\n${LAY}    - ${CALL}\n`;
const STEP = `      - run: |\n${indented(laySnippet(), 10)}\n`;
const workflow = (/** @type {string[]} */ ...steps) => `on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n${steps.map((s) => (s.endsWith('\n') ? s : `      - ${s}\n`)).join('')}`;

/** Each call the check found, by its state, and why it blocks. @param {string} text @param {string} file */
function said(text, file) {
  const root = fs.mkdtempSync(path.join(dir, 'product-'));
  putAll(root, { [file]: text });
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['-C', root, 'add', '-A']);
  const { blockers, ready } = callersOf(root);
  return { blockers: blockers.length, ready: ready.length, whys: blockers.map((b) => b.why).join('\n') };
}
/** @param {string} text @param {string} file @param {{ blockers?: number, ready?: number, why?: RegExp }} want */
function check(text, file, { blockers = 0, ready = 0, why = /^/ }) {
  const r = said(text, file);
  assert.deepEqual([r.blockers, r.ready], [blockers, ready], `${r.whys}\n${text}`);
  assert.match(r.whys, why, text);
}

// protects: a GitLab job proven by a lay step that a before_script of another job or file may have run in another folder (integration)
test('#2802 a before_script this file does not settle leaves a lay in the script unproven, and the reason says what does', () => {
  const unread = { blockers: 1, why: /give the job a before_script of its own/ };
  const cases = [
    `include: other.yml\ntest:\n${SCRIPT}`,
    `test:\n  extends: .elsewhere\n${SCRIPT}`,
    `.base: &base\n  before_script: [npm ci]\ntest:\n  <<: *base\n${SCRIPT}`,
    `default: { before_script: ['cd apps'] }\ntest:\n${SCRIPT}`,
    `.shared: &shared\n  retry: 1\ndefault:\n  <<: *shared\ntest:\n${SCRIPT}`,
    `.x: &x { default: false }\ntest:\n  inherit: *x\n${SCRIPT}`,
    `test:\n  before_script:\n    - !reference [.setup, before_script]\n${SCRIPT}`,
  ];
  for (const text of cases) check(text, GITLAB, unread);
  check(`include: other.yml\ntest:\n  before_script: []\n${SCRIPT}`, GITLAB, { ready: 1 });
});

// protects: a script proven where another job runs it from another folder, or a job nobody shares held for one that does (integration)
test('#2802 a script another job may run after a cd is not proven, however it is shared, and one nobody shares is', () => {
  const cd = "  before_script: ['cd apps']\n";
  const shared = [
    `.base:\n${SCRIPT}test:\n  extends: .base\n${cd}`,
    `.base:\n${SCRIPT}test:\n  extends:\n    - .other\n    - .base\n${cd}`,
    `.base:\n${SCRIPT}test: { extends: .base, before_script: ['cd apps'] }\nweb:\n${cd}`,
    `.base: &base\n${SCRIPT}test:\n  <<: *base\n${cd}`,
    `gate:\n  before_script: []\n${SCRIPT.replace('script:', 'script: &lay')}test:\n${cd}  script: *lay\n`,
    `.base:\n${SCRIPT}test:\n${cd}  script:\n    - !reference [.base, script]\n`,
  ];
  for (const text of shared) check(text, GITLAB, { blockers: 1, why: /give the call a job of its own/ });
  check(`.node:\n  image: node:24\nweb:\n  extends: .node\n${cd}  script: [npm test]\ngate:\n  before_script: []\n${SCRIPT}`, GITLAB, { ready: 1 });
});

// protects: a job that leaves the defaults out held for a before_script it never runs, or one that takes them passed (integration)
test('#2802 inherit decides whether the defaults run first, for default: and for the older top level alike', () => {
  for (const defaults of ["default:\n  before_script: ['cd apps']\n", "before_script: ['cd apps']\n"]) {
    for (const out of ['{ default: false }', '{ default: [retry, image], variables: false }']) check(`${defaults}test:\n  inherit: ${out}\n${SCRIPT}`, GITLAB, { ready: 1 });
    for (const taken of ['{ default: true }', '{ default: yes }', '{ variables: false }', '{ default: [image, before_script] }']) check(`${defaults}test:\n  inherit: ${taken}\n${SCRIPT}`, GITLAB, { blockers: 1, why: /before the lay step/ });
  }
  for (const home of ['[npm ci, cd]', "['cd']", '\n    - npm ci\n    - cd', '\n    - cd && ls']) check(`default:\n  before_script: ${home}\ntest:\n${SCRIPT}`, GITLAB, { blockers: 1, why: /before the lay step/ });
  check(`default:\n  before_script:\n${LAY}    - cd apps\ntest:\n  script:\n    - ${CALL}\n`, GITLAB, { blockers: 1, why: /changes folder/ });
});

// protects: a step in braces between the lay and the call whose move of the checkout nobody sees (integration)
test('#2802 a step in braces moves the checkout as its keys on their own lines would, and any other one does not', () => {
  for (const step of ['{ uses: actions/checkout@v4, with: { ref: main } }', '{ "uses": "actions/checkout@v4" }', '{ name: again, uses: actions/checkout@v4 }', '{ run: git pull }', '"uses": actions/checkout@v4', `{ run: 'git -C "\${{ github.workspace }}" clean -fdx' }`, '{ run: "git -C ${CI_DIR} clean -fdx" }', `{ name: it's here, uses: 'actions/checkout@v4' }`]) {
    check(workflow(STEP, step, `run: ${CALL}`), GITHUB, { blockers: 1, why: /moved or cleaned/ });
  }
  check(workflow(STEP, '{ uses: actions/setup-node@v4, with: { node-version: 24 } }', `run: ${CALL}`), GITHUB, { ready: 1 });
  const circle = (/** @type {string} */ step) => `jobs:\n  test:\n    steps:\n      - checkout\n${STEP}      - ${step}\n      - run: ${CALL}\n`;
  check(circle('{ checkout: { path: . } }'), '.circleci/config.yml', { blockers: 1, why: /moved or cleaned/ });
});

// protects: a call by the folder's bare name no lay step can clear, or a word that is no path held as one (integration)
test('#2802 the bare folder is ready after the lay, and a title, an image, a repository, a package, the launcher and a removal are no call', () => {
  const calls = ['run: npm ci --prefix rational-trains', 'run: make -C ./rational-trains check', 'run: make REPO=./rational-trains', 'run: cd rational-trains && node ci/x.mjs', 'run: docker run -v "$GITHUB_WORKSPACE/rational-trains:/rt" node:24', 'run: docker run --rm -v "$GITHUB_WORKSPACE/rational-trains:/rt" node:24 node /rt/ci/x.mjs', 'run: docker run --rm node:24 npm ci --prefix rational-trains', '      - uses: acme/run@v1\n        with:\n          cwd: rational-trains\n', '      - run: pwd\n        working-directory: ${{ github.workspace }}/rational-trains\n'];
  check(workflow(...calls), GITHUB, { blockers: calls.length, why: /no lay step comes before it/ });
  check(workflow(STEP, ...calls), GITHUB, { ready: calls.length });
  check(workflow(STEP, 'run: npm ci --prefix other/rational-trains'), GITHUB, { blockers: 1, why: /another folder/ });
  check(workflow("{ uses: acme/run@v1, with: { command: 'node rational-trains/ci/x.mjs' } }", `{ with: { command: '${CALL}' }, uses: acme/run@v1 }`), GITHUB, { blockers: 2 });
  const words = ['name: Check rational-trains', 'run: docker build -t acme/rational-trains:1.0 .', 'run: gh release list --repo acme/rational-trains', 'run: gh api repos/rational-delivery/rational-trains/releases', 'run: git clone git@example.com:acme/rational-trains tools', 'run: npm i @acme/rational-trains', 'run: ~/.local/bin/rational-trains doctor', 'run: rm -rf rational-trains', '{ uses: acme/rational-trains/lint@v1 }', '      - uses: actions/checkout@v4\n        with:\n          repository: acme/rational-trains\n'];
  check(workflow(...words), GITHUB, {});
});
