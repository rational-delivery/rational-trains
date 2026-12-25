// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadInstructionSet } from '../../lib/instructions.mjs';

import { apply, carryOver, collect, decide, describe as describeStep, drained, itemsOf, knownIssuesTrain, knownText, lastAmbulance, madeBefore, MARK, OLD_LIST_NAME_496, oneLine, openTasks, parseList, parseRefs, planApply, renderList, RETRO_SECTIONS, retroTrains, sourceItems, spans, tickLines } from '../../train/ambulance.mjs';
import { issueTitle, itemLine } from '../known-issue.mjs';
import { FIELDS, KINDS, headOf, isRetrospective, trainOf } from '../../train/signal.mjs';
import { KIND_MARKS, flagsOf, kindOf, labelOf, trainLabel } from '../../quality/project-fields.mjs';
import { OLD_PRODUCT_LABEL } from '../../lib/product.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { notHeld, readProduct } from '../../ci/test/fixtures/product.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const URL = 'https://github.com/example-owner/example-repo/issues';
const NOW = new Date('2026-10-12T12:00:00Z');

const KI1 = itemLine(648, { bare: 'SK1', model: 'Sonnet', head: '3485123bcbfc0000', round: 1, kind: 'known', where: 'page.calendar.smoke.test.jsx:130', title: 'The comment at `page.calendar.smoke.test.jsx:130-131` says the rent window runs from "the real clock".', note: 'comment drift, P3' });
const KI2 = itemLine(650, { bare: 'SK2', model: 'Sonnet', head: 'f6d707b1106a0000', round: 1, kind: 'known', where: '(no place named)', title: '`watchlistTablesMissing` returns true for the thrown half-applied error.', note: 'reads dbCode' });
const SESSION = '- [ ] **PR #624 · session verify KI2 at dacc920c3ac3** · car 2 (#600) · a P3 · `known-issue.mjs --id SK1 --id R1SK1` in one call adds two lines: `appendItems` dedups against the issue body, not within the batch.';
const BODY_901 = ['<!-- known-issues train=900 -->', 'The known issues of train #900: what its reviewers found below P2.', '', '## Items', '', KI1, KI2, SESSION, '- [x] **PR #640 · Sonnet SK9 at aaaaaaaaaaaa** · round 1 / 3 · a "Known issues" line · ` x `: `` done `` ', '- [ ] **A line by hand**, with a point under it:', '  - its detail, @andy', ''].join('\n');
const COMMENT_901 = ['## From car 3, #498 (PR #540)', '', '- [ ] `stripTags` decodes only `&nbsp;`.', '- [ ] `stripTags` decodes only `&nbsp;`.', '', '```markdown', '- [ ] a box inside a fence is no item', '```', '<!-- - [ ] nor one inside a comment -->'].join('\n');
const COMMENT_902 = ['## Car 2 (#155): known issues, P3', '', '**Data, before the hidden columns come back.**', '- capital-gains rate 0 with a condition', '- caps: midpoints between two variants', '', '**Code**', '- Edit Account shows no facts'].join('\n');
const NOTE_902 = 'Item 1 is fixed by PR #623 (v0.1.238.0).';
const BODY_903 = ['Known issues from train #898 (P3: recorded, not fixed inline, per #529).', '', "## 1. An older PR's board run overwrites its car's fields", '', '- **Seen:** 2026-10-07, in the board backfill.', '', '## 2. The car summary can miss the cost row', '', '## Text policy', '', '- [x] Closed universe: tooling only.', '- [x] Neutrality: no holdings content.'].join('\n');
const BODY_904 = ['**From:** the mobile sweep before train #897\'s close-out.', '', '**What held, on every profile:**', '- no horizontal overflow;', '- the unfold keeps the page.', '', '## Findings (P3)', '', '- [ ] **The ⋮ "options" button on a tab is 22 × 22.** *Sure: measured.*'].join('\n');
const RETRO_900 = ['## Retrospective: train #900 (Night, 0.5.1.0)', '', 'What the train was.', '', '### Went well', '- a fact', '', '### Went badly', '- a thing', '', '### Surprises', 'None.', '', '### Carry over', '- **Process → #704 (Retro #1):** #652; hot shared files in the lane plan.', '  - the queue serializing', '- **Code debt → #702:** #683 (12 verified P2 edge cases).'].join('\n');

const KNOWN = [
  { number: 901, title: issueTitle(900), url: `${URL}/901`, createdAt: '2026-10-09T03:25:49Z', body: BODY_901, comments: [{ id: 5001, url: `${URL}/901#issuecomment-5001`, created: '2026-10-10T08:00:00Z', body: COMMENT_901, login: 'example-owner' }] },
  { number: 902, title: 'Train #899 known issues (P3): minor findings collected during the train', url: `${URL}/902`, createdAt: '2026-10-07T22:59:36Z', body: '**Train:** #899. The one known-issues issue for this train.', comments: [{ id: 5002, url: `${URL}/902#issuecomment-5002`, created: '2026-10-08T00:00:00Z', body: COMMENT_902, login: 'example-owner' }, { id: 5003, url: `${URL}/902#issuecomment-5003`, created: '2026-10-08T01:00:00Z', body: NOTE_902, login: 'example-owner' }] },
  { number: 903, title: issueTitle(898), url: `${URL}/903`, createdAt: '2026-10-07T17:31:47Z', body: BODY_903, comments: [] },
  { number: 904, title: 'Mobile sweep for train #897 (iPhone 15, Galaxy Z Fold 7): P3 findings', url: `${URL}/904`, createdAt: '2026-10-07T03:06:51Z', body: BODY_904, comments: [] },
];
const T900 = { number: 900, shortName: 'Night', version: '0.5.1', state: 'closed', kind: 'standard' };
const RETROS = [{ train: T900, comments: [{ id: 6001, url: `${URL}/900#issuecomment-6001`, created: '2026-10-11T12:00:00Z', body: RETRO_900, login: 'example-owner' }] }];
const BLOCKERS = [{ number: 950, title: 'The release queue loses a merge race', url: `${URL}/950`, createdAt: '2026-10-11T12:00:00Z', labels: ['blocks-trains', 'P1'] }];
const keysOf = (sections) => sections.flatMap((s) => s.items.map((i) => i.key));
const itemsOfFixtures = (over = {}) => itemsOf({ blockers: BLOCKERS, known: KNOWN, retros: RETROS, ...over });

test('the known-issues issues, by title', () => {
  assert.equal(knownIssuesTrain(issueTitle(707)), 707, "known-issue.mjs's own title");
  assert.equal(knownIssuesTrain('Known issues from train #616 (P3)'), 616);
  assert.equal(knownIssuesTrain('Train #485 known issues (P3): minor findings collected during the train'), 485);
  assert.equal(knownIssuesTrain('Mobile sweep for train #588 (iPhone 15, Galaxy Z Fold 7): P3 findings'), 588);
  for (const other of ['Valuables launch: known issues (P3)', 'Reviewers report P1 and P2 only; minor findings become known issues', 'Autopilot train: Train Ops 0.5.2 (#704, #705)', 'Mobile sweep for train #588: P2 findings']) assert.equal(knownIssuesTrain(other), null, other);
});

