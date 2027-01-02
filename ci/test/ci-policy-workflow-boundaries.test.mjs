import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { githubActions } from '../../lib/code-host/github/ci-policy.mjs';

// protects: unnoticed write grants and lost workflow coverage (unit); a separate file is required for the locked-test handoff for #2954.
const PATH = '.github/workflows/ci.yml';
const JOB = `jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: npm test
`;
const workflow = (on = 'on: [pull_request]') => `${on}\npermissions: read-all\n${JOB}`;
const risks = (before, after) => githubActions.risks({ path: PATH, before, after });
const grant = (level, block) => `on: [pull_request]\n${level === 'workflow' && block ? `permissions: ${block}\n` : ''}${level === 'job' && block ? JOB.replace('    runs-on:', `    permissions: ${block}\n    runs-on:`) : JOB}`;

for (const level of ['workflow', 'job']) {
  for (const [block, detail] of [
    ['{ contents: read, id-token: write }', 'job test: id-token to write'],
    ['write-all', 'job test: every scope (write-all, or no permissions: block) to write'],
  ]) {
    test(`[2954-822e49] adding ${level} permissions ${block} from no block names the write grant`, () => {
      assert.deepEqual(risks(grant(level, ''), grant(level, block)), [
        { kind: 'permissions', path: PATH, detail },
      ]);
    });
  }

  test(`[2954-822e49] adding a ${level} permission list names every scope it writes`, () => {
    const found = risks(grant(level, ''), grant(level, '{ contents: write, id-token: write, issues: read }'));
    assert.equal(found.length, 1);
    assert.equal(found[0].kind, 'permissions');
    assert.equal(found[0].path, PATH);
    assert.match(found[0].detail, /contents/);
    assert.match(found[0].detail, /id-token/);
    assert.doesNotMatch(found[0].detail, /issues|every scope/);
  });

  test(`[2954-822e49] no block and read-all remain safe at ${level} level`, () => {
    const before = grant(level, '');
    assert.deepEqual(risks(before, before), []);
    assert.deepEqual(risks(before, grant(level, 'read-all')), []);
    assert.deepEqual(risks(before, grant(level, '{ contents: read, id-token: none }')), []);
  });
}

const triggerChanges = [
  ['pull_request replaced by manual dispatch', 'on: pull_request', 'on: workflow_dispatch'],
  ['push removed while pull_request remains', 'on: [pull_request, push]', 'on: pull_request'],
  ['pull_request replaced by pull_request_target', 'on: pull_request', 'on: pull_request_target'],
  ['pull_request_target added while pull_request remains', 'on: pull_request', 'on: [pull_request, pull_request_target]'],
  ['workflow_run added while pull_request remains', 'on: pull_request', `on:
  pull_request:
  workflow_run:
    workflows: [Build]
    types: [completed]`],
  ['on is missing afterward', 'on: pull_request', ''],
  ['on is empty afterward', 'on: pull_request', 'on:'],
  ['on is malformed afterward', 'on: pull_request', 'on: [pull_request'],
  ['on was unreadable before', 'on: [pull_request', 'on: pull_request'],
];

for (const event of ['pull_request', 'push']) {
  for (const filter of ['branches', 'paths']) {
    const [kept, removed] = filter === 'branches' ? ['main', 'release'] : ['lib/**', 'ci/**'];
    triggerChanges.push([
      `${event}.${filter} loses an entry`,
      `on:\n  ${event}:\n    ${filter}: ['${kept}', '${removed}']`,
      `on:\n  ${event}:\n    ${filter}: ['${kept}']`,
    ]);
    triggerChanges.push([
      `${event}.${filter} replaces main coverage`,
      `on:\n  ${event}:\n    ${filter}: ['${kept}']`,
      `on:\n  ${event}:\n    ${filter}: ['${removed}']`,
    ]);
    triggerChanges.push([
      `${event}.${filter}-ignore gains an entry`,
      `on:\n  ${event}:\n    ${filter}-ignore: ['${kept}']`,
      `on:\n  ${event}:\n    ${filter}-ignore: ['${kept}', '${removed}']`,
    ]);
    triggerChanges.push([
      `${event}.${filter}-ignore is introduced`,
      `on: ${event}`,
      `on:\n  ${event}:\n    ${filter}-ignore: ['${removed}']`,
    ]);

    test(`[2954-4e4946] adding a ${filter} entry to ${event} keeps the tripwire clear`, () => {
      const before = workflow(`on:\n  ${event}:\n    ${filter}: ['${kept}']`);
      const after = workflow(`on:\n  ${event}:\n    ${filter}: ['${kept}', '${removed}']`);
      assert.deepEqual(risks(before, after), []);
    });
  }
}

for (const [name, before, after] of triggerChanges) {
  test(`[2954-822e49] ${name} is held despite unchanged permissions, jobs and steps`, () => {
    const found = risks(workflow(before), workflow(after));
    assert.ok(found.length > 0, `${name} must not be journalled as no security change`);
    for (const risk of found) {
      assert.equal(risk.path, PATH);
      assert.ok(risk.detail.length > 0, 'the owner needs a reason for the hold');
    }
  });
}
