import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { githubActions } from '../../lib/code-host/github/ci-policy.mjs';
import { ciRisks, riskText } from '../../lib/code-host/port.mjs';

const PATH = '.github/workflows/ci.yml';
const BASE = `# the checks
name: ci
on: [pull_request]
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
      - name: Unit tests
        run: |
          npm test # comment: inside a block
          echo "permissions: write-all"
      - run: npm run lint
  smoke:
    runs-on: ubuntu-latest
    permissions: { contents: read, id-token: none }
    steps:
      - run: echo smoke
`;
const risks = (/** @type {string} */ after, before = BASE) => githubActions.risks({ path: PATH, before, after }).map((r) => `${r.kind} ${r.detail}`);

// protects: [2954-b3d8b6] a workflow widened, cut or weakened under RT_AUTOPILOT=full read as a routine change
test('[2193-1abacb] the GitHub Actions adapter names a widened token, a removed job or step, and a weakened check', () => {
  assert.deepEqual(risks(BASE), [], 'the same workflow risks nothing');
  assert.deepEqual(risks(BASE.replace('  contents: read\n', '  contents: read\n  pull-requests: read\n').replace('- run: npm run lint', '- run: npm run lint --max-warnings 0')), [], 'a read scope added, a run line edited: routine');
  assert.deepEqual(risks(BASE.replace('uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262', 'uses: actions/checkout@v5')), [], 'an action bumped is the same step');
  assert.deepEqual(risks(BASE.replace('permissions:\n  contents: read\n', 'permissions: write-all\n')), ['permissions job test: every scope (write-all, or no permissions: block) to write']);
  assert.deepEqual(risks(BASE.replace('permissions:\n  contents: read\n', '')), ['permissions job test: every scope (write-all, or no permissions: block) to write'], "a removed block is the token's default");
  assert.deepEqual(risks(BASE.replace('{ contents: read, id-token: none }', "{ contents: read, 'id-token': write }")), ['permissions job smoke: id-token to write']);
  assert.deepEqual(risks(BASE.replace(/ {2}smoke:[\s\S]*$/, '')), ['job job smoke']);
  assert.deepEqual(risks(BASE.replace('      - run: npm run lint\n', '')), ['step job test: run']);
  assert.deepEqual(risks(BASE.replace('      - name: Unit tests\n        run: |\n          npm test # comment: inside a block\n          echo "permissions: write-all"\n', '')), ['step job test: name Unit tests']);
  assert.deepEqual(risks(BASE.replace('      - run: npm run lint\n', '      - run: npm run lint\n        continue-on-error: true\n')), ['check job test: continue-on-error or if: false']);
  assert.deepEqual(risks(BASE.replace('  smoke:\n    runs-on: ubuntu-latest\n', '  smoke:\n    if: ${{ false }}\n    runs-on: ubuntu-latest\n')), ['check job smoke: continue-on-error or if: false']);
  assert.deepEqual(risks(BASE.replace('    steps:\n      - uses', '    steps:\n    - uses').replace('      - name: Unit', '    - name: Unit').replace('      - run: npm run lint', '    - run: npm run lint')), [], 'a list at its key indent is the same list');
});

// protects: a widened token or a weakened check written in a form the reader skipped, read as routine (PR #2246, C1 C2 C3 S2 S4)
test('[2193-1abacb] a flow map over several lines, an alias, a flow-style step, a moved continue-on-error and a new writable job are each a risk', () => {
  assert.deepEqual(risks(BASE.replace('permissions:\n  contents: read\n', 'permissions: {\n  contents: write\n}\n')), ['permissions job test: contents to write']);
  assert.deepEqual(risks(BASE.replace('permissions:\n  contents: read\n', 'permissions: {\n  contents: read\n}\n')), [], 'the same token over several lines');
  assert.deepEqual(risks(BASE.replace('permissions:\n  contents: read\n', 'permissions: *token\n')), ['permissions job test: every scope (write-all, or no permissions: block) to write'], 'syntax not read is the default token');
  assert.deepEqual(risks(BASE.replace('      - run: npm run lint\n', '      - { run: npm run lint, continue-on-error: true }\n')), ['check job test: continue-on-error or if: false']);
  assert.deepEqual(risks(BASE.replace('      - run: npm run lint\n', '      - { run: npm run lint }\n')), [], 'a flow-style step is the same step');
  const weakLint = BASE.replace('      - run: npm run lint\n', '      - run: npm run lint\n        continue-on-error: true\n');
  assert.deepEqual(risks(weakLint.replace('          echo "permissions: write-all"\n', '          echo "permissions: write-all"\n        continue-on-error: true\n').replace('        continue-on-error: true\n  smoke', '  smoke'), weakLint), ['check job test: continue-on-error or if: false'], 'the weakness moved from lint to the tests');
  const readJobs = 'on: push\njobs:\n  a:\n    permissions:\n      contents: read\n    steps:\n      - run: x\n';
  assert.deepEqual(risks(`${readJobs}  b:\n    permissions: write-all\n    steps:\n      - run: y\n`, readJobs), ['permissions job b: every scope (write-all, or no permissions: block) to write'], 'a new job had no token before');
});

