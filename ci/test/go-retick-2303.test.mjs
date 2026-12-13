// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { planRoster } from '../../quality/project-fields.mjs';
import { ingestInputs, onceEach, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { coveredOf, digestOf, goVerdict } from '../../train/plan-digest.mjs';
import { authorityEdit, goEdit } from '../../train/signal.mjs';
import { goCheckOf, goWaitOf } from '../../train/status/go-wait.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';

const TRAIN = 9230;
const CAR = 9231;
const T0 = '2026-12-09T13:00:00Z';
const GO = '2026-12-09T13:44:01Z';
const MOVED = '2026-12-09T13:50:00Z';
const UNTICK = '2026-12-09T13:56:06Z';
const RETICK = '2026-12-09T13:56:09Z';
const LATER = '2026-12-09T14:10:00Z';
const OWNERS = ['owner'];
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet', 'codex'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });

/** @param {{ ticked?: boolean, authority?: boolean, touches?: string, digest?: string, chat?: string }} [o] */
const trainBody = ({ ticked = true, authority = false, touches = '`train/a.mjs`', digest, chat } = {}) =>
  [
    '**Kind:** standard',
    '**Version:** 0.9.230.',
    '**State:** draft.',
    '',
    "## Before the start: the owner's go",
    '',
    ...(chat ? [chat, ''] : []),
    `- [${authority ? 'x' : ' '}] **Authority** as below.`,
    `- [${ticked ? 'x' : ' '}] **Models** as below.`,
    '- [x] **Lanes: 2**, two at once.',
    ...(digest ? [`- [x] Plan digest: \`${digest}\``] : []),
    '',
    '## The train',
    '',
    '| # | car | depends on | touches |',
    '|---|---|---|---|',
    `| 1 | #${CAR}: The car | — | ${touches} |`,
  ].join('\n');

/** @typedef {{ id: string, at: string, by?: string, body: string, updated?: string }} Rev */

/** GitHub with the train's edits in the order given (GitHub's own), its body the newest revision by time unless `body` says. @param {Rev[]} edits @param {string} [now] */
function github(edits, now) {
  const body = now ?? [...edits].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0].body;
  const created = [...edits].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0].at;
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    const repository = (/** @type {any} */ r) => JSON.stringify({ data: { repository: r } });
    if (/\bi\d+: issue\(/.test(q)) return repository({ [`i${CAR}`]: { createdAt: T0, lastEditedAt: null, body: '**Developer effort:** xhigh', userContentEdits: { nodes: [] } } });
    if (q.includes('userContentEdits')) {
      const first = Number(/first: (\d+)/.exec(q)?.[1]);
      const from = Number(/after: "(\d+)"/.exec(q)?.[1] ?? 0);
      const nodes = edits.slice(from, from + first).map((e) => ({ id: e.id, editedAt: e.at, updatedAt: e.updated ?? e.at, editor: { login: e.by ?? 'owner' }, diff: e.body }));
      return repository({ issue: { createdAt: created, author: { login: 'owner' }, body, userContentEdits: { pageInfo: { hasNextPage: from + first < edits.length, endCursor: String(from + first) }, nodes } } });
    }
    if (/issue\(number: \d+\) \{ subIssues/.test(q)) return repository({ issue: { subIssues: { nodes: [{ number: CAR, state: 'OPEN', body: '**Developer effort:** xhigh' }] } } });
    return restTrains({ board: [{ number: TRAIN, title: `Autopilot train: #${TRAIN}`, body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}';
  };
  return { gh: onceEach(gh), issue: { body, roster: planRoster(body), cars: [CAR], subIssues: [{ number: CAR, title: null, open: true }] } };
}

/** The station's ticks over one state folder, the configuration read the same since T0; each returns the rows so far and what it wrote. */
function station() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'go-retick-2303-'));
  const file = path.join(dir, STATE_FILE);
  const configFile = path.join(dir, 'go-config.json');
  fs.writeFileSync(configFile, JSON.stringify({ from: T0, value: JSON.stringify(INHERITED) }));
  /** @type {{ input: string, value: string }[]} */
  const journal = [];
  const latest = async () => [...new Map(journal.map((r) => [r.input, r])).values()];
  /** @param {Rev[]} edits @param {string} at @param {{ now?: string }} [o] */
  return async (edits, at, { now } = {}) => {
    const g = github(edits, now);
    const stamp = path.join(dir, 'train-inputs.read');
    const since = fs.existsSync(stamp) ? Date.parse(fs.readFileSync(stamp, 'utf8').trim()) - 30 * 60_000 : null;
    const read = (/** @type {any} */ kept) => readRoad({ gh: g.gh, board: 'PVT_test', kept, go: { since, configFile, saveRun: true, nowMs: Date.parse(at), recorded: latest, owners: OWNERS }, token: () => 't', closeOutsImpl: () => new Map(), trainImpl: () => /** @type {any} */ (g.issue), inheritedImpl: () => INHERITED });
    const { written } = await ingestInputs({ read, file, write: async (rows) => void journal.push(...rows), latest, now: () => new Date(at) });
    return { written: written.map((v) => v.input), rows: new Map(journal.map((r) => [r.input, r.value])) };
  };
}

