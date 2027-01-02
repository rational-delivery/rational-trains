#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/config.mjs <name> | --show | --render <f> | --check | --take-job <job> <description>: one value,
// every value and its source, a template filled in, which settings and logins this machine has (never a value), or a job's
// name when the job its project holds is this deployment's to write over (exit 1 otherwise). This deployment's names.
// Never a default: a fallback would write this deployment's name into the repository and fail quietly.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { API_KEY, claudeAccess, ConfigError, ENV_FILE, googleCloudOff, isMainModule, loadSettings, cloudJobOf, jobMark, MACHINE_DIR, NONE, ownSettings, parseEnvLines, primaryCheckout, PRODUCT_FILE, REGISTRY, checkoutRoot, takeJob } from './settings.mjs';
import { systemPrefix } from './system-root.mjs';

export { checkoutRoot, ConfigError, ENV_FILE, parseEnvFile, parseRemote, primaryCheckout, PROBES } from './settings.mjs';

// A copy of this file beside settings.mjs alone still loads; only reportsDir needs files.mjs.
const files = await import('./files.mjs').catch((/** @type {NodeJS.ErrnoException} */ error) => {
  if (error?.code === 'ERR_MODULE_NOT_FOUND') return null;
  throw error;
});

export const EXAMPLE_FILE = `${ENV_FILE}.example`;

/**
 * @typedef {'project' | 'dataset' | 'repoOwner' | 'repoName' | 'boardNumber' | 'supabaseDev' | 'supabaseProd' | 'systemName'} Key
 * @typedef {{ variable: string, what: string, valid: RegExp, probe?: 'project' | 'repo' }} Spec
 */

const NAMES = /** @type {Key[]} */ (['project', 'dataset', 'repoOwner', 'repoName', 'boardNumber', 'supabaseDev', 'supabaseProd', 'systemName']);

/** @type {Readonly<Record<Key, Spec>>} */
export const KEYS = Object.freeze(
  /** @type {Record<Key, Spec>} */ (
    Object.fromEntries(
      NAMES.map((key) => {
        const e = /** @type {import('./settings.mjs').Entry} */ (REGISTRY.find((r) => r.key === key));
        /** @type {Spec} */
        const spec = { variable: e.variable, what: e.what, valid: /** @type {RegExp} */ (e.valid) };
        if (e.probe) spec.probe = e.probe === 'project' ? 'project' : 'repo';
        return [key, Object.freeze(spec)];
      }),
    )
  ),
);

/** A template's placeholders; `{{deployment}}`, `{{install_id}}` and `{{system_name_word}}` alone may be empty. @type {Readonly<Record<string, keyof Config>>} */
export const PLACEHOLDERS = Object.freeze({
  deployment: 'deployment',
  install_id: 'installId',
  project: 'project',
  dataset: 'dataset',
  repo_owner: 'repoOwner',
  repo_name: 'repoName',
  repo: 'repo',
  journal_repo: 'journalRepo',
  repo_url: 'repoUrl',
  board_number: 'boardNumber',
  supabase_dev: 'supabaseDev',
  supabase_prod: 'supabaseProd',
  system_name: 'systemName',
  system_name_word: 'systemNameWord',
  reports_bucket: 'reportsBucket',
  locks_bucket: 'locksBucket',
  time_zone: 'timeZone',
  region: 'region',
  test_machine: 'testMachine',
  runner_repository: 'runnerRepository',
  billing_export: 'billingSource',
  billing_unread: 'billingNote',
});

/** What an unset RT_REPORT_PRODUCT_FOLDERS reads, and every reader under RT_PRODUCT_FACTS=off. */
export const OLD_REPORT_PRODUCT_FOLDERS = Object.freeze(['tools/qa']);

/** A regex (RE2 and JavaScript alike) for a path under one of `folders`; none matches nothing. @param {readonly string[]} folders */
export const foldersPattern = (folders) => (folders.length ? `^(?:${folders.map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})/` : '[^\\s\\S]');

/** The billing export's columns the cost views read, as a table of no row: what they read where the export is not read (#1986). */
export const NO_BILLING_ROWS =
  '(SELECT CAST(NULL AS TIMESTAMP) AS usage_start_time, CAST(NULL AS TIMESTAMP) AS export_time, CAST(NULL AS FLOAT64) AS cost, CAST(NULL AS FLOAT64) AS currency_conversion_rate, ' +
  'STRUCT(CAST(NULL AS STRING) AS description) AS service, STRUCT(CAST(NULL AS STRING) AS description) AS sku, STRUCT(CAST(NULL AS STRING) AS id) AS project, ' +
  'ARRAY<STRUCT<amount FLOAT64>>[] AS credits LIMIT 0)';
/** RT_BILLING_EXPORT's table, or null for unset and none. @param {string | null | undefined} raw */
const billTable = (raw) => (raw == null || raw === NONE ? null : raw);
/** Why no table is read, or null where one is named. @param {string | null | undefined} raw */
const billUnread = (raw) => (billTable(raw) == null ? `RT_BILLING_EXPORT is ${raw == null ? 'unset' : NONE}` : null);
/** {{billing_export}}: the table in backquotes, or NO_BILLING_ROWS where `why` says it is not read. @param {string | null} table @param {string | null} why */
export const billingSourceOf = (table, why) => (why == null ? `\`${table}\`` : NO_BILLING_ROWS);
/** {{billing_unread}}: `why` as a quoted string, or a NULL one. @param {string | null} why */
export const billingNoteOf = (why) => (why == null ? 'CAST(NULL AS STRING)' : `'${String(why).replace(/[\\']/g, '\\$&')}'`);

