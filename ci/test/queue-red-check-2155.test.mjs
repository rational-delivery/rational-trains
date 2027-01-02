// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { cacheRecord, github, normalise, patient } from '../ci-status.mjs';
import { fakeCi, fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { githubCi } from '../../lib/code-host/github/ci.mjs';
import { appliesTo, matches, triggersOf } from '../../lib/code-host/github/workflows.mjs';
import { inventoryProblems, reader } from '../../lib/rules-inventory.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { allowancesOf, checkRedChecks } from '../../train/queue-red-checks.mjs';
import { releaseHoldOf } from '../../train/queue-release-review.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { CHANGELOG, entry, inDir, repo, shIn, WHATSNEW, wn } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';

const ROOT = systemRoot();
const PR = 10;
const TRAIN = 2149;
const HEAD = 'a'.repeat(40);
const AT = HEAD.slice(0, 12);
const RULE = "Only the owner's `**Allowed red:** <check name>: <why>` line on train #2149 lets one through (#2155)";
const noWorkflows = !fs.existsSync(path.join(ROOT, '.github', 'workflows')) && 'skip: no .github/workflows, which the published tree leaves out (#2200)';
const WORKFLOWS = noWorkflows ? {} : Object.fromEntries(['macos-smoke.yml', 'sqlite-node.yml'].map((f) => [f, fs.readFileSync(path.join(ROOT, '.github', 'workflows', f), 'utf8')]));
const made = /** @type {string[]} */ ([]);
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

const url = (/** @type {number} */ job) => `https://github.com/o/r/actions/runs/7/job/${job}`;
/** @param {string} name @param {'passed' | 'failed' | 'pending' | 'not run'} state @param {Record<string, any>} [o] */
const jobOf = (name, state, o = {}) => ({ name, state, workflow: 'workflow:1', run: 7, attempt: 1, job: o.job ?? 1, url: url(o.job ?? 1), ...o });
const registered = (producers = [{ name: 'ci', run: 7, attempt: 1, done: true, conclusion: 'success' }]) => ({ state: /** @type {const} */ ('complete'), producers, reason: '' });
const incomplete = { state: /** @type {const} */ ('incomplete'), producers: [], reason: 'not registered yet: macos-smoke' };
const openPr = (/** @type {string} */ head, branch = 'train/0.8.4') => ({ number: PR, head, state: 'OPEN', title: 'feat: ours (#10)', branch });

/** A clock that moves only when slept, `onSleep` changing the world after each nap. @param {(n: number) => void} [onSleep] */
function clock(onSleep = () => {}) {
  let t = 0;
  const slept = /** @type {number[]} */ ([]);
  return { slept, now: () => t, pollMs: 30_000, sleep: async (/** @type {number} */ ms) => (slept.push(ms), (t += ms), onSleep(slept.length)) };
}

/** The gate on a fake CI's world for HEAD. @param {Record<string, any>} world @param {{ body?: string, minutes?: number, dryRun?: boolean, onSleep?: (w: any, n: number) => void }} [o] */
async function gate(world, { body = '', minutes = 1, dryRun = false, onSleep } = {}) {
  const ci = fakeCi({ prs: [openPr(HEAD)], ...world });
  const log = /** @type {string[]} */ ([]);
  const c = clock((n) => onSleep?.(ci.world, n));
  const out = await checkRedChecks({ pr: PR, train: TRAIN, head: HEAD, ci, readBody: () => body, log: (l) => log.push(l), dryRun, minutes, clock: c }).catch((/** @type {any} */ e) => e);
  return { out, log, slept: c.slept };
}
const holdOf = (/** @type {string} */ what) => `the checks on the merge candidate ${AT} hold its merge into main: ${what}. ${RULE}`;

/** A train's release commit whose version and notes are the ones the queue takes, so its head is the candidate. */
function releaseRepo() {
  const r = repo();
  made.push(r.dir);
  r.g('checkout', '-qb', 'train/0.9.98');
  r.w('src/car.js', 'export const car = 1;\n');
  r.w('VERSION', '0.1.11.0\n');
  r.w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n');
  r.w('apps/web/src/utils/changelog.generated.json', '["0.1.11"]\n');
  r.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'ours'), entry('0.1.10', 'ten')]));
  r.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')]));
  r.g('add', '-A');
  r.g('commit', '-qm', 'the release');
  return { ...r, head: r.g('rev-parse', 'HEAD').trim() };
}

/** @param {{ work: string }} r @param {ReturnType<typeof fakeHost>} host @param {ReturnType<typeof fakeCi>} ci @param {ReturnType<typeof fakeTracker>} [tracker] the train's, its lines judged for who wrote them */
async function queue(r, host, ci, tracker = undefined) {
  const { sh, calls } = shIn(r.work);
  const redChecks = (/** @type {any} */ o) => checkRedChecks({ ...o, ...(tracker ? { own: BOT, owners: ['ada'] } : { readBody: () => '' }), minutes: 1, clock: clock() });
  const out = await inDir(r.work, () => releaseCar({ pr: PR, target: 'main', train: TRAIN, releaseDate: () => '2026-10-08', sh, host, ci, ...(tracker && { tracker }), tag: () => null, headWaitMs: 0, recordImpl: async () => ({ ok: true }), log: () => {}, redChecks })).catch((/** @type {any} */ e) => e);
  return { out, calls };
}

