import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { itemsOf, knownIssuesTrain, readKnown, renderList } from '../../train/ambulance.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const URL = 'https://github.com/example-owner/example-repo/issues';
const TITLE = 'Shrink candidates for train #2200 (P3)';
const BODY = ['From the Shrink step: coupling.mjs, then /deslop-shared-libs.', '', '- [ ] **One money formatter** centralises how an amount is rounded: `a.js`, `b.js`.', '- [x] **Done already**', '- [ ] **One retry policy** centralises the backoff: `c.mjs`, `d.mjs`.'].join('\n');

/** gh as readKnown asks it: the open issues, one body, no comments. @param {string[]} args */
const gh = (args) => {
  const a = args.join(' ');
  if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify([[2201, TITLE, BODY], [2202, 'Shrink the bundle', '']].map(([number, title, body]) => ({ number, title, url: `${URL}/${number}`, createdAt: '2026-10-31T00:00:00Z', body, labels: [] })));
  if (a.startsWith('issue view 2201 ')) return issueSaid(BODY, { number: 2201 });
  if (/issues\/2201\/comments/.test(a)) return '';
  throw new Error(`unexpected gh ${a}`);
};

// protects: collect reads a Shrink candidates issue beside the known-issues ones, each open line a decision item
test('collect lists the open lines of a Shrink candidates issue as decision items', () => {
  assert.equal(knownIssuesTrain(TITLE), 2200);
  assert.equal(knownIssuesTrain('Shrink the bundle'), null);
  const known = readKnown({ gh });
  assert.deepEqual(known.map((k) => k.number), [2201]);
  const { sections } = itemsOf({ known });
  const shrink = sections.find((s) => s.id === 'K2201');
  assert.deepEqual(shrink?.items.map((i) => i.summary), ['One money formatter centralises how an amount is rounded: `a.js`, `b.js`.', 'One retry policy centralises the backoff: `c.mjs`, `d.mjs`.']);
  const [list] = renderList({ train: 2200, sections, now: new Date('2026-10-31T12:00:00Z') });
  assert.match(list, /#2201: Shrink candidates for train #2200 \(P3\)/);
  assert.equal((list.match(/- \[ \] fix/g) ?? []).length, 3, "the section's box and one per item");
});

// protects: the template and the page carry the Shrink step and the one cleanup area per Ambulance
test("the Ambulance's template and page carry the Shrink step", () => {
  for (const file of ['.github/ISSUE_TEMPLATE/ambulance-train.md', 'docs/designs/ambulance-train.md']) {
    const text = read(file);
    for (const words of ['coupling.mjs', '/deslop-shared-libs', 'Shrink candidates for train #', 'comment-only.mjs', 'comment-cleanup area per Ambulance']) assert.ok(text.includes(words), `${file}: ${words}`);
  }
});
