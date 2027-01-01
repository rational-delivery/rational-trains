// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeCi, fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { ghRun, limited } from '../../lib/code-host/github/gh/run.mjs';
import { portsOf, productHost, productRepo, webOf } from '../../lib/code-host/hosts.mjs';
import { placesIn } from '../../lib/code-host/outside.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { planRoster } from '../../quality/project-fields.mjs';
import { config, filesOf, tick } from '../../train/dispatch.mjs';
import { ingestInputs, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { carLoops } from '../../train/heartbeat.mjs';
import { doneIdsRefusal } from '../../train/queue-done-ids.mjs';
import { ghVia } from '../../train/plan-check.mjs';
import { EXIT, MARK, readIssues, setState, tick as signalTick } from '../../train/signal.mjs';
import { carsAsked, carsSaid } from './fixtures/issue-gh.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';

// No board: a board is an extra of one host, and a tick asks for none.
process.env.RT_BOARD_NUMBER = 'none';

const [TRAIN, CAR, LANDED] = [9001, 9002, 9003];
const NOW = new Date('2026-12-31T09:00:00.000Z');
const FILES = ['train/signal.mjs', 'train/signal-board.mjs', 'train/signal-journal.mjs', 'train/signal-post.mjs', 'train/ingest.mjs', 'train/dispatch.mjs', 'train/dispatch-kick.mjs', 'train/heartbeat.mjs', 'train/arrival.mjs', 'train/board-id.mjs', 'train/gh-bounded.mjs', 'train/ops/train-links.mjs', 'train/ops/node/todo-source.mjs'];

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'port-dispatcher-2913-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const trainBody = (state) => ['**Kind:** standard', '**Short name:** Ports', '**Version:** 0.9.1', `**State:** ${state}`, '', "## Before the start: the owner's go", '', '- [x] **Lanes: 1**', '', '| # | car | depends on | touches |', '|---|---|---|---|', `| 1 | #${CAR}: a car | #${LANDED} | \`a.mjs\` |`].join('\n');
const issue = (number, body, more = {}) => ({ number, title: `Issue ${number}`, url: webOf(productRepo()).issue(number), state: 'OPEN', body, ...more });

// protects: a step from the signal to the conductor's start that still asks GitHub by its own command, which no other host can answer (integration)
test('[2913-96b43a] a tick over the three fakes takes a ready train to its start, with no gh at all', (t) => {
  const home = tmp(t);
  const asked = path.join(home, 'gh-asked');
  fs.writeFileSync(path.join(home, 'gh'), `#!/bin/sh\necho "$*" >> '${asked}'\nexit 1\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  t.after(() => (process.env.PATH = PATH));
  process.env.PATH = `${home}${path.delimiter}${PATH}`;

  const tracker = fakeTracker({ issues: [issue(TRAIN, trainBody('ready'), { title: 'Autopilot train: Ports 0.9.1' }), issue(CAR, 'a car')], cars: { [TRAIN]: [CAR] } });
  const codeHost = fakeHost({ prs: [{ number: LANDED, head: 'a'.repeat(40), state: 'MERGED', title: 'landed', branch: 'feat/9003-landed' }] });
  const gh = (args) => assert.fail(`gh was asked ${args.join(' ')}`);
  const read = (sql) => (sql.includes('.trains_latest`') ? [{ train_issue: String(TRAIN), state: 'ready', state_at: NOW.toISOString(), kind: 'standard', short_name: 'Ports', version: '0.9.1' }] : []);
  const write = async () => ({ ok: true });
  const said = (status, stdout = '') => ({ status, stdout, stderr: '', error: null });
  const sessions = new Set();
  const signalled = () => signalTick({ post: true, gh, ports: { tracker, codeHost, ci: fakeCi() }, read, write, dir: home, now: NOW, gate: () => ({ go: true, text: 'GO' }), account: () => null, ledger: () => ({ ok: true, off: true }), notify: () => true, conductor: () => ({ alive: false }), owners: null, pause: () => {} });
  const answers = {
    SIGNAL: ([what, n, state]) => {
      if (what === '--set-state') return setState(Number(n), state, { gh, tracker, read, write }), said(0, '== moved\n');
      const r = signalled();
      return said(EXIT[r.outcome], `${r.line}\n`);
    },
    TMUX: ([, , verb, ...args]) => (verb === 'new-session' ? (sessions.add(args[args.indexOf('-s') + 1]), said(0)) : said(verb === 'has-session' && sessions.has(args[1].replace(/^=/, '')) ? 0 : 1)),
  };
  const c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_CLAUDE: '/fixture/claude', DISPATCH_START_CHECK_MS: '0' });
  Object.assign(c, { tracker, startWatchMs: 0 });
  const repo = { head: () => 'c'.repeat(40), files: () => [], resolve: () => null, version: () => null, fetched: 'this test has no main' };
  const line = tick({ c, run: (cmd, args) => answers[cmd]?.(args) ?? assert.fail(`${cmd} ${args.join(' ')}`), now: NOW, notify: () => true, sleep: () => {}, repo: () => repo });

  assert.match(line, new RegExp(`\\| #${TRAIN} \\| 🟢 \\| .*STARTED #${TRAIN} on 🟢`));
  const { body, comments } = tracker.world.issues.find((i) => i.number === TRAIN);
  assert.equal(body, trainBody('running'));
  assert.deepEqual(comments.map((x) => x.body.split('\n')[0].slice(0, 33)), [MARK, '🚦 **Started by the dispatcher** at'].map((x) => x.slice(0, 33)));
  assert.deepEqual([[...sessions], JSON.parse(fs.readFileSync(filesOf(c).lock, 'utf8')).train], [[`train-${TRAIN}`], TRAIN]);
  assert.deepEqual(codeHost.calls, [['prsOf', [LANDED], ['number', 'state']]], 'a dependency that is no issue is asked of the code host');
  assert.equal(fs.existsSync(asked), false, 'no gh of this machine was run either');
});

