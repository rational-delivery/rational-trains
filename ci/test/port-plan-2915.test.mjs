// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeCi, fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { productRepo, webOf } from '../../lib/code-host/hosts.mjs';
import { placesIn } from '../../lib/code-host/outside.mjs';
import { partsOf } from '../../lib/issue-guard.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { closeOutClose } from '../../train/close-out-close.mjs';
import { makeUpOf } from '../../train/dispatch.mjs';
import { carVerdict } from '../../train/done-ids.mjs';
import { recordGo } from '../../train/go-record.mjs';
import { trackerReads, writeBrief } from '../../train/grill-brief.mjs';
import { GRILL_HEADING, grillOf, subjectOf, subjectStore } from '../../train/grill.mjs';
import { chatOf } from '../../train/head-lines.mjs';
import { lintMakeUp, trainLabels } from '../../train/plan-lint.mjs';
import { lastRoundOf, table, trackerIo } from '../../train/settings.mjs';

// No board: a board is an extra of one host, and a make-up asks for none.
process.env.RT_BOARD_NUMBER = 'none';

const [TRAIN, CAR, OTHER, EPIC, CLOSE_OUT, DISCUSSION, PR] = [9001, 9002, 9003, 9004, 9005, 9006, 9007];
const NOW = '2026-12-31T09:00:00.000Z';
const FILES = ['train/settings.mjs', 'train/plan-lint.mjs', 'train/plan-check.mjs', 'train/plan-digest.mjs', 'train/head-lines.mjs', 'train/grill.mjs', 'train/grill-brief.mjs', 'train/go-record.mjs', 'train/manual-step.mjs', 'train/make-up-main.mjs', 'train/night-hazards.mjs', 'train/render.mjs', 'train/close-out-close.mjs', 'train/locked-tests.mjs', 'train/done-ids.mjs', 'lib/issue-guard.mjs', 'lib/seams/check-decisions.mjs'];

const TRAIN_BODY = ['**Kind:** standard', '**Short name:** Ports', '**Version:** 0.9.1', '**State:** draft', '**Manual:** none', '', "## What's new", '', 'A plan on any host.', '', "## Before the start: the owner's go", '', '- [ ] **Go**', '- [ ] **Authority**', '- [x] **Lanes: 1**', '', '| # | car | depends on | touches | developer effort | status |', '|---|---|---|---|---|---|', `| 1 | #${CAR}: a car | — | \`a.mjs\` | | ⏳ |`].join('\n');
const CAR_BODY = `**Developer effort:** high\n\nA car, see Discussion #${DISCUSSION}.\n\n### Done when\n\n- [ ] [${CAR}-a3f9c2] one`;
const issue = (number, body, more = {}) => ({ number, title: `Issue ${number}`, url: webOf(productRepo()).issue(number), state: 'OPEN', body, ...more });
const worldOf = (more = {}) => ({
  issues: [issue(TRAIN, TRAIN_BODY, { title: 'Autopilot train: Ports 0.9.1', labels: ['P1', 'rational-trains'] }), issue(CAR, CAR_BODY, { labels: ['P2', 'rational-trains'] }), issue(OTHER, 'elsewhere'), issue(EPIC, 'an epic', { labels: ['epic'] }), issue(CLOSE_OUT, '- [x] **1. Announced**\n- [x] **2. Tidied**', { title: `Close-Out: Train #${TRAIN} (v0.9.1)` })],
  cars: { [TRAIN]: [CAR] },
  discussions: [{ number: DISCUSSION, title: 'A plan', body: 'The plan.', url: 'u', updatedAt: NOW, category: 'Ideas' }],
  ...more,
});
const main = { head: () => 'c'.repeat(40), files: () => ['a.mjs'], resolve: () => 'c'.repeat(40), behind: () => 0, dateOf: () => null, changes: () => [], recent: () => [], version: () => '0.9.0' };
const noGh = (args) => assert.fail(`gh was asked ${args.join(' ')}`);
const rowsOf = (revision) => [['done_ids', '1'], [`done:${CAR}-a3f9c2`, 'test'], ['done_revision', revision]].map(([k, value]) => ({ train_issue: String(TRAIN), input: `car:${CAR}:${k}`, value }));
const makeUp = (tracker) => makeUpOf(TRAIN, { gh: noGh, ports: { tracker, codeHost: fakeHost({ collaborators: ['owner'] }), ci: fakeCi() }, repo: main, read: () => [] });
const idItem = (facts) => lintMakeUp(facts, { board: false }).sections.find((s) => s.name === 'Done-when IDs').items.map((i) => `${i.level} ${i.text}`);

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'port-plan-2915-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
/** A gh first on PATH that writes down each call and fails; the calls it was given. */
const ghTrap = (t) => {
  const dir = tmp(t);
  const asked = path.join(dir, 'gh-asked');
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\necho "$*" >> '${asked}'\nexit 1\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  t.after(() => (process.env.PATH = PATH));
  process.env.PATH = `${dir}${path.delimiter}${PATH}`;
  return () => (fs.existsSync(asked) ? fs.readFileSync(asked, 'utf8') : '');
};

