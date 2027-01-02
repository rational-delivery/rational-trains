// @ts-check
// A file of its own: whose word counts once the factory has an account of its own, over the ingestion, the signal, the queue
// and the guard, which no one module's test holds (#2963). The red check's line is in queue-red-check-2155.test.mjs.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { productHost } from '../../lib/code-host/hosts.mjs';
import { ownLogin } from '../../lib/code-host/words.mjs';
import { guarded, main as guard, partsOf } from '../../lib/issue-guard.mjs';
import { planRoster } from '../../quality/project-fields.mjs';
import { authorityOf } from '../../train/authority.mjs';
import { recordGo } from '../../train/go-record.mjs';
import { ingestInputs, onceEach, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { collaboratorsOf, scan } from '../../train/night-hazards.mjs';
import { checkGo, ownersNow } from '../../train/plan-digest.mjs';
import { authorityHold } from '../../train/queue-authority.mjs';
import { authorityEdit, bodiesAt, goEdit, signal } from '../../train/signal.mjs';
import { goCheckOf, goWaitOf } from '../../train/status/go-wait.mjs';
import { githubApp } from './fixtures/github-app.mjs';
import { carsAsked, carsSaid, COMMENTED, commentsSaid, issueSaid } from './fixtures/issue-gh.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';

const [TRAIN, CAR] = [7, 9];
const [T0, T1, T2] = ['08:00', '09:00', '09:10'].map((t) => `2027-01-01T${t}:00.000Z`);
const BOT = 'example-trains[bot]';
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-6', conductorModel: 'claude-opus-5-6' });
const UNNAMED = 'RT_OWNERS (nobody yet, and with an account of the factory\'s own it has to: set it in rational-trains.product.conf)';

const trainBody = (ticked = false) =>
  ['**Kind:** standard', '**Version:** 0.9.98.', '**State:** ready.', '', "## Before the start: the owner's go", '', '- [ ] **Authority** as below.', '- [ ] **Models** as below.', '- [ ] **Lanes: 1**, one at a time.', '', '## The train', '', '| # | car | depends on | touches |', '|---|---|---|---|', `| 1 | #${CAR}: The car | — | \`train/a.mjs\` |`].join('\n').replaceAll('- [ ]', ticked ? '- [x]' : '- [ ]');

/** @typedef {{ id: string, at: string, by: string, body: string }} Edit */
/** @param {string} by @param {string} [body] @returns {Edit[]} */
const given = (by, body = trainBody(true)) => [{ id: 'E1', at: T1, by, body }, { id: 'E0', at: T0, by: 'ada', body: trainBody() }];
/** The body recordGo leaves on ada's word. @param {string[] | null} [owners] */
function chatted(owners = ['ada']) {
  let body = '';
  const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input) => (args[1] === 'view' ? issueSaid(trainBody()) : args[1] === 'comment' ? COMMENTED : ((body = String(input)), ''));
  recordGo({ train: TRAIN, owner: 'Ada', words: 'go, with the merges', at: T1, authority: true, gh, repo: REPO, owners });
  return body;
}

/** An account as GraphQL answers it in one field, with its type only where the query asks that field for it. @param {'author' | 'editor'} field @param {string} by @param {string} query */
const actor = (field, by, query) => ({ login: by.replace(/\[bot\]$/, ''), ...(query.includes(`${field} { __typename login }`) ? { __typename: by.endsWith('[bot]') ? 'Bot' : 'User' } : {}) });
/**
 * GitHub with the train and its body's edits, newest first; one alone is the body it was opened with.
 * @param {Edit[]} edits @param {{ untyped?: boolean, asked?: string[] }} [o] `untyped`: as read before accounts were asked for their type
 */
