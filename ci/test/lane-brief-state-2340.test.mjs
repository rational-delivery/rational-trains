import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LEGACY_HOME, moveState, OWN_STATE, STATE_HOME, stateDir } from '../../lib/files.mjs';
import { KEPT } from '../../train/uninstall.mjs';

// protects: a brief retained in legacy state becoming unreachable after the first deployment's state move (integration)
test('[2340-51d770] lane briefs move with legacy state and remain recoverable by the old and new paths', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-state-2340-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const relative = path.join('lane-briefs', '9.9.2340', '2340');
  const old = path.join(home, LEGACY_HOME, relative);
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(home, LEGACY_HOME, 'release.lock'), '');
  fs.writeFileSync(path.join(old, 'body.md'), '## Authority\nThe train grants the fix.\n## Rules\nUse the budget.\n');
  fs.writeFileSync(path.join(old, 'brief.md'), 'The retained brief.\n');
  const moved = moveState(home, { crontab: '' });
  assert.ok(moved.includes('lane-briefs'), JSON.stringify(moved));
  assert.equal(OWN_STATE.test('lane-briefs'), true);
  assert.equal(stateDir(home, null), path.join(home, STATE_HOME));
  assert.equal(fs.lstatSync(path.join(home, LEGACY_HOME, 'lane-briefs')).isSymbolicLink(), true);
  for (const file of ['body.md', 'brief.md']) {
    assert.equal(fs.readFileSync(path.join(stateDir(home, null), relative, file), 'utf8'), fs.readFileSync(path.join(old, file), 'utf8'));
  }
});

// protects: uninstall verification treating deliberately retained lane briefs as removal leftovers (unit)
test('[2340-51d770] removal classifies the lane-briefs directory as deliberately retained state', () => {
  assert.equal(KEPT.test('lane-briefs'), true);
  assert.equal(KEPT.test('lane-briefs-unrelated'), false);
});