// protects: a step from a train's forming to its go that still asks GitHub by its own command, which no other host can answer (integration)
test("[2915-b0b83f] forming a train, its make-up, its grill and the go's record run on the fakes, with no gh at all", (t) => {
  const asked = ghTrap(t);
  const tracker = fakeTracker(worldOf());
  const bodyOf = (n) => tracker.world.issues.find((i) => i.number === n).body;

  const formed = table({ train: TRAIN, post: true, io: trackerIo({ tracker, on: false, statuses: () => new Map([[CAR, { status: 'Todo' }]]) }), defaults: { developerEffort: 'medium' } });
  assert.equal(formed.wrote, 1, formed.lines.join('\n'));
  assert.match(bodyOf(TRAIN), /\| `a\.mjs` \| high[^|]*\| ⏳ \|/);
  assert.deepEqual(formed.cars.map((c) => [c.number, c.status]), [[CAR, 'Todo']]);

  const facts = makeUp(tracker);
  assert.deepEqual([facts.cars[CAR].labels, facts.collaborators, trainLabels(TRAIN, { tracker })], [['P2', 'rational-trains'], ['owner'], ['P1', 'rational-trains']]);
  assert.equal(facts.cars[CAR].effort, 'high');

  const out = tmp(t);
  const { files } = writeBrief(subjectOf(`car:${CAR}`), out, { ...trackerReads({ gh: noGh, tracker }), trains: () => [] });
  assert.ok(files.includes(`decision-${DISCUSSION}.md`), files.join(' '));
  assert.deepEqual(trackerReads({ tracker }).epics().map((e) => e.number), [EPIC]);
  const store = subjectStore(subjectOf(String(TRAIN)), noGh, tracker);
  store.comment(`${GRILL_HEADING}, 2026-12-30\n\n**Verdict:** GO`);
  store.comment(`${GRILL_HEADING}, 2026-12-31\n\n**Verdict:** GO WITH CHANGES`);
  assert.match(grillOf(tracker, TRAIN).body, /2026-12-31/);
  store.write(TRAIN, `${bodyOf(TRAIN)}\nGrilled.`);
  assert.match(bodyOf(TRAIN), /Grilled\.$/);
  const plan = subjectStore(subjectOf(`discussion:${DISCUSSION}`), noGh, tracker);
  plan.write(DISCUSSION, `${plan.read(DISCUSSION)} Corrected.`);
  plan.comment('said');
  assert.deepEqual(tracker.world.discussions.map((d) => [d.body, d.comments.length]), [['The plan. Corrected.', 1]]);

  recordGo({ train: TRAIN, owner: 'ada-owner', words: 'go, with the merges', at: NOW, authority: true, gh: noGh, tracker, owners: ['ada-owner'] });
  assert.equal(chatOf(bodyOf(TRAIN)).owner, 'ada-owner');
  assert.match(tracker.world.issues[0].comments.at(-1).body, /go, with the merges/);
  assert.equal(asked(), '', 'no gh of this machine was run either');
});

// protects: a comment that names the car holding a train whose list is current, or an edit of the car read as nothing new (unit)
test('[2915-c9a3d2] the make-up calls a Done-when list current after a comment elsewhere mentioned the car, and stale after an edit of its body', () => {
  const tracker = fakeTracker(worldOf());
  const car = tracker.world.issues.find((i) => i.number === CAR);
  const read = (doneIds) => idItem({ ...makeUp(tracker), doneIds });
  const doneIds = rowsOf(makeUp(tracker).cars[CAR].bodyRevision);
  tracker.comment(OTHER, `See #${CAR}.`);
  car.updatedAt = '2027-01-01T00:00:00Z';
  assert.deepEqual(read(doneIds), [`ok #${CAR}: 1 Done-when ID (0 with no test)`]);
  tracker.editIssue(CAR, { body: `${CAR_BODY}\n- [ ] [${CAR}-b4e0d3] two` });
  assert.match(read(doneIds)[0], new RegExp(`^warn #${CAR}: its Done-when list not ingested since its last edit \\(`));
  car.bodyRevision = null;
  assert.deepEqual(read(doneIds), [`warn #${CAR}: its tracker gives no revision of its body, so whether its Done-when list was ingested since its last edit is not known`]);
});

