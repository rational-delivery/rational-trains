import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { fakeCi, fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { githubCi } from '../../lib/code-host/github/ci.mjs';
import { githubHost } from '../../lib/code-host/github/pr.mjs';
import { placesIn } from '../../lib/code-host/outside.mjs';
import { attempt, OPS } from '../../lib/code-host/port.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { authorityHold } from '../../train/queue-authority.mjs';
import { checkDoneIds } from '../../train/queue-done-ids.mjs';
import { checkRedChecks } from '../../train/queue-red-checks.mjs';
import { releaseHoldOf } from '../../train/queue-release-review.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { checkTripwire } from '../../train/tripwire.mjs';
import { CHANGELOG, entry, inDir, repo, shIn, trainCar, wn, WHATSNEW } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';
import { oneSide } from './fixtures/product.mjs';

const TRAIN = 7;
const SHA = 'a'.repeat(40);
const FILES = ['train/release-queue.mjs', 'train/queue-artifacts.mjs', 'train/queue-ci.mjs', 'train/queue-done-ids.mjs', 'train/queue-notes.mjs', 'train/queue-red-checks.mjs', 'train/queue-release-review.mjs', 'train/release-artifact.mjs', 'train/train-release.mjs', 'train/vulnerability-issue.mjs', 'train/touches.mjs', 'train/wait-for.mjs', 'train/tripwire.mjs', 'train/tripwire-scope.mjs', 'quality/published.mjs'];

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

const kept = (r) => (made.push(r.dir), { ...r, head: r.g('rev-parse', 'HEAD').trim() });

function car() {
  const c = trainCar();
  if (oneSide()) {
    c.w('changelog.d/9.md', '**Change:** feature\n\n- **A car.** It does a thing (#9).\n');
    c.g('add', '-A');
    c.g('commit', '-qm', "the car's kind");
  }
  return kept(c);
}

/** Its version and notes are already the ones it takes, so the PR's head is the candidate. */
function release() {
  const r = repo();
  r.g('checkout', '-qb', 'train/0.9.98');
  r.w('src/car.js', 'export const car = 1;\n');
  r.w('VERSION', '0.1.11.0\n');
  r.w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n');
  r.w('apps/web/src/utils/changelog.generated.json', '["0.1.11"]\n');
  r.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'ours'), entry('0.1.10', 'ten')]));
  r.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')]));
  r.g('add', '-A');
  r.g('commit', '-qm', 'the release');
  return kept(r);
}

const issue = (number, body = '', labels = []) => ({ number, url: `https://tracker.example/issues/${number}`, state: 'OPEN', title: `Issue ${number}`, body, labels });
const PLAN = '**Allowed red:** docs: the docs runner is away\n';
const trackerOf = () => fakeTracker({ issues: [issue(TRAIN, PLAN), issue(9, 'the car', ['rational-trains']), issue(12)], cars: { [TRAIN]: [9, 12] } });
const openPr = (number, head, branch, files = []) => ({ number, head, state: 'OPEN', title: `feat: ours (#${number})`, branch, files });
const clock = () => {
  let t = 0;
  return { now: () => t, pollMs: 30_000, sleep: async (ms) => (t += ms) };
};

/** The queue over three ports, `gh` refused to it whatever it is asked. */
async function queue(work, ports, more = {}) {
  const { sh, calls } = shIn(work);
  const noGh = (cmd, args, o) => (cmd === 'gh' ? assert.fail(`the queue asked gh ${args.join(' ')}`) : sh(cmd, args, o));
  const out = await inDir(work, () =>
    releaseCar({ pr: 9, target: 'train/0.5.x', train: TRAIN, releaseDate: () => '2026-10-08', sh: noGh, host: ports.host, ci: ports.ci ?? fakeCi(), tracker: ports.tracker ?? trackerOf(), readStatusImpl: () => ({ status: 'In Progress' }), tag: () => null, headWaitMs: 0, recordImpl: async () => ({ ok: true }), log: () => {}, ...more }),
  ).catch((error) => error);
  return { out, pushed: calls.some((c) => c[0] === 'git' && c[1] === 'push') };
}

