import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { renderPage, scopeProblems } from '../../lib/settings-page.mjs';
import { ConfigError, googleCloudOff, loadSettings, overridesOf, PRODUCT_FILE, REGISTRY, showLines } from '../../lib/settings.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { LEVELS_BRIDGE, rollbackBridges } from '../../lib/update-migrations.mjs';
import { defaultIo, runChecks } from '../../train/doctor.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { configuredRoles } from '../../train/settings.mjs';
import { migrateProductFile } from '../../train/update-migrate.mjs';
import { copySystem } from './fixtures/product.mjs';

const NO_PROBE = { metadata: () => null, gcloud: () => null, gitRemote: () => null };

/** A folder with `files`, removed after the test. @param {import('node:test').TestContext} t @param {Record<string, string>} [files] */
function folder(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-2158-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  return dir;
}

/** A product file of the team's and a local folder of this machine's. @param {import('node:test').TestContext} t @param {string} team @param {string} [mine] @param {Record<string, string>} [env] */
const settingsOf = (t, team, mine = '', env = {}) => loadSettings({ env, root: null, localDir: folder(t, { 'dispatch.env': mine }), repoRoot: folder(t, { [PRODUCT_FILE]: team }), probes: NO_PROBE });

// protects: [2158-77bfae] a key added with no word on whose it is, a secret the product file could set, or a team key a machine sets that the team cannot
test('[2158-77bfae] every key says whose it is, team or machine; a key without it, a secret of the team and a team key the product file may not set are each refused; the page shows the column', () => {
  assert.deepEqual(REGISTRY.filter((e) => e.scope !== 'team' && e.scope !== 'machine').map((e) => e.variable), []);
  assert.deepEqual(scopeProblems(), []);
  const of = (/** @type {string} */ variable) => /** @type {import('../../lib/settings.mjs').Entry} */ (REGISTRY.find((e) => e.variable === variable));
  const { scope, ...unsaid } = of('GATE_RESERVE_PCT');
  assert.equal(scope, 'team');
  const refused = scopeProblems([/** @type {any} */ (unsaid), { ...of('NTFY_TOKEN'), scope: 'team' }, { ...of('RT_DATASET'), levels: ['local'] }, { ...of('RT_GCP_ACCOUNT'), noOverride: true }]);
  const at = `${systemPrefix().slice(0, -1) || '.'}/lib/settings.mjs`;
  assert.deepEqual(refused, [
    `${at}: GATE_RESERVE_PCT says not whose it is: give it scope: 'team' or 'machine' (#2158)`,
    `${at}: NTFY_TOKEN is a secret, so a machine's, never the product file's`,
    `${at}: RT_DATASET is a team key a local file may set and the product file may not: add the project level`,
    `${at}: RT_GCP_ACCOUNT takes no override, which only a team key is kept from`,
  ]);
  for (const e of REGISTRY.filter((x) => x.secret)) assert.deepEqual([e.variable, e.scope, e.levels.includes('project')], [e.variable, 'machine', false]);
  const page = renderPage().split('\n');
  for (const [variable, levels, whose] of [['GATE_RESERVE_PCT', 'env, local, project, system', 'team'], ['RT_DATASET', 'env, local, project', 'team'], ['NTFY_TOKEN', 'env, local', 'machine'], ['RT_AUTOPILOT', 'project, system', 'team, *no override*']]) {
    assert.ok(page.some((l) => l.startsWith(`| \`${variable}\``) && l.includes(` | ${levels} | `) && l.endsWith(` | ${whose} |`)), `${variable}: ${levels}, ${whose}`);
  }
  const opened = rollbackBridges(LEVELS_BRIDGE, '0.8.3').flatMap((b) => b.names);
  assert.ok(opened.length > 40, `the bridge names the keys this release opened: ${opened.length}`);
  for (const name of opened) assert.deepEqual([name, of(name)?.scope, of(name)?.levels.includes('project')], [name, 'team', true]);
});

