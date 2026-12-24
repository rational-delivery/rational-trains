import { NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { RUNTIME_PERMISSIONS } from '../../lib/gcloud.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { TABLES } from '../../quality/journal-check.mjs';
import { step as deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { APIS, itemsOf, NEEDS, namesOf, OWNER, step, UNREAD, viewsIn } from '../../train/setup/steps/50-cloud.mjs';
import { NO_BILLING_ROWS } from '../../lib/config.mjs';
import { BILLING_VIEWS } from '../../quality/billing.mjs';

const MISSING = 'missing: its command is listed after these lines, then run this step again';
import { main } from '../../train/setup/wizard.mjs';
import { standIn } from '../../ci/test/fixtures/bigquery-tables.mjs';

const P = 'acme-trains-1';
const D = 'rational_trains';
const R = 'europe-central2';
const N = namesOf(P, D, R, 'rt-tools');
const VIEWS = viewsIn(systemRoot());
const WRITES = ['create', 'enable', 'mk', 'add-iam-policy-binding', 'query', 'link', 'login'];
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const HOME = tmp('setup-cloud-home-');
const SCHEMA = /^GRANT `([^`]+)` ON SCHEMA `([^`.]+)\.([^`.]+)` TO "serviceAccount:([^"]+)"$/;
const owned = (argv, who = OWNER) => ['env', `CLOUDSDK_CORE_ACCOUNT=${who}`, ...argv];
const bare = (argv) => (argv[0] === 'env' ? argv.slice(2) : argv);
const isGrant = (c) => bare(c.argv).includes('add-iam-policy-binding') || (bare(c.argv)[0] === 'bq' && c.argv.includes('query'));

const GRANTS = itemsOf(N, { home: HOME, system: systemRoot() })
  .flatMap((i) => i.commands)
  .filter(isGrant)
  .map((c) => {
    if (c.argv[0] === 'bq') {
      const [, role, project, dataset, who] = SCHEMA.exec(c.argv.at(-1));
      return `${project}:${dataset}|${role}|${who}`;
    }
    const flag = (name) => c.argv.find((a) => a.startsWith(`--${name}=`)).split('=')[1];
    return `${c.argv[c.argv.indexOf('add-iam-policy-binding') + 1]}|${flag('role')}|${flag('member').replace(/^serviceAccount:/, '')}`;
  });

const everything = () => ({
  project: true,
  billing: true,
  apis: [...APIS],
  there: new Set(['agent', 'tester', 'dataset', 'locks', 'reports', 'staging', 'repository']),
  listed: [...TABLES, ...VIEWS],
  grants: new Set(GRANTS),
  signedIn: true,
});
const nothing = () => ({ project: false, billing: false, apis: [], there: new Set(), listed: [], grants: new Set(), signedIn: false });

function cloud(world, { policies = true } = {}) {
  const calls = [];
  const keyOf = (name) => Object.entries(N).find(([, v]) => v === name)?.[0];
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
  const policyOf = (name) => {
    const bindings = new Map();
    for (const g of world.grants) {
      const [on, role, who] = g.split('|');
      const key = world.conditional?.has(g) ? `${role}|if` : role;
      if (on === name) bindings.set(key, [...(bindings.get(key) ?? []), `serviceAccount:${who}`]);
    }
    const condition = { title: 'until', expression: 'request.time < timestamp("2020-01-01T00:00:00Z")' };
    return [...bindings].map(([key, members]) => ({ role: key.split('|')[0], members, ...(key.endsWith('|if') && { condition }) }));
  };
  /** A table or view `bq show` names, as the stand-in holds it; null for the dataset. @param {string} shown */
  const shownTable = (shown) => {
    if (!(/\.\w+$/.test(shown) && shown.split('.').length === 2 && shown.includes(':') && !shown.endsWith(N.dataset))) return null;
    const missing = { status: 1, stdout: `BigQuery error in show operation: Not found: Table ${shown}`, stderr: '' };
    if (!shown.startsWith(`${N.dataset}.`)) return (world.exports ?? []).map((t) => t.replace('.', ':')).includes(shown) ? ok('{}') : missing;
    const view = shown.slice(N.dataset.length + 1);
    const query = BILLING_VIEWS.includes(view) ? (world.billViews ?? `SELECT * FROM ${NO_BILLING_ROWS}`) : 'SELECT 1';
    return world.listed.includes(view) ? ok(JSON.stringify({ view: { query } })) : missing;
  };
  const run = (file, args) => {
    calls.push([file, ...args]);
    const after = (word) => args[args.indexOf(word) + 1];
    if (file === 'bash') return world.listed.push(...(args.includes('--tables') ? TABLES : VIEWS)), ok();
    if (file === 'bq' && args.includes('mk')) return world.there.add('dataset'), ok();
    if (file === 'bq' && args.includes('ls')) return world.ls ?? ok(JSON.stringify(world.listed.map((tableId) => ({ tableReference: { tableId } }))));
    if (file === 'bq' && args.includes('show')) {
      const table = shownTable(args.at(-1));
      if (table) return table;
      if (!world.there.has('dataset')) return { status: 1, stdout: `BigQuery error in show operation: Not found: Dataset ${N.dataset}`, stderr: '' };
      const access = policyOf(N.dataset).flatMap((b) => b.members.map((m) => ({ role: b.role === 'roles/bigquery.dataEditor' ? 'WRITER' : b.role, userByEmail: m.split(':')[1], ...(b.condition && { condition: b.condition }) })));
      return ok(JSON.stringify({ access }));
    }
    if (args[0] === 'projects' && args[1] === 'describe') return world.project ? ok('ACTIVE\n') : { status: 1, stdout: '', stderr: `ERROR: (gcloud.projects.describe) PERMISSION_DENIED: [${P}] (or it may not exist)` };
    if (args[0] === 'billing') return ok(world.billing ? 'True\n' : 'False\n');
    if (args[0] === 'auth' && args[1] === 'list') return ok(world.signedIn ? `${N.agent}\n` : '');
    if (args[0] === 'auth' && args[1] === 'print-access-token') return (args[2] ? world.signedIn : world.token) ? ok('ya29.stand-in\n') : { status: 1, stdout: '', stderr: 'ERROR: no credentialed account' };
    if (args[0] === 'config' && args[1] === 'get-value' && args[2] === 'account') return ok(`${world.active ?? ''}\n`);
    if (args[0] === 'config' && args[1] === 'configurations') return ok(JSON.stringify(world.configurations ?? []));
    if (args[0] === 'auth' && args[1] === 'login') return (world.signedIn = true), ok();
    if (args[0] === 'services' && args[1] === 'list') return ok(world.apis.join('\n'));
    if (args[0] === 'services' && args[1] === 'enable') return world.apis.push(...APIS), ok();
    if (args[0] === 'iam' && args[1] === 'roles') {
      if (/^(projects|organizations)\//.test(args[3])) return { status: 1, stdout: '', stderr: "ERROR: (gcloud.iam.roles.describe) Invalid value for [ROLE_ID]: The role id should not include any 'projects/' or 'organizations/' prefix." };
      const scope = args.find((a) => /^--(project|organization)=/.test(a));
      const name = scope ? `${scope.slice(2).replace('=', 's/')}/roles/${args[3]}` : args[3];
      const held = { ...NEEDS, ...world.roles }[name];
      return held ? ok(JSON.stringify({ name, includedPermissions: held })) : { status: 1, stdout: '', stderr: 'ERROR: PERMISSION_DENIED: 403' };
    }
    if (args.includes('get-iam-policy')) return policies ? ok(JSON.stringify({ bindings: policyOf(after('get-iam-policy')) })) : { status: 1, stdout: '', stderr: 'ERROR: PERMISSION_DENIED: 403' };
    if (args.includes('create')) return world.there.add(keyOf(after('create'))), ok();
    if (args.includes('describe')) return world.there.has(keyOf(after('describe'))) ? ok('name\n') : { status: 1, stdout: '', stderr: 'ERROR: NOT_FOUND: 404' };
    return assert.fail(`not a command of the step: ${[file, ...args].join(' ')}`);
  };
  const reading = (file, args) => (/'legacy_repo'/.test(args.at(-1)) ? ok(JSON.stringify([world.legacy].filter(Boolean).map((value) => ({ value })))) : run(file, args));
  return { run: reading, calls, writes: () => calls.filter((c) => c[0] === 'bash' || c.some((a) => WRITES.includes(a))) };
}

// #556: an unset account is written by the step; these tests read the cloud alone.
function wizard(world, { env = { RT_GCP_PROJECT: P, RT_DATASET: D, RT_GCP_ACCOUNT: N.agent }, root = systemRoot(), tty = false, yes = () => false, policies } = {}) {
  const said = [];
  const asked = [];
  const box = cloud(world, { policies });
  const io = {
    root,
    home: HOME,
    env,
    dryRun: false,
    tty,
    run: box.run,
    gh: () => assert.fail('gh was asked'),
    say: (line) => said.push(line),
    ask: async (question) => (asked.push(question), yes(question)),
    settings: () => loadSettings({ env, root: null, localDir: null, repoRoot: process.env.HOME }),
  };
  return { io, said, asked, box, run: (argv) => main(argv, { io, steps: [step] }) };
}

const SCRIPT = 'cloud.script';
const offered = (said) => JSON.parse(said.at(-1)).steps[0].commands;
const planned = (said) => offered(said).filter((c) => c.name !== SCRIPT);

// protects: local mode reads and makes nothing in Google Cloud
test('#201 in local mode the step prints one ➖ line and runs nothing', async () => {
  const w = wizard(nothing(), { env: { RT_GCP_PROJECT: 'none' } });
  assert.equal(await w.run(['--confirm']), 0, w.said.join('\n'));
  assert.deepEqual(w.said.slice(1, -4), ['➖ local mode: no Google Cloud to read or make']);
  assert.deepEqual(w.box.calls, []);
});

// protects: billing, identities, the dataset, the image repository and every grant stay the owner's, printed in README order and never run
test('#201 #591 a project lacking everything: person lines for billing, the identities, the dataset, the image repository and every grant, terminal for the rest, in order', async () => {
  const w = wizard(nothing());
  assert.equal(await w.run(['--confirm', '--json']), 1);
  const commands = planned(w.said);
  const terminal = ['apis', 'agent-login', 'tables', 'views', 'locks', 'reports', 'staging'];
  assert.deepEqual(
    commands.map((c) => c.name.slice('cloud.'.length)),
    ['project', 'billing', 'apis', 'agent', 'agent-key', 'agent-login', 'agent-jobs', 'dataset', 'agent-dataset', 'tables', 'views', 'locks', 'agent-locks', 'reports', 'repository', 'staging',
      'tester', 'tester-logs', 'tester-repository', 'tester-staging', 'tester-reports', 'tester-dataset', 'agent-builds', 'agent-logs', 'agent-tester', 'agent-staging', 'agent-reports', 'agent-repository',
      'agent-run', 'agent-run-reads', 'agent-vertex', 'agent-secrets'],
  );
  for (const c of commands) assert.equal(c.kind, terminal.includes(c.name.slice('cloud.'.length)) ? 'terminal' : 'person', c.name);
  assert.equal(commands.filter((c) => isGrant(c) && c.kind === 'person').length, GRANTS.length);
  assert.ok(commands.filter((c) => c.kind === 'terminal').every((c) => /only from your own terminal/.test(c.result)), 'without a TTY nothing runs');
  assert.ok(commands.filter((c) => c.kind === 'person').every((c) => /never the wizard's/.test(c.result)));
  assert.deepEqual(w.box.writes(), []);
  assert.deepEqual(w.asked, []);
  const buckets = commands.filter((c) => c.argv.includes('buckets') && c.argv.includes('create'));
  assert.equal(buckets.length, 3);
  for (const b of buckets) assert.ok(['--uniform-bucket-level-access', '--public-access-prevention', '--location=europe-central2'].every((f) => b.argv.includes(f)), b.name);
});

// protects: the dataset grants are BigQuery's GRANT ON SCHEMA, never the allowlisted bq add-iam-policy-binding
test('#554 each dataset grant is one GRANT ON SCHEMA query in the dataset\'s location, printed for the person', async () => {
  const w = wizard(nothing());
  await w.run(['--confirm', '--json']);
  const commands = planned(w.said);
  const query = (who) => ['bq', `--project_id=${P}`, '--location=EU', 'query', '--use_legacy_sql=false', `GRANT \`roles/bigquery.dataEditor\` ON SCHEMA \`${P}.${D}\` TO "serviceAccount:${who}"`];
  assert.deepEqual(commands.filter((c) => /-dataset$/.test(c.name) && c.kind === 'person').map((c) => [c.name, c.argv]), [['cloud.agent-dataset', owned(query(N.agent))], ['cloud.tester-dataset', owned(query(N.tester))]]);
  assert.ok(!commands.some((c) => c.argv[0] === 'bq' && c.argv.includes('add-iam-policy-binding')));
  assert.equal(bare(commands.find((c) => c.name === 'cloud.dataset').argv)[1], '--location=EU');
});

