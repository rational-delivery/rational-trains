import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { anchorCounts } from '../../lib/line-kinds.mjs';
import { repoCodes } from '../../lib/product.mjs';
import { REGISTRY } from '../../lib/settings.mjs';
import { commentShare, commentsLine, readPrSize } from '../../quality/pr-size.mjs';
import { renderCar } from '../car-report.mjs';
import { productSettings } from '../../ci/test/fixtures/product.mjs';

const CODES = new Map([
  ['acme', 'o/r'],
  ['rt', 'o/r'],
]);
/** A pulls/N/files item whose patch adds `lines`. @param {string} filename @param {string[]} lines */
const added = (filename, lines) => ({ filename, status: 'added', additions: lines.length, deletions: 0, patch: `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}` });

const FILES = [
  added('train/x.mjs', ['/** @param {string} a */', '// keeps its currency: rt#2148', '// (#789) since #12 → #45', 'const a = 1; // #7', 'run();', '']),
  added('train/test/x.test.mjs', ['// protects: the line', "test('x', () => {});"]),
  added('docs/x.md', ['# #1 a heading', 'prose #2']),
  { filename: 'src/b.js', status: 'added', additions: 4, deletions: 0 },
];

// protects: bare refs are those behind no registered code (any lowercase word with none registered), chains are arrows
test('anchorCounts: bare #N and chains, against the codes', () => {
  assert.deepEqual(anchorCounts('// keeps it: rt#2148', CODES), { bare: 0, chains: 0 });
  assert.deepEqual(anchorCounts('// added in #123, PR #4, gh#5', CODES), { bare: 3, chains: 0 });
  assert.deepEqual(anchorCounts('// #12 → rt#45 -> #78', CODES), { bare: 2, chains: 1 });
  assert.deepEqual(anchorCounts('// gh#5 but not PR#6', new Map()), { bare: 1, chains: 0 });
  for (const marked of ['//rt#2160', '--rt#2160', '#rt#2160', '/* rt#2160 */']) assert.deepEqual(anchorCounts(marked, CODES), { bare: 0, chains: 0 }, marked);
});

// protects: the share counts code and test lines added, JSDoc types and trailing comments out, docs and unread files apart
test('commentShare over a PR: comments less JSDoc types, of the added code and test lines', () => {
  assert.deepEqual(commentShare(FILES, CODES), { lines: 8, comments: 3, unread: 1, bare: 3, chains: 1 });
  assert.deepEqual(commentShare([], CODES), { lines: 0, comments: 0, unread: 0, bare: 0, chains: 0 });
});

// protects: the line's words as the issue's done-when writes them, and the report carries it under the size line
test('the car report shows comments added: N of M added lines', () => {
  const share = commentShare(FILES, CODES);
  assert.equal(commentsLine(share), '**Comment rule:** comments added: 3 of 8 added lines (37.5%, JSDoc types excluded) · in them 3 bare `#N` and 1 chain · 1 file with no readable patch left out · telemetry, never a gate');
  assert.match(commentsLine(commentShare([], CODES)), /0 of 0 added lines \(none added, JSDoc/);
  const size = readPrSize(9, { repo: 'o/r', gh: () => [FILES] });
  assert.equal(size.added.lines, 8);
  const head = 'abc1234def5678abc1234def5678abc1234def56';
  const lines = renderCar({ pr: 9, head, tests: null, sonnet: { head, gate: 'PASS', kept: [], dropped: [], stray: [] }, rows: [], version: null, size }).split('\n');
  const at = lines.findIndex((l) => l.startsWith('**Size:**'));
  assert.match(lines[at + 2], /^\*\*Comment rule:\*\* comments added: 3 of 8 added lines \(37\.5%, JSDoc types excluded\)/);
});

// protects: RT_REPO_CODE is registered, refuses a malformed or repeated code, and ACME's file names acme and rt first
test('RT_REPO_CODE: the registry, its check, and the codes as read', () => {
  const entry = REGISTRY.find((e) => e.variable === 'RT_REPO_CODE');
  assert.deepEqual(entry?.levels, ['project']);
  const ok = /** @type {(v: string) => boolean} */ (entry?.valid);
  assert.ok(ok('rt=o/r acme=o/r.github.io'));
  assert.ok(ok('acme=. rt=.'));
  for (const bad of ['rt=o/r rt=o/x', 'RT=o/r', 'rt=o', 'rt=..', 'rt=o/r  acme=o/r']) assert.ok(!ok(bad), bad);
  assert.deepEqual([...repoCodes({ settings: { get: () => 'acme=o/r rt=o/s' } })], [['acme', 'o/r'], ['rt', 'o/s']]);
  assert.equal(repoCodes({ settings: { get: () => null } }).size, 0);
  assert.deepEqual([...repoCodes({ settings: productSettings() }).keys()].slice(0, 2), ['acme', 'rt']);
});
