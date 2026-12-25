import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { closeOutSteps, closeOutTrain, ingestSteps, journalBlock, openSteps, readCloseOuts, readJournal, stepMark, stepSeven, unansweredOf } from '../../train/render.mjs';
import { findStep, manualStep, nextAddedId } from '../../train/manual-step.mjs';
import { labelOf, manualOf, trainFacts, unrecordedLineNote, versionWarning } from '../../quality/project-fields.mjs';
import { bodyReaders } from '../../lib/body-readers.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const ROOT = productRoot();
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const NOW = '2026-10-15T18:00:00.000Z';

const C931 = [
  '- [x] **6. The train report on the train issue:** done.',
  "- [x] **7. The owner's steps between trains, listed (the boxes below are his)** (a train never changes machine-wide settings):",
  '  - [ ] **The installed watchdog** (#893): its new wording is not live until the copy is updated. From a checkout:',
  '    ```bash',
  '    install -D -m 755 rational-trains/train/watchdog.sh ~/.local/lib/rt-train/watchdog.sh',
  '  - [ ] this line is inside the fence and is not a box',
  '    ```',
  '    Check: `watchdog.sh --dry-run`. Undo: the same two lines from the previous release.',
  '  - [ ] **The installed dispatcher**, if its copy is not run from a checkout of `origin/main`.',
  '  - [ ] **Looker Studio, the "Reviewers" page** (#896): the daily series.',
  '  - [ ] **The Gemini discount** (#896): say from which day the 50% holds.',
  '  - [ ] **`rational-trains/cloud-reviewer/deploy.sh gemini`** (#896): the Gemini job keeps its last image.',
  '- [x] **8. The retrospective, last**: posted.',
  '',
  '**Decisions waiting for the owner**',
  '- [ ] a decision, which is not a step of step 7',
].join('\n');

const C887 = [
  "- [ ] **7. The owner's steps between trains**: every machine-wide change the train",
  '  built and could not make itself (a train never changes machine-wide',
  '  settings), one box each, with the exact commands and how to undo them. The',
  '  watchdog timer of #615 is the model. None? Say so here.',
  '- [ ] **8. The retrospective, last** (#662)',
].join('\n');

const C789 = [
  '## Summary',
  "- **7. The owner's steps between trains:** no machine-wide change was built that needs installing.",
  '- [ ] **3. Migrations**',
  '  - [ ] not a step of 7: it is under step 3',
  "- [x] **7. The owner's steps between trains**: every machine-wide change the train",
  '  built. None? Say so here.',
  '- [x] **8. The retrospective, last**',
].join('\n');

test('stepSeven: the nested boxes, through the five hazards', () => {
  const s = stepSeven(C931);
  assert.equal(s.found, true);
  assert.equal(s.parentTicked, true, 'the parent was ticked at hand-over');
  assert.deepEqual(s.boxes.map((b) => [b.ticked, b.title]), [
    [false, 'The installed watchdog (#893): its new wording is not live until the copy is updated'],
    [false, 'The installed dispatcher, if its copy is not run from a checkout of origin/main'],
    [false, 'Looker Studio, the "Reviewers" page (#896): the daily series'],
    [false, 'The Gemini discount (#896): say from which day the 50% holds'],
    [false, 'rational-trains/cloud-reviewer/deploy.sh gemini (#896): the Gemini job keeps its last image'],
  ]);
  assert.equal(s.answered, true);
  const late = stepSeven(C789);
  assert.equal(late.found, true);
  assert.equal(late.parentTicked, true, 'the line with a box, not the summary bullet');
  assert.deepEqual(late.boxes, [], 'a box under step 3 is not step 7');
  assert.equal(late.answered, true, 'a ticked parent with no box is answered in prose: no step');
  const never = stepSeven(C887);
  assert.deepEqual([never.found, never.parentTicked, never.boxes.length, never.answered], [true, false, 0, false]);
  assert.deepEqual(stepSeven('## 1. Codex\n- [x] **1. Codex**').found, false, 'a close-out from before the structure');
  assert.deepEqual(stepSeven(null).found, false);
  assert.equal(stepSeven("<!--\n- [ ] **7. The owner's steps\n  - [ ] x\n-->").found, false);
});