/** productFact() without importing product.mjs: this file runs as a copy beside settings.mjs alone. @param {string} key @returns {string | null} */
const factOfCheckout = (key) => {
  const settings = loadSettings();
  return settings.get('productFacts') === 'off' ? null : (settings.get(key) ?? null);
};

const require = createRequire(import.meta.url);

/** The release class's names from the product's declaration (release-files.mjs), as the twins' {{release_files}}. @param {(key: string) => string | null} fact @returns {string} */
const releaseAlternation = (fact) => {
  const { loadReleaseFiles, releaseAlternation: alternation } = require('../train/release-files.mjs');
  return alternation(loadReleaseFiles({ fact }));
};

/** Placeholders the product's facts fill, read only when a template uses one. @type {Readonly<Record<string, (fact?: (key: string) => string | null) => string>>} */
export const FACT_PLACEHOLDERS = Object.freeze({
  product_folders: (fact = factOfCheckout) => {
    const value = fact('reportProductFolders');
    return foldersPattern(value == null ? OLD_REPORT_PRODUCT_FOLDERS : value === NONE ? [] : value.split(' '));
  },
  release_files: (fact = factOfCheckout) => releaseAlternation(fact),
});
const FACT_PLACEHOLDER_FILLERS = new Map(Object.entries(FACT_PLACEHOLDERS));

/**
 * @typedef {object} Config
 * @property {string} project
 * @property {string} dataset
 * @property {(typeof import('./settings.mjs').CODE_HOSTS)[number]} codeHost  RT_CODE_HOST
 * @property {string} repoOwner
 * @property {string} repoName
 * @property {number} boardNumber
 * @property {string} supabaseDev
 * @property {string} supabaseProd
 * @property {string} systemName
 * @property {string} systemNameWord  RT_SYSTEM_NAME as one shell word in a build's JSON string, '' when unset (#651)
 * @property {string} repo           owner/name
 * @property {string} journalRepo    the journal rows' stamp: owner/name, with the install id after a clean start (#674)
 * @property {string} repoUrl        its page on its code host
 * @property {string} reportsBucket  <project>-test-reports
 * @property {string} locksBucket    <project>-train-locks
 * @property {boolean} cloud         false for RT_GCP_PROJECT=none
 * @property {string} reportsDir     <the state folder>/reports, the local runs' reports
 * @property {string | null} deployment  RT_DEPLOYMENT, or null: the first deployment
 * @property {string | null} installId  the install's id after a clean start under a reused name (#674), or null
 * @property {string} timeZone       RT_TIME_ZONE, an IANA name
 * @property {string} region         RT_GCP_REGION
 * @property {string} testMachine    RT_TEST_MACHINE
 * @property {string} carTestMachine  RT_CAR_TEST_MACHINE
 * @property {string} runnerRepository  RT_RUNNER_REPOSITORY
 * @property {string | null} billingExport  RT_BILLING_EXPORT's table, <project>.<dataset>.<table>, or null: none or unset (#1986)
 * @property {string | null} billingUnread  why the cost views read no bill, or null: they read billingExport; the installer sets it for a table it cannot read
 * @property {string} billingSource  {{billing_export}}: the table in backquotes, or NO_BILLING_ROWS
 * @property {string} billingNote    {{billing_unread}}: billingUnread as an SQL string, or a NULL one
 * @property {string} probeJob       RT_PROBE_JOB, or its deployment's default (#609)
 * @property {string} coverageJob    RT_COVERAGE_JOB, the same
 * @property {string} trainJob       RT_NIGHTLY_TRAIN_JOB, the same
 * @property {string} jobMark        what a job's description carries: the deployment that made it (#644)
 * @property {(job: 'probeJob' | 'coverageJob' | 'trainJob', description: string) => string} takeJob  the job's name, when the job its project holds may be written over
 * @property {(table: string) => string} table  `project.dataset.table` in backquotes
 * @property {(key: Key | 'deployment') => string} sourceOf  where a value came from
 */

/**
 * @typedef {object} Options
 * @property {Record<string, string | undefined>} [env]  the environment (process.env)
 * @property {string | null} [root]  the checkout whose rational-trains.env is read (this file's)
 * @property {Partial<typeof import('./settings.mjs').PROBES>} [probes]  steps 3 and 4
 * @property {import('./settings.mjs').Settings} [settings]  a loader to resolve through, in place of one over env, root and probes
 */

/** A value no step has: --show prints it as not configured; any other error stops --show. */
class NotConfigured extends ConfigError {}

/** RT_GCP_PROJECT=none asked for a project: a cloud-only caller stops, naming the switch. */
export class NoGoogleCloud extends ConfigError {
  /** @param {string} what */
  constructor(what) {
    super(`Google Cloud is off (RT_GCP_PROJECT=none): ${what} has no project`, 'RT_GCP_PROJECT');
    this.name = 'NoGoogleCloud';
  }
}

/** RT_BOARD_NUMBER=none asked for a number. */
class NoBoard extends ConfigError {}

