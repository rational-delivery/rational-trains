import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { bodyReaders } from '../../lib/body-readers.mjs';
import { treeFiles } from '../../lib/boundary.mjs';
import { fakeTracker } from '../../lib/code-host/fake.mjs';
import { githubTracker } from '../../lib/code-host/github/issues.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { shippedReader, universe } from '../../lib/taboo.mjs';
import { planRoster } from '../../quality/project-fields.mjs';
import { authorityOf } from '../../train/authority.mjs';
import { ingestInputs, onceEach, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { goVerdict } from '../../train/plan-digest.mjs';
import { authorityHold } from '../../train/queue-authority.mjs';
import { authorityEdit, authorityOnIssue, bodiesAt, goEdit, grantReader, signal } from '../../train/signal.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';
import { carsAsked, carsSaid } from './fixtures/issue-gh.mjs';

const [TRAIN, CAR] = [7, 9];
const [T0, T1, T2, T3, T4, T5] = ['08:00', '09:00', '09:10', '09:20', '09:30', '10:00'].map((t) => `2026-12-30T${t}:00Z`);
const OWNERS = ['owner'];
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-6', conductorModel: 'claude-opus-5-6' });
const NONE = "the issue tracker keeps no history of a body's edits, so nothing shows who ticked the box; the issue's author is never taken for the one who did";

const trainBody = ({ ticked = true, authority = false, touches = '`train/a.mjs`' } = {}) =>
  ['**Kind:** standard', '**Version:** 0.9.98.', '**State:** ready.', '', "## Before the start: the owner's go", '', `- [${authority ? 'x' : ' '}] **Authority** as below.`, `- [${ticked ? 'x' : ' '}] **Models** as below.`, '- [x] **Lanes: 1**, one at a time.', '', '## The train', '', '| # | car | depends on | touches |', '|---|---|---|---|', `| 1 | #${CAR}: The car | — | ${touches} |`].join('\n');
const edit = (id, at, body, by = 'owner') => ({ id, at, by, body });
const OPENED = edit('E0', T0, trainBody({ ticked: false }));
const GIVEN = edit('E1', T1, trainBody());
const MOVED = edit('E2', T2, trainBody({ touches: '`train/b.mjs`' }), 'agent');
const UNTICKED = edit('E3', T3, trainBody({ ticked: false, touches: '`train/b.mjs`' }));
const AGAIN = edit('E4', T4, trainBody({ authority: true, touches: '`train/b.mjs`' }));
const CAR_THEN = edit('C0', T0, '**Developer effort:** xhigh');
const CAR_NOW = edit('C1', T5, '**Developer effort:** max');
/** Each issue's bodies, the newest first; one alone was never edited. */
const world = (train, car = [CAR_THEN]) => ({ [TRAIN]: train, [CAR]: car });

/** GitHub behind `gh`: its history over GraphQL, everything else as the station reads it. */
function github(w, sent = []) {
  const answer = (repository) => JSON.stringify({ data: { repository } });
  const nodes = (n) => (w[n].length > 1 ? w[n] : []).map((e) => ({ id: e.id, editedAt: e.at, updatedAt: e.again ?? e.at, editor: { login: e.by }, diff: e.body }));
  const issue = (n) => ({ createdAt: w[n].at(-1).at, lastEditedAt: w[n].length > 1 ? w[n][0].at : null, author: { login: w[n].at(-1).by }, body: w[n][0].body });
  return (args, input, opts) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    if (q.includes('userContentEdits')) {
      sent.push(args);
      const many = [...q.matchAll(/(i\d+): issue\(number: (\d+)\)/g)];
      if (many.length) return answer(Object.fromEntries(many.map(([, alias, n]) => [alias, w[n] ? { ...issue(n), userContentEdits: { nodes: nodes(n) } } : null])));
      const [n, first, from] = [/issue\(number: (\d+)/, /first: (\d+)/, /after: "c(\d+)"/].map((re) => Number(re.exec(q)?.[1] ?? 0));
      return answer({ issue: { ...issue(n), userContentEdits: { pageInfo: { hasNextPage: from + first < nodes(n).length, endCursor: `c${from + first}` }, nodes: nodes(n).slice(from, from + first) } } });
    }
    return rest(w)(args, input, opts);
  };
}

/** What the station and the signal read of GitHub besides a history, which is asked of the tracker alone. */
const rest = (w) => (args) => {
  const q = args.find((a) => a.startsWith('query=')) ?? '';
  assert.doesNotMatch(q, /userContentEdits/, 'the history is the tracker\'s');
  const [body, car] = [w[TRAIN][0].body, w[CAR][0].body];
  if (carsAsked(q)) return carsSaid([{ number: CAR, state: 'OPEN', body: car }]);
  if (args[0] === 'issue' && args[1] === 'view') return body;
  return restTrains({ board: [{ number: TRAIN, title: 'Autopilot train: Port 0.9.98', body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}';
};

/** The same issues on the fake tracker. */
const kept = (w, faults = {}) =>
  fakeTracker({ ...faults, issues: Object.entries(w).map(([n, edits]) => ({ number: Number(n), url: '', state: 'OPEN', body: edits[0].body, author: edits.at(-1).by, createdAt: edits.at(-1).at, ...(edits.length > 1 ? { history: edits.map((e) => ({ id: e.id, at: e.at, writtenAt: e.again ?? e.at, author: e.by, body: e.body })) } : {}) })) });
const none = (w) => kept(w, { lacks: ['revisions', 'bodiesAt'] });

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'port-go-2910-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** The station's ticks, each the journal's rows so far; with no tracker given, as it ships: on GitHub, through `gh`. */
function station(t, owners = OWNERS) {
  const dir = tmp(t);
  const configFile = path.join(dir, 'go-config.json');
  fs.writeFileSync(configFile, JSON.stringify({ from: T0, value: JSON.stringify(INHERITED) }));
  const journal = [];
  const latest = async () => [...new Map(journal.map((r) => [r.input, r])).values()];
  return async (w, at, tracker = null, need = undefined) => {
    const over = tracker && { editsImpl: (n, o) => goEdit(n, { tracker, ...o }), authorityImpl: (n, o) => authorityEdit(n, { tracker, ...o }), bodiesImpl: (cars, then) => bodiesAt(cars, then, { tracker }) };
    const body = w[TRAIN][0].body;
    const issue = { body, roster: planRoster(body), cars: [CAR], subIssues: [{ number: CAR, title: null, open: true }] };
    const read = (seen) => readRoad({ gh: onceEach(tracker ? rest(w) : github(w)), board: 'PVT_test', kept: seen, go: { configFile, nowMs: Date.parse(at), recorded: latest, owners, ...over }, token: () => 't', closeOutsImpl: () => new Map(), trainImpl: () => issue, inheritedImpl: () => INHERITED });
    await ingestInputs({ read, file: path.join(dir, STATE_FILE), write: async (rows) => void journal.push(...rows), latest, now: () => new Date(at), need });
    return new Map(journal.map((r) => [r.input, r.value]));
  };
}

const verdict = (rows, owners = OWNERS) => goVerdict(rows, { train: TRAIN, owners, autopilot: 'soft' });
const readyTrain = (body) => ({ number: TRAIN, title: 'Autopilot train: Port 0.9.98', body, state: 'ready', version: '0.9.98', kind: 'standard', cars: [], shortName: 'Port' });
const started = (w, rows, owners) => signal({ trains: [readyTrain(w[TRAIN][0].body)], grant: () => rows, owners });
/** The queue at its last check before a merge: null lets it merge. */
const park = (o) =>
  authorityHold({ train: TRAIN, env: { RT_QUALITY_OFF: '' }, owners: null, refresh: () => null, steps: async () => [], write: async () => ({ ok: true }), leases: async () => [], now: () => T5, ...o })
    .park({ pr: 1, target: 'train/0.9.98', head: 'a'.repeat(40), testedTarget: 'b'.repeat(40), prHead: { branch: `feat/${CAR}-car`, title: 'feat: the car', local: `feat/${CAR}-car` }, run: { pushing: true, candidate: { sha: 'a'.repeat(40), ref: 'car' } }, sh: () => assert.fail('nothing is published'), log: () => {} });

// protects: a go, a changed plan or Authority read otherwise once a tracker stands between the signal and GitHub (unit)
test('[2910-0b0f85] the go, a changed plan, a fresh go and Authority give the same rows on GitHub and through a tracker that keeps a history', async (t) => {
  const [onGithub, onTracker] = [station(t), station(t)];
  const both = async (w, at) => {
    const rows = await onGithub(w, at);
    assert.deepEqual(await onTracker(w, at, kept(w)), rows);
    return rows;
  };
  const go = await both(world([GIVEN, OPENED]), T2);
  assert.deepEqual([go.get('go_edit'), go.get('authority_edit'), verdict(go).ok], ['E1', 'none', true], verdict(go).text);
  const moved = await both(world([MOVED, GIVEN, OPENED], [CAR_NOW, CAR_THEN]), T5);
  assert.equal(moved.get('go_edit'), 'E1');
  assert.match(verdict(moved).text, /plan moved after the go of 2026-12-30T09:00:00Z by @owner .*effective:9:developer_effort: xhigh → max; plan:9:touches: train\/a\.mjs → train\/b\.mjs/);
  const fresh = await both(world([AGAIN, UNTICKED, MOVED, GIVEN, OPENED]), T5);
  assert.deepEqual([fresh.get('go_edit'), fresh.get('authority_edit'), fresh.get('authority_grant:E4')], ['E4', 'E4', `at ${T4} by owner`]);
  assert.deepEqual([verdict(fresh).ok, authorityOf(fresh, { owners: OWNERS }).ok], [true, true], verdict(fresh).text);
  const folded = await both(world([{ ...AGAIN, again: T5 }, UNTICKED, MOVED, GIVEN, OPENED]), T5);
  assert.match(String(folded.get('go_folded')), /^the go's edit E4 now reads 2026-12-30T10:00:00Z/);
});

test('[2910-0b0f85] GitHub is asked these two questions, word for word, and no more', () => {
  const [owner, name] = REPO.split('/');
  const page = (arguments_) => ['api', 'graphql', '-f', `query=query { repository(owner: "${owner}", name: "${name}") { issue(number: 7) { createdAt author { __typename login } body userContentEdits(${arguments_}) { pageInfo { hasNextPage endCursor } nodes { id editedAt updatedAt editor { __typename login } diff } } } } }`];
  const sent = [];
  const gh = github(world([MOVED, MOVED, MOVED, GIVEN, OPENED]), sent);
  assert.equal(goEdit(TRAIN, { gh, known: 'E1' }).edit.id, 'E1');
  assert.deepEqual(sent.splice(0), [page('first: 3'), page('first: 10, after: "c3"')]);
  assert.deepEqual([...bodiesAt([CAR, 10], T1, { gh })], [[CAR, CAR_THEN.body], [10, null]]);
  const at = (n) => `i${n}: issue(number: ${n}) { createdAt lastEditedAt body userContentEdits(first: 30) { nodes { editedAt diff } } }`;
  assert.deepEqual(sent.splice(0), [['api', 'graphql', '-f', `query=query { repository(owner: "${owner}", name: "${name}") { ${at(9)} ${at(10)} } }`]]);
});

// protects: a history cut short, or a body of now, handed on as the evidence of a go (unit)
test("[2910-0b0f85] GitHub's tracker and the fake answer one history alike, and an answer that is not whole is refused", () => {
  const value = (r) => (assert.equal(r.ok, true, r.reason), r.value);
  const w = world([UNTICKED, MOVED, GIVEN, OPENED], [CAR_NOW, CAR_THEN]);
  const seen = [githubTracker({ gh: github(w), repo: REPO }), kept(w)].map((tracker) => {
    const first = value(tracker.revisions(TRAIN, { first: 3 }));
    const last = value(tracker.revisions(TRAIN, { first: 3, after: first.next }));
    assert.deepEqual([typeof first.next, last.next, value(tracker.revisions(TRAIN)).revisions], ['string', null, [...first.revisions, ...last.revisions]]);
    const bodies = ['2026-12-30T07:00:00Z', T1, T5].map((at) => value(tracker.bodiesAt([CAR], at))[0].value);
    assert.deepEqual([value(tracker.bodiesAt([], T1)), ...[[8], [CAR]].map((n, i) => value(tracker.bodiesAt(n, [T1, 'no time'][i]))[0].ok)], [[], false, false]);
    return [{ ...first, next: null }, last, bodies];
  });
  assert.deepEqual(seen[0], seen[1]);
  assert.deepEqual([seen[0][1].revisions, seen[0][2]], [[{ id: 'E0', at: T0, writtenAt: T0, author: 'owner', body: OPENED.body }], [null, CAR_THEN.body, CAR_NOW.body]]);
  const history = (userContentEdits) => JSON.stringify({ data: { repository: { issue: { createdAt: T0, author: null, body: '', userContentEdits } } } });
  for (const text of ['', '{"data":null}', history(null), history({ nodes: [], pageInfo: { hasNextPage: true, endCursor: null } })]) assert.equal(githubTracker({ gh: () => text, repo: REPO }).revisions(TRAIN).ok, false, text);
});

// protects: a red signal or a held merge on a tracker with no history that tells the owner to wait for GitHub (integration)
test('[2910-4c4105] a tracker with no history holds the go and Authority, a grant recorded before included, and each says why', async (t) => {
  const tickOf = station(t);
  const w = world([AGAIN, UNTICKED, GIVEN, OPENED]);
  assert.equal(verdict(await tickOf(w, T5)).ok, true, 'granted while a history was kept');
  const rows = await tickOf(w, T5, none(w), TRAIN);
  assert.deepEqual([rows.get('go_edit'), rows.get('authority_edit')], ['no history', 'no history'], "the queue's own refresh writes the hold");
  assert.equal((await park({ owners: OWNERS, inputs: async () => rows }))?.why, `Authority cannot be checked: ${NONE}`);
  assert.deepEqual(verdict(rows), { ok: false, text: `train #7's go cannot be checked: ${NONE}` });
  assert.deepEqual(authorityOf(rows, { owners: OWNERS }), { ok: false, text: `Authority cannot be checked: ${NONE}` });
  assert.equal(started(w, rows, OWNERS).conditions.find((c) => c.id === 'G').text, `the owner's go is ticked (3 boxes), but train #7's go cannot be checked: ${NONE}`);
  assert.equal(verdict(await tickOf(w, T5)).ok, true, 'a history again gives the recorded go back');
  assert.throws(() => goEdit(TRAIN, { tracker: kept(w, { fail: { revisions: 'HTTP 502' } }) }), /^Error: HTTP 502$/, 'a read that failed is no such host');
});

// protects: the issue's author taken for the one who approved it, so a train starts or merges on a body nobody can vouch for (integration)
test('[2910-3016df] a body its author ticked starts nothing and merges nothing on a tracker with no history, the journal on or off', async (t) => {
  const w = world([edit('E0', T0, trainBody({ authority: true }))]);
  const journalOff = (tracker) => signal({ trains: [readyTrain(w[TRAIN][0].body)], grant: grantReader(() => assert.fail('the journal is off'), { tracker }), owners: null });
  const boxAlone = (tracker) => park({ env: { RT_QUALITY_OFF: '1' }, onIssue: (n) => authorityOnIssue(n, { gh: rest(w), tracker }) });
  for (const owners of [OWNERS, null]) {
    const rows = await station(t, owners)(w, T5, none(w));
    assert.deepEqual([started(w, rows, owners).outcome, (await park({ owners, inputs: async () => rows }))?.why], ['red', `Authority cannot be checked: ${NONE}`]);
    assert.deepEqual([...rows.keys()].filter((k) => /_grant:|_plan:/.test(k)), [], 'nobody is recorded as having approved it');
    const same = await station(t, owners)(w, T5, kept(w));
    assert.deepEqual([started(w, same, owners).outcome, await park({ owners, inputs: async () => same })], ['green', null], 'with a history that says it was never edited, its author did tick it');
  }
  const red = journalOff(none(w));
  assert.deepEqual([red.outcome, red.conditions.filter((c) => !c.ok).map((c) => c.text)], ['red', [`the owner's go is ticked (3 boxes), and its recorded grant could not be read (${NONE})`]]);
  await assert.rejects(boxAlone(none(w)), { message: `Authority: train #7's issue could not be read (${NONE}): nothing was merged; run the queue again` });
  assert.deepEqual([journalOff(kept(w)).outcome, await boxAlone(kept(w))], ['green', null], 'the boxes alone decide there, as before');
});

// protects: a second reader of an issue's edits that a host with no history would never refuse (integration)
test("[2910-7c23fc] nothing outside the adapter reads a body's history", () => {
  const root = productRoot();
  const read = shippedReader(root);
  const readers = universe(treeFiles(root)).filter(({ file, rel }) => /\.(?:[cm]?js|sh|sql|html)$/.test(rel) && /userContentEdits|lastEditedAt/.test(read(file))).map(({ rel }) => rel);
  assert.deepEqual(readers, ['lib/code-host/github/revisions.mjs']);
});

// protects: an adapter that parses a body itself slipping out of #947's count of the body readers (unit)
test("a body the port's adapter only hands on is not counted among the body readers, and one it parses is", (t) => {
  const [dir, rt] = [tmp(t), systemPrefix()];
  const fetches = 'export const asked = (n) => `issue(number: ${n}) { body }`;\n';
  const files = { 'lib/code-host/github/hands.mjs': fetches, 'lib/code-host/github/parses.mjs': `import { headLine } from '../../../train/head-lines.mjs';\n${fetches}`, 'train/tool.mjs': fetches };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rt, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rt, rel), text);
  }
  assert.deepEqual([...bodyReaders(dir)], [[`${rt}lib/code-host/github/parses.mjs`, ['reader']], [`${rt}train/tool.mjs`, ['fetch']]]);
});
