// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { agentKeyFile, RUNTIME_PERMISSIONS, RUNTIME_ROLES, SERVICE_ACCOUNT } from '../../../lib/gcloud.mjs';
import { ConfigError, ENV_FILE, googleCloudOff, stateFolder } from '../../../lib/settings.mjs';
import { SYSTEM_FOLDER, systemPrefix } from '../../../lib/system-root.mjs';
import { MARK } from '../../deployment.mjs';
import { BILLING_VIEWS, billNow, billSetting, exportTable, readsAsSaid } from '../../../quality/billing.mjs';
import { identitySql, ownerIn } from '../../../quality/views-owner.mjs';
import { applyFile, planFile } from '../../../lib/settings-file.mjs';
import { AGAIN, NO_PRODUCT, readBackWrong, settingsRefused } from './40-product.mjs';
import { systemIn } from './60-machine-install.mjs';

export const APIS = Object.freeze(['bigquery', 'storage', 'cloudbuild', 'run', 'artifactregistry'].map((api) => `${api}.googleapis.com`));
const MISSING = /NOT_FOUND|[Nn]ot found|\b404\b|does not exist/;
const SAFE = Object.freeze(['--uniform-bucket-level-access', '--public-access-prevention']);
const LOCATION = 'EU';
const LEGACY = Object.freeze({ WRITER: 'roles/bigquery.dataEditor', OWNER: 'roles/bigquery.dataOwner', READER: 'roles/bigquery.dataViewer' });
/** #440: the permissions the system uses from each role it plans, each within its role; any role holding them reads ✅. @type {Readonly<Record<string, readonly string[]>>} */
export const NEEDS = Object.freeze({
  'roles/bigquery.jobUser': ['bigquery.jobs.create'],
  'roles/bigquery.dataEditor': ['bigquery.tables.get', 'bigquery.tables.getData', 'bigquery.tables.updateData'],
  'roles/storage.objectUser': ['storage.objects.create', 'storage.objects.delete', 'storage.objects.get', 'storage.objects.list'],
  'roles/storage.objectViewer': ['storage.objects.get', 'storage.objects.list'],
  'roles/storage.objectCreator': ['storage.objects.create'],
  'roles/storage.legacyBucketWriter': ['storage.buckets.get', 'storage.objects.create', 'storage.objects.list'],
  'roles/logging.logWriter': ['logging.logEntries.create'],
  'roles/logging.viewer': ['logging.logEntries.list'],
  'roles/artifactregistry.writer': ['artifactregistry.repositories.downloadArtifacts', 'artifactregistry.repositories.uploadArtifacts'],
  'roles/artifactregistry.reader': ['artifactregistry.dockerimages.get'],
  'roles/cloudbuild.builds.editor': ['cloudbuild.builds.create', 'cloudbuild.builds.get'],
  'roles/iam.serviceAccountUser': ['iam.serviceAccounts.actAs'],
  ...Object.fromEntries(RUNTIME_ROLES.map((r) => [r.role, r.needs])),
});
export const OWNER = 'OWNER_ACCOUNT';
const OWNER_RUN = `run this step again as the project's owner, your active gcloud account left as it is: \`env CLOUDSDK_CORE_ACCOUNT=${OWNER} node ${systemPrefix()}train/setup/wizard.mjs --only cloud\``;
export const UNREAD = `not readable by this account: ${OWNER_RUN}`;
const LOCAL = 'local mode: no Google Cloud to read or make';
const NO_COPY = `your product's folder holds no copy of Rational Trains in a ${SYSTEM_FOLDER} folder, whose own scripts make the tables and views of the trains' records: \`node <a copy of Rational Trains>/train/setup/bootstrap.mjs --root <your product's folder>\` puts one there, ${AGAIN}`;
const NO_NAMES = `no Google Cloud project or dataset is named for the trains: \`node ${systemPrefix()}train/setup/wizard.mjs --only deployment\` names them, or keeps the trains local, ${AGAIN}`;
const MAKES_DATASET = 'bigquery.datasets.create';
const MAKES_REPOSITORY = 'artifactregistry.repositories.create';

/** Every view setup.sh makes: the billing views too, reading the export or saying it is not read (#1986). @param {string} system */
export function viewsIn(system) {
  const dir = path.join(system, 'quality', 'views');
  return Object.freeze(
    fs
      .readdirSync(dir)
      .filter((f) => /^[a-z0-9_]+\.sql$/.test(f))
      .map((f) => f.slice(0, -'.sql'.length))
      .sort(),
  );
}

/** @param {string} system */
const tablesIn = (system) =>
  Object.freeze(
    fs
      .readdirSync(path.join(system, 'quality', 'schema'))
      .filter((f) => /^[a-z0-9_]+\.json$/.test(f))
      .map((f) => f.slice(0, -'.json'.length))
      .sort(),
  );

/** The checkout's own copy, whose setup.sh reads that checkout's settings. @param {string | null} root @returns {string | null} */
const copyIn = (root) => {
  const system = systemIn(root);
  return system && ['setup.sh', 'schema', 'views'].every((f) => fs.existsSync(path.join(system, 'quality', f))) ? system : null;
};

