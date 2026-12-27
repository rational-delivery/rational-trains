import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { execution, executionOf, recordAuthor } from '../../lib/execution-identity.mjs';
import { lockedSection, lockedSql } from '../../quality/history.mjs';
import { query } from '../../quality/journal.mjs';
import { authorCost, authorSql, costRow } from '../../quality/project-fields.mjs';
import { record } from '../../quality/record.mjs';
import { syncPr } from '../../quality/sync.mjs';
import { gateRunRow, writeGateRun } from '../../train/gate-row.mjs';
import { ingestInputs, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { lockedRevisions } from '../../train/locked-reports.mjs';
import { main as locked } from '../../train/locked-tests.mjs';
import { checkLockedTests } from '../../train/queue-locked-tests.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { startCheck } from '../../train/settings.mjs';
import { host } from './fixtures/one-source-smoke.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const [TRAIN, CAR, CONTROL] = [9751, 9752, 9753];
const PRS = { [CAR]: 99752, [CONTROL]: 99753 };
const VERSION = '0.7.43';
const BASE = `origin/train/${VERSION}`;
const FILE = `ci/test/bug-${CAR}.test.mjs`;
const MORE = `ci/test/more-${CAR}.test.mjs`;
const DEVELOPER = execution('claude-code', '17490000-0000-4000-8000-00000000d0e1', 'a1749dev');
const BODY = (/** @type {number} */ n) => `**Developer effort:** high\n**Bug fix:** yes\n\nThe sum is off by one.\n\n## Done when\n\n- [ ] [${n}-5a5a5a] the sum adds`;
const BODIES = { [CAR]: BODY(CAR), [CONTROL]: BODY(CONTROL) };
const PLAN = ['**Kind:** standard', `**Version:** ${VERSION}.`, '**State:** running.', '', "## Before the start: the owner's go", '', '- [x] **Authority** as below.', '- [x] **Lanes: 2**, two at once.', '', '## The train', '', '| # | car | depends on | touches |', '|---|---|---|---|',
  `| 1 | #${CAR}: the sum, locked | — | \`lib/sum.mjs\` |`, `| 2 | #${CONTROL}: the sum, control | — | \`lib/sum.mjs\` |`].join('\n');
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet', 'codex'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });
const ONE = 'node-tap node --test --test-reporter=tap --test-reporter-destination={report} {file}';
const SUM = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ want) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from '../../lib/sum.mjs';\ntest('[${CAR}-5a5a5a] the sum adds', () => assert.equal(sum(${a}, ${b}), ${want}));\n`;
const AT = (/** @type {string} */ hm) => `2026-11-28T${hm}:00.000Z`;

const STAND_IN = `import fs from 'node:fs';
import path from 'node:path';
const [answer, who] = process.argv.slice(2);
const text = fs.readFileSync(0, 'utf8');
const log = JSON.parse(fs.existsSync(process.env.RT_SMOKE_LOG) ? fs.readFileSync(process.env.RT_SMOKE_LOG, 'utf8') : '[]');
const step = JSON.parse(fs.readFileSync(process.env.RT_SMOKE_PLAN, 'utf8'))[who][log.filter((l) => l.who === who).length];
log.push({ who, execution: process.env.RT_EXECUTION, prompt: text });
fs.writeFileSync(process.env.RT_SMOKE_LOG, JSON.stringify(log));
for (const [file, body] of Object.entries(step.files ?? {})) { fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); fs.writeFileSync(path.resolve(file), body); }
fs.writeFileSync(answer, JSON.stringify({ answer: step.answer, why: step.why }));
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 10, output_tokens: 5 } }));
`;
const ANSWERS = {
  codex: [{ answer: 'locked', why: 'the sum of 1 and 1', files: { [FILE]: SUM(1, 1, 2) } }],
  author: [{ answer: 'revise', why: 'two sums show it', files: { [FILE]: SUM(2, 2, 4), [MORE]: SUM(3, 3, 6) } }, { answer: 'keep', why: 'the sums are the bug report' }],
};

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1749-'));
process.once('exit', () => fs.rmSync(DIR, { recursive: true, force: true }));
const [ORIGIN, PRIMARY] = ['origin.git', 'primary'].map((d) => path.join(DIR, d));
const WT = { [CAR]: path.join(DIR, `rt-wt-${CAR}`), [CONTROL]: path.join(DIR, `rt-wt-${CONTROL}`) };
const BRANCH = (/** @type {number} */ n) => `fix/${n}-the-sum`;
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (/** @type {string} */ dir, /** @type {string} */ f, /** @type {string} */ text) => (fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }), fs.writeFileSync(path.join(dir, f), text));
const ENV = { ...process.env, RT_TEST_ONE: ONE, RT_TEST_AUTHORS: 'codex', RT_EXECUTION: DEVELOPER.id, RT_SMOKE_PLAN: path.join(DIR, 'plan.json'), RT_SMOKE_LOG: path.join(DIR, 'log.json'), GH_TOKEN: 'never-passed' };
const STAND_IN_FILE = path.join(DIR, 'stand-in.mjs');
const authorRuns = () => JSON.parse(fs.readFileSync(ENV.RT_SMOKE_LOG, 'utf8'));
const asked = async (/** @type {string} */ sql) => (await query(sql, { token: 'sqlite', from: 'write' })).map((r) => ({ ...r }));

const forge = { comments: /** @type {[number, string][]} */ ([]), calls: /** @type {string[][]} */ ([]) };
const deps = { issue: (/** @type {number} */ n) => ({ title: 'The sum is off by one', body: BODIES[n], text: `fenced\n${BODIES[n]}`, labels: ['rational-trains'] }), comment: (/** @type {number} */ n, /** @type {string} */ body) => void forge.comments.push([n, body]) };
/** @param {number} car */
const queueSh = (car) => (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
  forge.calls.push([cmd, ...args]);
  if (cmd !== 'gh') return execFileSync(cmd, args, { cwd: WT[car], encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ headRefOid: git(WT[car], 'rev-parse', 'HEAD'), headRefName: BRANCH(car), title: `fix: the sum (#${car})` });
  if (args[0] === 'issue' && args[1] === 'view') return 'rational-trains\n';
  throw new Error(`the stand-in forge has no answer for gh ${args.join(' ')}`);
};
/** @param {number} car */
const graph = (car) => (/** @type {string[]} */ args) => {
  if (args[0] === 'repo') return { owner: { login: REPO.split('/')[0] }, name: REPO.split('/')[1] };
  const issue = { number: car, url: `https://github.com/${REPO}/issues/${car}`, createdAt: AT('08:00'), body: BODIES[car], parent: { number: TRAIN, body: PLAN } };
  return { data: { repository: { pullRequest: { number: PRS[car], title: `fix: the sum (#${car})`, state: 'OPEN', url: `https://github.com/${REPO}/pull/${PRS[car]}`, createdAt: AT('09:00'), mergedAt: null,
    headRefName: BRANCH(car), headRefOid: git(WT[car], 'rev-parse', 'HEAD'), baseRefName: `train/${VERSION}`, mergeCommit: null, closingIssuesReferences: { nodes: [issue] }, commits: { nodes: [] } } } } };
};

