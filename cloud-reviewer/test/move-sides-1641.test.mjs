// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createIssue } from '../known-issue.mjs';
import { sidesReport, trainLabel, trainSideProblem } from '../../train/touches.mjs';
import { updateHistory } from '../../quality/history.mjs';
import { lintMakeUp, trainLabels } from '../../train/plan-lint.mjs';
import { SIDE_LABELS } from '../../lib/boundary.mjs';
import { OLD_PRODUCT_LABEL } from '../../lib/product.mjs';
import { OLD_LIST_NAME_496 } from '../../train/ambulance.mjs';
import { applyMap, isAmbulanceMade, isKnownList, main, parseArgs, RECORD_LABEL, sidesMap } from '../../move/sides.mjs';
import { titlePrefixes } from '../../move/issues.mjs';
import { labelled } from '../../train/setup/templates.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const PROD = SIDE_LABELS.product;
const SYS = SIDE_LABELS.system;

test('#1641 a train\'s record is the product\'s: one label, read the same by every tool', () => {
  assert.deepEqual(SIDE_LABELS, { system: 'rational-trains', product: OLD_PRODUCT_LABEL }, 'the side labels are as they were');
  for (const label of [trainLabel(), RECORD_LABEL]) assert.equal(label, OLD_PRODUCT_LABEL);
});

test("#1641 known-issue.mjs files a known-issues list with P3 and the product's label", () => {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'issue' && args[1] === 'view') return JSON.stringify({ milestone: { title: 'Phase 5' } });
    if (args[0] === 'issue' && args[1] === 'create') return 'https://github.com/example-owner/example-repo/issues/700\n';
    throw new Error('the board is not reachable in a test');
  };
  const write = process.stderr.write;
  process.stderr.write = () => true;
  try {
    assert.equal(createIssue(1647, ['- [ ] x'], { gh }), 700);
  } finally {
    process.stderr.write = write;
  }
  const create = calls.find((a) => a[1] === 'create');
  const labels = create.flatMap((a, i) => (a === '--label' ? [create[i + 1]] : []));
  assert.deepEqual(labels, ['P3', PROD]);
  assert.equal(labels.filter((l) => l === PROD || l === SYS).length, 1, 'exactly one side label');
});

test("#1641 the Ambulance and the close-out template give the product's label", () => {
  const amb = read(`${systemPrefix()}train/ambulance.mjs`);
  const creates = amb.match(/tracker\.createIssue\(\{.*\}\)/g) ?? [];
  assert.ok(creates.length >= 1);
  for (const c of creates) assert.match(c, /labels: \['P3', place\.label\]/, c);
  assert.match(amb, /=== 'root' \? SIDE_LABELS\.system : SIDE_LABELS\.product/, "a car: the product's label, but at the system's root (#2253); itemPlace places a backlog item (#122)");
  const closeOut = read('.github/ISSUE_TEMPLATE/train-close-out.md');
  const front = closeOut.split(/^---\s*$/m)[1];
  assert.match(labelled(front, PROD), new RegExp(`^labels: ${PROD}$`, 'm'));
  assert.match(labelled(closeOut, PROD), new RegExp(`--label <P1\\|P2\\|P3> --label ${PROD}`));
  assert.ok(titlePrefixes([closeOut]).some((p) => 'Close-out: train #1647 (v0.5.34.0)'.startsWith(p)));
});

// protects: the Quality history issue filed with the product's side label, as every train's record is (rt#70)
test('#1641 the Quality history issue is filed with its side label', async () => {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'issue' && args[1] === 'create') return 'https://github.com/example-owner/example-repo/issues/97\n';
    return args[1] === 'list' ? '[]' : '';
  };
  const r = await updateHistory({ post: true, token: 't', queryImpl: async () => [], syncImpl: async () => ({ ok: true }), now: '2026-11-05T08:00:00.000Z', ghImpl: gh });
  assert.equal(r.issue, 97, r.error);
  const create = calls.find((a) => a[0] === 'issue' && a[1] === 'create');
  const labels = create.flatMap((a, i) => (a === '--label' ? [create[i + 1]] : []));
  assert.deepEqual(labels, ['quality-history', 'ops', PROD]);
});