/** `text` single-quoted for the shell, its `$` doubled for Cloud Build, escaped for a JSON string. @param {string} text */
export const buildWord = (text) => JSON.stringify(`'${text.replaceAll("'", "'\\''").replaceAll('$', '$$$$')}'`).slice(1, -1);

/** A resolver over its own environment, files and probes. @param {Options} [options] @returns {Config} */
export function loadConfig({ env = process.env, root = checkoutRoot(), probes = {}, settings = loadSettings({ env, root, probes }) } = {}) {
  const primary = primaryCheckout(root);

  /** @type {Map<Key, { value: string, source: string }>} */
  const resolved = new Map();

  /** @param {Key} key */
  const resolve = (key) => {
    const hit = resolved.get(key);
    if (hit) return hit;
    const found = settings.resolve(key);
    if (!found) throw missing(key);
    const out = { value: found.value, source: found.text };
    resolved.set(key, out);
    return out;
  };

  /** One message for every missing value, naming the file to create. @param {Key} key */
  const missing = (key) => {
    const spec = KEYS[key];
    const file = settings.envFile();
    const rootFile = root ? path.join(root, ENV_FILE) : `${ENV_FILE} at the repository root`;
    const shared = primary && primary !== root ? ` (nor ${path.join(primary, ENV_FILE)}, which every worktree of that checkout reads)` : '';
    const where = file ? `${file} has no ${spec.variable}` : `there is no ${rootFile}${shared}`;
    const tried = spec.probe === 'project' ? '; the metadata server and `gcloud config get-value project` have none' : spec.probe === 'repo' ? '; `git remote get-url origin` names no GitHub repository' : '';
    const fix = file
      ? `Add ${spec.variable}=… to ${file} (${EXAMPLE_FILE} at the repository root lists every name)`
      : `Create ${rootFile} from ${EXAMPLE_FILE} beside it and fill it in`;
    const what = spec.what[0].toUpperCase() + spec.what.slice(1);
    return new NotConfigured(`${what} is not configured (${spec.variable}): it is not in the environment, and ${where}${tried}. ${fix}, or set ${spec.variable} in the environment. Nothing is assumed in its place.`);
  };

  /** @param {Key} key */
  const value = (key) => resolve(key).value;

  /** Unset, in a copy without settings.defaults.conf, is its default. */
  const codeHost = () => /** @type {Config['codeHost']} */ (settings.get('codeHost') ?? 'github');

  /** A key whose default is settings.defaults.conf's: a copy without that file says so. @param {string} key */
  const systemValue = (key) => {
    const v = settings.get(key);
    if (v == null) throw new ConfigError(`${settings.entry(key).variable} has no value: ${systemPrefix()}settings.defaults.conf, which holds its default, is not beside lib/`);
    return v;
  };

  /** @param {string} what */
  const projectFor = (what) => {
    const project = value('project');
    if (project === NONE) throw new NoGoogleCloud(what);
    return project;
  };

  /** @type {Config} */
  const cfg = {
    get project() {
      return projectFor('this command');
    },
    get dataset() {
      return value('dataset');
    },
    get codeHost() {
      return codeHost();
    },
    get repoOwner() {
      return value('repoOwner');
    },
    get repoName() {
      return value('repoName');
    },
    get boardNumber() {
      const board = value('boardNumber');
      if (board === NONE) throw new NoBoard('no board: RT_BOARD_NUMBER is none', 'RT_BOARD_NUMBER');
      return Number(board);
    },
    get supabaseDev() {
      return value('supabaseDev');
    },
    get supabaseProd() {
      return value('supabaseProd');
    },
    get systemName() {
      return value('systemName');
    },
    get systemNameWord() {
      return buildWord(settings.get('systemName') ?? '');
    },
    get repo() {
      return `${value('repoOwner')}/${value('repoName')}`;
    },
    get journalRepo() {
      const repo = `${value('repoOwner')}/${value('repoName')}`;
      return files ? files.journalRepo(repo, files.installId({ env, deployment: settings.get('deployment') })) : repo;
    },
    get repoUrl() {
      const { HOSTS } = /** @type {typeof import('./code-host/remotes.mjs')} */ (require('./code-host/remotes.mjs'));
      return HOSTS[codeHost()].web(`${value('repoOwner')}/${value('repoName')}`).repository;
    },
    get reportsBucket() {
      return `${projectFor('the reports bucket')}-test-reports`;
    },
    get locksBucket() {
      return `${projectFor('the lane-lock bucket')}-train-locks`;
    },
    get cloud() {
      return !googleCloudOff(settings);
    },
    get reportsDir() {
      if (!files) throw new ConfigError(`the reports folder is named by lib/files.mjs, which is not beside ${systemPrefix()}lib/config.mjs here`);
      return path.join(files.stateDir(env.HOME?.trim() || os.homedir(), settings.get('deployment')), 'reports');
    },
    get deployment() {
      return settings.get('deployment');
    },
    get installId() {
      return files ? files.installId({ env, deployment: settings.get('deployment') }) : null;
    },
    get timeZone() {
      return settings.get('timeZone') ?? 'UTC';
    },
    get region() {
      return systemValue('region');
    },
    get testMachine() {
      return systemValue('testMachine');
    },
    get carTestMachine() {
      return systemValue('carTestMachine');
    },
    get runnerRepository() {
      return systemValue('runnerRepository');
    },
    get billingExport() {
      return billTable(settings.get('billingExport'));
    },
    get billingUnread() {
      return billUnread(settings.get('billingExport'));
    },
    get billingSource() {
      const raw = settings.get('billingExport');
      return billingSourceOf(billTable(raw), billUnread(raw));
    },
    get billingNote() {
      return billingNoteOf(billUnread(settings.get('billingExport')));
    },
    get probeJob() {
      return cloudJobOf(settings, 'probeJob');
    },
    get coverageJob() {
      return cloudJobOf(settings, 'coverageJob');
    },
    get trainJob() {
      return cloudJobOf(settings, 'trainJob');
    },
    get jobMark() {
      return jobMark(settings.get('deployment') ?? null);
    },
    takeJob: (job, description) => takeJob(settings, job, description),
    table: (name) => {
      if (!/^[A-Za-z0-9_]+$/.test(String(name))) throw new ConfigError(`not a table name: ${JSON.stringify(String(name).slice(0, 80))}`);
      return `\`${projectFor(`the journal's table ${name}`)}.${value('dataset')}.${name}\``;
    },
    sourceOf: (key) => (key === 'deployment' ? (settings.resolve('deployment')?.text ?? 'not set: the first deployment') : resolve(key).source),
  };
  return cfg;
}