/**
 * @typedef {import('../wizard.mjs').Io} Io
 * @typedef {import('../wizard.mjs').RunResult} RunResult
 * @typedef {'there' | 'missing' | 'unread'} State
 * @typedef {ReturnType<typeof namesOf>} Names
 * @typedef {keyof Names} Target
 * @typedef {ReturnType<typeof reader>} Reader
 * @typedef {{ id: string, argv: string[], why: string, timeoutMs: number }} Made
 * @typedef {{ id: string, kind: 'person' | 'terminal', what: string, read: (r: Reader) => State, commands: Made[], role?: string, why?: string }} Item
 */

/** @param {string} project @param {string} dataset @param {string} region @param {string} repository RT_RUNNER_REPOSITORY */
export const namesOf = (project, dataset, region, repository) => ({
  project,
  region,
  dataset: `${project}:${dataset}`,
  agent: `claude-agent@${project}.iam.gserviceaccount.com`,
  tester: `ci-tester@${project}.iam.gserviceaccount.com`,
  locks: `gs://${project}-train-locks`,
  reports: `gs://${project}-test-reports`,
  staging: `gs://${project}_cloudbuild`,
  repository,
});

/** How a resource is read, and granted on. @param {Names} n @param {Target} t */
function verbs(n, t) {
  const name = n[t];
  /** @param {string[]} noun @param {string[]} where */
  const of = (noun, where) => ({
    describe: ['gcloud', ...noun, 'describe', ...where, '--format=value(name)'],
    policy: ['gcloud', ...noun, 'get-iam-policy', ...where, '--format=json'],
    grant: ['gcloud', ...noun, 'add-iam-policy-binding', ...where],
  });
  if (t === 'project') return { ...of(['projects'], [name]), describe: ['gcloud', 'projects', 'describe', name, '--format=value(lifecycleState)'] };
  if (t === 'dataset') return { describe: ['bq', `--project_id=${n.project}`, 'show', '--format=json', name], policy: [], grant: ['bq', `--project_id=${n.project}`, `--location=${LOCATION}`, 'query', '--use_legacy_sql=false'] };
  if (t === 'repository') return of(['artifacts', 'repositories'], [name, `--location=${n.region}`, `--project=${n.project}`]);
  return name.startsWith('gs://') ? of(['storage', 'buckets'], [name]) : of(['iam', 'service-accounts'], [name, `--project=${n.project}`]);
}

/**
 * README's order (steps 1, 2, 3 and 5), then the cloud test runner; every grant is a person's, and the dataset and the image repository too unless gcloud's account may make them (#591, #675).
 * @param {Names} n @param {{ home: string, system: string, apis?: readonly string[], makesDataset?: boolean, makesRepository?: boolean, billing?: string | null }} o @returns {Item[]}
 */