// protects: a terminal command runs on its own y alone, a person's is never asked, and the step reads again after
test('#201 on a TTY each terminal command runs only after its own y, and the step reads everything again', async () => {
  const world = everything();
  for (const t of ['locks', 'reports']) world.there.delete(t);
  world.grants = new Set(GRANTS.filter((g) => !g.startsWith(N.locks) && !g.startsWith(N.reports)));
  const w = wizard(world, { tty: true, yes: (q) => q.startsWith('Run it now?') || q.includes(N.locks) });
  assert.equal(await w.run(['--confirm']), 1);
  assert.equal(w.asked.length, 3, w.asked.join('\n'));
  assert.deepEqual(w.box.writes(), [['gcloud', 'storage', 'buckets', 'create', N.locks, `--project=${P}`, '--location=europe-central2', '--uniform-bucket-level-access', '--public-access-prevention']]);
  const text = w.said.join('\n');
  const again = text.slice(text.indexOf('after the commands, read again:'));
  assert.ok(again.length < text.length, text);
  assert.match(again, new RegExp(`✅ the bucket ${N.locks}\\n`));
  assert.match(again, new RegExp(`❌ the bucket ${N.reports}: still missing: run this step again for its command`));
  assert.match(again, /❌ claude-agent: roles\/storage\.objectUser on gs:\/\/acme-trains-1-train-locks: still missing/);
  assert.match(text.slice(0, text.indexOf('after the commands')), new RegExp(`❌ the bucket ${N.locks}: ${MISSING}`));
});