/** @type {Config | null} */
let shared = null;

/** This process's names, resolved once on first use. */
export function config() {
  return (shared ??= loadConfig({ settings: ownSettings() }));
}

/** RT_TIME_ZONE, the zone of the journal's days and of every comment's times. @returns {string} */
export const timeZone = () => config().timeZone;

/** RT_GCP_REGION. @returns {string} */
export const region = () => config().region;

/** "Lisbon", "New York", "UTC"; an Etc/ zone whole, as Etc/GMT+5 is UTC−5. @param {string} [zone] @returns {string} */
export const zoneName = (zone = timeZone()) => (zone.startsWith('Etc/') ? zone : zone.slice(zone.lastIndexOf('/') + 1).replaceAll('_', ' '));

/** owner/name for `env` laid over process.env; the dispatcher hands it on as GH_REPO. @param {Record<string, string | undefined>} [env] */
export const repoOf = (env = process.env) => (env === process.env ? config() : loadConfig({ env: { ...process.env, ...env } })).repo;

/**
 * A template filled in; an unknown `{{name}}` throws, never reaching BigQuery or Cloud Build as text.
 * @param {string} text
 * @param {Config} [cfg]
 * @param {{ fact?: (key: string) => string | null }} [options]
 * @returns {string}
 */
export function renderTemplate(text, cfg = config(), { fact = factOfCheckout } = {}) {
  return String(text).replace(/\{\{([^{}]*)\}\}/g, (_, name) => {
    const trimmed = String(name).trim();
    const filler = FACT_PLACEHOLDER_FILLERS.get(trimmed);
    if (filler) return filler(fact);
    const key = PLACEHOLDERS[trimmed];
    if (!key) throw new ConfigError(`unknown placeholder {{${name}}}: the names are ${[...Object.keys(PLACEHOLDERS), ...Object.keys(FACT_PLACEHOLDERS)].join(', ')}`);
    return String(cfg[key] ?? '');
  });
}

/** The placeholders a template uses, each once. @param {string} text */
export const placeholdersOf = (text) => [...new Set([...String(text).matchAll(/\{\{([^{}]*)\}\}/g)].map((m) => m[1].trim()))];

/**
 * @typedef {object} CheckItem
 * @property {string} label
 * @property {boolean | ((settings: ReturnType<typeof loadSettings>) => boolean)} [required]  needed for its group to work
 * @property {string[]} [variables]
 * @property {string} [login]  a LoginName, or the code host's own
 * @property {string} [own]  the setting that gives the factory an account of its own in the login's place
 * @property {string} [unset]  the warning said where no level sets it
 * @typedef {'claude' | 'gcloud' | 'codex' | 'wrangler' | 'deepseekFile' | 'kimiFile' | 'supabaseFile'} LoginName
 * @typedef {{ name: string, required: boolean, why: string, items: CheckItem[] }} CheckGroup
 * @typedef {import('./code-host/remotes.mjs').Needs} Needs
 */

/** What this machine needs to reach the host RT_CODE_HOST names (#2920). @param {Pick<ReturnType<typeof loadSettings>, 'get'>} settings @returns {Needs} */
function hostNeeds(settings) {
  const { HOSTS } = /** @type {typeof import('./code-host/remotes.mjs')} */ (require('./code-host/remotes.mjs'));
  return HOSTS[/** @type {Config['codeHost']} */ (settings.get('codeHost') ?? 'github')].needs;
}