export function itemsOf(n, { home, system, apis = APIS, makesDataset = false, makesRepository = false, billing = null }) {
  const tables = tablesIn(system);
  const views = viewsIn(system);
  /** @param {string} id @param {'person' | 'terminal'} kind @param {string} what @param {(r: Reader) => State} read @param {string[]} argv @param {string} why */
  const one = (id, kind, what, read, argv, why, timeoutMs = 120_000) => ({ id, kind, what, read, commands: [{ id, argv, why, timeoutMs }] });
  const there = (/** @type {Target} */ t) => (/** @type {Reader} */ r) => r.there(t);
  /** @param {'locks' | 'reports' | 'staging'} t @param {string} why */
  const bucket = (t, why) => one(t, 'terminal', `the bucket ${n[t]}`, there(t), ['gcloud', 'storage', 'buckets', 'create', n[t], `--project=${n.project}`, `--location=${n.region}`, ...SAFE], why);
  /** @param {'agent' | 'tester'} t @param {string} display @param {string} why */
  const account = (t, display, why) => one(t, 'person', `the service account ${n[t]}`, there(t), ['gcloud', 'iam', 'service-accounts', 'create', n[t].split('@')[0], `--project=${n.project}`, `--display-name=${display}`], why);
  /** @param {string} id @param {'agent' | 'tester'} who @param {Target} on @param {string} role @param {string} why */
  const grant = (id, who, on, role, why) => {
    const v = verbs(n, on);
    const where = on === 'project' ? 'the project' : n[on];
    const member = `serviceAccount:${n[who]}`;
    // #554: bq add-iam-policy-binding on a dataset answers "This feature requires allowlisting".
    const to = on === 'dataset' ? [`GRANT \`${role}\` ON SCHEMA \`${n.dataset.replace(':', '.')}\` TO "${member}"`] : [`--member=${member}`, `--role=${role}`];
    return { ...one(id, 'person', `${n[who].split('@')[0]}: ${role} on ${where}`, (r) => r.bound(on, n[who], role), [...v.grant, ...to], why), role };
  };
  /** @param {'tables' | 'views'} id @param {readonly string[]} names @param {string} what @param {string} why */
  const setup = (id, names, what, why) => one(id, 'terminal', what, (r) => (id === 'views' ? r.viewsAsSaid(names, billing) : r.listed(names)), ['bash', path.join(system, 'quality', 'setup.sh'), `--${id}`], why, 1_200_000);
  const exportItem = exportTable(billing)
    ? [{ id: 'billing-export', kind: /** @type {const} */ ('person'), what: `the billing export your settings name, ${billing}, read by this account`, read: (/** @type {Reader} */ r) => r.exportRead(billing), commands: [], why: "the bill's table is made by Google Cloud's billing export (the console's Billing, Billing export, BigQuery export) and read with BigQuery Data Viewer on its dataset; or set `RT_BILLING_EXPORT=none`, and the cost views say the cost is not read" }]
    : [];
  const agent = account('agent', 'Rational Trains agent', "Claude's own identity, never yours");
  agent.commands.push({ id: 'agent-key', argv: ['gcloud', 'iam', 'service-accounts', 'keys', 'create', agentKeyFile(n.project, home), `--iam-account=${n.agent}`], why: 'a key kept on this machine alone, or impersonation where your organisation allows it', timeoutMs: 120_000 });
  const login = one('agent-login', 'terminal', `${n.agent} signed in on this machine, your active account left as it is`, (r) => r.signedIn(n.agent), ['gcloud', 'auth', 'login', n.agent, `--cred-file=${agentKeyFile(n.project, home)}`, '--no-activate'], 'its key, so the trains run as it: gcloud keeps your own account active');
  return [
    one('project', 'person', `the project ${n.project}`, there('project'), ['gcloud', 'projects', 'create', n.project], 'a project of your own'),
    one('billing', 'person', `billing on ${n.project}`, (r) => r.billing(), ['gcloud', 'billing', 'projects', 'link', n.project, '--billing-account=BILLING_ACCOUNT_ID'], 'billing is money, so yours: the id from gcloud billing accounts list'),
    one('apis', 'terminal', 'the APIs of BigQuery, Storage, Cloud Build, Cloud Run and Artifact Registry', (r) => r.apis().state, ['gcloud', 'services', 'enable', ...apis, `--project=${n.project}`], "the trains' records, the buckets and the test builds", 600_000),
    agent,
    login,
    grant('agent-jobs', 'agent', 'project', 'roles/bigquery.jobUser', "runs the queries of the trains' records"),
    one('dataset', makesDataset ? 'terminal' : 'person', `the dataset ${n.dataset}`, there('dataset'), ['bq', `--location=${LOCATION}`, 'mk', '--dataset', n.dataset], "the trains' records"),
    grant('agent-dataset', 'agent', 'dataset', 'roles/bigquery.dataEditor', "writes the records' rows, this dataset alone (or the console's Share)"),
    setup('tables', tables, `the records' ${tables.length} tables`, 'every table, with its repo column'),
    ...exportItem,
    setup('views', views, `its ${views.length} views`, `every view; ${BILLING_VIEWS.join(' and ')} read the bill's table your settings name, or say the cost is not read`),
    bucket('locks', 'the locks that keep two cars apart; no lifecycle rule: one that deletes a held lock is a bug very hard to find'),
    grant('agent-locks', 'agent', 'locks', 'roles/storage.objectUser', 'its lock files, this bucket alone; never storage.admin'),
    bucket('reports', "the test runs' reports and result files"),
    one('repository', makesRepository ? 'terminal' : 'person', `the Docker repository ${n.repository} in ${n.region}`, there('repository'), ['gcloud', 'artifacts', 'repositories', 'create', n.repository, '--repository-format=docker', `--location=${n.region}`, `--project=${n.project}`], 'the image the tests run in'),
    bucket('staging', "each test build's source, staged by gcloud builds submit"),
    account('tester', 'Rational Trains test runner', 'the identity every test build runs as'),
    grant('tester-logs', 'tester', 'project', 'roles/logging.logWriter', "writes the build's log"),
    grant('tester-repository', 'tester', 'repository', 'roles/artifactregistry.writer', 'pushes the runner image and pulls it, this repository alone'),
    grant('tester-staging', 'tester', 'staging', 'roles/storage.objectViewer', 'reads the staged source, this bucket alone'),
    grant('tester-reports', 'tester', 'reports', 'roles/storage.objectCreator', "writes the report and the run's result file, and reads or deletes none"),
    grant('tester-dataset', 'tester', 'dataset', 'roles/bigquery.dataEditor', "writes the run's rows, this dataset alone; never Job User: it never queries"),
    grant('agent-builds', 'agent', 'project', 'roles/cloudbuild.builds.editor', 'submits the test builds: Cloud Build grants on the project alone'),
    grant('agent-logs', 'agent', 'project', 'roles/logging.viewer', "streams the build's log, which the run's verdict waits on"),
    grant('agent-tester', 'agent', 'tester', 'roles/iam.serviceAccountUser', 'runs a build as ci-tester, this one account alone'),
    grant('agent-staging', 'agent', 'staging', 'roles/storage.legacyBucketWriter', 'stages the source: gcloud reads the bucket before it writes there, which objectUser does not allow'),
    grant('agent-reports', 'agent', 'reports', 'roles/storage.objectViewer', "reads the reports and the runs' result files"),
    grant('agent-repository', 'agent', 'repository', 'roles/artifactregistry.reader', 'finds the runner image before a build, this repository alone'),
    ...RUNTIME_ROLES.map((r) => grant(r.id, 'agent', 'project', r.role, r.why)),
  ];
}

