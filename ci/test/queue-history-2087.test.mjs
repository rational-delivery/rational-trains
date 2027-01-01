import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { fakeTracker } from '../../lib/code-host/fake.mjs';
import { carriedReleaseFiles, historyRefusal, trainCarried } from '../../train/queue-history.mjs';
import { carPlanned } from '../../train/release-queue.mjs';
import { CHANGELOG_ANCHOR } from '../../train/release-files.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const RELEASE = { list: ['VERSION', 'CHANGELOG.md', 'app/package.json'], manifest: 'app/package.json', changelog: 'CHANGELOG.md' };
const BEFORE = `# Notes\n\nHouse format.\n\n${CHANGELOG_ANCHOR}\n## 0.2.0 — 2026-12-05\n\n- **Old name** kept in Acme's tree (#2).\n\n## 0.1.0 — 2026-10-29\n\n- Acme's first (#1).\n`;
const SCRUBBED = BEFORE.replaceAll("Acme's", "the first product's");
const carried = (after, { planned = ['CHANGELOG.md'], changed = ['CHANGELOG.md', 'docs/x.md'] } = {}) =>
  carriedReleaseFiles({ changed, release: RELEASE, planned: () => planned, textAt: (rev) => (rev === 'base' ? BEFORE : after) });

// protects: the scrub's rewrite of the notes' history passes the queue's start check
test('[2087-d27adb] a history rewrite the plan names, every heading and the anchor kept, is not a carried release file', () => {
  assert.equal(historyRefusal(BEFORE, SCRUBBED), null);
  assert.deepEqual(carried(SCRUBBED), []);
});

// protects: the narrow path stays narrow: a new entry, a changed heading or a moved anchor is refused
test('#2087 a rewrite that adds an entry, changes a heading or moves the anchor is refused', () => {
  const added = BEFORE.replace(CHANGELOG_ANCHOR, `${CHANGELOG_ANCHOR}\n## 0.3.0 — 2026-12-06\n\n- New (#3).\n`);
  const renamed = BEFORE.replace('## 0.1.0 — 2026-10-29', '## 0.1.0 — 2026-10-30');
  const moved = BEFORE.replace(CHANGELOG_ANCHOR, '').replace('## 0.1.0', `${CHANGELOG_ANCHOR}## 0.1.0`);
  const gone = BEFORE.replace(CHANGELOG_ANCHOR, '');
  assert.match(historyRefusal(BEFORE, added) ?? '', /version heading/);
  assert.match(historyRefusal(BEFORE, renamed) ?? '', /version heading/);
  assert.match(historyRefusal(BEFORE, moved) ?? '', /anchor moved/);
  assert.match(historyRefusal(BEFORE, gone) ?? '', /anchor is gone/);
  for (const after of [added, renamed, moved, gone]) assert.throws(() => carried(after), /lets this car rewrite CHANGELOG\.md's history, but/);
});

// protects: without the plan's word the notes file stays a carried release file, and the other release files always are
test('#2087 the notes file unplanned, or the version file beside it, is still carried', () => {
  assert.deepEqual(carried(SCRUBBED, { planned: ['docs/x.md'] }), ['CHANGELOG.md']);
  assert.deepEqual(carried(SCRUBBED, { changed: ['CHANGELOG.md', 'VERSION'] }), ['VERSION']);
  assert.deepEqual(carried(SCRUBBED, { changed: ['VERSION'], planned: [] }), ['VERSION']);
});

// protects: the queue reads the car's touches from its train's plan row, and a refused rewrite stops at the start step
test('#2087 the start check reads the plan row of the car and tags a refusal as the start', () => {
  const body = (touches) => `| # | Car | Depends on | Touches | Effort | State |\n|---|---|---|---|---|---|\n| 1 | #9: A car | — | ${touches} | medium | ⏳ |\n`;
  const shOf = (after) => (_cmd, args) => (args[1].startsWith('b0:') ? BEFORE : after);
  const trackerOf = (touches) => fakeTracker({ issues: [{ number: 7, url: '', state: 'OPEN', body: body(touches) }] });
  const o = { changed: ['CHANGELOG.md'], release: RELEASE, base: 'b0', head: 'h1' };
  const run = (touches, after) => trainCarried({ ...o, sh: shOf(after), planned: () => carPlanned(trackerOf(touches), 7, 9) });
  assert.deepEqual(run('`CHANGELOG.md`, `docs/x.md`', SCRUBBED), []);
  assert.deepEqual(run('`docs/x.md`', SCRUBBED), ['CHANGELOG.md']);
  assert.throws(() => run('`CHANGELOG.md`', BEFORE.replace('## 0.1.0 — 2026-10-29', '## 0.1.0 — 2026-10-30')), { step: 'start' });
  const unread = () => { throw new Error('the plan is read only when the notes file changed'); };
  assert.deepEqual(trainCarried({ ...o, changed: ['docs/x.md'], sh: unread, planned: unread }), []);
});

// protects: the system's own notes file keeps its one anchor above every version heading
test('[2087-d27adb] this repository\'s CHANGELOG.md has one anchor, every version heading below it', () => {
  const text = fs.readFileSync(path.join(systemRoot(), 'CHANGELOG.md'), 'utf8');
  assert.equal(text.split(CHANGELOG_ANCHOR).length, 2);
  assert.equal(historyRefusal(text, text), null);
  assert.equal(text.split(CHANGELOG_ANCHOR)[0].split('\n').some((l) => l.startsWith('## ')), false);
});