const R0 = { id: 'UCE_0', at: T0, body: trainBody({ ticked: false }) };
const R1 = { id: 'UCE_1', at: GO, body: trainBody() };
const R2 = { id: 'UCE_2', at: MOVED, by: 'conductor', body: trainBody({ touches: '`train/a.mjs`, `train/b.mjs`' }) };
const U = { id: 'UCE_3', at: UNTICK, body: trainBody({ ticked: false, touches: '`train/a.mjs`, `train/b.mjs`' }) };
const R = { id: 'UCE_4', at: RETICK, body: trainBody({ touches: '`train/a.mjs`, `train/b.mjs`' }) };

/** A station with the go of 13:44:01Z recorded, then the plan moved by the conductor. */
async function moved() {
  const tick = station();
  await tick([R1, R0], '2026-12-09T13:45:00Z');
  const after = await tick([R2, R1, R0], '2026-12-09T13:51:00Z');
  return { tick, after };
}

const verdict = (/** @type {Map<string, string>} */ rows) => goVerdict(rows, { train: TRAIN, owners: OWNERS, autopilot: 'soft' });

// protects: [2303-bbd3b0] the owner's re-tick seconds apart, as the signal advised, still read as the old go
test('[2303-bbd3b0] two edits seconds apart that untick and re-tick a box give a go at the second edit\'s time, in either order GitHub returns them', async () => {
  for (const order of [[R, U], [U, R]]) {
    const { tick, after } = await moved();
    assert.equal(after.rows.get('go_edit'), 'UCE_1');
    assert.match(verdict(after.rows).text, /plan moved after the go of 2026-12-09T13:44:01Z/);
    const fresh = await tick([...order, R2, R1, R0], '2026-12-09T13:57:00Z');
    assert.equal(fresh.rows.get('go_edit'), 'UCE_4', `GitHub's order ${order.map((e) => e.id).join(', ')}`);
    assert.match(String(fresh.rows.get('go_grant:UCE_4')), new RegExp(`^digest [0-9a-f]{16} at ${RETICK} by owner$`));
    const v = verdict(fresh.rows);
    assert.equal(v.ok, true, v.text);
    assert.match(v.text, /given by @owner at 2026-12-09T13:56:09Z \(edit UCE_4\)/);
  }
});

// protects: R1C1, a re-tick GitHub puts on the next page passing a later plan edit off as the go
test('[2303-bbd3b0] a re-tick on the next page of edits is read before the go is chosen, so a later plan edit never passes as it', async () => {
  const { tick } = await moved();
  const planC = trainBody({ touches: '`train/a.mjs`, `train/c.mjs`' });
  const C = { id: 'UCE_7', at: '2026-12-09T13:56:30Z', by: 'conductor', body: planC };
  const S = { id: 'UCE_8', at: '2026-12-09T13:57:00Z', by: 'conductor', body: planC };
  const read = await tick([S, C, U, R, R2, R1, R0], '2026-12-09T13:58:00Z');
  assert.equal(read.rows.get('go_edit'), 'UCE_4');
  assert.match(String(read.rows.get('go_grant:UCE_4')), new RegExp(`^digest [0-9a-f]{16} at ${RETICK} by owner$`));
  assert.match(verdict(read.rows).text, /plan moved after the go of 2026-12-09T13:56:09Z by @owner .*train\/a\.mjs train\/b\.mjs → train\/a\.mjs train\/c\.mjs/);
});

