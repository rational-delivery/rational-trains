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

// protects: a workflow widened, cut or weakened under RT_AUTOPILOT=full read as a routine change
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