test('#1641 train-groom, roadmap.md and the boundary page carry the new rule', () => {
  const skill = read(`${systemPrefix()}skills/train-groom/SKILL.md`);
  assert.equal(read('.claude/skills/train-groom/SKILL.md'), skill, 'the host copy is the source, byte for byte');
  assert.match(skill, /node rational-trains\/train\/host\.mjs issue create --title "<title>" --body-file <draft\.md> --label <P1\|P2\|P3> --label <the product's side label> --milestone/);
  assert.doesNotMatch(skill, /--label rational-trains/);
  assert.match(skill, /touches\.mjs --sides --plan <filed\.md> --labels --train <train>/);
  assert.match(read(`${systemPrefix()}instructions/roadmap.md`), /\*\*A train's record is the\s+product's\*\* \(#1641/);
  assert.match(read('docs/designs/rational-trains-boundary.md'), /#1641/);
  assert.match(read('docs/designs/the-move.md'), /## The sides, before the day \(#1641\)/);
});

test('#1641 the side check reads the train issue\'s label when asked', () => {
  assert.equal(trainSideProblem(['P1', PROD]), null);
  assert.match(trainSideProblem(['P1', 'rational-trains']), new RegExp(`^labelled rational-trains: it takes ${PROD}`));
  assert.match(trainSideProblem(['P1']), new RegExp(`^no side label: it takes ${PROD}`));
  assert.match(trainSideProblem([PROD, 'rational-trains']), /^both side labels/);
  const plan = ['| # | car | depends on | touches |', '|---|---|---|---|', '| 1 | #11 | — | `apps/web/src/x.js` |', ''].join('\n');
  const labels = { 11: ['P2', PROD], 1647: ['P1', PROD] };
  const labelsOf = (n) => labels[n] ?? [];
  const before = sidesReport({ plan, files: ['apps/web/src/x.js'], labelsOf });
  assert.equal(before.code, 0);
  assert.ok(!before.lines.some((l) => /train #/.test(l)), 'no --train: the train is not read');
  const ok = sidesReport({ plan, files: ['apps/web/src/x.js'], labelsOf, train: 1647 });
  assert.equal(ok.code, 0, ok.lines.join('\n'));
  assert.deepEqual(ok.lines.slice(0, -1), [...before.lines.slice(0, -1), `sides: train #1647 ${PROD}`]);
  assert.match(ok.lines.at(-1), new RegExp(`^sides: clear: 1 car, .*; train #1647 labelled ${PROD}$`));
  labels[1647] = ['P1', 'rational-trains'];
  const held = sidesReport({ plan, files: ['apps/web/src/x.js'], labelsOf, train: 1647 });
  assert.equal(held.code, 2);
  assert.ok(held.lines.includes(`!! train #1647: labelled rational-trains: it takes ${PROD}, a train's record is the product's (#1641), whatever its cars' sides`), held.lines.join('\n'));
  assert.match(held.lines.at(-1), new RegExp(`^sides: HOLD: train #1647 is not labelled ${PROD} alone; fix the train issue's label before the train is formed$`));
  const unreadable = sidesReport({ plan, files: ['apps/web/src/x.js'], labelsOf: (n) => (n === 1647 ? (() => { throw new Error('HTTP 502'); })() : labelsOf(n)), train: 1647 });
  assert.equal(unreadable.code, 3);
  assert.match(unreadable.lines.at(-1), /^sides: unreadable: train #1647's labels could not be read \(HTTP 502\)$/);
});

const facts = (over = {}) => ({
  train: 1700,
  title: 'Autopilot train: Demo 0.5.40',
  head: { state: 'draft', stateWord: 'draft', kind: 'standard', version: '0.5.40', kindRefusal: null, shortName: 'Demo', manual: 'none.' },
  whatsNew: { found: true, text: 'x' },
  lanes: 2,
  milestone: 'Phase 5',
  plan: { order: [], depends: {}, touches: {} },
  subIssues: [],
  cars: {},
  outside: {},
  vehicles: [],
  prs: [],
  check: { head: '50eb554e', stale: [], unplaced: [], version: { main: '0.5.39.0' } },
  files: [],
  ...over,
});
const trainItems = (r) => r.sections.find((s) => s.name === 'The train').items;
const sideItem = (r) => trainItems(r).find((i) => /side label|the train issue/.test(i.text));

test("#1641 plan-lint holds the train issue to the product's label", () => {
  assert.equal(sideItem(lintMakeUp(facts())), undefined, 'no labels in the facts: no item');
  assert.equal(sideItem(lintMakeUp(facts({ labels: ['P1', PROD] }))).level, 'ok');
  const red = sideItem(lintMakeUp(facts({ labels: ['P1', 'rational-trains'] })));
  assert.equal(red.level, 'error');
  assert.match(red.text, new RegExp(`^the train issue: labelled \`rational-trains\`: it takes \`${PROD}\`.*\`gh issue edit 1700 --add-label ${PROD}\``));
  assert.equal(sideItem(lintMakeUp(facts({ labels: ['P1'], head: { ...facts().head, state: 'running', stateWord: 'running' } }))).level, 'warn');
  const asked = [];
  const got = trainLabels(1700, {
    gh: (args) => {
      asked.push(args);
      return JSON.stringify({ labels: ['P1', PROD].map((name) => ({ name })), url: 'https://github.com/o/r/issues/1700' });
    },
  });
  assert.deepEqual(got, ['P1', PROD]);
  assert.deepEqual(asked.map((a) => a.slice(0, 3)), [['issue', 'view', '1700']]);
  assert.match(read(`${systemPrefix()}train/plan-lint.mjs`), /if \(standIn == null\) facts\.labels = trainLabels\(Number\(a\.train\)\);/);
});

const issue = (number, labels, o = {}) => ({ number, title: o.title ?? `issue ${number}`, state: o.state ?? 'open', labels, parent: o.parent ? { repo: 'o/r', number: o.parent } : null, created: o.created ?? '2026-10-20T00:00:00Z', body: o.body ?? '' });
const PREFIXES = ['Autopilot train', 'Close-out'];

test('#1641 sides.mjs maps the sides', () => {
  const issues = [
    issue(1, [SYS, 'P1'], { title: 'Autopilot train: Demo 0.5.1 (#2)', state: 'closed' }),
    issue(2, [PROD], { parent: 1 }),
    issue(3, [], { title: 'Close-out: train #1 (v0.5.1.0)' }),
    issue(4, [PROD, 'P2'], { title: 'Autopilot train: Ready 0.5.2 (#5)' }),
    issue(5, [], { title: 'Known issues from train #4 (P3)' }),
    issue(6, [], { title: 'Known issues from train #1 (P3)', state: 'closed' }),
    issue(7, [SYS], { title: 'Train #1 known issues (P3): old', state: 'closed' }),
    issue(8, [], { body: `**Back to the backlog**, from ${OLD_LIST_NAME_496} on the Ambulance train #4 (\`x\`): a P3.` }),
    issue(9, [SYS], { body: '**A car of the Ambulance train #4** relabelled at its forming' }),
    issue(10, [], { parent: 11 }),
    issue(11, [SYS], { title: 'Epic: tools' }),
    issue(12, [], { body: 'nothing to go by' }),
    issue(13, [SYS, PROD]),
    issue(14, [], { state: 'closed' }),
    issue(15, [], { title: 'Mobile sweep P3s from train #4\'s close-out' }),
  ];
  const m = sidesMap({ repo: 'o/r', issues, trainPrefixes: PREFIXES });
  const w = Object.fromEntries(m.writes.map((x) => [x.number, [x.kind, x.add, x.remove.join(',')]]));
  assert.deepEqual(w, {
    1: ['train', PROD, 'rational-trains'],
    3: ['train', PROD, ''],
    5: ['known-issues', PROD, ''],
    7: ['known-issues', PROD, 'rational-trains'],
    8: ['ambulance', PROD, ''],
    10: ['hint', 'rational-trains', ''],
    15: ['known-issues', PROD, ''],
  });
  assert.deepEqual(m.questions.map((q) => q.number), [12, 13]);
  assert.equal(m.counts.trains, 3);
  assert.ok(isKnownList('Mobile sweep for train #970 (5 profiles): P3 findings'));
  assert.ok(!isAmbulanceMade('A car of the Ambulance train #4'));
  assert.ok(isAmbulanceMade("**Back to the backlog**, from the owner's decision list on the Ambulance train #4 (`x`): a P3."), 'the wording since #471');
  assert.ok(!isAmbulanceMade("**Back to the backlog**, from Bob's decision list on the Ambulance train #4 (`x`): a P3."));
});

test('#1641 sides.mjs --apply sets the map and reads it back', () => {
  const labels = { 1: ['rational-trains', 'P1'], 2: [PROD], 3: [] };
  const calls = [];
  const gh = (args) => {
    calls.push(args.join(' '));
    const [method, p, , field] = args[1] === '--method' ? args.slice(2) : ['GET', args[1]];
    const n = Number(String(p).match(/issues\/(\d+)/)[1]);
    if (method === 'GET') return JSON.stringify({ labels: labels[n].map((name) => ({ name })) });
    if (method === 'POST') labels[n].push(field.replace('labels[]=', ''));
    if (method === 'DELETE') labels[n] = labels[n].filter((l) => l !== decodeURIComponent(p.split('/').pop()));
    return '{}';
  };
  const map = {
    repo: 'o/r',
    writes: [
      { number: 1, now: ['rational-trains'], add: PROD, remove: ['rational-trains'] },
      { number: 2, now: [], add: PROD, remove: [] },
      { number: 3, now: [], add: 'rational-trains', remove: [] },
    ],
  };
  const slept = [];
  const r = applyMap(map, { gh, sleep: (ms) => slept.push(ms), log: () => {} });
  assert.deepEqual(r.done, [1, 3]);
  assert.deepEqual(r.skipped.map((s) => s.number), [2], '#2 changed since the map: skipped');
  assert.deepEqual(r.failed, []);
  assert.deepEqual(labels, { 1: ['P1', PROD], 2: [PROD], 3: ['rational-trains'] });
  assert.deepEqual(slept, [1000, 1000]);
  assert.ok(!calls.some((c) => c.includes('issues/2/labels')), 'nothing written to #2');
  assert.throws(() => parseArgs(['--apply']), /unknown argument --apply/);
  assert.throws(() => parseArgs(['--save', 'a', '--apply', 'b']), /one at a time/);
  assert.equal(main(['--bogus']), 2);
});
