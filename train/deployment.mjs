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
import { conductorClaude, defaultLogins, hostLogin, nameVerdict } from '../lib/config.mjs';
import { hostFor, portsAt, valueOf } from '../lib/code-host/hosts.mjs';
import { agentFile, labelOf, readAgent } from '../lib/launchd.mjs';
import { API_KEY, carReviewerList, claudeAccess, claudeAccountList, closeoutReviewerList, cloudJobOf, ConfigError, checkoutRoot, ENV_FILE, googleCloudOff, isMainModule, loadSettings, MACHINE_NAMES, machinePath, NONE, OLD_MACHINE_NAMES, parseRemote, primaryCheckout, PRODUCT_FILE, REPO_ROOT } from '../lib/settings.mjs';
import { loadFacts, loadProduct, noNightly, PRODUCT_KEYS, productLabel } from '../lib/product.mjs';
import { SIDE_LABELS } from '../lib/boundary.mjs';
import { gcloudEnv, gcloudToken, RUNTIME_PERMISSIONS, SERVICE_ACCOUNT, signInFix } from '../lib/gcloud.mjs';
import { installId, journalRepo, named, stateDir } from '../lib/files.mjs';
import { hookVerdict } from '../lib/session-hook-install.mjs';
import { conductorsVerdict } from './conductor-worktree.mjs';
import { jobEnv, linkedNodeDir, nodeCommand } from '../lib/platform.mjs';
import { openDatabase, SqliteRefused, untestedSqlite } from '../lib/sqlite.mjs';
import { placesOf, staleLine, taggedLines } from './dispatch-cron.mjs';
import { scheduleVerdict } from './journal-pull-schedule.mjs';
import { installWatchdog, laidByANode, unitAgent, watchdogPlaces, watchdogTimer } from './machine.mjs';
import { CODEX_MIN_VERSION, CODEX_UPGRADE, codexTooOld, codexVersionOf } from '../cloud-reviewer/codex-train.mjs';
import { sandboxRow, sandboxVerdict } from '../cloud-reviewer/lib/codex-sandbox.mjs';
import { autopilotSaid, autopilotState } from './autopilot.mjs';
import { boardIdFor } from './board-id.mjs';
import { FIELDS as SIGNAL_FIELDS } from './signal.mjs';
import { fieldOf } from '../quality/board.mjs';
import { TABLES } from '../quality/journal-check.mjs';
import { pullMinutes, query, TRAIN_STATES } from '../quality/journal.mjs';
import { journalFile } from '../quality/sqlite-schema.mjs';
import { readsVerdict } from '../quality/sqlite-reads.mjs';
import { BOARD_FIELDS } from '../quality/board-fields.mjs';
import { BILLING_VIEWS, installedBill } from '../quality/billing.mjs';
import { identitySql, ownerIn, ownersViews } from '../quality/views-owner.mjs';
import { STATUS_ORDER } from '../lib/board-names.mjs';
import { FACTORY_REPO, systemPrefix, systemRoot } from '../lib/system-root.mjs';
import { defaultAccount } from './usage.mjs';
import { dispatcherPushVerdict, pushChannelVerdict, pushOff } from './push-verdict.mjs';
import { ticksSettings } from './ticks-settings.mjs';
import { analysersVerdict, chosenExecutor, elsewhere, engineOf, IMAGE_ADAPTERS, readImagePins } from '../lib/image-tools.mjs';
import { classesVerdict } from '../ci/static/class-files.mjs';
import { checksHere, eachSaid, heldSaid, LIFT } from '../lib/seams/check-decisions.mjs';
import { onPath } from '../ci/static/on-path.mjs';
import { pluginVerdict, VERSIONS_ITEM } from '../lib/plugin-settings.mjs';
import { changeWords, wizardChangesOff } from './wizard-changes.mjs';
import { listPlugins, readVersions, versionsVerdict } from '../lib/plugin-version.mjs';
import { sourceReleaseItems } from './source-release.mjs';
import { tablesAhead } from './tables-ahead.mjs';
import { agentVerdict, commandsVerdict, folderVerdict, jobCommands, keyVerdict, loginVerdict, platformRead, platformVerdict, readText, runOf, sleepVerdict } from './machine-verdicts.mjs';
import { ARM_UNSET, armState } from './one-test-run.mjs';
import { ratesVerdict } from './rates-verdict.mjs';
import { bad, notMine, ok, warn } from './verdict.mjs';

