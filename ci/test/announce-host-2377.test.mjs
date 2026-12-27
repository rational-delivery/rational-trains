import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { announceSettings, CLAUDE_ANNOUNCE } from '../../train/conductor-worktree.mjs';
import { defaultIo, runChecks } from '../../train/doctor.mjs';
import { CORE } from '../../train/doctor/core.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'announce-host-2377-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const root = path.join(dir, 'product');
const list = [{ name: 'main', dir: path.join(dir, '.claude') }];
const ANNOUNCE = CORE.filter((c) => c.id === 'conductor.announce');

/** The doctor's announcement rows on a machine whose files hold no setting at all. @param {any} [conductorHost] */
function rows(conductorHost) {
  const io = defaultIo({ env: { HOME: dir, RT_PLATFORM_STANDIN: 'linux' }, root, read: () => null, accounts: () => list, system: path.join(root, 'rational-trains'), ...(conductorHost ? { conductorHost } : {}) });
  return runChecks(io, ANNOUNCE).checks;
}

// protects: [2377-f50bf0] a doctor that reads Claude's settings itself, or warns a host without them about Claude's missing settings
test("[2377-f50bf0] the announcement permissions are read through the conductor host's seam, the core renders them, and another host gets no Claude warning", () => {
  assert.equal(CLAUDE_ANNOUNCE.announce, announceSettings);
  const claude = rows();
  assert.deepEqual(claude.map((r) => r.level), ['warn', 'warn'], "Claude's, by default: the project's rules and the account's key");
  assert.match(claude[1].found, /crossSessionInbound/);

  assert.deepEqual(rows({ announce: () => ({ applicable: false }) }), [], 'a non-Claude host: no row, nothing missing');

  /** @type {any[]} */ const asked = [];
  const standIn = { announce: (/** @type {any} */ o) => (asked.push(o), { applicable: true, rows: [{ ok: true, found: 'peers reachable' }, { ok: false, found: 'the bus is closed', fix: 'open the bus' }] }) };
  assert.deepEqual(rows(standIn).map((r) => [r.level, r.found, r.fix ?? null]), [['ok', 'peers reachable', null], ['warn', 'the bus is closed', 'open the bus']], 'rendered as the host reports them');
  assert.deepEqual(asked.map((o) => [o.root, o.accounts]), [[root, list]]);
});