// protects: the test runner's account and each of its and the agent's bindings are planned, and a full project reads ✅
test('#201 the journal and the lock bucket without a test runner; then a project with all of it reads ✅', async () => {
  const world = everything();
  for (const t of ['tester', 'reports', 'staging', 'repository']) world.there.delete(t);
  world.grants = new Set(GRANTS.filter((g) => !g.includes(N.tester) && !/cloudbuild|logging|test-reports|rt-tools/.test(g)));
  const w = wizard(world);
  assert.equal(await w.run(['--json']), 1);
  const commands = planned(w.said).map((c) => [c.name.slice('cloud.'.length), c.kind]);
  assert.deepEqual(commands, [
    ['reports', 'terminal'], ['repository', 'person'], ['staging', 'terminal'], ['tester', 'person'],
    ...['tester-logs', 'tester-repository', 'tester-staging', 'tester-reports', 'tester-dataset', 'agent-builds', 'agent-logs', 'agent-tester', 'agent-staging', 'agent-reports', 'agent-repository'].map((id) => [id, 'person']),
  ]);
  const repository = planned(w.said).find((c) => c.name === 'cloud.repository').argv;
  assert.deepEqual(repository.slice(0, 8), owned(['gcloud', 'artifacts', 'repositories', 'create', 'rt-tools', '--repository-format=docker']));

  const all = wizard(everything());
  assert.equal(await all.run([]), 0, all.said.join('\n'));
  const lines = all.said.slice(1, -4);
  assert.equal(lines.length, itemsOf(N, { home: HOME, system: systemRoot() }).length);
  assert.ok(lines.every((l) => l.startsWith('✅ ')), lines.join('\n'));
  assert.match(all.said.at(-4), /^finished: no ❌ in cloud$/);
});