function skeleton(text) {
  const block = text.match(/^( *)```markdown\n([\s\S]*?)\n\1```$/m);
  assert.ok(block, 'the close-out template carries a ```markdown skeleton');
  return block[2].split('\n').map((l) => l.slice(block[1].length));
}

test("#662's contract: collect reads the Carry over the close-out's skeleton writes", () => {
  const lines = skeleton(read('.github/ISSUE_TEMPLATE/train-close-out.md'));
  assert.ok(isRetrospective(lines.join('\n')));
  assert.deepEqual(lines.filter((l) => l.startsWith('### ')).map((l) => l.slice(4)), RETRO_SECTIONS);
  assert.deepEqual(carryOver(lines.join('\n')), { items: [{ first: '<what the Ambulance train picks up, with the issue it lives in>', text: '<what the Ambulance train picks up, with the issue it lives in>' }], missing: false });

  const items = carryOver(RETRO_900).items;
  assert.equal(items.length, 2);
  assert.equal(items[0].text, '**Process → #704 (Retro #1):** #652; hot shared files in the lane plan.; the queue serializing', 'a sub-point folds into its bullet');
  assert.equal(carryOver('## Retrospective\n\n### Carry over (for the stabilization train, #661)\n- **#625:** 51 verified P3s.').items.length, 1);
  assert.deepEqual(carryOver('## Retrospective: train #1 (x, 0.5.1.0)\n\n### Carry over\nNone.').items, []);
  assert.deepEqual(carryOver('## Retrospective: train #1 (x, 0.5.1.0)\n\n### Carry over\n- None.').items, []);
  assert.deepEqual(carryOver('## Retrospective: train #1\n\n### Went well\n- x'), { items: [], missing: true });
  assert.equal(carryOver('A car landed.\n## Retrospective'), null, 'only a first line opens a retrospective');
});