/** The groups of rational-trains.env.example, in its order, the code host's as that host names it. @param {Needs} needs @returns {readonly CheckGroup[]} */
export const groupsFor = ({ name, login }) => Object.freeze([
  {
    name: 'Claude',
    required: true,
    why: 'the conductor, the developers and the Sonnet reviewer run claude on the subscription, or on the API key under RT_CLAUDE_ACCESS=api-key',
    items: [
      { label: 'the subscription: claude logged in to claude.ai (or its token)', required: (s) => claudeAccess(s) !== API_KEY, login: 'claude', variables: ['CLAUDE_CODE_OAUTH_TOKEN'] },
      { label: 'an Anthropic API key, used only under RT_CLAUDE_ACCESS=api-key', required: (s) => claudeAccess(s) === API_KEY, variables: ['ANTHROPIC_API_KEY'] },
    ],
  },
  {
    name,
    required: true,
    why: 'the issues, the pull requests and the board',
    items: [
      { label: `${login.label}${login.variables.length ? ` (or ${login.variables.join(' or ')})` : ''}`, required: true, login: login.key, variables: [...login.variables], own: login.own },
      { label: "the repository's owner", required: true, variables: ['RT_REPO_OWNER'] },
      { label: "the repository's name", required: true, variables: ['RT_REPO_NAME'] },
      { label: 'the display name the trains go by', variables: ['RT_SYSTEM_NAME'], unset: `warning: neither ${PRODUCT_FILE} nor ${ENV_FILE} names it, so the deployment's name stands in, else the repository's; add RT_SYSTEM_NAME=… to ${PRODUCT_FILE} (#1415)` },
      { label: "Train Guard's board (none or unset: no board)", variables: ['RT_BOARD_NUMBER'] },
      { label: "the deployment's name, for a second deployment on this machine and project (unset: the first)", variables: ['RT_DEPLOYMENT'] },
    ],
  },
  {
    name: 'Other reviewers',
    required: false,
    why: 'Codex, DeepSeek and Gemini beside Sonnet',
    items: [
      { label: 'Codex: the OpenAI key (or codex logged in)', login: 'codex', variables: ['OPENAI_API_KEY'] },
      { label: "DeepSeek's key", login: 'deepseekFile', variables: ['DEEPSEEK_API_KEY'] },
      { label: 'a Gemini API key (the cloud reviewer runs on Vertex, by the Google Cloud project)', variables: ['GEMINI_API_KEY'] },
    ],
  },
  {
    name: 'Google Cloud',
    required: false,
    why: 'the cloud preset: the journal, the cloud tests, the Gemini job; RT_GCP_PROJECT=none: off',
    items: [
      { label: 'the project', required: true, variables: ['RT_GCP_PROJECT'] },
      { label: "the journal's dataset", required: (s) => !googleCloudOff(s), variables: ['RT_DATASET'] },
      { label: 'gcloud logged in', required: (s) => !googleCloudOff(s), login: 'gcloud' },
      { label: "a service account's key file", variables: ['GOOGLE_APPLICATION_CREDENTIALS'] },
    ],
  },
  {
    name: 'Supabase',
    required: false,
    why: "only if the product uses it: the migration ledger, the mobile sweep's guard",
    items: [
      { label: 'the dev project', required: true, variables: ['RT_SUPABASE_DEV'] },
      { label: 'the production project', required: true, variables: ['RT_SUPABASE_PROD'] },
      { label: 'the Management API token', required: true, login: 'supabaseFile', variables: ['SUPABASE_ACCESS_TOKEN'] },
    ],
  },
  {
    name: 'PostHog',
    required: false,
    why: 'only if the product uses it: feature flags, tiles',
    items: [
      { label: 'the host', required: true, variables: ['POSTHOG_HOST'] },
      { label: 'the project', required: true, variables: ['POSTHOG_PROJECT_ID'] },
      { label: 'a personal API key', required: true, variables: ['POSTHOG_PERSONAL_API_KEY'] },
    ],
  },
  {
    name: 'Cloudflare',
    required: false,
    why: 'only if the product uses it: Pages checks, deploys',
    items: [
      { label: 'the account', variables: ['CLOUDFLARE_ACCOUNT_ID'] },
      { label: 'wrangler logged in (or an API token)', required: true, login: 'wrangler', variables: ['CLOUDFLARE_API_TOKEN'] },
    ],
  },
  {
    name: 'Notifications',
    required: false,
    why: `the push to a phone (ntfy); the watchdog's installed copy reads ~/.config/${MACHINE_DIR}/notify.env alone`,
    items: [
      { label: 'the topic', required: true, variables: ['NTFY_TOPIC'] },
      { label: 'the server', variables: ['NTFY_SERVER'] },
      { label: 'an access token', variables: ['NTFY_TOKEN'] },
      { label: "the push's command", variables: ['WATCHDOG_NOTIFY_CMD'] },
    ],
  },
]);

/** The registry's keys none of `groups` holds, so --check names every key. @param {readonly CheckGroup[]} groups */
function remainingGroups(groups) {
  const named = new Set(groups.flatMap((g) => g.items.flatMap((i) => i.variables ?? [])));
  const rest = REGISTRY.filter((e) => !named.has(e.variable));
  /** @param {string} name @param {string} why @param {(e: import('./settings.mjs').Entry) => boolean} pick @returns {CheckGroup} */
  const group = (name, why, pick) => ({ name, required: false, why, items: rest.filter(pick).map((e) => ({ label: e.what, variables: [e.variable] })) });
  return [
    group('The system\'s defaults', `${systemPrefix()}settings.defaults.conf holds them; this developer may change one`, (e) => e.levels.includes('system')),
    group("The product's", 'rational-trains.product.conf holds them, never this file', (e) => !e.levels.includes('system') && e.levels.includes('project')),
    group("This developer's other names", `rational-trains.env or ~/.config/${MACHINE_DIR}/`, (e) => !e.levels.includes('system') && !e.levels.includes('project')),
  ].filter((g) => g.items.length);
}

