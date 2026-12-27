// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PIN_FILE, pinText } from '../../lib/pin.mjs';
import { PRODUCT_FILE } from '../../lib/settings.mjs';
import { COPY_FILE } from '../../lib/system-root.mjs';
import { tripwireItems } from '../../train/plan-lint.mjs';
import { autopilotAt, checkTripwire, pathTrips } from '../../train/tripwire.mjs';
import { predictTrips } from '../../train/tripwire-scope.mjs';
import { installRelease, putAll } from './fixtures/laid-release.mjs';

const CAR = 2761;
const PREFIX = 'rational-trains/';
const WHERE = { prefix: PREFIX, migrations: null, extra: [] };
const DEFAULTS = 'settings.defaults.conf';
const FULL = { [PRODUCT_FILE]: 'RT_AUTOPILOT=full\n' };

/** Releases of this process's made-up home, each its defaults; 0.9.5 has none. */
const release = (/** @type {string} */ version, /** @type {string | null} */ defaults) => ({ [PIN_FILE]: pinText(installRelease(os.homedir(), version, defaults == null ? {} : { [DEFAULTS]: defaults })) });
const SOFT = release('0.9.1', 'RT_AUTOPILOT=soft\nRT_STEP_CEILING_MIN=45\n');
const ROUTINE = release('0.9.2', 'RT_AUTOPILOT=soft\nRT_STEP_CEILING_MIN=60\n');
const GUARDED = release('0.9.3', 'RT_AUTOPILOT=full\nRT_STEP_CEILING_MIN=45\n');
const NO_DEFAULTS = release('0.9.5', null);
const ABSENT = { [PIN_FILE]: pinText({ release: '0.9.4', manifest: 'b'.repeat(64), source: 'example-owner/example-system' }) };

/** @typedef {Record<string, string | null>} Files  null: the head has none */

/** A repository of a base and a head commit. @param {import('node:test').TestContext} t @param {Files} base @param {Files} head */
function repo(t, base, head = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-tripwire-2761-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (/** @type {Files} */ files) => {
    for (const [f, text] of Object.entries(files)) {
      if (text === null) fs.rmSync(path.join(dir, f));
      else putAll(dir, { [f]: text });
    }
    sh('git', ['add', '-A']);
    sh('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x', '--allow-empty']);
    return sh('git', ['rev-parse', 'HEAD']).trim();
  };
  sh('git', ['init', '-q']);
  const [b, h] = [commit(base), commit(head)];
  return { base: b, head: h, sh, files: sh('git', ['diff', '--name-only', '--no-renames', b, h]).split('\n').filter(Boolean) };
}

/** The status of the step a car's run wrote, and what it said. @param {ReturnType<typeof repo>} change */
async function run(change) {
  /** @type {Record<string, any>[]} */
  const rows = [];
  /** @type {string[]} */
  const said = [];
  try {
    await checkTripwire({ ...change, car: CAR, train: 7, pr: 9, log: (l) => said.push(l), env: { RT_QUALITY_OFF: '' }, owners: null, prefix: PREFIX, kindOf: pathTrips(WHERE), steps: async () => [], inputs: async () => new Map(), write: async (r) => (rows.push(...r), { ok: true }), now: '2026-12-26T00:00:00Z' });
  } catch (error) {
    said.push(/** @type {Error} */ (error).message);
  }
  return { status: rows.map((r) => r.status).join(), said: said.join('\n') };
}