/** bq show of the export's table. @param {import('../../../quality/billing.mjs').ExportTable} t */
const exportShow = (t) => ['bq', `--project_id=${t.project}`, 'show', '--format=json', `${t.project}:${t.dataset}.${t.table}`];

/** @param {RunResult} r @returns {State} */
const stateOf = (r) => (r.status === 0 ? 'there' : r.status !== null && MISSING.test(`${r.stderr}\n${r.stdout}`) ? 'missing' : 'unread');

/** Reads only, each command once. @param {Io} io @param {Names} n */
function reader(io, n) {
  /** @type {Map<string, RunResult>} */
  const memo = new Map();
  /** @param {string[]} argv */
  const run = (argv) => {
    const key = argv.join('\0');
    if (!memo.has(key)) memo.set(key, io.run(argv[0], argv.slice(1)));
    return /** @type {RunResult} */ (memo.get(key));
  };
  /** @param {string[]} argv @returns {any} */
  const json = (argv) => {
    const r = run(argv);
    try {
      return r.status === 0 ? JSON.parse(r.stdout) : null;
    } catch {
      return null;
    }
  };
  const ls = ['bq', `--project_id=${n.project}`, 'ls', '--max_results=10000', '--format=json', n.dataset];
  const p = run(verbs(n, 'project').describe);
  // gcloud answers a project that is not there as one this account may not read: either is the person's to make.
  /** @type {State} */
  const project = p.status === 0 ? (p.stdout.trim() === 'ACTIVE' ? 'there' : 'missing') : p.status === null ? 'unread' : 'missing';
  /** @param {Target} t @returns {State} */
  const there = (t) => (t === 'project' || project !== 'there' ? project : stateOf(run(verbs(n, t).describe)));
  /** @param {any} b @param {string} role @param {unknown[]} members */
  const holding = (b, role, members) => members.map((m) => ({ role, who: String(m ?? '').replace(/^serviceAccount:/, ''), conditional: Boolean(b.condition) }));
  /** Every binding on `t` alone, or null when its policy cannot be read. @param {Target} t @returns {{ role: string, who: string, conditional: boolean }[] | null} */
  const holders = (t) => {
    if (t === 'dataset') {
      const access = json(verbs(n, t).describe)?.access;
      return Array.isArray(access) ? access.filter((e) => e?.role).flatMap((e) => holding(e, LEGACY[e.role] ?? e.role, [e.userByEmail ?? e.iamMember])) : null;
    }
    const bindings = json(verbs(n, t).policy)?.bindings;
    return Array.isArray(bindings) ? bindings.filter((b) => b?.role).flatMap((b) => holding(b, b.role, b.members ?? [])) : null;
  };
  /** @param {string} role @returns {Set<string> | null} */
  const permissionsOf = (role) => {
    const custom = /^(project|organization)s\/([^/]+)\/roles\/([^/]+)$/.exec(role);
    const id = custom ? [custom[3], `--${custom[1]}=${custom[2]}`] : [role];
    const held = json(['gcloud', 'iam', 'roles', 'describe', ...id, '--format=json'])?.includedPermissions;
    return Array.isArray(held) ? new Set(held) : null;
  };
  /** True, false, or null when a role held cannot be read. @param {{ role: string }[]} held @param {string} role */
  const covers = (held, role) => {
    if (held.some((h) => h.role === role)) return true;
    const sets = [...new Set(held.map((h) => h.role))].map(permissionsOf);
    if ((NEEDS[role] ?? [role]).every((p) => sets.some((s) => s?.has(p)))) return true;
    return sets.includes(null) ? null : false;
  };
  /** @param {string[]} argv @param {(r: RunResult) => State} judge @returns {State} */
  const projectRead = (argv, judge) => (project !== 'there' ? project : judge(run(argv)));
  /** @param {readonly string[]} wanted @returns {State} */
  const lister = (wanted) => {
    const s = there('dataset');
    if (s !== 'there') return s;
    const r = run(ls);
    // #591: bq ls prints nothing at all for an empty dataset.
    const list = r.status === 0 && !r.stdout.trim() ? [] : json(ls);
    if (!Array.isArray(list)) return 'unread';
    const names = new Set(list.map((t) => t?.tableReference?.tableId));
    return wanted.every((name) => names.has(name)) ? 'there' : 'missing';
  };
  return {
    there,
    /** @param {Target} on @param {string} email @param {string} role @returns {State} */
    bound: (on, email, role) => {
      const s = there(on);
      if (s !== 'there') return s;
      // #677: an account of ours that is not there holds nothing, whatever policy this account cannot read.
      if ((email === n.agent && there('agent') === 'missing') || (email === n.tester && there('tester') === 'missing')) return 'missing';
      const own = holders(on);
      const above = on === 'project' ? [] : holders('project');
      const mine = [...(own ?? []), ...(above ?? [])].filter((h) => h.who === email);
      // #364: a condition may have expired or narrow the grant, and it is not evaluated here.
      const sure = covers(mine.filter((h) => !h.conditional), role);
      if (sure) return 'there';
      return sure === null || !own || !above || covers(mine, role) !== false ? 'unread' : 'missing';
    },
    billing: () => projectRead(['gcloud', 'billing', 'projects', 'describe', n.project, '--format=value(billingEnabled)'], (r) => (r.status !== 0 ? 'unread' : /^true$/i.test(r.stdout.trim()) ? 'there' : 'missing')),
    /** @returns {{ state: State, missing: readonly string[] }} */
    apis: () => {
      const r = project === 'there' ? run(['gcloud', 'services', 'list', '--enabled', `--project=${n.project}`, '--format=value(config.name)']) : null;
      if (!r || r.status !== 0) return { state: r ? 'unread' : project, missing: APIS };
      const on = new Set(r.stdout.split('\n').map((s) => s.trim()));
      const missing = APIS.filter((a) => !on.has(a));
      return { state: missing.length ? 'missing' : 'there', missing };
    },
    /** Signed in with gcloud on this machine, active or not. @param {string} email @returns {State} */
    signedIn: (email) => {
      const s = there('agent');
      const r = s === 'there' ? run(['gcloud', 'auth', 'list', `--filter=account:${email}`, '--format=value(account)']) : null;
      return !r ? s : r.status !== 0 ? 'unread' : r.stdout.split('\n').some((l) => l.trim() === email) ? 'there' : 'missing';
    },
    listed: lister,
    /** #1986: RT_BILLING_EXPORT's table, read by this account. @param {string | null} raw @returns {State} */
    exportRead: (raw) => {
      const t = exportTable(raw);
      return !t || project !== 'there' ? (t ? project : 'missing') : stateOf(run(exportShow(t)));
    },
    /** Every view there, and the billing views made as RT_BILLING_EXPORT is read now (#1986), but another deployment's, which read its bill (#2681). @param {readonly string[]} wanted @param {string | null} raw @returns {State} */
    viewsAsSaid: (wanted, raw) => {
      const listed = lister(wanted);
      if (listed !== 'there') return listed;
      const bill = billNow(billSetting(raw), (t) => (stateOf(run(exportShow(t))) === 'there' ? null : 'not read by this account'));
      const queries = BILLING_VIEWS.map((v) => json(['bq', `--project_id=${n.project}`, 'show', '--format=json', `${n.dataset}.${v}`])?.view?.query);
      if (queries.some((q) => typeof q !== 'string')) return 'unread';
      if (queries.every((q) => readsAsSaid(q, bill))) return 'there';
      const [owner, name] = ['repoOwner', 'repoName'].map((k) => io.settings().get(k));
      const rows = owner && name ? json(['bq', `--project_id=${n.project}`, `--location=${LOCATION}`, 'query', '--quiet', '--use_legacy_sql=false', '--format=json', identitySql(n.dataset.replace(':', '.'))]) : null;
      return ownerIn(rows, `${owner}/${name}`) ? 'there' : 'missing';
    },
    /** bq ls's own words where it refused, or null. @returns {string | null} */
    refusal: () => {
      const r = memo.get(ls.join('\0'));
      if (!r || r.status === 0) return null;
      const said = `${r.stderr}\n${r.stdout}`.split('\n').map((l) => l.trim()).filter(Boolean);
      const words = said.find((l) => /denied|\b403\b|error/i.test(l)) ?? said[0] ?? (r.status === null ? 'no exit: a timeout, or no such program' : `exit ${r.status}, nothing printed`);
      return words.slice(0, 200);
    },
  };
}

