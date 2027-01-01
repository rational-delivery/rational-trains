// Imported first: the made-up names and a HOME of its own, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { REPO } from '../../lib/test-names.mjs';
import { planRoster } from '../../quality/project-fields.mjs';
import { authorityOf } from '../../train/authority.mjs';
import { GO_ANCHOR, goLink, recordGo } from '../../train/go-record.mjs';
import { chatOf, withChatGo } from '../../train/head-lines.mjs';
import { ingestInputs, onceEach, readRoad, STATE_FILE } from '../../train/ingest.mjs';
import { manualStep } from '../../train/manual-step.mjs';
import { checkGo, goVerdict } from '../../train/plan-digest.mjs';
import { stepOf } from '../../train/render.mjs';
import { tickAt } from '../../train/setup/steps/95-proof.mjs';
import { goBoxes, signal } from '../../train/signal.mjs';
import { checkTripwire } from '../../train/tripwire.mjs';
import { pathTrips } from '../../train/tripwire-scope.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';
import { carsAsked, carsSaid, COMMENTED, issueSaid } from './fixtures/issue-gh.mjs';

process.env.RT_GCP_PROJECT = 'none';

const TRAIN = 9302;
const CAR = 9303;
const OWNERS = ['ada-owner'];
const T0 = '2026-12-10T08:00:00.000Z';
const SAID = '2026-12-10T08:55:00.000Z';
const T1 = '2026-12-10T09:00:00.000Z';
const T2 = '2026-12-10T09:30:00.000Z';
const LATE = '2026-12-10T12:00:00.000Z';
const WORDS = 'Даю го на 0.9.92, поехали!';
const INHERITED = Object.freeze({ developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet', 'codex'], runsAlone: false, reviewRounds: 2, developerModel: 'claude-opus-5-5', conductorModel: 'claude-opus-5-5' });
const BODY = [
  '**Kind:** standard',
  '**Version:** 0.9.92.',
  '**State:** draft.',
  '',
  "## Before the start: the owner's go",
  '',
  '- [ ] **Authority** as below.',
  '- [ ] **Models** as below.',
  '- [ ] **Lanes: 2**, two at once.',
  '<!-- - [ ] **Flags removed:** a commented box -->',
  '- [ ] **Ambulance after Ambulance:** yes',
  '',
  '## The train',
  '',
  '| # | car | depends on | touches |',
  '|---|---|---|---|',
  `| 1 | #${CAR}: The car | — | \`train/a.mjs\` |`,
].join('\n');

/** GitHub as recordGo reads and writes the train's issue. @param {string} body */
function issueGh(body) {
  /** @type {{ args: string[], input?: string }[]} */
  const calls = [];
  const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input) => (calls.push({ args, input }), args[1] === 'view' ? issueSaid(body) : args[1] === 'comment' ? COMMENTED : '');
  return { gh, calls, wrote: () => calls.filter((c) => c.args[1] !== 'view') };
}

/** @param {Record<string, any>} [more] */
const go = ({ body = BODY, ...more } = {}) => {
  const g = issueGh(body);
  const lines = recordGo({ train: TRAIN, owner: '@Ada-Owner', words: `${WORDS.slice(0, 9)}\n ${WORDS.slice(10)}`, at: SAID, gh: g.gh, owners: OWNERS, repo: REPO, ...more });
  return { ...g, lines, body: String(g.wrote()[0].input) };
};

/** GitHub with the train's edits, newest first. @param {{ id: string, at: string, by: string, body: string }[]} edits */
function github(edits) {
  const body = edits[0].body;
  const gh = (/** @type {string[]} */ args) => {
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    const repository = (/** @type {any} */ r) => JSON.stringify({ data: { repository: r } });
    if (/\bi\d+: issue\(/.test(q)) return repository({ [`i${CAR}`]: { createdAt: T0, lastEditedAt: null, body: '', userContentEdits: { nodes: [] } } });
    if (q.includes('userContentEdits')) {
      const [first, from] = [Number(/first: (\d+)/.exec(q)?.[1]), Number(/after: "(\d+)"/.exec(q)?.[1] ?? 0)];
      const nodes = edits.slice(from, from + first).map((e) => ({ id: e.id, editedAt: e.at, editor: { login: e.by }, diff: e.body }));
      return repository({ issue: { createdAt: edits.at(-1)?.at, author: { login: 'ada-owner' }, body, userContentEdits: { pageInfo: { hasNextPage: from + first < edits.length, endCursor: String(from + first) }, nodes } } });
    }
    if (carsAsked(q)) return carsSaid([{ number: CAR, state: 'OPEN', body: '' }]);
    return restTrains({ board: [{ number: TRAIN, title: `Autopilot train: #${TRAIN}`, body, state: 'OPEN', projectItems: { nodes: [] }, subIssues: { nodes: [] } }] })(args) ?? '{}';
  };
  return { gh: onceEach(gh), issue: { body, roster: planRoster(body), cars: [CAR], subIssues: [{ number: CAR, title: null, open: true }] } };
}

/** The station's ticks over one state folder, RT_OWNERS ada-owner; each returns the journal's rows so far. */
function station() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'go-chat-2302-'));
  const configFile = path.join(dir, 'go-config.json');
  fs.writeFileSync(configFile, JSON.stringify({ from: T0, value: JSON.stringify(INHERITED) }));
  /** @type {{ input: string, value: string }[]} */
  const journal = [];
  const latest = async () => [...new Map(journal.map((r) => [r.input, r])).values()];
  return async (/** @type {{ id: string, at: string, by: string, body: string }[]} */ edits, /** @type {string} */ at) => {
    const g = github(edits);
    const read = (/** @type {any} */ kept) => readRoad({ gh: g.gh, board: 'PVT_test', kept, go: { configFile, nowMs: Date.parse(at), recorded: latest, owners: OWNERS }, token: () => 't', closeOutsImpl: () => new Map(), trainImpl: () => /** @type {any} */ (g.issue), inheritedImpl: () => INHERITED });
    const { written } = await ingestInputs({ read, file: path.join(dir, STATE_FILE), write: async (rows) => void journal.push(...rows), latest, now: () => new Date(at) });
    return { written: written.map((v) => v.input), rows: new Map(journal.map((r) => [r.input, r.value])) };
  };
}