function github(edits, { untyped = false, asked = [] } = {}) {
  const body = edits[0].body;
  return onceEach((args) => {
    const query = args.find((a) => a.startsWith('query=')) ?? '';
    if (query.includes('userContentEdits') && !/\bi\d+: issue\(/.test(query)) asked.push(query);
    const q = untyped ? query.replaceAll('__typename ', '') : query;
    const repository = (/** @type {object} */ r) => JSON.stringify({ data: { repository: r } });
    if (/\bi\d+: issue\(/.test(q)) return repository({ [`i${CAR}`]: { createdAt: T0, lastEditedAt: null, body: '', userContentEdits: { nodes: [] } } });
    if (q.includes('userContentEdits')) return repository({ issue: { createdAt: T0, author: actor('author', String(edits.at(-1)?.by), q), body, userContentEdits: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: (edits.length > 1 ? edits : []).map((e) => ({ id: e.id, editedAt: e.at, updatedAt: e.at, editor: actor('editor', e.by, q), diff: e.body })) } } });
    if (carsAsked(q)) return carsSaid([{ number: CAR, state: 'OPEN', body: '' }]);
    return restTrains({ board: [{ number: TRAIN, title: `Autopilot train: #${TRAIN}`, body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}';
  });
}

/** An empty state folder, until the test ends. @param {import('node:test').TestContext} t */
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-trust-2963-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The journal's rows one tick over those edits writes, its state in `dir`. @param {import('node:test').TestContext} t @param {Edit[]} edits @param {Record<string, any>} [go] @param {{ dir?: string, gh?: ReturnType<typeof github> }} [o] */
async function rowsOf(t, edits, go = {}, { dir = folder(t), gh = github(edits) } = {}) {
  const configFile = path.join(dir, 'go-config.json');
  fs.writeFileSync(configFile, JSON.stringify({ from: T0, value: JSON.stringify(INHERITED) }));
  const body = edits[0].body;
  const issue = { body, roster: planRoster(body), cars: [CAR], subIssues: [{ number: CAR, title: null, open: true }] };
  /** @type {{ input: string, value: string }[]} */
  const journal = [];
  const latest = async () => [];
  const read = (/** @type {any} */ kept) => readRoad({ gh, board: 'PVT_test', kept, go: { configFile, nowMs: Date.parse(T2), recorded: latest, ...go }, token: () => 't', closeOutsImpl: () => new Map(), trainImpl: () => /** @type {any} */ (issue), inheritedImpl: () => INHERITED });
  await ingestInputs({ read, file: path.join(dir, STATE_FILE), write: async (rows) => void journal.push(...rows), latest, now: () => new Date(T2) });
  return new Map(journal.map((r) => [r.input, r.value]));
}

/** Why the queue keeps a tested car for the owner at its last check, null where it merges it. @param {Partial<Parameters<typeof authorityHold>[0]>} o */
async function parked(o) {
  const hold = authorityHold({ train: TRAIN, env: { RT_QUALITY_OFF: '' }, refresh: () => null, steps: async () => [], write: async () => ({ ok: true }), leases: async () => [], now: () => T2, ...o });
  const car = { branch: `feat/${CAR}-car`, title: 'feat: the car', local: `feat/${CAR}-car` };
  const run = /** @type {any} */ ({ pushing: true, candidate: { sha: 'a'.repeat(40), ref: 'car' } });
  const held = await hold.park({ pr: 1, target: 'train/0.9.98', head: 'a'.repeat(40), testedTarget: 'b'.repeat(40), prHead: car, run, sh: () => assert.fail('nothing is published'), log: () => {} });
  return held?.why ?? null;
}

/**
 * What the signal, the queue's go and its Authority each say of those rows, by the settings in force or those given: null
 * lets the train start, be released, or its car be merged. @param {Map<string, string>} rows @param {{ owners?: string[] | null, own?: string | null }} [who]
 */
async function held(rows, who = {}) {
  const ready = { number: TRAIN, title: 'Autopilot train: Port 0.9.98', body: trainBody(true), state: 'ready', version: '0.9.98', kind: 'standard', cars: [], shortName: 'Port' };
  const g = signal({ trains: [ready], grant: () => rows, owners: 'owners' in who ? who.owners : ownersNow() }).conditions.find((c) => c.id === 'G');
  const go = await checkGo({ train: TRAIN, refresh: () => {}, read: async () => rows, log: () => {}, off: false, ...who }).then(() => null, (e) => String(e.message));
  const authority = await parked({ inputs: async () => rows, ...who });
  return { signal: g?.ok ? null : g?.text, go, authority };
}
const PASSES = { signal: null, go: null, authority: null };

/** This process's settings, until the test ends. @param {import('node:test').TestContext} t */
function settings(t) {
  const was = { ...process.env };
  t.after(() => {
    for (const name of ['RT_GITHUB_APP_FILE', 'RT_OWNERS']) was[name] === undefined ? delete process.env[name] : (process.env[name] = was[name]);
  });
  delete process.env.RT_GITHUB_APP_FILE;
  return (/** @type {string | null} */ owners) => void (owners == null ? delete process.env.RT_OWNERS : (process.env.RT_OWNERS = owners));
}
/** The same, with an App. @param {import('node:test').TestContext} t */
async function withApp(t) {
  const { file } = await githubApp(t);
  const owners = settings(t);
  process.env.RT_GITHUB_APP_FILE = file;
  return owners;
}

// protects: a train started, or its merges handed over, by an App that ticked the boxes or has an owner's name (integration)
test('[2963-14108f] a box ticked by an App is no go and no Authority, with no name in RT_OWNERS and with the very name of an owner', async (t) => {
  const owners = await withApp(t);
  const refused = async (/** @type {string} */ by, /** @type {string} */ listed, edits = given(by)) => {
    const rows = await rowsOf(t, edits);
    assert.equal([...rows.keys()].some((k) => k.startsWith('go_plan:')), false, 'no plan is approved by it');
    const why = `ticked by @${by}, not one of ${listed}`;
    assert.deepEqual(await held(rows), {
      signal: `the owner's go is ticked (3 boxes), but train #${TRAIN}'s go was ${why}: a fresh go from one of them, a box unticked and ticked again`,
      go: `train #${TRAIN}'s go was ${why}: a fresh go from one of them, a box unticked and ticked again`,
      authority: `Authority was ${why}: one of them ticks it again`,
    });
    return rows;
  };
  owners(null);
  const rows = await refused(BOT, UNNAMED);
  await refused('ada', UNNAMED);
  const wait = goWaitOf({ train: TRAIN, state: 'ready', queue_stop: null, go_check: goCheckOf(new Map([...rows].map(([k, value]) => [k, { value }])), TRAIN) });
  assert.deepEqual([wait?.what, wait?.action], [`waits for your go: @${BOT} ticked it, not one of RT_OWNERS`, `a fresh go from one of ${UNNAMED}: untick a box under Before the start and tick it again`]);

  owners('example-trains,ada');
  await refused(BOT, 'RT_OWNERS (example-trains, ada)');
  await refused(BOT, 'RT_OWNERS (example-trains, ada)', [{ id: 'E0', at: T0, by: BOT, body: trainBody(true) }]);
  for (const person of ['example-trains', 'Ada']) assert.deepEqual(await held(await rowsOf(t, given(person))), PASSES, person);

  delete process.env.RT_GITHUB_APP_FILE;
  owners(null);
  await refused('another[bot]', 'RT_OWNERS (unset, and only a person is an owner)');
});

// protects: a ticked Authority box read with no author merging a car, where the App may have ticked it (unit)
test('[2963-14108f] with the journal off, or a row from before the grants, a ticked Authority box alone hands over nothing', async (t) => {
  const owners = await withApp(t);
  owners('ada');
  const box = new Map([['go:Authority', 'ticked']]);
  const off = () => parked({ env: { RT_QUALITY_OFF: '1' }, onIssue: () => true });
  const alone = "Authority's box is ticked, and no edit read says by whom, where the factory has an account of its own";
  assert.deepEqual([authorityOf(box), await off()], [{ ok: false, text: alone }, `${alone} (the journal is off here, RT_QUALITY_OFF=1: the owner merges it by hand)`]);
  delete process.env.RT_GITHUB_APP_FILE;
  assert.deepEqual([authorityOf(box).ok, await off()], [true, null]);
});

// protects: a go anyone who can edit the body writes in an owner's name, or the owner's go in a session lost under an App (integration)
test('[2963-49b383] a go in chat is given in the owner\'s name where the App or an owner recorded it, and the journal names which; another account records none', async (t) => {
  const owners = await withApp(t);
  owners('ada,bea');
  const body = chatted();
  for (const recorder of [BOT, 'Bea']) {
    const rows = await rowsOf(t, given(recorder, body));
    assert.deepEqual(await held(rows), PASSES, recorder);
    assert.match(String(rows.get('go_grant:E1')), new RegExp(`^digest [0-9a-f]{16} at ${T1} by ada$`));
    const said = `by ada at ${T1}, recorded by ${recorder}, Authority included`;
    assert.ok(rows.get('go_chat:E1')?.startsWith(`${said}, plan digest `), rows.get('go_chat:E1'));
    assert.equal(rows.get('authority_chat:E1'), `${said}: "go, with the merges"`);
  }
  for (const stranger of ['mallory', 'another[bot]']) {
    const rows = await rowsOf(t, given(stranger, body));
    assert.equal([...rows.keys()].some((k) => k.includes('_chat:')), false);
    const says = await held(rows);
    for (const why of Object.values(says)) assert.ok(why?.includes(`ticked by @${stranger}, not one of RT_OWNERS (ada, bea)`), why ?? 'passed');
  }

  owners(null);
  assert.throws(() => chatted(ownersNow()), { message: `@ada is not one of ${UNNAMED}: only an owner's word gives the go` });
  for (const why of Object.values(await held(await rowsOf(t, given(BOT, body))))) assert.ok(why?.includes(`ticked by @ada, not one of ${UNNAMED}`), why ?? 'passed');
});

// protects: a train an App ticked before this release going on as the go of the person who has the App's name (integration)
test('[2963-14108f] a go and Authority recorded before accounts were asked for their type are read once more, and an App is found out', async (t) => {
  settings(t)('example-trains,ada');
  const later = (/** @type {Edit[]} */ edits) => [{ id: 'E2', at: T2, by: 'ada', body: `${edits[0].body}\nmore` }, ...edits];
  const since = Date.parse(T2) + 60_000;
  const updated = async (/** @type {Edit[]} */ edits) => {
    const dir = folder(t);
    const file = path.join(dir, STATE_FILE);
    const old = await rowsOf(t, edits, {}, { dir, gh: github(edits, { untyped: true }) });
    assert.deepEqual(await held(old), PASSES);
    const { [`${TRAIN}|go_typed`]: typed, ...before } = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(typed, 'both');
    fs.writeFileSync(file, JSON.stringify(before));
    const ticks = [];
    while (ticks.length < 2) {
      const asked = /** @type {string[]} */ ([]);
      const wrote = await rowsOf(t, edits, { since }, { dir, gh: github(edits, { asked }) });
      ticks.push({ asked: asked.length, wrote: [...wrote.keys()], says: await held(new Map([...old, ...wrote])) });
      for (const [k, v] of wrote) old.set(k, v);
    }
    return { ticks, rows: old };
  };

  const why = `ticked by @${BOT}, not one of RT_OWNERS (example-trains, ada)`;
  for (const [edits, id] of /** @type {[Edit[], string][]} */ ([[later(given(BOT)), `E1@${T1}`], [[{ id: 'E0', at: T0, by: BOT, body: trainBody(true) }], `created@${T0}`]])) {
    const { ticks, rows } = await updated(edits);
    for (const { says } of ticks) for (const said of Object.values(says)) assert.ok(said?.includes(why), said ?? 'passed');
    assert.deepEqual(ticks.map((x) => x.wrote.sort()), [['authority_edit', `authority_grant:${id}`, 'go_edit', `go_grant:${id}`], []]);
    assert.match(String(rows.get(`go_grant:${id.split('@')[0]}`)), /^digest [0-9a-f]{16} at \S+ by example-trains$/, 'the old row stays as it was');
  }

  for (const [edits, asked] of /** @type {[Edit[], number[]][]} */ ([[later(given('example-trains')), [2, 1]], [later(given(BOT, chatted())), [1, 1]]])) {
    const { ticks } = await updated(edits);
    assert.deepEqual(ticks.map(({ wrote, says }) => [wrote, says]), [[[], PASSES], [[], PASSES]]);
    assert.deepEqual(ticks.map((x) => x.asked), asked, 'asked once more, never again, and not for a go in chat');
  }

  const dir = folder(t);
  const gh = github(given('ada'));
  await rowsOf(t, given('ada'), {}, { dir, gh: (args) => (args.some((a) => a.includes('userContentEdits')) ? assert.fail('HTTP 502') : gh(args)) });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8'))[`${TRAIN}|go_typed`], undefined, 'a tick that read no edit has asked nothing');
});

/** The guard's text of an issue `author` opened, each of `others` commenting. @param {string} author @param {string[]} others */
function guardedBy(author, others) {
  const gh = (/** @type {string[]} */ args) => {
    if (args[0] === 'issue') return JSON.stringify({ author: { login: author.replace(/^(.+)\[bot\]$/, 'app/$1') }, title: 'A car', body: 'Do it.', url: `https://github.com/${REPO}/issues/${CAR}` });
    return args.join(' ').includes('/collaborators') ? 'ada\n' : commentsSaid(others.map((login, id) => ({ id, login, association: 'NONE', body: `by ${login}` })));
  };
  /** @type {string[]} */
  const out = [];
  const write = process.stdout.write;
  process.stdout.write = /** @type {any} */ ((/** @type {string} */ s) => out.push(s));
  try {
    assert.equal(guard(['--issue', String(CAR), '--repo', REPO], gh), 0);
  } finally {
    process.stdout.write = write;
  }
  return { text: out.join(''), known: collaboratorsOf(gh, REPO) };
}

// protects: a car the factory filed handed to its developer as a stranger's text, or another App's words as the factory's (integration)
test("[2963-62d920] an issue the factory's App opened reaches a developer as the factory's, and one of another App as untrusted", async (t) => {
  await withApp(t);
  const ours = guardedBy(BOT, ['another[bot]', BOT]);
  assert.ok(ours.text.includes(`### the issue, by \`${BOT}\` (WRITER), a collaborator\n\n\`\`\`collaborator author=${BOT}\ntitle: A car\n\nDo it.\n\`\`\``), ours.text);
  assert.ok(ours.text.includes('```untrusted author=another[bot] association=NONE\nby another[bot]\n'), ours.text);
  assert.ok(ours.text.includes(`### comment 2, by \`${BOT}\` (WRITER), a collaborator`), ours.text);
  assert.match(guardedBy('another[bot]', []).text, /### the issue, by `another\[bot\]` \(UNKNOWN\), not a collaborator: untrusted/);
  const strangers = scan(`Ask @${BOT}, @ada and @another[bot].`, { kind: 'car', collaborators: ours.known });
  assert.deepEqual(strangers.map((h) => /`@([^`]+)`/.exec(h.text)?.[1]), ['another[bot]']);

  delete process.env.RT_GITHUB_APP_FILE;
  assert.match(guardedBy(BOT, []).text, /\(UNKNOWN\), not a collaborator: untrusted/, "with none of its own, an App is a stranger's");
});

// protects: rules that hold for an App alone, where another host's bot has a login no different from a person's (integration)
test("[2963-d8cfba] on a host where the factory has a bot's account, that account gives no go, listed or not, and its issues are the factory's", async (t) => {
  const own = ownLogin({ ...productHost(), host: 'code.example', own: () => ({ login: 'Trains-Bot', token: () => assert.fail('no token is asked for'), refused: () => {} }) });
  const owners = ownersNow(() => 'ada,trains-bot', own);
  assert.deepEqual([own, owners, ownersNow(() => null, own)], ['trains-bot', ['ada'], []]);
  const rows = (/** @type {string} */ by, /** @type {string} */ body) => {
    const edits = given(by, body);
    const tracker = fakeTracker({ issues: [{ number: TRAIN, url: '', state: 'OPEN', body, author: 'ada', createdAt: T0, history: edits.map((e) => ({ id: e.id, at: e.at, writtenAt: e.at, author: e.by, body: e.body })) }, { number: CAR, url: '', state: 'OPEN', body: '', createdAt: T0 }] });
    return rowsOf(t, edits, { own, owners, editsImpl: (/** @type {number} */ n, /** @type {any} */ o) => goEdit(n, { tracker, ...o }), authorityImpl: (/** @type {number} */ n, /** @type {any} */ o) => authorityEdit(n, { tracker, ...o }), bodiesImpl: (/** @type {number[]} */ cars, /** @type {string} */ at) => bodiesAt(cars, at, { tracker }) });
  };
  for (const why of Object.values(await held(await rows('Trains-Bot', trainBody(true)), { owners, own }))) assert.ok(why?.includes('ticked by @trains-bot, not one of RT_OWNERS (ada)'), why ?? 'passed');
  const chat = await rows('Trains-Bot', chatted());
  assert.deepEqual(await held(chat, { owners, own }), PASSES);
  assert.match(String(chat.get('go_chat:E1')), /^by ada at .*, recorded by Trains-Bot, /);

  const tracker = fakeTracker({ issues: [{ number: CAR, url: '', state: 'OPEN', title: 'A car', body: 'Do it.', author: 'Trains-Bot' }] });
  const text = guarded({ repo: REPO, number: CAR, ...partsOf(tracker, REPO, CAR, own), collaborators: collaboratorsOf(undefined, REPO, fakeHost({ collaborators: ['ada'] }), own) });
  assert.match(text, /: 0 of 1 parts by a non-collaborator/);
});

// protects: an installation with no App whose goes stop counting, or are judged by who recorded them (integration)
test('[2963-a36cd0] with RT_GITHUB_APP_FILE unset a go, Authority and a go in chat pass for whom they passed before', async (t) => {
  const owners = settings(t);
  for (const [listed, by, body] of /** @type {const} */ ([[null, 'mallory', trainBody(true)], ['ada', 'Ada', trainBody(true)], ['ada', 'session', chatted()], [null, 'session', chatted(null)]])) {
    owners(listed);
    const rows = await rowsOf(t, given(by, body));
    assert.deepEqual(await held(rows), PASSES, `${by}, RT_OWNERS ${listed}`);
    assert.match(String(rows.get('authority_grant:E1')), new RegExp(`^at ${T1} by ${by === 'session' ? 'ada' : by}$`));
  }
  owners('ada');
  for (const why of Object.values(await held(await rowsOf(t, given('mallory'))))) assert.ok(why?.includes('ticked by @mallory, not one of RT_OWNERS (ada)'), why ?? 'passed');
});