/** @param {Io} io @returns {{ mode: 'local' } | { mode: 'cloud', refused: string, account?: string | null } | { mode: 'cloud', project: string, dataset: string, region: string, repository: string, system: string, account: string | null, billing: string | null }} */
function targetOf(io) {
  try {
    const settings = io.settings();
    if (googleCloudOff(settings)) return { mode: 'local' };
    const project = settings.get('project');
    const dataset = settings.get('dataset');
    const account = settings.get('gcpAccount');
    if (!project || !dataset) return { mode: 'cloud', refused: NO_NAMES, account };
    const system = copyIn(io.root);
    return system ? { mode: 'cloud', project, dataset, region: String(settings.get('region')), repository: String(settings.get('runnerRepository')), system, account, billing: settings.get('billingExport') ?? null } : { mode: 'cloud', refused: NO_COPY, account };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { mode: 'cloud', refused: settingsRefused(error) };
  }
}

/** Verdicts alone, so the plan shows no policy. @param {Io} io */
async function detect(io) {
  const target = targetOf(io);
  if (!('project' in target)) return target;
  const n = namesOf(target.project, target.dataset, target.region, target.repository);
  const r = reader(io, n);
  const items = itemsOf(n, { home: io.home, system: target.system, billing: target.billing });
  const states = Object.fromEntries(items.map((i) => [i.id, i.read(r)]));
  // #591 #675: the wizard's commands run as gcloud's active account, so it is that account's permission that makes the dataset or the repository the wizard's to run.
  const makes = Object.entries({ dataset: MAKES_DATASET, repository: MAKES_REPOSITORY }).filter(([id]) => states[id] === 'missing').map(([, p]) => p);
  const held = states.project === 'there' && makes.length ? await heldOf(io, n.project, null, makes) : null;
  const can = (/** @type {string} */ p) => held instanceof Set && held.has(p);
  return { ...target, states, apis: r.apis().missing, makesDataset: can(MAKES_DATASET), makesRepository: can(MAKES_REPOSITORY), bqSaid: r.refusal() };
}

