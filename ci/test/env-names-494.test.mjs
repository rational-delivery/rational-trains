import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { collect as flagContext } from '../flag-context.mjs';
import { run as semgrep } from '../static/semgrep.mjs';
import { codeFiles } from '../../lib/settings-page.mjs';
import { OLD_SWITCH_PREFIX as OLD, oldSwitchName, readSwitch, SWITCHES, switchName } from '../../lib/env-names.mjs';
import { COPIED } from '../../lib/session-hook-install.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { MIGRATIONS, migrateText } from '../../lib/update-migrations.mjs';
import { qualityOff, record } from '../../quality/record.mjs';
import { refreshTrainStatus } from '../../quality/refresh.mjs';
import { recordRailgun } from '../../quality/railgun.mjs';
import { kickEnv } from '../../train/dispatch.mjs';
import { readPrevious } from '../../train/gate-row.mjs';
import { budgetLine, testWorkers } from '../../train/lane-budget.mjs';
import { storeOf } from '../../train/lease.mjs';
import { readLedger } from '../../train/signal.mjs';
import { journalOf } from '../../train/usage.mjs';

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
/** The same reading under the new name alone and the old name alone. */
const both = (name, value) => [{ [switchName(name)]: value }, { [oldSwitchName(name)]: value }];
const NONE = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const FACT = { startedMs: 1, endedMs: 2, tries: 1, error: null, from: 'live', reading: { read_at: 0.002, five_hour: { left: 50, resets_at: 'x' } }, ageS: 0 };
const SWITCH = new RegExp(`\\b${OLD}(?:${SWITCHES.join('|')})\\b`);

// protects: one release where a machine that still says a switch's old name keeps the behaviour it had
test('#608 readSwitch: RT_<name> when set, else its old name, for every switch', () => {
  for (const name of SWITCHES) {
    assert.equal(readSwitch(name, { [switchName(name)]: 'new' }), 'new');
    assert.equal(readSwitch(name, { [oldSwitchName(name)]: 'old' }), 'old');
    assert.equal(readSwitch(name, { [switchName(name)]: 'new', [oldSwitchName(name)]: 'old' }), 'new');
    assert.equal(readSwitch(name, { [switchName(name)]: '', [oldSwitchName(name)]: '1' }), '', 'an empty new name is set');
    assert.equal(readSwitch(name, {}), undefined);
  }
});