// protects: [2155-4671b3] a train's release merged into main over a red check that RT_TEST_SOURCE does not name
test("[2155-4671b3] the queue holds a train's release PR into main on a failed check outside RT_TEST_SOURCE's list, beside a pending, a skipped and a green one; its green re-run merges", async () => {
  const r = releaseRepo();
  const lint = jobOf('lint', 'pending', { conclusion: 'queued', workflow: 'workflow:2', run: 8, job: 2 });
  const prs = [openPr(r.head, 'train/0.9.98')];
  const host = fakeHost({ prs });
  const ci = fakeCi({ prs, checks: { [r.head]: [jobOf('macos (24)', 'failed'), lint, jobOf('docs', 'failed', { conclusion: 'skipped', job: 3 }), jobOf('sqlite (24)', 'passed', { job: 4 })] }, registrations: { [r.head]: registered([{ name: 'ci', run: 7, attempt: 1, done: true, conclusion: 'failure' }, { name: 'lint', run: 8, attempt: 1, done: false, conclusion: '' }]) } });
  const held = await queue(r, host, ci);
  assert.equal(held.out.message, `the checks on the merge candidate ${r.head.slice(0, 12)} hold its merge into main: macos (24) failed: failure (${url(1)}); not settled yet: lint queued. ${RULE}`);
  assert.deepEqual([held.out.step, held.out.merged], ['start', false]);
  assert.ok(!host.calls.some((c) => c[0] === 'merge') && !held.calls.some((c) => /cloud-test\.sh$/.test(String(c[0])) || (c[0] === 'git' && c[1] === 'push')), 'neither tested, pushed nor merged');
  assert.equal(host.field(PR, 'state').value, 'OPEN');

  ci.world.checks = { [r.head]: [jobOf('macos (24)', 'failed'), jobOf('macos (24)', 'passed', { attempt: 2, job: 11 }), { ...lint, state: 'passed', conclusion: 'success' }, jobOf('docs', 'failed', { conclusion: 'skipped', job: 3 }), jobOf('sqlite (24)', 'passed', { job: 4 })] };
  ci.world.registrations = { [r.head]: registered([{ name: 'ci', run: 7, attempt: 1, done: true, conclusion: 'success' }, { name: 'lint', run: 8, attempt: 1, done: true, conclusion: 'success' }]) };
  const merged = await queue(r, host, ci);
  assert.equal(merged.out instanceof Error ? merged.out.message : null, null);
  assert.deepEqual([merged.out.head, merged.out.letThrough, host.field(PR, 'state').value], [r.head, '', 'MERGED']);
  assert.ok(host.calls.some((c) => c[0] === 'merge' && c[2] === r.head));
});

// protects: [2155-4671b3] an empty check list read as no checks: the gate passing before the code host registered what applies
test('[2155-4671b3] the gate waits through empty, then pending, then holds on the failure; an unregistered workflow holds at the limit; a confirmed absence passes at once', async () => {
  const seq = await gate({ registrations: { [HEAD]: incomplete } }, { minutes: 30, onSleep: (w, n) => {
    if (n === 1) Object.assign(w, { registrations: { [HEAD]: registered() }, checks: { [HEAD]: [jobOf('macos (24)', 'pending')] } });
    if (n === 2) w.checks[HEAD] = [jobOf('macos (24)', 'failed')];
  } });
  assert.equal(seq.out.message, holdOf(`macos (24) failed: failure (${url(1)})`));
  assert.deepEqual(seq.slept, [30_000, 30_000]);
  assert.deepEqual(seq.log, [`== waiting up to 30 min for the checks on ${AT} to register and settle: not registered yet: macos-smoke`]);

  const late = await gate({ registrations: { [HEAD]: incomplete } });
  assert.equal(late.out.message, holdOf('after 1 min, not registered yet: macos-smoke'));
  assert.deepEqual(late.slept, [30_000, 30_000]);
  const unknown = await gate({ checks: { [HEAD]: [jobOf('lint', 'passed')] } });
  assert.equal(unknown.out.message, holdOf(`after 1 min, the world names no registration at ${HEAD.slice(0, 7)}`));
  const unread = await gate({ registrations: { [HEAD]: registered() }, fail: { checks: 'error' } });
  assert.equal(unread.out.message, holdOf('the checks could not be read in 1 min (checks failed)'));

  const none = await gate({ registrations: { [HEAD]: { state: 'none', producers: [], reason: '' } } });
  assert.deepEqual([none.out, none.slept, none.log], [[], [], [`== the checks on ${AT}: none failed, unrun or unsettled`]]);
  const starting = await gate({ registrations: { [HEAD]: registered([{ name: 'ci', run: 7, attempt: 1, done: false, conclusion: '' }]) }, checks: { [HEAD]: [jobOf('build', 'passed')] } });
  assert.equal(starting.out.message, holdOf('ci still starting its jobs after 1 min'));
});

// protects: [2155-4671b3] a superseded failure holding the merge, or a current failing matrix job let through
test('[2155-4671b3] what stands is current(): a failed run replaced by a green attempt or run passes, a failing matrix job of the attempt holds, skipped and neutral pass', async () => {
  const pass = async (/** @type {any[]} */ checks) => (await gate({ registrations: { [HEAD]: registered() }, checks: { [HEAD]: checks } })).out;
  assert.deepEqual(await pass([jobOf('macos (24)', 'failed'), jobOf('macos (24)', 'passed', { attempt: 2, job: 11 })]), []);
  assert.deepEqual(await pass([jobOf('macos (24)', 'failed', { run: 7 }), jobOf('macos (24)', 'passed', { run: 9, job: 21 })]), []);
  assert.deepEqual(await pass([jobOf('docs', 'failed', { conclusion: 'skipped' }), jobOf('lint', 'failed', { conclusion: 'neutral', job: 2 })]), []);
  const matrix = await pass([jobOf('macos (24)', 'passed'), jobOf('macos (26)', 'failed', { job: 2 }), jobOf('macos (26)', 'passed', { job: 3, run: 6 })]);
  assert.equal(matrix.message, holdOf(`macos (26) failed: failure (${url(2)})`));
  const ci = fakeCi({ prs: [openPr(HEAD)], registrations: { [HEAD]: registered() } });
  const elsewhere = Object.freeze({ ...ci, checks: () => ({ ok: true, value: [{ ...jobOf('lint', 'failed'), sha: 'f'.repeat(40), conclusion: 'failure' }] }) });
  assert.deepEqual(await checkRedChecks({ pr: PR, train: TRAIN, head: HEAD, ci: /** @type {any} */ (elsewhere), readBody: () => '', log: () => {}, minutes: 1, clock: clock() }), [], "another commit's check is no evidence");
});

