// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { itemPlace, layoutOf, namedPaths, namedSide } from '../../lib/boundary.mjs';
import { productLabel, systemRepo } from '../../lib/product.mjs';
import { REGISTRY } from '../../lib/settings.mjs';
import { PUBLIC_SOURCE } from '../../lib/system-root.mjs';
import { fileInSystem } from '../known-issue.mjs';
import { itemsOf, readKnown } from '../../train/ambulance.mjs';
import { auditText, contradictions } from '../../train/side-audit.mjs';
import { issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const TREE = ['rational-trains/train/gate.sh', 'rational-trains/train/usage.mjs', 'apps/web/src/a.jsx', 'docs/README.md'];
const COPY = [...TREE, 'rational-trains.copy'];
const PROD = productLabel();
const ROOT = ['lib/boundary.mjs', 'lib/settings.mjs', 'train/gate.sh', 'docs/designs/train-lanes.md', 'README.md'];

test('the places a text names, and their side', () => {
  assert.deepEqual(namedPaths('`rational-trains/train/gate.sh:12`, usage.mjs. See o/r#1351, acme#16 and https://github.com/o/r/blob/x.md'), ['rational-trains/train/gate.sh', 'usage.mjs']);
  assert.equal(namedSide('`rational-trains/train/gate.sh:12` and usage.mjs, with docs/README.md', TREE), 'system', 'a shared page decides nothing');
  assert.equal(namedSide('gate.sh', COPY), 'system', "the copy's files are the system's here");
  assert.equal(namedSide('apps/web/src/a.jsx', TREE), 'product');
  assert.equal(namedSide('gate.sh and a.jsx', TREE), 'both');
  assert.equal(namedSide('a caption wraps, yes/no', TREE), 'none');
});

test('an item takes its side from all its texts', () => {
  const sys = 'rational-trains/train/gate.sh';
  assert.deepEqual(itemPlace([sys], { files: TREE }), { repo: null, label: 'rational-trains' });
  for (const other of ['apps/web/src/a.jsx', 'gate.sh, a.jsx', 'none named']) assert.deepEqual(itemPlace([sys, other], { files: TREE }), { repo: null, label: PROD }, other);
  assert.deepEqual(itemPlace([sys], { files: COPY }), { repo: null, label: PROD }, 'a copy with no system repository: no system side here');
  assert.deepEqual(itemPlace([sys], { files: COPY, systemRepo: 'o/rt' }), { repo: 'o/rt', label: 'rational-trains' });
});

test('RT_SYSTEM_REPO: owner/name or none, unset the public source (#1969)', () => {
  const says = (value) => ({ get: (key) => (key === 'systemRepo' ? value : null) });
  assert.deepEqual([systemRepo({ settings: says(null) }), systemRepo({ settings: says('none') }), systemRepo({ settings: says('o/rt') })], [PUBLIC_SOURCE, null, 'o/rt']);
  const { valid } = REGISTRY.find((e) => e.variable === 'RT_SYSTEM_REPO');
  assert.deepEqual(['none', 'omicron-soft/rational-trains', 'rational-trains', 'o/r/x', ''].map((v) => valid.test(v)), [true, true, false, false, false]);
});

test('the side audit lists an issue labelled against what it names, records excepted', () => {
  const issue = (number, title, labels, body) => ({ number, title, labels, body });
  const r = contradictions({
    files: TREE,
    trainPrefixes: ['Autopilot train', 'Close-out'],
    issues: [
      issue(1, 'gate reads twice', [PROD, 'P3'], '`rational-trains/train/gate.sh` and usage.mjs'),
      issue(2, 'a wraps', ['rational-trains'], 'apps/web/src/a.jsx'),
      issue(3, 'both', [PROD], 'gate.sh and a.jsx'),
      issue(4, 'Known issues from train #5 (P3)', [PROD], 'gate.sh'),
      issue(5, 'Autopilot train: Copy Lifecycle 0.7.7', [PROD], 'gate.sh'),
      issue(6, 'Close-out: train #5', [PROD], 'gate.sh'),
      issue(7, 'fine', ['rational-trains'], 'gate.sh'),
      issue(8, 'no side', [], 'gate.sh'),
      issue(9, 'nothing named', [PROD], null),
    ],
  });
  assert.deepEqual(r.wrong.map((w) => [w.number, w.label, w.side, w.paths]), [[1, PROD, 'system', ['rational-trains/train/gate.sh', 'usage.mjs']], [2, 'rational-trains', 'product', ['apps/web/src/a.jsx']]]);
  assert.deepEqual([r.read, r.records], [9, 3]);
  assert.ok(auditText(r).startsWith(`side audit: 2 open issues labelled against the places named (9 open read, 3 records excepted)\n- #1 ${PROD}, names only the system's (rational-trains/train/gate.sh, usage.mjs): rational-trains? gate reads twice`), auditText(r));
  assert.match(auditText({ read: 4, records: 1, wrong: [] }), /^side audit: none \(4 open read, 1 records excepted\)$/);
});

// protects: in the system's own repository its root paths are the system's, and such an item stays there (#164, C6)
test("at the system's root its own paths are the system's, beside the copy and the nested folder", () => {
  assert.deepEqual([layoutOf(TREE), layoutOf(COPY), layoutOf(ROOT), layoutOf([])], ['nested', 'copy', 'root', 'nested']);
  for (const text of ['`train/gate.sh:12`', 'lib/settings.mjs and gate.sh', 'train/new-tool.mjs', 'rational-trains/train/gate.sh', 'README.md']) assert.equal(namedSide(text, ROOT), 'system', text);
  assert.equal(namedSide('apps/web/src/a.jsx', ROOT), 'product');
  assert.equal(namedSide('train/gate.sh and apps/web/src/a.jsx', ROOT), 'both');
  assert.equal(namedSide('docs/designs/new-page.md, yes/no, o/r', ROOT), 'none');
  assert.equal(namedSide('lib/settings.mjs', ['lib/settings.mjs', 'apps/web/src/a.jsx']), 'none', 'a product with a lib/ of its own is no root');
  assert.deepEqual(itemPlace(['train/gate.sh'], { files: ROOT, systemRepo: 'o/rt' }), { repo: null, label: 'rational-trains' });
  const r = contradictions({ files: ROOT, trainPrefixes: [], issues: [{ number: 1, title: 'gate reads twice', labels: [PROD], body: '`train/gate.sh`, lib/settings.mjs' }] });
  assert.deepEqual(r.wrong.map((w) => [w.number, w.side, w.paths]), [[1, 'system', ['train/gate.sh', 'lib/settings.mjs']]]);
});

// protects: an Ambulance in the system's repository collects the list known-issue.mjs files there (#164, C5)
test("the system's list of known issues reported from a product is collected", () => {
  const made = [];
  fileInSystem(['- [ ] **PR #625 · Sonnet SK1 at aaaaaaaaaaaa** · round 1 · a "Known issues" line · `train/gate.sh:12`: `it reads twice`'], {
    repo: 'o/rt',
    from: 'o/p',
    gh: (args, input) => (args[1] === 'list' ? '[]' : (made.push({ title: args[args.indexOf('--title') + 1], body: input }), 'https://github.com/o/rt/issues/900\n')),
  });
  const gh = (/** @type {string[]} */ args) => {
    const a = args.join(' ');
    if (args[1] === 'list') return JSON.stringify([{ number: 900, title: made[0].title, url: 'https://github.com/o/rt/issues/900', createdAt: '2026-11-02T00:00:00Z', body: made[0].body, labels: [] }]);
    if (a.startsWith('issue view 900 ')) return issueSaid(made[0].body, { number: 900 });
    if (/issues\/900\/comments/.test(a)) return '';
    throw new Error(`unexpected gh ${a}`);
  };
  const known = readKnown({ gh });
  assert.deepEqual(known.map((k) => k.number), [900]);
  assert.deepEqual(itemsOf({ known }).sections.find((s) => s.id === 'K900')?.items.map((i) => i.number), [900]);
});