// protects: each reader, through the helper, the same under either name alone
test('#608 each switch reads the same under its old name alone and its new one alone', async () => {
  const home = tmp('rt-608-');
  try {
    for (const env of both('QUALITY_OFF', '1')) {
      assert.equal(qualityOff(env), true);
      assert.deepEqual(await record({ trains: [{}] }, { env, fetchImpl: async () => assert.fail('off') }), { ok: true, skipped: true, written: {} });
      assert.equal(refreshTrainStatus(1, { env, spawnImpl: () => assert.fail('off'), dir: home }), false);
      assert.equal((await recordRailgun({ number: 1, mergedAt: 'x', headRefOid: 'a'.repeat(40) }, { env, recordImpl: () => assert.fail('off') })).skipped, 'quality data off');
      assert.match((await readPrevious(1, { env, read: () => assert.fail('off') })).error, /the journal is off \(RT_QUALITY_OFF=1\)/);
      const spawned = [];
      journalOf({ HOME: home, ...env }, { spawnImpl: (...a) => (spawned.push(a), { on() {}, unref() {} }) })(FACT);
      assert.equal(spawned.length, 0);
      assert.equal(kickEnv({ home, env, kickWaitSeconds: 1 }).RT_QUALITY_OFF, '1', 'a kicked tick keeps it off, by its new name');
    }
    assert.equal(kickEnv({ home, env: {}, kickWaitSeconds: 1 }).RT_QUALITY_OFF, undefined);
    const spawned = [];
    journalOf({ HOME: home }, { spawnImpl: (...a) => (spawned.push(a), { on() {}, unref() {} }) })(FACT);
    assert.equal(spawned.length, 1, 'on, the row is sent');
    for (const env of both('LEASES_OFF', '1')) assert.equal(storeOf({ HOME: home, RT_GCP_PROJECT: 'none', ...env }), null);
    for (const env of both('LEDGER_OFF', '1')) assert.deepEqual(readLedger({ env, spawn: () => assert.fail('off') }), { off: true });
    for (const env of both('TEST_WORKERS', '2')) assert.equal(testWorkers('50%', env, 8), 2);
    fs.mkdirSync(path.join(home, '.config', 'rt-train'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'rt-train', 'dispatch.env'), 'NOT_A_NAME=1\n');
    const load = (env) => () => loadSettings({ env: { HOME: home, ...env }, root: home, probes: NONE }).check();
    assert.throws(load({}), /NOT_A_NAME, which no tool reads/);
    for (const env of both('TEST_REAL_HOME', home)) assert.doesNotThrow(load(env), "the test's own HOME: its local files are not read");

    const git = (args) => {
      const a = args.join(' ');
      if (a === 'branch --show-current') return 'fix/9-hotfix';
      if (a === 'rev-parse HEAD') return 'h'.repeat(40);
      if (a === 'rev-parse --verify origin/main^{commit}') return 'b'.repeat(40);
      if (a === `merge-base HEAD ${'b'.repeat(40)}`) return 'c'.repeat(40);
      if (args[0] === 'cat-file') throw new Error('no registry');
      throw new Error(`unexpected git ${a}`);
    };
    const ask = () => {
      throw new Error('no host');
    };
    for (const env of both('FLAG_BASE', 'origin/main')) assert.deepEqual(flagContext({ env, git, ask, withApprovals: false }).base.from, 'RT_FLAG_BASE');
    for (const env of both('TRAIN', '#999')) assert.equal(flagContext({ env, git, ask, withApprovals: false }).train.issue, 999);

    const missing = path.join(home, 'no-rules-here');
    fs.writeFileSync(path.join(home, '.semgrep.yml'), 'run:\n  - javascript\ntargets:\n  - src\noff:\n');
    for (const env of both('SEMGREP_RULES', missing)) {
      const saved = { ...process.env };
      delete process.env.RT_SEMGREP_RULES;
      delete process.env[`${OLD}SEMGREP_RULES`];
      Object.assign(process.env, env);
      try {
        await assert.rejects(semgrep({ root: home }), (e) => e.message.includes(missing));
      } finally {
        for (const k of ['RT_SEMGREP_RULES', `${OLD}SEMGREP_RULES`]) if (saved[k] === undefined) delete process.env[k];
        Object.assign(process.env, saved);
      }
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// protects: notify.sh, which runs with no node in the watchdog's copy, reads either name in the shell itself
test('#608 notify.sh reads RT_NOTIFY_ENV, else its old name', () => {
  const dir = tmp('rt-608-notify-');
  try {
    const conf = path.join(dir, 'chosen.env');
    fs.writeFileSync(conf, '# no topic here\n');
    const script = path.join(systemRoot(), 'train/notify.sh');
    for (const env of both('NOTIFY_ENV', conf)) {
      const r = spawnSync('bash', [script], { input: 'hi', encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...env } });
      assert.equal(r.status, 2, r.stderr);
      assert.match(r.stderr, new RegExp(`set it in ${conf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a switch a machine's file sets by its old name moves to its new name with the 0.7.18 update
test('#608 the 0.7.18 bridge renames each switch in a file from its old name to its RT_ name', () => {
  const entry = MIGRATIONS.find((m) => m.version === '0.7.18');
  assert.deepEqual(entry?.settings.renamed, SWITCHES.map((s) => [oldSwitchName(s), switchName(s)]));
  const r = migrateText(`${OLD}QUALITY_OFF=1\nRT_LEASES_OFF=1\n${OLD}LEASES_OFF=1\n`, '/x/dispatch.env', /** @type {any} */ (entry).settings);
  assert.equal(r.text, 'RT_QUALITY_OFF=1\nRT_LEASES_OFF=1\n');
});

// protects: the first product's Vite config, on a copy older than #608, still reads the budget from the brief's line
test('#608 the brief line sets both names; a product reading the old name still gets it', () => {
  assert.match(budgetLine({ cores: 8, lanes: 3 }), new RegExp(`^RT_TEST_WORKERS=2 ${OLD}TEST_WORKERS=2 \\(`));
  assert.equal(testWorkers('50%', { [`${OLD}TEST_WORKERS`]: '3' }, 8), 3);
});

// protects: the hook's copy, run outside any checkout, loads every module its loader imports
test('#608 the installed session hook runs from its copy alone', () => {
  assert.ok(COPIED.includes('lib/env-names.mjs'));
  const dir = tmp('rt-608-hook-');
  try {
    const copy = path.join(dir, 'session-hook');
    const lay = (files) => {
      fs.rmSync(copy, { recursive: true, force: true });
      for (const f of files) {
        fs.mkdirSync(path.dirname(path.join(copy, f)), { recursive: true });
        fs.copyFileSync(path.join(systemRoot(), f), path.join(copy, f));
      }
    };
    const start = () => spawnSync(process.execPath, [path.join(copy, 'lib', 'session-hook.mjs'), '--session-start'], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir } });
    lay(COPIED);
    const r = start();
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /ERR_MODULE_NOT_FOUND/);
    lay(COPIED.filter((f) => f !== 'lib/env-names.mjs'));
    assert.match(start().stderr, /ERR_MODULE_NOT_FOUND/, 'the check would see a missing module');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: no reader of a switch outside the helper; the old names live only in env-names.mjs's prefix and notify.sh
test("#608 no system code names a switch's old name but notify.sh", () => {
  const hits = codeFiles(systemRoot())
    .filter((file) => fs.readFileSync(file, 'utf8').split('\n').some((line) => !/^\s*(?:\/\/|#|\*)/.test(line) && SWITCH.test(line)))
    .map((file) => path.relative(systemRoot(), file));
  assert.deepEqual(hits, ['train/notify.sh']);
});