test('the items of a known-issues issue: boxes, and a source that lists them another way', () => {
  const body = openTasks(BODY_901);
  assert.equal(body.length, 4, 'the ticked line is done');
  assert.equal(body[3].text, '**A line by hand**, with a point under it:; its detail, @andy');
  assert.deepEqual(openTasks(COMMENT_901).map((t) => t.line), [2, 3], 'no box in a fence or a comment');

  assert.deepEqual(sourceItems(COMMENT_902).map(({ line, whole }) => ({ line, whole })), [{ line: 0, whole: true }]);
  assert.match(sourceItems(COMMENT_902)[0].text, /^Car 2 \(#155\): known issues, P3 \(3 bullets with no box of their own: decided as one\)$/);
  assert.match(sourceItems(BODY_903)[0].text, /\(2 numbered sections with no box of their own: decided as one\)$/, '#573: its §8 boxes are ticked, its sections still open');
  assert.deepEqual(sourceItems(NOTE_902), [], 'a status note is no item');
  assert.deepEqual(sourceItems(BODY_904).map((t) => t.first), ['**The ⋮ "options" button on a tab is 22 × 22.** *Sure: measured.*'], "a sweep's context bullets are no items beside its boxes");
  assert.deepEqual(sourceItems('**What held:**\n- no overflow\n\n- [x] the one finding'), [], 'every box ticked: done');
  assert.deepEqual(sourceItems(`${COMMENT_902.split('\n')[0]} → dropped: fixed (Ambulance #702)\n- a bullet`), [], 'a source the Ambulance noted is decided');
});

test("a known-issue.mjs line, said in the list", () => {
  const strip = (line) => line.replace(/^- \[ \] /, '');
  assert.equal(knownText(strip(KI1)), '`page.calendar.smoke.test.jsx:130`: The comment at `page.calendar.smoke.test.jsx:130-131` says the rent window runs from "the real clock". (PR #648, Sonnet SK1)');
  assert.equal(knownText(strip(KI2)), '`watchlistTablesMissing` returns true for the thrown half-applied error. (PR #650, Sonnet SK2)', 'no place named, no place shown');
  assert.equal(knownText(strip(SESSION)), '`known-issue.mjs --id SK1 --id R1SK1` in one call adds two lines: `appendItems` dedups against the issue body, not within the batch. (PR #624, session verify KI2)');
  assert.equal(knownText('**The ⋮ button is 22 × 22.** *Sure.*'), '**The ⋮ button is 22 × 22.** *Sure.*');
});

test('one line of the list: inert, cut at a word, code spans closed', () => {
  assert.deepEqual(spans('a `b` ``c ` d`` e').map((s) => [s.code, s.text]), [[false, 'a '], [true, '`b`'], [false, ' '], [true, '``c ` d``'], [false, ' e']]);
  assert.equal(oneLine('see **[the report](https://x)** ![img](https://y) <!-- hidden --> <b>bold</b>, @andy and `@code`'), 'see the report img &lt;b>bold&lt;/b>, @\u200bandy and `@code`');
  const cut = oneLine('word '.repeat(60), 30);
  assert.ok(cut.endsWith('…') && cut.length <= 31 && !/ …$/.test(cut), cut);
  const code = oneLine(`lead \`${'x'.repeat(100)}\` tail`, 40);
  assert.equal(spans(code).filter((s) => s.code).length, 1, `the code span is closed: ${code}`);
  assert.ok(code.endsWith('…'));
});

test('the list: sections, keys, boxes and reference links; parts under the limit', () => {
  const { sections, warnings } = itemsOfFixtures();
  assert.deepEqual(sections.map((s) => s.id), ['B', 'K901', 'K902', 'K903', 'K904', 'R900']);
  assert.deepEqual(warnings, []);
  const keys = keysOf(sections);
  assert.equal(keys[0], 'B950');
  assert.deepEqual(keysOf(itemsOfFixtures().sections), keys, 'the keys are stable');
  const k901 = sections[1].items.map((i) => i.key);
  assert.equal(k901.length, 6);
  assert.equal(k901[5], `${k901[4]}-2`, 'a second line saying the same');
  assert.equal(sections[2].items.length, 1, "#902: one whole comment; its note is no item");
  assert.equal(sections[5].items.length, 2);

  const [body, ...more] = renderList({ train: 960, sections, warnings, now: NOW });
  assert.equal(more.length, 0);
  assert.ok(body.startsWith(`${MARK}\n### 🚑💉 The owner's decision list: train #960`));
  assert.match(body, /\*\*12 items\*\*, the oldest 5 days old: 1 `blocks-trains` issue, 9 open items in 4 known-issues issues, 2 items carried over by 1 retrospective\./);
  assert.match(body, /none has run yet, so everything open is here/);
  assert.match(body, /^- `B950` · #950 · 1 d · The release queue loses a merge race\n {2}- \[ \] fix:\n {2}- \[ \] drop:\n {2}- \[ \] backlog\n {2}- \[ \] keep red:$/m);
  assert.match(body, /^- `K901` · every item below with no box of its own ticked/m);
  assert.doesNotMatch(body, /^- `B` /m, 'the blocks-trains are decided one by one');
  assert.match(body, /^- `K901-[0-9a-f]{6}` · \[#901 \(comment\)\]\[c5001\] · 2 d · `stripTags`/m);
  assert.match(body, /^\[c5001\]: https:\/\/github\.com\/example-owner\/example-repo\/issues\/901#issuecomment-5001$/m);
  assert.match(body, /^- `R900-[0-9a-f]{6}` · \[retrospective\]\[c6001\] · 1 d · Process → #704/m);
  assert.doesNotMatch(body, /@andy/, 'no mention survives');
  assert.deepEqual([...parseList(body).keys()].filter((k) => k.includes('-') || k.startsWith('B')), keys);
  assert.equal(parseRefs(body).get('c6001'), `${URL}/900#issuecomment-6001`);

  const big = Array.from({ length: 600 }, (_, i) => `- [ ] item ${i}: ${'a long finding that says a lot about a file '.repeat(3)}`).join('\n');
  const many = itemsOf({ known: [{ ...KNOWN[0], body: big, comments: KNOWN[0].comments }] }).sections;
  const parts = renderList({ train: 960, sections: many, now: NOW });
  assert.ok(parts.length >= 2, `${parts.length} parts`);
  parts.forEach((p, i) => {
    assert.ok(p.length < 65_536, `part ${i + 1}: ${p.length}`);
    assert.ok(p.startsWith(i ? `<!-- ambulance-decisions:${i + 1} -->` : MARK));
    if (i) assert.match(p, new RegExp(`part ${i + 1} of ${parts.length}\\n\\n#### #901: .*\\(continued\\)`));
  });
  assert.equal(parseList(parts).size, 600 + 2 + 1, "every item, the comment's two, and the section");
  const last = parts.at(-1);
  assert.match(last, /^\[c5001\]: /m, 'a reference link is defined in the part that uses it');
});

test('a re-run keeps every tick, reason, group and applied mark', () => {
  const { sections } = itemsOfFixtures();
  const first = renderList({ train: 960, sections, now: NOW })[0];
  const [a, b] = sections[1].items;
  const ticked = first
    .replace(new RegExp(`(- \`${a.key}\` [^\\n]*\\n {2}- \\[) (\\] fix:)`), '$1x$2 tooling')
    .replace(new RegExp(`(- \`${b.key}\` [^\\n]*\\n {2}- \\[ \\] fix:\\n {2}- \\[) (\\] drop:)`), '$1x$2 covered by #710')
    .replace(/(- `R900` [^\n]*\n {2}- \[ \] fix:\n {2}- \[ \] drop:\n {2}- \[) (\] backlog)/, '$1x$2')
    .replace(/(- `B950` · [^\n]*)/, '$1 · **applied:** a car of #960');
  const entries = parseList(ticked);
  assert.deepEqual(decide(a, entries), { kind: 'fix', text: 'tooling', from: 'item' });
  assert.deepEqual(decide(a, parseList([ticked, ticked])), { kind: 'fix', text: 'tooling', from: 'item' }, 'a stale part repeating an entry is read once: no conflict');
  assert.deepEqual(decide(b, entries), { kind: 'drop', text: 'covered by #710', from: 'item' });
  assert.deepEqual(decide(sections[5].items[0], entries), { kind: 'backlog', text: '', from: 'section' });
  assert.equal(entries.get('B950').applied, 'a car of #960');

  const again = renderList({ train: 960, sections, entries, refs: parseRefs(ticked), now: new Date('2026-10-13T12:00:00Z') })[0];
  const back = parseList(again);
  for (const key of [a.key, b.key, 'R900', 'B950']) assert.deepEqual(back.get(key).boxes, entries.get(key).boxes, key);
  assert.equal(back.get('B950').applied, 'a car of #960');

  const gone = itemsOfFixtures({ blockers: [], known: [{ ...KNOWN[0], body: BODY_901.replace(b.first, `${b.first} (edited)`) }, ...KNOWN.slice(1)] }).sections;
  const after = renderList({ train: 960, sections: gone, entries, refs: parseRefs(ticked), now: NOW })[0];
  assert.match(after, /#### Applied earlier, and closed at their source since\n\n- `B950` · #950 · .* · \*\*applied:\*\* a car of #960\n {2}- \[ \] fix:/);
  assert.match(after, new RegExp(`1 decided item has left the list since it was last collected: closed at the source, or reworded \\(\`${b.key}\`\\)`));
});

test('a backlog group: the items whose backlog names one group share one backlog issue, named after it', () => {
  const { sections } = itemsOfFixtures();
  const [k1, k2, k3] = sections[1].items;
  const box = (ticked, text = '') => ({ ticked, text });
  const entry = (key, boxes) => [key, { key, line: '', applied: null, boxes: Object.entries(boxes).map(([name, b]) => ({ box: name, ...b })) }];
  const entries = new Map([entry('B950', { 'keep red': box(true, 'waits for the provider') }), entry(k1.key, { backlog: box(true, 'Status') }), entry(k2.key, { backlog: box(true, 'status') }), entry(k3.key, { backlog: box(true) })]);
  assert.deepEqual(decide(k1, entries), { kind: 'backlog', text: 'Status', from: 'item' });
  const plan = planApply({ train: 960, sections, entries });
  assert.deepEqual(plan.steps.filter((s) => s.action === 'backlog').map((s) => [s.name, s.items.map((i) => i.key)]), [
    ['Status', [k1.key, k2.key]],
    ['', [k3.key]],
  ]);
  assert.match(describeStep(plan.steps.find((s) => s.name === 'Status'), 960), new RegExp(`^backlog: a P3 issue "Status" for ${k1.key}, ${k2.key}, in no train`));
});

test('the plan: groups, sections, reasons, conflicts, and the blocks-trains first', () => {
  const { sections } = itemsOfFixtures();
  const [k1, k2, k3, k4, k5] = sections[1].items;
  const box = (ticked, text = '') => ({ ticked, text });
  const entry = (key, boxes, applied = null) => [key, { key, line: '', applied, boxes: Object.entries(boxes).map(([name, b]) => ({ box: name, ...b })) }];
  const base = [
    entry('B950', { 'keep red': box(true, 'waits for the provider') }),
    entry(k1.key, { fix: box(true, 'Tooling') }),
    entry(k2.key, { fix: box(true, 'tooling') }),
    entry(k3.key, { drop: box(true) }),
    entry(k4.key, { fix: box(true), drop: box(true, 'x') }),
    entry(k5.key, { fix: box(true) }),
    entry('K903-x', {}),
    entry('R900', { backlog: box(true) }),
    entry(sections[3].items[0].key, { backlog: box(true) }),
  ];
  const plan = planApply({ train: 960, sections, entries: new Map(base) });
  assert.deepEqual(plan.refusals, []);
  assert.deepEqual(plan.steps.map((s) => [s.action, s.name ?? s.text ?? '', (s.items ?? [s.item]).map((i) => i.key)]), [
    ['blocker-keep-red', 'waits for the provider', ['B950']],
    ['car', 'Tooling', [k1.key, k2.key]],
    ['car', '', [k5.key]],
    ['backlog', '', [sections[3].items[0].key]],
    ['backlog', "the carry-over of #900's retrospective", sections[5].items.map((i) => i.key)],
  ]);
  assert.deepEqual(plan.left.filter((l) => l.why !== 'undecided').map((l) => [l.item.key, l.why]), [
    [k3.key, '"drop" needs a reason after "drop:"'],
    [k4.key, 'fix and drop are all ticked'],
  ]);
  assert.equal(describeStep(plan.steps[1], 960), `fix: a car "Tooling" for ${k1.key}, ${k2.key}: a sub-issue of #960, P3, Todo`);

  assert.match(planApply({ train: 960, sections, entries: new Map(base.slice(1)) }).refusals[0], /#950 is a `blocks-trains` issue that is not on the list yet/);
  assert.match(planApply({ train: 960, sections, entries: new Map([entry('B950', { 'keep red': box(true) }), ...base.slice(1)]) }).refusals[0], /#950 \(`blocks-trains`\) is not decided: "keep red" needs a reason/);
  assert.match(planApply({ train: 960, sections, entries: new Map([entry('B950', {}), ...base.slice(1)]) }).refusals[0], /#950 \(`blocks-trains`\) is undecided/);
  assert.equal(decide(k1, new Map([entry(k1.key, { 'keep red': box(true, 'x') })])).kind, 'undecided');

  const resumed = planApply({ train: 960, sections, entries: new Map([...base, entry(k1.key, { fix: box(true, 'Tooling') }, 'car #990'), entry(k3.key, { drop: box(true, 'not worth it') }, 'dropped')]) });
  assert.deepEqual(resumed.steps.filter((s) => s.action === 'tick').map((s) => [s.item.key, s.note]), [
    [k1.key, '→ car #990 (Ambulance #960)'],
    [k3.key, '→ dropped: not worth it (Ambulance #960)'],
  ]);
  assert.deepEqual(drained(KNOWN, plan.steps), [903], "#903's one item goes to the backlog");
});

test('ticking a line off: the right line, its note, and then it is no longer open', () => {
  const [, , , , d1, d2] = itemsOfFixtures().sections[1].items;
  const t = (i, note) => ({ key: i.key, first: i.first, line: i.source.line, note });
  const { text, done } = tickLines(COMMENT_901, [t(d1, '→ car #990 (Ambulance #960)'), t(d2, '→ car #990 (Ambulance #960)')]);
  assert.deepEqual(done, [d1.key, d2.key]);
  assert.equal(text.split('\n')[2], '- [x] `stripTags` decodes only `&nbsp;`. → car #990 (Ambulance #960)');
  assert.equal(text.split('\n')[3], '- [x] `stripTags` decodes only `&nbsp;`. → car #990 (Ambulance #960)');
  assert.deepEqual(openTasks(text), []);
  const moved = tickLines(`a new first line\r\n${COMMENT_901.replace(/\n/g, '\r\n')}`, [t(d1, '→ dropped: x (Ambulance #960)')]);
  assert.match(moved.text.split('\r\n')[3], /^- \[x\] `stripTags`.* → dropped: x \(Ambulance #960\)$/);
  const [sweep] = itemsOfFixtures().sections[4].items;
  assert.equal(tickLines(BODY_904.replace('22 × 22', '24 × 24'), [t(sweep, 'n')]).done.length, 0, 'an edited line is not touched');
  const [whole] = itemsOfFixtures().sections[2].items;
  const noted = tickLines(COMMENT_902, [{ key: whole.key, first: whole.first, line: 0, note: '→ backlog #991 (Ambulance #960)' }]);
  assert.equal(noted.text.split('\n')[0], '## Car 2 (#155): known issues, P3 → backlog #991 (Ambulance #960)');
  assert.deepEqual(sourceItems(noted.text), []);
});

// protects: none yet is everything; with one, its retrospective and those after it, never a draft or a ready train
test('since the last Ambulance', () => {
  const t = (number, version, state, kind = 'standard') => ({ number, version, state, kind });
  const trains = [t(616, '0.5.0', 'closed'), t(504, '0.5.1', 'closed'), t(707, '0.5.2', 'running'), t(708, '0.5.3', 'ready', 'cart'), t(702, '0.5.8', 'draft', 'ambulance')];
  assert.equal(lastAmbulance(trains, 702), null);
  assert.deepEqual(retroTrains(trains, 702, null).map((x) => x.number), [616, 504, 707]);
  const later = [...trains.slice(0, 4), t(702, '0.5.8', 'arrived', 'ambulance'), t(701, '0.5.7', 'closed'), t(803, '0.5.9', 'closed'), t(804, '0.5.10', 'ready', 'ambulance')];
  assert.equal(lastAmbulance(later, 804).number, 702);
  assert.deepEqual(retroTrains(later, 804, lastAmbulance(later, 804)).map((x) => x.number).sort(), [701, 702, 803]);
});

const board = (values) => Object.entries(values).map(([key, value]) => ({ name: value, field: { id: FIELDS[key], name: key } }));
const BODY_960 = ['**Kind:** ambulance (🚑💉)', '**Short name:** Ambulance #9', '**Version:** 0.5.2', '**State:** draft', '', "## Before the start: Owner's go", '- [ ] **The decision list is decided and applied**'].join('\n');

function world({ blockers = BLOCKERS } = {}) {
  const issues = new Map();
  const add = (n, title, body, { comments = [], createdAt = '2026-10-09T00:00:00Z', labels = [], fields = null } = {}) => issues.set(n, { number: n, title, body, state: 'OPEN', createdAt, labels, comments: comments.map((c) => ({ login: 'example-owner', ...c })), fields, subs: [] });
  add(960, 'Autopilot train: 🚑💉 Ambulance #9 0.5.2', BODY_960, { fields: { 'Train state': 'draft', Status: 'Todo', Version: '0.5.2' } });
  add(900, 'Autopilot train: Night 0.5.1', '**Short name:** Night\n**Version:** 0.5.1', { fields: { 'Train state': 'closed', Status: 'Done', Version: '0.5.1' }, comments: [{ id: 6001, created: '2026-10-11T12:00:00Z', body: RETRO_900 }, { id: 6002, created: '2026-10-11T13:00:00Z', body: 'A car landed.' }] });
  for (const k of KNOWN) add(k.number, k.title, k.body, { createdAt: k.createdAt, comments: k.comments.map(({ id, created, body }) => ({ id, created, body })) });
  add(905, 'Valuables launch: known issues (P3)', '- [ ] not an Ambulance item');
  for (const b of blockers) add(b.number, b.title, 'It stops the line.', { createdAt: b.createdAt, labels: b.labels });
  const calls = [];
  const writes = [];
  let next = 990;
  let nextComment = 9000;
  const url = (n) => `${URL}/${n}`;
  const node = (i) => ({ number: i.number, title: i.title, state: i.state, body: i.body, projectItems: { nodes: i.fields ? [{ id: `item-${i.number}`, project: { number: 2 }, fieldValues: { nodes: board(i.fields) } }] : [] }, subIssues: { nodes: i.subs.map((n) => ({ number: n, state: issues.get(n)?.state ?? 'OPEN' })) } });
  const comment = (id) => [...issues.values()].flatMap((i) => i.comments.map((c) => [i, c])).find(([, c]) => c.id === Number(id));
  const gh = (args, input) => {
    calls.push(args);
    const a = args.join(' ');
    const write = (what) => writes.push(what);
    if (a === 'api user --jq .login') return 'example-owner';
    // #2216: readAll over REST.
    const rest = restTrains({ board: [...issues.values()].filter((i) => i.fields).map(node), issues: [...issues.values()].map(node), blockers: blockers.map((b) => ({ number: b.number })) })(args);
    if (rest != null) return rest;
    if (args[0] === 'api' && args[1] === 'graphql') {
      const q = args.find((x) => x.startsWith('query='));
      const one = q.match(/issue\(number: (\d+)\) \{ (?:number title state body|projectItems\(first: 10\))/);
      if (one) return JSON.stringify({ data: { repository: { issue: node(issues.get(Number(one[1]))) } } });
      if (q.startsWith('query=query($owner')) return JSON.stringify({ data: { repository: { issue: { url: url(Number(args.at(-1).slice(2))), projectItems: { nodes: [] } } } } });
      if (q.startsWith('query=mutation')) return write(['board', q.match(/singleSelectOptionId: "([^"]+)"/)?.[1]]), '{}';
      throw new Error(`unexpected query: ${q.slice(0, 80)}`);
    }
    if (args[0] === 'issue' && args[1] === 'list') {
      const open = [...issues.values()].filter((i) => i.state === 'OPEN' && (!a.includes('--label blocks-trains') || i.labels.includes('blocks-trains')));
      return JSON.stringify(open.map((i) => ({ number: i.number, title: i.title, url: url(i.number), createdAt: i.createdAt, labels: i.labels.map((name) => ({ name })) })));
    }
    let m;
    if ((m = a.match(/^api --paginate repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments\?per_page=100 --jq /))) return issues.get(Number(m[1])).comments.map((c) => JSON.stringify({ id: c.id, url: `${url(Number(m[1]))}#issuecomment-${c.id}`, created: c.created, body: c.body, login: c.login })).join('\n');
    if ((m = a.match(/^api repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+) --jq \{body\}$/))) return JSON.stringify({ body: comment(m[1])[1].body });
    if ((m = a.match(/^api repos\/[^/]+\/[^/]+\/issues\/(\d+) --jq \{body\}$/))) return JSON.stringify({ body: issues.get(Number(m[1])).body });
    if ((m = a.match(/^api repos\/[^/]+\/[^/]+\/issues\/(\d+) --jq \.id$/))) return String(100_000 + Number(m[1]));
    if ((m = a.match(/^api -X PATCH repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+) --input -$/))) return write(['edit comment', Number(m[1])]), (comment(m[1])[1].body = JSON.parse(input).body), '{}';
    if ((m = a.match(/^api -X PATCH repos\/[^/]+\/[^/]+\/issues\/(\d+) --input -$/))) return write(['edit body', Number(m[1])]), (issues.get(Number(m[1])).body = JSON.parse(input).body), '{}';
    if ((m = a.match(/^api -X POST repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments --input -$/))) {
      const id = nextComment++;
      issues.get(Number(m[1])).comments.push({ id, created: NOW.toISOString(), body: JSON.parse(input).body, login: 'example-owner' });
      return write(['comment', Number(m[1])]), JSON.stringify({ id });
    }
    if ((m = a.match(/^api -X DELETE repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/))) {
      const [i] = comment(m[1]);
      i.comments = i.comments.filter((c) => c.id !== Number(m[1]));
      return write(['delete comment', Number(m[1])]), '';
    }
    if ((m = a.match(/^api -X POST repos\/[^/]+\/[^/]+\/issues\/(\d+)\/sub_issues -F sub_issue_id=(\d+) -F replace_parent=true$/))) return write(['sub-issue', Number(m[1]), Number(m[2]) - 100_000]), issues.get(Number(m[1])).subs.push(Number(m[2]) - 100_000), '{}';
    if (a === 'issue view 960 --repo example-owner/example-repo --json milestone') return JSON.stringify({ milestone: { title: 'Phase 5' } });
    if (args[0] === 'issue' && args[1] === 'create') {
      const n = next++;
      const title = args[args.indexOf('--title') + 1];
      add(n, title, input, { labels: ['P3'] });
      write(['create', n, title, args[args.indexOf('--label') + 1], args[args.indexOf('--milestone') + 1], input]);
      return url(n);
    }
    if (a === 'project view 2 --owner example-owner --format json --jq .id') return 'PVT_x';
    if (a.startsWith('project field-list 2 ')) return JSON.stringify({ fields: [{ id: 'FS', name: 'Status', options: [{ id: 'todo', name: 'Todo' }] }] });
    if (a.startsWith('project item-add 2 ')) return 'ITEM_new';
    if (args[0] === 'issue' && ['close', 'edit', 'comment'].includes(args[1])) {
      const n = Number(args[2]);
      if (args[1] === 'close') issues.get(n).state = 'CLOSED';
      if (args[1] === 'edit') issues.get(n).labels = [...issues.get(n).labels.filter((l) => !args[args.indexOf('--remove-label') + 1].split(',').includes(l)), 'P3'];
      return write([args[1], n, args.includes('--reason') ? args[args.indexOf('--reason') + 1] : null, args.includes('--comment') ? args[args.indexOf('--comment') + 1] : input]), '';
    }
    throw new Error(`unexpected gh ${a.slice(0, 120)}`);
  };
  return { gh, issues, calls, writes };
}

function tick(w, decisions) {
  const list = w.issues.get(960).comments.find((c) => c.body.startsWith(MARK));
  for (const [key, box, words = ''] of decisions) {
    const at = list.body.indexOf(`- \`${key}\` · `);
    assert.ok(at >= 0, key);
    const from = list.body.indexOf(`  - [ ] ${box}`, at);
    list.body = `${list.body.slice(0, from)}  - [x] ${box}${box === 'backlog' ? '' : ':'}${words ? ` ${words}` : ''}${list.body.slice(list.body.indexOf('\n', from))}`;
  }
}

test('collect --post: one comment on the train, edited in place', () => {
  const w = world();
  const dry = collect(960, { gh: w.gh, now: NOW });
  assert.equal(dry.bodies.length, 1);
  assert.deepEqual(w.writes, [], 'without --post it writes nothing');
  assert.deepEqual(collect(960, { post: true, gh: w.gh, now: NOW }).written, ['part 1 posted']);
  assert.deepEqual(collect(960, { post: true, gh: w.gh, now: new Date('2026-10-12T13:00:00Z') }).written, ['part 1 unchanged']);
  tick(w, [['B950', 'keep red', 'the provider fixes it on Monday']]);
  assert.deepEqual(collect(960, { post: true, gh: w.gh, now: new Date('2026-10-13T12:00:00Z') }).written, ['part 1 edited'], 'the ages moved');
  assert.match(w.issues.get(960).comments.find((c) => c.body.startsWith(MARK)).body, /- \[x\] keep red: the provider fixes it on Monday/, 'the tick is kept');
  assert.equal(w.issues.get(960).comments.filter((c) => c.body.startsWith(MARK)).length, 1);
  assert.throws(() => collect(900, { gh: w.gh, now: NOW }), /#900 is no Ambulance: its \*\*Kind:\*\* line says nothing/);
});

test('apply: refused, dry, done, and done only once', () => {
  const w = world();
  collect(960, { post: true, gh: w.gh, now: NOW });
  const { sections } = itemsOfFixtures();
  const [k1, k2, k3] = sections[1].items;
  const [whole] = sections[2].items;
  const [numbered] = sections[3].items;
  const opts = { gh: w.gh, now: NOW, pace: 0, sleep: () => {} };

  const refused = apply(960, opts);
  assert.match(refused.refused[0], /#950 \(`blocks-trains`\) is undecided/);
  assert.equal(w.writes.filter((x) => x[0] !== 'comment').length, 0, 'nothing written but the list');

  tick(w, [['B950', 'backlog'], [k1.key, 'fix', 'Tooling'], [k2.key, 'fix', 'tooling'], [k3.key, 'drop', 'covered by #710'], ['R900', 'fix'], [whole.key, 'backlog'], [numbered.key, 'drop', 'fixed by PR #623']]);
  const before = w.writes.length;
  const dry = apply(960, { ...opts, dryRun: true });
  assert.equal(w.writes.length, before, 'a dry run writes nothing');
  assert.deepEqual(dry.refused, []);
  assert.ok(dry.done.some((d) => d === `fix: a car "Tooling" for ${k1.key}, ${k2.key}: a sub-issue of #960, P3, Todo`), dry.done.join('\n'));
  assert.deepEqual(dry.closed, [902, 903], 'each has one item, and it is decided');

  const r = apply(960, opts);
  assert.deepEqual(r.failed, []);
  const creates = w.writes.filter((x) => x[0] === 'create');
  assert.deepEqual(creates.map(([, n, title, label, milestone]) => [n, title, label, milestone]), [
    [990, 'Tooling (Ambulance #960)', 'P3', 'Phase 5'],
    [991, 'Car 2 (#155): known issues, P3 (3 bullets with no box of their own: decided as one)', 'P3', 'Phase 5'],
    [992, "the carry-over of #900's retrospective (Ambulance #960)", 'P3', 'Phase 5'],
  ]);
  assert.match(creates[0][5], new RegExp(`- \`${k1.key}\` · #901: .*\\n- \`${k2.key}\` · #901: `));
  assert.match(creates[1][5], /^\*\*Back to the backlog\*\*, from the owner's decision list on the Ambulance train #960/);
  assert.match(creates[1][5], /\[#902 \(comment\)\]\(https:\/\/github\.com\/example-owner\/example-repo\/issues\/902#issuecomment-5002\)/, 'a direct link, outside the list');
  assert.deepEqual(w.writes.filter((x) => x[0] === 'sub-issue'), [['sub-issue', 960, 990], ['sub-issue', 960, 992]], 'the cars, and nothing else, are sub-issues');
  assert.deepEqual(w.writes.filter((x) => x[0] === 'edit'), [['edit', 950, null, undefined]]);
  assert.deepEqual(w.issues.get(950).labels, ['P3'], '#950 loses blocks-trains and its P1, and is a P3');
  assert.match(w.issues.get(901).body, new RegExp(`- \\[x\\] \\*\\*PR #648 · Sonnet SK1 at 3485123bcbfc\\*\\*.* → car #990 \\(Ambulance #960\\)`));
  assert.match(w.issues.get(901).body, /- \[x\] \*\*PR #624 · session verify KI2 at dacc920c3ac3\*\*.* → dropped: covered by #710 \(Ambulance #960\)/);
  assert.match(w.issues.get(902).comments[0].body.split('\n')[0], /→ backlog #991 \(Ambulance #960\)$/);
  assert.match(w.issues.get(903).body.split('\n')[0], /→ dropped: fixed by PR #623 \(Ambulance #960\)$/);
  assert.deepEqual(r.closed.sort(), [902, 903]);
  assert.equal(w.issues.get(902).state, 'CLOSED');
  assert.equal(w.issues.get(901).state, 'OPEN', '#901 still has open lines');
  const list = parseList(w.issues.get(960).comments.filter((c) => c.body.startsWith(MARK)).map((c) => c.body));
  assert.equal(list.get(k1.key).applied, 'car #990');
  assert.equal(list.get('B950').applied, 'backlog (a P3 now)');

  const writes = w.writes.length;
  const again = apply(960, opts);
  assert.deepEqual(again.failed, []);
  assert.equal(w.writes.filter((x, i) => i >= writes && x[0] !== 'edit comment').length, 0, w.writes.slice(writes).map((x) => x.join(' ')).join('\n'));
  const left = itemsOf({ known: [...w.issues.values()].filter((i) => knownIssuesTrain(i.title) && i.state === 'OPEN').map((i) => ({ ...i, url: `${URL}/${i.number}`, comments: i.comments.map((c) => ({ ...c, url: `${URL}/${i.number}#issuecomment-${c.id}` })) })) }).sections;
  assert.ok(!keysOf(left).includes(k1.key) && !keysOf(left).includes(k3.key));
  assert.ok(keysOf(left).includes(sections[1].items[3].key), 'an undecided line stays');
});

test('apply: a car whose link failed is linked by the next run, and made once', () => {
  const w = world();
  let failures = 1;
  const gh = (args, input) => {
    if (failures && args.some((a) => /\/sub_issues$/.test(a))) {
      failures -= 1;
      throw new Error('HTTP 502: Bad Gateway');
    }
    return w.gh(args, input);
  };
  const opts = { gh, now: NOW, pace: 0, sleep: () => {} };
  collect(960, { post: true, gh, now: NOW });
  const [k1] = itemsOfFixtures().sections[1].items;
  tick(w, [['B950', 'keep red', 'waits'], [k1.key, 'fix']]);

  const first = apply(960, opts);
  assert.equal(first.failed.length, 1);
  assert.match(first.failed[0], /HTTP 502/);
  const listed = () => parseList(w.issues.get(960).comments.filter((c) => c.body.startsWith(MARK)).map((c) => c.body)).get(k1.key).applied;
  assert.equal(listed(), 'car #990, not linked yet');
  assert.match(w.issues.get(901).body, /\[x\] \*\*PR #648 · Sonnet SK1 at 3485123bcbfc\*\*.* → car #990 \(Ambulance #960\)/, 'the line points at the car already');

  assert.deepEqual(planApply({ train: 960, sections: itemsOf({ known: KNOWN, blockers: [] }).sections, entries: parseList(w.issues.get(960).comments.find((c) => c.body.startsWith(MARK)).body) }).steps.filter((s) => s.action === 'resume').map((s) => describeStep(s, 960)), [`resume: car #990 for ${k1.key}: a sub-issue of #960, then on the board in Todo`]);
  const second = apply(960, opts);
  assert.deepEqual(second.failed, []);
  assert.equal(w.writes.filter((x) => x[0] === 'create').length, 1, 'one car');
  assert.deepEqual(w.writes.filter((x) => x[0] === 'sub-issue'), [['sub-issue', 960, 990]]);
  assert.equal(listed(), 'car #990');
  assert.equal(w.issues.get(901).body.match(/→ car #990/g).length, 1, 'ticked once');
});

// protects: #471 a re-run over a list written before the role wording finds what it made, so it files no duplicate
test('#471 madeBefore reads back both wordings of the decision list', () => {
  const bodies = [
    `**Back to the backlog**, from ${OLD_LIST_NAME_496} on the Ambulance train #960 (\`x\`): a P3, in no train.`,
    "**Back to the backlog**, from the owner's decision list on the Ambulance train #960 (`x`): a P3, in no train.",
    "**A car of the Ambulance train #960**, from the owner's decision list (`x`). It fixes:",
    "**Back to the backlog**, from Bob's decision list on the Ambulance train #960 (`x`): a P3.",
    "**Back to the backlog**, from the owner's decision list on the Ambulance train #9601 (`x`): a P3.",
  ];
  const gh = () => JSON.stringify(bodies.map((body, i) => ({ number: 1 + i, body })));
  assert.deepEqual(madeBefore(960, { gh }).map((m) => [m.number, m.car]), [[1, false], [2, false], [3, true]]);
});

const SIDE_TREE = ['rational-trains/train/gate.sh', 'rational-trains/train/usage.mjs', 'apps/web/src/a.jsx'];
const sideLine = (pr, bare, where, title) => itemLine(pr, { bare, model: 'Sonnet', head: '1111111111110000', round: 1, kind: 'known', where, title, note: 'read there' });
const SIDE_LINES = [sideLine(700, 'SK1', 'rational-trains/train/gate.sh:12', 'reads `train/usage.mjs` twice'), sideLine(701, 'SK2', 'rational-trains/train/usage.mjs:3', 'a car of it'), sideLine(702, 'SK3', 'apps/web/src/a.jsx:3', 'wraps'), sideLine(703, 'SK4', 'rational-trains/train/gate.sh:1', 'and `apps/web/src/a.jsx`'), sideLine(704, 'SK5', '(no place named)', 'a caption')];

function sideWorld() {
  const w = world();
  w.issues.set(906, { number: 906, title: issueTitle(905), body: ['## Items', '', ...SIDE_LINES, ''].join('\n'), state: 'OPEN', createdAt: '2026-10-09T00:00:00Z', labels: [], comments: [], fields: null, subs: [] });
  collect(960, { post: true, gh: w.gh, now: NOW });
  const keys = itemsOf({ known: [{ ...w.issues.get(906), url: `${URL}/906`, comments: [] }] }).sections[1].items.map((i) => i.key);
  tick(w, [['B950', 'keep red', 'waits'], [keys[0], 'backlog'], [keys[1], 'fix'], [keys[2], 'backlog'], [keys[3], 'backlog'], [keys[4], 'backlog']]);
  const made = () => w.calls.filter((a) => a[0] === 'issue' && a[1] === 'create').map((a) => ({ repo: a[a.indexOf('--repo') + 1], labels: a.filter((_, i) => a[i - 1] === '--label'), milestone: a.includes('--milestone'), title: a[a.indexOf('--title') + 1] }));
  return { w, keys, made };
}

test('#122 an Ambulance backlog item naming only system files is the system\'s; a car and the rest stay the product\'s', () => {
  const { w, made } = sideWorld();
  const r = apply(960, { gh: w.gh, now: NOW, pace: 0, sleep: () => {}, files: SIDE_TREE, systemRepo: null });
  assert.deepEqual(r.failed, []);
  assert.deepEqual(made().map((m) => [m.repo, m.labels.join('+')]), [
    ['example-owner/example-repo', 'P3+rational-trains'],
    ['example-owner/example-repo', `P3+${OLD_PRODUCT_LABEL}`],
    ['example-owner/example-repo', `P3+${OLD_PRODUCT_LABEL}`],
    ['example-owner/example-repo', `P3+${OLD_PRODUCT_LABEL}`],
    ['example-owner/example-repo', `P3+${OLD_PRODUCT_LABEL}`],
  ]);
  assert.match(made()[1].title, /\(Ambulance #960\)$/, 'the car, labelled as before');
});

// protects: a car filed with the product's label in the system's own repository, where the queue refuses it (integration)
test("[2253-70a169] a car is the system's at the root, the product's in a copy and beside the system", () => {
  for (const [files, label] of [[['lib/boundary.mjs', 'train/gate.sh'], 'rational-trains'], [[...SIDE_TREE, 'rational-trains.copy'], OLD_PRODUCT_LABEL], [SIDE_TREE, OLD_PRODUCT_LABEL]]) {
    const { w, made } = sideWorld();
    assert.deepEqual(apply(960, { gh: w.gh, now: NOW, pace: 0, sleep: () => {}, files, systemRepo: null }).failed, []);
    assert.deepEqual(made().filter((m) => m.title.endsWith('(Ambulance #960)')).map((m) => m.labels), [['P3', label]]);
  }
});

test('#122 a copy-holding product files the system\'s backlog item in RT_SYSTEM_REPO, its references in full, and only with it set', () => {
  const copy = [...SIDE_TREE, 'rational-trains.copy'];
  const unset = sideWorld();
  apply(960, { gh: unset.w.gh, now: NOW, pace: 0, sleep: () => {}, files: copy, systemRepo: null });
  assert.deepEqual([...new Set(unset.made().map((m) => `${m.repo} ${m.labels.join('+')}`))], [`example-owner/example-repo P3+${OLD_PRODUCT_LABEL}`], 'unset: nothing leaves the product');

  const { w, keys, made } = sideWorld();
  const opts = { gh: w.gh, now: NOW, pace: 0, sleep: () => {}, files: copy, systemRepo: 'example-owner/rt-system' };
  assert.match(apply(960, { ...opts, dryRun: true }).done.join('\n'), /backlog: a P3 issue .* rational-trains in example-owner\/rt-system/);
  assert.deepEqual(apply(960, opts).failed, []);
  const [sys, ...rest] = made();
  assert.deepEqual([sys.repo, sys.labels, sys.milestone], ['example-owner/rt-system', ['P3', 'rational-trains'], false]);
  assert.ok(rest.every((m) => m.repo === 'example-owner/example-repo' && m.labels.includes(OLD_PRODUCT_LABEL)));
  const body = w.issues.get(990).body;
  assert.match(body, /Ambulance train example-owner\/example-repo#960 /);
  assert.match(body, /`[^`]+` · example-owner\/example-repo#906: /);
  assert.doesNotMatch(body.replace(/`[^`]*`/g, ''), /(?<![\w/])#\d/, 'no bare reference left');
  assert.equal(parseList(w.issues.get(960).comments.filter((c) => c.body.startsWith(MARK)).map((c) => c.body)).get(keys[0]).applied, 'backlog example-owner/rt-system#990');
  assert.match(w.issues.get(906).body, /\[x\] \*\*PR #700 .* → backlog example-owner\/rt-system#990 \(Ambulance #960\)/);
  assert.deepEqual(w.writes.filter((x) => x[0] === 'sub-issue').map((x) => x[2]), [991], 'the car alone');

  const creates = made().length;
  assert.deepEqual(apply(960, opts).failed, []);
  assert.equal(made().length, creates, 'a second run makes nothing');
  assert.ok(itemsOf({ known: [{ ...w.issues.get(906), url: `${URL}/906`, comments: [] }] }).sections.every((s) => !s.items.some((i) => i.key === keys[0])), 'the ticked line keeps its key, decided');
});

test("Train Guard's label: 🚑💉, 🛒 and 🚅; the kind as the signal reads it; flags by train", () => {
  assert.equal(trainLabel({ kind: 'ambulance', started: '2026-10-09', shortName: 'Ambulance #1', version: '0.5.8' }), '🚑💉 · 2026-10-09 · Ambulance #1 · v0.5.8 ·');
  assert.equal(trainLabel({ kind: 'cart', started: '2026-10-09', shortName: 'Cart', version: '0.5.3', flags: 1 }), '🛒 · 2026-10-09 · Cart · v0.5.3 · 🚩 ·');
  assert.equal(trainLabel({ started: '2026-10-07', shortName: 'Valuables Intro' }), '🚅 · 2026-10-07 · Valuables Intro ·', 'no kind: as before');
  assert.equal(trainLabel({ kind: 'unknown', started: 'd', shortName: 'N' }), '🚅 · d · N ·');
  assert.deepEqual(Object.keys(KIND_MARKS).filter((k) => k !== 'standard').sort(), [...KINDS].sort(), "every kind the signal knows has its mark");

  const bodies = [
    BODY_960,
    '**Kind:** cart (🛒)\n**Short name:** Cart',
    '**Kind**: Ambulance',
    '**Kind:** standard. One word (#705): `standard` (or no line), `cart` or `ambulance`.',
    '<!--\n**Kind:** ambulance\n-->\n**Kind:** cart',
    '**Kind:** <one word>\n**Kind:** ambulance',
    '> **Kind:** ambulance',
    '**Kind:** freight',
    '',
    read('.github/ISSUE_TEMPLATE/autopilot-train.md'),
    read('.github/ISSUE_TEMPLATE/ambulance-train.md'),
  ];
  for (const body of bodies) assert.equal(kindOf(body), headOf(body).kind, body.slice(0, 60));
  assert.equal(kindOf(read('.github/ISSUE_TEMPLATE/ambulance-train.md')), 'ambulance');

  const issue = { title: 'Autopilot train (draft): 🚑💉 Ambulance #1 0.5.8', body: '**Kind:** ambulance (🚑💉)\n**Short name:** Ambulance #1\n**Version:** 0.5.8', cars: [] };
  assert.deepEqual(labelOf({ train: 702, issue, started: '2026-10-09', versions: [], registry: '' }), { label: '🚑💉 · 2026-10-09 · Ambulance #1 · v0.5.8 ·', relabel: true });

  const registry = "  'a': { default: true, owner: '#500', train: '#504', removal: 'x' },\n  'b': { owner: '#606', removal: 'y' },\n  'c': { owner: '#700', train: '#707' },";
  assert.equal(flagsOf([504, 500], registry, { train: 504 }), 1);
  assert.equal(flagsOf([707], registry, { train: 707 }), 1, 'a flag its train names, its owner no car of it');
  assert.equal(flagsOf([616, 606, 700], registry, { train: 616 }), 1, "#700's flag belongs to #707, not to a train whose car it is");
  assert.equal(flagsOf([616, 606], registry), 1, 'with no train given, by owner as before');
  assert.equal(flagsOf([504, 500], readProduct('apps/web/src/flags/registry.js'), { train: 504 }), 1, "the registry: #504's launch-watchlist");
});

const sectionOf = (text, heading) => {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.startsWith(`## ${heading}`));
  assert.ok(at >= 0, `a section "${heading}"`);
  const end = lines.findIndex((l, i) => i > at && /^## /.test(l));
  return lines.slice(at, end < 0 ? undefined : end).join('\n').trimEnd();
};

test("the Ambulance's template: its head, step 0, the guards, and the owner's standing sections as written", () => {
  const amb = read('.github/ISSUE_TEMPLATE/ambulance-train.md');
  const std = read('.github/ISSUE_TEMPLATE/autopilot-train.md');
  assert.deepEqual(headOf(amb), { state: 'draft', stateWord: 'draft', kind: 'ambulance', kindWord: 'ambulance', version: null });
  for (const heading of ['Models', 'Authority', 'The gate before every car', 'The mobile sweep before close-out', "What's new", 'Rules (rational-trains/instructions/, applied to this train)']) assert.equal(sectionOf(amb, heading), sectionOf(std, heading), heading);
  for (const t of [amb, std]) assert.match(sectionOf(t, 'The gate before every car'), /^- \*\*The weekly usage window\*\* \(read from the same endpoint\)[^\n]*under 10% left, or unreadable, the gate says WAIT[^\n]*`GATE_WEEKLY_RESERVE_PCT`[^\n]*the pause comment here gives the percentage and the reset time/m);
  const step0 = sectionOf(amb, 'Step 0');
  for (const word of ['ambulance.mjs collect --train <this issue>', '--post', 'blocks-trains', 'keep red', 'ambulance.mjs apply --train <this issue> --dry-run', 'Collect again once the train before this one has arrived']) assert.ok(step0.includes(word), word);
  const audits = sectionOf(amb, 'The audits');
  for (const skill of ['/health', '/cso', '/test-audit', '/simplify', '/deslop-shared-libs']) assert.ok(audits.includes(`\`${skill}\``), skill);
  assert.match(sectionOf(amb, 'The scorecard'), /The quality scorecard, \*\*once it exists\*\*/);
  assert.match(amb, /^- \[ \] Ambulance after Ambulance: yes$/m);
  assert.match(sectionOf(amb, 'Close-out'), /`## Retrospective: train #<this issue> \(<short name>, <Version>\.0\)`/);
});

test('the docs and CLAUDE.md point at the Ambulance, and the gate names the weekly window', { skip: notHeld('docs/README.md', 'CLAUDE.md') }, () => {
  const index = read('docs/README.md').split('\n');
  const at = (re) => index.findIndex((l) => re.test(l));
  assert.equal(at(/designs\/ambulance-train\.md\) \*\(en\)\*/), at(/designs\/train-dispatcher\.md\) \*\(en\)\*/) + 1, 'the Russian list');
  assert.equal(at(/^- \[.*\]\(designs\/ambulance-train\.md\)$/), at(/^- \[.*\]\(designs\/train-dispatcher\.md\)$/) + 1, 'the English list');
  const start = loadInstructionSet(root, 'conductor') /* a conductor's start: CLAUDE.md and its imports, and the instruction files it reads, #948, #1443 */;
  const claude = start.text;
  assert.match(claude, /\[Ambulance train\]\(/);
  assert.ok(start.links.includes('docs/designs/ambulance-train.md'));
  const gate = claude.slice(claude.indexOf('- **the gate before every car**'), claude.indexOf('- **the mobile sweep before close-out**'));
  assert.match(gate, /weekly window/);
  assert.match(gate, /GATE_WEEKLY_RESERVE_PCT/);
  assert.ok(fs.existsSync(path.join(root, 'docs/designs/ambulance-train.md')));
});