// protects: [2155-066c33] the owner's allowance letting another check through, matching a workflow's name, or going unsaid
test("[2155-066c33] an **Allowed red:** line lets its one check through, said with its why; another red still holds, a green one's line is ignored and said once", async () => {
  const body = ['**Allowed red:** macos (26): the macOS runner is away', '**Allowed red:** sqlite (26): green anyway', '**Allowed red:** no name at all', '<!-- **Allowed red:** lint: inside a comment -->', '  - **Allowed red:** lint: inside a bullet'].join('\n');
  assert.deepEqual(allowancesOf(body), [{ name: 'macos (26)', why: 'the macOS runner is away' }, { name: 'sqlite (26)', why: 'green anyway' }, { name: '', why: 'no name at all' }]);
  const red = [jobOf('macos (26)', 'failed'), jobOf('sqlite (24)', 'failed', { job: 2 }), jobOf('sqlite (26)', 'passed', { job: 3 }), jobOf('lint', 'failed', { job: 4 })];
  const held = await gate({ registrations: { [HEAD]: registered() }, checks: { [HEAD]: red } }, { body });
  assert.equal(held.out.message, holdOf(`sqlite (24) failed: failure (${url(2)}); lint failed: failure (${url(4)})`));

  const late = jobOf('docs', 'pending', { job: 5 });
  const through = await gate({ registrations: { [HEAD]: registered() }, checks: { [HEAD]: [red[0], red[2], late] } }, { body, onSleep: (w) => (w.checks[HEAD][2] = { ...late, state: 'passed', conclusion: 'success' }) });
  assert.deepEqual([through.out, through.slept.length], [['macos (26) red'], 1]);
  assert.deepEqual(through.log.slice(1), [
    `== Allowed red: macos (26) is red on ${AT}, and the owner's line lets it through: the macOS runner is away`,
    `== Allowed red: sqlite (26) is green on ${AT}: its line is ignored`,
    '== Allowed red: a line with no "<check name>: <why>" is ignored: no name at all',
    `== the checks on ${AT}: none failed, unrun or unsettled but those the owner let through`,
  ]);
  const workflow = await gate({ registrations: { [HEAD]: registered() }, checks: { [HEAD]: [jobOf('macos (24)', 'failed')] } }, { body: '**Allowed red:** macos: the workflow, not its job' });
  assert.equal(workflow.out.message, holdOf(`macos (24) failed: failure (${url(1)})`), "a workflow's name is no job's");
  const absent = await gate({ registrations: { [HEAD]: registered() } }, { body: '**Allowed red:** macos (24): not here' });
  assert.ok(absent.log.includes(`== Allowed red: macos (24) names no check on ${AT}: its line is ignored`));
});

/** The train's issue on a tracker, its body's edits given newest first as [who, the lines]. @param {[string | null, string | null][]} edits */
function written(edits) {
  const at = (/** @type {number} */ i) => `2027-01-01T09:${String(59 - i).padStart(2, '0')}:00Z`;
  const history = edits.map(([author, body], i) => ({ id: `E${edits.length - i}`, at: at(i), writtenAt: at(i), author, body }));
  return fakeTracker({ issues: [{ number: TRAIN, url: '', state: 'OPEN', body: String(edits[0][1]), author: 'ada', createdAt: at(edits.length - 1), ...(edits.length > 1 ? { history } : {}) }] });
}
const LINE = '**Allowed red:** macos (24): the runner is away';
const BOT = 'trains[bot]';