// protects: [2158-c9d0fc] a team's value in the product file unread, or a machine's value over it said nowhere: not by --show, the doctor or the start comment
test("[2158-c9d0fc] a team key set in the product file is read there; a local or environment value over it is said by --show, the doctor and the dispatcher's roles; a secret there is refused", (t) => {
  const team = 'DISPATCH_CONDUCTOR_MODEL=claude-team-1\nGATE_RESERVE_PCT=15\nRT_DATASET=team_journal\n';
  const shared = settingsOf(t, team);
  assert.deepEqual(['conductorModel', 'gateReserve', 'dataset'].map((k) => [shared.get(k), shared.resolve(k)?.level]), [['claude-team-1', 'project'], ['15', 'project'], ['team_journal', 'project']]);
  assert.deepEqual(overridesOf(shared), []);

  const mine = settingsOf(t, team, 'DISPATCH_CONDUCTOR_MODEL=claude-mine-1\nGATE_RESERVE_PCT=15\n', { RT_DATASET: 'my_journal' });
  assert.deepEqual(overridesOf(mine).map((o) => [o.variable, o.value, o.level, o.file && path.basename(o.file), o.team]), [['RT_DATASET', 'my_journal', 'env', null, 'team_journal'], ['DISPATCH_CONDUCTOR_MODEL', 'claude-mine-1', 'local', 'dispatch.env', 'claude-team-1']], 'the same value twice is no override');
  const show = (/** @type {string} */ variable) => showLines(mine).find((l) => l.startsWith(`${variable} `));
  assert.match(String(show('DISPATCH_CONDUCTOR_MODEL')), /claude-mine-1 \(local\)\s+from DISPATCH_CONDUCTOR_MODEL in \S+dispatch\.env {2}\(overrides the team's "claude-team-1" in rational-trains\.product\.conf: this machine's own\)$/);
  assert.match(String(show('RT_DATASET')), /my_journal \(env\)\s+from RT_DATASET in the environment {2}\(overrides the team's "team_journal" in rational-trains\.product\.conf: this machine's own\)$/);
  assert.doesNotMatch(String(show('GATE_RESERVE_PCT')), /overrides/);

  const io = defaultIo({ env: { HOME: '/home/u', USER: 'u', RT_PLATFORM_STANDIN: 'linux' }, root: '/home/u/product', read: () => null, exists: () => false, list: () => [], run: () => ({ status: 1, stdout: '', stderr: '' }), settings: () => mine });
  const check = /** @type {import('../../train/doctor/core.mjs').Check} */ (CORE.find((c) => c.id === 'settings.overrides'));
  const rows = runChecks(io, [check]).checks;
  assert.deepEqual(rows.map((r) => [r.level, r.found]), [['warn', 'RT_DATASET is "my_journal" from the environment, over the team\'s "team_journal" in rational-trains.product.conf'], ['warn', 'DISPATCH_CONDUCTOR_MODEL is "claude-mine-1" from dispatch.env, over the team\'s "claude-team-1" in rational-trains.product.conf']]);
  assert.equal(rows[1].fix, "take DISPATCH_CONDUCTOR_MODEL out of dispatch.env to run on the team's value, or change the team's value in rational-trains.product.conf by a pull request");
  assert.deepEqual(runChecks({ ...io, settings: () => shared }, [check]).checks.map((r) => r.level), ['ok']);

  const roles = configuredRoles({ settings: mine });
  assert.equal(roles.conductorModel, 'claude-mine-1');
  const both = `\`node ${systemPrefix()}lib/settings.mjs --show\` on that machine prints both.`;
  assert.equal(roles.overridden, `\n\n**Overridden on ${os.hostname()}** (#2158): \`RT_DATASET\` is set from the environment, over the team's value in \`rational-trains.product.conf\`; ${both}\n\n**Overridden on ${os.hostname()}** (#2158): \`DISPATCH_CONDUCTOR_MODEL\` is set from dispatch.env, over the team's value in \`rational-trains.product.conf\`; ${both}`);
  assert.equal(configuredRoles({ settings: shared }).overridden, undefined);

  const stand = 'stand-in-ntfy-2158';
  assert.throws(() => settingsOf(t, `NTFY_TOKEN=${stand}\n`).check(), (/** @type {any} */ e) => e instanceof ConfigError && e.variable === 'NTFY_TOKEN' && /a setting of the local level/.test(e.message) && !e.message.includes(stand));
});

/** A product holding the system's copy, its product file `team`, read by a child as a tick would. @param {import('node:test').TestContext} t @param {string} team */
function product(t, team) {
  const dir = folder(t, { [PRODUCT_FILE]: team });
  fs.mkdirSync(path.join(dir, '.git'));
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  return dir;
}
const PICK = `import fs from 'node:fs';
const [journal, lease] = await Promise.all([import(process.argv[1] + '/quality/journal.mjs'), import(process.argv[1] + '/train/lease.mjs')]);
const store = lease.storeOf(process.env);
process.stdout.write(JSON.stringify([journal.writeStore(), fs.existsSync(lease.leasesFile(process.env)) ? 'sqlite' : store ? 'gcs' : 'none']));`;

// protects: [2158-c9d0fc] a deployment whose product file turns Google Cloud off still writing BigQuery and taking Cloud Storage leases, or an operator's own project over it ignored
test('[2158-c9d0fc] RT_GCP_PROJECT=none in the product file alone picks the SQLite journal and the local leases; the environment and a local file still override it, and the updater reads it the same', (t) => {
  const off = product(t, 'RT_GCP_PROJECT=none\n');
  /** @param {Record<string, string>} env @param {string} [local] */
  const picked = (env, local = '') => {
    const home = folder(t, { '.config/rt-train/dispatch.env': local });
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'RT_GCP_PROJECT'));
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', PICK, path.join(off, 'rational-trains')], { cwd: off, encoding: 'utf8', env: { ...base, HOME: home, RT_PRODUCT_ROOT: off, RT_LEASES_OFF: '', ...env }, timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.deepEqual(picked({}), ['sqlite', 'sqlite'], 'the product file alone');
  assert.deepEqual(picked({ RT_GCP_PROJECT: 'mine-project-1' }), ['bigquery', 'gcs'], "the environment's project over it");
  assert.deepEqual(picked({}, 'RT_GCP_PROJECT=mine-project-1\n'), ['bigquery', 'gcs'], "a local file's project over it");
  assert.equal(googleCloudOff(settingsOf(t, 'RT_GCP_PROJECT=team-project-1\n', '', { RT_GCP_PROJECT: 'none' })), true, "the environment's none over the team's project");

  const kept = (/** @type {Record<string, string>} */ env, /** @type {string} */ local) => {
    const root = folder(t, { [PRODUCT_FILE]: 'RT_GCP_PROJECT=none\n', 'rational-trains.env': local });
    return migrateProductFile({ root, from: '0.7.17', to: '0.7.18', env: { HOME: folder(t), ...env } })?.text.includes('RT_RUNNER_REPOSITORY=') ?? false;
  };
  assert.deepEqual([kept({}, ''), kept({ RT_GCP_PROJECT: 'mine-project-1' }, ''), kept({}, 'RT_GCP_PROJECT=mine-project-1\n')], [false, true, true], "the updater's bootstrap reader: the product file's none, then this machine's project over it");
});