const isPerson = (/** @type {string} */ a) => /^[^\s@]+@[^\s@]+$/.test(a) && !SERVICE_ACCOUNT.test(a);

/** gcloud's configurations, each one's person account and project. @param {Io} io @returns {{ account: string, project: unknown }[]} */
function configured(io) {
  const r = io.run('gcloud', ['config', 'configurations', 'list', '--format=json']);
  try {
    const list = r.status === 0 ? JSON.parse(r.stdout) : [];
    return (Array.isArray(list) ? list : []).map((c) => ({ account: String(c?.properties?.core?.account ?? ''), project: c?.properties?.core?.project })).filter((c) => isPerson(c.account));
  } catch {
    return [];
  }
}

/** #1190: gcloud's active account where it is a person's, else the one person's account its configurations hold, that of the project's configuration first; or null. @param {Io} io @param {string} project */
function ownerOf(io, project) {
  const r = io.run('gcloud', ['config', 'get-value', 'account']);
  const active = r.status === 0 ? r.stdout.trim() : '';
  if (isPerson(active)) return active;
  const people = configured(io);
  const own = people.filter((c) => c.project === project);
  const accounts = [...new Set((own.length ? own : people).map((c) => c.account))];
  return accounts.length === 1 ? accounts[0] : null;
}

/** #676: a person's command runs as the owner by its own environment, never by a `gcloud auth login` that makes the owner gcloud's active account; #1190: the owner's account itself is in the script alone. @param {string[]} argv */
const asOwner = (argv) => ['env', `CLOUDSDK_CORE_ACCOUNT=${OWNER}`, ...argv];
const sq = (/** @type {string} */ a) => `'${a.replaceAll("'", `'\\''`)}'`;

/** @param {{ kind: string, argv: string[] }[]} commands @param {string | null} owner @param {string} file */
function scriptOf(commands, owner, file) {
  const set = `OWNER_ACCOUNT=owner@example.com bash ${sq(file)}, with the project owner's Google account`;
  return [
    '#!/usr/bin/env bash',
    `# usage: bash ${file}, or ${set} where none is filled in below`,
    'OWNER_ACCOUNT="${OWNER_ACCOUNT:-}"',
    `[ -n "$OWNER_ACCOUNT" ] || OWNER_ACCOUNT=${sq(owner ?? '')}`,
    'failed=0',
    'run() { echo "$ $*"; "$@"; s=$?; echo "exit $s"; [ "$s" -eq 0 ] || failed=$((failed + 1)); }',
    `owner() { [ -n "$OWNER_ACCOUNT" ] || { echo ${sq(`stopped: set the owner's account, then run it again: ${set}`)}; exit 1; }; run env CLOUDSDK_CORE_ACCOUNT="$OWNER_ACCOUNT" "$@"; }`,
    ...commands.map((c) => (c.kind === 'person' ? `owner ${c.argv.slice(2).map(sq).join(' ')}` : `run ${c.argv.map(sq).join(' ')}`)),
    `echo "$failed of ${commands.length} exited non-zero; read what is left: node ${systemPrefix()}train/setup/wizard.mjs --only cloud"`,
    '',
  ].join('\n');
}

/** @param {Io} io */
const scriptFile = (io) => path.join(stateFolder(io.home, io.settings().get('deployment') ?? null), 'cloud-commands.sh');

/** #1813: an earlier run's script, the owner's account and a stale list in it, goes once nothing read is the person's to make. @param {import('../wizard.mjs').Applied} out @param {any} f @param {Io} io @returns {import('../wizard.mjs').Applied} */
function withoutScript(out, f, io) {
  if (f.refused || io.dryRun || Object.values(f.states ?? {}).includes('unread')) return out;
  try {
    fs.rmSync(scriptFile(io), { force: true });
    return out;
  } catch (error) {
    return adding(out, [{ mark: MARK.warn, text: `an earlier run's script, cloud-commands.sh in the deployment's state folder, could not be removed (\`${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0]}\`): it holds the owner's account and commands no longer missing, so remove it yourself` }]);
  }
}