// protects: a later plan edit, or a chat line added alone, renewing a go nobody gave again
test('later plan edits and a chat line written alone never renew the go, and the grant stays as recorded', async () => {
  const { tick, after } = await moved();
  const grant = after.rows.get('go_grant:UCE_1');
  const chat = { id: 'UCE_5', at: LATER, body: trainBody({ touches: '`train/a.mjs`, `train/b.mjs`', chat: `Go given in chat by owner at ${LATER}: "go"` }) };
  const again = await tick([chat, R2, R1, R0], '2026-12-09T14:11:00Z');
  assert.equal(again.rows.get('go_edit'), 'UCE_1');
  assert.equal(again.rows.get('go_grant:UCE_1'), grant);
  assert.deepEqual(again.written.filter((i) => i.startsWith('go_')), [], 'no go row moves, go_folded none unsaid');
  assert.match(verdict(again.rows).text, /plan moved after the go .* or untick one box and tick it again$/);
});

// protects: [2303-03cba8] advice to re-tick where the history cannot show a re-tick, so the owner's tick never counts
test('[2303-03cba8] a re-tick folded into one revision keeps the grant and gives the Plan digest advice alone, on the signal and the card', async () => {
  const { tick } = await moved();
  const folded = { ...R, id: 'UCE_3', at: UNTICK, updated: RETICK };
  const read = await tick([folded, R2, R1, R0], '2026-12-09T13:57:00Z');
  assert.equal(read.rows.get('go_edit'), 'UCE_1', 'a newer time alone proves no go');
  assert.match(String(read.rows.get('go_folded')), /edit UCE_3 of 2026-12-09T13:56:06Z was written again at 2026-12-09T13:56:09Z/);
  const v = verdict(read.rows);
  assert.equal(v.ok, false);
  const now = digestOf(coveredOf(read.rows));
  assert.match(v.text, new RegExp(`cannot show a box ticked again \\(edit UCE_3 .*\\): tick \`Plan digest: ${now}\` under "Before the start", one line$`));
  assert.doesNotMatch(v.text, /untick/);
  const check = goCheckOf(new Map([...read.rows].map(([k, value]) => [k, { value }])), TRAIN, OWNERS);
  assert.equal(check?.retick, false);
  const wait = goWaitOf({ train: TRAIN, state: 'running', go_check: check, queue_stop: { pr: 9001, at: LATER, url: null, why: 'the go: the plan moved' } });
  assert.equal(wait?.action, `tick \`Plan digest: ${now}\` under Before the start; the train's edits cannot show a box ticked again`);
  const named = { id: 'UCE_6', at: LATER, body: trainBody({ touches: '`train/a.mjs`, `train/b.mjs`', digest: now }) };
  const given = await tick([named, folded, R2, R1, R0], '2026-12-09T14:11:00Z');
  assert.equal(given.rows.get('go_edit'), 'UCE_6');
  assert.equal(verdict(given.rows).ok, true, verdict(given.rows).text);
  assert.equal(given.rows.get('go_folded'), 'none', 'said none once it was something else');
});

// protects: R2S1, the re-tick advice coming back once a later plan edit hides the folded revision behind the read window
test('[2303-03cba8] the edits said unable to show a re-tick stay so for the grant in force, after a later plan edit leaves the read window', async () => {
  const { tick } = await moved();
  const folded = { ...R, id: 'UCE_3', at: UNTICK, updated: RETICK };
  const P = { id: 'UCE_9', at: '2026-12-09T14:10:00Z', by: 'conductor', body: trainBody({ touches: '`train/a.mjs`, `train/d.mjs`' }) };
  await tick([folded, R2, R1, R0], '2026-12-09T13:57:00Z');
  await tick([P, folded, R2, R1, R0], '2026-12-09T14:11:00Z');
  await tick([P, folded, R2, R1, R0], '2026-12-09T14:45:00Z');
  const later = await tick([P, folded, R2, R1, R0], '2026-12-09T15:00:00Z');
  assert.equal(later.rows.get('go_edit'), 'UCE_1');
  assert.match(String(later.rows.get('go_folded')), /edit UCE_3 of 2026-12-09T13:56:06Z was written again/);
  assert.doesNotMatch(verdict(later.rows).text, /untick/);
});