const UNTICKED = { id: 'UCE_0', at: T0, by: 'ada-owner', body: BODY };
/** @param {string} body */
const ready = (body) => ({ number: TRAIN, title: 'Autopilot train: Go 0.9.92', body, state: 'ready', version: '0.9.92', kind: 'standard', cars: [], shortName: 'Go' });

// protects: a chat go that names nobody, or a session's account standing in for the owner whose word it was
test('[2302-1653c5] a go given in chat and ticked by a session leaves a comment and a journal row with who, when and the words; the signal and the queue pass on the owner it names', async () => {
  const g = go({ authority: true });
  const [edit, comment] = g.wrote();
  assert.deepEqual([edit.args.slice(0, 3), comment.args.slice(0, 3)], [['issue', 'edit', String(TRAIN)], ['issue', 'comment', String(TRAIN)]]);
  assert.match(String(comment.input), new RegExp(`^Go given in chat by ada-owner at ${SAID}, Authority included: "${WORDS}"\\n\\nRecorded by a session on the owner's direct instruction .*Authority: ticked on these words`));
  assert.ok(g.lines.join('\n').includes(`${REPO}/issues/${TRAIN}#${GO_ANCHOR}`), g.lines.join('\n'));
  assert.deepEqual(goBoxes(g.body)?.map((b) => b.ticked), [true, true, true], 'every go box, Authority with --authority');
  assert.ok(g.body.includes('<!-- - [ ] **Flags removed:**') && g.body.includes('- [ ] **Ambulance after Ambulance:** yes'), 'a commented box and Ambulance after Ambulance left as they were');

  const tick = station();
  const edits = [{ id: 'UCE_1', at: T1, by: 'session-bot', body: g.body }, UNTICKED];
  const { rows } = await tick(edits, T2);
  assert.match(String(rows.get('go_grant:UCE_1')), new RegExp(`^digest [0-9a-f]{16} at ${T1} by ada-owner$`), 'the grant names the owner, not the recorder');
  assert.match(String(rows.get('go_chat:UCE_1')), new RegExp(`^by ada-owner at ${SAID}, recorded by session-bot, Authority included, plan digest [0-9a-f]{16}: "${WORDS}"$`));
  assert.equal(rows.get('authority_grant:UCE_1'), `at ${T1} by ada-owner`);
  assert.equal(rows.get('authority_chat:UCE_1'), `by ada-owner at ${SAID}, recorded by session-bot, Authority included: "${WORDS}"`);

  const G = signal({ trains: [ready(g.body)], grant: () => rows, owners: OWNERS }).conditions.find((c) => c.id === 'G');
  assert.ok(G?.ok, G?.text);
  /** @type {string[]} */
  const said = [];
  await checkGo({ train: TRAIN, refresh: () => {}, read: async () => rows, log: (l) => said.push(l), off: false, owners: OWNERS });
  assert.match(said.join('\n'), new RegExp(`== the go: given by @ada-owner at ${T1}`));
  assert.deepEqual(authorityOf(rows, { owners: OWNERS }), { ok: true, text: `given by @ada-owner at ${T1}` });
  const again = await tick(edits, LATE);
  assert.deepEqual(again.written.filter((i) => /chat|grant/.test(i)), [], 'the record is written once, with its grant');
});

