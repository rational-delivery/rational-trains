#!/usr/bin/env node
// @ts-check
// node rational-trains/train/deployment.mjs --check [--root DIR] [--ticks-home DIR, where cron runs the ticks]    ✅ / ❌ / ➖ per item, never a value; exit 1 on any ❌
// node rational-trains/train/deployment.mjs --labels [--root DIR]   the commands for the missing labels, printed, never run
// Only reads, and opens the SQLite journal as its first write would: a missing resource is a person's step (docs/designs/second-deployment.md).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { managerOf, profileRefused } from '../ci/runner-tag.mjs';
import { installsAt } from '../lib/seams/product-adapter.mjs';
import { loginsOut } from '../lib/claude-login.mjs';
import { conductorClaude, defaultLogins, nameVerdict } from '../lib/config.mjs';
import { agentFile, agentState, labelOf, readAgent } from '../lib/launchd.mjs';
import { isWsl, jobEnv, PlatformError, platformOf, standIn } from '../lib/platform.mjs';
import { API_KEY, carReviewerList, claudeAccess, claudeAccountList, closeoutReviewerList, cloudJobOf, ConfigError, checkoutRoot, ENV_FILE, googleCloudOff, isMainModule, loadSettings, MACHINE_DIR, MACHINE_NAMES, machinePath, NONE, OLD_MACHINE_NAMES, parseRemote, primaryCheckout, PRODUCT_FILE, REPO_ROOT } from '../lib/settings.mjs';
import { loadFacts, loadProduct, noNightly, PRODUCT_KEYS, productLabel } from '../lib/product.mjs';
import { SIDE_LABELS } from '../lib/boundary.mjs';
import { gcloudEnv, gcloudToken, RUNTIME_PERMISSIONS, SERVICE_ACCOUNT, signInFix } from '../lib/gcloud.mjs';
import { installId, journalRepo, named, stateDir } from '../lib/files.mjs';
import { hookVerdict } from '../lib/session-hook-install.mjs';
import { conductorsVerdict } from '../lib/conductor-worktree.mjs';
import { openDatabase, SqliteRefused, untestedSqlite } from '../lib/sqlite.mjs';
import { placesOf, staleLine, taggedLines } from './dispatch-cron.mjs';
import { scheduleVerdict } from './journal-pull-schedule.mjs';
import { installWatchdog, unitAgent, watchdogPlaces, watchdogTimer } from './machine.mjs';
import { CODEX_MIN_VERSION, CODEX_UPGRADE, codexTooOld, codexVersionOf } from '../cloud-reviewer/codex-train.mjs';
import { sandboxRow, sandboxVerdict } from '../cloud-reviewer/lib/codex-sandbox.mjs';
import { boardIdFor } from './board-id.mjs';
import { FIELDS as SIGNAL_FIELDS } from './signal.mjs';
import { fieldOf } from '../quality/board.mjs';
import { ghText } from '../quality/gh.mjs';
import { TABLES } from '../quality/journal-check.mjs';
import { pullMinutes, query, TRAIN_STATES } from '../quality/journal.mjs';
import { journalFile } from '../quality/sqlite-schema.mjs';
import { readsVerdict } from '../quality/sqlite-reads.mjs';
import { BOARD_FIELDS } from '../quality/board-fields.mjs';
import { BILLING_VIEWS, installedBill } from '../quality/billing.mjs';
import { ORDER as STATUS_ORDER } from '../quality/statuses.mjs';
import { FACTORY_REPO, systemPrefix, systemRoot } from '../lib/system-root.mjs';
import { defaultAccount } from './usage.mjs';
import { dispatcherPushVerdict, pushChannelVerdict, pushOff } from './push-verdict.mjs';
import { ticksSettings } from './ticks-settings.mjs';
import { analysersVerdict, chosenExecutor, elsewhere, engineOf, IMAGE_ADAPTERS, readImagePins } from '../lib/image-tools.mjs';
import { onPath } from '../ci/static/on-path.mjs';
import { CLAUDE_SETTINGS, pluginVerdict, VERSIONS_ITEM } from './setup/plugin-settings.mjs';
import { changeWords, wizardChangesOff } from './wizard-changes.mjs';
import { listPlugins, readVersions, versionsVerdict } from '../lib/plugin-version.mjs';
import { sourceReleaseItems } from './source-release.mjs';
import { tablesAhead } from './tables-ahead.mjs';

export { changeWords, notesFileOf, wizardChangesOff } from './wizard-changes.mjs';

const RT = systemPrefix();

export const MARK = Object.freeze({ ok: '✅', bad: '❌', notMine: '➖', warn: '⚠️' });

/** @param {string} [product] the product's side label, RT_PRODUCT_LABEL as the checkout reads it */
export const labelsFor = (product = SIDE_LABELS.product) => [
  { name: 'P1', description: 'Priority 1' },
  { name: 'P2', description: 'Priority 2' },
  { name: 'P3', description: 'Priority 3: known issues and the backlog' },
  { name: product, description: "The product's side" },
  { name: SIDE_LABELS.system, description: "The system's side: Rational Trains" },
  { name: 'blocks-trains', description: 'A manual tail that holds the next train' },
  { name: 'quality-history', description: 'The pinned Quality history issue' },
  { name: 'ops', description: 'Operations' },
];

export const GEMINI_JOB = 'gemini-reviewer';
const GEMINI_KEYS = Object.freeze(['gemini', 'gemini_toolless']);
const REVIEWER_SECRET = 'github-reviewer-token';
/** Fixed words, never a reader's: the token must not reach a line. */
export const TOKEN_UNSENDABLE = `the stored ${REVIEWER_SECRET} holds a line break or a NUL, so it cannot be sent as a header: store it again as one line (its value is not shown)`;
export const TOKEN_NO_ANSWER = 'GitHub could not be asked with the token (no network, or a request error whose words are not shown, since they may quote the token)';

export const TOTAL_VIEWS = Object.freeze(['reviewer_discounts', 'v_gemini_reconcile']);

export const KEYED_VIEWS = Object.freeze(
  fs
    .readdirSync(path.join(systemRoot(), 'quality', 'views'))
    .filter((f) => /^[a-z0-9_]+\.sql$/.test(f))
    .map((f) => f.slice(0, -'.sql'.length))
    .filter((v) => !TOTAL_VIEWS.includes(v))
    .sort(),
);

export { BILLING_VIEWS };


export const BUILD_CONFIGS = Object.freeze(['cloudbuild-tests.yaml', 'cloudbuild-sweep.yaml', 'cloudbuild-e2e.yaml']);

/** A product's GitHub links a bare `#N` to its own issue, so a line citing the system's names its repository: rt#657 */
export const SYSTEM_ISSUES = FACTORY_REPO;

/**
 * @typedef {object} Io
 * @property {Record<string, string | undefined>} env
 * @property {string | null} root
 * @property {string} home
 * @property {string} codeRoot
 * @property {(args: string[]) => string} gh
 * @property {(file: string, args: string[]) => string | null} run
 * @property {(sql: string, project: string, params?: Record<string, string> | null) => Promise<Record<string, any>[]>} query
 * @property {(name: string, project: string) => string} secret
 * @property {(url: string, token: string) => Promise<number>} httpStatus
 * @property {() => string} token  the system account's, from the target checkout's settings and environment (#523)
 * @property {(project: string, permissions: readonly string[]) => Promise<string[]>} permissions  those the system account holds on the project
 * @property {Partial<Record<'gh' | 'gcloud', () => string | null>>} [logins]
 * @property {(file: string) => boolean} [exists]
 * @property {(bin: string) => boolean} [has]  a command on the PATH (#747)
 * @property {string} [arch]
 * @property {Partial<typeof import('../lib/settings.mjs').PROBES>} [probes]
 * @property {(id: string) => unknown} [requireSqlite]
 * @property {(sql: import('../quality/journal.mjs').Sql) => void} [prepareRead]  a registered read prepared on SQLite, in place of a ':memory:' journal's (#2111)
 * @property {import('../lib/plugin-version.mjs').List} [listPlugins]
 * @property {string} [ticksHome]  the HOME cron runs the ticks on, when not `home`
 * @property {() => import('../cloud-reviewer/lib/codex-sandbox.mjs').Verdict} [codexSandbox]  the probe, through its cache (#2099)
 */