// protects: the wizard's readback passing cost views that read another bill than RT_BILLING_EXPORT's, or an export no one can read
test('#1986 the views read back as RT_BILLING_EXPORT says: none, a table read, and a table not read', async () => {
  const table = `${P}.cost_export.gcp_billing_export_v1_0A`;
  const env = (/** @type {string | null} */ billing) => ({ RT_GCP_PROJECT: P, RT_DATASET: D, RT_GCP_ACCOUNT: N.agent, RT_REPO_OWNER: NAMES_ENV.RT_REPO_OWNER, RT_REPO_NAME: NAMES_ENV.RT_REPO_NAME, ...(billing ? { RT_BILLING_EXPORT: billing } : {}) });
  const lineOf = async (/** @type {any} */ world, /** @type {string | null} */ billing, /** @type {RegExp} */ what) => {
    const w = wizard(world, { env: env(billing) });
    await w.run([]);
    return w.said.find((l) => what.test(l)) ?? `none of:\n${w.said.join('\n')}`;
  };
  const views = new RegExp(`its ${VIEWS.length} views`);
  assert.match(await lineOf(everything(), 'none', views), /^✅ /);
  assert.match(await lineOf(everything(), null, views), /^✅ /);
  assert.ok(!(await lineOf(everything(), 'none', /billing export your settings name/)).startsWith('✅'), 'with none there is no export to read');
  assert.match(await lineOf({ ...everything(), billViews: `SELECT * FROM \`${table}\`` }, 'none', views), /^❌ its \d+ views: missing/, 'views of a bill read where the setting says none');

  const read = { ...everything(), exports: [table], billViews: `SELECT * FROM \`${table}\`` };
  assert.match(await lineOf(read, table, views), /^✅ /);
  assert.match(await lineOf(read, table, /the billing export your settings name/), new RegExp(`^✅ the billing export your settings name, ${table.replaceAll('.', '\\.')}, read by this account$`));

  const unread = { ...everything(), exports: [] };
  assert.match(await lineOf(unread, table, /the billing export your settings name/), /^❌ .*: missing: the bill's table is made by Google Cloud's billing export .* or set `RT_BILLING_EXPORT=none`/);
  assert.match(await lineOf(unread, table, views), /^✅ /, 'its views say the cost is not read, as setup.sh makes them');
  assert.match(await lineOf({ ...unread, billViews: `SELECT * FROM \`${table}\`` }, table, views), /^❌ /, 'views that read a table no one reads');

  const shared = { ...everything(), billViews: `SELECT * FROM \`${table}\``, legacy: 'example-owner/first-product' };
  assert.match(await lineOf(shared, 'none', views), /^✅ /, "#2681: another deployment's views read its bill, not this one's");
  assert.match(await lineOf({ ...shared, legacy: REPO }, 'none', views), /^❌ /, 'its own views are held to its own setting');
});

// protects: a policy this account cannot read is never taken for a missing grant
test('#201 an unreadable policy is ❌ and plans no grant', async () => {
  const w = wizard(everything(), { policies: false });
  assert.equal(await w.run(['--json']), 1);
  const steps = JSON.parse(w.said.at(-1)).steps[0];
  assert.deepEqual(steps.commands, []);
  assert.ok(steps.lines.some((l) => /claude-agent: roles\/bigquery\.jobUser on the project: not read/.test(l.text)));
  assert.ok(steps.lines.some((l) => l.mark === '✅' && /the bucket gs:\/\/acme-trains-1_cloudbuild$/.test(l.text)));
});

// protects: a binding held only under a condition, the dataset's too, is never read as granted and plans no grant
test('#364 a conditional binding reads not read and plans no grant', async () => {
  const world = everything();
  world.conditional = new Set(GRANTS.filter((g) => g.endsWith(`roles/bigquery.jobUser|${N.agent}`) || g.startsWith(`${N.dataset}|roles/bigquery.dataEditor|${N.tester}`)));
  assert.equal(world.conditional.size, 2);
  const w = wizard(world);
  assert.equal(await w.run(['--json']), 1);
  const steps = JSON.parse(w.said.at(-1)).steps[0];
  assert.deepEqual(steps.commands, []);
  assert.deepEqual(
    steps.lines.filter((l) => l.mark === '❌').map((l) => l.text),
    [`claude-agent: roles/bigquery.jobUser on the project: ${UNREAD}`, `ci-tester: roles/bigquery.dataEditor on ${N.dataset}: ${UNREAD}`],
  );
});

const swap = (world, from, to) => (world.grants.delete(from), to.forEach((g) => world.grants.add(g)));
const ROLES = { 'roles/storage.objectAdmin': ['storage.objects.create', 'storage.objects.delete', 'storage.objects.get', 'storage.objects.list'], 'roles/storage.legacyBucketReader': ['storage.buckets.get', 'storage.objects.list'], 'roles/viewer': ['bigquery.jobs.create', 'logging.logEntries.list'] };

// protects: a broader role that holds the permissions reads ✅, on the resource or the project above it
test('#440 objectAdmin for objectCreator, Viewer on the project for Job User, objectAdmin with legacyBucketReader for legacyBucketWriter: all ✅', async () => {
  const world = { ...everything(), roles: ROLES };
  swap(world, `${N.reports}|roles/storage.objectCreator|${N.tester}`, [`${N.reports}|roles/storage.objectAdmin|${N.tester}`]);
  swap(world, `${P}|roles/bigquery.jobUser|${N.agent}`, [`${P}|roles/viewer|${N.agent}`]);
  swap(world, `${N.staging}|roles/storage.legacyBucketWriter|${N.agent}`, [`${N.staging}|roles/storage.objectAdmin|${N.agent}`, `${N.staging}|roles/storage.legacyBucketReader|${N.agent}`]);
  swap(world, `${N.locks}|roles/storage.objectUser|${N.agent}`, [`${P}|roles/storage.objectAdmin|${N.agent}`]);
  const w = wizard(world);
  assert.equal(await w.run([]), 0, w.said.join('\n'));
  assert.ok(w.said.slice(1, -4).every((l) => l.startsWith('✅ ')), w.said.join('\n'));
});

// protects: a real gap still names the narrowest role's grant, and a role whose permissions cannot be read plans none
test('#440 a gap no role covers is ❌ with its grant; an unreadable custom role is not read', async () => {
  const world = { ...everything(), roles: ROLES };
  swap(world, `${N.reports}|roles/storage.objectCreator|${N.tester}`, [`${N.reports}|roles/storage.legacyBucketReader|${N.tester}`]);
  swap(world, `${N.staging}|roles/storage.legacyBucketWriter|${N.agent}`, [`${N.staging}|projects/${P}/roles/stager|${N.agent}`]);
  const w = wizard(world);
  assert.equal(await w.run(['--json']), 1);
  const steps = JSON.parse(w.said.at(-1)).steps[0];
  assert.deepEqual(
    steps.lines.filter((l) => l.mark === '❌').map((l) => l.text),
    [`ci-tester: roles/storage.objectCreator on ${N.reports}: ${MISSING}`, `claude-agent: roles/storage.legacyBucketWriter on ${N.staging}: ${UNREAD}`],
  );
  assert.deepEqual(steps.commands.filter((c) => c.name !== SCRIPT).map((c) => c.argv), [owned(['gcloud', 'storage', 'buckets', 'add-iam-policy-binding', N.reports, `--member=serviceAccount:${N.tester}`, '--role=roles/storage.objectCreator'])]);
});

