import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { tablesAhead } from '../../train/tables-ahead.mjs';

const NEW = 'finding_actions';

function place(t, { installer = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tables-ahead-2414-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const system = path.join(dir, 'system');
  fs.mkdirSync(path.join(system, 'quality', 'schema'), { recursive: true });
  fs.writeFileSync(path.join(system, 'quality', 'schema', `${NEW}.json`), '[]');
  if (installer) fs.writeFileSync(path.join(system, 'quality', 'journal-install.mjs'), '');
  const state = path.join(dir, 'state');
  fs.mkdirSync(path.join(state, 'candidate'), { recursive: true });
  return { system, state, candidate: path.join(state, 'candidate'), checkout: path.join(dir, 'checkout') };
}

// protects: [2414-ed0e8b] the activation's candidate, detached and checked before its machine step, reads the table as that step's work
test('[2414-ed0e8b] the activation candidate reads a table its installer makes as the machine step work', (t) => {
  const p = place(t);
  const note = tablesAhead({ missing: [NEW], all: new Set(['cars']), root: p.candidate, trial: false, state: p.state, system: p.system });
  assert.match(note ?? '', /^finding_actions not made yet: the activation's machine step makes it \(quality\/journal-install\.mjs --tables\)/);
});

// protects: [2414-0db51e] outside a trial or a candidate, and for a table no installer or schema makes, the item stays red
test('[2414-0db51e] a plain check, a table the release has no schema for, or no installer, stays red', (t) => {
  const p = place(t);
  const at = (o) => tablesAhead({ missing: [NEW], all: new Set(), root: p.candidate, trial: false, state: p.state, system: p.system, ...o });
  assert.equal(at({ root: p.checkout }), null, 'the installed checkout is checked as it is');
  assert.equal(at({ missing: ['not_in_schema'] }), null);
  assert.equal(at({ missing: [NEW, 'cars'], all: new Set(['cars']) }), null, 'a table there without repo is not the step work');
  const bare = place(t, { installer: false });
  assert.equal(tablesAhead({ missing: [NEW], all: new Set(), root: bare.checkout, trial: true, state: bare.state, system: bare.system }), null);
});