// protects: a grant rewritten, or renewed on a newer time alone, when its own history entry changes under the same id
test('a grant whose own edit changes under the same id is kept, unless the edit now names a digest it never approved', async () => {
  const { tick, after } = await moved();
  const grant = after.rows.get('go_grant:UCE_1');
  const plain = { ...R1, at: RETICK, body: R.body };
  const kept = await tick([plain, R2, R0], '2026-12-09T13:57:00Z');
  assert.equal(kept.rows.get('go_edit'), 'UCE_1');
  assert.equal(kept.rows.get('go_grant:UCE_1'), grant);
  assert.equal(kept.rows.get('go_folded'), "the go's edit UCE_1 now reads 2026-12-09T13:56:09Z");
  assert.doesNotMatch(verdict(kept.rows).text, /untick/);
  const now = digestOf(coveredOf(kept.rows));
  const renewed = { ...R1, at: LATER, body: trainBody({ touches: '`train/a.mjs`, `train/b.mjs`', digest: now }) };
  const fresh = await tick([renewed, R2, R0], '2026-12-09T14:11:00Z');
  assert.equal(fresh.rows.get('go_edit'), `UCE_1@${LATER}`);
  assert.match(String(fresh.rows.get(`go_grant:UCE_1@${LATER}`)), new RegExp(`^digest ${now} at ${LATER} by owner$`));
  assert.equal(fresh.rows.get('go_grant:UCE_1'), grant, 'the first grant never rewritten');
  assert.equal(verdict(fresh.rows).ok, true, verdict(fresh.rows).text);
  const steady = await tick([renewed, R2, R0], '2026-12-09T14:20:00Z');
  assert.deepEqual(steady.written.filter((i) => i.startsWith('go_')), [], 'the renewed grant is known on the next tick');
});

// protects: R1C2, a rewrite GitHub shows only in updatedAt hiding a digest the owner named since
test('a grant whose own edit is written again with its edit time kept is renewed by a new digest, at the rewrite\'s time', async () => {
  const now = digestOf(coveredOf((await moved()).after.rows));
  const tick = station();
  const first = await tick([R1, R0], '2026-12-09T13:45:00Z');
  const grant = first.rows.get('go_grant:UCE_1');
  const renewed = { ...R1, updated: LATER, body: trainBody({ touches: '`train/a.mjs`, `train/b.mjs`', digest: now }) };
  const fresh = await tick([renewed, R0], '2026-12-09T14:11:00Z');
  assert.equal(fresh.rows.get('go_edit'), `UCE_1@${LATER}`);
  assert.equal(verdict(fresh.rows).ok, true, verdict(fresh.rows).text);
  assert.equal(fresh.rows.get('go_grant:UCE_1'), grant, 'the first grant never rewritten');
  const other = station();
  await other([R1, R0], '2026-12-09T13:45:00Z');
  const kept = await other([{ ...R1, updated: LATER, body: R.body }, R0], '2026-12-09T14:11:00Z');
  assert.equal(kept.rows.get('go_edit'), 'UCE_1');
  assert.equal(kept.rows.get('go_folded'), `the go's edit UCE_1 now reads ${LATER}`);
  assert.doesNotMatch(verdict(kept.rows).text, /untick/);
});

// protects: the shared reader losing Authority's own approving edit when the go's boxes are re-ticked out of order
test("the shared reader still finds Authority's own approving edit, and the go's re-tick, with GitHub's order shuffled", () => {
  const A0 = { id: 'UCE_0', at: T0, body: trainBody({ ticked: false }) };
  const A1 = { id: 'UCE_1', at: GO, body: trainBody() };
  const A2 = { id: 'UCE_2', at: MOVED, body: trainBody({ authority: true }) };
  const A3 = { id: 'UCE_3', at: UNTICK, body: trainBody({ authority: true, ticked: false }) };
  const A4 = { id: 'UCE_4', at: RETICK, body: trainBody({ authority: true }) };
  const { gh } = github([A3, A4, A2, A1, A0]);
  assert.equal(authorityEdit(TRAIN, { gh }).edit?.id, 'UCE_2');
  assert.equal(goEdit(TRAIN, { gh: github([A3, A4, A2, A1, A0]).gh }).edit?.id, 'UCE_4');
});
