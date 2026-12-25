// @ts-check
// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { itemPlace, layoutOf, namedSide } from '../../lib/boundary.mjs';
import { productLabel } from '../../lib/product.mjs';
import { contradictions } from '../../train/side-audit.mjs';

const ROOT = ['lib/boundary.mjs', 'train/gate.sh'];
const NESTED = ['rational-trains/lib/boundary.mjs', 'rational-trains/train/gate.sh', 'apps/web/src/a.jsx'];
const COPY = [...NESTED, 'rational-trains.copy'];
const SYSTEM = { repo: null, label: 'rational-trains' };
const PRODUCT = { repo: null, label: productLabel() };
const MIXED = ['`gate.sh:12` reads twice', '(4 bullets with no box of their own: decided as one)'];

// protects: an item naming no file moving a system group to the product's side (unit)
test('[2253-e87f83] at the root an item naming no file is neutral', () => {
  assert.equal(layoutOf(ROOT), 'root');
  for (const texts of [MIXED, [...MIXED].reverse()]) for (const systemRepo of [null, 'o/rt']) assert.deepEqual(itemPlace(texts, { files: ROOT, systemRepo }), SYSTEM);
});

// protects: the neutral item making a group with no system vote the system's (unit)
test("[2253-b2d201] at the root a group naming nothing, or one product path, stays the product's", () => {
  for (const texts of [[MIXED[1]], [MIXED[1], 'a caption wraps'], [...MIXED, 'apps/web/src/a.jsx'], [...MIXED, 'gate.sh and apps/web/src/a.jsx']]) assert.deepEqual(itemPlace(texts, { files: ROOT, systemRepo: 'o/rt' }), PRODUCT, texts.join(' | '));
});

// protects: a product's group leaving for the system's repository on a guess (unit)
test("[2253-cbb6fb] in a copy and beside the system the mixed group stays the product's", () => {
  assert.deepEqual([layoutOf(COPY), layoutOf(NESTED)], ['copy', 'nested']);
  for (const files of [COPY, NESTED]) {
    assert.equal(namedSide(MIXED[0], files), 'system');
    for (const systemRepo of [null, 'o/rt']) assert.deepEqual(itemPlace(MIXED, { files, systemRepo }), PRODUCT);
  }
});

// protects: the ten backlog issues of Ambulance #1784, filed on the wrong side (unit)
test("[2253-0f7b66] Ambulance #1784's ten groups are the system's, and the side audit agrees", () => {
  /** @type {{ files: string[], issues: { number: number, title: string, items: string[] }[] }} */
  const { files, issues } = JSON.parse(fs.readFileSync(new URL('./fixtures/ambulance-1784-backlog.json', import.meta.url), 'utf8'));
  assert.deepEqual(issues.map((i) => i.number), [1809, 1811, 1815, 1817, 1820, 1822, 1826, 1827, 1837, 1839]);
  for (const i of issues) assert.ok(i.items.some((t) => namedSide(t, files) === 'none'), `#${i.number} has an item naming nothing`);
  const filed = issues.map(({ number, title, items }) => ({ number, title, body: items.join('\n'), labels: [itemPlace(items, { files }).label] }));
  assert.deepEqual(filed.filter((i) => i.labels[0] !== SYSTEM.label), []);
  assert.deepEqual(contradictions({ issues: filed, files, trainPrefixes: [] }).wrong, []);
  assert.equal(contradictions({ issues: filed.map((i) => ({ ...i, labels: [PRODUCT.label] })), files, trainPrefixes: [] }).wrong.length, 10, 'as they were filed, the audit flags all ten');
});