/** Whether a command succeeds, its output never kept. @param {string} file @param {string[]} args */
const succeeds = (file, args) => {
  try {
    execFileSync(file, args, { stdio: 'ignore', timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
};

/** A file that is there: a login's own file, never read. @param {string} file */
const isFile = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** #2305: where Claude Desktop keeps the Claude Code it bundles, a folder per version. @param {string} home @param {string | null} platform @param {Record<string, string | undefined>} [env] */
export const desktopCliDir = (home, platform, env = {}) =>
  platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code') : path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Claude', 'claude-code');

/** @param {string} a @param {string} b */
const newerFirst = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const at = x.findIndex((n, i) => n !== (y[i] ?? -1));
  return at < 0 ? y.length - x.length : (y[at] ?? -1) - x[at];
};

/** @param {string} dir */
const listed = (dir) => {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
};

/** @param {string} file */
const runnable = (file) => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/**
 * #2305: the claude the setup and the doctor run, the PATH's, else the newest Claude Desktop bundles; null for neither.
 * @param {{ env: Record<string, string | undefined>, home?: string, platform?: string | null, onPath?: () => string, list?: (dir: string) => string[], isFile?: (file: string) => boolean }} o  platform: unset, both platforms' folders (#193: only lib/platform.mjs reads it)
 * @returns {{ path: string, desktop: boolean } | null}
 */
export function claudeCli({ env, home = env.HOME || os.homedir(), platform, onPath, list = listed, isFile = runnable }) {
  const found = onPath ? onPath() : String(spawnSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8', env: /** @type {NodeJS.ProcessEnv} */ (env), timeout: 10_000 }).stdout ?? '').trim();
  if (found) return { path: found, desktop: false };
  const dirs = platform ? [desktopCliDir(home, platform, env)] : ['linux', 'darwin'].map((p) => desktopCliDir(home, p, env));
  const versions = dirs.flatMap((dir) => list(dir).filter((v) => v.split('.').every((n) => /^\d+$/.test(n))).map((v) => ({ v, at: path.join(dir, v) })));
  for (const { at } of versions.sort((a, b) => newerFirst(a.v, b.v))) {
    const file = [path.join(at, 'claude'), ...list(at).map((sub) => path.join(at, sub, 'claude'))].find(isFile);
    if (file) return { path: file, desktop: true };
  }
  return null;
}

/**
 * #2305: the claude a conductor starts where DISPATCH_CLAUDE names none: ~/.local/bin/claude where it is, else Claude Desktop's
 * newest, read at each start so a Desktop update never strands it; never one off the PATH. Null for neither.
 * @param {{ home: string, env?: Record<string, string | undefined>, platform?: string | null, list?: (dir: string) => string[], isFile?: (file: string) => boolean }} o
 */
export function conductorClaude({ home, env = {}, platform, list = listed, isFile = runnable }) {
  const own = path.join(home, '.local', 'bin', 'claude');
  if (isFile(own)) return own;
  return claudeCli({ env, home, platform, onPath: () => '', list, isFile })?.path ?? null;
}

/**
 * #2400: the absolute claude a gate or a reviewer runs: the PATH's, else ~/.local/bin/claude, else Claude Desktop's newest;
 * with none, an error naming where it looked.
 * @param {Record<string, string | undefined>} env @param {{ onPath?: () => string, list?: (dir: string) => string[], isFile?: (file: string) => boolean }} [o]
 */
export function claudeToRun(env, { onPath, list = listed, isFile = runnable } = {}) {
  const home = env.HOME || os.homedir();
  const cli = claudeCli({ env, home, onPath, list, isFile });
  if (cli && !cli.desktop) return cli.path;
  const own = path.join(home, '.local', 'bin', 'claude');
  if (isFile(own)) return own;
  if (cli) return cli.path;
  const desktop = ['linux', 'darwin'].map((p) => desktopCliDir(home, p, env));
  throw new Error(`no claude on the PATH, in Claude Desktop's ${desktop.join(' or ')}, or at ${own}`);
}

/** The claude to run: claudeCli's, else the bare name, whose failure says it is missing. @param {Record<string, string | undefined>} env */
export const claudeBin = (env) => claudeCli({ env })?.path ?? 'claude';

/** The names that pick claude's provider or credential over its own stored login (claude-pr.mjs's PROVIDER). */
export const PROVIDER_ENV = /^(?:ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH|AWS_BEARER_TOKEN_BEDROCK$)/;

/**
 * The logins --check looks for, each where found or null; files are stat()ed, never read.
 * @param {ReturnType<typeof loadSettings>} settings
 * @param {Record<string, string | undefined>} env
 * @param {string | null} root
 * @returns {Record<LoginName, () => string | null>}
 */
export function defaultLogins(settings, env, root) {
  const home = env.HOME ?? os.homedir();
  /** @param {string} p */
  const inHome = (p) => (p.startsWith('~/') ? path.join(home, p.slice(2)) : p);
  /** A setting, or null when unset or refused (--check reports the refusal on its own row). @param {string} key */
  const quietly = (key) => {
    try {
      return settings.get(key);
    } catch (error) {
      if (error instanceof ConfigError) return null;
      throw error;
    }
  };
  return {
    claude: () => {
      try {
        const stored = Object.fromEntries(Object.entries(env).filter(([name]) => !PROVIDER_ENV.test(name)));
        const out = execFileSync(claudeBin(env), ['auth', 'status', '--json'], { encoding: 'utf8', env: stored, stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 });
        const status = JSON.parse(out);
        if (status?.loggedIn !== true) return null;
        return status.authMethod === 'claude.ai' ? '`claude auth status`: the subscription' : null;
      } catch {
        return null;
      }
    },
    gcloud: () => {
      try {
        const out = execFileSync('gcloud', ['auth', 'list', '--filter=status:ACTIVE', '--format=value(account)'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 });
        return out.trim() ? '`gcloud auth list`: an active account' : null;
      } catch {
        return null;
      }
    },
    codex: () => (isFile(path.join(env.CODEX_HOME ?? path.join(home, '.codex'), 'auth.json')) ? "codex's login file" : null),
    wrangler: () => (isFile(path.join(home, '.config', '.wrangler', 'config', 'default.toml')) || isFile(path.join(home, '.wrangler', 'config', 'default.toml')) ? "wrangler's login file" : null),
    deepseekFile: () => {
      const file = quietly('deepseekKeyFile');
      return file && isFile(inHome(file)) ? 'RT_DEEPSEEK_KEY_FILE, its old place' : null;
    },
    kimiFile: () => {
      const file = quietly('kimiKeyFile');
      return file && isFile(inHome(file)) ? 'RT_KIMI_KEY_FILE' : null;
    },
    supabaseFile: () => {
      const rel = quietly('supabaseTokenFile');
      const primary = primaryCheckout(root);
      const found = rel && [root, primary].some((d) => d && isFile(path.join(d, rel)));
      return found ? 'RT_SUPABASE_TOKEN_FILE, its old place' : null;
    },
  };
}

/** The code host's own login, by its key, as defaultLogins gives the others. @param {Needs} needs @returns {Record<string, () => string | null>} */
export const hostLogin = ({ login: { key, ask } }) => ({ [key]: () => (succeeds(ask[0], ask.slice(1)) ? `\`${ask.join(' ')}\`` : null) });

/** An item's variables, with the setting that stands for a login where it has a value but `none`, refused or not (#2965). @param {CheckItem} item @param {ReturnType<typeof loadSettings>} settings */
function variablesOf({ variables = [], own }, settings) {
  if (!own) return variables;
  const { variable } = settings.entry(own);
  try {
    return (settings.resolve(variable)?.value ?? NONE) === NONE ? variables : [variable, ...variables];
  } catch (error) {
    if (error instanceof ConfigError) return [variable, ...variables];
    throw error;
  }
}

/** @param {string | null | undefined} note */
const noteOf = (note) => (note ? `: ${note}` : '');

/**
 * #1415, the deployment check's item: where the trains' name is read from; nothing names it is a warning.
 * @param {Pick<ReturnType<typeof loadSettings>, 'sourceOf'>} settings @returns {{ ok: true, note: string, warn?: true }}
 */
export function nameVerdict(settings) {
  const from = settings.sourceOf('systemName');
  if (!from) return { ok: true, note: `neither the product file nor this machine names it: the deployment's name stands in, else the repository's; add the line RT_SYSTEM_NAME=… to ${PRODUCT_FILE}`, warn: true };
  return { ok: true, note: from.level === 'project' ? "the product's, from its product file" : `this machine's own (${from.level === 'env' ? 'the environment' : 'its local files'}), over the product file's` };
}

/** A key its reader takes from the environment alone, set only in a file no shell exported. @param {string} variable @param {string} file */
export const onlyInFile = (variable, file) => `${variable} is only in ${file}, and its reader takes it from the environment alone`;

/**
 * Every group, set or missing; status 1 when a required group misses a required item. Never prints a value.
 * @param {{ env?: Record<string, string | undefined>, root?: string | null, localDir?: string | null, probes?: Partial<typeof import('./settings.mjs').PROBES>, logins?: Record<string, () => string | null>, needs?: Needs }} [options]  needs: a code host's, in place of the settings'
 * @returns {{ lines: string[], status: number }}
 */
export function checkSettings({ env = process.env, root = checkoutRoot(), localDir, probes = {}, logins = {}, needs } = {}) {
  const settings = loadSettings({ env, root, localDir, probes });
  /** @type {string[]} */
  const lines = [];
  try {
    settings.check();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { lines: [`settings: ${error.message}`, 'Nothing else is checked until that line is corrected.'], status: 1 };
  }
  const host = needs ?? hostNeeds(settings);
  /** @type {Record<string, () => string | null>} */
  const login = { ...defaultLogins(settings, env, root), ...hostLogin(host), ...logins };
  const groups = groupsFor(host);
  const envFile = settings.envFile();
  lines.push(envFile ? `Read: ${envFile}` : `Read: no ${ENV_FILE} (cp ${EXAMPLE_FILE} ${ENV_FILE} at the repository root)`);
  let status = 0;
  for (const group of [...groups, ...remainingGroups(groups)]) {
    /** @type {string[]} */
    const itemLines = [];
    const missingRequired = [];
    let anySet = false;
    for (const item of group.items) {
      /** @type {string | null} */
      let where = null;
      /** @type {string | null} */
      let refused = null;
      /** @type {string | null} */
      let inFileOnly = null;
      for (const variable of variablesOf(item, settings)) {
        /** @type {ReturnType<typeof settings.resolve>} */
        let found = null;
        try {
          found = settings.resolve(variable);
        } catch (error) {
          if (!(error instanceof ConfigError)) throw error;
          refused ??= error.message;
        }
        // A name its CLI reads from the environment alone does nothing in a file no shell exported.
        if (found && found.level !== 'env' && settings.entry(variable).fromEnvironment) {
          inFileOnly ??= `${onlyInFile(variable, found.file ? path.basename(found.file) : 'a file')}: export the file (set -a; . ./${ENV_FILE}; set +a)`;
          continue;
        }
        if (found) {
          where = `${variable} (${found.level}${found.file ? `: ${path.basename(found.file)}` : ''})`;
          break;
        }
      }
      // A refused value is never covered by a login: the CLI would take the refused value first (GH_TOKEN over gh's login).
      if (refused) where = null;
      else if (!where && item.login) where = login[item.login]();
      const required = typeof item.required === 'function' ? item.required(settings) : Boolean(item.required);
      if (where) anySet = true;
      else if (required || refused) missingRequired.push(item.label);
      const names = (item.variables ?? []).join(', ');
      const tail = where ? `: ${where}` : refused ? `: ${refused}` : `${required ? ' (required)' : ' (optional)'}${noteOf(inFileOnly ?? item.unset)}`;
      itemLines.push(`  ${where ? 'set    ' : refused ? 'refused' : 'missing'}  ${item.label}${names ? ` [${names}]` : ''}${tail}`);
      if (refused) status = 1;
    }
    const verdict = !missingRequired.length
      ? anySet || !group.items.length
        ? 'set'
        : 'missing, optional'
      : group.required
        ? 'missing, required'
        : anySet
          ? `partly set: ${missingRequired.length} required item(s) missing`
          : 'missing, optional';
    if (group.required && missingRequired.length) status = 1;
    lines.push(`${group.name}: ${verdict} (${group.why})`, ...itemLines);
  }
  // Read from the file's own lines, so a secret the environment overrides, or refuses, still counts.
  if (envFile) {
    try {
      const secrets = new Set(REGISTRY.filter((e) => e.secret).map((e) => e.variable));
      const secretSet = parseEnvLines(fs.readFileSync(envFile, 'utf8'), envFile, { quote: false }).some((l) => l.value !== '' && secrets.has(l.name));
      const mode = fs.statSync(envFile).mode & 0o777;
      if (secretSet && mode & 0o077) lines.push(`Note: ${envFile} holds a secret and is open to other users (mode ${mode.toString(8)}): chmod 600 it.`);
    } catch {
      // Read and checked a moment ago; gone or changed now: nothing to say.
    }
  }
  return { lines, status };
}

/** @param {string[]} argv */
export function main(argv) {
  const [first, second] = argv;
  try {
    if (first === '--check') {
      const { lines, status } = checkSettings();
      for (const line of lines) console.log(line);
      return status;
    }
    if (first === '--render') {
      if (!second) throw new ConfigError(`usage: node ${systemPrefix()}lib/config.mjs --render FILE (a template)`);
      process.stdout.write(renderTemplate(fs.readFileSync(second, 'utf8')));
      return 0;
    }
    const cfg = config();
    if (first === '--take-job') {
      if (!['probeJob', 'coverageJob', 'trainJob'].includes(second)) throw new ConfigError(`usage: node ${systemPrefix()}lib/config.mjs --take-job probeJob|coverageJob|trainJob DESCRIPTION (the job's, as its project holds it)`);
      process.stdout.write(`${cfg.takeJob(/** @type {'probeJob'} */ (second), argv[2] ?? '')}\n`);
      return 0;
    }
    if (first === '--show') {
      for (const key of /** @type {Key[]} */ (Object.keys(KEYS))) {
        try {
          const v = cfg[key];
          console.log(`${KEYS[key].variable.padEnd(17)} ${String(v).padEnd(24)} from ${cfg.sourceOf(key)}`);
        } catch (error) {
          if (error instanceof NoGoogleCloud || error instanceof NoBoard) {
            console.log(`${KEYS[key].variable.padEnd(17)} ${'none (off)'.padEnd(24)} from ${cfg.sourceOf(key)}`);
            continue;
          }
          console.log(`${KEYS[key].variable.padEnd(17)} (not configured)`);
          if (!(error instanceof NotConfigured)) throw error;
        }
      }
      const deployment = cfg.deployment;
      console.log(deployment == null ? `${'RT_DEPLOYMENT'.padEnd(17)} (not set: the first deployment, the first product's; its lane leases where they always were)` : `${'RT_DEPLOYMENT'.padEnd(17)} ${deployment.padEnd(24)} from ${cfg.sourceOf('deployment')}`);
      return 0;
    }
    const names = [...Object.keys(KEYS), 'repo', 'repoUrl', 'reportsBucket', 'locksBucket', 'cloud', 'reportsDir', 'region', 'testMachine', 'carTestMachine', 'runnerRepository', 'probeJob', 'coverageJob', 'trainJob', 'jobMark'];
    if (!first || !names.includes(first)) {
      console.error(`usage: node ${systemPrefix()}lib/config.mjs NAME | --show | --check | --render FILE | --take-job JOB DESCRIPTION (NAME: ${names.join(', ')})`);
      return 64;
    }
    process.stdout.write(`${first === 'cloud' ? (cfg.cloud ? 'on' : 'off') : cfg[/** @type {keyof Config} */ (first)]}\n`);
    return 0;
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`config: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