// protects: Authority taken from a go whose words never handed over the merges, a stale line giving a later go, an owner's own tick changed
test("[2302-1653c5] Authority is the owner's only where the words hand over the merges; a stale line, or an owner RT_OWNERS does not list, gives no go; an owner's own tick reads as ever", async () => {
  const g = go();
  assert.equal(goBoxes(g.body)?.find((b) => b.name === 'Authority')?.ticked, false, 'no --authority: the box stays unticked');
  assert.match(String(g.wrote()[1].input), /Authority: not ticked on these words/);
  const withheld = (await station()([{ id: 'UCE_1', at: T1, by: 'session-bot', body: g.body }, UNTICKED], T2)).rows;
  assert.ok(goVerdict(withheld, { train: TRAIN, owners: OWNERS, autopilot: 'soft' }).ok);
  assert.deepEqual(authorityOf(withheld, { owners: OWNERS }), { ok: false, text: 'Authority is unticked' });

  const sneaked = g.body.replace('- [ ] **Authority**', '- [x] **Authority**');
  const rows = (await station()([{ id: 'UCE_1', at: T1, by: 'session-bot', body: sneaked }, UNTICKED], T2)).rows;
  assert.equal(rows.get('authority_grant:UCE_1'), `at ${T1} by session-bot`, 'a line without Authority leaves it to its edit');
  assert.equal(rows.has('authority_chat:UCE_1'), false);
  assert.match(authorityOf(rows, { owners: OWNERS }).text, /^Authority was ticked by @session-bot, not one of RT_OWNERS \(ada-owner\)/);

  const stale = (await station()([{ id: 'UCE_2', at: LATE, by: 'session-bot', body: g.body }, UNTICKED], LATE)).rows;
  assert.match(String(stale.get('go_grant:UCE_2')), /^unestablished at .* by session-bot: ticked by @session-bot, not one of RT_OWNERS/);
  assert.equal(stale.has('go_chat:UCE_2'), false, 'a line three hours older than its edit records nothing');

  const own = (await station()([{ id: 'UCE_3', at: T1, by: 'ada-owner', body: BODY.replace(/- \[ \] \*\*(Models|Lanes)/g, '- [x] **$1') }, UNTICKED], T2)).rows;
  assert.match(String(own.get('go_grant:UCE_3')), /^digest [0-9a-f]{16} at .* by ada-owner$/);
  assert.equal([...own.keys()].some((k) => k.includes('chat')), false, "the owner's own tick has no chat record");

  const outsider = issueGh(BODY);
  assert.throws(() => recordGo({ train: TRAIN, owner: 'mallory', words: 'go', at: SAID, gh: outsider.gh, owners: OWNERS, repo: REPO }), /^Error: @mallory is not one of RT_OWNERS \(ada-owner\)/);
  assert.throws(() => recordGo({ train: TRAIN, owner: 'ada-owner', words: '  ', at: SAID, gh: outsider.gh, owners: OWNERS, repo: REPO }), /the owner's words, quoted, are the record/);
  assert.deepEqual(outsider.calls, [], 'a refusal reads and writes nothing');
  assert.equal(withChatGo(withChatGo(BODY, { owner: 'ada-owner', at: SAID, words: 'one', authority: false }), { owner: 'ada-owner', at: T1, words: 'two', authority: false }).match(/Go given in chat/g)?.length, 1, 'a later word replaces the older line');
});

// protects: R1S1, R1C1, R1C2: a time the line cannot hold, Authority ticked under another bold, a fresh chat go that approves nothing new
test('[2302-1653c5] the chat line holds any time as ISO, the boxes are read as goBoxes reads them, and a chat go on a complete go approves the plan anew', async () => {
  const spaced = go({ at: '2026-12-10 08:55' }).body;
  assert.equal(chatOf(spaced)?.at, new Date('2026-12-10 08:55').toISOString(), 'a time with a space is written so it reads back');

  const styled = BODY.replace('- [ ] **Authority**', '- [ ] __Authority__').replace('- [ ] **Models**', '- **[ ]** Models');
  const ticked = go({ body: styled }).body;
  assert.deepEqual(goBoxes(ticked)?.map((b) => [b.name, b.ticked]), [['Authority as below', false], ['Models as below', true], ['Lanes: 2', true]], '__Authority__ stays unticked, **[ ]** is ticked');

  const done = BODY.replace(/- \[ \] \*\*(Models|Lanes)/g, '- [x] **$1');
  const g = go({ body: done });
  const [untick, retick] = g.wrote().filter((c) => c.args[1] === 'edit').map((c) => String(c.input));
  assert.deepEqual([goBoxes(untick)?.every((b) => b.name === 'Authority' || b.ticked), goBoxes(retick)?.every((b) => b.name === 'Authority' || b.ticked)], [false, true], 'one box unticked, then the go with the words');
  const edits = [
    { id: 'UCE_3', at: T2, by: 'session-bot', body: retick },
    { id: 'UCE_2', at: T2, by: 'session-bot', body: untick },
    { id: 'UCE_1', at: T0, by: 'ada-owner', body: done },
  ];
  const { rows } = await station()(edits, LATE);
  assert.equal(rows.get('go_edit'), 'UCE_3', 'the chat go is the approving edit, not the earlier go');
  assert.match(String(rows.get('go_chat:UCE_3')), /^by ada-owner at .*, recorded by session-bot, plan digest [0-9a-f]{16}: "/);
});

const ON = { RT_QUALITY_OFF: '' };
const FLOW = '.github/workflows/ci.yml';

/** A repository whose commits hold each tree in turn. @param {import('node:test').TestContext} t @param {Record<string, string>[]} trees */
function commits(t, ...trees) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tripwire-2302-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  sh('git', ['init', '-q']);
  const shas = trees.map((files) => {
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), text);
    }
    sh('git', ['add', '-A']);
    sh('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x']);
    return sh('git', ['rev-parse', 'HEAD']).trim();
  });
  return { sh, shas };
}