const LOST = 'Something went wrong while executing your query';
const failed = (stderr, stdout = '') => Object.assign(new Error('Command failed: gh'), { status: 1, stderr, stdout });
/** GitHub with #2 unread: `also` fails the read of a number over REST, by its own words. */
const github = (transport, also = () => null) => {
  const pr = (number) => ({ number, state: 'OPEN', createdAt: NOW.toISOString(), mergedAt: null, files: { totalCount: 1, nodes: [{ path: `${number}.mjs`, additions: number, deletions: 0 }] }, commits: { totalCount: 1, nodes: [{ commit: { oid: 'c'.repeat(40) } }] } });
  const rest = (number, list) => {
    if (list) return [list === 'files' ? { filename: `${number}.mjs`, additions: number, deletions: 0 } : { sha: 'c'.repeat(40) }];
    return { number, state: 'open', merged_at: null, created_at: NOW.toISOString(), changed_files: 1, commits: 1 };
  };
  const run = (_cmd, argv) => {
    if (argv[1] !== 'graphql') {
      const [, n, list] = /\/pulls\/(\d+)(?:\/(files|commits)\?per_page=100)?$/.exec(argv[1]);
      const why = also(Number(n)) ?? (n === '2' ? 'gh: Server Error (HTTP 502)' : null);
      if (why) throw failed(why);
      return JSON.stringify(rest(Number(n), list));
    }
    const repository = Object.fromEntries([...argv[3].matchAll(/pr(\d+): pullRequest/g)].map(([, n]) => [`pr${n}`, n === '2' ? null : pr(Number(n))]));
    throw failed(`gh: ${LOST}`, JSON.stringify({ data: { repository }, errors: [{ message: LOST, path: ['repository', 'pr2'] }] }));
  };
  return (args, input, opts = {}) => ghRun(args, { ...opts, input, run, env: { ...process.env, RT_CODE_HOST_TRANSPORT: transport }, sleep: () => {}, onLimit: () => null, limitDir: null, waits: [] });
};

// protects: every car's diff of a tick lost, or shown as none, because one pull request of its batch did not read (unit)
test("[2913-ca9a6e] one unreadable pull request of a batch leaves the others' answers, over GraphQL and over REST", (t) => {
  t.mock.method(process.stderr, 'write', () => true);
  const prsOf = (gh) => portsOf(productRepo(), { gh }).codeHost.prsOf([1, 2, 3], ['number', 'state']);
  for (const transport of ['graphql', 'graphql-then-rest', 'rest']) {
    const gh = github(transport);
    const read = prsOf(gh);
    assert.equal(read.ok, true, `${transport}: ${read.reason}`);
    assert.deepEqual(read.value.map((r) => (r.ok ? r.value : 'unread')), [{ number: 1, state: 'OPEN' }, 'unread', { number: 3, state: 'OPEN' }], transport);
    const diffs = productHost().diffsOf([1, 2, 3], { gh });
    assert.deepEqual([...diffs].map(([n, node]) => [n, node.files.nodes[0].additions]), [[1, 1], [3, 3]], transport);
  }
  const refused = prsOf(github('rest', (n) => (n === 3 ? 'gh: API rate limit exceeded for user ID 1. (HTTP 403)' : null)));
  assert.deepEqual([refused.ok, limited(refused.cause)], [false, true], "a limit met on the way is every number's, never two pull requests with no diff");
  const none = prsOf(github('rest', () => 'gh: Server Error (HTTP 502)'));
  assert.deepEqual([none.ok, /HTTP 502/.test(none.cause?.stderr)], [false, true], 'with none of them read, the read has failed');
});