// protects: a step of the queue that still asks GitHub by its own command, which no other host can answer (integration)
test("[2911-c3f0bf] a car's merge, a car held by another's files or for the owner, and a merge whose answer was lost run on the three fakes with no gh at all", async () => {
  const c = car();
  const fork = { ...openPr(60, SHA, 'feat/12-other', [{ path: 'src/car.js' }]), fork: true };
  const beside = (files) => fakeHost({ prs: [openPr(9, c.head, 'feat/9-car'), openPr(50, SHA, 'feat/12-other', files.map((path) => ({ path }))), fork] });
  const shared = await queue(c.work, { host: beside(['src/car.js']) });
  assert.match(shared.out.message, /^the touches check holds PR #9: it shares files with #12 \(In Progress, PR #50\): src\/car\.js/);

  const authority = authorityHold({ train: TRAIN, env: { RT_QUALITY_OFF: '1' }, owners: null, onIssue: () => false, leases: async () => [] });
  const waiting = beside([]);
  const held = await queue(c.work, { host: waiting }, { authority });
  assert.deepEqual([held.out.held?.ref, held.out.held?.candidate, held.pushed, waiting.field(9, 'state').value], ['feat/9-car', c.head, true, 'OPEN']);

  const [host, tracker] = [beside(['src/other.js']), trackerOf()];
  const merged = await queue(c.work, { host, tracker });
  assert.equal(merged.out instanceof Error ? merged.out.message : null, null);
  assert.deepEqual([merged.out.head, merged.out.targetSha, host.field(9, 'state').value], [c.head, host.field(9, 'mergeCommit').value, 'MERGED']);
  assert.deepEqual(tracker.calls.filter(([op]) => op === 'carsOf'), [['carsOf', TRAIN, ['number']]]);

  const l = car();
  const landed = fakeHost({ prs: [openPr(9, l.head, 'feat/9-car')] });
  const answerLost = { ...landed, merge: (pr, head) => (landed.merge(pr, head), attempt('merge', () => assert.fail('HTTP 502'))) };
  assert.equal((await queue(l.work, { host: answerLost })).out.targetSha, landed.field(9, 'mergeCommit').value, 'it landed, so the queue went on');
});

// protects: a release merged over a red check that only the CI port reported, or held by one the owner's line on the tracker's issue lets through (integration)
test('[2911-c3f0bf] [2911-fc6ba8] a release into main is held by the CI port and the train issue of the tracker, then merges, with no gh at all', async () => {
  const r = release();
  const pr = openPr(10, r.head, 'train/0.9.98');
  const host = fakeHost({ prs: [pr] });
  const checks = (test_) => ({ [r.head]: [{ name: 'test', state: test_, workflow: 'ci', run: 1 }, { name: 'docs', state: 'failed', workflow: 'docs', run: 2 }] });
  const producers = [{ name: 'ci', workflow: 'ci', run: 1, done: true }, { name: 'docs', workflow: 'docs', run: 2, done: true }];
  const ci = fakeCi({ prs: [pr], checks: checks('failed'), registrations: { [r.head]: { state: 'complete', producers, reason: '' } } });
  const run = () => queue(r.work, { host, ci }, { pr: 10, target: 'main', redChecks: checkRedChecks, ciClock: clock() });
  const held = await run();
  assert.match(held.out.message, /hold its merge into main: test failed: failure\. Only the owner's/);
  assert.deepEqual([held.pushed, host.field(10, 'state').value], [false, 'OPEN']);
  ci.world.checks = checks('passed');
  const { out } = await run();
  assert.equal(out instanceof Error ? out.message : null, null);
  assert.deepEqual([out.targetSha, out.letThrough, host.field(10, 'title').value], [host.field(10, 'mergeCommit').value, " The owner's **Allowed red:** lines let through docs red (#2155).", 'v0.1.11.0 feat: ours (#10)']);
});

// protects: the old pair of operations coming back to the code host, where a host with another CI has no answer for them (unit)
test('[2911-fc6ba8] the code host has neither the checks nor the registration, on GitHub and in the fake', () => {
  const nothing = () => assert.fail('nothing is sent');
  for (const host of [fakeHost(), githubHost({ sh: nothing, gh: nothing })]) for (const op of ['checks', 'registration']) assert.deepEqual([host[op], OPS.includes(op)], [undefined, false], op);
});

test("[2911-016edc] none of the car's files reaches the host past the ports, and its list is gone", () => {
  const files = FILES.map((rel) => ({ rel, file: path.join(systemRoot(), rel) }));
  assert.deepEqual(placesIn(files, (file) => fs.readFileSync(file, 'utf8')).map((p) => `${p.file}:${p.at} ${p.text}`), []);
  assert.equal(fs.existsSync(path.join(systemRoot(), 'lib/code-host/outside/queue.txt')), false);
});

// protects: a release let into main because a check of another producer was green where neither has a run number (unit)
test('[2911-a17dc8] two producers with no run number are told apart: an unrelated green check hides neither a failed one nor one still to come, and both hold the release', async () => {
  const own = { name: 'ci / lint', workflow: 'ci', job: 'lint' };
  const hold = (producer, body = '') => {
    const ci = fakeCi({ prs: [{ number: 10 }], runs: false, checks: { [SHA]: [{ name: 'lint', state: 'passed', workflow: 'docs' }] }, registrations: { [SHA]: { state: 'complete', producers: [{ name: 'docs / lint', workflow: 'docs', job: 'lint', done: true }, { ...own, ...producer }], reason: '' } } });
    const gate = releaseHoldOf({ today: true, branch: 'train/0.9.98', train: TRAIN, pr: 10, red: (o) => checkRedChecks({ ...o, minutes: 1 }), ci, body: () => body, clock: clock(), log: () => {} });
    return gate.candidate({ head: SHA, carHead: SHA, run: { carHead: SHA, made: null, pushing: false }, dryRun: false, publish: () => assert.fail('the head is published') }).then(() => gate.letThrough(), (error) => /into main: (.*)\. Only the owner's/.exec(error.message)?.[1]);
  };
  const [failed, starting] = [{ done: true, conclusion: 'failure' }, { done: false }];
  assert.deepEqual([await hold(failed), await hold(starting)], ['ci / lint failed with no job: failure', 'ci / lint still starting its jobs after 1 min']);
  const other = '**Allowed red:** lint: the docs runner is away';
  assert.deepEqual([await hold(failed, other), await hold(starting, other)], ['ci / lint failed with no job: failure', 'ci / lint still starting its jobs after 1 min'], "a line for the other's check is none for this one");
  assert.match(await hold(failed, '**Allowed red:** ci / lint: the owner said so'), /let through ci \/ lint red/);
});

const FLOW = '.forge/workflows/ci.yml';
const YAML = 'permissions:\n  contents: read\njobs:\n  test:\n    steps:\n      - run: npm test\n  lint:\n    steps:\n      - run: npm run lint\n';
const github = () => githubCi({ sh: (cmd, args) => assert.fail(`${cmd} ${args.join(' ')}`) });

/** The tripwire over one changed file, its two texts and the mode given: the reason it holds with, or the status of the row it wrote; null for no trip. */
async function trip(ci, file, { mode = 'full', before = YAML, after = YAML.replace('npm test', 'npm run test') } = {}) {
  const rows = [];
  const sides = { base: { 'rational-trains.product.conf': `RT_AUTOPILOT=${mode}\n`, [file]: before }, head: { [file]: after } };
  const sh = (_cmd, args) => {
    if (args[1] === 'ls-tree' && args.includes('--name-only')) return args.at(-1) in sides[args.at(-3)] ? args.at(-1) : '';
    const [side, name] = args[0] === 'show' ? args[1].split(':') : [];
    return args[0] === 'show' ? (sides[side][name] ?? assert.fail('no such file')) : '';
  };
  const o = { car: 9, train: TRAIN, pr: 9, base: 'base', head: 'head', files: [file], sh, ci, log: () => {}, env: { RT_QUALITY_OFF: '' }, owners: null, steps: async () => [], inputs: async () => new Map(), write: async (r) => (rows.push(...r), { ok: true }) };
  return checkTripwire(o).then(() => rows[0]?.status ?? null, (error) => error.message.split('it changes ')[1]?.split('. Its step')[0] ?? error.message);
}

// protects: a workflow of a host that keeps its files elsewhere merged by the train with nobody asked (unit)
test("[2911-d655d7] a change in each folder the CI names trips as a workflow, GitHub's own on GitHub, and a list that cannot be read holds", async () => {
  const forge = fakeCi({ folders: ['.forge/workflows', '.build.yml'] });
  const soft = (ci, file) => trip(ci, file, { mode: 'soft' });
  for (const file of [FLOW, '.build.yml']) assert.equal(await soft(forge, file), `a CI workflow (${file})`);
  assert.equal(await soft(forge, '.github/workflows/ci.yml'), null, 'no folder of this host');
  assert.deepEqual([await soft(github(), '.github/workflows/ci.yml'), await soft(github(), FLOW)], ['a CI workflow (.github/workflows/ci.yml)', null]);
  for (const fault of [{ fail: { workflowFolders: 'the list is gone' } }, { lacks: ['workflowFolders'] }]) assert.match(await soft(fakeCi(fault), 'src/a.js'), /^the tripwire cannot tell which files are the CI's workflows \((?:the list is gone|unsupported)\): nothing was released/);
});

// protects: full autopilot passing a workflow whose risks another host's CI named, or that nobody judged (unit)
test('[2911-7cb8ff] under full autopilot a lost job, a weakened check and a workflow nobody can judge hold on a fake host, and a routine change passes', async () => {
  const on = (risks, more = {}) => trip(fakeCi({ folders: ['.forge/workflows'], risks, ...more }), FLOW);
  const held = (what) => `a CI workflow (${FLOW}); under RT_AUTOPILOT=full, a security change: ${what}`;
  assert.equal(await on({ [FLOW]: [{ kind: 'job', path: FLOW, detail: 'job lint' }] }), held(`${FLOW} removes a job (job lint)`));
  assert.equal(await on({ [FLOW]: [{ kind: 'check', path: FLOW, detail: 'job test: allowed to fail' }] }), held(`${FLOW} weakens a check (job test: allowed to fail)`));
  assert.equal(await on({ [FLOW]: [] }, { lacks: ['policy'] }), held(`${FLOW} cannot be judged (unsupported)`));
  assert.equal(await on({ '.forge/workflows/other.yml': [] }), held(`${FLOW} is a workflow file fake's policy does not judge`));
  assert.equal(await on({ [FLOW]: [] }), 'done');
});

// protects: GitHub's own judgement of a workflow lost on the way through the port (unit)
test("[2911-7cb8ff] under full autopilot GitHub's judgement stands: a lost job and a widened token hold, a routine edit passes, a file that is no workflow is not judged", async () => {
  const file = '.github/workflows/ci.yml';
  const after = (text) => trip(github(), file, { after: text });
  assert.match(await after(YAML.replace(/ {2}lint:[\s\S]*$/, '')), /a security change: \.github\/workflows\/ci\.yml removes a job \(job lint\)$/);
  assert.match(await after(YAML.replace('contents: read', 'contents: write')), /ci\.yml widens its permissions \(job test: contents to write\)/);
  assert.equal(await after(YAML.replace('npm test', 'npm run test')), 'done');
  assert.match(await trip(github(), '.github/workflows/README.md', { before: 'a\n', after: 'b\n' }), /README\.md is a workflow file github-actions's policy does not judge$/);
});

// protects: a car held at its merge by talk about it, or merged on a Done-when list its body no longer has (unit)
test("[2911-8f2228] a comment that mentions a car does not hold it at the queue; an edit of its body not yet ingested does, and so does a revision that cannot be read", async () => {
  const revision = (tracker) => tracker.issue(9, ['bodyRevision']).value.bodyRevision;
  const tracker = trackerOf();
  const ingested = revision(tracker);
  const rows = async () => ['done_ids none', `done_revision ${ingested}`].map((r) => r.split(' ')).map(([input, value]) => ({ input: `car:9:${input}`, value }));
  const check = (on, ingest = null) => checkDoneIds({ car: 9, train: TRAIN, head: SHA, sh: () => assert.fail('no repository read'), rows, tracker: on, env: { RT_QUALITY_OFF: '' }, log: () => {}, ingest }).then(() => 'goes on', (error) => [error.step, error.message]);
  for (const n of [TRAIN, 9]) assert.equal(tracker.comment(n, 'waits for #9').ok, true);
  assert.equal(await check(tracker), 'goes on');
  tracker.editIssue(9, { body: 'the car, with one more item' });
  assert.deepEqual(await check(tracker), ['start', `#9's Done-when list is not ingested since its last edit (${revision(tracker)}; the journal's rows are of ${ingested}): the station's next tick reads it; nothing was released; run the queue again`]);
  const blind = fakeTracker({ issues: [{ ...issue(9), bodyRevision: null }] });
  assert.match((await check(blind))[1], /not ingested since its last edit \(none read;/);
  assert.match((await check(fakeTracker({ issues: [issue(9)], fail: { issue: 'HTTP 502' } })))[1], /^#9's last edit could not be read \(HTTP 502\): nothing was released/);
});