/** @typedef {{ ok: boolean | null, note?: string, warn?: boolean }} Verdict */
/** @typedef {'repo' | 'board' | 'cloud'} Need */

const NEEDS = Object.freeze({ repo: 'RT_REPO_OWNER and RT_REPO_NAME', board: 'RT_BOARD_NUMBER', cloud: 'RT_GCP_PROJECT and RT_DATASET' });
/** @param {string} [note] */
const ok = (note) => ({ ok: true, note });
const bad = (/** @type {string} */ note) => ({ ok: false, note });
const notMine = (/** @type {string} */ note) => ({ ok: null, note });
const warn = (/** @type {string} */ note) => ({ ok: true, note, warn: true });

/** update-trial.mjs's branch, whose changes ride the update's pull request: #642 @param {Io} io @param {string} root */
const onUpdateTrial = (io, root) => io.run('git', ['-C', root, 'symbolic-ref', '-q', '--short', 'HEAD'])?.startsWith(`${SYSTEM_DIR}/v`) === true;

/**
 * #909: on an update's trial the copy is ahead of a user-scope plugin until the update merges, so that skew is not red there.
 * @param {string | null} root @param {{ env?: Record<string, string | undefined>, list?: import('../lib/plugin-version.mjs').List, trial?: boolean }} [o] @returns {Verdict}
 */
export function pluginVersionsVerdict(root, { env, list = listPlugins, trial = false } = {}) {
  if (!root || !trial) return versionsVerdict(root, { env, list });
  /** @type {ReturnType<typeof list> | undefined} */
  let listing;
  const once = /** @type {typeof list} */ ((at, e) => (listing ??= list(at, e)));
  const v = readVersions({ root, env, list: once });
  if (v.state === 'copy-ahead') return notMine(`an update's trial: the copy is ${v.copy} and the plugin ${v.plugin}, which follows it once the update merges`);
  return versionsVerdict(root, { env, list: once });
}

/** #796 @param {Pick<import('../lib/settings.mjs').Settings, 'atLevel' | 'sourceOf'>} settings @param {string} label the label read now */
export function labelVerdict(settings, label) {
  if (settings.atLevel('productLabel', 'project') != null) return ok(label);
  const from = settings.sourceOf('productLabel')?.text ?? "the core's fallback";
  return warn(`not in ${PRODUCT_FILE}: ${label} is read from ${from}, and 0.8.0 removes the fallback (${SYSTEM_ISSUES}#545); add the line RT_PRODUCT_LABEL=${label}`);
}

/** Never the command line, which carries the names it was given. @param {unknown} error */
const firstLine = (error) => {
  const e = /** @type {any} */ (error);
  const said = String(e?.stderr ?? '')
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  return (said ?? String(e?.message ?? error).split('\n')[0]).slice(0, 200);
};

/** Never read. @param {string} file */
const there = (file) => {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
};

/** @param {{ env?: Record<string, string | undefined>, root?: string | null }} [o] @returns {Io} */
export function defaultIo({ env = process.env, root = checkoutRoot() } = {}) {
  /** @type {import('../lib/settings.mjs').Settings | undefined} */
  let target;
  const settings = () => (target ??= loadSettings({ env, root, repoRoot: root ?? REPO_ROOT }));
  const token = () => gcloudToken({ env, settings: settings() });
  return {
    env,
    root,
    home: os.homedir(),
    codeRoot: REPO_ROOT,
    gh: (args) => ghText(args),
    run: (file, args) => {
      try {
        return execFileSync(file, args, { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'], ...(file === 'gcloud' ? { env: gcloudEnv({ env, settings: settings() }) } : {}) });
      } catch {
        return null;
      }
    },
    query: (sql, project, params = null) => query(sql, { token: token(), project, params, from: 'write' }),
    // A check's read of a value the runtime never reads: the operator's account, never RT_GCP_ACCOUNT's (#523).
    secret: (name, project) => execFileSync('gcloud', ['secrets', 'versions', 'access', 'latest', '--secret', name, '--project', project], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'], env }).trim(),
    token,
    permissions: async (project, permissions) => {
      const res = await fetch(`https://cloudresourcemanager.googleapis.com/v1/projects/${project}:testIamPermissions`, { method: 'POST', headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ permissions }), signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`testIamPermissions answered HTTP ${res.status}: ${(await res.json().catch(() => null))?.error?.message ?? 'no reason given'}`);
      return (await res.json())?.permissions ?? [];
    },
    // Never throws: a token with a line break makes Headers' error repeat it; 0 is "no answer".
    httpStatus: async (url, token) => {
      try {
        return (await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'rational-trains-deployment-check' }, signal: AbortSignal.timeout(20_000) })).status;
      } catch {
        return 0;
      }
    },
  };
}

/**
 * @param {ReturnType<typeof contextOf>} c
 * @param {Io} io
 * @returns {{ group: string, label: string, needs?: Need[], notMine?: string | null, check: () => Verdict | Promise<Verdict> }[]}
 */
