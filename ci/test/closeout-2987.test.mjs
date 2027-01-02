// @ts-check
// A file of its own: five findings of one close-out (#2985) over the go, the tripwire, the status and the Ambulance, which
// no one module's test holds (#2987).
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeTracker } from '../../lib/code-host/fake.mjs';
import { githubActions } from '../../lib/code-host/github/ci-policy.mjs';
import { planRoster } from '../../quality/project-fields.mjs';
import { STATUS_MARK } from '../../quality/ride.mjs';
import { updateTrainStatus } from '../../quality/train-status.mjs';
import { apply, collect, MARK as LIST } from '../../train/ambulance.mjs';
import { authorityOf } from '../../train/authority.mjs';
import { typedEdit } from '../../train/go-record.mjs';
import { withChatGo } from '../../train/head-lines.mjs';
import { ingestInputs, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { goVerdict } from '../../train/plan-digest.mjs';
import { authorityEdit, bodiesAt, goEdit } from '../../train/signal.mjs';
import { carsAsked, carsSaid } from './fixtures/issue-gh.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';

// No board: a board is an extra of one host.
process.env.RT_BOARD_NUMBER = 'none';

const [TRAIN, CAR] = [7, 9];
const [T0, T1, T2] = ['08:00', '09:00', '09:10'].map((t) => `2027-01-01T${t}:00.000Z`);
const AFTER = Date.parse('2027-01-01T12:00:00.000Z');
const BOT = 'example-trains[bot]';
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-6', conductorModel: 'claude-opus-5-6' });

const plan = ['**Kind:** standard', '**Version:** 0.9.98.', '**State:** ready.', '', "## Before the start: the owner's go", '', '- [ ] **Authority** as below.', '- [ ] **Models** as below.', '- [ ] **Lanes: 1**, one at a time.', '', '## The train', '', '| # | car | depends on | touches |', '|---|---|---|---|', `| 1 | #${CAR}: The car | — | \`train/a.mjs\` |`].join('\n');
const ticked = plan.replaceAll('- [ ]', '- [x]');
const chatted = withChatGo(plan, { owner: 'ada', at: T1, words: 'go, with the merges', authority: true });

/** @typedef {{ id: string, at: string, by: string, body: string }} Edit */
/** @param {string} by @param {string} [body] @returns {Edit[]} */
const given = (by, body = ticked) => [{ id: 'E1', at: T1, by, body }, { id: 'E0', at: T0, by: 'ada', body: plan }];
/** So many later edits that the one which gave the go is on no page the walk reads. @param {Edit[]} edits */
const buried = (edits) => [...Array.from({ length: 51 }, (_, i) => ({ id: `L${51 - i}`, at: new Date(Date.parse(T2) + (51 - i) * 1000).toISOString(), by: 'ada', body: `${edits[0].body}\nnote ${51 - i}` })), ...edits];

/**
 * A station's ticks over one state folder: each gives the journal as it then stands, and what of it lets the train start and
 * merge. @param {import('node:test').TestContext} t @param {{ own: string | null, owners: string[] }} who
 */
function station(t, { own, owners }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closeout-2987-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [configFile, file] = ['go-config.json', STATE_FILE].map((name) => path.join(dir, name));
  fs.writeFileSync(configFile, JSON.stringify({ from: T0, value: JSON.stringify(INHERITED) }));
  /** @type {Map<string, string>} */
  const rows = new Map();
  const state = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  /** @param {Edit[]} edits @param {{ fail?: string, own?: string | null, hides?: 'authority' }} [o] `hides`: that reading alone finds no edit when it is asked anew */
  const tick = async (edits, { fail, own: now = own, hides } = {}) => {
    const { body } = edits[0];
    const tracker = fakeTracker({ ...(fail ? { fail: { revisions: fail } } : {}), issues: [{ number: TRAIN, url: '', state: 'OPEN', body, author: 'ada', createdAt: T0, history: edits.map((e) => ({ id: e.id, at: e.at, writtenAt: e.at, author: e.by, body: e.body })) }, { number: CAR, url: '', state: 'OPEN', body: '', createdAt: T0 }] });
    const gh = (/** @type {string[]} */ args) => (carsAsked(args.find((a) => a.startsWith('query=')) ?? '') ? carsSaid([{ number: CAR, state: 'OPEN', body: '' }]) : (restTrains({ board: [{ number: TRAIN, title: `Autopilot train: #${TRAIN}`, body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}'));
    const go = {
      ...{ configFile, nowMs: AFTER, since: AFTER, recorded: async () => [], own: now, owners },
      editsImpl: (/** @type {number} */ n, /** @type {any} */ o) => goEdit(n, { tracker, ...o }),
      authorityImpl: (/** @type {number} */ n, /** @type {any} */ o) => (hides && !o.known ? { unread: 'not found' } : authorityEdit(n, { tracker, ...o })),
      bodiesImpl: (/** @type {number[]} */ cars, /** @type {string} */ at) => bodiesAt(cars, at, { tracker }),
    };
    const issue = { body, roster: planRoster(body), cars: [CAR], subIssues: [{ number: CAR, title: null, open: true }] };
    /** @type {string[]} */
    const wrote = [];
    const write = async (/** @type {any[]} */ more) => more.forEach((r) => (wrote.push(r.input), rows.set(r.input, r.value)));
    const read = (/** @type {any} */ kept) => readRoad({ gh, board: 'PVT_test', kept, go: /** @type {any} */ (go), token: () => 't', closeOutsImpl: () => new Map(), trainImpl: () => /** @type {any} */ (issue), inheritedImpl: () => INHERITED });
    await ingestInputs({ read, file, write, latest: async () => [], now: () => new Date(AFTER) });
    const said = [goVerdict(rows, { train: TRAIN, owners, autopilot: 'soft' }), authorityOf(rows, { owners, own: now })];
    return { wrote: wrote.sort(), edits: [rows.get('go_edit'), rows.get('authority_edit')], ok: said.map((v) => v.ok), said: said.map((v) => v.text), asked: tracker.calls.filter(([op]) => op === 'revisions').length };
  };
  /** As a tick before #2987 left it, its authors read or not. */
  const marked = () => fs.writeFileSync(file, JSON.stringify({ ...state(), [TYPED]: 'yes' }));
  /** The state file with these rows taken out. @param {RegExp} which */
  const forget = (which) => fs.writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(state()).filter(([k]) => !which.test(k)))));
  return { tick, rows, state, forget, marked };
}
const TYPED = `${TRAIN}|go_typed`;

/** A station before accounts were asked for their type: it took an App's edit for one of the person of its name. @param {import('node:test').TestContext} t @param {{ own: string | null, owners: string[] }} who @param {Edit[]} edits */
async function recordedBefore(t, who, edits) {
  const s = station(t, who);
  assert.deepEqual((await s.tick(edits.map((e) => ({ ...e, by: e.by.replace(/\[bot\]$/, '') })))).ok, [true, true]);
  s.forget(/go_typed/);
  return s;
}

// protects: [2987-8f1059] an App's old go in force for good, once the reading that would have told it apart found nothing (integration)
test("[2987-8f1059] a recorded grant whose author is not read again holds on that tick, and is asked about until it is", async (t) => {
  const who = { own: BOT, owners: ['example-trains', 'ada'] };
  const s = await recordedBefore(t, who, given(BOT));
  for (let i = 0; i < 2; i++) {
    const r = await s.tick(buried(given(BOT)));
    assert.deepEqual([r.edits, r.ok], [['unread', 'unread'], [false, false]], `tick ${i + 1}`);
    assert.equal(s.state()[TYPED], undefined);
    assert.ok(r.asked > 2, 'asked again');
  }
  const found = await s.tick(given(BOT));
  assert.deepEqual([found.edits, found.ok], [[`E1@${T1}`, `E1@${T1}`], [false, false]]);
  for (const said of found.said) assert.ok(said.includes(`ticked by @${BOT}, not one of RT_OWNERS`), said);
  assert.equal(s.state()[TYPED], 'both');

  const marked = await recordedBefore(t, who, given(BOT));
  marked.marked();
  assert.deepEqual([(await marked.tick(given(BOT))).ok, marked.state()[TYPED]], [[false, false], 'both'], 'a mark made with no author read is no answer');

  const half = await recordedBefore(t, who, given('ada'));
  const r = await half.tick(given('ada'), { hides: 'authority' });
  assert.deepEqual([r.edits, r.ok, half.state()[TYPED]], [['E1', 'unread'], [true, false], undefined], "each grant's own author is read, or it holds");
  assert.deepEqual([(await half.tick(given('ada'))).ok, half.state()[TYPED]], [[true, true], 'both'], "a person's stays");
});

// protects: a deployment with no App whose long-lived go stops counting, or is never asked about once it has one (integration)
test('[2987-8f1059] with no account of its own a grant whose author is not found stays as recorded, and is asked about once there is one', async (t) => {
  const s = await recordedBefore(t, { own: null, owners: ['example-trains', 'ada'] }, given(BOT));
  const r = await s.tick(buried(given(BOT)));
  assert.deepEqual([r.wrote, r.ok, s.state()[TYPED]], [[], [true, true], undefined]);
  assert.deepEqual((await s.tick(buried(given(BOT)), { own: BOT })).ok, [false, false]);
});

// protects: [2987-4ccdb1] every later car of a train held, an owner's go in chat taken for the App's after one failed reading (integration)
test("[2987-4ccdb1] a go in chat names its owner through failed readings, and where the state file lost its record", async (t) => {
  for (const own of [BOT, 'trains-bot', null]) {
    const by = own === 'trains-bot' ? 'Trains-Bot' : BOT;
    const edits = given(by, chatted);
    const s = station(t, { own, owners: ['ada'] });
    const grants = () => ['go_grant:', 'go_chat:', 'authority_grant:', 'authority_chat:'].map((k) => s.rows.get(`${k}E1`));
    const stands = async (/** @type {string} */ when, recorded = true) => {
      const r = await s.tick(edits);
      assert.deepEqual([r.edits, r.ok], [['E1', 'E1'], [true, true]], `${own}, ${when}: ${r.said.join('; ')}`);
      if (recorded) for (const k of ['go_chat:E1', 'authority_chat:E1']) assert.match(String(s.state()[`${TRAIN}|${k}`]), new RegExp(`^by ada at ${T1}, recorded by ${by.replace(/[[\]]/g, '\\$&')}, Authority included`), `${own}, ${when}: ${k}`);
    };
    await stands('the first tick');
    const first = grants();
    await stands('the second');
    assert.deepEqual((await s.tick(edits, { fail: 'error' })).edits, ['unread', 'unread']);
    await stands('after a failed reading');
    s.forget(/_chat:/);
    await stands('with its record lost, its author known', false);
    s.forget(/_chat:|go_typed/);
    await s.tick(edits, { fail: 'error' });
    await stands('with its record lost and a failed reading');
    s.forget(/_chat:|go_typed/);
    await stands('from a station before the types');
    assert.deepEqual(grants(), first, `${own}: no row is written anew with other words`);
  }
});

// protects: [2987-4ccdb1] an App's own tick kept in force because its name is an owner's, or for a chat line it may not record (integration)
test("[2987-4ccdb1] an old grant in an owner's name whose edit another App made is replaced, a chat line of its own included", async (t) => {
  const who = { own: 'factory[bot]', owners: ['ada'] };
  for (const body of [ticked, chatted]) {
    const s = await recordedBefore(t, who, given('ada[bot]', body));
    s.forget(/_chat:/);
    for (const when of ['the first tick', 'the second']) {
      const r = await s.tick(given('ada[bot]', body));
      assert.deepEqual([r.edits, r.ok], [[`E1@${T1}`, `E1@${T1}`], [false, false]], when);
      for (const said of r.said) assert.ok(said.includes('ticked by @ada[bot], not one of RT_OWNERS (ada)'), said);
    }
    assert.match(String(s.rows.get('go_grant:E1')), /^digest [0-9a-f]{16} at \S+ by ada$/, 'the old row stays as it was');
  }
});

// protects: [2987-8f1059] a person's go held for good because its edit was renewed, or an App's renewal kept as a person's (unit)
test('[2987-8f1059] a grant renewed under its edit\'s own id is found again by that id', () => {
  const e = { edit: { id: `E1@${T2}` }, known: true };
  const again = (/** @type {string} */ by, id = 'E1') => typedEdit(e, { row: `digest 0 at ${T2} by ada`, own: BOT, owners: ['ada'], again: () => /** @type {any} */ ({ edit: { id, at: T1, by }, body: ticked, before: plan }) });
  assert.equal(again('ada'), e);
  assert.deepEqual(again('ada[bot]').edit, { id: `E1@${T2}@${T1}`, at: T1, by: 'ada[bot]' });
  assert.deepEqual([again('ada', 'E12').edit, Boolean(again('ada', 'E12').unread)], [undefined, true], "another edit's author says nothing of this one");
});

const PATH = '.github/workflows/ci.yml';
const held = (/** @type {string} */ before, /** @type {string} */ after) => githubActions.risks({ path: PATH, before, after }).filter((r) => r.kind === 'permissions').map((r) => r.detail);
/** @param {{ top?: string, job?: string, run?: string }} [o] */
const workflow = ({ top = 'permissions: read-all', job = '', run = 'npm test' } = {}) => `on: [pull_request]\n${top}\njobs:\n  test:\n${job}    steps:\n      - run: ${run}\n`;
const EVERY = 'job test: every scope (write-all, or no permissions: block) to write';

// protects: [2987-1a0a2e] a workflow given a write token behind an anchor, merged with nobody asked (unit)
test('[2987-1a0a2e] a write scope gained behind an anchor or through an alias is held, in each form YAML writes one', () => {
  const gains = (/** @type {(level: string) => string} */ of, /** @type {string} */ detail) => {
    assert.deepEqual(held(of('read'), of('write')), [detail], of('write'));
    assert.deepEqual(held(of('write'), of('read')), [], `narrowed: ${of('read')}`);
    assert.deepEqual(held(of('read'), of('read').replace('npm test', 'npm run test:all')), [], `another line: ${of('read')}`);
  };
  const contents = 'job test: contents to write';
  for (const block of [
    (/** @type {string} */ l) => `permissions: &token\n  contents: ${l}`,
    (/** @type {string} */ l) => `permissions: &token { contents: ${l} }`,
    (/** @type {string} */ l) => `permissions:\n  &token\n  contents: ${l}`,
    (/** @type {string} */ l) => `permissions:\n  &token { contents: ${l} }`,
    (/** @type {string} */ l) => `&key permissions:\n  contents: ${l}`,
    (/** @type {string} */ l) => `permissions:\n  contents: &level ${l}`,
  ]) {
    gains((l) => workflow({ top: block(l) }), contents);
    gains((l) => workflow({ job: `${block(l).replace(/^/gm, '    ')}\n` }), contents);
  }
  gains((l) => workflow({ top: `permissions: &token ${l}-all` }), EVERY);
  gains((l) => workflow({ top: `permissions:\n  &token ${l}-all` }), EVERY);

  const aliased = (/** @type {string} */ token, o = {}) => workflow({ top: `env: &token { contents: ${token} }`, job: '    permissions: *token\n', ...o });
  const level = (/** @type {string} */ token) => workflow({ top: `env:\n  LEVEL: &level ${token}`, job: '    permissions:\n      contents: *level\n' });
  for (const of of [aliased, level]) assert.deepEqual(held(of('read'), of('write')), [EVERY]);
  assert.deepEqual(held(workflow({ job: '    permissions: { contents: read }\n' }), level('write')), [EVERY]);
  assert.deepEqual(held(aliased('read'), aliased('read')), []);
  assert.deepEqual(held(aliased('read'), aliased('read').replace('npm test', 'npm test # as before').replace('jobs:', '# the jobs\njobs:')), [], 'a comment alone');
  assert.deepEqual(held(aliased('read'), aliased('read', { run: 'npm run lint' })), [EVERY], 'a token that is not read, in a workflow that changed');
});

const NOW = new Date('2027-01-01T09:00:00Z');
const web = (/** @type {number | string} */ n) => `https://github.com/${REPO}/issues/${n}`;
const APP = Object.freeze({ id: '41', login: BOT, email: 'b', formerly: ['ada'] });
const ADA = Object.freeze({ id: '7', login: 'ada', email: 'a' });
/** @param {string} id @param {string} author @param {string} body */
const said = (id, author, body) => ({ id, author, standing: /** @type {const} */ ('owner'), body, url: `${web(TRAIN)}#${id}`, createdAt: T0, edited: false });

/** `tracker` whose first `op` has its answer lost, after it landed or with nothing done. @param {ReturnType<typeof fakeTracker>} tracker @param {'comment' | 'editComment'} op @param {boolean} landed */
function losing(tracker, op, landed) {
  let lost = false;
  const once = (/** @type {any[]} */ ...args) => {
    if (lost) return /** @type {any} */ (tracker)[op](...args);
    lost = true;
    if (landed) /** @type {any} */ (tracker)[op](...args);
    return { ok: false, op, reason: 'timed out', timedOut: true, indeterminate: true, cause: new Error('timed out') };
  };
  return { ...tracker, [op]: once };
}

// protects: [2987-3fc58f] a second status that says "Not refreshed" for good, beside the one GitHub made and did not answer for (integration)
test('[2987-3fc58f] a status whose answer was lost is the one comment of its account, and nothing stale is left', async (t) => {
  t.mock.method(process.stderr, 'write', () => true);
  const OLD = `${STATUS_MARK}\nthe old ride`;
  const world = (/** @type {import('../../lib/code-host/port.mjs').Account} */ account, /** @type {ReturnType<typeof said>[]} */ comments) => fakeTracker({ account, cars: { [TRAIN]: [CAR] }, issues: [{ number: TRAIN, url: web(TRAIN), title: 'Autopilot train: Port', state: 'OPEN', body: plan, comments }, { number: CAR, url: web(CAR), title: 'The car', state: 'OPEN', body: '' }] });
  const refresh = (/** @type {any} */ tracker, o = {}) => updateTrainStatus(TRAIN, { post: true, tracker, token: 't', queryImpl: async () => [], beat: null, configured: [], now: NOW.toISOString(), ...o });
  const by = (/** @type {ReturnType<typeof world>} */ tracker, /** @type {string} */ login) => (tracker.world.issues[0].comments ?? []).filter((c) => c.author === login).map((c) => c.body);
  const writes = (/** @type {ReturnType<typeof world>} */ tracker) => tracker.calls.splice(0).map(([op]) => op).filter((op) => /omment$/.test(String(op)));
  const stale = /Not refreshed/;

  for (const landed of [true, false]) {
    const tracker = world(APP, [said('c1', 'ada', OLD)]);
    assert.equal((await refresh(losing(tracker, 'comment', landed))).ok, false);
    assert.deepEqual([by(tracker, BOT).length, by(tracker, BOT).some((b) => stale.test(b))], [landed ? 1 : 0, false]);
    assert.equal((await refresh(tracker)).ok, true);
    assert.deepEqual([by(tracker, BOT).length, stale.test(by(tracker, BOT)[0]), by(tracker, 'ada')], [1, false, [OLD]]);
  }

  const edited = world(APP, [said('c1', BOT, OLD)]);
  await refresh(losing(edited, 'editComment', true));
  assert.deepEqual([writes(edited), stale.test(by(edited, BOT)[0])], [['editComment'], false], 'an edit that landed is not written over');
  await refresh(losing(edited, 'editComment', false), { now: T2 });
  assert.match(by(edited, BOT)[0], stale, 'one that did not leaves the last status, said to be stale');

  const person = world(ADA, [said('c1', 'ada', OLD)]);
  await refresh(losing(person, 'editComment', true));
  assert.deepEqual([writes(person), by(person, 'ada')[0].split('\n').at(-1)], [['editComment', 'editComment'], 'the old ride'], 'with no account of its own, as before');
});

const SYSTEM = 'example-owner/rt-system';
/** The system's repository behind `gh`, which writes and searches there as the person, and answers `user` by whom the call is for. */
function systemGh() {
  /** @type {{ number: number, author: string, title: string, body: string }[]} */
  const issues = [];
  const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input, /** @type {{ as?: string }} */ opts = {}) => {
    const after = (/** @type {string} */ flag) => args[args.indexOf(flag) + 1];
    if (args.join(' ') === 'api user') return JSON.stringify(opts.as === 'person' ? { id: 8, login: 'carol', type: 'User' } : { id: 41, login: BOT, type: 'Bot' });
    assert.equal(after('--repo'), SYSTEM, args.join(' '));
    if (args[1] === 'list') return JSON.stringify(issues.filter((i) => i.author === after('--author')));
    assert.equal(args[1], 'create', args.join(' '));
    issues.push({ number: issues.length + 1, author: 'carol', title: after('--title'), body: String(input) });
    return `https://github.com/${SYSTEM}/issues/${issues.length}\n`;
  };
  return { gh, issues };
}

// protects: [2987-b3fdf6] a second backlog issue in the system's repository, the first filed by a login nobody looked for (integration)
test("[2987-b3fdf6] an Ambulance run again finds the issue a person's login filed in the system's repository, another owner's too", () => {
  for (const author of ['carol', 'ada']) refiled(author);
});

/** A run whose list write failed once the issue was made, and the run after it, by carol. @param {string} author whose station the first was */
function refiled(author) {
  const issue = (/** @type {number} */ number, /** @type {string} */ title, /** @type {string} */ body) => ({ number, title, body, url: web(number), state: /** @type {const} */ ('OPEN') });
  const tracker = fakeTracker({ account: APP, issues: [issue(960, 'Autopilot train: Ambulance 0.5.3', '**Kind:** ambulance\n**Version:** 0.5.3\n**State:** draft\n'), issue(901, 'Known issues from train #900 (P3)', '- [ ] `rational-trains/train/gate.sh` reads twice\n')] });
  const { gh, issues } = systemGh();
  const on = { gh, tracker, read: () => [], now: NOW };
  collect(960, { ...on, post: true });
  const list = () => /** @type {{ body: string }} */ (tracker.world.issues[0].comments?.find((c) => c.body.startsWith(LIST)));
  list().body = list().body.replace('  - [ ] backlog', '  - [x] backlog');
  const run = () => apply(960, { ...on, pace: 0, sleep: () => {}, files: ['rational-trains/train/gate.sh', 'apps/web/src/a.jsx', 'rational-trains.copy'], systemRepo: SYSTEM });

  tracker.world.fail = { editComment: 'error' };
  assert.equal(run().failed.length, 1);
  assert.equal(issues.length, 1);
  issues[0].author = author;
  delete tracker.world.fail;
  assert.deepEqual(run().failed, []);
  assert.equal(issues.length, 1, 'no second one');
  assert.match(list().body, /\*\*applied:\*\* backlog example-owner\/rt-system#1/);
}
