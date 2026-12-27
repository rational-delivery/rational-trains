import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config } from '../../lib/config.mjs';
import { isRunnableTest } from '../../lib/paths-of-tests.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { append, query } from '../../quality/journal.mjs';
import { authorCost, authorSql } from '../../quality/project-fields.mjs';
import { record } from '../../quality/record.mjs';
import { lockedFocus, lockedReport, lockedRevisions } from '../../train/locked-reports.mjs';
import { flagTest, githubRuling, main, ruleTest, writeTest } from '../../train/locked-tests.mjs';
import { lockedTestRefusal } from '../../train/queue-locked-tests.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const BASE = 'origin/train/0.8.1';
const TRAIN = 2098;
const REPO = 'o/r';
const LINK = 'https://github.com/o/r/issues/1985#issuecomment-7391816463';
const DEVELOPER = { id: 'claude-code:2a3b4c5d-1111-4222-8333-944455556666/c3d4e5', host: 'claude-code', session: '2a3b4c5d-1111-4222-8333-944455556666', agent: 'c3d4e5', model: null, role: 'developer' };
const CONDUCTOR = 'claude-code:9f8e7d6c-1111-4222-8333-944455556666';
const BODY = (car) => `**Developer effort:** high\n**Bug fix:** yes\n\nThe sum is off by one.\n\n## Done when\n\n- [ ] [${car}-5a5a5a] the sum adds`;
const ONE = 'node-tap node --test --test-reporter=tap --test-reporter-destination={report} {file}';
const SUM = (car, a, b, want) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from '../../lib/sum.mjs';\ntest('[${car}-5a5a5a] the sum adds', () => assert.equal(sum(${a}, ${b}), ${want}));\n`;
const READS = (car) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\nimport { sum } from '../../lib/sum.mjs';\nconst [a, b, want] = JSON.parse(fs.readFileSync(new URL('./fixtures/sum-${car}.json', import.meta.url), 'utf8'));\ntest('[${car}-5a5a5a] the sum adds', () => assert.equal(sum(a, b), want));\n`;
const STAND_IN = `import fs from 'node:fs';
import path from 'node:path';
const [answer, who] = process.argv.slice(2);
fs.readFileSync(0, 'utf8');
const log = JSON.parse(fs.existsSync(process.env.RT_STANDIN_LOG) ? fs.readFileSync(process.env.RT_STANDIN_LOG, 'utf8') : '[]');
const step = JSON.parse(fs.readFileSync(process.env.RT_STANDIN_PLAN, 'utf8'))[who]?.[log.filter((l) => l === who).length] ?? { answer: 'keep', why: 'nothing planned' };
log.push(who);
fs.writeFileSync(process.env.RT_STANDIN_LOG, JSON.stringify(log));
for (const [file, body] of Object.entries(step.files ?? {})) { fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); fs.writeFileSync(path.resolve(file), body); }
fs.writeFileSync(answer, JSON.stringify({ answer: step.answer, why: step.why ?? null }));
`;

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let at = 0;
const stamp = () => new Date(Date.UTC(2026, 11, 6, 12, 0, at++)).toISOString();