// protects: a read the tracker refused sending the lane to wait for an ingestion that mends nothing (unit)
test("[2915-0d57b9] a refused read of the car's last edit says it was refused, by what and why, never that the list is out of date", async () => {
  const said = async (world) => {
    const out = [];
    const code = await carVerdict({ car: CAR, train: TRAIN, sh: () => assert.fail('no repository read'), rows: async () => rowsOf('r1'), tracker: fakeTracker(worldOf(world)), env: { RT_GCP_PROJECT: 'p' }, out: (l) => out.push(l) });
    assert.equal(code, 1);
    assert.doesNotMatch(out[0], /not ingested/);
    return out[0];
  };
  assert.match(await said({ fail: { issue: 'HTTP 403: Resource not accessible\nmore' } }), /last edit could not be read \(the tracker refused `issue`: HTTP 403: Resource not accessible\): nothing was released/);
  assert.match(await said({ lacks: ['issue'] }), /the tracker refused `issue`: unsupported\): nothing was released/);
  assert.match(await said({ issues: [] }), new RegExp(`the tracker has no issue #${CAR}, or does not show it`));
  assert.match(await said({ issues: [issue(CAR, CAR_BODY, { bodyRevision: null })] }), /the tracker gives no revision of its body/);
});

// protects: a third review round refused to a car whose host links no issue to its pull request, or a round nobody allowed (unit)
test("a car's review rounds come from the car its pull request names, with no closing reference", () => {
  const roundsWith = (body, branch, fail = {}) => lastRoundOf(PR, { ports: { codeHost: fakeHost({ prs: [{ number: PR, head: 'a'.repeat(40), state: 'OPEN', title: 'x', branch }], fail }), tracker: fakeTracker({ issues: [issue(CAR, body)] }) } });
  const three = '**Review rounds:** 3\n\nThe reason: money code.';
  assert.deepEqual([roundsWith(three, `feat/${CAR}-x`), roundsWith('no line', `feat/${CAR}-x`), roundsWith(three, 'docs')], [3, 2, 2]);
  assert.equal(roundsWith(three, `feat/${CAR}-x`, { carOf: 'timeout' }), 2, 'a refusal is the stricter ladder');
});

// protects: a stranger's words shown as the owner's, or an author nobody named taken for a collaborator (unit)
test('the issue guard shows the standing the tracker gives, and UNKNOWN where it gives none', () => {
  const comment = (id, author, standing) => ({ id, author, standing, body: `by ${author}`, url: 'u', createdAt: NOW, edited: false });
  const read = (author, comments) => partsOf(fakeTracker({ issues: [issue(CAR, 'b', { title: 'T', author, comments })] }), 'ada/repo', CAR);
  const { issue: own, comments } = read('Bob', [comment('1', 'eve', 'none'), comment('2', 'bob', 'writer'), comment('3', null, null)]);
  assert.deepEqual(own, { login: 'Bob', association: 'WRITER', body: 'b', title: 'T' });
  assert.deepEqual(comments.map((c) => [c.login, c.association]), [['eve', 'NONE'], ['bob', 'WRITER'], ['(unknown)', 'UNKNOWN']]);
  assert.deepEqual(['ada', 'eve', null].map((a) => read(a, []).issue.association), ['OWNER', 'UNKNOWN', 'UNKNOWN']);
  assert.throws(() => partsOf(fakeTracker(), 'ada/repo', OTHER), new RegExp(`no issue #${OTHER}`));
});

// protects: a finished close-out left open on another host or for its title's capitals, or closed over an answer the tracker refused (unit)
test('a close-out whose every step is done is closed by the tracker, and stays open where the tracker refuses', async () => {
  const run = async (more) => {
    const tracker = fakeTracker(worldOf(more));
    const queryImpl = async (sql) => (sql.includes('trains_latest') ? [{ train_issue: String(TRAIN), state: 'arrived', title: 'Ports', released_at: NOW }] : []);
    const r = await closeOutClose({ train: TRAIN, gh: noGh, tracker, token: 't', queryImpl, recordImpl: async () => ({ ok: true }), moveImpl: async () => null, setStateImpl: () => ({ ok: true, lines: [] }), now: NOW });
    return { lines: r.lines.join('\n'), state: tracker.world.issues.find((i) => i.number === CLOSE_OUT).state };
  };
  const closed = await run();
  assert.equal(closed.state, 'CLOSED', closed.lines);
  const refused = await run({ fail: { closeIssue: 'HTTP 502' } });
  assert.equal(refused.state, 'OPEN');
  assert.match(refused.lines, /HTTP 502/);
});

test("[2915-50d17e] none of this car's files reaches the host past the ports, and its list is gone", () => {
  const files = FILES.map((rel) => ({ rel, file: path.join(systemRoot(), rel) }));
  assert.deepEqual(placesIn(files, (file) => fs.readFileSync(file, 'utf8')).map((p) => `${p.file}:${p.at} ${p.text}`), []);
  assert.equal(fs.existsSync(path.join(systemRoot(), 'lib/code-host/outside/plan.txt')), false);
});