// protects: [2761-eaff95] a pin that replaces the queue and its policy with no word to the owner, or a routine update stopped for one (integration)
test('a car that changes only the pin trips the policy, and full holds a guarded default changed or unread', async (t) => {
  const routine = repo(t, { ...FULL, ...SOFT }, ROUTINE);
  assert.deepEqual(routine.files, [PIN_FILE]);
  const passed = await run(routine);
  assert.deepEqual([passed.status, /^== tripwire: the merge and review policy \(rational-trains\.pin\); passed on RT_AUTOPILOT=full \(no security change\)/.test(passed.said)], ['done', true], passed.said);

  const held = async (/** @type {Files} */ base, /** @type {Files} */ head, /** @type {RegExp} */ why) => {
    const r = await run(repo(t, base, head));
    assert.equal(r.status, 'open', r.said);
    assert.match(r.said, why);
  };
  await held({ ...FULL, ...SOFT }, GUARDED, /under RT_AUTOPILOT=full, a security change: the release's settings\.defaults\.conf changes RT_AUTOPILOT\. Its step 7:m1 is open/);
  const unread = 'a security change: rational-trains\\.pin changes the release, and its settings\\.defaults\\.conf cannot be read on both sides ';
  await held({ ...FULL, ...SOFT }, ABSENT, new RegExp(`${unread}\\(release 0\\.9\\.4 is not installed on this machine: `));
  await held({ ...FULL, ...ABSENT }, SOFT, new RegExp(`${unread}\\(release 0\\.9\\.4 is not installed`));
  await held({ ...FULL, ...SOFT }, NO_DEFAULTS, new RegExp(`${unread}\\([0-9a-f]{12} names no release that has one\\)`));
  await held({ ...FULL, ...SOFT }, { [PIN_FILE]: 'RT_PIN_RELEASE=latest\n' }, new RegExp(`${unread}\\(rational-trains\\.pin, line 1: `));
  await held({ ...FULL, ...SOFT }, { [PIN_FILE]: null }, new RegExp(unread));
  await held({ [PRODUCT_FILE]: 'RT_AUTOPILOT=soft\n', ...SOFT }, ROUTINE, /it changes the merge and review policy \(rational-trains\.pin\)\. Its step 7:m1 is open/);
});

// protects: [2761-eaff95] the move from a copy to a pin held for the defaults git no longer holds, or passed over a changed one (integration)
test('under full the move from the copy to the pin, and back, compares the copy with the release', async (t) => {
  const copy = { [`${PREFIX}VERSION`]: '0.9.0\n', [`${PREFIX}${DEFAULTS}`]: 'RT_AUTOPILOT=soft\nRT_STEP_CEILING_MIN=30\n', [COPY_FILE]: 'a record\n' };
  const gone = Object.fromEntries(Object.keys(copy).map((f) => [f, null]));
  const status = async (/** @type {Files} */ base, /** @type {Files} */ head) => (await run(repo(t, { ...FULL, ...base }, head))).status;
  assert.deepEqual([await status(copy, { ...gone, ...SOFT }), await status(copy, { ...gone, ...GUARDED })], ['done', 'open']);
  assert.deepEqual([await status(SOFT, { [PIN_FILE]: null, ...copy }), await status(GUARDED, { [PIN_FILE]: null, ...copy })], ['done', 'open']);
});

// protects: [2761-144c78] a pinned product's car judged in the mode of the release that runs the queue, not its base's (integration)
test("a base with a pin gives its own release's RT_AUTOPILOT, its product file first, and soft where the release is unread", (t) => {
  const systemFile = path.join(os.homedir(), 'this-checkout.conf');
  const mode = (/** @type {Files} */ files, /** @type {string} */ here) => {
    fs.writeFileSync(systemFile, `RT_AUTOPILOT=${here}\n`);
    const { base, sh } = repo(t, files);
    return autopilotAt({ base, sh, prefix: PREFIX, systemFile });
  };
  assert.deepEqual([mode(SOFT, 'full'), mode(GUARDED, 'soft')], ['soft', 'full']);
  assert.equal(mode({ ...SOFT, ...FULL }, 'soft'), 'full', "the product file's line wins");
  assert.equal(mode({ ...ABSENT, ...FULL }, 'soft'), 'full', 'and asks for no installed release');
  assert.deepEqual([mode(ABSENT, 'full'), mode(NO_DEFAULTS, 'full')], ['soft', 'soft'], "never this checkout's");
  assert.equal(mode({ [`${PREFIX}VERSION`]: '0.9.0\n', [`${PREFIX}${DEFAULTS}`]: 'RT_AUTOPILOT=soft\n' }, 'full'), 'soft', 'a copy reads its own, as before');
});

// protects: a planned change of the pin that the go was never told trips, or a full train's told it cannot be a security change (unit)
test('a planned touch of the pin predicts the policy trip, one that can be a security change', () => {
  assert.deepEqual(predictTrips({ touches: [PIN_FILE], decisions: null, ...WHERE }), [{ kind: 'policy', path: PIN_FILE }]);
  const [item] = tripwireItems({ plan: { touches: { 21: [PIN_FILE] } }, cars: { 21: { title: 'Update', body: 'The next release.' } }, autopilot: 'full' }, [21], WHERE);
  assert.equal(item.level, 'warn');
  assert.match(item.text, /mid-run if its diff makes a security change/);
});