// protects: a tripwire cleared on a session's judgement, on a word from no owner, for content the owner never saw, or a failed record read as cleared
test("[2302-336ac7] a tripwire cleared by the owner's word in chat is recorded with who, when and the words, and nothing clears it without such a word", async (t) => {
  const r = commits(t, { 'a.txt': 'a\n' }, { [FLOW]: 'on: push\n' }, { [FLOW]: 'on: pull_request\n' });
  /** @type {Map<string, Record<string, any>>} */
  const latest = new Map();
  const write = async (/** @type {Record<string, any>[]} */ rows) => (rows.forEach((row) => latest.set(row.step_id, row)), { ok: true });
  const steps = async () => [...latest.values()].map((row) => stepOf(row, new Set([TRAIN]))).filter((s) => s != null);
  /** @type {string[]} */
  const said = [];
  const run = (/** @type {number} */ head) => checkTripwire({ car: CAR, train: TRAIN, pr: 9, base: r.shas[0], head: r.shas[head], files: [FLOW], sh: r.sh, log: (l) => said.push(l), env: ON, owners: OWNERS, kindOf: pathTrips({ prefix: '', migrations: null, extra: [] }), steps, inputs: async () => new Map(), write, now: T1, autopilot: 'soft', parser: () => null });
  const held = async (/** @type {number} */ head) => String(((await run(head).catch((e) => e)) ?? {}).message);
  const first = await held(1);
  const key = /--done 9302:m1 --key ([0-9a-f]{12}) --by <owner> --said "<their words>"/.exec(first)?.[1];
  assert.ok(key, first);
  /** @type {(string | undefined)[]} */
  const comments = [];
  const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input) => (args[1] === 'comment' ? (comments.push(input), COMMENTED) : '[]');
  const clear = (/** @type {Record<string, any>} */ chat, /** @type {Record<string, any>} */ more = {}) =>
    manualStep({ train: TRAIN, action: 'done', step: 'm1', token: 'sqlite', queryImpl: async (/** @type {string} */ sql) => (sql.includes('manual_steps_latest') ? [...latest.values()] : []), recordImpl: (x) => write(x.manual_steps ?? []), gh, now: T2, owners: OWNERS, chat: { key, owner: 'ada-owner', words: 'пропускай', at: T2, ...chat }, ...more });

  for (const [chat, why] of /** @type {[Record<string, any>, RegExp][]} */ ([[{ owner: 'mallory' }, /@mallory is not one of RT_OWNERS \(ada-owner\)/], [{ words: ' ' }, /--said: the owner's words/], [{ key: 'ffffffffffff' }, /holds trip key [0-9a-f]{12}, not ffffffffffff: what tripped changed/]])) {
    const refused = await clear(chat);
    assert.equal(refused.ok, false);
    assert.match(refused.lines.join('\n'), why);
  }
  const lost = await clear({}, { recordImpl: async () => ({ ok: false, error: 'the journal is down' }) });
  assert.match(lost.lines.join('\n'), /the step was not written \(the journal is down\)/);
  assert.deepEqual(comments, [], 'nothing said for a clearing not recorded');
  assert.match(await held(1), /Its step 9302:m1 is open/, 'a failed recording leaves the hold');

  const cleared = await clear({});
  assert.ok(cleared.ok, cleared.lines.join('\n'));
  const why = `cleared in chat by ada-owner at ${T2}: "пропускай"`;
  assert.deepEqual([latest.get('9302:m1')?.status, latest.get('9302:m1')?.why], ['done', why]);
  assert.deepEqual(comments, [`Tripwire ${key}: ${why} (step 9302:m1; recorded by a session on the owner's direct instruction in its own conversation, #2302).`]);
  await run(1);
  assert.ok(said.some((l) => l.endsWith(`cleared by its step 9302:m1 (${why})`)), said.join('\n'));

  assert.match(await held(2), /Its step 9302:m2 is open/, 'changed tripped content asks the owner again');
  assert.match((await clear({}, { step: 'm2' })).lines.join('\n'), /9302:m2 holds trip key [0-9a-f]{12}, not [0-9a-f]{12}: what tripped changed/);
});

// protects: the go asked by the bare issue, where the owner ticked a car's boxes for the train's
test("[2302-7586cb] the go is asked with a link to the train's go section, in train-groom and in rt-setup's proof", () => {
  const read = (/** @type {string} */ rel) => fs.readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
  const heading = /^## (Before the start[^\n]*)$/m.exec(read('.github/ISSUE_TEMPLATE/autopilot-train.md'))?.[1] ?? '';
  assert.equal(heading.toLowerCase().replace(/[^\w\- ]/g, '').replace(/ /g, '-'), GO_ANCHOR, "GitHub's anchor of the template's go section");
  assert.equal(goLink('o/r', 42), `https://github.com/o/r/issues/42#${GO_ANCHOR}`);
  const groom = read('skills/train-groom/SKILL.md');
  assert.equal(read('.claude/skills/train-groom/SKILL.md'), groom, 'the tracked copy says the same');
  const ask = groom.slice(groom.indexOf('## 7. Show the owner'), groom.indexOf('## 8. Acceptance'));
  assert.ok(ask.includes(`issues/<train>#${GO_ANCHOR}`) && /says in words\s+that this issue, #<train>, is the train's and not a car's/.test(ask), ask);
  const io = { settings: () => ({ get: (/** @type {string} */ k) => (/** @type {Record<string, string>} */ ({ repoOwner: 'o', repoName: 'r' }))[k] }) };
  assert.match(tickAt(/** @type {any} */ (io), 42), /in its "Before the start: the owner's go" section: https:\/\/github\.com\/o\/r\/issues\/42#before-the-start-the-owners-go \(issue 42 is the train, not its car\)/);
});