/** #1190: the commands, in their order, as one script in the deployment's state folder, offered first, the owner's account in it and never in the report. @param {import('../wizard.mjs').Applied} out @param {any} f @param {Io} io @returns {import('../wizard.mjs').Applied} */
function withScript(out, f, io) {
  const commands = out.commands ?? [];
  if (!commands.some((c) => c.kind === 'person')) return withoutScript(out, f, io);
  const why = `the ${commands.length} commands below, in their order, as one script for you to run, the owner's account in it alone`;
  if (io.dryRun) return { ...out, lines: [...out.lines, { mark: '', text: `would write ${why}` }] };
  const file = scriptFile(io);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, scriptOf(commands, ownerOf(io, f.project), file), { mode: 0o700 });
    fs.chmodSync(file, 0o700);
  } catch (error) {
    return adding(out, [{ mark: MARK.bad, text: `the commands below could not be written as one script (\`${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0]}\`): each one is yours to run` }]);
  }
  return { ...out, commands: [{ id: 'script', kind: 'person', argv: ['bash', file], why }, ...commands] };
}

/** @param {any} f @param {Io} io @param {boolean} plan @returns {import('../wizard.mjs').Applied} */
function verdict(f, io, plan) {
  if (f.mode === 'local') return { lines: [{ mark: MARK.notMine, text: LOCAL }], status: 0, commands: [] };
  if (f.refused) return { lines: [{ mark: MARK.bad, text: f.refused }], status: 1, commands: [] };
  const items = itemsOf(namesOf(f.project, f.dataset, f.region, f.repository), { home: io.home, system: f.system, apis: f.apis, makesDataset: f.makesDataset, makesRepository: f.makesRepository, billing: f.billing ?? null });
  const unread = (/** @type {Item} */ i) => (f.bqSaid && (i.id === 'tables' || i.id === 'views') ? `not readable by this account (bq ls: ${f.bqSaid}): ${OWNER_RUN}` : UNREAD);
  const missing = plan ? `missing: its command is listed after these lines, ${AGAIN}` : 'still missing: run this step again for its command';
  const lines = items.map((i) => {
    const s = f.states[i.id];
    return s === 'there' ? { mark: MARK.ok, text: i.what } : { mark: MARK.bad, text: `${i.what}: ${s === 'missing' ? (i.commands.length ? missing : `missing: ${i.why}`) : unread(i)}` };
  });
  const commands = plan ? items.filter((i) => f.states[i.id] === 'missing').flatMap((i) => i.commands.map((c) => ({ ...c, argv: i.kind === 'person' ? asOwner(c.argv) : c.argv, kind: i.kind }))) : [];
  return { lines, status: lines.some((l) => l.mark === MARK.bad) ? 1 : 0, commands };
}

/** @param {any} facts @param {Io} io */
const sameTarget = (facts, io) => {
  const now = targetOf(io);
  return now.mode === facts.mode && ('project' in now ? now.project === facts.project && now.dataset === facts.dataset && now.region === facts.region && now.repository === facts.repository && now.system === facts.system : !facts.project);
};

/** #654: local mode, read here or written by the deployment step, which names no project when it can find none. @param {any} f @param {import('../wizard.mjs').Ctx} [ctx] @returns {string | null} */
function localBy(f, ctx) {
  if (f.mode === 'local') return 'RT_GCP_PROJECT=none: local mode, where no gcloud runs';
  const d = /** @type {any} */ (ctx?.facts.deployment);
  return !('project' in f) && d?.cloud && !d.cloud.possible ? 'RT_GCP_PROJECT=none, which the deployment step writes, since this machine names no Google Cloud project: local mode, where no gcloud runs' : null;
}

/** @param {any} f @param {import('../wizard.mjs').Ctx} [ctx] @returns {Record<string, string>} */
export function settled(f, ctx) {
  const by = f.account != null ? `RT_GCP_ACCOUNT=${f.account}` : localBy(f, ctx);
  return by ? { gcpAccount: by } : {};
}

/** #556: no consent flag, so an unanswered question takes the agent; #582: lateDefault, so it is the agent of the target apply reads again, not the shown default's. @param {any} f @param {import('../wizard.mjs').Ctx} [ctx] @returns {import('../wizard.mjs').Question[]} */
export const questions = (f, ctx) =>
  f.mode === 'cloud' && !Object.keys(settled(f, ctx)).length
    ? [
        {
          id: 'gcpAccount',
          text: "Which Google account do the trains use for Google Cloud? Your own signed-in account and gcloud's settings stay as they are.",
          default: 'project' in f ? namesOf(f.project, f.dataset, f.region, f.repository).agent : null,
          why: "the default is the trains' own service account, whose key does not expire; a person's sign-in expires when Google asks again, and every train stops until someone signs in. It is saved once that account is signed in on this machine and holds its roles",
          lateDefault: true,
        },
      ]
    : [];

/** The account to write, or null when none is to be written (#556). @param {any} f @param {unknown} given */
const accountOf = (f, given) => {
  if (!('project' in f) || (given == null && f.account != null)) return null;
  const want = given == null ? namesOf(f.project, f.dataset, f.region, f.repository).agent : String(given);
  return want === f.account ? null : want;
};

/**
 * Asked as the account itself, so no policy read is needed: the permissions named that it holds.
 * @param {Io} io @param {string} project @param {string | null} account null: gcloud's active account @param {readonly string[]} permissions
 * @returns {Promise<Set<string> | 'no token' | null>} null: testIamPermissions did not answer
 */