function itemsOf(c, io) {
  const { settings, deployment } = c;
  const isNamed = deployment != null;
  const exists = io.exists ?? there;
  const logins = { ...defaultLogins(settings, io.env, io.root), ...io.logins };
  /** A named deployment must never take the first deployment's old path. @param {string} key @param {string} what */
  const fact = (key, what) => () => {
    const facts = loadFacts({ settings });
    if (facts.get(key) != null) return ok();
    if (!isNamed) return ok(`unset: the first deployment's old path, ${what}`);
    return bad(facts.on ? `unset: this deployment would take the first deployment's ${what}; set it in rational-trains.product.conf` : `RT_PRODUCT_FACTS=off: every fact reads as unset, the first deployment's ${what}`);
  };
  let columns = /** @type {Promise<{ all: Set<string>, keyed: Set<string> }> | null} */ (null);
  const tablesOf = () =>
    (columns ??= io.query(`SELECT table_name, COUNTIF(column_name = 'repo') AS repo FROM \`${c.project}.${c.dataset}.INFORMATION_SCHEMA.COLUMNS\` GROUP BY table_name`, c.project).then((rows) => ({
      all: new Set(rows.map((r) => String(r.table_name))),
      keyed: new Set(rows.filter((r) => Number(r.repo) > 0).map((r) => String(r.table_name))),
    })));
  /** @param {(all: Set<string>) => readonly string[]} wanted @param {string} what @param {string} step @param {(missing: string[], all: Set<string>) => string | null} [ahead] */
  const journalItem = (wanted, what, step, ahead = () => null) => async () => {
    const { all, keyed: have } = await tablesOf();
    const want = wanted(all);
    const missing = want.filter((t) => !have.has(t));
    if (!missing.length) return ok(`all ${want.length}`);
    const list = `not yet on ${missing.length} of ${want.length} ${what}`, later = ahead(missing, all);
    return later ? notMine(`${list}: ${later}`) : isNamed ? bad(`${list}: ${step}, before this deployment's first write`) : notMine(`${list}: the first deployment's writes do not need it; ${step} comes before a second deployment's first write`);
  };
  const offBoard = c.boardOff ? 'off (RT_BOARD_NUMBER none or unset: no board)' : null;
  const offCloud = c.cloudOff ? 'off (RT_GCP_PROJECT=none: no Google Cloud)' : null;
  const gemini = offCloud ??(carReviewerList(settings.get('carReviewers'))?.some((key) => GEMINI_KEYS.includes(key)) ? null : 'RT_CAR_REVIEWERS names no Gemini');
  const codexOff = [carReviewerList(settings.get('carReviewers')), closeoutReviewerList(settings.get('closeoutReviewers'))].some((list) => list?.includes('codex')) ? null : 'neither RT_CAR_REVIEWERS nor RT_CLOSEOUT_REVIEWERS names Codex';
  const mac = c.platform.platform === 'darwin';
  const checkout = primaryCheckout(io.root) ?? String(io.root);
  const places = (on = io) => placesOf({ env: on.env, home: on.home, checkout: () => checkout, deployment });
  const ticks = ticksIo(io);
  const timed = ticksSettings(settings, io, ticks);
  const crontabItem = {
    group: 'This machine',
    label: "the dispatcher's crontab line",
    check: () => {
      // A line commented out is tagged but never runs; a stale one runs nothing once its worktree has moved.
      const tagged = taggedLines(io.run('crontab', ['-l']) ?? '', deployment);
      const live = tagged.filter((l) => !/^\s*#/.test(l));
      const install = `${RT}train/dispatch.sh --install from this checkout, in manual mode`;
      if (live.length === 0) return bad(tagged.length ? `commented out, so it never runs: ${install}` : `not installed: ${install}`);
      if (live.length > 1) return bad(`${live.length} lines for this deployment, where one belongs`);
      const stale = staleLine(places(ticks), live);
      return stale ? bad(stale) : ok();
    },
  };
  const macItems = [
    { group: 'This machine', label: "the checkout's folder", check: () => folderVerdict(checkout, io.home) },
    { group: 'This machine', label: 'sleep on AC', check: () => sleepVerdict(io.run('pmset', ['-g', 'custom'])) },
    {
      group: 'This machine',
      label: "the dispatcher's schedule (LaunchAgent)",
      check: () => agentVerdict(ticks, labelOf('dispatcher', deployment), `${RT}train/dispatch.sh --install from this checkout, or switch it on in Login Items`, path.join(places().worktree, `${RT}train/dispatch.sh`)),
    },
  ];

  return [
    { group: 'The checkout', label: `its ${ENV_FILE}`, check: () => (settings.envFile() ? ok() : bad(`none at the checkout's root: cp ${ENV_FILE}.example ${ENV_FILE}, fill it in, chmod 600 it`)) },
    { group: 'The checkout', label: "the deployment's name (RT_DEPLOYMENT)", check: () => ok(isNamed ? 'set: a named deployment, its names its own' : 'unset: the first deployment, every name as before') },
    {
      group: 'The checkout',
      label: 'the repository (RT_REPO_OWNER, RT_REPO_NAME) is the checkout\'s origin',
      check: () => {
        if (!c.owner || !c.name) return bad(isNamed ? `a named deployment names its repository in ${ENV_FILE}, never by the remote alone` : 'not set, and the origin names no GitHub repository');
        const origin = parseRemote(io.run('git', ['-C', io.root ?? '.', 'remote', 'get-url', 'origin']) ?? '');
        if (!origin) return bad("the checkout's origin names no GitHub repository");
        return `${origin.owner}/${origin.name}`.toLowerCase() === c.repo.toLowerCase() ? ok() : bad("the settings name another repository than the checkout's origin");
      },
    },
    { group: 'The checkout', label: "Train Guard's board (RT_BOARD_NUMBER)", check: () => ok(c.boardOff ? "none or unset: no board; Train Guard's facts are read from the journal" : undefined) },
    {
      group: 'The checkout',
      label: 'the Google Cloud project and the journal (RT_GCP_PROJECT, RT_DATASET)',
      check: () => {
        if (c.cloudOff) return ok('none: no Google Cloud; the tests run on this machine and the journal is SQLite');
        return c.project && c.dataset ? ok(isNamed ? "the first deployment's own: one journal, keyed by repository" : undefined) : bad(`not set: add both to ${ENV_FILE}`);
      },
    },
    {
      group: 'The checkout',
      label: "the product's install (RT_INSTALL_COMMAND)",
      check: () => {
        const [facts, root] = [loadFacts({ settings }), io.root ?? REPO_ROOT];
        const v = installVerdict(root, facts.get('installCommand') ?? null, exists, { inputs: facts.get('installInputs') ?? null, adapter: facts.get('productAdapter') ?? null });
        const refused = v.ok ? profileRefused({ root, settings }) : null;
        return refused ? bad(refused) : v;
      },
    },
    { group: 'The checkout', label: `the plugin in ${CLAUDE_SETTINGS}`, check: () => pluginVerdict(io.root, RT) },
    { group: 'The checkout', label: VERSIONS_ITEM, check: () => pluginVersionsVerdict(io.root, { env: io.env, list: io.listPlugins, trial: io.root != null && onUpdateTrial(io, io.root) }) },
    ...sourceReleaseItems(io, `${SYSTEM_ISSUES}#2344`, () => accountsIn(settings, io).map((a) => a.dir)),

    {
      group: "The product's file",
      label: 'rational-trains.product.conf (RT_APP_DIR, RT_QA_DIR, RT_FLAG_REGISTRY)',
      check: () => {
        const p = loadProduct({ env: io.env, root: io.root ?? REPO_ROOT });
        try {
          for (const key of /** @type {(keyof typeof PRODUCT_KEYS)[]} */ (Object.keys(PRODUCT_KEYS))) void p[key];
        } catch (error) {
          if (!(error instanceof ConfigError)) throw error;
          return bad(firstLine(error));
        }
        return ok();
      },
    },
    { group: "The product's file", label: 'where a release is served (RT_PRODUCTION_URL)', check: fact('productionUrl', 'production address') },
    { group: "The product's file", label: 'the Pages project of its previews (RT_PREVIEW_PROJECT)', check: fact('previewProject', 'Pages project') },
    // No old path for any deployment: versions.mjs reads the loader.
    {
      group: "The product's file",
      label: 'the version line (RT_VERSION_LINE)',
      check: () => (settings.get('versionLine') != null ? ok() : bad("not given, and no version is worked out without it: add RT_VERSION_LINE=<major>.<phase> to rational-trains.product.conf, the first version of the product's train line (1.0: its first train is 1.0.0.0)")),
    },
    { group: "The product's file", label: "the product's side label (RT_PRODUCT_LABEL)", check: () => labelVerdict(settings, c.productLabel) },
    { group: "The product's file", label: 'the name the trains go by (RT_SYSTEM_NAME)', check: () => nameVerdict(settings) },
    {
      group: "The product's file",
      label: `the wizard's changes on origin/main, which the dispatcher's worktree reads (${SYSTEM_ISSUES}#592)`,
      check: () => {
        const root = io.root ?? REPO_ROOT;
        if (onUpdateTrial(io, root)) return notMine("an update's trial: its changes reach origin/main with the update's pull request");
        const off = wizardChangesOff((args) => io.run('git', ['-C', root, ...args]), root);
        if (off == null) return notMine('no origin/main to compare with here (git fetch origin, then again)');
        if (!off.length) return ok('origin/main holds them');
        return bad(`${off.map((o) => `${o.file} ${changeWords(o)}`).join(', ')} in ${root}: every train reads origin/main's; the wizard's machine-install step offers the commit and the push, or says what is yours to do`);
      },
    },

    { group: 'GitHub', label: 'gh logged in', check: () => (logins.gh?.() ? ok() : bad('gh auth login')) },
    {
      group: 'GitHub',
      label: 'the repository can be read',
      needs: ['repo'],
      check: () => (io.gh(['api', `repos/${c.repo}`, '--jq', '.full_name']).trim().toLowerCase() === c.repo.toLowerCase() ? ok() : bad('GitHub answered with another repository (renamed or moved?)')),
    },
    {
      group: 'GitHub',
      label: "the board, Train Guard's",
      needs: ['repo', 'board'],
      notMine: offBoard,
      check: () => {
        c.boardId = io.gh(['project', 'view', String(c.board), '--owner', String(c.owner), '--format', 'json', '--jq', '.id']).trim() || null;
        return c.boardId ? ok() : bad('not found');
      },
    },
    {
      group: 'GitHub',
      label: "the board's fields (Status, Train state, Train, Car #, the times and figures)",
      needs: ['repo', 'board'],
      notMine: offBoard,
      // GraphQL: `gh project field-list` gives no field's data type, which the writers go by.
      check: () => boardFieldsVerdict(fieldsOf(io.gh(['api', 'graphql', '-f', `query=${FIELDS_QUERY}`, '-f', `owner=${c.owner}`, '-F', `number=${c.board}`]))),
    },
    {
      group: 'GitHub',
      label: "the dispatcher's board is this one (signal.mjs's boardId)",
      needs: ['repo', 'board'],
      notMine: offBoard,
      check: () => {
        if (!c.boardId) return bad('the board could not be read');
        try {
          boardIdFor({ owner: String(c.owner), number: Number(c.board), read: () => c.boardId });
        } catch (error) {
          return bad(firstLine(error));
        }
        return ok('its own board, found by RT_BOARD_NUMBER');
      },
    },
    {
      group: 'GitHub',
      label: 'the labels the tools file and look up by',
      needs: ['repo'],
      check: () => {
        const labels = labelsFor(c.productLabel);
        const missing = missingLabels(io.gh(['label', 'list', '--repo', c.repo, '--json', 'name', '--limit', '1000']), labels);
        return missing.length ? bad(`missing: ${missing.join(', ')} (--labels prints the commands)`) : ok(`all ${labels.length}`);
      },
    },
    {
      group: 'GitHub',
      label: 'an open milestone (a train and its cars share one)',
      needs: ['repo'],
      check: () => (openMilestones(io, c.repo) > 0 ? ok() : bad('none open (--labels prints the command)')),
    },
    {
      group: 'GitHub',
      label: "the Gemini reviewer's token reaches the repository",
      needs: ['repo', 'cloud'],
      notMine: gemini,
      check: async () => {
        let token;
        try {
          token = io.secret(REVIEWER_SECRET, String(c.project));
        } catch (error) {
          const runs = await reviewedRuns(c, io, (await tablesOf()).keyed);
          const why = `its secret is not readable by this account (${firstLine(error)})`;
          return runs > 0 ? ok(`${why}; the job reviewed this repository ${runs} time(s) in ${REVIEWED_DAYS} days, so the token clones it`) : bad(`${why}, and the job has reviewed nothing of this repository in ${REVIEWED_DAYS} days: the token's access must include it, a GitHub setting the owner grants`);
        }
        // The token's value never reaches a line: its shape is checked here, and a failed request is a fixed note.
        if (/[\r\n\0]/.test(token)) return bad(TOKEN_UNSENDABLE);
        let status;
        try {
          status = await io.httpStatus(`https://api.github.com/repos/${c.repo}`, token);
        } catch {
          status = 0;
        }
        if (!status) return bad(TOKEN_NO_ANSWER);
        return status === 200 ? ok('it reads the repository; its comment right is granted with it and is not tried here, which would write') : bad(`GitHub answered ${status}: the token's access must include this repository, a GitHub setting the owner grants`);
      },
    },

    {
      group: 'Google Cloud',
      label: 'the journal opens (SQLite, on this Node)',
      notMine: c.cloudOff ? null : 'RT_GCP_PROJECT is not none: the journal is BigQuery',
      check: () => journalOpens(journalFile(stateDir(io.home, deployment)), io),
    },
    { group: 'Google Cloud', label: 'gcloud logged in', notMine: offCloud, check: () => gcloudLoginVerdict(Boolean(logins.gcloud?.()), c.account) },
    { group: 'Google Cloud', label: 'the account the system runs as (RT_GCP_ACCOUNT)', notMine: offCloud, check: () => accountVerdict(c.account, io) },
    {
      group: 'Google Cloud',
      label: "that account's permissions on the project, for the journal, the test builds, the Gemini reviews and the market panel",
      needs: ['cloud'],
      notMine: offCloud,
      check: async () => {
        const held = new Set(await io.permissions(String(c.project), RUNTIME_PERMISSIONS));
        const missing = RUNTIME_PERMISSIONS.filter((p) => !held.has(p));
        return missing.length ? bad(`missing ${missing.join(', ')}: the wizard's cloud step proposes their grants (${RT}train/setup/wizard.mjs --only cloud)`) : ok(`all ${RUNTIME_PERMISSIONS.length}`);
      },
    },
    { group: 'Google Cloud', label: "the journal's tables carry repo", needs: ['cloud'], notMine: offCloud, check: journalItem(() => TABLES, 'tables', `bash ${RT}quality/setup.sh --tables (anyone may run it)`, (missing, all) => tablesAhead({ missing, all, root: io.root ?? REPO_ROOT, trial: onUpdateTrial(io, io.root ?? REPO_ROOT), state: stateDir(ticks.home, deployment) })) },
    {
      group: 'Google Cloud',
      label: 'the views key by repository',
      needs: ['cloud'],
      notMine: offCloud,
      check: journalItem(() => KEYED_VIEWS, 'views', `bash ${RT}quality/setup.sh --views, which a named deployment runs while no table of its dataset holds a row with no repo (${SYSTEM_ISSUES}#201)`),
    },
    {
      group: 'Google Cloud',
      label: `the billing export's views (${BILLING_VIEWS.join(', ')})`,
      needs: ['cloud'],
      notMine: offCloud,
      check: () => installedBill({ project: String(c.project), dataset: String(c.dataset), raw: settings.get('billingExport'), query: (sql) => io.query(sql, String(c.project)), setup: `bash ${RT}quality/setup.sh --views` }).then(([kind, text]) => (new Map([['ok', ok], ['bad', bad]]).get(kind) ?? notMine)(text)),
    },
    {
      group: 'Google Cloud',
      label: "the runner's Docker repository in the region (RT_GCP_REGION)",
      needs: ['cloud'],
      notMine: offCloud,
      check: () => {
        const name = (io.run('gcloud', ['artifacts', 'repositories', 'describe', c.runnerRepository, '--project', String(c.project), '--location', c.region, '--format', 'value(name)']) ?? '').trim();
        return name.endsWith(`/locations/${c.region}/repositories/${c.runnerRepository}`) ? ok(`${c.runnerRepository} in ${c.region}`) : bad(`the project has no ${c.runnerRepository} (RT_RUNNER_REPOSITORY) in ${c.region}, or this account cannot read it: every build's image goes there (the wizard's cloud step makes it)`);
      },
    },
    {
      group: 'Google Cloud',
      label: `the Gemini job (${GEMINI_JOB})`,
      needs: ['cloud'],
      notMine: gemini,
      check: () => ((io.run('gcloud', ['run', 'jobs', 'describe', GEMINI_JOB, '--project', String(c.project), '--region', c.region, '--format', 'value(metadata.name)']) ?? '').trim() === GEMINI_JOB ? ok('one job for every deployment; each run names its repository') : bad('not found, or not readable by this account')),
    },
    {
      group: 'Google Cloud',
      label: `the nightly builds (${RT}ci/coverage-daily.sh schedule)`,
      notMine: noNightly({ settings }) ?? offCloud,
      check: () => {
        for (const job of /** @type {const} */ (['coverageJob', 'trainJob'])) cloudJobOf(settings, job);
        return ok('both jobs are named (RT_COVERAGE_JOB, RT_NIGHTLY_TRAIN_JOB), and the schedule makes or updates them');
      },
    },

    { group: 'This machine', label: 'the platform', check: () => platformVerdict(c.platform, io) },
    { group: 'This machine', label: `the commands the scheduled jobs find (${JOB_COMMANDS.join(', ')})`, check: () => commandsVerdict(ticks, c.platform.platform ?? 'linux', timed().get('claudeCommand') || conductorClaude({ home: ticks.home, env: ticks.env, platform: c.platform.platform }), deployment) },
    { group: 'This machine', label: 'the Claude login', check: () => (claudeAccess(timed()) === API_KEY ? keyVerdict(timed()) : loginVerdict(ticks, mac, accountsIn(timed(), ticks), timed().get('claudeCommand') || conductorClaude({ home: ticks.home, env: ticks.env, platform: c.platform.platform }))) },
    ...(mac ? macItems : [crontabItem]),
    {
      group: 'This machine',
      label: "the dispatcher's worktree",
      check: () => {
        const [now, was] = [MACHINE_NAMES, OLD_MACHINE_NAMES].map((n) => named(n.dispatcher, deployment));
        if (exists(path.join(path.dirname(checkout), now))) return ok();
        // ✅ while it ticks under its old name: the update's trial would read a ❌ here as a new one and stop (#494).
        if (exists(path.join(path.dirname(checkout), was))) return ok(`under its old name, ${was}: ${RT}train/dispatch.sh --install, in manual mode, makes ${now} and moves the schedule to it`);
        return bad('not made: dispatch.sh --install makes it');
      },
    },
    mac
      ? { group: 'This machine', label: 'the watchdog (LaunchAgent)', check: () => agentVerdict(ticks, labelOf('watchdog', deployment), `node ${RT}train/machine.mjs --watchdog`) }
      : {
          group: 'This machine',
          label: "the watchdog's timer, enabled",
          check: () => {
            const wants = path.join(ticks.home, '.config', 'systemd', 'user', 'timers.target.wants');
            if (exists(path.join(wants, watchdogTimer(deployment)))) return ok();
            const was = watchdogTimer(deployment, OLD_MACHINE_NAMES);
            if (exists(path.join(wants, was))) return ok(`under its old name, ${was}: the update's machine step, or node ${RT}train/machine.mjs --watchdog, enables ${watchdogTimer(deployment)} and disables it`);
            return bad('not enabled: Train lanes, "Installing the watchdog" (a named deployment\'s instance)');
          },
        },
    {
      group: 'This machine',
      label: "the watchdog's installed copies",
      check: () => watchdogCopiesVerdict({ worktree: places().worktree, home: ticks.home, deployment, mac, exists }),
    },
    { group: 'This machine', label: `the journal's pull schedule (${SYSTEM_ISSUES}#1340)`, needs: ['cloud'], notMine: offCloud, check: () => scheduleVerdict({ home: ticks.home, deployment, key: `${c.project}.${c.dataset}`, mac, crontab: () => io.run('crontab', ['-l']), run: runOf(ticks), fix: `node ${RT}train/setup/wizard.mjs --only machine-install`, want: pullMinutes(timed()) }) },
    { group: 'This machine', label: 'the push channel (NTFY_TOPIC)', check: () => pushOff(timed()) ?? pushChannelVerdict(readText(machinePath(ticks.home, 'notify.env'))) },
    // The files alone: the dispatcher's cron run has no shell's WATCHDOG_NOTIFY_CMD. rt#106
    { group: 'This machine', label: "the dispatcher's push channel (WATCHDOG_NOTIFY_CMD)", check: () => pushOff(timed()) ?? dispatcherPushVerdict(timed().atLevel('notifyCommand', 'local'), { home: ticks.home, deployment }) },
    { group: 'This machine', label: "the Codex CLI's version (codex --version)", notMine: codexOff, check: () => codexVersionVerdict(io.run('codex', ['--version'])) },
    { group: 'This machine', label: "Codex's sandbox (codex exec -s read-only reads a file)", notMine: codexOff, check: () => sandboxRow((io.codexSandbox ?? sandboxVerdict)()) },
    { group: 'This machine', label: "this machine's analysers", notMine: elsewhere(settings), check: () => localAnalysers(io, c.platform.platform, chosenExecutor(settings).choice) },
    { group: 'This machine', label: `the session hook (the primary checkout follows main, ${SYSTEM_ISSUES}#428)`, check: () => hookVerdict({ env: io.env, home: io.home, checkout, git: (args) => io.run('git', args) }) },
    { group: 'This machine', label: `the conductors' folder, trusted in every Claude account (${SYSTEM_ISSUES}#432)`, check: () => conductorsVerdict({ home: ticks.home, deployment, accounts: accountsIn(timed(), ticks), stateDir: places(ticks).stateDir, git: (args) => io.run('git', args), install: `node ${RT}train/setup/wizard.mjs --only machine-install` }) },

    {
      group: 'In the code',
      label: "the cloud builds carry RT_DEPLOYMENT, the journal's readers filter by repo",
      notMine: offCloud,
      check: () => {
        const lacking = BUILD_CONFIGS.filter((f) => !(readText(path.join(io.codeRoot, RT, 'ci', f)) ?? '').includes('RT_DEPLOYMENT'));
        if (!lacking.length) return ok();
        const what = `${lacking.join(', ')} pass no RT_DEPLOYMENT, and the readers count every deployment's rows for a number`;
        return isNamed ? bad(`${what}; this deployment's build rows would go in as the first deployment's`) : notMine(`${what}; the first deployment's rows carry no repo, so it is a second deployment's precondition`);
      },
    },
  ];
}

/** #747 @param {Io} io @param {string | null} platform @param {string} executor the test executor's choice (#2221) */
export async function localAnalysers(io, platform, executor) {
  const has = io.has ?? ((/** @type {string} */ bin) => onPath(bin, io.env));
  const { notInstalled } = await import('../ci/static/run.mjs');
  const missing = Object.fromEntries(await Promise.all(IMAGE_ADAPTERS.map(async (tool) => [tool, await notInstalled(tool, { has, env: io.env })])));
  const answers = (/** @type {string} */ e) => has(e) && io.run(e, ['info']) != null;
  return analysersVerdict({ executor, engine: engineOf(answers), missing, pins: readImagePins(), platform: platform ?? 'linux', arch: io.arch ?? process.arch, show: `node ${RT}train/analysers.mjs` });
}

/** The operator's own sign-in, which a pinned RT_GCP_ACCOUNT does without (#758). @param {boolean} active @param {string | null} account @returns {Verdict} */
export const gcloudLoginVerdict = (active, account) => (active ? ok() : account ? notMine('no active account of your own, and none needed: the system runs as RT_GCP_ACCOUNT, read on the next line') : bad(signInFix(null)));

/** The account the system's gcloud runs as, and whether a token comes for it (#523). @param {string | null} account @param {Pick<Io, 'token' | 'run'>} io @returns {Verdict} */
export function accountVerdict(account, io) {
  try {
    io.token();
  } catch (error) {
    return bad(String(/** @type {any} */ (error)?.message ?? error).split('\n')[0]);
  }
  if (!account) {
    const active = (io.run('gcloud', ['config', 'get-value', 'account']) ?? '').trim();
    // #556: cloud mode alone reaches this item, and there unset runs the trains as a sign-in that expires.
    return bad(`unset: gcloud's active account${active ? `, ${active}` : ''}, whichever \`gcloud config set account\` last chose; the wizard's cloud step writes RT_GCP_ACCOUNT=<the agent service account> (${RT}train/setup/wizard.mjs --only cloud)`);
  }
  if (SERVICE_ACCOUNT.test(account)) return ok(`${account}, a service account, and its token comes`);
  return warn(`${account}, a person's account: its sign-in expires when Google asks for it again, and the trains stop with it; the agent service account's key does not expire`);
}

const REVIEWED_DAYS = 14;

/** The install's id for its rows' stamp (#674); never throws, as the check reports and does not stop. @param {{ deployment: string | null }} c @param {Io} io */
const installOrNone = (c, io) => {
  try {
    return installId({ env: io.env, home: io.home, deployment: c.deployment });
  } catch {
    return null;
  }
};

/**
 * Before the repo column every row is the first deployment's, since a named deployment's writes are refused until then.
 * @param {{ project: string | null, dataset: string | null, repo: string, deployment: string | null }} c
 * @param {Io} io
 * @param {Set<string>} keyedTables
 */
export async function reviewedRuns(c, io, keyedTables) {
  const hasRepo = keyedTables.has('gemini_runs');
  if (c.deployment != null && !hasRepo) return 0;
  const mine = !hasRepo ? '' : c.deployment == null ? ' AND (repo IS NULL OR repo = @repo)' : ' AND repo = @repo';
  const sql = `SELECT COUNT(DISTINCT execution) AS n FROM \`${c.project}.${c.dataset}.gemini_runs\` WHERE source != 'gemini-direct' AND input_tokens > 0 AND finished_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL ${REVIEWED_DAYS} DAY)${mine}`;
  const rows = await io.query(sql, String(c.project), hasRepo ? { repo: journalRepo(c.repo, installOrNone(c, io)) } : null);
  return Number(rows[0]?.n ?? 0);
}

/** dispatch.sh's own PATH, before cron's, which adds no other node. */
const NIGHT_PATH = '$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin';

const NIGHT_PROBE = `import { loadSqlite, SqliteRefused } from ${JSON.stringify(new URL('../lib/sqlite.mjs', import.meta.url).href)};
try {
  const db = new (loadSqlite().DatabaseSync)(':memory:');
  console.log(JSON.stringify({ node: process.version, sqlite: db.prepare('SELECT sqlite_version() AS v').get().v }));
} catch (error) {
  if (!(error instanceof SqliteRefused)) throw error;
  console.log(JSON.stringify({ refused: error.message }));
}`;

/** The loader's check under the node dispatch.sh runs (#269). @param {Io} io @returns {Verdict} */
function nightNode(io) {
  const bin = (io.run('sh', ['-c', 'PATH=$1; command -v node', 'sh', NIGHT_PATH.replace('$HOME', io.home)]) ?? '').trim();
  if (!bin) return bad(`the SQLite journal needs Node 24 LTS: dispatch.sh's PATH (${NIGHT_PATH}) has no node`);
  let said = null;
  try {
    said = JSON.parse((io.run(bin, ['--input-type=module', '-e', NIGHT_PROBE]) ?? '').trim().split('\n').at(-1) ?? '');
  } catch {
    // No answer: said below.
  }
  if (said?.refused) return bad(`the night's ${bin} (dispatch.sh's PATH): ${said.refused}`);
  if (!said?.sqlite) return bad(`the night's ${bin} (dispatch.sh's PATH) could not run the SQLite loader's check`);
  const untested = untestedSqlite(String(said.sqlite));
  return (untested ? warn : ok)(`Node ${said.node}, SQLite ${said.sqlite}, the night's ${bin}${untested ? ` (${untested})` : ''}`);
}

/**
 * Opened as the first write opens it (#234), every registered read prepared on its SQLite (#2111), and loaded by the night's
 * node; an untested SQLite of either is a warning (#664). @param {string} file @param {Io} io @returns {Promise<Verdict>}
 */
async function journalOpens(file, io) {
  let reads;
  try {
    reads = await readsVerdict({ require: io.requireSqlite, prepare: io.prepareRead });
    openDatabase(file);
  } catch (error) {
    if (error instanceof SqliteRefused) return bad(error.message);
    throw error;
  }
  if (reads.refused) return bad(reads.refused);
  const night = nightNode(io);
  if (!night.ok) return night;
  return (reads.untested || night.warn ? warn : ok)(`${reads.said}; ${night.note}`);
}

/** @param {string} file */
const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

export { watchdogTimer };
export { NO_PUSH, NOTIFY_ENV } from './push-verdict.mjs';

/**
 * Byte for byte against the dispatcher worktree's own copy, by installWatchdog's dry run; on macOS the LaunchAgent too.
 * @param {{ worktree: string, home: string, deployment: string | null, mac: boolean, exists: (file: string) => boolean }} o
 * @returns {Verdict}
 */
function watchdogCopiesVerdict({ worktree, home, deployment, mac, exists }) {
  if (!exists(worktree)) return bad('no dispatcher worktree to compare them with: dispatch.sh --install makes it');
  const from = path.join(worktree, RT);
  const fix = `node ${path.join(from, 'train', 'machine.mjs')} --watchdog`;
  // A worktree on a copy from before #494 is compared by its own names, as its own check did.
  const own = exists(path.join(from, 'train', 'systemd', watchdogPlaces({ home, deployment }).units[0])) ? MACHINE_NAMES : OLD_MACHINE_NAMES;
  const dry = installWatchdog({ from, home, deployment, names: own, platform: mac ? 'darwin' : 'linux', run: () => ({ status: 1, stdout: '', stderr: '', error: null }), dry: true });
  if (!dry.ok) return bad(`not compared: ${dry.lines.at(-1)}`);
  const differ = dry.lines.filter((l) => /: would be (updated|installed) \(mode \d+\)$/.test(l)).map((l) => l.slice(0, l.lastIndexOf(': would be ')));
  const names = (/** @type {boolean} */ there) => differ.filter((f) => exists(f) === there).map((f) => path.basename(f));
  const found = [...(names(false).length ? [`missing: ${names(false).join(', ')}`] : []), ...(names(true).length ? [`not the dispatcher worktree's: ${names(true).join(', ')}`] : [])];
  if (mac) {
    const label = labelOf('watchdog', deployment);
    const want = unitAgent({ from, home, deployment, names: own, units: watchdogPlaces({ home, deployment, names: own }).units });
    const have = readText(agentFile(home, label));
    const pathOf = (/** @type {string} */ text) => readAgent(text)?.env?.PATH;
    if (have == null) found.push(`missing: ${label}.plist`);
    else if (have !== want) found.push(`not the dispatcher worktree's: ${label}.plist${pathOf(have) === pathOf(want) ? '' : ` (its PATH is not this node's, ${path.dirname(process.execPath)}: node moved since the install?)`}`);
    // launchd refuses a group- or world-writable plist.
    else if ((fs.statSync(agentFile(home, label)).mode & 0o777) !== 0o644) found.push(`not mode 644: ${label}.plist`);
  }
  return found.length ? bad(`${found.join('; ')}: ${fix}`) : ok(undefined);
}

/** @param {string | null} said `codex --version`'s words @returns {Verdict} */
function codexVersionVerdict(said) {
  const version = codexVersionOf(said);
  if (!version) return bad(`codex --version named no version (not installed, or not on this PATH): ${CODEX_UPGRADE}`);
  return codexTooOld(version) ? bad(`codex-cli ${version}, older than ${CODEX_MIN_VERSION}, which reaching the model through a ChatGPT login needs: ${CODEX_UPGRADE}`) : ok(`codex-cli ${version}`);
}

export const JOB_COMMANDS = Object.freeze(['tmux', 'git', 'gh', 'node', 'claude', 'curl']);
const HIDDEN_FOLDERS = Object.freeze(['Documents', 'Desktop', 'Downloads', path.join('Library', 'Mobile Documents')]);

/** @param {Record<string, string | undefined>} env @returns {{ platform: 'linux' | 'darwin' | null, why?: string }} */
function platformRead(env) {
  try {
    return { platform: platformOf(standIn(env)) };
  } catch (error) {
    if (!(error instanceof PlatformError)) throw error;
    return { platform: null, why: error.message };
  }
}

/** io.run's answer as a spawn's: null is a non-zero exit. @param {Io} io */
const runOf = (io) => (/** @type {string} */ command, /** @type {string[]} */ args) => ((out) => (out == null ? { status: 1 } : { status: 0, stdout: out }))(io.run(command, args));

/** @param {string | null} text */
const firstWord = (text) => text?.trim().split(/\s+/)[0] || '?';

/** @param {{ platform: string | null, why?: string }} read @param {Io} io @returns {Verdict} */
function platformVerdict(read, io) {
  if (!read.platform) return bad(String(read.why));
  const name = read.platform === 'darwin' ? `macOS ${firstWord(io.run('sw_vers', ['-productVersion']))} (${firstWord(io.run('uname', ['-m']))})` : isWsl() ? 'Linux (WSL)' : 'Linux';
  return io.env.RT_PLATFORM_STANDIN ? bad(`${name}, stood in by RT_PLATFORM_STANDIN, which is for tests: unset it`) : ok(name);
}

const HOMEBREW_BINS = Object.freeze(['/opt/homebrew/bin', '/usr/local/bin']);

/**
 * On the PATH a scheduled job gets, never the shell's: Homebrew on zsh's PATH alone passes there and fails at night.
 * The dispatcher starts DISPATCH_CLAUDE, else ~/.local/bin/claude by its full path, so a claude found elsewhere stays ❌ (#335).
 * @param {Io} io @param {'linux' | 'darwin'} platform @param {string | null | undefined} claude @param {string | null} [deployment]
 * @returns {Verdict}
 */
function commandsVerdict(io, platform, claude, deployment = null) {
  const PATH = jobEnv({ home: io.home, platform }).PATH;
  const where = (/** @type {string} */ name, /** @type {string} */ dirs) => (io.run('sh', ['-c', 'PATH=$1; command -v "$2"', 'sh', dirs, name]) ?? '').trim();
  const of = (/** @type {string} */ name) => (name === 'claude' ? claude || path.join(io.home, '.local', 'bin', 'claude') : name);
  const missing = JOB_COMMANDS.filter((name) => !where(of(name), PATH));
  if (!missing.length) return ok(undefined);
  const anywhere = [...new Set([PATH, io.env.PATH ?? '', ...HOMEBREW_BINS].join(':').split(':').filter(Boolean))].join(':');
  const found = !claude && missing.includes('claude') ? where('claude', anywhere) : '';
  const absent = found ? missing.filter((m) => m !== 'claude') : missing;
  const formulae = absent.filter((m) => m !== 'claude');
  const brew = platform !== 'darwin' ? [] : [...(formulae.length ? [`brew install ${formulae.join(' ')}`] : []), ...(absent.includes('claude') ? ['brew install --cask claude-code'] : [])];
  const file = `~/.config/${MACHINE_DIR}/${deployment == null ? 'dispatch.env' : 'dispatch-<deployment>.env'}`;
  return bad(
    [
      ...(absent.length ? [`${absent.join(', ')} not on their PATH (${PATH})${brew.length ? `: ${brew.join(', then ')}` : ''}`] : []),
      ...(found ? [`claude is at ${found}, but the dispatcher starts ~/.local/bin/claude: add DISPATCH_CLAUDE=${found} to ${file}`] : []),
    ].join('; '),
  );
}

/** #1098: what the ticks read, read on the HOME cron runs them on. @param {Io} io @returns {Io} */
const ticksIo = (io) => (io.ticksHome && path.resolve(io.ticksHome) !== path.resolve(io.home) ? { ...io, home: path.resolve(io.ticksHome), env: { ...io.env, HOME: path.resolve(io.ticksHome) } } : io);

/** --root's settings, not accountsOf's own checkout (#335). @param {{ get: (key: string) => any }} settings @param {Io} io */
function accountsIn(settings, io) {
  const home = io.env.HOME || io.home;
  const list = claudeAccountList(settings.get('claudeAccounts'));
  return list ? list.map((a) => ({ name: a.name, dir: path.resolve(a.dir === '~' || a.dir.startsWith('~/') ? path.join(home, a.dir.slice(1)) : a.dir) })) : [defaultAccount(io.env)];
}

/** @param {Io} io @param {boolean} mac @param {{ name: string, dir: string }[]} accounts @param {string | null | undefined} [claude] @returns {Verdict} */
function loginVerdict(io, mac, accounts, claude) {
  const { out, kicked } = loginsOut(accounts, { run: runOf(io), env: io.env, home: io.home, platform: mac ? 'darwin' : 'linux', claude });
  if (out.length) return bad(`${out.join(', ')}: ${mac ? 'no Keychain item and ' : ''}no .credentials.json in its folder, so the gate cannot read the windows: sign in with claude, then /login`);
  return kicked.length ? bad(`${kicked.join(', ')}: \`claude auth status\` reads "not logged in" in a kicked tick's environment (HOME, USER, LOGNAME, SHELL and the jobs' PATH alone), so a conductor that tick starts is logged out: sign in with claude there, then /login`) : ok(accounts.length > 1 ? `all ${accounts.length} accounts` : undefined);
}

/** @param {import('../lib/settings.mjs').Settings} settings @returns {Verdict} */
function keyVerdict(settings) {
  return settings.atLevel('anthropicApiKey', 'local') ? ok('RT_CLAUDE_ACCESS=api-key: no login, Claude runs on ANTHROPIC_API_KEY and the gate reads no usage window') : bad(`RT_CLAUDE_ACCESS=api-key, and no settings file holds ANTHROPIC_API_KEY: put it in ${ENV_FILE}, where the conductor's key helper reads it`);
}

/**
 * The runner's own verdict, local or cloud, never none by detection (#604): an update's trial stops here, before its PR. #663
 * A declared product adapter that breaks its table is refused before all, never read as JS (#1935).
 * @param {string} root @param {string | null} install RT_INSTALL_COMMAND; null: unset @param {(file: string) => boolean} [exists]
 * @param {{ inputs?: string | null, adapter?: string | null }} [declared] RT_INSTALL_INPUTS, and RT_PRODUCT_ADAPTER (null: unset)
 * @returns {Verdict}
 */
export function installVerdict(root, install, exists = there, { inputs = null, adapter = null } = {}) {
  let asked = false;
  try {
    asked = !installsAt(root, adapter, (/** @type {string} */ f) => exists(path.join(root, f))) && install == null;
    if (install != null && install !== NONE) return inputs ? ok(`${install}, the runner image's install over ${inputs} (#457)`) : bad(`RT_INSTALL_COMMAND is ${JSON.stringify(install.slice(0, 80))}, and RT_INSTALL_INPUTS is unset: name the files it reads in ${PRODUCT_FILE}, which the runner's image is installed from (#457)`);
    return ok(install === NONE ? 'none: the product installs nothing' : `unset: by the root's lockfile (${managerOf(root, install, adapter)})`);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return bad(asked ? `${error.message}; node ${RT}train/setup/wizard.mjs --only product asks it` : error.message);
  }
}

/** @param {string} checkout @param {string} home @returns {Verdict} */
export function folderVerdict(checkout, home) {
  const under = HIDDEN_FOLDERS.find((f) => {
    const rel = path.relative(path.join(home, f), checkout);
    return !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
  });
  return under ? bad(`under ~/${under}: move it (e.g. ~/code): a LaunchAgent cannot read it without Full Disk Access`) : ok(undefined);
}

/** `pmset -g custom`'s AC Power section: `pmset -g` shows only the power source in use. @param {string | null} text @returns {Verdict} */
export function sleepVerdict(text) {
  const ac = /^AC Power:[^\n]*\n((?:[ \t][^\n]*(?:\n|$))*)/m.exec(text ?? '')?.[1] ?? '';
  const minutes = /^\s*sleep\s+(\d+)/m.exec(ac)?.[1];
  if (minutes == null) return notMine('pmset -g custom gave no sleep setting on AC, so whether it sleeps through the night is not known');
  if (Number(minutes) === 0) return ok('never on AC');
  return notMine('nights run only while it is awake (System Settings → Battery → Options → Prevent automatic sleeping on power adapter when the display is off)');
}

/**
 * Login Items' switch first: a switched-off agent reads as not loaded too.
 * @param {Io} io @param {string} label @param {string} fix @param {string} [script] the one its program must run
 * @returns {Verdict}
 */
function agentVerdict(io, label, fix, script) {
  const state = agentState({ label, run: runOf(io) });
  if (state.disabled) return bad('switched off in System Settings → General → Login Items ("Allow in the Background"): switch it on');
  if (!state.loaded) return bad(`not loaded: ${fix}`);
  if (script && !readAgent(readText(agentFile(io.home, label)) ?? '')?.program.includes(script)) return bad(`its program is not this deployment's ${RT}train/dispatch.sh: ${fix}`);
  return ok(undefined);
}

/**
 * Each field's data type too: GitHub refuses a value a field of another type does not take.
 * @param {{ id: string, name: string, dataType?: string, options?: { name: string }[] }[]} fields
 * @returns {Verdict}
 */
export function boardFieldsVerdict(fields) {
  const trainState = fields.find((f) => f.id === SIGNAL_FIELDS['Train state']) ?? fields.find((f) => f.name === 'Train state');
  const wanted = Object.keys(FIELD_TYPES).filter((k) => k !== 'Train state');
  const missing = wanted.filter((k) => !fieldOf(fields, k));
  if (!trainState) missing.unshift('Train state');
  /** @param {{ options?: { name: string }[] } | undefined} f @param {readonly string[]} options */
  const lacking = (f, options) => (f ? options.filter((o) => !(f.options ?? []).some((x) => x.name === o)) : []);
  const typed = Object.entries(FIELD_TYPES)
    .map(([k, want]) => [k, k === 'Train state' ? trainState : fieldOf(fields, k), want])
    .filter(([, f, want]) => f && /** @type {any} */ (f).dataType !== want)
    .map(([k, f, want]) => `${k} is ${/** @type {any} */ (f).dataType ?? 'of no type'}, not ${want}`);
  const problems = [
    ...(missing.length ? [`missing: ${missing.join(', ')}`] : []),
    ...typed,
    ...lacking(fieldOf(fields, 'Status'), STATUS_ORDER).map((o) => `Status has no option ${o}`),
    ...lacking(trainState, TRAIN_STATES).map((o) => `Train state has no option ${o}`),
  ];
  return problems.length ? bad(problems.join('; ')) : ok();
}

const DATA_TYPE = Object.freeze({ text: 'TEXT', number: 'NUMBER', date: 'DATE', select: 'SINGLE_SELECT' });

export const FIELD_TYPES = Object.freeze(Object.fromEntries(BOARD_FIELDS.map((f) => [f.name, DATA_TYPE[f.type]])));

export const FIELDS_QUERY =
  'query($owner: String!, $number: Int!) { repositoryOwner(login: $owner) { ... on ProjectV2Owner { projectV2(number: $number) { fields(first: 100) { nodes { ... on ProjectV2FieldCommon { id name dataType } ... on ProjectV2SingleSelectField { options { name } } } } } } } }';

/** A board that is not there throws, read as the item's ❌. @param {string} text */
export function fieldsOf(text) {
  const project = JSON.parse(text)?.data?.repositoryOwner?.projectV2;
  if (!project) throw new Error('the board was not found');
  return /** @type {{ id: string, name: string, dataType: string, options?: { name: string }[] }[]} */ ((project.fields?.nodes ?? []).filter((f) => f?.id));
}

/** @param {string} listed @param {{ name: string }[]} [labels] @returns {string[]} */
export const missingLabels = (listed, labels = labelsFor()) => {
  const have = new Set(/** @type {{ name: string }[]} */ (JSON.parse(listed || '[]')).map((l) => l.name.toLowerCase()));
  return labels.filter((l) => !have.has(l.name.toLowerCase())).map((l) => l.name);
};

/** @param {Io} io @param {string} repo */
const openMilestones = (io, repo) => Number(io.gh(['api', `repos/${repo}/milestones?state=open&per_page=100`, '--jq', 'length']).trim()) || 0;

/** @param {Io} io */
function contextOf(io) {
  const settings = loadSettings({ env: io.env, root: io.root, repoRoot: io.root ?? REPO_ROOT, probes: io.probes });
  settings.check();
  const deployment = settings.get('deployment') ?? null;
  /** A named deployment's from its own file or the environment, never a probe's guess. @param {string} key */
  const value = (key) => {
    const found = settings.resolve(key);
    return found && (deployment == null || found.level !== 'probe') ? found.value : null;
  };
  const owner = value('repoOwner');
  const name = value('repoName');
  const board = value('boardNumber');
  const cloudOff = googleCloudOff(settings);
  return {
    settings,
    deployment,
    productLabel: productLabel(loadFacts({ settings }).get),
    platform: platformRead(io.env),
    owner,
    name,
    repo: `${owner}/${name}`,
    board,
    boardOff: board == null || board === NONE,
    cloudOff,
    // Never none: it would join the values scrubbed from the lines, and every "none" would read RT_GCP_PROJECT.
    project: cloudOff ? null : value('project'),
    account: cloudOff ? null : settings.get('gcpAccount'),
    dataset: value('dataset'),
    region: String(settings.get('region')),
    runnerRepository: String(settings.get('runnerRepository')),
    /** @type {string | null} */
    boardId: null,
  };
}

/**
 * A settings file the loader refuses stops it at once, with the loader's line.
 * @param {Io} [io]
 * @returns {Promise<{ lines: string[], status: number, verdicts: { label: string, ok: boolean | null }[] }>}
 */
export async function checkDeployment(io = defaultIo()) {
  let c;
  try {
    c = contextOf(io);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { lines: [`${MARK.bad} the settings: ${firstLine(error)}`, 'Nothing else is checked until that is corrected.'], status: 1, verdicts: [] };
  }
  const lines = [`Deployment check: ${c.deployment == null ? 'the first deployment (RT_DEPLOYMENT unset)' : 'a named deployment (RT_DEPLOYMENT set)'}. No value is printed.`];
  const verdicts = [];
  // No value is printed: a reader's words that quote one say its name instead.
  const names = /** @type {[string | null, string][]} */ ([
    [c.owner && c.name ? c.repo : null, 'RT_REPO_OWNER/RT_REPO_NAME'],
    [c.project, 'RT_GCP_PROJECT'],
    [c.dataset, 'RT_DATASET'],
    [c.deployment, 'RT_DEPLOYMENT'],
  ]);
  /** @param {string} text */
  const mask = (text) => names.reduce((t, [v, n]) => (v ? t.split(v).join(n) : t), text);
  // #559, #822 C14: a path (a $HOME one too) or a dispatcher name the system builds for itself is printed whole; prose stays masked.
  const whole = (/** @type {string} */ w) => {
    const bare = w.replace(/^[`'"(]*/, '');
    return /^(?:~|\$HOME)?\//.test(bare) || [MACHINE_NAMES, OLD_MACHINE_NAMES].some((n) => bare.startsWith(`${n.dispatcher}-`));
  };
  /** @param {string} text */
  const scrub = (text) => text.split(/(\s+)/).map((w) => (whole(w) ? w : mask(w))).join('');
  /** @type {Record<Need, boolean>} */
  const met = { repo: Boolean(c.owner && c.name), board: Boolean(c.board), cloud: Boolean(c.project && c.dataset) };
  let group = '';
  let warned = 0;
  for (const item of itemsOf(c, io)) {
    if (item.group !== group) lines.push((group = item.group));
    /** @type {Verdict} */
    let v;
    const unmet = (item.needs ?? []).filter((n) => !met[n]);
    try {
      v = item.notMine ? notMine(item.notMine) : unmet.length ? bad(`needs ${unmet.map((n) => NEEDS[n]).join(', ')} first`) : await item.check();
    } catch (error) {
      v = bad(`could not be read (${firstLine(error)})`);
    }
    verdicts.push({ label: item.label, ok: v.ok });
    const mark = v.warn ? MARK.warn : v.ok === true ? MARK.ok : v.ok === false ? MARK.bad : MARK.notMine;
    if (v.warn) warned++;
    lines.push(`  ${mark} ${item.label}${v.note ? `: ${scrub(v.note)}` : ''}`);
  }
  const count = (/** @type {boolean | null} */ k) => verdicts.filter((v) => v.ok === k).length;
  lines.push(`${count(true) - warned} ${MARK.ok}, ${warned ? `${warned} ${MARK.warn}, ` : ''}${count(false)} ${MARK.bad}, ${count(null)} ${MARK.notMine} (not this deployment's)`);
  return { lines, status: count(false) ? 1 : 0, verdicts };
}

/** Printed for a person, never run. @param {Io} [io] @returns {{ lines: string[], status: number }} */
export function labelCommands(io = defaultIo()) {
  let c;
  try {
    c = contextOf(io);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { lines: [`the settings: ${firstLine(error)}`], status: 1 };
  }
  if (!c.owner || !c.name) return { lines: ['the repository is not named (RT_REPO_OWNER, RT_REPO_NAME)'], status: 1 };
  let missing;
  let milestones;
  try {
    missing = new Set(missingLabels(io.gh(['label', 'list', '--repo', c.repo, '--json', 'name', '--limit', '1000']), labelsFor(c.productLabel)));
    milestones = openMilestones(io, c.repo);
  } catch (error) {
    return { lines: [`the labels and milestones could not be read (${firstLine(error)}): gh auth status, then again`], status: 1 };
  }
  const lines = labelsFor(c.productLabel).filter((l) => missing.has(l.name)).map((l) => `gh label create ${JSON.stringify(l.name)} --repo ${c.repo} --description ${JSON.stringify(l.description)}`);
  if (milestones === 0) lines.push(`gh api repos/${c.repo}/milestones -f title=${JSON.stringify('Phase 1')} --silent`);
  return { lines: lines.length ? ['# Run by a person; nothing here has run.', ...lines] : ['Every label and an open milestone are there: nothing to make.'], status: 0 };
}

/** @param {string[]} argv */
export async function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { check: { type: 'boolean' }, labels: { type: 'boolean' }, root: { type: 'string' }, 'ticks-home': { type: 'string' } } }));
  } catch {
    values = {};
  }
  if (Boolean(values.check) === Boolean(values.labels)) {
    console.error(`usage: node ${RT}train/deployment.mjs --check | --labels [--root DIR]; --check also takes [--ticks-home DIR]`);
    return 64;
  }
  const io = { ...defaultIo({ root: values.root ? path.resolve(values.root) : checkoutRoot() }), ...(values['ticks-home'] ? { ticksHome: values['ticks-home'] } : {}) };
  const { lines, status } = values.check ? await checkDeployment(io) : labelCommands(io);
  for (const line of lines) console.log(line);
  return status;
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