// protects: a new or deleted workflow passing as routine with a write token or its jobs gone
test('[2193-1abacb] a new workflow is read against nothing, a deleted one loses every job', () => {
  assert.deepEqual(risks('on: push\njobs:\n  a:\n    permissions:\n      contents: read\n    steps:\n      - run: x\n', null), []);
  assert.deepEqual(risks('on: push\njobs:\n  a:\n    steps:\n      - run: x\n', null), ['permissions job a: every scope (write-all, or no permissions: block) to write']);
  assert.deepEqual(risks(/** @type {any} */ (null)), ['job job test', 'job job smoke']);
  assert.equal(githubActions.owns('.github/workflows/a.yaml'), true);
  assert.equal(githubActions.owns('.github/actions/a/action.yml'), false);
});

const on = (/** @type {string} */ trigger) => BASE.replace('on: [pull_request]', `on:\n  ${trigger}`);
const retriggered = (/** @type {string} */ before, /** @type {string} */ after) => risks(on(after), on(before));

// protects: a check switched off, or a token gained, by a form of the trigger or the block that the plain cases of #2954 leave out (unit)
test('[2954-822e49] a trigger narrowed by its types, an exclusion, a new filter or a filter of tags, and a block that is an alias, are each a risk', () => {
  assert.deepEqual(retriggered('pull_request:', 'pull_request: { }'), ['check on: cannot be read on both sides (pull_request: { } is not read here)']);
  assert.deepEqual(retriggered('pull_request:', 'pull_request:\n    types: [closed]'), ["check on: pull_request's types narrowed"]);
  assert.deepEqual(retriggered('pull_request:', 'pull_request:\n    paths: [docs/**]'), ["check on: pull_request's paths narrowed"]);
  assert.deepEqual(retriggered("push:\n    paths: ['**']", "push:\n    paths: ['**', '!lib/**']"), ["check on: push's paths narrowed"]);
  assert.deepEqual(retriggered("push:\n    paths: ['!lib/**', '**']", "push:\n    paths: ['**', '!lib/**']"), ["check on: push's paths narrowed"], 'the last pattern that matches decides');
  assert.deepEqual(retriggered('push:', 'push:\n    tags: [v1]'), ["check on: push's branches narrowed", "check on: push's tags narrowed"], 'a push filtered by tags runs for no branch');
  assert.deepEqual(risks(BASE.replace('[pull_request]', '[pull_request, pull_request_target]'), /** @type {any} */ (null)).at(-1), "permissions on: pull_request_target added, which runs with the base's secrets and token", 'a new workflow too');
  const anchored = 'jobs:\n  test:\n    strategy:\n      matrix:\n        branch: &branches [main, release]\n    steps:\n      - run: x\non:\n  pull_request:\n    branches: *branches\npermissions: read-all\n';
  assert.deepEqual(risks(anchored.replace(', release', ''), anchored), ["check on: cannot be read on both sides (*branches is not read here)"], "a job holds the trigger's anchor");
  const bare = BASE.replace('permissions:\n  contents: read\n', '');
  assert.deepEqual(risks(bare.replace('jobs:', 'permissions: *token\njobs:'), bare), ['permissions job test: every scope (write-all, or no permissions: block) to write']);
});

// protects: a trigger that only grows, or an unchanged one, held for the owner (unit)
test('[2954-4e4946] a trigger widened is no risk, whatever filter it widens', () => {
  const unread = on('pull_request: { branches: [main] }');
  assert.deepEqual(risks(unread.replace('npm run lint', 'npm run lint --fix'), unread), [], 'a job edited under a trigger that is not read, and did not change');
  for (const [before, after] of [
    ['pull_request:\n    paths: [lib/**]', 'pull_request:'],
    ['pull_request:', 'pull_request:\n    types: [opened, synchronize, reopened, labeled]'],
    ["push:\n    paths: ['**', '!lib/**']", "push:\n    paths: ['**']"],
    ["push:\n    paths: ['**', '!lib/**']", "push:\n    paths: ['**', '!lib/**', lib/a.mjs]"],
    ['push:\n    branches: [main]', 'push:\n    branches: [main]\n    tags: [v1]'],
    ['push:\n    branches: [main]', 'push:\n    branches: [main]\n  workflow_dispatch:\n    inputs:\n      a:\n        type: string'],
  ]) assert.deepEqual(retriggered(before, after), [], `${before} → ${after}`);
});

// protects: the tripwire reading a host's syntax instead of the port's host-neutral risks
test('[2193-1abacb] the port reads only the files its adapter owns, each on both sides, and words each risk', () => {
  /** @type {string[]} */
  const reads = [];
  /** @type {import('../../lib/code-host/port.mjs').CiPolicy} */
  const fake = { host: 'fake', owns: (f) => f.endsWith('.ci'), risks: ({ path, before, after }) => (before === after ? [] : [{ kind: 'check', path, detail: `${before} → ${after}` }]) };
  const found = ciRisks({ policy: fake, files: ['a.ci', 'b.mjs', 'c.ci'], read: (side, file) => (reads.push(`${side}:${file}`), file === 'a.ci' && side === 'head' ? 'loose' : 'strict') });
  assert.deepEqual(reads, ['base:a.ci', 'head:a.ci', 'base:c.ci', 'head:c.ci']);
  assert.deepEqual(found.map(riskText), ['a.ci weakens a check (strict → loose)']);
});
