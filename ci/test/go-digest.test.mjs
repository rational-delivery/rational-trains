// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { planRoster } from '../../quality/project-fields.mjs';
import { ingestInputs, onceEach, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { checkGo, coveredOf, digestOf, freshGo, FRESH_WAIT_S, goSentence, goVerdict, refreshAfter, refreshCommand, stationOf } from '../../train/plan-digest.mjs';
import { bodiesAt, moveAnswer, signal } from '../../train/signal.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';
import { carsAsked, carsSaid } from './fixtures/issue-gh.mjs';

const TRAIN = 9592;
const CAR = 9593;
const T0 = '2026-11-26T08:00:00Z';
const T1 = '2026-11-26T09:00:00Z';
const T2 = '2026-11-26T09:10:00Z';
const T3 = '2026-11-26T10:00:00Z';
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet', 'codex'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });

/** The train's body: its go boxes ticked or not, its car's touches. @param {{ ticked?: boolean, touches?: string, digest?: string, state?: string }} [o] */
const trainBody = ({ ticked = true, touches = '`train/a.mjs`', digest, state = 'draft' } = {}) =>
  ['**Kind:** standard', '**Version:** 0.9.92.', `**State:** ${state}.`, '', "## Before the start: the owner's go", '', `- [${ticked ? 'x' : ' '}] **Models** as below.`, '- [x] **Lanes: 2**, two at once.', ...(digest ? [`- [x] Plan digest: \`${digest}\``] : []), '', '## The train', '', '| # | car | depends on | touches |', '|---|---|---|---|', `| 1 | #${CAR}: The car | — | ${touches} |`].join('\n');

/**
 * GitHub with train #9592, its one car and the train body's edits, newest first; the car never edited.
 * @param {{ id: string, at: string, by: string, body: string }[]} edits
 */
function github(edits) {
  const body = edits[0].body;
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    const repository = (/** @type {any} */ r) => JSON.stringify({ data: { repository: r } });
    if (/\bi\d+: issue\(/.test(q)) return repository({ [`i${CAR}`]: { createdAt: T0, lastEditedAt: null, body: '**Developer effort:** xhigh', userContentEdits: { nodes: [] } } });
    if (q.includes('userContentEdits')) {
      const first = Number(/first: (\d+)/.exec(q)?.[1]);
      const from = Number(/after: "(\d+)"/.exec(q)?.[1] ?? 0);
      const nodes = edits.slice(from, from + first).map((e) => ({ id: e.id, editedAt: e.at, editor: { login: e.by }, diff: e.body }));
      return repository({ issue: { createdAt: edits.at(-1)?.at, author: { login: 'owner' }, body, userContentEdits: { pageInfo: { hasNextPage: from + first < edits.length, endCursor: String(from + first) }, nodes } } });
    }
    if (carsAsked(q)) return carsSaid([{ number: CAR, state: 'OPEN', body: '**Developer effort:** xhigh' }]);
    // #2216: readAll over REST.
    return restTrains({ board: [{ number: TRAIN, title: `Autopilot train: #${TRAIN}`, body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}';
  };
  const issue = { body, roster: planRoster(body), cars: [CAR], subIssues: [{ number: CAR, title: null, open: true }] };
  return { gh: onceEach(gh), issue };
}

/** The station's ticks over one state folder, the configuration read the same since T0 (`steadyFrom` null: no tick ever ran); each returns the journal's rows so far. @param {{ steadyFrom?: string | null }} [o] */
function station({ steadyFrom = T0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'go-digest-1592-'));
  const file = path.join(dir, STATE_FILE);
  const configFile = path.join(dir, 'go-config.json');
  if (steadyFrom) fs.writeFileSync(configFile, JSON.stringify({ from: steadyFrom, value: JSON.stringify(INHERITED) }));
  /** @type {{ input: string, value: string }[]} */
  const journal = [];
  const latest = async () => [...new Map(journal.map((r) => [r.input, r])).values()];
  /** @param {{ id: string, at: string, by: string, body: string }[]} edits @param {string} at @param {{ issueFails?: boolean, configFails?: boolean, need?: number, saveRun?: boolean }} [o] */
  const tick = async (edits, at, { issueFails = false, configFails = false, need, saveRun } = {}) => {
    const g = github(edits);
    const since = fs.existsSync(path.join(dir, 'train-inputs.read')) ? Date.parse(fs.readFileSync(path.join(dir, 'train-inputs.read'), 'utf8').trim()) - 30 * 60_000 : null;
    const trainImpl = () => (issueFails ? assert.fail('GitHub down') : /** @type {any} */ (g.issue));
    const read = (/** @type {any} */ kept) => readRoad({ gh: g.gh, board: 'PVT_test', kept, go: { since, configFile, saveRun, nowMs: Date.parse(at), recorded: latest }, token: () => 't', closeOutsImpl: () => new Map(), trainImpl, inheritedImpl: () => (configFails ? null : INHERITED) });
    const { written } = await ingestInputs({ read, file, write: async (rows) => void journal.push(...rows), latest, now: () => new Date(at), need });
    return { written: written.map((v) => v.input), rows: new Map(journal.map((r) => [r.input, r.value])) };
  };
  return Object.assign(tick, { forget: () => fs.rmSync(file, { force: true }), configFile });
}

const R0 = { id: 'UCE_0', at: T0, by: 'owner', body: trainBody({ ticked: false }) };
const R1 = { id: 'UCE_1', at: T1, by: 'owner', body: trainBody() };
const R2 = { id: 'UCE_2', at: T2, by: 'conductor', body: trainBody({ touches: '`train/a.mjs`, `train/b.mjs`' }) };

// protects: a grant that pairs the go's edit with a plan read later, so an edit between the go and the first tick passes as approved
test('the go row names its author, its time, the approving edit and the digest of the plan that edit left, not the plan read later', async () => {
  const tick = station();
  const { written, rows } = await tick([R2, R1, R0], T3);
  assert.equal(rows.get('go_edit'), 'UCE_1', 'the edit that ticked the last box, not the newest');
  assert.match(String(rows.get('go_grant:UCE_1')), new RegExp(`^digest [0-9a-f]{16} at ${T1} by owner$`));
  const approved = new Map(Object.entries(JSON.parse(String(rows.get('go_plan:UCE_1')))));
  assert.equal(approved.get(`plan:${CAR}:touches`), 'train/a.mjs', 'the touches as the approving revision left them');
  assert.equal(approved.get(`effective:${CAR}:developer_effort`), 'xhigh');
  assert.equal(approved.get('lanes'), '2');
  assert.ok(written.includes('go_plan:UCE_1'));
  const v = goVerdict(rows, { train: TRAIN });
  assert.equal(v.ok, false);
  assert.match(v.text, /moved after the go of 2026-11-26T09:00:00Z by @owner .*plan:9593:touches: train\/a\.mjs → train\/a\.mjs train\/b\.mjs/);
});

// protects: a later tick, or a later plan edit, replacing the digest the owner approved
test('repeated ingestion after a plan change keeps the grant: its rows are written once and never again', async () => {
  const tick = station();
  const first = await tick([R1, R0], T2);
  const digest = first.rows.get('go_grant:UCE_1');
  assert.equal(goVerdict(first.rows, { train: TRAIN }).ok, true, goVerdict(first.rows, { train: TRAIN }).text);
  const again = await tick([R2, R1, R0], T3);
  assert.deepEqual(again.written.filter((i) => i.startsWith('go_')), [], 'no go row moves');
  assert.equal(again.rows.get('go_grant:UCE_1'), digest);
  assert.deepEqual(again.written, [`plan:${CAR}:touches`]);
  assert.match(goVerdict(again.rows, { train: TRAIN }).text, /plan moved after the go/);
});

// protects: [2104-721aec] a moved plan's way back naming a placeholder where the box needs the digest now
test('[2104-721aec] a moved plan names the real digest in its Plan digest: box text, never a placeholder', async () => {
  const tick = station();
  await tick([R1, R0], T2);
  const again = await tick([R2, R1, R0], T3);
  const text = goVerdict(again.rows, { train: TRAIN }).text;
  const now = digestOf(coveredOf(again.rows));
  assert.ok(text.includes(`now ${now})`), text);
  assert.ok(text.includes(`the go approves a plan, not a train: tick \`Plan digest: ${now}\` under "Before the start", one line; or untick one box and tick it again`), text);
  assert.doesNotMatch(text, /<the digest>/);
});

// protects: a go withdrawn by unticking that still lets the train start or release
test('unticking revokes the grant; ticking again is a fresh go that approves the plan as it then stands', async () => {
  const tick = station();
  await tick([R1, R0], T2);
  const R3 = { id: 'UCE_3', at: '2026-11-26T09:30:00Z', by: 'owner', body: trainBody({ ticked: false, touches: '`train/b.mjs`' }) };
  const revoked = await tick([R3, R1, R0], '2026-11-26T09:40:00Z');
  assert.equal(revoked.rows.get('go_edit'), 'none');
  assert.match(goVerdict(revoked.rows, { train: TRAIN }).text, /withdrawn/);
  const R4 = { id: 'UCE_4', at: '2026-11-26T09:50:00Z', by: 'owner', body: trainBody({ touches: '`train/b.mjs`' }) };
  const fresh = await tick([R4, R3, R1, R0], T3);
  assert.equal(fresh.rows.get('go_edit'), 'UCE_4');
  assert.equal(goVerdict(fresh.rows, { train: TRAIN }).ok, true, goVerdict(fresh.rows, { train: TRAIN }).text);
});

// protects: a grant bound to a configuration changed between the go and the tick, or a snapshot guessed where it cannot be read
test('a go whose plan cannot be established is recorded so, and a go naming the captured digest approves it', async () => {
  const tick = station({ steadyFrom: T2 });
  const { rows } = await tick([R1, R0], T3);
  assert.match(String(rows.get('go_grant:UCE_1')), /^unestablished at 2026-11-26T09:00:00Z by owner: the configuration was not read the same/);
  const v = goVerdict(rows, { train: TRAIN });
  assert.equal(v.ok, false);
  const digest = /the plan now is digest ([0-9a-f]{16})/.exec(v.text)?.[1];
  assert.ok(digest, v.text);
  const R5 = { id: 'UCE_5', at: '2026-11-26T10:10:00Z', by: 'owner', body: trainBody({ digest }) };
  const named = await tick([R5, R1, R0], '2026-11-26T10:20:00Z');
  assert.equal(named.rows.get('go_edit'), 'UCE_5');
  assert.equal(goVerdict(named.rows, { train: TRAIN }).ok, true, goVerdict(named.rows, { train: TRAIN }).text);
  const R6 = { id: 'UCE_6', at: '2026-11-26T10:30:00Z', by: 'owner', body: trainBody({ digest: '0123456789abcdef' }) };
  const wrong = await tick([R6, { ...R5, body: trainBody({ ticked: false }) }, R1, R0], '2026-11-26T10:40:00Z');
  assert.match(String(wrong.rows.get('go_grant:UCE_6')), /unestablished .*the go approves plan digest 0123456789abcdef, and the plan read now is /);
  assert.equal(digestOf(coveredOf(new Map([['plan:cars', '1'], ['lanes', 'none']]))), digestOf(coveredOf(new Map([['lanes', 'none'], ['plan:cars', '1']]))), 'order never moves the digest');
});

// protects: R1S1, R1C1, R1C2: a grant saved from a failed read, a refresh that passes on the last rows, a revocation lost with the state file
test('a failed read records no grant and fails the refresh, and a lost state file still records a withdrawal', async () => {
  const tick = station();
  const failed = await tick([R1, R0], T2, { issueFails: true });
  assert.equal(failed.rows.get('go_edit'), 'unread', "the train's sub-issues unread: no grant on a guess");
  assert.equal(failed.rows.has('go_grant:UCE_1'), false);
  await assert.rejects(tick([R1, R0], T2, { issueFails: true, need: TRAIN }), /train #9592's plan was not read again: its issue could not be read/);
  const granted = await tick([R1, R0], '2026-11-26T09:20:00Z');
  assert.match(String(granted.rows.get('go_grant:UCE_1')), /^digest /);
  tick.forget();
  const R3 = { id: 'UCE_3', at: '2026-11-26T09:30:00Z', by: 'owner', body: trainBody({ ticked: false, state: 'running' }) };
  const withdrawn = await tick([R3, R1, R0], T3);
  assert.equal(withdrawn.rows.get('go_edit'), 'none', 'a running train, its grant known from the journal');
  assert.match(String(withdrawn.rows.get('go_grant:UCE_1')), /^digest /, 'the grant itself never rewritten');
});

// protects: R1S2, R1C3: a go checked on no journal, or a refresh racing the dispatcher's tick
test('the queue skips the go with the journal off, and refreshes under the tick lock', async () => {
  /** @type {string[]} */
  const log = [];
  await checkGo({ train: TRAIN, refresh: () => assert.fail('no refresh with the journal off'), read: async () => assert.fail('no read'), log: (l) => log.push(l), off: true });
  assert.deepEqual(log, ['== the go: not checked, the journal is off here (RT_QUALITY_OFF=1)']);
  const [, args] = refreshCommand(TRAIN, { env: { DISPATCH_SOURCE: fs.mkdtempSync(path.join(os.tmpdir(), 'no-station-')) } });
  assert.deepEqual(args.slice(-3), ['--refresh', '--train', String(TRAIN)], 'one ingestion for the train');
  assert.match(String(args.at(-4)), /train[/\\]ingest\.mjs$/);
  assert.ok(args.some((a) => a.endsWith(`${path.sep}dispatch-tick.lock`)), args.join(' '));
  assert.deepEqual(args.slice(args.indexOf('-w'), args.indexOf('-w') + 4), ['-w', '240', '-E', '75']);
});

/** Rows of an approved plan and the plan read now. @param {Record<string, string>} approved @param {Record<string, string>} now */
const recorded = (approved, now) => {
  const plan = coveredOf(new Map(Object.entries(approved)));
  return new Map([...Object.entries(now), ['go_edit', 'E'], ['go_grant:E', `digest ${digestOf(plan)} at ${T1} by owner`], ['go_plan:E', JSON.stringify(Object.fromEntries(plan))]]);
};
const PLAN = { 'plan:cars': String(CAR), [`plan:${CAR}:touches`]: 'train/a.mjs', [`effective:${CAR}:developer_effort`]: 'high', lanes: '2' };

// protects: a train released into main on a plan the owner never approved
test('the release queue refuses a train whose plan moved after the go, naming what moved; one where nothing moved passes', async () => {
  /** @type {string[]} */
  const log = [];
  const run = (/** @type {Map<string, string>} */ inputs, refresh = () => {}) => checkGo({ train: TRAIN, refresh, read: async () => inputs, log: (l) => log.push(l), off: false });
  await assert.rejects(run(recorded(PLAN, { ...PLAN, [`effective:${CAR}:developer_effort`]: 'xhigh', 'plan:cars': `${CAR} 9594` })), (error) => {
    assert.match(String(/** @type {Error} */ (error).message), /plan moved after the go .*effective:9593:developer_effort: high → xhigh; .*plan:cars: 9593 → 9593 9594/);
    return true;
  });
  await run(recorded(PLAN, PLAN));
  assert.match(String(log.at(-1)), /^== the go: given by @owner at 2026-11-26T09:00:00Z \(edit E\), plan digest [0-9a-f]{16}, unchanged since$/);
  await run(new Map(Object.entries(PLAN)));
  assert.match(String(log.at(-1)), /not checked: no go recorded for train #9592 \(a go given before #1592\)/);
  await assert.rejects(run(recorded(PLAN, PLAN), () => assert.fail('GitHub down')), /could not be ingested again .*GitHub down.*: run the queue again$/);
});

// protects: #1725: the first release carrying the go check held for ever by a station older than the go's rows
test('a station whose ingest.mjs has no --refresh: a train with no go row passes unrefreshed as not checked; one with a go row is held, the cause named', async () => {
  const stationDir = fs.mkdtempSync(path.join(os.tmpdir(), 'station-0739-'));
  fs.mkdirSync(path.join(stationDir, 'train'));
  fs.writeFileSync(path.join(stationDir, 'VERSION'), '0.7.39\n');
  fs.writeFileSync(path.join(stationDir, 'train', 'ingest.mjs'), "import { parseArgs } from 'node:util';\ntry { parseArgs({ options: { check: { type: 'boolean' } } }); } catch (e) { process.stderr.write(`${e.message}\\n`); process.exit(2); }\n");
  const env = { DISPATCH_SOURCE: stationDir };
  const [, args] = refreshCommand(TRAIN, { env });
  const [cmd, ...rest] = args.slice(args.indexOf('env'));
  let refreshed = 0;
  const refresh = () => {
    refreshed += 1;
    execFileSync(cmd, rest, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  };
  /** @type {string[]} */
  const log = [];
  const run = (/** @type {Map<string, string>} */ inputs) => checkGo({ train: TRAIN, refresh, read: async () => inputs, log: (l) => log.push(l), off: false, station: () => stationOf(env) });
  await run(new Map(Object.entries(PLAN)));
  assert.equal(refreshed, 0, 'no refresh for a train with no go recorded');
  assert.deepEqual(log, [`== the go: not checked: no go recorded for train #${TRAIN} (a go given before #1592), so its inputs were not ingested again`]);
  await assert.rejects(run(recorded(PLAN, PLAN)), (error) => {
    assert.equal(/** @type {Error} */ (error).message, `the station's ingest.mjs (${stationDir}, v0.7.39) has no --refresh, so train #${TRAIN}'s recorded go cannot be checked and running the queue again changes nothing: update the station to a release with the go check (#1592), then run the queue again`);
    return true;
  });
  assert.equal(refreshed, 1, 'a train with a go recorded is refreshed');
  fs.rmSync(path.join(stationDir, 'VERSION'));
  await assert.rejects(run(recorded(PLAN, PLAN)), /\(.*station-0739-\S+, version unknown\) has no --refresh/);
});

// protects: a release into main whose queue never asks the go, or merges before it answers
test("the release queue asks the go at its start into main, before anything is merged, and stops on its refusal", async () => {
  const head = 'a'.repeat(40);
  /** @type {string[]} */
  const calls = [];
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    calls.push(`${cmd} ${args.join(' ')}`);
    if (args.includes('MERGE_HEAD')) throw new Error('no merge');
    if (cmd === 'gh') return JSON.stringify({ headRefOid: head, headRefName: 'train/0.9.92', title: 'Release 0.9.92' });
    return args[0] === 'rev-parse' && args[1] === 'HEAD' ? head : '';
  };
  /** @type {number[]} */
  const asked = [];
  const go = async (/** @type {{ train: number }} */ o) => {
    asked.push(o.train);
    throw new Error(goVerdict(recorded(PLAN, { ...PLAN, lanes: '3' }), { train: o.train }).text);
  };
  const run = releaseCar({ pr: 1, target: 'main', train: TRAIN, dryRun: true, sh, go, log: () => {}, mainStartImpl: () => ({ copyUpdate: null, carVersion: null }) });
  await assert.rejects(run, /^Error: the go: train #9592's plan moved after the go .*lanes: 2 → 3/);
  assert.deepEqual(asked, [TRAIN]);
  assert.deepEqual(calls.filter((c) => /\b(merge|fetch|push)\b/.test(c) && !c.includes('MERGE_HEAD')), [], 'nothing fetched, merged or pushed');
});

// protects: a train started on a go the journal does not hold, or on a plan that moved since it
test('the signal starts a train on the recorded go alone, its author named; a plan moved since it is red', () => {
  const t = { number: TRAIN, title: `Autopilot train: Go 0.9.92`, body: trainBody(), state: 'ready', version: '0.9.92', kind: 'standard', cars: [], shortName: 'Go' };
  const g = (/** @type {Map<string, string> | null} */ inputs) => signal({ trains: [t], grant: () => inputs }).conditions.find((c) => c.id === 'G');
  assert.match(String(g(recorded(PLAN, PLAN))?.text), /ticked \(2 boxes\), given by @owner at 2026-11-26T09:00:00Z/);
  const green = signal({ trains: [t], grant: () => recorded(PLAN, PLAN) }).line;
  assert.match(green, /may start \(the owner's go, given by @owner at 2026-11-26T09:00:00Z, and all six conditions hold\)$/);
  assert.equal(goSentence(green), " The owner's go was given by @owner at 2026-11-26T09:00:00Z (#1592).", 'the start comment quotes it');
  assert.equal(goSentence(undefined), '');
  assert.equal(g(recorded(PLAN, { ...PLAN, lanes: '3' }))?.ok, false);
  assert.match(String(g(recorded(PLAN, { ...PLAN, lanes: '3' }))?.text), /lanes: 2 → 3/);
  assert.match(String(g(new Map())?.text), /not in the journal yet/);
});

// protects: #1718 C9: a known grant passing G on the old plan, on a tick whose plan was not read
test("a known grant read on a tick that did not read the train's issue or configuration is unread until a good read", async () => {
  const tick = station();
  await tick([R1, R0], T2);
  for (const failed of [{ issueFails: true }, { configFails: true }]) {
    const unread = await tick([R2, R1, R0], T3, failed);
    assert.equal(unread.rows.get('go_edit'), 'unread', JSON.stringify(failed));
    assert.match(goVerdict(unread.rows, { train: TRAIN }).text, /could not be read at the last ingestion/);
    const good = await tick([R2, R1, R0], T3);
    assert.equal(good.rows.get('go_edit'), 'UCE_1', 'the grant found again on the next good read');
    assert.match(goVerdict(good.rows, { train: TRAIN }).text, /plan moved after the go/);
  }
});

// protects: #1718 L6: a `Plan digest:` go refused for good, on a tick whose plan was not read
test("a go naming a digest, read on a tick that did not read the train's issue or configuration, records no grant until a good read", async () => {
  const later = station({ steadyFrom: T2 });
  const { rows } = await later([R1, R0], T3);
  const digest = /the plan now is digest ([0-9a-f]{16})/.exec(goVerdict(rows, { train: TRAIN }).text)?.[1];
  const R5 = { id: 'UCE_5', at: '2026-11-26T10:10:00Z', by: 'owner', body: trainBody({ digest }) };
  for (const failed of [{ issueFails: true }, { configFails: true }]) {
    const unread = await later([R5, R1, R0], '2026-11-26T10:20:00Z', failed);
    assert.equal(unread.rows.get('go_edit'), 'unread', JSON.stringify(failed));
    assert.equal(unread.rows.has('go_grant:UCE_5'), false, 'no unestablished grant from a failed read');
  }
  const named = await later([R5, R1, R0], '2026-11-26T10:30:00Z');
  assert.match(String(named.rows.get('go_grant:UCE_5')), /^digest /);
  assert.equal(goVerdict(named.rows, { train: TRAIN }).ok, true, goVerdict(named.rows, { train: TRAIN }).text);
});

// protects: #1718 C8: a tick that reads no go (a State typo) dropping it from the cache, so a later withdrawal goes unrecorded
test('a running train keeps its go through a tick whose State reads as no state, and its withdrawal after is recorded', async () => {
  const tick = station();
  await tick([R1, R0], T2);
  const R3 = { id: 'UCE_3', at: '2026-11-26T09:30:00Z', by: 'conductor', body: trainBody({ state: 'runing' }) };
  const typo = await tick([R3, R1, R0], '2026-11-26T09:40:00Z');
  assert.deepEqual(typo.written.filter((i) => i.startsWith('go_')), [], 'no go read under no state');
  const R4 = { id: 'UCE_4', at: '2026-11-26T09:50:00Z', by: 'owner', body: trainBody({ ticked: false, state: 'running' }) };
  const withdrawn = await tick([R4, R3, R1, R0], T3);
  assert.equal(withdrawn.rows.get('go_edit'), 'none');
  assert.match(goVerdict(withdrawn.rows, { train: TRAIN }).text, /withdrawn/);
});

// protects: #1718 L5: the queue's refresh run with the release worktree's code and settings, or rewriting the station's configuration run
test("the queue's refresh runs the station's own ingest.mjs and only reads the configuration's run", async () => {
  const stationDir = fs.mkdtempSync(path.join(os.tmpdir(), 'station-'));
  fs.mkdirSync(path.join(stationDir, 'train'));
  fs.writeFileSync(path.join(stationDir, 'train', 'ingest.mjs'), '');
  const queueRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
  for (const env of [{ DISPATCH_SOURCE: stationDir }, { DISPATCH_WORKTREE: stationDir }, { DISPATCH_SOURCE: stationDir, RT_PRODUCT_ROOT: queueRoot }]) {
    const args = refreshCommand(TRAIN, { env })[1];
    assert.equal(args.at(-4), path.join(stationDir, 'train', 'ingest.mjs'), JSON.stringify(env));
    // protects: #1718 C1: the station's code run with the queue's RT_PRODUCT_ROOT, which its settings refuse
    assert.deepEqual(args.slice(-7, -5), ['env', `RT_PRODUCT_ROOT=${stationDir}`], JSON.stringify(env));
  }
  const own = refreshCommand(TRAIN, { env: { DISPATCH_SOURCE: path.join(stationDir, 'none') } })[1].at(-4);
  assert.equal(own, fileURLToPath(new URL('../../train/ingest.mjs', import.meta.url)), 'no station: this copy');
  const tick = station();
  const run = fs.readFileSync(tick.configFile, 'utf8');
  const refreshed = await tick([R1, R0], T2, { saveRun: false });
  assert.match(String(refreshed.rows.get('go_grant:UCE_1')), /^digest /, "the run's start read, the go established");
  await tick([R1, R0], T3, { saveRun: false, configFails: true });
  assert.equal(fs.readFileSync(tick.configFile, 'utf8'), run, 'the run never rewritten outside a tick');
});

// protects: #1718: bodiesAt's revisions as #1592 built them, one query for every car
test("each car's body as it stood at the go: created later, never edited, edited before, edited after, no edit read", () => {
  const AT = '2026-11-26T09:00:00Z';
  const issues = {
    i1: { createdAt: T3, lastEditedAt: null, body: 'later' },
    i2: { createdAt: T0, lastEditedAt: null, body: 'never edited' },
    i3: { createdAt: T0, lastEditedAt: T0, body: null },
    i4: { createdAt: T0, lastEditedAt: T3, body: 'now', userContentEdits: { nodes: [{ editedAt: T3, diff: 'now' }, { editedAt: T0, diff: 'then' }] } },
    i5: { createdAt: T0, lastEditedAt: T3, body: 'now' },
  };
  /** @type {string[]} */
  const asked = [];
  const gh = (/** @type {string[]} */ args) => (asked.push(String(args.at(-1))), JSON.stringify({ data: { repository: issues } }));
  const bodies = bodiesAt([1, 2, 3, 4, 5, 6], AT, { gh });
  assert.deepEqual([...bodies], [[1, null], [2, 'never edited'], [3, ''], [4, 'then'], [5, null], [6, null]]);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /i6: issue\(number: 6\)/);
  assert.deepEqual([...bodiesAt([], AT, { gh: () => assert.fail('no query for no car') })], []);
  for (const answer of ['null', '{"data":null}']) assert.throws(() => bodiesAt([1], AT, { gh: () => answer }), /the cars' bodies could not be read/);
});

// protects: #1718 S1: an unread tick of a running train losing its grant's edit, so the next good tick walks every revision and stays unread
test('a running train whose plan read failed once finds its grant again on the next tick, however many revisions it has', async () => {
  const tick = station();
  await tick([R1, R0], '2026-11-26T09:05:00Z');
  /** @type {{ id: string, at: string, by: string, body: string }[]} */
  let edits = [R1, R0];
  for (let hour = 11; hour <= 16; hour++) {
    const batch = Array.from({ length: 10 }, (_, i) => ({ id: `UCE_${hour}_${i}`, at: `2026-11-26T${hour}:00:0${i}Z`, by: 'conductor', body: trainBody({ state: 'running' }) }));
    edits = [...batch.reverse(), ...edits];
    assert.equal((await tick(edits, `2026-11-26T${hour}:05:00Z`)).rows.get('go_edit'), 'UCE_1', `after the edits of ${hour}:00`);
  }
  assert.equal((await tick(edits, '2026-11-26T17:30:00Z', { issueFails: true })).rows.get('go_edit'), 'unread');
  const good = await tick(edits, '2026-11-26T18:30:00Z');
  assert.equal(good.rows.get('go_edit'), 'UCE_1', `${edits.length} revisions, the grant's edit kept through the unread tick`);
});

const NO_STATION = { DISPATCH_SOURCE: path.join(os.tmpdir(), 'no-station-1855') };
/** A refresh that answers `status`, each call kept. @param {(string | string[])[]} calls @param {number} status @param {string} [stderr] */
const refreshing = (calls, status, stderr = '') => (/** @type {string} */ _cmd, /** @type {string[]} */ args) => (calls.push(args), { status, stdout: '', stderr, error: null });

// protects: [1855-16a172] the proof train's go given on a fresh install before any scheduled tick, recorded unestablished for good
test("[1855-16a172] an empty state folder: a go given after the wizard's tick and before any scheduled one is read by ready and by kick, with no fresh go", async () => {
  const bare = station({ steadyFrom: null });
  const lost = await bare([R1, R0], T2, { saveRun: false, need: TRAIN });
  assert.match(String(lost.rows.get('go_grant:UCE_1')), /^unestablished at 2026-11-26T09:00:00Z by owner: the configuration was not read the same/, 'no tick before the go: its first read loses it');
  assert.equal(fs.existsSync(bare.configFile), false, 'a refresh writes no baseline');

  const tick = station({ steadyFrom: null });
  await tick([R0], '2026-11-26T08:30:00Z');
  const baseline = fs.readFileSync(tick.configFile, 'utf8');
  assert.equal(JSON.parse(baseline).from, '2026-11-26T08:30:00.000Z', "the wizard's tick before it asks for the go: the station's normal ingestion");
  /** @type {(string | string[])[]} */
  const calls = [];
  const read = (/** @type {Map<string, string>} */ rows) => freshGo(TRAIN, { env: NO_STATION, run: refreshing(calls, 0), read: () => rows });
  const ready = await tick([R1, R0], T2, { saveRun: false, need: TRAIN });
  assert.match(read(ready.rows), /^given by @owner at 2026-11-26T09:00:00Z \(edit UCE_1\), plan digest [0-9a-f]{16}, unchanged since$/);
  const kicked = await tick([R1, R0], T3, { saveRun: false, need: TRAIN });
  assert.match(read(kicked.rows), /^given by @owner at 2026-11-26T09:00:00Z \(edit UCE_1\)/);
  assert.deepEqual(calls.map((a) => a.slice(-3).join(' ')), [`--refresh --train ${TRAIN}`, `--refresh --train ${TRAIN}`]);
  assert.equal(fs.readFileSync(tick.configFile, 'utf8'), baseline, 'neither refresh rewrote nor backdated the baseline');
});

// protects: [1855-a6535a] a move to ready that leaves the journal's go as the last tick read it, so the first check after the go is red
test('[1855-a6535a] --set-state ready reads the train from GitHub into the journal before it checks the go, then the snapshot; no other move does', async () => {
  /** @type {string[]} */
  const order = [];
  const move = (/** @type {string} */ to) => () => (order.push(`move ${to}`), { from: 'draft', to, line: true, board: 'no board', journal: Promise.resolve({ ok: true }) });
  const refresh = (/** @type {string} */ to) => refreshAfter(TRAIN, to, { go: (n) => (order.push(`go #${n}`), 'given by @owner'), snapshot: async () => (order.push('snapshot'), null), say: (l) => order.push(l) });
  assert.equal((await moveAnswer(TRAIN, move('ready'), { refresh: refresh('ready') })).code, 0);
  assert.deepEqual(order, ['move ready', `go #${TRAIN}`, `#${TRAIN}'s go, read from GitHub into the journal first: given by @owner`, 'snapshot']);
  for (const state of ['draft', 'running', 'arrived', 'closed']) {
    order.length = 0;
    await moveAnswer(TRAIN, move(state), { refresh: refresh(state) });
    assert.deepEqual(order, [`move ${state}`, 'snapshot'], `${state}: no go read, and the dispatcher's own running holds the tick lock`);
  }

  /** @type {(string | string[])[]} */
  const calls = [];
  const read = () => (calls.push('read'), recorded(PLAN, PLAN));
  assert.match(freshGo(TRAIN, { env: NO_STATION, run: refreshing(calls, 0), read }), /^given by @owner at 2026-11-26T09:00:00Z \(edit E\)/);
  const [args] = /** @type {string[][]} */ (calls);
  assert.deepEqual([args.slice(-3), args.slice(args.indexOf('-w'), args.indexOf('-w') + 2), calls[1]], [['--refresh', '--train', String(TRAIN)], ['-w', String(FRESH_WAIT_S)], 'read'], 'the refresh under the tick lock, then the read');
  calls.length = 0;
  assert.equal(freshGo(TRAIN, { env: NO_STATION, run: refreshing(calls, 75), read }), `not read from GitHub into the journal now (a tick has held the tick lock for ${FRESH_WAIT_S} s, and reads it itself): the next tick reads it`);
  assert.equal(freshGo(TRAIN, { env: NO_STATION, run: refreshing(calls, 1, "train #9592's plan was not read again: its issue could not be read\n"), read }), "not read from GitHub into the journal now (train #9592's plan was not read again: its issue could not be read): the next tick reads it");
  assert.ok(!calls.includes('read'), 'no verdict on the rows a failed refresh left');
  assert.match(freshGo(TRAIN, { env: { ...NO_STATION, RT_QUALITY_OFF: '1' }, run: () => assert.fail('no refresh with the journal off'), read }), /^not read: the journal is off here/);
});