/** @param {string[]} argv */
async function tool(argv) {
  let out = '';
  const code = await locked(argv, { ...deps, env: ENV, out: (s) => void (out += s) });
  return { code, out, result: /^\{/.test(out) ? JSON.parse(out) : null };
}
const write = (/** @type {number} */ car) => tool(['write', '--car', String(car), '--train', String(TRAIN), '--base', BASE, '--model', 'claude-opus-5-5', '--worktree', WT[car], '--command', STAND_IN_FILE]);
const check = (/** @type {number} */ car) => tool(['check', '--car', String(car), '--train', String(TRAIN), '--worktree', WT[car]]);
const flag = (/** @type {string} */ why) => tool(['flag', '--car', String(CAR), '--train', String(TRAIN), '--why', why, '--pr', String(PRS[CAR]), '--worktree', WT[CAR], '--command', STAND_IN_FILE]);

function world() {
  git(DIR, 'init', '-q', '--bare', ORIGIN);
  execFileSync('git', ['init', '-q', '-b', 'main', PRIMARY]);
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(PRIMARY, 'config', k, v);
  put(PRIMARY, 'lib/sum.mjs', 'export const sum = (a, b) => a + b + 1;\n');
  put(PRIMARY, '.gitignore', 'node_modules/\n');
  git(PRIMARY, 'add', '-A');
  git(PRIMARY, 'commit', '-q', '-m', 'the product, its sum off by one');
  git(PRIMARY, 'remote', 'add', 'origin', ORIGIN);
  git(PRIMARY, 'push', '-q', 'origin', `main:train/${VERSION}`);
  git(PRIMARY, 'fetch', '-q', 'origin');
  for (const car of [CAR, CONTROL]) git(PRIMARY, 'worktree', 'add', '-q', '-b', BRANCH(car), WT[car], BASE);
  fs.writeFileSync(STAND_IN_FILE, STAND_IN);
  fs.writeFileSync(ENV.RT_SMOKE_PLAN, JSON.stringify(ANSWERS));
}

async function stationTick() {
  const station = path.join(DIR, 'station');
  fs.mkdirSync(station, { recursive: true });
  const configFile = path.join(station, 'go-config.json');
  fs.writeFileSync(configFile, JSON.stringify({ from: AT('07:00'), value: JSON.stringify(INHERITED) }));
  const g = host({ train: TRAIN, cars: [CAR, CONTROL], bodies: BODIES, edits: [{ id: 'UCE_1', at: AT('07:30'), by: 'owner', body: PLAN }] });
  const read = (/** @type {any} */ kept) => readRoad({ gh: g.gh, board: 'PVT_test', kept, go: { since: null, configFile, nowMs: Date.parse(AT('08:00')) }, token: () => 't', closeOutsImpl: () => new Map(), trainImpl: () => /** @type {any} */ (g.issue), inheritedImpl: () => INHERITED });
  await ingestInputs({ read, file: path.join(station, STATE_FILE), now: () => new Date(AT('08:00')) });
}

/** @param {number} car */
async function gateGo(car) {
  const go = startCheck({ car, train: TRAIN, carBody: BODIES[car], trainBody: PLAN, defaults: INHERITED, env: {} });
  assert.equal(go.code, 0, go.lines.join('\n'));
  const row = gateRunRow({ verdict: 'GO', car: String(car), train: String(TRAIN), source: 'gate' }, { marks: { bug_fix: go.marks.bugFix, locked_test: go.marks.lockedTest } });
  assert.equal((await writeGateRun(row, { env: ENV })).ok, true);
  return go.marks;
}

// protects: [1749-ad63ed] a bug fix that reaches its train unlocked: its mark lost between the issue, the gate and the queue, its test by the developer, or an edited test merged
test('[1749-ad63ed] a bug-fix car marked Bug fix: yes with an even number is locked, gets its test from the stand-in author, and the queue holds it when the developer edits that test', async () => {
  world();
  await stationTick();
  assert.deepEqual((await asked(`SELECT input, value FROM \`{{project}}.{{dataset}}.train_inputs\` WHERE input LIKE 'car:%:bug_fix' ORDER BY input`)).map((r) => `${r.input} ${r.value}`), [`car:${CAR}:bug_fix yes`, `car:${CONTROL}:bug_fix yes`]);
  assert.deepEqual(await gateGo(CAR), { bugFix: true, lockedTest: null });
  await gateGo(CONTROL);
  assert.deepEqual((await asked(`SELECT car_issue, verdict, bug_fix FROM \`{{project}}.{{dataset}}.gate_runs\` ORDER BY car_issue`)).map((r) => [Number(r.car_issue), r.verdict, String(r.bug_fix)]), [[CAR, 'GO', 'true'], [CONTROL, 'GO', 'true']]);
  for (const car of [CAR, CONTROL]) recordAuthor(car, /** @type {any} */ (executionOf({ env: ENV })), { role: 'developer' });

  const control = await write(CONTROL);
  assert.deepEqual([control.code, control.result?.state, control.result?.why], [3, 'skipped', `#${CONTROL} is not in the locked arm (control): it goes on as any car`]);
  const written = await write(CAR);
  assert.equal(written.code, 0, written.out);
  const lock = written.result;
  assert.deepEqual([lock.state, lock.by, lock.files, lock.pushed], ['locked', 'codex', [FILE], true]);
  const [run] = authorRuns();
  assert.match(run.execution, /^command:[0-9a-f-]{36}$/);
  assert.notEqual(run.execution, DEVELOPER.id, "the author is a session of its own, never the developer's");
  assert.equal(git(WT[CAR], 'rev-parse', 'HEAD^'), git(WT[CAR], 'rev-parse', BASE), 'the test is the first commit over the base, failing there by RT_TEST_ONE');
  assert.equal(git(ORIGIN, 'rev-parse', BRANCH(CAR)), lock.commit);
  assert.deepEqual((await lockedRevisions(CAR)).map((r) => [r.revision, r.state, r.commit, r.author, r.files.map((f) => f.path)]), [[1, 'locked', lock.commit, run.execution, [FILE]]]);

  put(WT[CAR], 'lib/sum.mjs', 'export const sum = (a, b) => a + b;\n');
  put(WT[CAR], `changelog.d/${CAR}.md`, `**Change:** fix\n\n- **The sum.** It adds again (#${CAR}).\n`);
  git(WT[CAR], 'add', '-A');
  git(WT[CAR], 'commit', '-q', '-m', `fix(#${CAR}): the sum`);
  const held = await check(CAR);
  assert.deepEqual([held.code, held.out], [0, `== locked test: 1 file(s) by ${run.execution}, revision 1, held at ${git(WT[CAR], 'rev-parse', '--short=7', 'HEAD')}\n`]);
  const unlocked = await check(CONTROL);
  assert.deepEqual([unlocked.code, unlocked.out], [0, `== locked test: #${CONTROL} is not locked (control): no lock to hold\n`]);

  put(WT[CAR], FILE, SUM(1, 1, 3));
  git(WT[CAR], 'commit', '-q', '-am', 'the developer loosens the test');
  const edited = git(WT[CAR], 'rev-parse', 'HEAD');
  /** @type {string[]} */
  const said = [];
  const err = await releaseCar({ pr: PRS[CAR], target: `train/${VERSION}`, train: TRAIN, dryRun: true, sh: queueSh(CAR), log: (l) => said.push(l), lockedTests: checkLockedTests }).catch((e) => e);
  assert.equal(err?.step, 'start', String(err?.stack ?? err));
  assert.match(err.message, new RegExp(`^#${CAR}'s locked test is not held at ${edited.slice(0, 7)}: changed: ${FILE}: a locked file is its author's alone`));
  assert.ok(!said.some((l) => /Bug fix line/.test(l)), `the station's yes reached the queue's note check: ${said.join('\n')}`);
  assert.equal(git(WT[CAR], 'rev-parse', 'HEAD'), edited, 'nothing merged');
  assert.deepEqual(forge.calls.filter((c) => (c[0] === 'git' && ['merge', 'push', 'commit'].includes(c[1])) || (c[0] === 'gh' && c[2] === 'merge')), [], 'nothing merged, committed or pushed');
});

// protects: [1749-cb2886] the way back unjournalled, the developer's word lost, or a test contested for ever
test('[1749-cb2886] a flag, a revision and a keep are journalled, and a third flag blocks', async () => {
  git(WT[CAR], 'checkout', '-q', String((await lockedRevisions(CAR))[0].commit), '--', FILE);
  git(WT[CAR], 'commit', '-q', '-am', 'put the locked test back as its author left it');
  const back = git(WT[CAR], 'rev-parse', 'HEAD');
  assert.equal((await check(CAR)).code, 0);

  const revised = await flag('it asserts one sum only');
  assert.equal(revised.code, 0, revised.out);
  assert.deepEqual([revised.result.state, revised.result.revision, revised.result.files, revised.result.pushed], ['revised', 2, [FILE, MORE], true]);
  assert.equal(git(WT[CAR], 'rev-parse', 'HEAD^'), back);
  const kept = await flag('two sums are still one bug');
  assert.deepEqual([kept.code, kept.result.state, kept.result.revision, kept.result.commit], [0, 'kept', 3, revised.result.commit]);
  assert.equal((await check(CAR)).code, 0, 'the queue passes the lock in force, revision 3');
  const blocked = await flag('the third time');
  assert.deepEqual([blocked.code, blocked.result.state, blocked.result.block], [4, 'blocked', 'locked test contested three times']);

  const runs = authorRuns();
  assert.deepEqual(runs.map((r) => r.who), ['codex', 'author', 'author'], 'the third flag starts no author');
  assert.equal(new Set(runs.map((r) => r.execution)).size, 3, 'each answer in a fresh session');
  assert.ok(runs[1].prompt.includes('flag 1: it asserts one sum only'), "the author is given the developer's words");
  assert.deepEqual((await lockedRevisions(CAR)).map((r) => [r.revision, r.state, r.files.map((f) => f.path)]), [[1, 'locked', [FILE]], [2, 'locked', [FILE, MORE]], [3, 'kept', [FILE, MORE]]]);
  const events = await asked(`SELECT stage, detail FROM \`{{project}}.{{dataset}}.car_events\` WHERE branch = '${BRANCH(CAR)}' AND source = 'locked-test' ORDER BY recorded_at, stage`);
  assert.deepEqual(events.map((e) => e.stage), ['test_written', 'test_flagged', 'test_revised', 'test_flagged', 'test_kept', 'test_flagged']);
  assert.equal(events.at(-1).detail, 'locked test contested three times: flag 3: the third time');
  assert.deepEqual(forge.comments.map(([n, body]) => [n, body.split(':**')[0]]), [
    [PRS[CAR], '**Locked test flagged (#1742)'], [PRS[CAR], `**Locked test revised in \`${revised.result.commit.slice(0, 7)}\` (#1742)`],
    [PRS[CAR], '**Locked test flagged (#1742)'], [PRS[CAR], '**Locked test kept (#1742)'], [PRS[CAR], '**⛔ Locked test contested three times (#1742)'],
  ]);
});

// protects: [1749-985f65] the A/B read without the car, in the wrong arm, or with its way back and its author's runs left out
test('[1749-985f65] v_locked_tests shows the car in its arm with its measures', async () => {
  for (const car of [CAR, CONTROL]) {
    const synced = await syncPr(PRS[car], { gh: graph(car), env: ENV });
    assert.equal(synced.ok, true, JSON.stringify(synced));
    assert.deepEqual([synced.car.set_bug_fix, synced.car.set_locked_test], [true, car === CAR ? 'locked' : 'control'], "the arm by the car's GO");
    const author = authorCost(await asked(authorSql(car)));
    const session = { requests: 1, costUsd: 2, unpriced: 0, unmapped: 0, tokens: null };
    assert.equal((await record({ car_costs: [costRow({ pr: PRS[car], car: synced.car, reviews: [{ round: '1', source: 'car-report', cost_usd: '1' }], session, author })] }, { env: {} })).ok, true);
  }
  const columns = ['car_issue', 'train_issue', 'arm', 'prs', 'blocked', 'flags', 'revisions', 'keeps', 'author_none', 'in_production', 'settled', 'api_price_usd', 'test_author_cost_usd'];
  const rows = await asked(`SELECT ${columns.join(', ')} FROM \`{{project}}.{{dataset}}.v_locked_tests\` ORDER BY car_issue`);
  const cell = (/** @type {unknown} */ v) => (v === 'true' || v === 'false' ? v === 'true' : v != null && /^-?\d+(\.\d+)?$/.test(String(v)) ? Number(v) : v);
  assert.deepEqual(rows.map((r) => columns.map((c) => cell(r[c]))), [
    [CAR, TRAIN, 'locked', 1, true, 3, 1, 1, false, false, false, 3, 0],
    [CONTROL, TRAIN, 'control', 1, false, 0, 0, 0, false, false, false, 3, 0],
  ]);
  const section = lockedSection(await asked(lockedSql()), { now: AT('12:00') });
  assert.ok(['| bug-fix cars | 1 | 1 |', '| blocked cars | 1 | 0 |', '| flags / revisions / keeps | 3 / 1 / 1 | 0 / 0 / 0 |'].every((l) => section.includes(l)), section);
});