test("the close-out template: step 7's answer is always a box", () => {
  const text = read('.github/ISSUE_TEMPLATE/train-close-out.md');
  const s = stepSeven(text);
  assert.equal(s.found, true);
  assert.deepEqual(s.boxes.map((b) => [b.title, b.none, b.ticked]), [['none, nothing machine-wide', true, false]]);
  assert.equal(s.answered, false, 'filed as it stands, step 7 is not answered');
  assert.equal(stepSeven(text.replace('  - [ ] none, nothing machine-wide', '  - [x] none, nothing machine-wide')).answered, true);
  assert.match(text, /manual-step\.mjs --train <train issue> --sync/);
  assert.deepEqual(ingestSteps({ train: 1, closeOut: 2, body: text, steps: [], now: NOW }).rows.manual_steps, [], 'the none box is never a step');
});

// protects: step 7 ticks once every journal step under it is done or dropped, and never on none (#524)
test("ingestSteps: step 7's own box follows its steps; closeOutSteps reads every numbered box", () => {
  const filed = ingestSteps({ train: 848, closeOut: 887, body: C887.replace('None? Say so here.', 'None? Say so here.\n  - [ ] Grant it the role'), steps: [], now: NOW });
  assert.match(filed.body, /^- \[ \] \*\*7\./m, 'a step still open');
  const done = filed.steps.map((s) => ({ ...s, status: 'done' }));
  const all = ingestSteps({ train: 848, closeOut: 887, body: filed.body, steps: [...done, { ...done[0], stepId: '848:m1', issue: 848, ordinal: 1, status: 'dropped', why: 'moot' }], now: NOW });
  assert.match(all.body, /^- \[x\] \*\*7\. The owner's steps between trains\*\*/m);
  assert.match(all.body, /^- \[ \] \*\*8\./m, 'no other box');
  assert.equal(ingestSteps({ train: 848, closeOut: 887, body: C887, steps: [], now: NOW }).body, C887, 'no step and no answer: left as it was');
  const template = read('.github/ISSUE_TEMPLATE/train-close-out.md');
  assert.equal(ingestSteps({ train: 1, closeOut: 2, body: template, steps: [], now: NOW }).body, template, 'the none box unticked: left as it was');
  assert.match(ingestSteps({ train: 1, closeOut: 2, body: template.replace('  - [ ] none, nothing machine-wide', '  - [x] none, nothing machine-wide'), steps: [], now: NOW }).body, /^- \[x\] \*\*7\./m, 'the none box ticked: answered');
  const ids = closeOutSteps(read('.github/ISSUE_TEMPLATE/train-close-out.md')).map((s) => (s.done ? `${s.id}✓` : s.id));
  assert.deepEqual(ids, ['0', '0b', '0c', '1', '1b', '1c', '2', '2b', '2c', '3', '4', '5', '6', '7', '8']);
  assert.deepEqual(closeOutSteps('- [ ] **3. Migrations:** not needed: none\n```\n- [ ] **4. fenced**\n```\n<!-- - [ ] **5. hidden** -->'), [{ id: '3', done: true }]);
});

test('readCloseOuts: one search, matched by number, closed ones too', () => {
  const calls = [];
  const list = [
    { number: 931, title: 'Close-out: train #700 (v0.5.15.0)', body: 'a' },
    { number: 99, title: 'Close-out: train #70 (v0.1.70)', body: 'b' },
    { number: 1003, title: 'Close-out: train #972 (v0.5.17.1)', body: 'c' },
    { number: 5, title: 'Not a close-out: train #700', body: 'd' },
  ];
  const gh = (args) => (calls.push(args), JSON.stringify(list));
  const all = readCloseOuts({ gh, repo: 'o/r' });
  assert.deepEqual([...all].map(([t, c]) => [t, c.number]), [[700, 931], [70, 99], [972, 1003]]);
  assert.equal(calls.length, 1, 'one request for every train');
  assert.ok(calls[0].includes('all'), '--state all: a closed close-out is read the same');
  assert.deepEqual([...readCloseOuts({ train: 70, gh, repo: 'o/r' })].map(([t, c]) => [t, c.number]), [[70, 99]]);
  assert.ok(calls[1].includes('"Close-out: train #70" in:title'), 'the per-train path searches its own title');
  assert.deepEqual([closeOutTrain('Close-out: train #700 (v0.5.15.0)'), closeOutTrain('Close-out: train #70'), closeOutTrain('Train #700')], [700, 70, null]);
});

const row = (step, status, over = {}) => ({ stepId: step, train: 700, status, issue: 931, ordinal: Number(step.split('.').pop()), title: `step ${step}`, why: null, blocks: null, owner: 'Owner', ts: null, recordedAt: NOW, source: 'ingest', ...over });

test('ingestSteps: the close-out filed becomes rows, and step 7 is rendered from them', () => {
  const first = ingestSteps({ train: 700, closeOut: 931, body: C931, steps: [], now: NOW });
  assert.equal(first.added, 5);
  assert.deepEqual(first.rows.manual_steps.map((r) => [r.step_id, r.status, r.issue, r.ordinal, r.event_id, r.train_issue]), [1, 2, 3, 4, 5].map((k) => [`931:7.${k}`, 'open', 931, k, `931:7.${k}:open`, 700]));
  assert.deepEqual(first.rows.train_events, []);
  const lines = first.body.split('\n');
  assert.ok(lines[2].endsWith(stepMark('931:7.1')) && lines[2].startsWith('  - [ ] **The installed watchdog**'), lines[2]);
  assert.equal(lines[5], '  - [ ] this line is inside the fence and is not a box', 'the fence is left as it was');
  const kindLess = first.body.split('\n').filter((l) => !l.includes('<!-- tail-check -->'));
  assert.deepEqual(kindLess.filter((l, i) => C931.split('\n')[i] !== l).length, 5, 'only the five box lines change');
  assert.equal(first.body.split('\n').length - kindLess.length, 5, "#959: each step's kind line, none of the five an allowed kind");
  const again = ingestSteps({ train: 700, closeOut: 931, body: first.body, steps: first.steps, now: NOW });
  assert.deepEqual([again.added, again.ticked, again.rows.manual_steps.length, again.body === first.body], [0, 0, 0, true]);
  const retry = ingestSteps({ train: 700, closeOut: 931, body: C931, steps: first.steps, now: NOW });
  assert.deepEqual([retry.added, retry.rows.manual_steps.length, retry.body], [0, 0, first.body]);
  const tickedMeanwhile = ingestSteps({ train: 700, closeOut: 931, body: C931.replace('  - [ ] **The Gemini', '  - [x] **The Gemini'), steps: first.steps, now: NOW });
  assert.deepEqual(tickedMeanwhile.rows.manual_steps.map((r) => [r.step_id, r.status]), [['931:7.4', 'done']]);
  const crlf = ingestSteps({ train: 700, closeOut: 931, body: C931.replace(/\n/g, '\r\n'), steps: [], now: NOW });
  assert.ok(crlf.body.split('\n').slice(0, -1).every((l) => l.endsWith('\r')), 'every line keeps its \\r');
  assert.equal(ingestSteps({ train: 700, closeOut: 931, body: crlf.body, steps: crlf.steps, now: NOW }).body, crlf.body);
  const ticked = ingestSteps({ train: 700, closeOut: 931, body: C931.replace('  - [ ] **The Gemini', '  - [x] **The Gemini'), steps: [], now: NOW });
  assert.equal(ticked.rows.manual_steps.find((r) => r.step_id === '931:7.4').status, 'done');
});

test('ingestSteps: a tick is an event, ingested once; after it the row decides', () => {
  const filed = ingestSteps({ train: 700, closeOut: 931, body: C931, steps: [], now: NOW });
  const tickedBody = filed.body.replace('  - [ ] **The installed dispatcher**', '  - [x] **The installed dispatcher**');
  const tick = ingestSteps({ train: 700, closeOut: 931, body: tickedBody, steps: filed.steps, now: NOW });
  assert.equal(tick.ticked, 1);
  assert.deepEqual(tick.rows.manual_steps.map((r) => [r.step_id, r.status, r.event_id, r.why]), [['931:7.2', 'done', '931:7.2:done', 'ticked on the close-out']]);
  assert.deepEqual(tick.rows.train_events.map((r) => [r.event_id, r.stage, r.train_issue]), [['700:box_ticked:931:7.2', 'box_ticked', 700]]);
  assert.equal(tick.body, tickedBody.replace(/(<!-- step 931:7\.2 -->)\n {4}❌[^\n]*/, '$1'), 'the box already says what the row now says; done, its kind line goes (#1135)');
  const once = ingestSteps({ train: 700, closeOut: 931, body: tick.body, steps: tick.steps, now: NOW });
  assert.deepEqual([once.ticked, once.rows.manual_steps.length, once.rows.train_events.length], [0, 0, 0]);
  const undone = ingestSteps({ train: 700, closeOut: 931, body: tickedBody.replace('  - [x] **The installed dispatcher**', '  - [ ] **The installed dispatcher**'), steps: tick.steps, now: NOW });
  assert.equal(undone.rows.manual_steps.length, 0);
  assert.match(undone.body, /^ {2}- \[x\] \*\*The installed dispatcher\*\*.*<!-- step 931:7\.2 -->$/m);
  const dropped = tick.steps.map((s) => (s.stepId === '931:7.3' ? { ...s, status: 'dropped', why: 'Owner' } : s));
  const shown = ingestSteps({ train: 700, closeOut: 931, body: tick.body, steps: dropped, now: NOW });
  assert.match(shown.body, /^ {2}- \[x\] \*\*Looker Studio, the "Reviewers" page\*\* \(#896\): the daily series\. \(dropped: Owner\) <!-- step 931:7\.3 -->$/m);
  assert.equal(ingestSteps({ train: 700, closeOut: 931, body: shown.body, steps: dropped, now: NOW }).body, shown.body, 'the reason once');
});

test("ingestSteps: another train's step marker is not taken", () => {
  const body = C931.replace('  - [ ] **The installed dispatcher**, if its copy is not run from a checkout of `origin/main`.', `  - [ ] **The installed dispatcher** ${stepMark('1060:7.2')}`).replace('  - [ ] **The Gemini discount** (#896): say from which day the 50% holds.', `  - [ ] **The Gemini discount** ${stepMark('700:m1')}`);
  const own = { ...row('700:m1', 'open'), issue: 700, ordinal: 1, title: 'The Gemini discount' };
  const r = ingestSteps({ train: 700, closeOut: 931, body, steps: [own], now: NOW });
  const ids = r.rows.manual_steps.map((x) => x.step_id);
  assert.ok(!ids.includes('1060:7.2'), `no row under the foreign id: ${ids.join(', ')}`);
  assert.deepEqual(ids, ['931:7.1', '931:7.2', '931:7.3', '931:7.4'], 'the foreign box takes a number of its own; the own marker is kept');
  assert.equal(r.rows.manual_steps.find((x) => x.step_id === '931:7.2').title, 'The installed dispatcher');
  assert.ok(!r.body.includes('1060:7.2'), 'the foreign marker is rendered over');
  assert.match(r.body, /^ {2}- \[ \] \*\*The installed dispatcher\*\* <!-- step 931:7\.2 -->$/m);
  assert.match(r.body, /^ {2}- \[ \] \*\*The Gemini discount\*\* <!-- step 700:m1 -->$/m);
  const again = ingestSteps({ train: 700, closeOut: 931, body: r.body, steps: r.steps, now: NOW });
  assert.deepEqual([again.rows.manual_steps.length, again.body === r.body], [0, true]);
});

test('ingestSteps: the journal\'s other steps are rendered in, a new box takes the next number', () => {
  const filed = ingestSteps({ train: 700, closeOut: 931, body: C931, steps: [], now: NOW });
  const added = { ...row('700:m1', 'open'), issue: 700, ordinal: 1, title: 'Re-install the watchdog' };
  const r = ingestSteps({ train: 700, closeOut: 931, body: filed.body, steps: [...filed.steps, added], now: NOW });
  const lines = r.body.split('\n');
  const at = lines.indexOf(`  - [ ] Re-install the watchdog ${stepMark('700:m1')}`);
  assert.ok(at > 0, r.body);
  assert.match(lines[at + 1], /^- \[x\] \*\*8\./, 'right before step 8');
  assert.equal(r.rows.manual_steps.length, 0, 'rendering writes no row');
  const more = r.body.replace(lines[at], `${lines[at]}\n  - [ ] A step added by hand`);
  const next = ingestSteps({ train: 700, closeOut: 931, body: more, steps: [...filed.steps, added], now: NOW });
  assert.deepEqual(next.rows.manual_steps.map((x) => [x.step_id, x.status, x.title]), [['931:7.6', 'open', 'A step added by hand']]);
});

test('manualOf: rule 5 from the rows, and no mark before the train arrives', () => {
  const base = { body: '**Manual:** after the release, Owner installs it', cars: [], migrations: [], functions: [] };
  const steps = [row('931:7.1', 'open'), row('931:7.2', 'done'), row('931:7.3', 'open'), row('931:7.4', 'dropped', { why: 'Owner' }), row('931:7.5', 'open')];
  const open = manualOf({ ...base, steps, recorded: true, state: 'arrived' });
  assert.equal(open.manual, true);
  assert.deepEqual(open.open.map((o) => o.what), ['931:7.1 "step 931:7.1"', '931:7.3 "step 931:7.3"', '931:7.5 "step 931:7.5"']);
  assert.ok(!open.open.some((o) => o.rule === 'line'), "a recorded train's Manual line is prose");
  assert.deepEqual(openSteps(steps), ['close-out #931: 3 of 5 steps open (7.1 "step 931:7.1", 7.3 "step 931:7.3", 7.5 "step 931:7.5")']);
  const done = steps.map((s) => (s.status === 'open' ? { ...s, status: 'done' } : s));
  assert.equal(manualOf({ ...base, steps: done, recorded: true, state: 'arrived' }).manual, false);
  assert.equal(manualOf({ ...base, steps: [], recorded: true, state: 'arrived' }).manual, false, 'none recorded: no step, and the mark clears');
  const blind = manualOf({ ...base, steps: null, recorded: false, state: 'arrived' });
  assert.deepEqual([blind.manual, blind.unread], [null, ['the journal']]);
  assert.equal(manualOf({ ...base, steps: [], recorded: false }).manual, true);
  assert.equal(manualOf({ ...base, body: '**Manual:** done: all of it', steps: [] }).manual, false);
  for (const state of ['draft', 'ready', 'running']) {
    const r = manualOf({ ...base, cars: [{ number: 1, title: 'x (manual)', open: true }], steps, recorded: true, state });
    assert.deepEqual([r.manual, r.withheld, r.open.length], [false, state, 4], state);
  }
  assert.equal(manualOf({ ...base, steps, recorded: true, state: 'closed' }).manual, true);
});

const J940 = { trains: new Map([[940, { train: 940, state: 'running', stateAt: NOW, kind: 'cart', shortName: 'One Journal', version: '0.5.18' }]]), steps: new Map() };

test('trainFacts: the row for a recorded train, the lines for any other', () => {
  const issue = { title: 'Autopilot train: 🛒 One Journal', body: '**Kind:** standard\n**Short name:** Something Else\n**Version:** 0.9.9. x\n**State:** draft', cars: [] };
  const facts = trainFacts({ train: 940, issue, journal: J940 });
  assert.deepEqual(facts, { recorded: true, journalRead: true, from: 'journal', state: 'running', version: '0.5.18', kind: 'cart', shortName: 'One Journal' });
  assert.deepEqual(labelOf({ train: 940, issue, started: '2026-10-15', versions: [], registry: '', facts }), { label: '🛒 · 2026-10-15 · One Journal · v0.5.18 ·', relabel: true });
  const legacy = trainFacts({ train: 931, issue, journal: J940 });
  assert.deepEqual([legacy.recorded, legacy.from, legacy.state, legacy.version, legacy.kind, legacy.shortName], [false, 'issue', 'draft', '0.9.9', 'standard', 'Something Else']);
  assert.equal(trainFacts({ train: 931, issue, journal: null }).from, 'issue (the journal unread)');
  assert.deepEqual(labelOf({ train: 931, issue, started: '2026-10-15', versions: [], registry: '' }), labelOf({ train: 931, issue, started: '2026-10-15', versions: [], registry: '', facts: legacy }), 'the same label as before #947');
  const noVersion = trainFacts({ train: 940, issue, journal: { trains: new Map([[940, { ...J940.trains.get(940), version: null }]]), steps: new Map() } });
  assert.match(versionWarning({ train: 940, issue, versions: [], facts: noVersion }), /^#940: its Version line gives no version/);
  assert.equal(versionWarning({ train: 940, issue, versions: [], facts }), null);
});

test('unrecordedLineNote: steps on the line and none in the journal are said', () => {
  const issue = { body: "**Manual:** three steps, all in manual mode on Owner's word." };
  const facts = trainFacts({ train: 940, issue, journal: J940 });
  assert.match(unrecordedLineNote({ train: 940, issue, facts, steps: [] }), /^#940: its Manual line names steps .*manual-step\.mjs --train 940 --add/);
  assert.equal(unrecordedLineNote({ train: 940, issue, facts, steps: [row('940:m1', 'open')] }), null);
  assert.equal(unrecordedLineNote({ train: 940, issue: { body: '**Manual:** none' }, facts, steps: [] }), null);
  assert.equal(unrecordedLineNote({ train: 931, issue, facts: trainFacts({ train: 931, issue, journal: J940 }), steps: [] }), null, 'an unrecorded train: rule 1 reads its line');
  assert.equal(unrecordedLineNote({ train: 940, issue, facts, steps: null }), null, 'the journal unread: nothing to compare');
});

test('unansweredOf: a step 7 that says nothing is a !! line', () => {
  assert.match(unansweredOf({ train: 848, closeOut: 887, body: C887 }), /^#848: close-out #887's step 7 was never answered/);
  assert.equal(unansweredOf({ train: 700, closeOut: 931, body: C931 }), null);
  assert.equal(unansweredOf({ train: 780, closeOut: 789, body: C789 }), null);
  assert.equal(unansweredOf({ train: 848, closeOut: 887, body: C887, steps: [row('848:m1', 'open')] }), null);
  assert.equal(unansweredOf({ train: 343, closeOut: 514, body: 'no structure' }), null);
});

test('readJournal: two queries, checked rows', async () => {
  const sqls = [];
  const queryImpl = async (sql) => {
    sqls.push(sql);
    if (sql.includes('trains_latest')) return [{ train_issue: '940', state: 'running', state_at: '1.792071163067E9', kind: 'cart', short_name: 'One Journal', version: '0.5.18' }, { train_issue: '941', state: 'running' }, { train_issue: '700' }, { pr: '1' }];
    return [{ step_id: '940:m1', train_issue: '940', status: 'open', issue: '940', ordinal: '1', title: 'x', recorded_at: '1.792071163067E9' }, { step_id: '', train_issue: '940', status: 'open' }, { step_id: '940:m2', train_issue: '940', status: 'maybe' }];
  };
  const j = await readJournal([940, 700], { token: 't', queryImpl });
  assert.equal(sqls.length, 2);
  assert.match(sqls[0], /trains_latest` WHERE train_issue IN \(700,940\)/);
  assert.deepEqual([...j.trains.keys()], [940]);
  assert.equal(j.trains.get(940).stateAt, '2026-10-15T13:32:43.067Z');
  assert.deepEqual(j.steps.get(940).map((s) => [s.stepId, s.status, s.issue, s.ordinal, s.recordedAt]), [['940:m1', 'open', 940, 1, '2026-10-15T13:32:43.067Z']]);
  await assert.rejects(readJournal([940]), /no token/);
  assert.deepEqual(await readJournal([], { queryImpl: () => assert.fail('nothing to ask') }), { trains: new Map(), steps: new Map() });
  const froms = [];
  await readJournal([940], { token: 't', from: 'write', queryImpl: async (_sql, o) => (froms.push(o.from), []) });
  assert.deepEqual(froms, ['write', 'write'], 'a caller that writes from it reads the write store (#1339)');
});

test('journalBlock: the head and the steps, from the rows', () => {
  const steps = [{ ...row('940:m1', 'open'), train: 940, issue: 940, title: 'Re-install the watchdog' }, { ...row('1060:7.1', 'dropped', { why: 'moot' }), train: 940, issue: 1060, title: 'The bucket' }];
  const block = journalBlock({ row: J940.trains.get(940), steps });
  assert.match(block, /^\*\*The journal\*\* \(#947\): \*\*running\*\* since 2026-10-15 18:00 UTC · v0\.5\.18 · cart · manual steps: 1 of 2 open$/m);
  assert.match(block, /^- ☐ Re-install the watchdog — open \(`940:m1`, the train issue #940\)$/m);
  assert.match(block, /^- ☒ The bucket — dropped: moot \(`1060:7\.1`, close-out #1060\)$/m);
  assert.ok(!/\[ \]|\[x\]/.test(block), 'no boxes');
  assert.equal(journalBlock({ row: null, steps: [] }), '');
});

test('manual-step: add, done, drop and list, rows first', async () => {
  const steps = [{ step_id: '940:m1', train_issue: '940', status: 'open', issue: '940', ordinal: '1', title: 'Re-install the watchdog' }];
  const queryImpl = async (sql) => (sql.includes('manual_steps_latest') ? steps : [{ train_issue: '940', state: 'running' }]);
  const closeOut = { number: 1060, title: 'Close-out: train #940 (v0.5.18.0)', body: "- [ ] **7. The owner's steps between trains**:\n  - [ ] none, nothing machine-wide\n- [ ] **8. The retrospective**" };
  const run = async (o, { ok = true, closeOuts = [closeOut], meanwhile = null } = {}) => {
    const written = [];
    const edits = [];
    const gh = (args, input) => {
      if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify(closeOuts);
      if (args[0] === 'issue' && args[1] === 'view') return JSON.stringify({ body: meanwhile ?? closeOuts.find((c) => String(c.number) === args[2])?.body });
      if (args[0] === 'issue' && args[1] === 'edit') return (edits.push([args[2], input]), '');
      return assert.fail(`unexpected gh ${args.join(' ')}`);
    };
    const recordImpl = async (tables) => (written.push(tables), ok ? { ok: true } : { ok: false, error: 'HTTP 403' });
    const r = await manualStep({ train: 940, gh, token: 't', queryImpl, recordImpl, now: NOW, ...o });
    return { r, written, edits };
  };
  const add = await run({ action: 'add', title: 'Revoke the deepseek-reviewer key', blocks: null });
  assert.equal(add.r.ok, true, add.r.lines.join('\n'));
  assert.deepEqual(add.written[0].manual_steps.map((x) => [x.step_id, x.status, x.issue, x.ordinal, x.title]), [['940:m2', 'open', 940, 2, 'Revoke the deepseek-reviewer key']]);
  assert.equal(add.edits.length, 1, 'then the close-out is rendered');
  assert.match(add.edits[0][1], /^ {2}- \[ \] Re-install the watchdog <!-- step 940:m1 -->\n {2}- \[ \] Revoke the deepseek-reviewer key <!-- step 940:m2 -->\n- \[ \] \*\*8\./m);
  assert.ok(!add.r.lines.some((l) => l.startsWith('!!')), 'no blocks: no warning');
  const held = await run({ action: 'add', title: 'Grant the SA its role', blocks: 'next train' });
  assert.equal(held.written[0].manual_steps[0].blocks, 'next train');
  assert.ok(held.r.lines.some((l) => /^!! the journal's `blocks` holds no train: .*sub-issue of #940 with `\*\*Blocks:\*\* next train` on its own line/.test(l)), held.r.lines.join('\n'));
  const done = await run({ action: 'done', step: 'm1' });
  assert.deepEqual(done.written[0].manual_steps.map((x) => [x.step_id, x.status]), [['940:m1', 'done']]);
  assert.match(done.edits[0][1], /- \[x\] Re-install the watchdog <!-- step 940:m1 -->/);
  const drop = await run({ action: 'drop', step: '940:m1' });
  assert.equal(drop.r.ok, false, 'a drop says why');
  assert.deepEqual([drop.written.length, drop.edits.length], [0, 0]);
  const failed = await run({ action: 'done', step: 'm1' }, { ok: false });
  assert.equal(failed.r.ok, false);
  assert.equal(failed.edits.length, 0, 'nothing rendered when the row was not written');
  const list = await run({ action: 'list' });
  assert.deepEqual([list.r.ok, list.written.length, list.edits.length], [true, 0, 0]);
  assert.ok(list.r.lines.some((l) => l.includes('`940:m1` | open')), list.r.lines.join('\n'));
  const raced = await run({ action: 'done', step: 'm1' }, { meanwhile: `${closeOut.body}\n  - [x] ticked meanwhile` });
  assert.equal(raced.r.ok, true, raced.r.lines.join('\n'));
  assert.deepEqual([raced.written.length, raced.edits.length], [1, 0]);
  assert.ok(raced.r.lines.includes('!! close-out #1060 changed while it was rendered (a tick from the phone?): not written over, the next run renders it'), raced.r.lines.join('\n'));
  const none = await run({ action: 'add', title: 'x' }, { closeOuts: [] });
  assert.ok(none.r.lines.some((l) => /no close-out yet/.test(l)));
  const steps2 = [{ stepId: '1060:7.1' }, { stepId: '940:m1' }, { stepId: '1061:7.1' }];
  assert.equal(findStep(steps2, 'm1').stepId, '940:m1');
  assert.equal(findStep(steps2, '7.1'), null, 'two match: none chosen');
  assert.equal(findStep(steps2, '1060:7.1').stepId, '1060:7.1');
  assert.deepEqual(nextAddedId([{ stepId: '940:m1' }, { stepId: '940:m3' }], 940), { id: '940:m2', ordinal: 2 });
});

// Every file that reads an issue body, with why it may: no tool parses a markdown body for STATE.
const ALLOWED = {
  [`${systemPrefix()}ci/flag-context.mjs`]: "the owner's ticked Flags lines in the train's go (#685): an approval he writes, read where it is written, by a cloud run that cannot query the journal.",
  [`${systemPrefix()}cloud-reviewer/known-issue.mjs`]: 'the open P3 issues, to find a finding already filed: its own words from an earlier run, read back to stay idempotent, not a state. And the mark it wrote on a list, read back before a release closes an issue a car carries (#2333).',
  [`${systemPrefix()}lib/issue-guard.mjs`]: "an outside person's issue printed for an agent, each stranger's part fenced as untrusted (#954): it parses nothing and decides nothing, it only shows the words as data.",
  [`${systemPrefix()}quality/history.mjs`]: 'the known issues counted for the scorecard and the Quality history issue it renders itself: issue counts and its own copy, not a train state.',
  [`${systemPrefix()}quality/journal-check.mjs`]: "the reconciliation: a State line that drifted from its row is exactly the gap it exists to name, so it reads the rendered copy beside the row.",
  [`${systemPrefix()}quality/project-fields.mjs`]: 'the legacy reader: a train the journal never saw (every train before #940; no backfill) is read from its lines, as before, and the plan table orders the cars; a recorded train is read from its row (trainFacts).',
  [`${systemPrefix()}quality/sync.mjs`]: "a car's settings and its train's (developer effort, review effort) as the planner wrote them in the issue: configuration typed by a person, read where it is typed.",
  [`${systemPrefix()}train/ambulance.mjs`]: "the Ambulance's collect: retrospectives and decisions gathered into a list for the owner to decide on: prose read for a person, never a state. And the open issues side-audit.mjs reads (#122): the paths their prose names, listed for a person, never a state.",
  [`${systemPrefix()}train/dispatch.mjs`]: "the dispatcher decides whether to start a train from its State line (the row rendered by signal.mjs): the gate and the dispatcher never read the journal to decide (#940's inversion). And the plan check at a start (#1070): the Baseline, Version and touches the planner typed, read as input for a warning that decides nothing, handed to plan-check.mjs as data (#990 hands it a document instead). And the make-up lint (#1422, makeUpOf): the same plan, the head lines and each car's own lines, read once and handed to plan-lint.mjs as data, so the one gate that refuses a train's `ready` reads the planner's input where the dispatcher already reads it, and adds no reader of its own.",
  [`${systemPrefix()}train/head-lines.mjs`]: "the head-line readers themselves, where the signal's and the settings' readers live (#989): one file, so the surface is one place. And the go section's chat line (#2302): the owner's word a session writes in the edit that ticks the go, read back from that edit's revision.",
  [`${systemPrefix()}train/release-queue.mjs`]: "the plan table's touches (#615): the planner's input, read where it is written. And the owner's **Allowed red:** lines (#2155), each a check he lets through a release into main: an approval he writes, read where it is written, at the merge. And the **Conductor model:** line (#2593), for the co-author of the queue's own commit.",
  [`${systemPrefix()}train/render.mjs`]: "the edge: the close-out's step 7 is where the owner ticks from a phone, ingested once into rows and rendered back; nothing reads a box twice.",
  [`${systemPrefix()}train/settings.mjs`]: "a car's and a train's settings as the planner wrote them (#989): configuration typed by a person, read where it is typed.",
  [`${systemPrefix()}train/signal.mjs`]: "the signal decides from the State line, kind and version (the row rendered in the same act) and from the go boxes: it never reads the journal to decide (#940). And readInputs (#1858): the go boxes, the Weekly window and the Blocks lines, read by these same readers over the bodies the signal reads and handed to train/ingest.mjs as values, which writes them as train_inputs rows and parses nothing, so the rows say what the signal read and the surface stays one file until #1152's R1 moves the deciders onto the rows.",
  [`${systemPrefix()}train/train-release.mjs`]: "the release's What's new (prose by nature), the fragments' order (the plan table) and its Kind and Version as the planner wrote them at the release.",
  [`${systemPrefix()}train/watch/train-bar.mjs`]: "the owner's watch window: it shows a train's go and its close-out's steps as they stand on the issue, and decides nothing.",
  [`${systemPrefix()}train/watch/train-closeout.mjs`]: "the owner's watch window: the close-out's top-level steps, where he ticks them, as a strip of dots and (readCloseOut, #1857) as step states for the brief's bar, displayed, deciding nothing.",
};

// The count at the start, by this same measure, and the most it may be now.
const BEFORE_947 = 18;
const CEILING = 17; // #954: the issue guard reads a body to fence it, never to decide

test('the parse surface: every body reader argued for, and the count falls', () => {
  const found = bodyReaders(ROOT);
  const unargued = [...found.keys()].filter((f) => !ALLOWED[f]);
  assert.deepEqual(unargued, [], `a new body reader: argue for it in ALLOWED, or read the journal instead (${unargued.map((f) => `${f}: ${found.get(f).join(', ')}`).join('; ')})`);
  const stale = Object.keys(ALLOWED).filter((f) => !found.has(f));
  assert.deepEqual(stale, [], 'an entry whose file no longer reads a body: delete it, and lower the ceiling');
  for (const [file, why] of Object.entries(ALLOWED)) assert.ok(why.length >= 60, `${file}: an argument, not a mute`);
  assert.ok(found.size <= CEILING, `${found.size} files read an issue body; the ceiling is ${CEILING}`);
  assert.ok(CEILING < BEFORE_947);
  for (const file of [`${systemPrefix()}quality/train-marks.mjs`, `${systemPrefix()}quality/train-board.mjs`, `${systemPrefix()}quality/train-status.mjs`, `${systemPrefix()}train/manual-step.mjs`]) assert.ok(!found.has(file), `${file} reads the journal, not a body`);
  assert.ok(!found.has(`${systemPrefix()}train/watch/train-status-brief.mjs`), 'the brief reads snapshot.json and the close-out as step states, not a body (#1857)');
});