// protects: [2963-6c8dd6] a release let out over a failed check by a line the factory's own account wrote, or held against an owner's own
test("[2963-6c8dd6] with an account of the factory's own, an **Allowed red:** line counts while the edit that wrote it was an owner's, whoever edits the train later; any other is said, and holds", async () => {
  const red = { registrations: { [HEAD]: registered() }, checks: { [HEAD]: [jobOf('macos (24)', 'failed')] } };
  const ask = async (/** @type {[string | null, string | null][]} */ edits, /** @type {Record<string, any>} */ who = { own: BOT, owners: ['ada'] }) => {
    const tracker = written(edits);
    const log = /** @type {string[]} */ ([]);
    const gate = releaseHoldOf({ today: true, branch: 'train/0.8.4', train: TRAIN, pr: PR, red: (o) => checkRedChecks({ ...o, ...who, minutes: 1 }), body: () => String(edits[0][1]), tracker, ci: fakeCi({ prs: [openPr(HEAD)], ...red }), clock: clock(), log: (l) => log.push(l) });
    const error = await gate.candidate({ head: HEAD, carHead: HEAD, run: { carHead: HEAD, made: null, pushing: false }, dryRun: false, publish: () => '' }).then(() => null, (/** @type {any} */ e) => e.message);
    return { error, log, tracker };
  };
  const ignored = (/** @type {string} */ why) => `The line for macos (24) is ignored, ${why}. `;
  const heldFor = (/** @type {string} */ why) => holdOf(`macos (24) failed: failure (${url(1)})`).replace('Only the owner', `${ignored(why)}Only the owner`);

  const notOwner = (/** @type {string} */ who) => `written by ${who}, not one of RT_OWNERS (ada)`;
  const lost = 'the edit that wrote it was not found';
  for (const [edits, why] of /** @type {[[string | null, string | null][], string][]} */ ([
    [[[BOT, LINE], ['ada', 'the plan']], notOwner(`@${BOT}`)],
    [[['ada', `${LINE}\nmore`], [BOT, LINE], ['ada', 'the plan']], notOwner(`@${BOT}`)],
    [[[BOT, LINE], [BOT, 'taken out'], ['ada', LINE]], notOwner(`@${BOT}`)],
    [[[BOT, `${LINE} still`], ['ada', LINE], ['ada', 'the plan']], notOwner(`@${BOT}`)],
    [[[null, LINE], ['ada', 'the plan']], notOwner('unknown (its author was not read)')],
    [[['ada', LINE], [BOT, null], ['ada', 'the plan']], lost],
    [[...Array(51).fill(['ada', LINE]), ['ada', 'the plan']], `${lost} (the edit that wrote it is older than #${TRAIN}'s last 50 revisions)`],
  ])) {
    const { error, log } = await ask(edits);
    assert.equal(error, heldFor(why));
    assert.equal(log[0], `== Allowed red: the line for macos (24) is ignored, ${why}`);
  }

  for (const edits of /** @type {[string, string][][]} */ ([[[BOT, `${LINE}\n**State:** running`], [BOT, `x\n${LINE}`], ['Ada', LINE], [BOT, 'the plan']], [[BOT, `${LINE}\nmore`], ['ada', LINE]], [['ada', LINE]]])) assert.equal((await ask(edits)).error, null);
  const unread = written([['ada', LINE]]);
  unread.world.fail = { revisions: 'HTTP 502' };
  await assert.rejects(checkRedChecks({ pr: PR, train: TRAIN, head: HEAD, ci: fakeCi(red), readBody: () => LINE, tracker: unread, own: BOT, owners: ['ada'], log: () => {} }), /lines could not be read \(HTTP 502\); nothing was released/);

  const r = releaseRepo();
  const prs = [openPr(r.head, 'train/0.9.98')];
  const host = fakeHost({ prs });
  const ci = fakeCi({ prs, registrations: { [r.head]: registered() }, checks: { [r.head]: [jobOf('macos (24)', 'failed')] } });
  assert.match((await queue(r, host, ci, written([[BOT, LINE], ['ada', 'the plan']]))).out.message, /The line for macos \(24\) is ignored, written by @trains\[bot\]/);
  assert.equal(host.field(PR, 'state').value, 'OPEN');
  assert.match((await queue(r, host, ci, written([[BOT, `${LINE}\nmore`], ['ada', LINE], [BOT, 'the plan']]))).out.letThrough, /let through macos \(24\) red/);
  assert.equal(host.field(PR, 'state').value, 'MERGED');

  const none = await ask([['mallory', LINE], ['ada', 'the plan']], { own: null, owners: ['ada'] });
  assert.deepEqual([none.error, none.tracker.calls.filter(([op]) => op === 'revisions')], [null, []], 'with no such account the line is read as before, and nobody is asked who wrote it');
});

/** A simulated gh for GitHub's CI: the PR, its files, the commit's workflow files, their states, runs and checks. @param {Record<string, any>} [o] */
function simulated({ head = HEAD, base = 'main', branch = 'train/0.8.4', files = /** @type {string[]} */ ([]), workflows = /** @type {Record<string, string> | null} */ (WORKFLOWS), states = /** @type {Record<string, string>} */ ({}), runs = /** @type {any[]} */ ([]), checkRuns = /** @type {any[]} */ ([]), jobs = /** @type {Record<string, any>} */ ({}), owner = 'User', runners = /** @type {any[] | null} */ (null) } = {}) {
  const asked = /** @type {string[][]} */ ([]);
  const json = (/** @type {unknown} */ v) => JSON.stringify(v);
  const page = (/** @type {string} */ key, /** @type {any[]} */ items, extra = {}) => json({ ...extra, total_count: items.length, [key]: items });
  const answer = (/** @type {string[]} */ args) => {
    if (args[0] === 'pr' && args[1] === 'view') return json({ headRefOid: head, headRefName: branch, baseRefName: base });
    if (args[1] === 'graphql') return json({ data: { repository: { object: workflows && { entries: Object.entries(workflows).map(([name, text]) => ({ name, path: `.github/workflows/${name}`, type: 'blob', object: { text } })) } } } });
    if (args[1] === '--paginate') return files.map((f) => `${f}\n`).join('');
    const at = String(args[1]);
    const job = /actions\/jobs\/(\d+)$/.exec(at);
    if (job) return json(jobs[job[1]]);
    if (/actions\/workflows\?/.test(at)) return page('workflows', Object.keys(workflows ?? {}).map((name, i) => ({ id: 100 + i, name: name.replace(/\.yml$/, ''), path: `.github/workflows/${name}`, state: states[name] ?? 'active' })));
    if (/actions\/runs\?head_sha=/.test(at)) return page('workflow_runs', runs);
    if (/\/status\?/.test(at)) return page('statuses', [], { sha: head });
    if (/check-runs\?/.test(at)) return page('check_runs', checkRuns);
    if (/actions\/runners\?/.test(at)) {
      if (!runners) throw new Error('HTTP 403: Must have admin rights to Repository.');
      return page('runners', runners);
    }
    if (at === 'repos/{owner}/{repo}') return json({ owner: { type: owner } });
    throw new Error(`unexpected: gh ${args.join(' ')}`);
  };
  return { asked, sh: (/** @type {string} */ _cmd, /** @type {string[]} */ args) => (asked.push(args), answer(args)) };
}
const flow = (/** @type {string} */ file, suite = 50, status = 'completed', conclusion = status === 'completed' ? 'success' : null) => ({ id: suite, workflow_id: file === 'macos-smoke.yml' ? 100 : 101, name: file.replace(/\.yml$/, ''), path: `.github/workflows/${file}`, status, conclusion, check_suite_id: suite, run_attempt: 1 });
/** A check run, queued while its conclusion is null. @param {string} name @param {number} id @param {string | null} conclusion */
const run = (name, id, conclusion, suite = 50) => ({ id, name, head_sha: HEAD, status: conclusion ? 'completed' : 'queued', conclusion, html_url: url(id), check_suite: { id: suite } });

