import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { PHONE, PINNED_MAX, pinnedFaults } from '../ops-layout.mjs';

const page = fs.readFileSync(path.join(systemRoot(), 'train/ops/index.html'), 'utf8');
const narrow = page.slice(page.indexOf('@media (max-width:1280px){\n  header .hid'), page.indexOf('\n}', page.indexOf('@media (max-width:1280px){\n  header .hid')));

// protects: the close-out sweep's reading of 2026-12-17, 282 px at 412 px, stays a fault, and the budget stays 260 px
test('#2515 the pinned top at 412 px: 282 px scrolled down is a fault, the budget 260 px', () => {
  const at = (bottom, y = 700) => ({ y, bottom, toph: bottom, tabs: 120, head: 8 });
  assert.equal(PINNED_MAX, 260);
  assert.deepEqual(pinnedFaults({ down: at(282), up: at(282, 500) }, `the top at ${PHONE} px`), [`the top at ${PHONE} px: the pinned top is 282 px tall scrolled down, over its 260 px`]);
  assert.deepEqual(pinnedFaults({ down: at(PINNED_MAX), up: at(PINNED_MAX, 500) }, `the top at ${PHONE} px`), []);
});

// protects: Upgrade and Open in browser end the sources' row on a narrow screen, never wrap onto a 52 px row of their own
test('#2515 the narrow header: the icons share the sources row, the sources leave them room, 44 px targets kept', () => {
  assert.ok(narrow.length > 0, 'the page has its narrow block');
  assert.match(narrow, /#upLink,#openOut\{order:1\}/);
  assert.match(narrow, /#sourcesBox\{order:1;flex:1 1 calc\(100% - 60px\)\}/);
  assert.doesNotMatch(narrow, /#sourcesBox\{[^}]*flex:1 1 100%/);
  assert.match(narrow, /:has\(#openOut:not\(\[hidden\]\)\) #sourcesBox\{flex-basis:calc\(100% - 112px\)\}/);
  assert.match(narrow, /#openOut,#upLink\{min-width:44px;min-height:44px;/);
  const header = page.slice(page.indexOf('<header>'), page.indexOf('</header>'));
  for (const id of ['upLink', 'openOut', 'upNarrow', 'lamp', 'sourcesBox', 'usageBox']) assert.match(header, new RegExp(`id="${id}"`), `the header keeps #${id}`);
});