// protects: a custom role is described by its short id and its scope, and covers what it holds (#540)
test("#540 a project's and an organization's custom role covering the permissions read ✅", async () => {
  const stager = `projects/${P}/roles/stager`;
  const locker = 'organizations/1234/roles/locker';
  const world = { ...everything(), roles: { [stager]: NEEDS['roles/storage.legacyBucketWriter'], [locker]: NEEDS['roles/storage.objectUser'] } };
  swap(world, `${N.staging}|roles/storage.legacyBucketWriter|${N.agent}`, [`${N.staging}|${stager}|${N.agent}`]);
  swap(world, `${N.locks}|roles/storage.objectUser|${N.agent}`, [`${P}|${locker}|${N.agent}`]);
  const w = wizard(world);
  assert.equal(await w.run([]), 0, w.said.join('\n'));
  const described = w.box.calls.filter((c) => c[2] === 'roles').map((c) => c.slice(4, -1).join(' '));
  for (const call of [`stager --project=${P}`, 'locker --organization=1234']) assert.ok(described.includes(call), described.join('\n'));
});

// protects: the agent's Vertex and Gemini job roles are proposed whatever RT_CAR_REVIEWERS names (#540)
test('#540 with RT_CAR_REVIEWERS=sonnet the step still proposes roles/aiplatform.user and the Gemini job roles', async () => {
  const world = everything();
  world.grants = new Set(GRANTS.filter((g) => !/\|roles\/(run|aiplatform)\./.test(g)));
  const w = wizard(world, { env: { RT_GCP_PROJECT: P, RT_DATASET: D, RT_GCP_ACCOUNT: N.agent, RT_CAR_REVIEWERS: 'sonnet' } });
  assert.equal(await w.run(['--json']), 1);
  assert.deepEqual(planned(w.said).map((c) => c.argv.find((a) => a.startsWith('--role='))), ['--role=roles/run.jobsExecutorWithOverrides', '--role=roles/run.viewer', '--role=roles/aiplatform.user']);
});