// protects: [2155-4671b3] GitHub's registration read as complete while a workflow the PR starts has not registered, or as pending forever when none applies
// protects: a tree without .github/workflows failing at load instead of skipping the one case that reads them
test("[2155-4671b3] on GitHub the commit's workflows are read against the PR's base and files: one it starts unregistered is incomplete, none applying is none, past GitHub's 300 files unknown", { skip: noWorkflows }, () => {
  const read = (/** @type {Record<string, any>} */ o) => {
    const s = simulated(o);
    const ci = githubCi({ sh: s.sh });
    return { r: ci.registration(PR, HEAD), ci, asked: s.asked };
  };
  const both = read({ files: ['lib/sqlite.mjs', 'CHANGELOG.md'] });
  assert.deepEqual(both.r.value, { state: 'incomplete', producers: [], reason: 'not registered yet: macos-smoke, sqlite-node' });
  const ran = read({ files: ['lib/sqlite.mjs'], runs: [flow('macos-smoke.yml', 50), flow('sqlite-node.yml', 60, 'in_progress')] });
  assert.deepEqual(ran.r.value, { state: 'complete', producers: [{ name: 'macos-smoke', run: 50, attempt: 1, done: true, conclusion: 'success' }, { name: 'sqlite-node', run: 60, attempt: 1, done: false, conclusion: '' }], reason: '' });
  assert.deepEqual(read({ files: ['CHANGELOG.md', 'VERSION'] }).r.value, { state: 'none', producers: [], reason: '' });
  assert.deepEqual(read({ files: ['train/doctor/core.mjs'], states: { 'macos-smoke.yml': 'disabled_manually' } }).r.value.state, 'none', 'a disabled workflow starts nothing');
  assert.deepEqual(read({ files: ['CHANGELOG.md'], workflows: null }).r.value.state, 'none', 'no workflow folder at the commit');
  assert.equal(read({ files: ['lib/sqlite.mjs'], base: 'train/0.8.4' }).r.value.reason, 'not registered yet: sqlite-node', "macos-smoke's pull requests are main's alone");
  const many = read({ files: ['lib/sqlite.mjs', ...Array.from({ length: 300 }, (_, i) => `docs/p${i}.md`)] }).r.value;
  assert.deepEqual([many.state, many.reason], ['unknown', "it cannot be told whether GitHub starts macos-smoke (GitHub reads the first 300 of the pull request's 301 files); sqlite-node (GitHub reads the first 300 of the pull request's 301 files)"]);
  const behind = read({ head: 'b'.repeat(40) }).r.value;
  assert.deepEqual([behind.state, behind.reason], ['incomplete', `PR #${PR}'s head reads bbbbbbbbbbbb, not ${AT} yet`]);
  const again = both.ci.registration(PR, HEAD);
  assert.equal(again.value.state, 'incomplete');
  assert.deepEqual(both.asked.map((a) => a[1]).filter((a) => a === 'graphql' || a === '--paginate'), ['--paginate', 'graphql'], 'the files and the workflows are read once per commit');
});

