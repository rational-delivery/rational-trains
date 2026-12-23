// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const root = productRoot();
const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\s+/g, ' ');
const both = (/** @type {string} */ skill) => [`${systemPrefix()}skills/${skill}/SKILL.md`, `.claude/skills/${skill}/SKILL.md`].map(read);

// protects: [2104-69a63c] a finale after a declined proof car, or its checks off line, the skill never retells
test('[2104-69a63c] rt-setup step 9 retells the finale after a no to the proof car, with the checks off and the pushes off lines; train-groom step 1 plans the break-in car', () => {
  for (const text of both('rt-setup')) {
    assert.match(text, /A no to the proof car ends it too\*\* \(#2104\)/);
    assert.ok(text.includes('`Rational Trains is installed and checked`'));
    assert.ok(text.includes('`Off, so the trains neither pass nor fail them: lint, …`'));
    assert.ok(text.includes('switch them on with node rational-trains/train/setup/wizard.mjs --only machine-install'));
  }
  for (const text of both('train-groom')) {
    assert.match(text, /The break-in car comes first in a product's first train\*\* \(#2104/);
    for (const said of ['`checks off`', '--draft <check>`', '`RT_LINT`', 'node rational-trains/train/analysers.mjs', 'node rational-trains/ci/survey.mjs', 'The other cars depend on it.']) assert.ok(text.includes(said), said);
  }
});

// protects: [2104-d0fa2b] a go asked for while checks or pushes are off and nobody said so
test("[2104-d0fa2b] train-groom step 7's message carries the signal's checks off and pushes off lines as printed, and nothing when neither is", () => {
  for (const text of both('train-groom')) {
    const step7 = text.slice(text.indexOf('## 7. Show the owner'), text.indexOf('## 8. Acceptance'));
    assert.ok(step7.includes("signal's `!! checks off with no owner decision`, `== checks off by the owner's decision` and `== pushes are off` lines"), step7);
    assert.ok(step7.includes('it says nothing when neither is printed'));
  }
});

// protects: [2104-b79832] a first harness sized from its touches, and a go asked with nobody named to drive or merge
test('[2104-b79832] train-groom sizes a first harness apart, split or large, and step 7 says who drives and who merges', () => {
  for (const text of both('train-groom')) {
    assert.match(text, /A first harness is sized apart from its checks\*\* \(#2105/);
    assert.ok(text.includes('split into "the harness" and "the checks"**'));
    assert.ok(text.includes('or kept `large` with that reason'));
    const step7 = text.slice(text.indexOf('## 7. Show the owner'), text.indexOf('## 8. Acceptance'));
    for (const said of ['One line says who drives and who merges', 'or the owner by hand in manual mode', 'otherwise each merge waits for the owner (#1981)', 'the train will run without a conductor']) assert.ok(step7.includes(said), said);
  }
});

// protects: [2104-84b8c1] a car the grill grows keeping its old Size line
test("[2104-84b8c1] the grill's verifier restates a grown car's Size line, and the summary shows old and new", () => {
  for (const text of both('train-grill')) {
    assert.ok(text.includes('the verifying session restates that car'));
    assert.ok(text.includes('The summary table shows the old and the new Size'));
  }
  for (const text of both('train-groom')) {
    const step9 = text.slice(text.indexOf('### 9. The grill'));
    assert.ok(step9.includes('the verifying session restates its **Size:** line'));
    assert.ok(step9.includes('the old and the new Size of each car sized again'));
  }
});