async function heldOf(io, project, account, permissions) {
  const t = io.run('gcloud', ['auth', 'print-access-token', ...(account ? [account] : [])]);
  if (t.status !== 0 || !t.stdout.trim()) return 'no token';
  try {
    const res = await fetch(`https://cloudresourcemanager.googleapis.com/v1/projects/${project}:testIamPermissions`, { method: 'POST', headers: { Authorization: `Bearer ${t.stdout.trim()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ permissions }), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    const held = (await res.json())?.permissions ?? [];
    return new Set(permissions.filter((p) => held.includes(p)));
  } catch {
    return null;
  }
}

/** RT_GCP_ACCOUNT: the agent is written once it signs in here and holds its project permissions, both asked as itself, so whichever account gcloud has active (#523, #676). @param {any} f @param {string} account @param {Io} io @returns {Promise<{ mark: string, text: string }[]>} */
async function accountLines(f, account, io) {
  if (!('project' in f)) return [];
  const n = namesOf(f.project, f.dataset, f.region, f.repository);
  const agent = account === n.agent ? itemsOf(n, { home: io.home, system: f.system }).filter((i) => i.id.startsWith('agent')) : [];
  const held = agent.length ? await heldOf(io, n.project, account, RUNTIME_PERMISSIONS) : new Set(RUNTIME_PERMISSIONS);
  const unsaved = 'the account the trains run as is not saved yet';
  if (held === null) return [{ mark: MARK.bad, text: `${unsaved}: ${account}'s permissions on the project could not be read as itself, ${AGAIN}` }];
  const needs = held === 'no token' ? agent.filter((i) => i.id === 'agent-login' || (i.id === 'agent' && f.states.agent === 'missing')) : agent.filter((i) => (NEEDS[i.role ?? ''] ?? []).some((p) => RUNTIME_PERMISSIONS.includes(p) && !held.has(p)));
  if (needs.length) return [{ mark: MARK.bad, text: `${unsaved}: ${account} first needs ${needs.map((i) => i.what).join('; ')}: the commands this step offers make them, ${AGAIN}` }];
  if (!io.root) return [{ mark: MARK.bad, text: `${unsaved}: ${NO_PRODUCT}` }];
  try {
    const plan = planFile({ file: path.join(io.root, ENV_FILE), level: 'local', entries: [{ variable: 'RT_GCP_ACCOUNT', value: account }] });
    const person = SERVICE_ACCOUNT.test(account) ? [] : [{ mark: MARK.warn, text: `${account} is a person's account: its sign-in expires, and the trains stop with it` }];
    const rest = agent.filter((i) => i.id !== 'agent' && i.id !== 'agent-login' && f.states[i.id] !== 'there');
    const waits = rest.length ? [{ mark: MARK.warn, text: `${account} holds its ${RUNTIME_PERMISSIONS.length} permissions on the project, asked as itself; ${rest.map((i) => i.what).join('; ')}: not ✅ above yet, for the project's owner to grant or to read` }] : [];
    const said = [{ mark: '', text: `${io.dryRun ? 'would write' : 'writes'} ${ENV_FILE}: the trains' gcloud runs as ${account}` }, ...plan.diff.map((d) => ({ mark: '', text: `  ${d}` })), ...person, ...waits];
    if (io.dryRun) return said;
    applyFile(plan);
    const read = io.settings().resolve('RT_GCP_ACCOUNT');
    return [...said, read?.value === account ? { mark: MARK.ok, text: `read back: the trains run as ${account}` } : { mark: MARK.bad, text: readBackWrong('RT_GCP_ACCOUNT', account, read) }];
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return [{ mark: MARK.bad, text: settingsRefused(error) }];
  }
}

/** @param {import('../wizard.mjs').Applied} out @param {{ mark: string, text: string }[]} more */
const adding = (out, more) => {
  const lines = [...out.lines, ...more];
  return { ...out, lines, status: lines.some((l) => l.mark === MARK.bad) ? 1 : 0 };
};

/** @type {import('../wizard.mjs').Step} */
export const step = {
  id: 'cloud',
  title: "Google Cloud (cloud only): the project, billing, its services, where the trains' records and test reports are kept, and the accounts the trains and the tests run as, with their roles",
  detect,
  questions,
  settled,
  apply: async (facts, answers, io) => {
    const f = sameTarget(facts, io) ? facts : await detect(io);
    const out = withScript(verdict(f, io, true), f, io);
    const account = accountOf(f, answers.gcpAccount);
    if (account == null) return out;
    // #540: after() reads the answer from the facts the runner hands it.
    facts.answered = account;
    return adding(out, await accountLines(f, account, io));
  },
  after: async (facts, io) => {
    const f = await detect(io);
    const again = verdict(f, io, false);
    const account = accountOf(f, facts.answered);
    return adding({ ...again, lines: [{ mark: '', text: 'after the commands, read again:' }, ...again.lines] }, account == null ? [] : await accountLines(f, account, io));
  },
};