// protects: a train started with its make-up not read, because its plan names a pull request (unit)
test("[2955-e47321] through the dispatcher's own runner a plan that names a pull request gets its state", () => {
  const run = (_cmd, argv) => {
    const query = argv.find((a) => a.startsWith('query='));
    if (query.includes(`pullRequest(number: ${LANDED})`)) return { status: 0, stdout: JSON.stringify({ data: { repository: { [`pr${LANDED}`]: { number: LANDED, state: 'MERGED' } } } }), stderr: '' };
    const said = `Could not resolve to an Issue with the number of ${LANDED}.`;
    return { status: 1, stdout: JSON.stringify({ data: { repository: { [`i${CAR}`]: { number: CAR, state: 'OPEN' }, [`i${LANDED}`]: null } }, errors: [{ type: 'NOT_FOUND', path: ['repository', `i${LANDED}`], message: said }] }), stderr: `gh: ${said}\n` };
  };
  const states = readIssues([CAR, LANDED], { gh: ghVia('gh', run, []), board: null, read: () => [] });
  assert.deepEqual([states[CAR].open, states[LANDED].open], [true, false]);
});

// protects: a stranger's fork whose branch is named after a car counted as that car's pushes (unit)
test("the heartbeat counts the pushes of a car's own pull request, never of a fork's with its branch name", () => {
  const counted = [];
  const gh = () => JSON.stringify([{ number: 8, headRefName: `feat/${CAR}-a`, isCrossRepository: true }, { number: 7, headRefName: `feat/${CAR}-a`, isCrossRepository: false }]);
  carLoops([CAR], { gh, rounds: (pr) => (counted.push(pr), []), pushes: () => [], max: 3 });
  assert.deepEqual(counted, [7]);
});