// protects: [2155-4671b3] a workflow's on: misread, so a workflow GitHub starts is skipped or one it skips is waited for
test("[2155-4671b3] a workflow's on: is read in its common shapes, GitHub's filter patterns match as GitHub's do, and a shape not read is unknown, never skipped", () => {
  const pr = { base: 'main', branch: 'train/0.8.4', files: ['lib/a.mjs'] };
  assert.equal(appliesTo(triggersOf('on: push\njobs: {}\n'), pr), true);
  assert.equal(appliesTo(triggersOf("on: [workflow_dispatch, 'schedule']\n"), pr), false);
  assert.equal(appliesTo(triggersOf('name: x\non:\n  pull_request:\n    branches: [main] # the release\n    paths:\n    - "lib/**"\n    - \'!lib/b.mjs\'\njobs:\n  x: {}\n'), pr), true);
  assert.equal(appliesTo(triggersOf('on:\n  pull_request:\n    paths: [lib/b.mjs]\n  workflow_dispatch:\n    inputs:\n      a:\n        type: string\n'), pr), false);
  assert.equal(appliesTo(triggersOf('on:\n  pull_request:\n    types: [closed]\n'), pr), false);
  assert.match(String(appliesTo(triggersOf('on:\n  pull_request:\n    types: [opened]\n'), pr)), /leave the candidate's event open/);
  assert.equal(appliesTo(triggersOf('on:\n  pull_request:\n    branches-ignore: [main]\n  push:\n    tags: [v*]\n'), pr), false);
  assert.equal(appliesTo(triggersOf("on:\n  push:\n    branches: ['train/*']\n"), pr), true);
  assert.match(String(appliesTo(triggersOf('on:\n  push:\n    paths: [lib/**]\n'), pr)), /compares the push/);
  for (const text of ['on:\n  pull_request: &x\n', 'on:\n  pull_request:\n    paths: *x\n', 'on:\n  pull_request:\n    filters: [a]\n', 'jobs: {}\n']) assert.throws(() => triggersOf(text), /not read here|no on:/, text);
  assert.ok(matches(['**/*-macos.test.mjs'], 'x-macos.test.mjs') && matches(['**/*-macos.test.mjs'], 'ci/test/x-macos.test.mjs'));
  assert.ok(matches(['train/doctor*'], 'train/doctor.mjs') && !matches(['train/doctor*'], 'train/doctor/core.mjs') && matches(['train/doctor/**'], 'train/doctor/core.mjs'));
  assert.ok(matches(['train/*'], 'train/0.8.4') && !matches(['lib/**', '!lib/b.mjs'], 'lib/b.mjs') && matches(['quality/sqlite-*.mjs'], 'quality/sqlite-views.mjs'));
});

// protects: [2155-066c33] an allowance matched against a name the GitHub adapter does not give, so #2149's two lines miss its macOS jobs
test("[2155-066c33] #2149's two lines, matched against the GitHub adapter's own check names, let macos (24) and macos (26) through and nothing else", async () => {
  const body = [
    "**Allowed red:** macos (24): the owner's answer at the go, 2026-12-07, for the `macos-smoke` workflow's matrix job on Node 24: the macOS runner may be unavailable at this train's release; it holds only while the Linux SQLite job that #2111 adds is green on the same head, and the conductor checks that job before the merge and stops if it is red.",
    "**Allowed red:** macos (26): the same answer, for the same workflow's matrix job on Node 26, with the same condition. (The check names are the jobs' names as the code host reports them, which #2155 matches exactly: its grill of 2026-12-07.)",
  ].join('\n');
  const s = simulated({ files: ['lib/sqlite.mjs'], runs: [flow('macos-smoke.yml', 50, 'completed', 'failure'), flow('sqlite-node.yml', 60)], checkRuns: [run('macos (24)', 1, 'failure'), run('macos (26)', 2, 'cancelled'), run('sqlite (24)', 3, 'success', 60), run('sqlite (26)', 4, 'success', 60)] });
  const ci = githubCi({ sh: s.sh });
  assert.deepEqual(ci.checks(HEAD).value.map((c) => [c.name, c.state]), [['macos (24)', 'failed'], ['macos (26)', 'not run'], ['sqlite (24)', 'passed'], ['sqlite (26)', 'passed']]);
  const log = /** @type {string[]} */ ([]);
  const out = await checkRedChecks({ pr: PR, train: TRAIN, head: HEAD, ci, readBody: () => body, log: (l) => log.push(l), minutes: 1, clock: clock() });
  assert.deepEqual(out, ['macos (24) red', 'macos (26) not run']);
  const sqliteRed = simulated({ files: ['lib/sqlite.mjs'], runs: [flow('macos-smoke.yml', 50, 'completed', 'failure'), flow('sqlite-node.yml', 60, 'completed', 'failure')], checkRuns: [run('macos (24)', 1, 'failure'), run('sqlite (24)', 3, 'failure', 60)] });
  const held = await checkRedChecks({ pr: PR, train: TRAIN, head: HEAD, ci: githubCi({ sh: sqliteRed.sh }), readBody: () => body, log: () => {}, minutes: 1, clock: clock() }).catch((/** @type {any} */ e) => e);
  assert.equal(held.message, holdOf(`sqlite (24) failed: failure (${url(3)})`), 'the Linux SQLite job is no macOS job');
});

// protects: [2155-da2361] a cancelled check, or one waiting for a runner that is not there, held as failed, or let through
test('[2155-da2361] a cancelled check, and a self-hosted job queued with no online runner, hold as not run; back online and green it passes; an Allowed red line lets it through as not run', async () => {
  const cancelled = await gate({ registrations: { [HEAD]: registered() }, checks: { [HEAD]: [jobOf('macos (24)', 'not run')] } });
  assert.equal(cancelled.out.message, holdOf(`macos (24) not run: cancelled (${url(1)})`));
  assert.deepEqual(cancelled.slept, [], 'held at once, never as failed');

  const queued = jobOf('macos (24)', 'pending', { conclusion: 'queued', labels: ['self-hosted', 'macOS'] });
  const offline = { complete: true, list: [{ name: 'mini', online: false, labels: ['self-hosted', 'macOS', 'ARM64'] }] };
  const away = await gate({ registrations: { [HEAD]: registered() }, checks: { [HEAD]: [queued] }, runners: offline });
  assert.equal(away.out.message, holdOf(`macos (24) not run: queued, and no online runner carries self-hosted, macOS; the runners: mini offline (self-hosted, macOS, ARM64) (${url(1)})`));
  const back = await gate({ registrations: { [HEAD]: registered() }, checks: { [HEAD]: [queued] }, runners: offline }, { minutes: 30, onSleep: (w, n) => {
    if (n === 1) w.runners.list[0].online = true;
    if (n === 2) w.checks[HEAD] = [{ ...queued, state: 'passed', conclusion: 'success' }];
  } });
  assert.deepEqual([back.out, back.slept.length], [[], 2]);
  for (const runners of [{ complete: true, list: [] }, { complete: false, list: offline.list }]) {
    const hosted = await gate({ registrations: { [HEAD]: registered() }, checks: { [HEAD]: [{ ...queued, labels: runners.complete ? ['macos-latest'] : queued.labels }] }, runners });
    assert.equal(hosted.out.message, holdOf(`macos (24) still queued after 1 min (${url(1)})`), 'a hosted job, or a runner list that is not the whole, is waited for and never not run');
  }
  const allowed = await gate({ registrations: { [HEAD]: registered() }, checks: { [HEAD]: [queued, jobOf('macos (26)', 'not run', { job: 2 })] }, runners: offline }, { body: '**Allowed red:** macos (24): runner away\n**Allowed red:** macos (26): runner away' });
  assert.deepEqual([allowed.out, allowed.slept], [['macos (24) not run', 'macos (26) not run'], []]);
  const hold = releaseHoldOf({ today: true, branch: 'train/0.8.4', train: TRAIN, pr: PR, red: async () => ['macos (24) not run'], ci: fakeCi(), log: () => {} });
  await hold.candidate({ head: HEAD, carHead: HEAD, run: { carHead: HEAD, made: null, pushing: false }, dryRun: false, publish: () => assert.fail('the head is published') });
  assert.equal(hold.letThrough(), " The owner's **Allowed red:** lines let through macos (24) not run (#2155).");
});

// protects: [2155-da2361] the shared reader still counting cancelled as failed, or its wait saying nothing of a runner that is not there
test('[2155-da2361] the shared reader: cancelled is not run, a job of a self-hosted pool with no online runner says so where the list is whole, and the wait says it waited for that runner', async () => {
  const read = (/** @type {Record<string, any>} */ o) => {
    const s = simulated({ checkRuns: [run('macos (24)', 1, null), run('lint', 2, 'cancelled')], runs: [flow('macos-smoke.yml', 50, 'queued')], ...o });
    return { found: github(HEAD, { gh: (args) => JSON.parse(s.sh('gh', args)), repo: '{owner}/{repo}' }), asked: s.asked };
  };
  const selfHosted = { 1: { labels: ['self-hosted', 'macOS'] } };
  const away = read({ jobs: selfHosted, runners: [{ name: 'mini', status: 'offline', labels: [{ name: 'self-hosted' }, { name: 'macOS' }] }] });
  assert.deepEqual(away.found.map((c) => [c.name, c.state, c.noRunner ?? null]), [['macos (24)', 'pending', 'queued, and no online runner carries self-hosted, macOS; the runners: mini offline (self-hosted, macOS)'], ['lint', 'not run', null]]);
  assert.equal(read({ jobs: selfHosted, runners: [{ name: 'mini', status: 'online', labels: [{ name: 'self-hosted' }, { name: 'macOS' }] }] }).found[0].noRunner, undefined);
  assert.equal(read({ jobs: selfHosted, owner: 'Organization', runners: [] }).found[0].noRunner, undefined, "an organisation's runners are not the repository's list");
  assert.equal(read({ jobs: selfHosted }).found[0].noRunner, undefined, 'a list that cannot be read proves nothing');
  const hosted = read({ jobs: { 1: { labels: ['macos-latest'] } }, runners: [] });
  assert.equal(hosted.found[0].noRunner, undefined);
  assert.ok(!hosted.asked.some((a) => /runners|^repos\/\{owner\}\/\{repo\}$/.test(String(a[1]))), 'a hosted job never reads the runners');

  const required = (/** @type {any[]} */ checks) => normalise(checks.map((c) => ({ sha: HEAD, url: '', ...c })), HEAD, ['macos (24)']);
  const unrun = required([{ name: 'macos (24)', state: 'not run', conclusion: 'cancelled' }]);
  assert.deepEqual([unrun.state, unrun.reason, cacheRecord(unrun, 'train/0.8.4').verdict], ['not run', `on ${HEAD.slice(0, 7)}: macos (24) cancelled`, 'NOT RUN']);
  assert.equal(required([{ name: 'macos (24)', state: 'not run', conclusion: 'cancelled' }, { name: 'macos (24)', state: 'failed', conclusion: 'failure' }]).state, 'failed', 'two that stand count the worse');
  const c = clock();
  assert.equal((await patient({ read: async () => unrun }, 30, c).read(HEAD)).state, 'not run');
  assert.deepEqual(c.slept, [], 'a check not run ends the wait at once');
  const waiting = required([{ name: 'macos (24)', state: 'pending', conclusion: 'queued', noRunner: 'queued, and no online runner carries self-hosted' }]);
  const missing = await patient({ read: async () => waiting }, 1, clock()).read(HEAD);
  assert.deepEqual([missing.state, missing.reason], ['missing', `not settled after 1 min, waiting for a runner that is not there (macos (24) queued, and no online runner carries self-hosted), on ${HEAD.slice(0, 7)}: macos (24) queued`]);
});

// protects: [2155-4671b3] a candidate the queue made held on checks that ran on another commit, or a dry run that pushes
test('[2155-4671b3] a candidate the queue made is published before its checks are read, and stays published on a hold; a dry run publishes nothing; a hotfix meets no gate', async () => {
  const order = /** @type {string[]} */ ([]);
  const red = async (/** @type {any} */ o) => {
    order.push(`read ${o.head.slice(0, 1)} dry=${o.dryRun}`);
    if (!o.dryRun) throw new Error('macos (24) failed');
    return [];
  };
  const hold = releaseHoldOf({ today: true, branch: 'train/0.8.4', train: TRAIN, pr: PR, red, ci: fakeCi(), log: () => {} });
  const runState = { carHead: 'c'.repeat(40), made: null, pushing: false };
  const err = await hold.candidate({ head: HEAD, carHead: 'c'.repeat(40), run: runState, dryRun: false, publish: () => (order.push('publish'), 'train/0.8.4') }).catch((/** @type {any} */ e) => e);
  assert.deepEqual([order, err.step, err.merged, runState.candidate], [['publish', 'read a dry=false'], 'start', false, { sha: HEAD, ref: 'train/0.8.4' }]);
  order.length = 0;
  await hold.candidate({ head: HEAD, carHead: 'c'.repeat(40), run: { carHead: 'c'.repeat(40), made: null, pushing: false }, dryRun: true, publish: () => assert.fail('a dry run pushes nothing') });
  assert.deepEqual(order, ['read a dry=true']);
  const hotfix = releaseHoldOf({ today: true, branch: 'fix/2155-hotfix', train: null, pr: PR, red: () => assert.fail('a hotfix meets no gate'), ci: fakeCi(), log: () => {} });
  await hotfix.candidate({ head: HEAD, carHead: HEAD, run: runState, dryRun: false, publish: () => '' });
  assert.equal(hotfix.letThrough(), '');
  assert.match(fs.readFileSync(path.join(ROOT, 'train/release-queue.mjs'), 'utf8'), /releaseCar\(\{[^\n]*redChecks: checkRedChecks,[^\n]*\}\)/, 'the CLI passes the real gate');
});

// protects: [2155-4671b3] a pass decided on checks read before the registration that called their run done
test('[2155-4671b3] the registration is read before the checks, so a run it reads as done has its late failure in the same reading', async () => {
  const ci = fakeCi({ prs: [openPr(HEAD)], checks: { [HEAD]: [jobOf('build', 'passed')] }, registrations: { [HEAD]: registered() } });
  const order = /** @type {string[]} */ ([]);
  const racing = Object.freeze({
    ...ci,
    registration: (/** @type {number} */ pr, /** @type {string} */ sha) => {
      order.push('registration');
      ci.world.checks = { [HEAD]: [jobOf('build', 'passed'), jobOf('lint', 'failed', { job: 2 })] };
      return ci.registration(pr, sha);
    },
    checks: (/** @type {string} */ sha) => (order.push('checks'), ci.checks(sha)),
  });
  const held = await checkRedChecks({ pr: PR, train: TRAIN, head: HEAD, ci: /** @type {any} */ (racing), readBody: () => '', log: () => {}, minutes: 1, clock: clock() }).catch((/** @type {any} */ e) => e);
  assert.deepEqual(order, ['registration', 'checks']);
  assert.equal(held.message, holdOf(`lint failed: failure (${url(2)})`));
});

// protects: [2155-066c33] an allowed job standing for the jobs its run starts after it, which no line allows
test('[2155-066c33] a run whose only running job is allowed is waited for: a later job that fails holds; a run that never finishes goes through at the limit, said', async () => {
  const body = '**Allowed red:** build: the runner is away';
  const world = { registrations: { [HEAD]: registered([{ name: 'ci', run: 7, attempt: 1, done: false, conclusion: '' }]) }, checks: { [HEAD]: [jobOf('build', 'pending', { conclusion: 'queued' })] } };
  const later = await gate(world, { body, minutes: 30, onSleep: (w) => (w.checks[HEAD] = [jobOf('build', 'passed'), jobOf('test', 'failed', { job: 2 })]) });
  assert.equal(later.out.message, holdOf(`test failed: failure (${url(2)}); not settled yet: ci is still starting its jobs`), 'the job after the allowed one is read');
  assert.deepEqual(later.log, [`== waiting up to 30 min for the checks on ${AT} to register and settle: ci is still starting its jobs`]);
  const never = await gate(world, { body });
  assert.deepEqual([never.out, never.slept.length], [['build not settled', 'ci not finished'], 2]);
  assert.ok(never.log.includes("== Allowed red: the run ci has not finished in 1 min, and the owner's lines name every check it registered: it goes through"));
  const mixed = await gate({ ...world, checks: { [HEAD]: [jobOf('build', 'pending', { conclusion: 'queued' }), jobOf('lint', 'passed', { job: 2 })] } }, { body });
  assert.equal(mixed.out.message, holdOf('ci still starting its jobs after 1 min'), 'a run with a check no line names is never let through unfinished');
});

// protects: [2155-4671b3] a list of events under on: read as no trigger, so a workflow GitHub starts is never waited for
test("[2155-4671b3] on: with its events listed below it, at its own column or indented, is read; on: with nothing readable under it is unknown, never no trigger", () => {
  const pr = { base: 'main', branch: 'train/0.8.4', files: ['lib/a.mjs'] };
  assert.equal(appliesTo(triggersOf('on:\n- push\n- pull_request\njobs:\n  x: {}\n'), pr), true);
  assert.equal(appliesTo(triggersOf('on:\n  - pull_request\njobs: {}\n'), pr), true);
  assert.equal(appliesTo(triggersOf('on:\n- workflow_dispatch\njobs: {}\n'), pr), false);
  for (const text of ['on:\njobs: {}\n', 'on:\n\n# nothing\njobs: {}\n', 'on:\n- pull_request:\n    branches: [main]\n']) assert.throws(() => triggersOf(text), /nothing under it|not an event's name|not read here/, text);
});

// protects: [2155-0123e9] the rule unwritten, its inventory line missing, or a template that does not name the owner's line
test('[2155-0123e9] instructions/release.md holds the rule with its inventory line, and both train templates name the **Allowed red:** line', () => {
  const release = fs.readFileSync(path.join(ROOT, 'instructions/release.md'), 'utf8');
  assert.match(release, /\*\*A red check holds a train's release into main\*\* \(#2155\)[\s\S]*?`\*\*Allowed red:\*\* <check name>: <why>`, one line per check/);
  assert.match(fs.readFileSync(path.join(ROOT, 'instructions/INVENTORY.md'), 'utf8'), /^\| \*\*A red check holds a train's release into main\*\* \| instructions\/release\.md \| #2155: /m);
  for (const f of ['.github/ISSUE_TEMPLATE/autopilot-train.md', 'train/setup/templates/autopilot-train.md']) {
    const rules = fs.readFileSync(path.join(ROOT, f), 'utf8').split('## Rules')[1] ?? '';
    assert.match(rules, /\*\*A red check holds that merge\*\*[^\n]*`\*\*Allowed red:\*\* <check name>: <why>`, one line per check/, f);
  }
  assert.deepEqual(inventoryProblems(reader(productRoot())), []);
});
