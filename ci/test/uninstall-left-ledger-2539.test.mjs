import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LEGACY_HOME, moveState, OWN_STATE, STATE_HOME } from '../../lib/files.mjs';
import { DISPOSABLE } from '../../train/uninstall.mjs';

// protects: [2539-uninstall] a removal that leaves the ledger's open-steps file in the state folder
test('[2539-uninstall] the uninstall removes update-migrations.left.json with the ledger', () => {
  assert.deepEqual(['update-migrations.json', 'update-migrations.left.json', 'update-migrations.other.json'].map((n) => DISPOSABLE.test(n)), [true, true, false]);
});

// protects: [2539-move] --move-state leaving the open steps behind in the old root
test('[2539-move] --move-state carries update-migrations.left.json beside the ledger', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2539-'));
  try {
    const from = path.join(home, LEGACY_HOME);
    fs.mkdirSync(from, { recursive: true });
    for (const n of ['release.lock', 'update-migrations.json', 'update-migrations.left.json']) fs.writeFileSync(path.join(from, n), '{}');
    assert.ok(OWN_STATE.test('update-migrations.left.json'));
    const moved = moveState(home, { crontab: '' });
    assert.ok(moved.includes('update-migrations.left.json'), String(moved));
    assert.ok(fs.existsSync(path.join(home, STATE_HOME, 'update-migrations.left.json')));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