// protects: a riding train's release never read, since cron starts the tick outside any checkout, where gh has no repository to fill in (unit)
test("the ingestion reads main's files by the repository's own name", async (t) => {
  const VERSION = process.env.RT_VERSION_FILE;
  t.after(() => (VERSION === undefined ? delete process.env.RT_VERSION_FILE : (process.env.RT_VERSION_FILE = VERSION)));
  process.env.RT_VERSION_FILE = 'VERSION';
  const body = trainBody('running');
  const board = restTrains({ board: [{ number: TRAIN, title: 'Autopilot train: Ports 0.9.1', body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] });
  const { owner, name } = productRepo();
  const gh = (args) => board(args) ?? (args.includes(`repos/${owner}/${name}/contents/VERSION?ref=main`) ? '0.9.0\n' : carsSaid([]));
  const [train] = await readRoad({ gh, board: 'PVT_test', trainImpl: () => ({ body, roster: planRoster(body), cars: [], subIssues: [] }), token: () => 't', closeOutsImpl: () => new Map(), commentsImpl: () => [], prsImpl: () => new Map(), inheritedImpl: () => ({}), go: { nowMs: NOW.getTime(), saveRun: false, owners: null } });
  assert.deepEqual(train.release, { main: '0.9.0', heading: false });
});

test("[2913-c6749e] none of this car's files reaches the host past the ports, and its list is gone", () => {
  const files = FILES.map((rel) => ({ rel, file: path.join(systemRoot(), rel) }));
  assert.deepEqual(placesIn(files, (file) => fs.readFileSync(file, 'utf8')).map((p) => `${p.file}:${p.at} ${p.text}`), []);
  assert.equal(fs.existsSync(path.join(systemRoot(), 'lib/code-host/outside/dispatcher.txt')), false);
});

const LIST = (item) => `**Developer effort:** high\n\n## Done when\n\n- [ ] [${CAR}-a1b2c3] ${item} · no test: a person reads it\n`;

/** The station's ticks over one state folder, and the queue's question of the car: null where its recorded list is current. */
function station(t, { ports, gh = () => '{}' }) {
  const dir = tmp(t);
  const rows = [];
  const board = (args) => restTrains({ board: [{ number: TRAIN, title: 'Autopilot train: Ports 0.9.1', body: trainBody('ready'), state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? gh(args);
  const trainImpl = () => ({ body: trainBody('ready'), roster: planRoster(trainBody('ready')), cars: [CAR], subIssues: [{ number: CAR, title: null, open: true }] });
  const read = (kept) => readRoad({ gh: board, ports: ports?.(), board: 'PVT_test', kept, trainImpl, token: () => 't', closeOutsImpl: () => new Map(), mainImpl: () => '', prsImpl: () => new Map(), inheritedImpl: () => ({}), go: { nowMs: NOW.getTime(), saveRun: false, owners: null } });
  const ingest = async () => {
    const { written } = await ingestInputs({ read, file: path.join(dir, STATE_FILE), write: async (r) => void rows.push(...r), latest: async () => [], now: () => NOW });
    return written.filter((v) => v.input.startsWith(`car:${CAR}:done`)).map((v) => [v.input.slice(`car:${CAR}:`.length), v.value]);
  };
  const stale = (tracker) => doneIdsRefusal({ car: CAR, train: TRAIN, head: 'main', sh: () => '', rows: async () => [...new Map(rows.map((r) => [r.input, r])).values()], tracker, env: { RT_QUALITY_OFF: '' }, log: () => {} });
  return { ingest, stale };
}

// protects: a car held at its merge by a comment on it, or one merged on a Done-when list its body no longer has (integration)
test('[2913-3af9ef] activity with no edit leaves the recorded Done-when list current, and an edit makes it stale until the next tick', async (t) => {
  const tracker = fakeTracker({ issues: [issue(TRAIN, trainBody('ready')), issue(CAR, LIST('it holds'))], cars: { [TRAIN]: [CAR] } });
  const at = () => tracker.issue(CAR, ['bodyRevision']).value.bodyRevision;
  const s = station(t, { ports: () => ({ tracker, codeHost: fakeHost(), ci: fakeCi() }) });
  const first = at();
  assert.deepEqual((await s.ingest()).filter(([k]) => k === 'done_revision'), [['done_revision', first]]);
  assert.equal(await s.stale(tracker), null);
  tracker.comment(CAR, 'talk about it');
  assert.deepEqual([await s.stale(tracker), await s.ingest()], [null, []], 'a comment moves the issue, and its list is as recorded');
  tracker.editIssue(CAR, { body: LIST('it holds, reworded') });
  assert.match(await s.stale(tracker), new RegExp(`not ingested since its last edit \\(${at()}; the journal's rows are of ${first}\\)`));
  assert.deepEqual([await s.ingest(), await s.stale(tracker)], [[['done_revision', at()]], null]);
});

// protects: a station's first tick after the update that writes every car's rows again, or a revision made up for an answer that has none (integration)
test("[2913-3af9ef] on GitHub the revision is the issue's last change, as the rows recorded before are, and one not given is said", async (t) => {
  const AT = '2026-12-30T10:00:00Z';
  const answer = (args) => (carsAsked(args.find((a) => a.startsWith('query=')) ?? '') ? carsSaid([{ number: CAR, state: 'OPEN', body: LIST('it holds'), updatedAt: AT }]) : args[0] === 'issue' ? JSON.stringify({ updatedAt: AT, url: 'u' }) : '{}');
  const s = station(t, { gh: answer });
  assert.deepEqual((await s.ingest()).filter(([k]) => k === 'done_revision'), [['done_revision', AT]]);
  assert.equal(await s.stale(portsOf(productRepo(), { gh: answer }).tracker), null);

  const tracker = fakeTracker({ issues: [issue(TRAIN, trainBody('ready')), { ...issue(CAR, LIST('it holds')), bodyRevision: null }], cars: { [TRAIN]: [CAR] } });
  const blind = station(t, { ports: () => ({ tracker, codeHost: fakeHost(), ci: fakeCi() }) });
  assert.deepEqual((await blind.ingest()).filter(([k]) => k === 'done_revision'), [['done_revision', 'unread']]);
  assert.match(await blind.stale(tracker), /not ingested since its last edit \(none read; the journal's rows are of unread\)/);
});

const [OLDER, LAST] = [8998, 8999];
/** GitHub with two trains that have arrived and a ready one of `kind`; those of `strangers` have another repository's issue under them. */
function threeTrains(kind, strangers) {
  const under = (n) => ({ nodes: strangers.includes(n) ? [{ number: 12, title: 'theirs', state: 'OPEN', repository: { nameWithOwner: 'other/repo' } }] : [{ number: CAR, title: 'a car', state: 'OPEN' }] });
  const of = (number, body) => ({ number, title: `Autopilot train: ${number}`, body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: under(number) });
  const bodies = new Map([...[[OLDER, '0.8.9'], [LAST, '0.9.0']].map(([n, v]) => [n, `**Kind:** standard\n**Version:** ${v}\n**State:** arrived`]), [TRAIN, trainBody('ready').replace('standard', kind)]]);
  const rest = restTrains({ board: [...bodies].map(([n, body]) => of(n, body)) });
  const gh = (args) => {
    const said = rest(args);
    if (said != null) return said;
    const answer = JSON.parse(carsSaid(under(Number(/issue\(number: (\d+)\)/.exec(args.join(' '))[1])).nodes));
    for (const node of answer.data.repository.issue.subIssues.nodes) if (node.number === 12) node.repository = { nameWithOwner: 'other/repo' };
    return JSON.stringify(answer);
  };
  const rows = [[OLDER, 'arrived', 'standard', '0.8.9'], [LAST, 'arrived', 'standard', '0.9.0'], [TRAIN, 'ready', kind, '0.9.1']].map(([n, state, k, version]) => ({ train_issue: String(n), state, state_at: NOW.toISOString(), kind: k, short_name: null, version }));
  return { gh, bodies, read: (sql) => (sql.includes('.trains_latest`') ? rows : []) };
}
const THEIRS = /its cars could not be read \(other\/repo#12 is of another repository than /;

// protects: S1 of the review: every train held, an Ambulance too, because one that has run has another repository's issue under it (integration)
test("a train with another repository's issue under it holds itself, never the line", (t) => {
  const dir = tmp(t);
  const signalled = (kind, strangers) => {
    const { gh, read } = threeTrains(kind, strangers);
    const r = signalTick({ gh, read, dir, now: NOW, gate: () => ({ go: true, text: 'GO' }), account: () => null, ledger: () => ({ ok: true, off: true }), notify: () => true, owners: null, pause: () => {} });
    return { ...r, red: r.conditions.filter((c) => !c.ok).map((c) => c.id), said: r.notes.filter((n) => THEIRS.test(n)).map((n) => n.slice(0, 5)) };
  };
  const past = signalled('ambulance', [LAST]);
  assert.deepEqual([past.outcome, past.train, past.said], ['ambulance', TRAIN, [`#${LAST}`]]);
  const own = signalled('ambulance', [TRAIN]);
  assert.deepEqual([own.outcome, own.red, own.said], ['red', ['A3'], [`#${TRAIN}`]]);
  assert.match(own.line, THEIRS);
  const standard = signalled('standard', [TRAIN]);
  assert.deepEqual([standard.outcome, standard.red], ['red', ['4']]);
  assert.match(standard.line, THEIRS);
});

// protects: S1 of both reviews: no train's rows written, a refused one's said gone, or another repository's issue written as its car (integration)
test('the ingestion writes the other trains, and leaves the rows of the one whose cars are refused', async (t) => {
  const file = path.join(tmp(t), STATE_FILE);
  fs.writeFileSync(file, JSON.stringify({ [`${LAST}|blocks:12`]: 'next train' }));
  const { gh, bodies } = threeTrains('standard', [OLDER, LAST]);
  const trainImpl = (n) => ({ body: bodies.get(n), roster: planRoster(bodies.get(n)), ...(n === TRAIN ? { cars: [CAR], subIssues: [] } : { cars: [12], subIssues: [{ number: 12, title: 'theirs', open: false }] }) });
  const read = (kept) => readRoad({ gh, board: 'PVT_test', kept, trainImpl, token: () => 't', manualImpl: async () => ({ manual: true, open: [{ rule: 'sub-issue', what: '#12' }], done: [], unread: [] }), tailJournalImpl: null, closeOutsImpl: () => new Map(), commentsImpl: () => [], mainImpl: () => '', prsImpl: () => new Map(), inheritedImpl: () => ({}), go: { nowMs: NOW.getTime(), saveRun: false, owners: null, editsImpl: () => ({ edit: null }), authorityImpl: () => ({ edit: null }) } });
  const ingest = (need) => ingestInputs({ read, file, write: async () => {}, latest: async () => [], now: () => NOW, need });
  await assert.rejects(ingest(LAST), THEIRS);
  const { written } = await ingest(TRAIN);
  assert.deepEqual(written.filter((v) => v.train !== TRAIN), [LAST, OLDER].map((train) => ({ train, input: 'state_line', value: 'arrived' })));
  assert.ok(written.some((v) => v.train === TRAIN && v.input === 'go' && v.value === 'x'));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[`${LAST}|blocks:12`], 'next train');
});