// protects: an answered account is written once the commands make the agent ready, and its ❌ stands until then (#540)
test('#540 after the agent signs in the step writes RT_GCP_ACCOUNT; while it cannot, the step ends ❌ with it unwritten', async () => {
  const root = fs.realpathSync(tmp('setup-cloud-account-'));
  fs.mkdirSync(path.join(root, '.git'));
  fs.symlinkSync(systemRoot(), path.join(root, SYSTEM_FOLDER));
  const answers = path.join(root, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ 'cloud.gcpAccount': N.agent }));
  const env = { RT_GCP_PROJECT: P, RT_DATASET: D };
  const settings = () => loadSettings({ env, root, repoRoot: root, localDir: null });
  const run = async (world, yes) => {
    const w = wizard(world, { env, root, tty: true, yes });
    w.io.settings = settings;
    return { status: await w.run(['--confirm', '--answers', answers]), said: w.said };
  };
  const fetched = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ permissions: [...RUNTIME_PERMISSIONS] }) });
  try {
    const locks = { ...everything(), signedIn: false };
    locks.there.delete('locks');
    const waiting = await run(locks, (q) => q.includes(N.locks));
    assert.equal(waiting.status, 1);
    const after = waiting.said.slice(waiting.said.indexOf('after the commands, read again:'));
    assert.match(after.find((l) => l.includes('not saved yet')) ?? '', new RegExp(`^❌ the account the trains run as is not saved yet: ${N.agent} first needs .*signed in on this machine.*: the commands this step offers make them, then run this step again$`));
    assert.equal(settings().get('gcpAccount'), null);

    const signed = await run({ ...everything(), signedIn: false }, (q) => q.includes('auth login'));
    assert.equal(signed.status, 0, signed.said.join('\n'));
    assert.ok(signed.said.includes(`✅ read back: the trains run as ${N.agent}`), signed.said.join('\n'));
    assert.equal(settings().get('gcpAccount'), N.agent);
  } finally {
    globalThis.fetch = fetched;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// protects: under --root the journal is made by that checkout's own setup.sh, tables and views, and a checkout with no copy is ❌
test('#364 the tables and views come from the --root checkout, and a checkout with no copy is ❌', async () => {
  const other = tmp('setup-cloud-root-');
  const bare = tmp('setup-cloud-bare-');
  try {
    for (const f of ['train/dispatch.sh', 'quality/setup.sh', 'quality/schema/t_only.json', 'quality/views/v_only.sql']) {
      fs.mkdirSync(path.dirname(path.join(other, f)), { recursive: true });
      fs.writeFileSync(path.join(other, f), '');
    }
    const w = wizard(nothing(), { root: other });
    assert.equal(await w.run(['--json']), 1);
    const steps = JSON.parse(w.said.at(-1)).steps[0];
    const setup = path.join(other, 'quality', 'setup.sh');
    assert.deepEqual(steps.commands.filter((c) => c.argv[0] === 'bash' && c.name !== SCRIPT).map((c) => c.argv), [['bash', setup, '--tables'], ['bash', setup, '--views']]);
    for (const what of ["the records' 1 tables", 'its 1 views']) assert.ok(steps.lines.some((l) => l.text === `${what}: ${MISSING}`), JSON.stringify(steps.lines));

    const none = wizard(nothing(), { root: bare });
    assert.equal(await none.run(['--json']), 1);
    const refused = JSON.parse(none.said.at(-1)).steps[0];
    assert.deepEqual(refused.commands, []);
    assert.deepEqual(refused.lines.map((l) => [l.mark, l.text]), [['❌', "your product's folder holds no copy of Rational Trains in a rational-trains folder, whose own scripts make the tables and views of the trains' records: `node <a copy of Rational Trains>/train/setup/bootstrap.mjs --root <your product's folder>` puts one there, then run this step again"]]);
    assert.deepEqual(none.box.calls, []);
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
    fs.rmSync(bare, { recursive: true, force: true });
  }
});

// protects: a dataset the active account cannot make handed to the wizard's terminal run, where bq mk fails on its permission
test('#591 a missing dataset is the person\'s, unless testIamPermissions as gcloud\'s active account holds bigquery.datasets.create', async () => {
  const fetched = globalThis.fetch;
  const asked = [];
  const answer = (held) => (globalThis.fetch = async (url, o) => (asked.push([String(url), JSON.parse(o.body).permissions]), { ok: true, json: async () => ({ permissions: held }) }));
  const kind = async (world) => {
    world.there.delete('dataset');
    const w = wizard(world);
    await w.run(['--json']);
    return { kind: planned(w.said).find((c) => c.name === 'cloud.dataset').kind, tokens: w.box.calls.filter((c) => c.includes('print-access-token')) };
  };
  try {
    answer([]);
    assert.equal((await kind({ ...everything(), token: true })).kind, 'person');
    assert.equal((await kind({ ...everything(), token: false })).kind, 'person', 'no token: not shown to hold it');
    answer(['bigquery.datasets.create']);
    const holds = await kind({ ...everything(), token: true });
    assert.equal(holds.kind, 'terminal');
    assert.deepEqual(holds.tokens, [['gcloud', 'auth', 'print-access-token']], "the active account's own token, never RT_GCP_ACCOUNT's");
    assert.deepEqual(asked.at(-1), [`https://cloudresourcemanager.googleapis.com/v1/projects/${P}:testIamPermissions`, ['bigquery.datasets.create']]);
    asked.length = 0;
    assert.equal((await kind({ ...nothing(), token: true })).kind, 'person');
    assert.deepEqual(asked, [], 'no project: nothing asked');
  } finally {
    globalThis.fetch = fetched;
  }
});

// protects: the image repository handed to the wizard's terminal run, where gcloud failed with IAM_PERMISSION_DENIED
test("#675 a missing image repository is the person's, unless testIamPermissions as gcloud's active account holds artifactregistry.repositories.create", async () => {
  const fetched = globalThis.fetch;
  const asked = [];
  const kind = async (held) => {
    globalThis.fetch = async (url, o) => (asked.push(JSON.parse(o.body).permissions), { ok: true, json: async () => ({ permissions: held }) });
    const world = { ...everything(), token: true };
    world.there.delete('repository');
    const w = wizard(world);
    await w.run(['--json']);
    return planned(w.said).find((c) => c.name === 'cloud.repository').kind;
  };
  try {
    assert.equal(await kind([]), 'person');
    assert.equal(await kind(['bigquery.datasets.create']), 'person');
    assert.equal(await kind(['artifactregistry.repositories.create']), 'terminal');
    assert.deepEqual(asked.at(-1), ['artifactregistry.repositories.create']);
  } finally {
    globalThis.fetch = fetched;
  }
});

// protects: ci-tester's grants read not readable on a run that cannot read the project's policy, so the first pass left them out
test("#677 a missing ci-tester's grants, its dataset's among them, are planned even where the project's policy is not readable", async () => {
  const world = everything();
  world.there.delete('tester');
  world.grants = new Set(GRANTS.filter((g) => !g.includes(N.tester)));
  const w = wizard(world, { policies: false });
  assert.equal(await w.run(['--json']), 1);
  const commands = planned(w.said).map((c) => [c.name.slice('cloud.'.length), c.kind]);
  assert.deepEqual(commands, ['tester', 'tester-logs', 'tester-repository', 'tester-staging', 'tester-reports', 'tester-dataset', 'agent-tester'].map((id) => [id, 'person']));
});

// protects: an empty dataset read as a refusal, which hid the setup.sh commands; a real refusal still says so, in bq's words
test('#591 an empty dataset\'s tables and views read missing with setup.sh; a 403 reads not readable, quoting bq', async () => {
  const empty = wizard({ ...everything(), ls: { status: 0, stdout: '', stderr: '' } });
  assert.equal(await empty.run(['--json']), 1);
  const steps = JSON.parse(empty.said.at(-1)).steps[0];
  for (const what of [`the records' ${TABLES.length} tables`, `its ${VIEWS.length} views`]) assert.ok(steps.lines.some((l) => l.text === `${what}: ${MISSING}`), JSON.stringify(steps.lines));
  assert.deepEqual(steps.commands.map((c) => c.argv.slice(2)), [['--tables'], ['--views']]);

  const denied = 'BigQuery error in ls operation: Access Denied: Dataset acme-trains-1:rational_trains: Permission bigquery.tables.list denied';
  const refused = wizard({ ...everything(), ls: { status: 1, stdout: `${denied}\n`, stderr: '' } });
  assert.equal(await refused.run(['--json']), 1);
  const lines = JSON.parse(refused.said.at(-1)).steps[0].lines.filter((l) => l.mark === '❌').map((l) => l.text);
  assert.deepEqual(lines, [`the records' ${TABLES.length} tables`, `its ${VIEWS.length} views`].map((what) => `${what}: ${UNREAD.replace(':', ` (bq ls: ${denied}):`)}`));
  assert.deepEqual(JSON.parse(refused.said.at(-1)).steps[0].commands, []);
});

// protects: a person's command printed with the owner's account in its own environment, never a sign-in that makes the owner gcloud's active account
test("#676 #1190 the report's person commands carry CLOUDSDK_CORE_ACCOUNT=OWNER_ACCOUNT, never the owner's value; no command signs the owner in", async () => {
  const w = wizard({ ...nothing(), active: 'owner@example.com' });
  await w.run(['--json']);
  const commands = planned(w.said);
  for (const c of commands) assert.equal(c.argv[0] === 'env' && c.argv[1] === `CLOUDSDK_CORE_ACCOUNT=${OWNER}`, c.kind === 'person', c.name);
  assert.deepEqual(commands.filter((c) => c.argv.includes('login')).map((c) => [c.name, c.argv.at(-1)]), [['cloud.agent-login', '--no-activate']]);
  assert.ok(!w.said.join('\n').includes('owner@example.com'), 'the report holds no value');
  assert.match(UNREAD, /`env CLOUDSDK_CORE_ACCOUNT=OWNER_ACCOUNT node .*train\/setup\/wizard\.mjs --only cloud`$/);
});

/** Runs the step's script on stand-in gcloud, bq and bash, each logging its account and its arguments. */
function runScript(file, env = {}) {
  const bin = tmp('setup-cloud-bin-');
  const log = path.join(bin, 'calls.log');
  for (const name of ['gcloud', 'bq', 'bash']) {
    const fails = name === 'gcloud' ? 'case "$*" in billing*) exit 1;; esac\n' : '';
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nprintf '%s|%s %s\\n' "\${CLOUDSDK_CORE_ACCOUNT:-}" ${name} "$*" >> ${log}\n${fails}`, { mode: 0o755 });
  }
  const r = spawnSync('/bin/bash', [file], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, ...env } });
  return { ...r, calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [] };
}

const scriptOf = (said) => {
  const [first] = offered(said);
  assert.deepEqual([first.name, first.kind, first.argv[0]], [SCRIPT, 'person', 'bash'], 'the script is offered first, the person\'s');
  assert.equal(JSON.parse(said.at(-1)).next.find((n) => n.step === 'cloud').command, `bash ${first.argv[1]}`);
  return first.argv[1];
};

// protects: the person runs one script, in the step's order, as the owner where the placeholder stood, past an expected non-zero
test("#1190 the commands as one script in the state folder: in order, the owner's account filled in, each exit code shown", async () => {
  const w = wizard({ ...nothing(), configurations: [{ name: 'agent', properties: { core: { account: N.agent } } }, { name: 'mine', properties: { core: { account: 'owner@example.com', project: P } } }] });
  await w.run(['--json']);
  const file = scriptOf(w.said);
  assert.equal(fs.statSync(file).mode & 0o777, 0o700);
  assert.ok(!w.said.join('\n').includes('owner@example.com'), 'the report holds no value');
  const commands = planned(w.said);
  const r = runScript(file);
  assert.deepEqual(r.calls, commands.map((c) => (c.kind === 'person' ? `owner@example.com|${bare(c.argv).join(' ')}` : `|${c.argv.join(' ')}`)));
  assert.match(r.stdout, /^\$ env CLOUDSDK_CORE_ACCOUNT=owner@example\.com gcloud billing projects link .*\nexit 1$/m);
  assert.match(r.stdout, new RegExp(`^1 of ${commands.length} exited non-zero; read what is left: node .*--only cloud$`, 'm'));
});

// protects: an owner the step cannot tell stops the script at its first owner command, with the one thing to set
test('#1190 with no owner found the script stops at the first owner command; OWNER_ACCOUNT given, it runs as that account', async () => {
  const w = wizard({ ...nothing(), active: N.agent });
  await w.run(['--json']);
  const file = scriptOf(w.said);
  const stopped = runScript(file);
  assert.equal(stopped.status, 1);
  assert.deepEqual(stopped.calls, []);
  assert.match(stopped.stdout.trim(), /^stopped: set the owner's account, then run it again: OWNER_ACCOUNT=owner@example\.com bash '.+', with the project owner's Google account$/);
  assert.equal(runScript(file, { OWNER_ACCOUNT: 'boss@example.com' }).calls[0], `boss@example.com|gcloud projects create ${P}`);
});

// protects: [1813-3d6b1c] an earlier run's script, the owner's account in it, is gone once no person command is missing; a dry run or a refused step keeps it
test("[1813-3d6b1c] cloud-commands.sh from an earlier run is removed once nothing of the person's is missing", async () => {
  const w = wizard({ ...nothing(), active: 'owner@example.com' });
  await w.run(['--json']);
  const file = scriptOf(w.said);
  assert.ok(fs.readFileSync(file, 'utf8').includes('owner@example.com'));
  assert.equal(await wizard(everything()).run(['--dry-run']), 0);
  assert.ok(fs.existsSync(file), 'a dry run removes nothing');
  assert.equal(await wizard(everything(), { env: { RT_GCP_PROJECT: P } }).run([]), 1);
  assert.ok(fs.existsSync(file), 'a step that reads no dataset cannot tell what is missing');
  assert.equal(await wizard(everything(), { policies: false }).run([]), 1);
  assert.ok(fs.existsSync(file), 'a policy it cannot read may hide a grant the script still holds');
  const all = wizard(everything());
  assert.equal(await all.run([]), 0, all.said.join('\n'));
  assert.ok(!fs.existsSync(file), 'no stale script holds the owner and the old commands');
  fs.mkdirSync(path.join(file, 'kept'), { recursive: true });
  try {
    const stuck = wizard(everything());
    assert.equal(await stuck.run([]), 0, stuck.said.join('\n'));
    assert.ok(stuck.said.some((l) => /^⚠️ an earlier run's script, cloud-commands\.sh in the deployment's state folder, could not be removed \(`.+`\): .*remove it yourself$/.test(l)), stuck.said.join('\n'));
    assert.match(stuck.said.at(-4), /^finished: no ❌ in cloud$/, 'the wizard finishes its report');
  } finally {
    fs.rmSync(file, { recursive: true, force: true });
  }
});

// protects: a local install was asked the Google Cloud account it can never use
test('#654 the deployment step settles local: the cloud step asks no account, and the plan says why in one line', async () => {
  const root = fs.realpathSync(tmp('setup-cloud-local-'));
  fs.mkdirSync(path.join(root, '.git'));
  fs.symlinkSync(systemRoot(), path.join(root, SYSTEM_FOLDER));
  const answers = path.join(root, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ 'cloud.gcpAccount': N.agent }));
  const machine = (project) => ({ id: 'machine', title: 'the machine', detect: () => ({ cloud: Boolean(project), gcloud: { project, account: false } }), questions: () => [], apply: () => ({ lines: [], status: 0, commands: [] }) });
  const plan = async (env, project, argv) => {
    const said = [];
    const io = {
      root,
      home: HOME,
      env,
      dryRun: false,
      tty: false,
      run: (file, args) => (file === 'git' ? { status: 0, stdout: 'https://github.com/acme/widget.git\n', stderr: '' } : assert.fail(`ran ${file} ${args.join(' ')}`)),
      gh: () => assert.fail('gh was asked'),
      say: (line) => said.push(line),
      ask: async () => assert.fail('asked'),
      settings: () => loadSettings({ env, root, repoRoot: root, localDir: null, probes: { metadata: () => null, gcloud: () => null } }),
    };
    const code = await main(argv, { io, steps: [machine(project), deploymentStep, step] });
    return { code, said, cloud: argv.includes('--json') ? JSON.parse(said.at(-1)).steps.find((s) => s.id === 'cloud') : null };
  };
  try {
    const local = await plan({}, null, ['--plan', '--json']);
    assert.equal(local.code, 0, local.said.join('\n'));
    assert.deepEqual(local.cloud.questions, []);
    assert.deepEqual(local.cloud.settled.map((s) => s.name), ['cloud.gcpAccount']);
    assert.match(local.cloud.settled[0].by, /^RT_GCP_PROJECT=none, which the deployment step writes/);
    const text = await plan({}, null, ['--plan']);
    assert.deepEqual(text.said.filter((l) => l.includes('cloud.gcpAccount')), [`  ➖ cloud.gcpAccount: Keep current (${local.cloud.settled[0].by.replace('RT_GCP_PROJECT=none', '`RT_GCP_PROJECT=none`')}), not asked`]);
    const answered = await plan({}, null, ['--plan', '--answers', answers]);
    assert.equal(answered.code, 0, answered.said.join('\n'));
    assert.ok(answered.said.some((l) => l.startsWith('➖ cloud.gcpAccount: Keep current (`RT_GCP_PROJECT=none`')), answered.said.join('\n'));
    const off = await plan({ RT_GCP_PROJECT: 'none' }, null, ['--plan', '--json']);
    assert.deepEqual([off.cloud.questions, off.cloud.settled[0].by], [[], 'RT_GCP_PROJECT=none: local mode, where no gcloud runs']);

    const cloud = await plan({}, P, ['--plan', '--json']);
    assert.deepEqual(cloud.cloud.questions.map((q) => [q.name, q.default]), [['cloud.gcpAccount', null]], 'a project the deployment step may name: asked');
    assert.equal(cloud.cloud.settled, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function setupSh() {
  const dir = tmp('setup-cloud-bq-');
  const log = path.join(dir, 'log.jsonl');
  const bq = [
    `#!${process.execPath}`,
    "const fs = require('fs');",
    "let input = '';",
    "try { input = fs.readFileSync(0, 'utf8'); } catch {}",
    'const args = process.argv.slice(2);',
    'fs.appendFileSync(process.env.BQ_LOG, JSON.stringify([args, input]) + "\\n");',
    "if (args.includes('show') && args.some((a) => a.includes('billing_export'))) process.exit(1);",
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'bq'), `${bq}\n`, { mode: 0o755 });
  const run = (args, unstamped) => {
    fs.rmSync(log, { force: true });
    const journal = standIn(fs.mkdtempSync(path.join(dir, 'journal-')), { tables: {}, unstamped });
    const env = { ...process.env, ...NAMES_ENV, ...journal.env, RT_DEPLOYMENT: 'pilot', BQ_LOG: log, PATH: `${dir}:${process.env.PATH}` };
    const r = spawnSync('bash', [path.join(systemRoot(), 'quality/setup.sh'), ...args], { env, encoding: 'utf8', timeout: 120_000 });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    return { ...r, calls, views: journal.made(), counts: journal.requests().filter((q) => q.method === 'POST' && q.table === null).map((q) => q.body.query) };
  };
  return { run, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// protects: a named deployment's own dataset takes the views, and one holding the first deployment's rows never does
test('#201 setup.sh --views under RT_DEPLOYMENT: made on a dataset with no repo-less row, refused on one with such rows', () => {
  const sh = setupSh();
  try {
    const refused = sh.run(['--views'], ['cars', 'test_runs']);
    assert.equal(refused.status, 2, refused.stdout + refused.stderr);
    assert.match(refused.stdout, /REFUSE the journal's views in `example_dataset`: none made: this deployment names itself \(RT_DEPLOYMENT=pilot\), and the journal holds rows with no repo \(in cars test_runs\)[^\n]*only the first deployment makes them/);
    assert.deepEqual(refused.views, []);
    const [count] = refused.counts;
    for (const t of TABLES) assert.ok(count.includes(`FROM \`example-project.example_dataset.${t}\` WHERE repo IS NULL`), t);

    const made = sh.run(['--views'], []);
    assert.equal(made.status, 0, made.stdout + made.stderr);
    assert.match(made.stdout, /OK {4}no row of `example_dataset` lacks repo/);
    assert.match(made.stdout, /PLAN {2}the cost views say the cost is not read: RT_BILLING_EXPORT is unset\n/);
    assert.doesNotMatch(made.stdout, /SKIP /);
    const later = ['v_dora_deploys', 'v_dora_lead_time', 'v_dora_change_failure', 'v_review_latency', 'v_cost_per_car', 'v_car_size_effect', 'v_rt_versions'];
    assert.deepEqual(made.views.slice(-later.length), later);
    assert.deepEqual([...made.views].sort(), [...VIEWS]);

    const named = sh.run(['--views', 'v_costs'], []);
    assert.equal(named.status, 0, named.stdout + named.stderr);
    assert.doesNotMatch(named.stdout, /FAIL/);
  } finally {
    sh.done();
  }
});