export { changeWords, notesFileOf, wizardChangesOff } from './wizard-changes.mjs';
export { folderVerdict, jobCommands, sleepVerdict };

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
 * @property {(args: string[], input?: string, opts?: object) => string} gh  the runner the code host's ports are built on
 * @property {import('../lib/code-host/hosts.mjs').Adapter} [host]  in place of the one RT_CODE_HOST names (#2920)
 * @property {(file: string, args: string[]) => string | null} run
 * @property {(sql: string, project: string, params?: Record<string, string> | null) => Promise<Record<string, any>[]>} query
 * @property {(name: string, project: string) => string} secret
 * @property {(url: string, token: string) => Promise<number>} httpStatus
 * @property {() => string} token  the system account's, from the target checkout's settings and environment (#523)
 * @property {(project: string, permissions: readonly string[]) => Promise<string[]>} permissions  those the system account holds on the project
 * @property {Record<string, () => string | null>} [logins]  by defaultLogins' names, and the code host's own
 * @property {(file: string) => boolean} [exists]
 * @property {(bin: string) => boolean} [has]  a command on the PATH (#747)
 * @property {string} [arch]
 * @property {Partial<typeof import('../lib/settings.mjs').PROBES>} [probes]
 * @property {(id: string) => unknown} [requireSqlite]
 * @property {(sql: import('../quality/journal.mjs').Sql) => void} [prepareRead]  a registered read prepared on SQLite, in place of a ':memory:' journal's (#2111)
 * @property {import('../lib/plugin-version.mjs').List} [listPlugins]
 * @property {string} [ticksHome]  the HOME cron runs the ticks on, when not `home`
 * @property {() => import('../cloud-reviewer/lib/codex-sandbox.mjs').Verdict} [codexSandbox]  the probe, through its cache (#2099)
 * @property {import('../quality/rates/index.mjs').Catalog} [catalog]  a test's, in place of the shipped rates (#2594)
 */

/** @typedef {import('./verdict.mjs').Verdict} Verdict */
/** @typedef {'repo' | 'board' | 'cloud'} Need */

const NEEDS = Object.freeze({ repo: 'RT_REPO_OWNER and RT_REPO_NAME', board: 'RT_BOARD_NUMBER', cloud: 'RT_GCP_PROJECT and RT_DATASET' });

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

/** #2598 @param {import('./one-test-run.mjs').ArmState} arm */
const armVerdict = ({ cause, said }) => (cause === 'unset' ? warn(ARM_UNSET) : ok(cause ? `off by ${said}` : said));

/** #2602 @param {import('../lib/seams/check-decisions.mjs').Judged[]} off */
const checksVerdict = (off) => (!off.length ? ok('none') : heldSaid(off) ? warn(`${eachSaid(off)}. A train with no decision on one does not start, but the proof train and one whose first car is a break-in car: ${LIFT}`) : ok(eachSaid(off)));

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
    gh: (args, input, opts) => hostFor({ settings }).runner(args, input, opts),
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
 * @returns {{ group: string, label: string, needs?: Need[], notMine?: string | null, fix?: string | null, whole?: boolean, check: () => Verdict | Promise<Verdict> }[]}
 */
function itemsOf(c, io) {
  const { settings, deployment, host } = c;
  const { needs, boards, setup } = host;
  const ports = () => portsAt(host, c.repo, { gh: io.gh, env: io.env });
  const isNamed = deployment != null;
  const exists = io.exists ?? there;
  /** @type {Record<string, () => string | null>} */
  const logins = { ...defaultLogins(settings, io.env, io.root), ...hostLogin(needs), ...io.logins };
  const signedIn = new Map(Object.entries(logins)).get(needs.login.key);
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
  const offBoard = c.boardOff ? 'off (RT_BOARD_NUMBER none or unset: no board)' : boards ? null : `${needs.name} has no project boards`;
  const offCloud = c.cloudOff ? 'off (RT_GCP_PROJECT=none: no Google Cloud)' : null;
  const gemini = offCloud ??(carReviewerList(settings.get('carReviewers'))?.some((key) => GEMINI_KEYS.includes(key)) ? null : 'RT_CAR_REVIEWERS names no Gemini');
  const codexOff = [carReviewerList(settings.get('carReviewers')), closeoutReviewerList(settings.get('closeoutReviewers'))].some((list) => list?.includes('codex')) ? null : 'neither RT_CAR_REVIEWERS nor RT_CLOSEOUT_REVIEWERS names Codex';
  const mac = c.platform.platform === 'darwin';
  /** Whether a command is on this machine, asked only where the runs are here. */
  const hasHere = () => (chosenExecutor(settings).choice === 'local' ? (io.has ?? ((/** @type {string} */ bin) => onPath(bin, io.env))) : null);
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
      check: () => agentVerdict(ticks, labelOf('dispatcher', deployment), `${RT}train/dispatch.sh --install from this checkout, or switch it on in Login Items`, places().worktree),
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
    {
      group: 'The checkout',
      label: "the plugin's registration",
      check: () => pluginVerdict(io.root, RT, { account: io.env.CLAUDE_CONFIG_DIR?.trim() || path.join(io.home, '.claude') }),
    },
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
    { group: "The product's file", label: 'the analysis classes (RT_ANALYSIS_CLASSES)', check: () => classesVerdict({ root: io.root ?? REPO_ROOT, settings, has: hasHere() }) },
    { group: "The product's file", label: 'the checks off (RT_CHECK_DECISIONS)', check: async () => checksVerdict(await checksHere({ root: io.root ?? REPO_ROOT, settings, has: hasHere(), host: () => ports().tracker })) },
    // Its command bare, as every item's: steps/90-check.mjs's plainWords marks it as code.
    { group: "The product's file", label: 'how far a train runs on its own (RT_AUTOPILOT)', check: () => ((s) => (s.valid ? ok : warn)(autopilotSaid(s).replaceAll('`', '')))(autopilotState(settings)) },
    { group: "The product's file", label: "the locked tests' A/B (RT_TEST_ONE)", check: () => armVerdict(armState(settings)) },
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

    ...signInItems(c, io, { group: needs.name, label: needs.login.label, check: () => (signedIn?.() ? ok() : bad(setup.commands.signIn.join(' '))) }),
    {
      group: needs.name,
      label: 'the repository can be read',
      needs: ['repo'],
      check: () => {
        const { owner, name } = valueOf(ports().codeHost.repository());
        return `${owner}/${name}`.toLowerCase() === c.repo.toLowerCase() ? ok() : bad(`${needs.name} answered with another repository (renamed or moved?)`);
      },
    },
    {
      group: needs.name,
      label: "the board, Train Guard's",
      needs: ['repo', 'board'],
      notMine: offBoard,
      check: () => {
        c.boardId = boards?.projectView({ owner: String(c.owner), number: String(c.board), key: 'id' }, { gh: io.gh }).trim() || null;
        return c.boardId ? ok() : bad('not found');
      },
    },
    {
      group: needs.name,
      label: "the board's fields (Status, Train state, Train, Car #, the times and figures)",
      needs: ['repo', 'board'],
      notMine: offBoard,
      check: () => boardFieldsVerdict(boards?.fieldTypes({ owner: String(c.owner), number: String(c.board) }, { gh: io.gh }) ?? []),
    },
    {
      group: needs.name,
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
      group: needs.name,
      label: 'the labels the tools file and look up by',
      needs: ['repo'],
      check: () => {
        const labels = labelsFor(c.productLabel);
        const missing = missingLabels(valueOf(ports().tracker.labels()), labels);
        return missing.length ? bad(`missing: ${missing.join(', ')} (--labels prints the commands)`) : ok(`all ${labels.length}`);
      },
    },
    {
      group: needs.name,
      label: 'an open milestone (a train and its cars share one)',
      needs: ['repo'],
      check: () => (valueOf(ports().tracker.milestones()).length ? ok() : bad('none open (--labels prints the command)')),
    },
    {
      group: needs.name,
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
          return runs > 0 ? ok(`${why}; the job reviewed this repository ${runs} time(s) in ${REVIEWED_DAYS} days, so the token clones it`) : bad(`${why}, and the job has reviewed nothing of this repository in ${REVIEWED_DAYS} days: the token's access must include it, a ${needs.name} setting the owner grants`);
        }
        // The token's value never reaches a line: its shape is checked here, and a failed request is a fixed note.
        if (/[\r\n\0]/.test(token)) return bad(TOKEN_UNSENDABLE);
        let status;
        try {
          status = await io.httpStatus(setup.api(c.repo), token);
        } catch {
          status = 0;
        }
        if (!status) return bad(TOKEN_NO_ANSWER);
        return status === 200 ? ok('it reads the repository; its comment right is granted with it and is not tried here, which would write') : bad(`${needs.name} answered ${status}: the token's access must include this repository, a ${needs.name} setting the owner grants`);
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
      check: journalItem(() => KEYED_VIEWS, 'views', `bash ${RT}quality/setup.sh --views, which a named deployment runs while no table of its dataset holds a row with no repo (${SYSTEM_ISSUES}#201), and which leaves a view already there to the journal's first deployment (${SYSTEM_ISSUES}#2681)`),
    },
    {
      group: 'Google Cloud',
      label: `the billing export's views (${BILLING_VIEWS.join(', ')})`,
      needs: ['cloud'],
      notMine: offCloud,
      check: async () => {
        const query = async (/** @type {string} */ sql) => io.query(sql, String(c.project));
        // No identity recorded, or none read: the views are judged by this deployment's own setting.
        const owner = ownerIn(await query(identitySql(`${c.project}.${c.dataset}`)).catch(() => null), c.repo);
        const [kind, text] = await installedBill({ project: String(c.project), dataset: String(c.dataset), raw: settings.get('billingExport'), query, setup: `bash ${RT}quality/setup.sh --views`, owners: owner && ownersViews(owner) });
        return (new Map([['ok', ok], ['bad', bad]]).get(kind) ?? notMine)(text);
      },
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
    { group: 'This machine', label: `the commands the scheduled jobs find (${jobCommands(needs).join(', ')})`, check: () => commandsVerdict(ticks, c.platform.platform ?? 'linux', { commands: jobCommands(needs), claude: timed().get('claudeCommand') || conductorClaude({ home: ticks.home, env: ticks.env, platform: c.platform.platform }), deployment }) },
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
    { group: 'This machine', label: "each role's model and its rate", check: () => ratesVerdict({ settings, home: ticks.home, deployment, catalog: io.catalog }) },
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

/**
 * The person's sign-in, and the lines of the factory's own account on the host, which takes its place (#2965).
 * @param {ReturnType<typeof contextOf>} c @param {Io} io @param {{ group: string, label: string, check: () => Verdict }} persons
 */
function signInItems({ host, settings, owner, name, repo }, io, persons) {
  const account = host.setup.account?.({ env: io.env, settings, repo: owner && name ? repo : null });
  if (!account) return [persons];
  const said = new Map([['ok', ok], ['warn', warn], ['fail', bad]]);
  const verdictOf = (/** @type {import('../lib/code-host/hosts.mjs').AccountLine} */ { level, found, fix }) => (account.connected ? (said.get(level) ?? bad)(fix ? `${found}: ${fix}` : found) : notMine(found));
  return [...(account.connected ? [] : [persons]), ...account.lines.map((line) => ({ group: persons.group, label: line.label, fix: line.fix, whole: account.connected, check: () => verdictOf(line) }))];
}

/** `fix` where the item's own words name what mends it, which no step does. @param {{ label: string, fix?: string | null }} item @param {Verdict} v @returns {{ label: string, ok: boolean | null, fix?: string }} */
const judged = ({ label, fix }, { ok }) => ({ label, ok, ...(fix && { fix }) });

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

const NIGHT_PROBE = `import { loadSqlite, SqliteRefused } from ${JSON.stringify(new URL('../lib/sqlite.mjs', import.meta.url).href)};
try {
  const db = new (loadSqlite().DatabaseSync)(':memory:');
  console.log(JSON.stringify({ node: process.version, sqlite: db.prepare('SELECT sqlite_version() AS v').get().v }));
} catch (error) {
  if (!(error instanceof SqliteRefused)) throw error;
  console.log(JSON.stringify({ refused: error.message }));
}`;

/** The loader's check under the node dispatch.sh runs (#269): its own PATH, before cron's, which adds no other. @param {Io} io @returns {Verdict} */
function nightNode(io) {
  const { PATH } = jobEnv({ home: io.home, platform: 'linux' });
  const bin = (io.run('sh', ['-c', 'PATH=$1; command -v node', 'sh', PATH]) ?? '').trim();
  if (!bin) return bad(`the SQLite journal needs Node 24 LTS: dispatch.sh's PATH (${PATH.replaceAll(io.home, '$HOME')}) has no node`);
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

export { watchdogTimer };
export { NO_PUSH, NOTIFY_ENV } from './push-verdict.mjs';

const agentPath = (/** @type {string} */ text) => readAgent(text)?.env?.PATH;

/** How an agent was laid: as this check would, or by any Node here, with the installer's link or (`unlinked`) before it. @param {string} have @param {string} want @param {Parameters<typeof laidByANode>[1]} agent */
function agentLaid(have, want, agent) {
  const linked = linkedNodeDir(agent.home);
  if (have === want || linked == null) return { right: have === want, unlinked: false };
  const right = laidByANode(have, agent, linked);
  return { right, unlinked: !right && laidByANode(have, agent, null) };
}

/**
 * The watchdog's LaunchAgent against the one `from` lays. `unlinked` (#2671): laid before the installer linked its Node; a ❌ there
 * would stop the update whose machine step lays it again.
 * @param {{ from: string, home: string, deployment: string | null, names: typeof MACHINE_NAMES }} o @returns {{ lack?: string, unlinked?: string }}
 */
function watchdogAgent(o) {
  const at = agentFile(o.home, labelOf('watchdog', o.deployment));
  const file = path.basename(at);
  const have = readText(at);
  if (have == null) return { lack: `missing: ${file}` };
  const agent = { ...o, units: watchdogPlaces(o).units };
  const want = unitAgent(agent);
  const { right, unlinked } = agentLaid(have, want, agent);
  if (!right && !unlinked) {
    return { lack: `not the dispatcher worktree's: ${file}${agentPath(have) !== agentPath(want) ? ` (its PATH is not this node's, ${path.dirname(nodeCommand())}: node moved since the install?)` : ''}` };
  }
  // launchd refuses a group- or world-writable plist.
  if ((fs.statSync(at).mode & 0o777) !== 0o644) return { lack: `not mode 644: ${file}` };
  return unlinked ? { unlinked: `${file}, its PATH without the installed Node's folder, is from before that Node was linked` } : {};
}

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
  const agent = mac ? watchdogAgent({ from, home, deployment, names: own }) : {};
  if (agent.lack) found.push(agent.lack);
  if (found.length) return bad(`${found.join('; ')}: ${fix}`);
  return agent.unlinked ? warn(`${agent.unlinked}: ${fix} adds it`) : ok(undefined);
}

/** @param {string | null} said `codex --version`'s words @returns {Verdict} */
function codexVersionVerdict(said) {
  const version = codexVersionOf(said);
  if (!version) return bad(`codex --version named no version (not installed, or not on this PATH): ${CODEX_UPGRADE}`);
  return codexTooOld(version) ? bad(`codex-cli ${version}, older than ${CODEX_MIN_VERSION}, which reaching the model through a ChatGPT login needs: ${CODEX_UPGRADE}`) : ok(`codex-cli ${version}`);
}

/** #1098: what the ticks read, read on the HOME cron runs them on. @param {Io} io @returns {Io} */
const ticksIo = (io) => (io.ticksHome && path.resolve(io.ticksHome) !== path.resolve(io.home) ? { ...io, home: path.resolve(io.ticksHome), env: { ...io.env, HOME: path.resolve(io.ticksHome) } } : io);

/** --root's settings, not accountsOf's own checkout (#335). @param {{ get: (key: string) => any }} settings @param {Io} io */
function accountsIn(settings, io) {
  const home = io.env.HOME || io.home;
  const list = claudeAccountList(settings.get('claudeAccounts'));
  return list ? list.map((a) => ({ name: a.name, dir: path.resolve(a.dir === '~' || a.dir.startsWith('~/') ? path.join(home, a.dir.slice(1)) : a.dir) })) : [defaultAccount(io.env)];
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

/** @param {readonly { name: string }[]} listed @param {{ name: string }[]} [labels] @returns {string[]} */
export const missingLabels = (listed, labels = labelsFor()) => {
  const have = new Set(listed.map((l) => l.name.toLowerCase()));
  return labels.filter((l) => !have.has(l.name.toLowerCase())).map((l) => l.name);
};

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
    host: hostFor({ ...io, settings: () => settings }),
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
 * @returns {Promise<{ lines: string[], status: number, verdicts: ReturnType<typeof judged>[] }>}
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
    verdicts.push(judged(item, v));
    const mark = v.warn ? MARK.warn : v.ok === true ? MARK.ok : v.ok === false ? MARK.bad : MARK.notMine;
    if (v.warn) warned++;
    lines.push(`  ${mark} ${item.label}${v.note ? `: ${item.whole ? v.note : scrub(v.note)}` : ''}`);
  }
  const count = (/** @type {boolean | null} */ k) => verdicts.filter((v) => v.ok === k).length;
  lines.push(`${count(true) - warned} ${MARK.ok}, ${warned ? `${warned} ${MARK.warn}, ` : ''}${count(false)} ${MARK.bad}, ${count(null)} ${MARK.notMine} (not this deployment's)`);
  return { lines, status: count(false) ? 1 : 0, verdicts };
}

/** Printed for a person, never run: `commands` the lines among them that are one. @param {Io} [io] @returns {{ lines: string[], status: number, commands?: string[] }} */
export function labelCommands(io = defaultIo()) {
  let c;
  try {
    c = contextOf(io);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { lines: [`the settings: ${firstLine(error)}`], status: 1 };
  }
  if (!c.owner || !c.name) return { lines: ['the repository is not named (RT_REPO_OWNER, RT_REPO_NAME)'], status: 1 };
  const { commands: made } = c.host.setup;
  let missing;
  let milestones;
  try {
    const { tracker } = portsAt(c.host, c.repo, { gh: io.gh, env: io.env });
    missing = new Set(missingLabels(valueOf(tracker.labels()), labelsFor(c.productLabel)));
    milestones = valueOf(tracker.milestones()).length;
  } catch (error) {
    return { lines: [`the labels and milestones could not be read (${firstLine(error)}): ${made.signInState}, then again`], status: 1 };
  }
  const commands = labelsFor(c.productLabel).filter((l) => missing.has(l.name)).map((l) => made.createLabel(c.repo, l));
  if (milestones === 0) commands.push(made.createMilestone(c.repo, 'Phase 1'));
  return { lines: commands.length ? ['# Run by a person; nothing here has run.', ...commands] : ['Every label and an open milestone are there: nothing to make.'], status: 0, commands };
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