async function lockedCar(car, plan = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rt-2090-${car}-`));
  const [origin, repo, worktree] = ['origin.git', 'primary', `rt-wt-${car}`].map((d) => path.join(dir, d));
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(repo, 'config', k, v);
  fs.mkdirSync(path.join(repo, 'lib'));
  fs.writeFileSync(path.join(repo, 'lib', 'sum.mjs'), 'export const sum = (a, b) => a + b + 1;\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main:train/0.8.1');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'worktree', 'add', '-q', '-b', `fix/${car}-the-sum`, worktree, BASE);
  fs.writeFileSync(path.join(dir, 'stand-in.mjs'), STAND_IN);
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ codex: [{ answer: 'locked', files: { [`ci/test/bug-${car}.test.mjs`]: SUM(car, 1, 1, 2) } }], ...plan }));
  const env = { ...process.env, RT_TEST_ONE: ONE, RT_TEST_AUTHORS: 'codex', RT_OWNERS: 'alice,bob', RT_EXECUTION: DEVELOPER.id, RT_STANDIN_PLAN: path.join(dir, 'plan.json'), RT_STANDIN_LOG: path.join(dir, 'log.json') };
  const calls = { comments: [], read: [] };
  const deps = {
    issue: () => ({ title: 'The sum is off by one', body: BODY(car), text: BODY(car), labels: ['rational-trains'] }), author: () => {}, write: (t) => record(t, { env: {} }), comment: (n, body) => calls.comments.push([n, body]),
    developers: () => [DEVELOPER], repo: () => REPO, ruling: (url) => (calls.read.push(url), { repo: REPO, text: 'Ruled: the walk leaves\n  CHANGELOG.md out. The test stands otherwise.', url }),
  };
  const command = path.join(dir, 'stand-in.mjs');
  const written = await writeTest({ car, train: TRAIN, base: BASE, model: 'claude-opus-5-5', worktree, command, env }, deps);
  assert.equal(written.code, 0, JSON.stringify(written.result));
  fs.writeFileSync(path.join(worktree, 'lib', 'sum.mjs'), 'export const sum = (a, b) => a + b;\n');
  git(worktree, 'commit', '-q', '-am', `fix(#${car}): the sum`);
  await append('gate_runs', [{ run_id: `g${car}`, source: 'gate', verdict: 'GO', train_issue: TRAIN, car_issue: car, bug_fix: true, locked_test: null, recorded_at: stamp() }], { token: 'sqlite' });
  const file = `ci/test/bug-${car}.test.mjs`;
  const edit = (body, message = 'test: the ruled change') => {
    fs.writeFileSync(path.join(worktree, file), body);
    git(worktree, 'commit', '-q', '-am', message);
    return git(worktree, 'rev-parse', 'HEAD');
  };
  const rule = (commit, o = {}, more = {}) => ruleTest({ car, train: TRAIN, commit, ruling: LINK, owner: 'Alice', pr: 90, worktree, env: { ...env, RT_EXECUTION: CONDUCTOR }, ...o }, { ...deps, ...more });
  const flag = (why) => flagTest({ car, train: TRAIN, why, worktree, command, env }, deps);
  const head = () => git(worktree, 'rev-parse', 'HEAD');
  const sh = (_, args) => git(worktree, ...args);
  const lock = async () => lockedTestRefusal({ car, train: TRAIN, head: head(), sh, env: { ...process.env, RT_QUALITY_OFF: '0' }, log: () => {}, authors: () => [DEVELOPER] });
  const events = async (stage) => query(`SELECT detail, head, pr FROM \`{{project}}.{{dataset}}.car_events\` WHERE stage = '${stage}' AND branch = 'fix/${car}-the-sum' ORDER BY recorded_at`, { token: 'sqlite', from: 'write' });
  const rerun = () => writeTest({ car, train: TRAIN, base: BASE, model: 'claude-opus-5-5', worktree, command, env }, deps);
  return { dir, worktree, env, deps, calls, file, edit, rule, flag, rerun, head, sh, lock, events, written: written.result };
}

// protects: an owner's ruling the lock never takes, or one recorded under any author but the owner's
test("[2090-cc3159] ruling records the owner's ruled commit as the next revision, and the queue's lock passes the head that holds it", async () => {
  const car = 9902;
  const c = await lockedCar(car);
  try {
    const ruled = c.edit(SUM(car, 2, 2, 4));
    assert.match(String(await c.lock()), /changed: ci\/test\/bug-9902\.test\.mjs/, "the lane's edit alone is held");
    const { code, result } = await c.rule(ruled.slice(0, 10));
    assert.equal(code, 0, JSON.stringify(result));
    assert.deepEqual(result, { car, state: 'ruled', revision: 2, commit: ruled, files: [c.file], author: 'owner:alice', ruling: LINK });
    const two = (await lockedRevisions(car)).at(-1);
    assert.deepEqual([two.revision, two.state, two.commit, two.author, two.harness, two.model], [2, 'locked', ruled, 'owner:alice', 'owner', null]);
    assert.deepEqual(two.files, [{ path: c.file, blob: git(c.worktree, 'rev-parse', `${ruled}:${c.file}`) }]);
    assert.equal(two.reason, `ruling ${LINK}: Ruled: the walk leaves CHANGELOG.md out. The test stands otherwise.`);
    assert.deepEqual((await c.events('test_revised')).map((e) => [e.detail, e.head, Number(e.pr)]), [["revision 2: the owner's ruling", ruled, 90]]);
    const [[on, body]] = c.calls.comments;
    assert.equal(on, 90);
    assert.match(body, /^\*\*Locked test ruled \(#2090\):\*\* revision 2 of #9902's locked test is the owner's ruling, ` owner:alice `/);
    assert.ok(body.includes(LINK));
    assert.equal(await c.lock(), null, 'the lock holds the ruled file, and passes it');
    assert.equal(authorCost(await query(authorSql(car), { token: 'sqlite', from: 'write' })), 0, "a ruling ran no author: the car's author cost stays known");

    const again = await c.rule(ruled);
    assert.deepEqual([again.code, again.result.why], [2, `revision 2 already records the ruling at ${ruled.slice(0, 7)}`]);
    assert.equal((await lockedRevisions(car)).length, 2);

    const report = await lockedReport({ car, head: c.head(), sh: c.sh, env: { ...process.env, RT_QUALITY_OFF: '0' }, authors: () => [DEVELOPER] });
    assert.equal(report?.line, `**Locked test:** 1 file by the owner's ruling, \` owner:alice \`, revision 2, held at \`${ruled.slice(0, 7)}\`: \` ${c.file} \`.`);
    assert.deepEqual(['sonnet', 'codex'].map((k) => report?.mark(c.file, k)), ['', ''], "an owner's ruling is no reviewer's own model's test");
    assert.match(String(await lockedFocus(car, { env: { ...process.env, RT_QUALITY_OFF: '0' } })), /is this car's locked test \(docs\/designs\/locked-tests\.md\), ruled by the owner \(owner:alice\) after a session other than the developer's wrote it, to fail on the bug/);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a ruling that unlocks code, a commit off the branch, a login nobody named, an unread link, the developer's own run, or a ruled test that shows no bug
test('[2090-c7f045] ruling refuses each unfit case by name and records nothing', async () => {
  const car = 9904;
  const c = await lockedCar(car);
  try {
    const fix = c.head();
    const loose = c.edit(SUM(car, 0, 0, 0).replace('assert.equal(sum(0, 0), 0)', "assert.equal(typeof sum, 'function')"));
    git(c.worktree, 'checkout', '-q', '-b', 'aside', fix);
    const aside = c.edit(SUM(car, 3, 3, 6), 'off the branch');
    git(c.worktree, 'checkout', '-q', `fix/${car}-the-sum`);
    const refusals = [
      [() => c.rule(fix), new RegExp(`^revision 2's commit ${fix.slice(0, 7)} changes lib/sum\\.mjs, outside the locked files and new test files$`)],
      [() => c.rule(aside), new RegExp(`^revision 2's commit ${aside.slice(0, 7)} is not in the car's history$`)],
      [() => c.rule(loose, { owner: 'carol' }), /^carol is not one of RT_OWNERS \(alice, bob\)$/],
      [() => c.rule(loose, { env: { ...c.env, RT_OWNERS: '', RT_EXECUTION: CONDUCTOR } }), /^RT_OWNERS is unset, so no login may rule a locked test/],
      [() => c.rule(loose, {}, { ruling: () => { throw new Error('HTTP 404: Not Found'); } }), /^the ruling https:\/\/github\.com\/o\/r\/issues\/1985#issuecomment-7391816463 could not be read \(HTTP 404: Not Found\)$/],
      [() => c.rule(loose, {}, { ruling: (url) => ({ repo: 'x/elsewhere', text: 'yes', url }) }), /is not on o\/r$/],
      [() => c.rule(loose, { env: c.env }), new RegExp(`^this session ${DEVELOPER.id.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} could be #9904's developer`)],
      [() => c.rule(loose), new RegExp(`^ci/test/bug-${car}\\.test\\.mjs passes on the car's base: the ruled test shows no bug$`)],
    ];
    for (const [running, said] of refusals) {
      const { code, result } = await running();
      assert.equal(code, 2, JSON.stringify(result));
      assert.equal(result.state, 'refused');
      assert.match(String(result.why), said);
    }
    assert.equal((await lockedRevisions(car)).length, 1, 'nothing is recorded');
    assert.equal((await c.events('test_revised')).length, 0);
    assert.deepEqual(c.calls.comments, []);
    assert.equal(git(c.worktree, 'status', '--porcelain'), '');

    const printed = [];
    const run = (argv) => main(argv, { ...c.deps, env: { ...c.env, RT_EXECUTION: CONDUCTOR }, out: (t) => printed.push(t) });
    assert.equal(await run(['ruling', '--car', String(car), '--train', String(TRAIN), '--commit', loose, '--ruling', LINK, '--worktree', c.worktree]), 64, 'a ruling names its owner');
    assert.equal(await run(['ruling', '--car', String(car), '--train', String(TRAIN), '--commit', 'HEAD', '--ruling', LINK, '--owner', 'alice']), 64, 'a commit by its sha');
    assert.equal(await run(['ruling', '--car', String(car), '--train', String(TRAIN), '--commit', loose, '--ruling', LINK, '--owner', 'alice', '--worktree', c.worktree]), 2);
    assert.match(printed.join(''), /"state":"refused","why":"ci\/test\/bug-9904\.test\.mjs passes on the car's base/);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a ruling's link read off another repository, or a comment taken for another issue's
test("[2090-c7f045] the GitHub reader resolves an issue or a comment of it, and refuses any other link", () => {
  const asked = [];
  const gh = (answer) => (args) => (asked.push(args.join(' ')), JSON.stringify(answer));
  assert.deepEqual(githubRuling(LINK, gh({ body: 'Ruled.', html_url: 'https://github.com/O/R/issues/1985#issuecomment-7391816463' })), { repo: 'o/r', text: 'Ruled.', url: 'https://github.com/O/R/issues/1985#issuecomment-7391816463' });
  assert.deepEqual(githubRuling('https://github.com/o/r/pull/12', gh({ body: null, html_url: 'https://github.com/o/r/pull/12' })), { repo: 'o/r', text: '', url: 'https://github.com/o/r/pull/12' });
  assert.deepEqual(asked, ['api repos/o/r/issues/comments/7391816463', 'api repos/o/r/issues/12']);
  assert.throws(() => githubRuling('https://example.com/o/r/issues/1', gh({})), /not a link to an issue/);
  assert.throws(() => githubRuling('https://github.com/o/r/issues/1985#issuecomment-1; rm', gh({})), /not a link to an issue/);
  assert.throws(() => githubRuling(LINK, gh({ body: 'x', html_url: 'https://github.com/o/r/issues/7#issuecomment-7391816463' })), /GitHub answered with https:\/\/github\.com\/o\/r\/issues\/7/);
});

// protects: a ruling counted as a flag, or one that lets a contested test be flagged again for ever
test('[2090-8412c1] a ruling after the third flag\'s block leaves the flag count, and the car report names the owner\'s ruling', async () => {
  const car = 9906;
  const c = await lockedCar(car, { author: [{ answer: 'keep', why: 'it stands' }, { answer: 'keep', why: 'it still stands' }] });
  try {
    for (const why of ['first', 'second']) assert.equal((await c.flag(why)).result.state, 'kept');
    const blocked = await c.flag('third');
    assert.deepEqual([blocked.code, blocked.result.flag], [4, 3]);
    const ruled = c.edit(SUM(car, 2, 2, 4));
    const { code, result } = await c.rule(ruled);
    assert.deepEqual([code, result.revision], [0, 4], JSON.stringify(result));
    assert.equal(await c.lock(), null);
    const after = await c.flag('fourth');
    assert.deepEqual([after.code, after.result.state, after.result.flag], [4, 'blocked', 3], 'the ruling counted no flag');
    assert.equal((await lockedRevisions(car)).length, 4);
    const report = await lockedReport({ car, head: c.head(), sh: c.sh, env: { ...process.env, RT_QUALITY_OFF: '0' }, authors: () => [DEVELOPER] });
    assert.match(String(report?.line), /^\*\*Locked test:\*\* 1 file by the owner's ruling, ` owner:alice `, revision 4, held at /);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a test file a ruling added dropped from the lock when a later revision is recovered by a rerun
test("[2090-cc3159] a rerun that records a later revision keeps the test file an owner's ruling added in the lock", async () => {
  const car = 9908;
  const c = await lockedCar(car);
  const more = `ci/test/more-${car}.test.mjs`;
  try {
    fs.writeFileSync(path.join(c.worktree, more), SUM(car, 3, 3, 6));
    git(c.worktree, 'add', more);
    git(c.worktree, 'commit', '-q', '-m', 'test: one more sum');
    const ruled = await c.rule(c.head());
    assert.deepEqual([ruled.code, ruled.result.files], [0, [c.file, more]], JSON.stringify(ruled.result));
    fs.writeFileSync(path.join(c.worktree, c.file), SUM(car, 2, 2, 4));
    git(c.worktree, 'commit', '-q', '-am', `test(#${car}): revise the locked test, flag 1`, '-m', 'Locked-Test-Author: codex:3c4d5e6f-1111-4222-8333-944455556666\nLocked-Test-Model: unknown');
    const resumed = await c.rerun();
    assert.deepEqual([resumed.code, resumed.result.recorded, resumed.result.files], [0, 3, [c.file, more]], JSON.stringify(resumed.result));
    assert.deepEqual((await lockedRevisions(car)).at(-1).files.map((f) => f.path), [c.file, more]);
    fs.writeFileSync(path.join(c.worktree, more), SUM(car, 0, 0, 0));
    git(c.worktree, 'commit', '-q', '-am', 'the developer edits the ruled file');
    assert.match(String(await c.lock()), new RegExp(`changed: ${more.replace(/\./g, '\\.')}`), "the ruling's file stays locked");
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: the developer's own edit to a locked test, which a ruling names, left out of the A/B's test-edit figures
test("[2090-cc3159] v_locked_tests counts a ruled commit's test lines as the developer's edits, never the author's", () => {
  const at = '2026-12-06T10:00:00.000Z';
  const commit = (sha, o = {}) => ({ pr: 9911, head: 'h9911', sha, parents: 1, recorded_at: at, source: 'fixture', ...o });
  const lock = (revision, sha, o = {}) => ({ car_issue: 9910, revision, path: 'ci/test/x.test.mjs', state: 'locked', commit: sha, recorded_at: at, source: 'locked-test', billing: 'none', ...o });
  const db = fixtureJournal({
    rows: {
      cars: [{ pr: 9911, car_issue: 9910, train_issue: 9790, branch: 'fix/9910-x', opened_at: at, merged_at: at, recorded_at: at, source: 'fixture', set_bug_fix: true, set_locked_test: 'locked' }],
      car_commits: [commit('a1'), commit('a1', { path: 'ci/test/x.test.mjs', status: 'added', additions: 40, deletions: 0 }), commit('d1'), commit('d1', { path: 'ci/test/x.test.mjs', status: 'modified', additions: 3, deletions: 1 })],
      locked_tests: [lock(1, 'a1', { author: 'codex:x', harness: 'codex' }), lock(2, 'd1', { author: 'owner:alice', harness: 'owner' })],
    },
    asRows: { v_railgun: [{ repo: config().repo, car_issue: 9910, release_pr: false, go_to_ready_min: 10 }] },
  });
  try {
    const [row] = db.query('SELECT test_lines_added, test_lines_deleted FROM v_locked_tests WHERE car_issue = 9910');
    assert.deepEqual([Number(row.test_lines_added), Number(row.test_lines_deleted)], [3, 1]);
  } finally {
    db.close();
  }
});

// protects: a fixture a ruling adds beside its test run as a test, refusing the ruling, or left out of the lock
test("[2412-60e781] a ruling whose commit adds a fixture under test/ locks it with the test and runs the test alone", async () => {
  const car = 9912;
  const c = await lockedCar(car);
  const fixture = `ci/test/fixtures/sum-${car}.json`;
  try {
    fs.mkdirSync(path.join(c.worktree, 'ci/test/fixtures'), { recursive: true });
    fs.writeFileSync(path.join(c.worktree, fixture), '[2, 2, 4]\n');
    git(c.worktree, 'add', fixture);
    const ruled = c.edit(READS(car), 'test: the numbers move to a fixture');
    const { code, result } = await c.rule(ruled);
    assert.equal(code, 0, JSON.stringify(result));
    assert.deepEqual([result.state, result.files], ['ruled', [c.file, fixture]]);
    assert.deepEqual((await lockedRevisions(car)).at(-1).files.map((f) => f.path), [c.file, fixture]);
    assert.equal(await c.lock(), null);
    fs.writeFileSync(path.join(c.worktree, fixture), '[0, 0, 0]\n');
    git(c.worktree, 'commit', '-q', '-am', 'the developer edits the fixture');
    assert.match(String(await c.lock()), /changed: ci\/test\/fixtures\/sum-9912\.json/, 'the fixture stays locked');
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

// protects: a broken test let through because a fixture rides beside it
test('[2412-a97a2a] a ruling still refuses a new test file that does not run, with a fixture beside it', async () => {
  const car = 9914;
  const c = await lockedCar(car);
  const broken = `ci/test/broken-${car}.test.mjs`;
  try {
    fs.mkdirSync(path.join(c.worktree, 'ci/test/fixtures'), { recursive: true });
    fs.writeFileSync(path.join(c.worktree, `ci/test/fixtures/sum-${car}.json`), '[2, 2, 4]\n');
    fs.writeFileSync(path.join(c.worktree, broken), 'import {;\n');
    git(c.worktree, 'add', 'ci/test');
    git(c.worktree, 'commit', '-q', '-m', 'test: a broken test and a fixture');
    const { code, result } = await c.rule(c.head());
    assert.equal(code, 2, JSON.stringify(result));
    assert.match(String(result.why), /^ci\/test\/broken-9914\.test\.mjs did not run at the car's head/);
    assert.equal((await lockedRevisions(car)).length, 1);
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});

test('[2412-60e781] a runnable test is a test by name or under a test folder in any language, never a fixture folder or data', () => {
  const runs = ['ci/test/a.test.mjs', 'tests/test_a.py', 'pkg/a_test.go', 'test/a.mjs', 'apps/web/e2e/flow.ts', 'tests/regression.cpp', 'test/FooSpec.scala'];
  const never = ['ci/test/fixtures/x.json.br.base64.txt', 'ci/test/fixtures/repo/ci/test/calc.test.mjs', 'pkg/testdata/a_test.go', 'ci/test/data.json', 'ci/test/a.test.md', 'lib/a.mjs', 'tests/test_data.json', 'x.test.json', 'users.spec.yaml'];
  assert.deepEqual([...runs, ...never].map(isRunnableTest), [...runs.map(() => true), ...never.map(() => false)]);
});

// protects: a locked test named by its folder alone skipped once a fixture rides beside it
test('[2412-60e781] a locked test under a test folder without a .test. name still runs beside a fixture, and still refuses a ruling that passes at the base', async () => {
  const car = 9916;
  const dirTest = `ci/test/bug-${car}.mjs`;
  const c = await lockedCar(car, { codex: [{ answer: 'locked', files: { [dirTest]: SUM(car, 1, 1, 2) } }] });
  const fixture = `ci/test/fixtures/sum-${car}.json`;
  try {
    assert.deepEqual(c.written.files, [dirTest]);
    const commit = (body, message) => {
      fs.mkdirSync(path.join(c.worktree, 'ci/test/fixtures'), { recursive: true });
      fs.writeFileSync(path.join(c.worktree, fixture), '[2, 2, 4]\n');
      fs.writeFileSync(path.join(c.worktree, dirTest), body);
      git(c.worktree, 'add', fixture, dirTest);
      git(c.worktree, 'commit', '-q', '-m', message);
    };
    commit(SUM(car, 0, 0, 0).replace('assert.equal(sum(0, 0), 0)', "assert.equal(typeof sum, 'function')"), 'test: a loose test and a fixture');
    const loose = await c.rule(c.head());
    assert.equal(loose.code, 2, JSON.stringify(loose.result));
    assert.match(String(loose.result.why), /^ci\/test\/bug-9916\.mjs passes on the car's base/);
    git(c.worktree, 'reset', '-q', '--hard', 'HEAD~1');
    commit(READS(car), 'test: the numbers from the fixture');
    const ruled = await c.rule(c.head());
    assert.deepEqual([ruled.code, ruled.result.files], [0, [dirTest, fixture]], JSON.stringify(ruled.result));
  } finally {
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
});
