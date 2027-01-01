// Imported first: the made-up names and a HOME of its own, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { REPO } from '../../lib/test-names.mjs';
import { planRoster } from '../../quality/project-fields.mjs';
import { authorityOf } from '../../train/authority.mjs';
import { chatEdit, recordGo } from '../../train/go-record.mjs';
import { withChatGo } from '../../train/head-lines.mjs';
import { ingestInputs, onceEach, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { coveredOf, digestOf, goVerdict } from '../../train/plan-digest.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';
import { carsAsked, carsSaid, COMMENTED, issueSaid } from './fixtures/issue-gh.mjs';

process.env.RT_GCP_PROJECT = 'none';

const TRAIN = 9361;
const CAR = 9362;
const OWNERS = ['ada-owner'];
const T0 = '2026-12-11T08:00:00.000Z';
const SAID = '2026-12-11T08:55:00.000Z';
const T1 = '2026-12-11T09:00:00.000Z';
const UNTICK = '2026-12-11T09:30:00.000Z';
const RETICK = '2026-12-11T10:15:00.000Z';
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet', 'codex'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });

/** @param {{ touches?: string, digest?: string }} [o] */
const plan = ({ touches = '`train/a.mjs`', digest } = {}) =>
  [
    '**Kind:** standard',
    '**Version:** 0.9.361.',
    '**State:** draft.',
    '',
    "## Before the start: the owner's go",
    '',
    '- [ ] **Authority** as below.',
    '- [ ] **Models** as below.',
    '- [ ] **Lanes: 2**, two at once.',
    ...(digest ? [`- [x] Plan digest: \`${digest}\``] : []),
    '',
    '## The train',
    '',
    '| # | car | depends on | touches |',
    '|---|---|---|---|',
    `| 1 | #${CAR}: The car | — | ${touches} |`,
  ].join('\n');

const CHAT = Object.freeze({ owner: 'ada-owner', at: SAID, words: 'Даю го, поехали!', authority: true });
/** The go recorded on the owner's word at 08:55, Authority included. @param {string} [body] */
const chatGo = (body = plan()) => withChatGo(body, CHAT);
/** @param {string} body */
const untickAll = (body) => body.replace(/- \[x\] \*\*/g, '- [ ] **');

/** @typedef {{ id: string, at: string, by: string, body: string, updated?: string }} Rev */

/** GitHub with the train's edits, newest first, the oldest its creation. @param {Rev[]} edits */
function github(edits) {
  const body = edits[0].body;
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    const repository = (/** @type {any} */ r) => JSON.stringify({ data: { repository: r } });
    if (/\bi\d+: issue\(/.test(q)) return repository({ [`i${CAR}`]: { createdAt: T0, lastEditedAt: null, body: '', userContentEdits: { nodes: [] } } });
    if (q.includes('userContentEdits')) {
      const [first, from] = [Number(/first: (\d+)/.exec(q)?.[1]), Number(/after: "(\d+)"/.exec(q)?.[1] ?? 0)];
      const nodes = edits.slice(from, from + first).map((e) => ({ id: e.id, editedAt: e.at, updatedAt: e.updated ?? e.at, editor: { login: e.by }, diff: e.body }));
      return repository({ issue: { createdAt: edits.at(-1)?.at, author: { login: 'ada-owner' }, body, userContentEdits: { pageInfo: { hasNextPage: from + first < edits.length, endCursor: String(from + first) }, nodes } } });
    }
    if (carsAsked(q)) return carsSaid([{ number: CAR, state: 'OPEN', body: '' }]);
    return restTrains({ board: [{ number: TRAIN, title: `Autopilot train: #${TRAIN}`, body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}';
  };
  return { gh: onceEach(gh), issue: { body, roster: planRoster(body), cars: [CAR], subIssues: [{ number: CAR, title: null, open: true }] } };
}

/** The station's ticks over one state folder, RT_OWNERS ada-owner; each returns the journal's rows so far. */
function station() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatgo-2361-'));
  const configFile = path.join(dir, 'go-config.json');
  fs.writeFileSync(configFile, JSON.stringify({ from: T0, value: JSON.stringify(INHERITED) }));
  /** @type {{ input: string, value: string }[]} */
  const journal = [];
  const latest = async () => [...new Map(journal.map((r) => [r.input, r])).values()];
  return async (/** @type {Rev[]} */ edits, /** @type {string} */ at) => {
    const g = github(edits);
    const read = (/** @type {any} */ kept) => readRoad({ gh: g.gh, board: 'PVT_test', kept, go: { configFile, nowMs: Date.parse(at), recorded: latest, owners: OWNERS }, token: () => 't', closeOutsImpl: () => new Map(), trainImpl: () => /** @type {any} */ (g.issue), inheritedImpl: () => INHERITED });
    const { written } = await ingestInputs({ read, file: path.join(dir, STATE_FILE), write: async (rows) => void journal.push(...rows), latest, now: () => new Date(at) });
    return { written: written.map((v) => v.input), rows: new Map(journal.map((r) => [r.input, r.value])) };
  };
}

const CREATED = { id: 'UCE_0', at: T0, by: 'ada-owner', body: plan() };
const RECORDED = { id: 'UCE_1', at: T1, by: 'session-bot', body: chatGo() };
const verdict = (/** @type {Map<string, string>} */ rows) => goVerdict(rows, { train: TRAIN, owners: OWNERS, autopilot: 'soft' });
const at = (/** @type {string} */ iso, /** @type {number} */ minutes) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();

/** A station with the chat go of 08:55 recorded by the session's edit at 09:00. */
async function recorded() {
  const tick = station();
  const first = await tick([RECORDED, CREATED], at(T1, 1));
  assert.match(String(first.rows.get('go_grant:UCE_1')), /^digest [0-9a-f]{16} at .* by ada-owner$/);
  return { tick, rows: first.rows };
}

// protects: [2361-e952a3] a non-owner's re-tick within two hours passing as the owner's because the chat line stayed in the body
test('[2361-e952a3] a re-tick by a login outside RT_OWNERS, under a chat line an earlier edit wrote, is refused as ticked by that login', async () => {
  const { tick, rows: before } = await recorded();
  const unticked = { id: 'UCE_2', at: UNTICK, by: 'mallory', body: untickAll(RECORDED.body) };
  await tick([unticked, RECORDED, CREATED], at(UNTICK, 1));
  const retick = { id: 'UCE_3', at: RETICK, by: 'mallory', body: RECORDED.body };
  const { rows } = await tick([retick, unticked, RECORDED, CREATED], at(RETICK, 1));
  assert.equal(rows.get('go_edit'), 'UCE_3');
  assert.match(String(rows.get('go_grant:UCE_3')), /^unestablished at .* by mallory: ticked by @mallory, not one of RT_OWNERS \(ada-owner\)/);
  assert.equal(rows.get('authority_grant:UCE_3'), `at ${RETICK} by mallory`);
  assert.equal([...rows.keys()].some((k) => k.endsWith('chat:UCE_3')), false, 'no chat record for an edit that wrote no line');
  assert.match(verdict(rows).text, /ticked by @mallory/);
  assert.equal(verdict(rows).ok, false);
  assert.match(authorityOf(rows, { owners: OWNERS }).text, /^Authority was ticked by @mallory, not one of RT_OWNERS/);
  for (const k of ['go_grant:UCE_1', 'go_chat:UCE_1', 'authority_grant:UCE_1', 'authority_chat:UCE_1']) assert.equal(rows.get(k), before.get(k), `${k} as recorded`);

  const edit = { id: 'UCE_3', at: RETICK, by: 'mallory' };
  assert.equal(chatEdit({ edit, body: RECORDED.body, before: untickAll(RECORDED.body) }).by, 'mallory', 'the line the edit before held');
  assert.equal(chatEdit({ edit, body: RECORDED.body, before: null }).by, 'mallory', 'no body read before the edit');
  assert.equal(chatEdit({ edit, body: RECORDED.body }).by, 'mallory', 'no evidence given');
  assert.equal(chatEdit({ edit, body: RECORDED.body, before: plan() }, { authority: true }).by, 'ada-owner', 'the edit that wrote the line');
  const newer = `Go given in chat by ada-owner at ${at(SAID, 5)}: "later"`;
  const both = untickAll(RECORDED.body).replace(/^(Go given in chat .*)$/m, `$1\n${newer}`);
  assert.equal(chatEdit({ edit, body: RECORDED.body, before: both }, { authority: true }).by, 'mallory', 'R1C1: a newer line removed revives no older one');
});

// protects: [2361-e952a3] a same-id rewrite by a non-owner naming a new digest renewed as the owner's on the chat line it kept
test('[2361-e952a3] a non-owner rewriting the chat grant\'s own revision to a new digest is refused, the first grant and its chat record kept; an owner\'s renewal still passes', async () => {
  const moved = plan({ touches: '`train/a.mjs`, `train/b.mjs`' });
  const scratch = await station()([{ id: 'UCE_1', at: T1, by: 'ada-owner', body: chatGo(moved) }, CREATED], at(T1, 1));
  const now = digestOf(coveredOf(scratch.rows));
  const renamed = chatGo(plan({ touches: '`train/a.mjs`, `train/b.mjs`', digest: now }));
  const same = { ...RECORDED, by: 'mallory', updated: RETICK, body: renamed };
  const shifted = { ...RECORDED, by: 'mallory', at: RETICK, body: renamed };
  for (const rewrite of [same, shifted]) {
    const { tick, rows: before } = await recorded();
    const { rows } = await tick([rewrite, CREATED], at(RETICK, 1));
    const id = `UCE_1@${RETICK}`;
    assert.equal(rows.get('go_edit'), id, rewrite.updated ? 'editedAt kept, updatedAt advanced' : 'editedAt moved');
    assert.match(String(rows.get(`go_grant:${id}`)), /^unestablished at .* by mallory: ticked by @mallory, not one of RT_OWNERS/);
    assert.equal(rows.has(`go_chat:${id}`), false);
    assert.equal(verdict(rows).ok, false, verdict(rows).text);
    for (const k of ['go_grant:UCE_1', 'go_chat:UCE_1', 'go_plan:UCE_1']) assert.equal(rows.get(k), before.get(k), `${k} never rewritten`);
  }
  const { tick } = await recorded();
  const { rows } = await tick([{ ...same, by: 'ada-owner' }, CREATED], at(RETICK, 1));
  assert.equal(rows.get('go_edit'), `UCE_1@${RETICK}`);
  assert.equal(rows.get(`go_grant:UCE_1@${RETICK}`), `digest ${now} at ${RETICK} by ada-owner`);
  assert.equal(verdict(rows).ok, true, verdict(rows).text);
});

// protects: [2361-445c9e] the chat go go-record writes losing its owner, in one edit or in an untick and re-tick GitHub folded into one
test('[2361-445c9e] a chat go recorded by go-record in one edit reads as the owner\'s go, and so does one whose untick GitHub folded into it', async () => {
  /** @param {string} body */
  const record = (body) => {
    /** @type {string[]} */
    const wrote = [];
    const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input) => (args[1] === 'edit' && wrote.push(String(input)), args[1] === 'view' ? issueSaid(body) : args[1] === 'comment' ? COMMENTED : '');
    recordGo({ train: TRAIN, owner: 'ada-owner', words: CHAT.words, at: SAID, authority: true, gh, owners: OWNERS, repo: REPO });
    return /** @type {string} */ (wrote.at(-1));
  };
  const fresh = await station()([{ id: 'UCE_1', at: T1, by: 'session-bot', body: record(plan()) }, CREATED], at(T1, 1));
  assert.match(String(fresh.rows.get('go_grant:UCE_1')), /^digest [0-9a-f]{16} at .* by ada-owner$/);
  assert.match(String(fresh.rows.get('go_chat:UCE_1')), /^by ada-owner at .*, recorded by session-bot, Authority included, plan digest [0-9a-f]{16}: "/);
  assert.deepEqual(authorityOf(fresh.rows, { owners: OWNERS }), { ok: true, text: `given by @ada-owner at ${T1}` });
  assert.equal(verdict(fresh.rows).ok, true, verdict(fresh.rows).text);

  const older = withChatGo(plan(), { owner: 'ada-owner', at: T0, words: 'go', authority: false });
  const folded = { id: 'UCE_2', at: T1, updated: at(T1, 0.1), by: 'session-bot', body: record(older) };
  const again = await station()([folded, { ...CREATED, body: older }], at(T1, 1));
  assert.equal(again.rows.get('authority_edit'), 'UCE_2');
  assert.equal(again.rows.get('authority_grant:UCE_2'), `at ${T1} by ada-owner`, 'an older line replaced is a line written');
  assert.match(String(again.rows.get('authority_chat:UCE_2')), /^by ada-owner at .*, recorded by session-bot, Authority included: "/);
});
