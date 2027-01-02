#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/settings.mjs --show | NAME | --names: every key's value, level and source, one value, or
// the registry's names as one JSON line, read without loading any settings file.
// Levels, first wins: env, local (rational-trains.env, ~/.config/rt-train/), project, system. A bad line is ONE
// error naming file and line, never ignored; a key's default lives only in the system level's file.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigError, ENV_FILE, parseEnvLines, readSwitch, TEST_CHECKOUT } from './env-names.mjs';
import { compareReleases, isRelease } from './release.mjs';
import { checkoutRoot, installedRelease, noProduct, productGiven, productRoot, systemPrefix } from './system-root.mjs';

export { ConfigError, ENV_FILE, parseEnvFile, parseEnvLines, TEST_CHECKOUT, TEST_REAL_HOME } from './env-names.mjs';
export { checkoutRoot } from './system-root.mjs';

export const PRODUCT_FILE = 'rational-trains.product.conf';
export const LOCAL_FILES = Object.freeze(['dispatch.env', 'notify.env']);
export const LEVELS = Object.freeze(['env', 'local', 'project', 'system']);
/** What a command written here for a timer to run is given, so that it reads the same settings and acts as the same account (#2960): paths and a name, no secret. */
export const HANDED_ON = Object.freeze(['RT_PRODUCT_ROOT', 'RT_DEPLOYMENT', 'RT_LOCAL_SETTINGS_DIR', 'RT_GITHUB_APP_FILE']);

const here = path.dirname(fileURLToPath(import.meta.url));
/** An installed release given no product still loads, for a tool that needs none: a path under a file, where nothing is found or written (#2668). */
const NO_PRODUCT = path.join(os.devNull, 'no-product');
export const REPO_ROOT = productGiven() ? productRoot() : NO_PRODUCT;
/** The product whose file is read: an installed release's is `env`'s, else the process's. @param {Record<string, string | undefined>} env */
const productOf = (env) => (installedRelease() && env.RT_PRODUCT_ROOT?.trim() ? productRoot(env) : REPO_ROOT);
/** The checkout whose rational-trains.env is read. @param {Record<string, string | undefined>} env */
const checkoutOf = (env) => (installedRelease() ? productOf(env) : checkoutRoot());
/** @param {boolean} missing */
const needProduct = (missing) => {
  if (missing) throw new ConfigError(noProduct(), 'RT_PRODUCT_ROOT');
};
/** A level whose product nobody gave: the machine's files too, which its deployment names. @param {{ root: string | null, repoRoot: string }} o @returns {(level: FileLevel) => boolean} */
const homelessIn = ({ root, repoRoot }) => (level) => level !== 'system' && repoRoot === NO_PRODUCT && (level === 'project' || root == null || root === NO_PRODUCT);
export const SYSTEM_FILE = path.resolve(here, '..', 'settings.defaults.conf');

/**
 * @typedef {import('../types/settings.d.ts').FileLevel} FileLevel
 * @typedef {import('../types/settings.d.ts').Probe} Probe
 * @typedef {import('../types/settings.d.ts').Entry} Entry
 */

// Checked part by part, so no pattern has to backtrack over the whole value.
const PART = /^[A-Za-z0-9_.@-]+$/;
/** @param {string} value */
export const plainPath = (value) => value.split('/').every((part) => PART.test(part) && part !== '.' && part !== '..');
const PLAIN_PATH = { valid: plainPath, invalid: 'is not a plain path inside the repository' };
const APP_DIR = { valid: (/** @type {string} */ value) => value === '.' || plainPath(value), invalid: "is not a plain path inside the repository, nor `.` for the repository's root" };

const DEPLOYMENT = Object.freeze(['rational-trains/lib/config.mjs']);

/** @typedef {Readonly<{ dir: string, watchdog: string, socket: string, dispatcher: string }>} MachineNames */
/** The machine's own names: the settings and copies folder, the watchdog's units, the conductors' tmux socket, the dispatcher's worktree. @type {MachineNames} */
export const MACHINE_NAMES = Object.freeze({ dir: 'rt-train', watchdog: 'rt-train-watchdog', socket: 'rt-trains', dispatcher: 'rt-dispatcher' });
/** #494: the same names before rt-*, read beside them for one release; #496 retires them. @type {MachineNames} */
export const OLD_MACHINE_NAMES = Object.freeze({ dir: 'ratio-train', watchdog: 'ratio-train-watchdog', socket: 'ratio-trains', dispatcher: 'ratio-dispatcher' });
export const MACHINE_DIR = MACHINE_NAMES.dir;
/** `~/.config/<MACHINE_DIR>/<name>`, or the old folder's file while only it has one: a file never moves alone. @param {string} home @param {string} name */
export function machinePath(home, name) {
  const now = path.join(home, '.config', MACHINE_DIR, name);
  const was = path.join(home, '.config', OLD_MACHINE_NAMES.dir, name);
  return !fs.existsSync(now) && fs.existsSync(was) ? was : now;
}
/** A deployment's short name; it becomes a folder of the lane-lock bucket, so nothing a path or URL reads twice. */
export const DEPLOYMENT_NAME = /^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
/** The first product's old worktree prefix's name, and `first`, the first deployment's name in the inbox and the views. */
export const RESERVED_DEPLOYMENTS = Object.freeze(['ratio', 'first']);
/** @param {unknown} value */
export const isDeployment = (value) => typeof value === 'string' && DEPLOYMENT_NAME.test(value) && !RESERVED_DEPLOYMENTS.includes(value);
/** Lowercase: a label is compared lowercased. */
export const RESERVED_LABELS = Object.freeze(['rational-trains', 'none', 'p1', 'p2', 'p3', 'blocks-trains', 'quality-history', 'ops']);
/** @param {unknown} value */
export const isProductLabel = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,49}$/.test(value) && !RESERVED_LABELS.includes(value.toLowerCase());

// Here, not in files.mjs: the session hook's copy holds this file and no other of lib/ (#560).
export const STATE_HOME = '.rational-trains';
export const LEGACY_HOME = '.gstack';
export const DEPLOYMENTS_DIR = 'deployments';
/** Names an older system leaves in ~/.gstack that its own later runs never turn into anything but a link's target. */
export const LEGACY_MARKS = Object.freeze(['release.lock', 'dispatch-tick.lock', DEPLOYMENTS_DIR]);

/** The machine's state root; an older system's stays in use while a mark is no link, until --move-state: rt#110 @param {string} [home] */
export const stateRoot = (home = os.homedir()) => {
  const legacy = path.join(home, LEGACY_HOME);
  const unlinked = (/** @type {string} */ mark) => fs.lstatSync(path.join(legacy, mark), { throwIfNoEntry: false })?.isSymbolicLink() === false;
  return LEGACY_MARKS.some(unlinked) ? legacy : path.join(home, STATE_HOME);
};
/** The deployment's state folder, its name unchecked: files.mjs's stateDir checks it. @param {string} home @param {string | null} deployment */
export const stateFolder = (home, deployment) => (deployment == null ? stateRoot(home) : path.join(stateRoot(home), DEPLOYMENTS_DIR, deployment));

/** In the deployment's state folder: the names the release an update brings reads, until this deployment runs it. */
export const PENDING_NAMES = 'pending-names.json';
const SEMVER = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
/** @param {string} a @param {string} b  both releases */
export const isNewer = (a, b) => compareReleases(a, b) > 0;
/** This copy's version, from the VERSION beside it; null when it is no release. @param {string} [file] @returns {string | null} */
export function ownVersion(file = path.resolve(here, '..', 'VERSION')) {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    return isRelease(text) ? text : null;
  } catch {
    return null;
  }
}

/** @typedef {Readonly<{ variable: string, removedIn: string, until: string, what: string }>} Retired */
/**
 * Every name an update migration removes (lib/update-migrations.mjs), skipped with a notice while this copy is at most
 * `until`, the release after `removedIn`, then refused as unknown; it never resolves to a value: #929
 * @type {readonly Retired[]}
 */
export const RETIRED = Object.freeze([]);

/**
 * The pending file's names, old names included; null unless it is for a version newer than `own`.
 * @param {string} file @param {string | null} own @returns {{ version: string, names: Set<string> } | null}
 */
export function pendingNames(file, own) {
  /** @type {any} */
  let p;
  try {
    p = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (!isRelease(p?.version) || !own || !isNewer(p.version, own)) return null;
  const names = [p.names, p.was].flatMap((list) => (Array.isArray(list) ? list.filter((n) => typeof n === 'string') : []));
  return { version: p.version, names: new Set(names) };
}

/** @param {string | null | undefined} deployment @returns {string | null} */
const ownName = (deployment) => {
  if (deployment != null && !isDeployment(deployment)) throw new ConfigError(`a deployment is a short name (rational-delivery), not ${JSON.stringify(String(deployment).slice(0, 80))}`, 'RT_DEPLOYMENT');
  return deployment ?? null;
};

/** A named deployment reads `dispatch-<name>.env`; notify.env stays shared. @param {string | null} [deployment] @returns {readonly string[]} */
export const localFilesOf = (deployment = null) => {
  const d = ownName(deployment);
  return d == null ? LOCAL_FILES : Object.freeze(LOCAL_FILES.map((f) => (f === 'dispatch.env' ? `dispatch-${d}.env` : f)));
};

/** RT_SYSTEM_NAME's shape: one line a push's title and a report's heading can carry. */
export const SYSTEM_NAME = /^[^\r\n`]{1,100}$/;
/** RT_SYSTEM_NAME's value before 0.7.18, when it was the system's published name: the 0.7.19 update takes it out (#682). */
export const OLD_SYSTEM_NAME = 'Rational Trains';

/**
 * RT_SYSTEM_NAME, else the deployment's name, else the repository's: no product's name in its place (#470).
 * @param {{ name?: string | null, deployment?: string | null, repo?: string | null }} [names] @returns {string | null}
 */
export const displayName = ({ name = null, deployment = null, repo = null } = {}) => name?.trim() || ownName(deployment) || repo || null;

/** `<display name> <what>`, or `<what>` alone with no name. @param {string} what @param {Parameters<typeof displayName>[0]} [names] */
export const shownName = (what, names = {}) => {
  const name = displayName(names);
  return name ? `${name} ${what}` : what;
};

/**
 * A title's names from a config; an unset or unreadable one is null.
 * @param {() => { systemName?: string, deployment?: string | null, repoName?: string }} cfg
 * @returns {{ name: string | null, deployment: string | null, repo: string | null }}
 */
export function namesOf(cfg) {
  /** @param {'systemName' | 'deployment' | 'repoName'} key */
  const get = (key) => {
    try {
      return cfg()[key] ?? null;
    } catch {
      return null;
    }
  };
  return { name: get('systemName'), deployment: get('deployment'), repo: get('repoName') };
}
const PRODUCT =Object.freeze(['rational-trains/lib/product.mjs']);
const TEST_RUN = Object.freeze(['rational-trains/ci/run-tests.sh', 'rational-trains/ci/report.mjs']);
/** @type {readonly FileLevel[]} */
const LOCAL = Object.freeze(['local']);
/** @type {readonly FileLevel[]} */
const PROJECT = Object.freeze(['project']);
/** @type {readonly FileLevel[]} */
const LOCAL_PROJECT = Object.freeze(['local', 'project']);

/** The efforts the claude CLI takes; any other word it runs at its default. */
export const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
const MODEL_NAME = /^[A-Za-z][\w.:@[\]-]{0,79}$/;
/** @param {unknown} value */
export const isEffort = (value) => typeof value === 'string' && EFFORTS.includes(value);
/** @param {unknown} value */
export const isModelName = (value) => typeof value === 'string' && MODEL_NAME.test(value);
/** A Claude model's id or an alias of one (`opus`), which Codex never runs. @param {string} name */
export const isClaudeName = (name) => /^(?:claude|opus|sonnet|haiku|fable)(?![a-z])/i.test(name);
const EFFORT_OF = { valid: isEffort, invalid: `is not an effort the CLI takes (${EFFORTS.join(', ')})` };
const MODEL_OF = { valid: isModelName, invalid: 'is not a model name the CLI takes (a letter, then letters, digits and . : @ [ ] - _, no space)' };
const MINUTES = { valid: /^[1-9][0-9]{0,3}$/, invalid: 'is not a whole number of minutes, 1 or more' };
const PERCENT = { valid: /^(?:100|[1-9]?[0-9])$/, invalid: 'is not a whole percentage, 0 to 100' };
const DISPATCHER = Object.freeze(['rational-trains/train/dispatch.mjs']);
const ROLE_READERS = Object.freeze(['rational-trains/train/settings.mjs', 'rational-trains/train/dispatch.mjs']);
const GATE = Object.freeze(['rational-trains/train/gate.sh', 'rational-trains/train/usage.mjs', 'rational-trains/train/signal.mjs']);
const PUSH = Object.freeze(['rational-trains/train/notify.sh']);
const SESSION_HOOK = Object.freeze(['rational-trains/lib/session-hook.mjs', 'rational-trains/lib/session-hook-install.mjs', 'rational-trains/train/setup/steps/60-machine-install.mjs']);

/** @type {readonly FileLevel[]} */
const SYSTEM = Object.freeze(['system']);
/** @type {readonly FileLevel[]} */
const LOCAL_SYSTEM = Object.freeze(['local', 'system']);
/** @type {readonly FileLevel[]} */
const LOCAL_PROJECT_SYSTEM = Object.freeze(['local', 'project', 'system']);
export const CLOSEOUT_REVIEWERS = Object.freeze(['codex', 'deepseek', 'claude']);
/** RT_CLOSEOUT_REVIEWERS's names, in order; null unless known names, each once. `known`: a fixture's own list (#736). @param {unknown} value @param {readonly string[]} [known] @returns {string[] | null} */
export const closeoutReviewerList = (value, known = CLOSEOUT_REVIEWERS) => {
  if (typeof value !== 'string') return null;
  const names = value.split(',').map((n) => n.trim());
  return names.every((n) => known.includes(n)) && new Set(names).size === names.length ? names : null;
};
/** Must equal lib/reviewers.mjs CAR_KEYS (it imports this file, never the reverse); one-definition-1246.test.mjs checks. */
export const CAR_REVIEWER_KEYS = Object.freeze(['sonnet', 'codex', 'gemini', 'deepseek', 'deepseek_agentic', 'gemini_toolless', 'kimi_agentic']);
/** Equals lib/reviewers.mjs GATING_REVIEWER; in every RT_CAR_REVIEWERS. */
export const CAR_GATING_REVIEWER = 'sonnet';
/** RT_CAR_REVIEWERS's keys; null unless known keys, each once, with the gating one. `known`: a fixture's own list (#736). @param {unknown} value @param {readonly string[]} [known] @returns {string[] | null} */
export const carReviewerList = (value, known = CAR_REVIEWER_KEYS) => {
  const names = closeoutReviewerList(value, known);
  return names?.includes(CAR_GATING_REVIEWER) ? names : null;
};
/** A focus is a prompt file and this value, never a ladder change: one for now (#1576). */
export const REVIEW_FOCUSES = Object.freeze(['general']);
/** @param {...string} files */
const REVIEWER = (...files) => files.map((f) => `rational-trains/cloud-reviewer/${f}`);
const MARKET = Object.freeze(['rational-trains/market/panel.mjs']);
const PLAN_SHARE = Object.freeze(['rational-trains/quality/plan-share.mjs', 'rational-trains/skills/train-weekly-report/SKILL.md']);
/** @param {string} value */
export const isDay = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
const DAY = { valid: isDay, invalid: 'is not a day (2026-11-01)' };
const VERTEX_MODEL = { valid: /^[a-z0-9][a-z0-9.-]{0,79}$/, invalid: "is not a Vertex model's name (lowercase letters, digits, . and -)" };
/** A whole number from `min` to `max`, written plainly. @param {number} min @param {number} max */
const wholeBetween = (min, max) => ({ valid: (/** @type {string} */ value) => /^[1-9][0-9]{0,8}$/.test(value) && Number(value) >= min && Number(value) <= max, invalid: `is not a whole number from ${min} to ${max}` });
/** `~/<plain path>` or an absolute plain path. @param {string} value */
export const homePath = (value) => (value.startsWith('~/') ? plainPath(value.slice(2)) : value.startsWith('/') && plainPath(value.slice(1)));
const HOME_PATH = { valid: homePath, invalid: 'is not ~/<a plain path> or an absolute plain path' };
const CRON = { valid: (/** @type {string} */ v) => words(v, /^[A-Za-z0-9*,/-]{1,40}$/, 5) && v.split(' ').length === 5, invalid: 'is not a cron schedule (five fields: digits, names, * , / and -, separated by single spaces)' };
/** @param {string} value */
export const isTimeZone = (value) => {
  if (!/^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};
const TIME_ZONE = { valid: isTimeZone, invalid: 'is not an IANA time zone (UTC, Europe/Lisbon)' };
export const GCP_REGION = /^[a-z]{2,20}-[a-z]{2,20}[1-9][0-9]?$/;
/** #609: the jobs a deployment makes in its project, each under rt-[<deployment>-]<name> unless its setting names it. */
export const CLOUD_JOBS = Object.freeze({ probeJob: 'probe', coverageJob: 'coverage-daily', trainJob: 'nightly-train' });
export const CLOUD_PREFIX = 'rt';
/** The names before #609, which an existing deployment's update writes into its product file (update-migrations.mjs). */
export const OLD_CLOUD_NAMES = Object.freeze({ prefix: 'ratio', runnerRepository: 'ratio-tools' });
/** @typedef {keyof typeof CLOUD_JOBS} CloudJob */
/** @param {string | null} deployment @param {CloudJob} job */
export const newCloudJob = (deployment, job) => [CLOUD_PREFIX, deployment, CLOUD_JOBS[job]].filter(Boolean).join('-');
/** @param {string | null} deployment @param {CloudJob} job */
export const oldCloudJob = (deployment, job) => `${deployment ?? OLD_CLOUD_NAMES.prefix}-${CLOUD_JOBS[job]}`;
/**
 * A job's name: its setting, else newCloudJob. Two deployments in one project never share one: a named deployment's is never
 * the first deployment's, new or old.
 * @param {{ get: (key: string) => string | null | undefined, entry: (key: string) => { variable: string } }} settings @param {CloudJob} job
 */
export function cloudJobOf(settings, job) {
  const deployment = settings.get('deployment') ?? null;
  const name = settings.get(job) ?? newCloudJob(deployment, job);
  const { variable } = settings.entry(job);
  if (deployment != null && [newCloudJob(null, job), oldCloudJob(null, job)].includes(name)) throw new ConfigError(`${deployment}: its job would be the first deployment's, ${name} (${variable}): name its own`, variable);
  return name;
}
/** The mark a job's description carries: the deployment that made it (#644). @param {string | null} deployment */
export const jobMark = (deployment) => `[rt-deployment: ${deployment ?? 'first'}]`;
/**
 * The job's name, when this deployment may write over the job its project already holds (`description`, its text): one that
 * carries its mark, or one its setting names (an update kept it from before 0.7.18, or the operator chose it). A default name
 * never takes another's: a deployment `rt-shop` from before 0.7.18 kept rt-shop-probe, a fresh `shop`'s default (#644).
 * @param {Parameters<typeof cloudJobOf>[0]} settings @param {CloudJob} job @param {string} description
 */
export function takeJob(settings, job, description) {
  const name = cloudJobOf(settings, job);
  if (settings.get(job) != null || description.includes(jobMark(settings.get('deployment') ?? null))) return name;
  const { variable } = settings.entry(job);
  const owner = /\[rt-deployment: ([a-z0-9-]+)\]/.exec(description)?.[1];
  throw new ConfigError(`${name} is already in the project, ${owner ? `the deployment ${owner}'s` : 'made by no deployment of this release (one from before 0.7.18, or by hand)'}: name this deployment's own (${variable})`, variable);
}
const CLOUD_JOB = { valid: /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/, invalid: "is not a Cloud Run or Cloud Scheduler job's name (lowercase letters, digits and -, from a letter, at most 63)" };
const ARTIFACT_REPOSITORY = { valid: /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/, invalid: "is not an Artifact Registry repository's name (lowercase letters, digits and -, from a letter, at most 63)" };
export const ACCOUNT_NAME = /^[a-z][a-z0-9_-]{0,19}$/;
/** RT_CLAUDE_ACCOUNTS's `name=<dir>` pairs, each name once; null otherwise. @param {unknown} value @returns {{ name: string, dir: string }[] | null} */
export const claudeAccountList = (value) => {
  if (typeof value !== 'string' || value.length > 2000) return null;
  const list = value.split(',').map((pair) => {
    const at = pair.indexOf('=');
    return { name: pair.slice(0, at).trim(), dir: pair.slice(at + 1).trim() };
  });
  if (!list.every((a) => ACCOUNT_NAME.test(a.name) && homePath(a.dir))) return null;
  return new Set(list.map((a) => a.name)).size === list.length ? list : null;
};
export const API_KEY = 'api-key';
export const CLAUDE_ACCESS = Object.freeze(['subscription', API_KEY]);
const BUCKET = /^[a-z0-9][a-z0-9_.-]{1,61}[a-z0-9]$/;
/** @typedef {{ transport: 'folder', path: string } | { transport: 'gcs', bucket: string | null, prefix: string | null }} InboxSpec */
/** RT_INBOX: `folder:<path>`, `gcs:<bucket>/<prefix>` (prefix ends in `/`), or `gcs` alone. @param {unknown} value @returns {InboxSpec | null} */
export const inboxSpec = (value) => {
  if (typeof value !== 'string' || value.length > 1000) return null;
  if (value === 'gcs') return { transport: 'gcs', bucket: null, prefix: null };
  if (value.startsWith('folder:')) return homePath(value.slice('folder:'.length)) ? { transport: 'folder', path: value.slice('folder:'.length) } : null;
  if (!value.startsWith('gcs:')) return null;
  const [bucket, ...parts] = value.slice('gcs:'.length).replace(/\/$/, '').split('/');
  return BUCKET.test(bucket) && parts.length && plainPath(parts.join('/')) ? { transport: 'gcs', bucket, prefix: `${parts.join('/')}/` } : null;
};
const TOKEN = { valid: /^[!-~]{8,4096}$/, invalid: 'is not a key (8 or more printable characters, no space)' };

/** A product's word for a thing it does not have, as distinct from an unset key (the old path). */
export const NONE = 'none';
/** @param {string} value */
const pathOrNone = (value) => value === NONE || plainPath(value);
const REPO_CODE = /^([a-z][a-z0-9]{0,11})=(?:\.|[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100})$/;
/** @param {string} v */
const isRepoCodes = (v) => {
  const codes = v.split(' ').map((pair) => REPO_CODE.exec(pair)?.[1]);
  return codes.every(Boolean) && new Set(codes).size === codes.length;
};
const PATH_OR_NONE = { valid: pathOrNone, invalid: 'is not a plain path inside the repository, nor none' };
/** Plain paths separated by single spaces, at most 16, or none. @param {string} value */
export const pathsOrNone = (value) => value === NONE || (value.split(' ').length <= 16 && value.split(' ').every((p) => p !== NONE && plainPath(p)));
const PATHS_OR_NONE = { valid: pathsOrNone, invalid: 'is not plain paths inside the repository separated by single spaces, nor none' };
/** Opens a path from the repository's root where a plain one is the app's, as in a flow's covers (#2451). */
export const ROOT_MARK = ':/';
/** @param {string} value */
const isStaticSource = (value) => value.split(' ').every((p) => p !== NONE && plainPath(p.startsWith(ROOT_MARK) ? p.slice(ROOT_MARK.length) : p)) && value.split(' ').length <= 16;
/** File extensions separated by commas, each once, at most 16. @param {string} value */
export const isExtensions = (value) => ((list) => list.length <= 16 && list.every((e) => /^\.[a-z0-9]{1,10}$/.test(e)) && new Set(list).size === list.length)(value.split(','));
const DATABASE_READERS = Object.freeze(['rational-trains/quality/migration-ledger.mjs', 'rational-trains/quality/human.mjs', 'rational-trains/quality/project-fields.mjs']);
const SCRIPT = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,99}$/;
const TEST_COMMAND = { valid: (/** @type {string} */ v) => (v.startsWith('cmd:') ? /^cmd:(?=\S)[^\r\n\0~]{1,400}$/ : SCRIPT).test(v), invalid: "is not a package.json script's name (a letter or digit, then letters, digits and : . _ -), nor cmd: and a command of one line, at most 400 characters, without ~" };
/** Words split on single spaces, 1 to `most` of them, each matching `word`. @param {string} value @param {RegExp} word @param {number} most */
const words = (value, word, most) => {
  const list = value.split(' ');
  return list.length >= 1 && list.length <= most && list.every((w) => word.test(w));
};
const INSTALL_FILTERS = { valid: (/** @type {string} */ v) => words(v, /^[A-Za-z0-9@/._*!^-]{1,200}$/, 32), invalid: "is not the package manager's workspace selectors separated by single spaces (letters, digits and @ / . _ * ! ^ -)" };
/** A lanes file (#458), or `name=script` lane pairs, each name once. @param {string} value */
export const isTestLanes = (value) => {
  if (!words(value, /^[a-z][a-z0-9-]{0,39}=[A-Za-z0-9][A-Za-z0-9:._-]{0,99}$/, 16)) return value.endsWith('.json') && plainPath(value);
  const names = value.split(' ').map((pair) => pair.slice(0, pair.indexOf('=')));
  return new Set(names).size === names.length;
};
const TEST_LANES = { valid: isTestLanes, invalid: "is not a lanes file (a plain path ending in .json), nor name=script pairs separated by single spaces, each name once (a lane's name: lowercase letters, digits and -)" };
/** RT_GATES's names (#73): the verdict's gates a product chooses, its static tools, and the system's own (SYSTEM_ONLY); rt-gates.test.mjs holds the tools to ci/static's adapters. */
export const GATE_NAMES = Object.freeze({ gates: Object.freeze(['tests', 'lint', 'format', 'typecheck', 'typing', 'lanes']), retired: Object.freeze(['services']), tools: Object.freeze(['crapper', 'depcruise', 'deps', 'eslint', 'gitleaks', 'jscpd', 'knip', 'mutator', 'osv', 'semgrep']), system: Object.freeze(['rt-jscpd', 'rt-max-lines', 'rt-tsc']) });
/** RT_GATES's note on a retired gate it names, or null: the services lane left the system's run (#493). @param {string} value */
export const retiredGateNote = (value) => (value.split(' ').some((n) => GATE_NAMES.retired.includes(n)) ? "RT_GATES names services, a retired gate that enforces nothing (#493): declare the product's services tests as a lane in RT_TEST_LANES and name lanes in RT_GATES, so their failure fails the run" : null);
/** A name a product's own static tool may take (#461): never rt-*, a gate's, a system check's, the copy check's or the taboo gate's. @param {string} n */
export const isProductTool = (n) => /^[a-z][a-z0-9-]{0,39}$/.test(n) && !n.startsWith('rt-') && ![NONE, ...GATE_NAMES.gates, ...GATE_NAMES.retired, 'reviewer', 'ci', 'system-smoke', 'copy-integrity', 'taboo'].includes(n);
/** `none`, or GATE_NAMES's names and product tools' separated by single spaces, each once; the registry knows which tools are there. @param {string} value */
export const isGates = (value) => value === NONE || (words(value, /^[a-z][a-z0-9-]{0,39}$/, 32) && value.split(' ').every((n) => Object.values(GATE_NAMES).flat().includes(n) || isProductTool(n)) && new Set(value.split(' ')).size === value.split(' ').length);
/** Whether RT_GATES's value enforces a gate or runs a static tool: null (unset) every one, none not one. @param {string | null} value @param {string} name */
export const gateOn = (value, name) => value == null || value.split(' ').includes(name);
export const NOT_GATED = 'left out by RT_GATES: not run, and fails nothing';
export const TEST_SCOPES = Object.freeze(['affected', 'full']);
/** RT_CODE_HOST's values: the names of code-host/remotes.mjs's HOSTS, which this file loads only on call. */
export const CODE_HOSTS = Object.freeze(/** @type {const} */ (['github']));
/** RT_CODE_HOST_TRANSPORT's values: code-host/port.mjs's Transport says each. */
export const TRANSPORTS = Object.freeze(/** @type {('graphql-then-rest' | 'rest' | 'graphql')[]} */ (['graphql-then-rest', 'rest', 'graphql']));
/** A glob's part: a plain path's characters with `*` and `?`, and `**` only as a whole part. @param {string} p */
const globPart = (p) => p === '**' || (/^[A-Za-z0-9_.@?*-]+$/.test(p) && !p.includes('**') && p !== '.' && p !== '..');
/** RT_TEST_ALWAYS's and RT_TEST_FULL_TRIGGERS's globs, in order; null if not valid. @param {unknown} value @returns {string[] | null} */
export const testGlobList = (value) => {
  if (typeof value !== 'string' || value.length > 4000) return null;
  const globs = value.split(' ');
  const glob = (/** @type {string} */ g) => g.split('/').every(globPart);
  return globs.length <= 64 && globs.every(glob) && new Set(globs).size === globs.length ? globs : null;
};
const TEST_GLOBS = { valid: (/** @type {string} */ v) => testGlobList(v) != null, invalid: 'is not globs separated by single spaces, each once (a relative path; * and ? in a part, ** a part of its own)' };
const COMMAND_OR_NONE = { valid: (/** @type {string} */ v) => v === NONE || (v.length <= 400 && words(v, /^[A-Za-z0-9_./@=:+-]{1,200}$/, 32) && !v.startsWith('-')), invalid: 'is not a command of plain words separated by single spaces (no quote, $, ; or |), nor none' };

export const PROOFS = Object.freeze(['bundle', 'page']);
/** `none`, or an https origin ending in `/`, a space and one of PROOFS. @param {string} value */
export const isProductionUrl = (value) => {
  if (value === NONE) return true;
  const words = value.split(' ');
  if (value.length > 300 || words.length !== 2 || !PROOFS.includes(words[1])) return false;
  const [url] = words;
  if (!url.startsWith('https://') || !url.endsWith('/')) return false;
  // Part by part (semgrep's detect-redos). No path: the version check and the deploy smoke must ask the same origin.
  const [host, port, ...more] = url.slice('https://'.length, -1).split(':');
  const hostOk = /^[a-z0-9.-]{1,253}$/.test(host) && /^[a-z0-9]/.test(host) && /[a-z0-9]$/.test(host);
  return hostOk && !more.length && (port === undefined || /^[0-9]{1,5}$/.test(port));
};
const PRODUCTION_URL = { valid: isProductionUrl, invalid: `is not an https origin (https://host/, no path), a space and what proves a release is served (${PROOFS.join(', ')}), nor none` };
/** An https address written as the URL parser writes it back, ending in /v1/, with no query, fragment or login. @param {string} value */
export const isTelemetryUrl = (value) => {
  if (value.length > 300 || !value.startsWith('https://') || !value.endsWith('/v1/') || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.href === value && !url.username && !url.password && !url.search && !url.hash;
};
const TELEMETRY = Object.freeze(['rational-trains/quality/telemetry.mjs', 'rational-trains/train/ingest.mjs', 'rational-trains/train/setup/steps/70-telemetry.mjs']);
const PAGES_PROJECT = { valid: (/** @type {string} */ v) => v === NONE || /^[a-z0-9](?:[a-z0-9-]{0,56}[a-z0-9])?$/.test(v), invalid: "is not a Cloudflare Pages project's name (lowercase letters, digits and -), nor none" };

/** @type {readonly Entry[]} */
export const REGISTRY = Object.freeze(
  /** @type {Entry[]} */ ([
    { key: 'project', variable: 'RT_GCP_PROJECT', scope: 'team', levels: LOCAL_PROJECT, valid: (v) => v === NONE || /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(v), what: 'the Google Cloud project, or none: no Google Cloud (the tests, the reviews and the reports run on this machine, the journal is SQLite)', readers: DEPLOYMENT, probe: 'project' },
    { key: 'gcpAccount', variable: 'RT_GCP_ACCOUNT', scope: 'machine', levels: LOCAL, valid: (v) => v.length <= 254 && /^[A-Za-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(v), invalid: 'is not a Google account (name@domain)', what: "the account every gcloud the system starts runs as, given to each child as CLOUDSDK_CORE_ACCOUNT and never by `gcloud config set account` (#523): normally the agent service account the wizard's cloud step makes, whose key does not expire as a person's sign-in does; unset: gcloud's active account; unread with RT_GCP_PROJECT=none", readers: ['rational-trains/lib/gcloud.mjs', 'rational-trains/ci/lib.sh', 'rational-trains/ci/coverage-daily.sh', 'rational-trains/train/deployment.mjs', 'rational-trains/train/setup/steps/50-cloud.mjs'] },
    { key: 'dataset', variable: 'RT_DATASET', scope: 'team', levels: LOCAL_PROJECT, valid: /^[A-Za-z0-9_]{1,1024}$/, what: 'the BigQuery dataset of the journal', readers: DEPLOYMENT },
    { key: 'repoOwner', variable: 'RT_REPO_OWNER', scope: 'team', levels: LOCAL_PROJECT, valid: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, what: "the GitHub repository's owner", readers: DEPLOYMENT, probe: 'repo-owner' },
    { key: 'repoName', variable: 'RT_REPO_NAME', scope: 'team', levels: LOCAL_PROJECT, valid: /^(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/, what: "the GitHub repository's name", readers: DEPLOYMENT, probe: 'repo-name' },
    { key: 'boardNumber', variable: 'RT_BOARD_NUMBER', scope: 'team', levels: LOCAL_PROJECT, valid: (v) => v === NONE || /^[1-9][0-9]{0,8}$/.test(v), what: "the GitHub Projects board's number; none or unset: no board, and Train Guard's facts are read from the journal", readers: DEPLOYMENT },
    { key: 'boardTemplate', variable: 'RT_BOARD_TEMPLATE', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: (v) => v === NONE || /^PVT_[A-Za-z0-9_-]{1,100}$/.test(v), invalid: "is not a GitHub project's node id (PVT_…) or none", what: "the public board the wizard's deployment step copies, on the person's yes, into a new installation's GitHub Projects: Train Guard's fields and its grouped, sorted view, with no items (#1104); none: the board is made field by field, and its view is left to a person", readers: Object.freeze(['rational-trains/train/setup/steps/30-deployment.mjs']) },
    { key: 'supabaseDev', variable: 'RT_SUPABASE_DEV', scope: 'team', levels: LOCAL_PROJECT, valid: /^[a-z0-9]{20}$/, what: "the dev Supabase project's ref", readers: DEPLOYMENT },
    { key: 'supabaseProd', variable: 'RT_SUPABASE_PROD', scope: 'team', levels: LOCAL_PROJECT, valid: /^[a-z0-9]{20}$/, what: "the production Supabase project's ref", readers: DEPLOYMENT },
    { key: 'systemName', variable: 'RT_SYSTEM_NAME', scope: 'team', levels: LOCAL_PROJECT, valid: SYSTEM_NAME, what: "the display name the trains go by, in the pushes' title, the test report's and the quality report's (#470): the product's, in its product file, which the wizard writes (the repository's name by default) and the 0.7.35 update moves a local value into (#1415); a local value is this machine's own, over it; unset, the deployment's name stands in, else the repository's; the 0.7.19 update takes out its old local value, Rational Trains (#682)", readers: [...DEPLOYMENT, ...PUSH, 'rational-trains/train/heartbeat.mjs', 'rational-trains/train/setup/steps/30-deployment.mjs', 'rational-trains/train/deployment.mjs', 'rational-trains/train/watch/trains-line.mjs'] },
    // Only rational-trains.env or the environment: ~/.config/rt-train/ is every deployment's, and would move the first deployment's leases.
    { key: 'deployment', variable: 'RT_DEPLOYMENT', scope: 'machine', levels: LOCAL, valid: isDeployment, invalid: `is not a deployment's short name (lowercase letters, digits and -, from a letter, ending in a letter or a digit, at most 40; never ${RESERVED_DEPLOYMENTS.join(' or ')}, the first deployment's own names)`, what: "the deployment's name where a second one runs on this machine and project (unset: the first deployment)", readers: [...DEPLOYMENT, 'rational-trains/train/lease.mjs', 'rational-trains/lib/files.mjs', 'rational-trains/train/dispatch.mjs', 'rational-trains/train/dispatch.sh', 'rational-trains/train/watchdog.mjs'], checkoutOnly: true },
    { key: 'conductorModel', variable: 'DISPATCH_CONDUCTOR_MODEL', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...MODEL_OF, what: "the conductor's model", readers: ROLE_READERS },
    { key: 'conductorEffort', variable: 'DISPATCH_CONDUCTOR_EFFORT', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...EFFORT_OF, what: "the conductor's effort", readers: ROLE_READERS },
    { key: 'subagentModel', variable: 'DISPATCH_SUBAGENT_MODEL', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...MODEL_OF, what: "the conductor's subagents' model (every developer's)", readers: ROLE_READERS },
    { key: 'developerEffort', variable: 'DISPATCH_DEVELOPER_EFFORT', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...EFFORT_OF, what: "the developers' effort, where a car's issue names none", readers: ROLE_READERS },
    // No default here: the CLI's own place is in the home, ~/.local/bin/claude, which dispatch.mjs names.
    { key: 'claudeCommand', variable: 'DISPATCH_CLAUDE', scope: 'machine', levels: LOCAL, valid: /^[^\r\n]{1,4096}$/, what: 'the claude command a conductor starts with (a wrapper may stand in)', readers: DISPATCHER },
    { key: 'idleMinutes', variable: 'DISPATCH_IDLE_MINUTES', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...MINUTES, what: "how long a finished train's conductor is silent before its session is closed (#779)", readers: DISPATCHER },
    { key: 'stalledMinutes', variable: 'DISPATCH_STALLED_MINUTES', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...MINUTES, what: "how old a conductor's last heartbeat is before it counts as stalled (#799)", readers: DISPATCHER },
    { key: 'nudgeMinutes', variable: 'DISPATCH_NUDGE_MINUTES', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...MINUTES, what: 'the least time between two nudges to one stalled conductor (#799)', readers: DISPATCHER },
    { key: 'promptMinutes', variable: 'DISPATCH_PROMPT_MINUTES', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...MINUTES, what: "how long a conductor's pane shows a question before the tick says so (#832)", readers: DISPATCHER },
    { key: 'refusalPushAfter', variable: 'DISPATCH_REFUSAL_PUSH_AFTER', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: /^[1-9][0-9]{0,2}$/, invalid: 'is not a whole number of rings, 1 to 999', what: "the ring for the retry of a conductor's refused call at which the owner is pushed, once a run (#1733)", readers: Object.freeze(['rational-trains/train/doorbell.mjs']) },
    { key: 'busyPushAfter', variable: 'DISPATCH_BUSY_PUSH_AFTER', scope: 'machine', levels: LOCAL_SYSTEM, ...wholeBetween(1, 999), what: "how many ticks in a row that lost the machine's activation lock turn the health red, once an incident (#1163); health is never pushed (#1545)", readers: Object.freeze(['rational-trains/train/status/health-view.mjs']) }, { key: 'healthClearReads', variable: 'RT_HEALTH_CLEAR_READS', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(1, 99), what: "how many reads in a row without a told health finding clear it, each by its signal's evaluator revision or a newer one (#1545)", readers: Object.freeze(['rational-trains/train/health-told.mjs']) }, { key: 'healthRetellHours', variable: 'RT_HEALTH_RETELL_HOURS', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(1, 999), what: 'how long after a health finding cleared, in hours, its return is told once at most (#1545)', readers: Object.freeze(['rational-trains/train/health-told.mjs']) }, { key: 'journalPullMinutes', variable: 'RT_JOURNAL_PULL_MIN', scope: 'machine', levels: LOCAL_SYSTEM, valid: (v) => ['5', '10', '15', '20', '30'].includes(v), invalid: 'is not 5, 10, 15, 20 or 30 minutes', what: "the minutes between two scheduled pulls of the journal's local copy, and so its freshness limit, this cadence plus 10 minutes for a pull's own run and the schedule's lateness (#2261): past it a reader takes BigQuery and the health says stale. Each deployment records its own; one dataset's one schedule runs at the fewest minutes a live deployment here records, 5 for a record older than the setting. Changed, journal-pull-schedule.mjs --install lays it", readers: Object.freeze(['rational-trains/quality/journal.mjs', 'rational-trains/train/journal-pull-schedule.mjs', 'rational-trains/train/status/health-view.mjs']) },
    { key: 'loopMinutes', variable: 'DISPATCH_LOOP_MINUTES', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...MINUTES, what: "how long a conductor's pane is silent over a wait loop before the tick says so (#839)", readers: DISPATCHER },
    { key: 'kickWaitSeconds', variable: 'DISPATCH_KICK_WAIT_SECONDS', scope: 'machine', levels: LOCAL_SYSTEM, valid: /^[1-9][0-9]{0,4}$/, invalid: 'is not a whole number of seconds, 1 to 99999', what: 'how long a kicked tick waits for a running one (#1013)', readers: DISPATCHER },
    { key: 'worktreeReapHours', variable: 'RT_WORKTREE_REAP_HOURS', scope: 'machine', levels: LOCAL_SYSTEM, valid: /^(?:0|[1-9][0-9]{0,3})$/, invalid: 'is not a whole number of hours, 0 (off) to 9999', what: "how long a lane's sandbox or a car worktree has been finished, in hours, before the dispatcher's tick removes it (#325; 24 is the intended value); 0, off: the tick runs the reaper's dry run only", readers: Object.freeze(['rational-trains/train/worktree-reaper.mjs', 'rational-trains/train/reap-step.mjs']) }, { key: 'diskFloorGb', variable: 'RT_DISK_FLOOR_GB', scope: 'machine', levels: LOCAL_SYSTEM, valid: /^(?:0|[1-9][0-9]{0,3})$/, invalid: 'is not a whole number of gigabytes, 0 (off) to 9999', what: "the free space, in GB, on the worktrees' volume under which a tick runs the worktree reaper with --apply at 24 h even while RT_WORKTREE_REAP_HOURS is 0 or above 24, its keep rules unchanged, and the gate holds every car start while it stays under (#1842); 0, off: nothing is read", readers: Object.freeze(['rational-trains/train/worktree-reaper.mjs', 'rational-trains/train/reap-step.mjs', 'rational-trains/train/disk.mjs', 'rational-trains/train/gate.sh']) }, { key: 'worktreePrefix', variable: 'RT_WORKTREE_PREFIX', scope: 'team', levels: PROJECT, valid: /^[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?-wt-$/, invalid: 'is not a short name (lowercase letters, digits and -, from a letter, ending in a letter or a digit) and -wt-', what: "the prefix of the product's car worktrees, <prefix><car> (#1644), by which a session's cost and its developer are found as the product's: its own, whatever its deployment is named (#1973); unset: worked out from the deployment's name. The 0.8.0 update writes the one an existing unnamed installation used, so its state and its old worktrees stay its own (#2001)", readers: ['rational-trains/quality/sessions.mjs'] },
    { key: 'gateReserve', variable: 'GATE_RESERVE_PCT', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...PERCENT, what: "the 5-hour window's reserve before a car, in %, plus the share of each running lane (#611)", readers: GATE },
    { key: 'gateLaneReserve', variable: 'GATE_LANE_RESERVE_PCT', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...PERCENT, what: "the points a running Claude lane adds to the 5-hour window's reserve (#2597)", readers: GATE },
    { key: 'gateCodexLaneReserve', variable: 'GATE_CODEX_LANE_RESERVE_PCT', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...PERCENT, what: "the points a running Codex lane adds to the 5-hour window's reserve, for the Claude work it still causes: its Sonnet reviews and the conductor's share (#2597); the default is an estimate, not a measurement", readers: GATE },
    { key: 'gateWeeklyReserve', variable: 'GATE_WEEKLY_RESERVE_PCT', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...PERCENT, what: "the weekly window's reserve, in % (0: the weekly check off, #705)", readers: GATE },
    { key: 'claudeAccounts', variable: 'RT_CLAUDE_ACCOUNTS', scope: 'machine', levels: LOCAL_SYSTEM, valid: (v) => claudeAccountList(v) != null, invalid: 'is not name=<config dir> pairs separated by commas (a name: a lowercase letter, then letters, digits, _ and -, at most 20; a folder: ~/<a plain path> or an absolute plain path), each name once', what: "the Claude accounts whose usage windows the gate reads, as name=folder pairs (main=~/.claude,family=~/.claude-family; #1777): a conductor's CLAUDE_CONFIG_DIR picks its own, else main", readers: Object.freeze(['rational-trains/train/usage.mjs', 'rational-trains/train/gate.sh']) },
    { key: 'claudeAccess', variable: 'RT_CLAUDE_ACCESS', scope: 'machine', levels: LOCAL, valid: (v) => CLAUDE_ACCESS.includes(v), invalid: `is not ${CLAUDE_ACCESS.join(' or ')}`, what: "how Claude runs on this machine: subscription (claude's own login; an ANTHROPIC_API_KEY beside it is never used) or api-key (ANTHROPIC_API_KEY, for a machine with no subscription: no account is chosen, and the gate reads no usage window); unset: subscription", readers: Object.freeze(['rational-trains/train/conductor-start.mjs', 'rational-trains/train/usage.mjs', 'rational-trains/cloud-reviewer/claude-pr.mjs', 'rational-trains/cloud-reviewer/lib/claude-train-pr.mjs', 'rational-trains/train/deployment.mjs', 'rational-trains/train/setup/steps/25-claude-access.mjs']) },
    { key: 'leaseTtlMinutes', variable: 'GATE_LEASE_TTL_MIN', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: (v) => /^[0-9]{1,4}(?:\.[0-9]{1,3})?$/.test(v) && Number(v) > 0 && Number(v) <= 24 * 60, invalid: 'is not a number of minutes over 0 and at most a day', what: "a lane lease's life unless renewed (#946)", readers: Object.freeze(['rational-trains/train/lease.mjs']) },
    { key: 'unreadablePushMinutes', variable: 'GATE_UNREADABLE_PUSH_MIN', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(1, 1440), what: "how long a car's unbroken run of unreadable usage WAITs lasts, in minutes, before the gate pushes once (#1737)", readers: Object.freeze(['rational-trains/train/gate-row.mjs']) },
    { key: 'notifyCommand', variable: 'WATCHDOG_NOTIFY_CMD', scope: 'machine', levels: LOCAL, valid: /^[^\r\n]{1,4096}$/, what: "the push channel's command, the message on stdin (#984)", readers: Object.freeze(['rational-trains/train/gate.sh', 'rational-trains/train/signal.mjs', 'rational-trains/train/watchdog.mjs']), secret: true },
    { key: 'ntfyTopic', variable: 'NTFY_TOPIC', scope: 'machine', levels: LOCAL, valid: /^[A-Za-z0-9_-]{1,256}$/, invalid: 'is not a topic name (letters, digits, - and _)', what: "the push's ntfy topic (#984)", readers: PUSH, secret: true },
    { key: 'ntfyServer', variable: 'NTFY_SERVER', scope: 'machine', levels: LOCAL_SYSTEM, valid: /^https?:\/\/[^\s"'\\]{1,200}$/, invalid: 'is not an http(s) address', what: "the push's ntfy server", readers: PUSH },
    { key: 'ntfyToken', variable: 'NTFY_TOKEN', scope: 'machine', levels: LOCAL, valid: /^[!-~]{1,512}$/, invalid: 'is not a token (printable, no space)', what: "the push's ntfy access token, where the server wants one", readers: PUSH, secret: true },
    { key: 'ghLimitWaitMinutes', variable: 'GH_LIMIT_WAIT_MIN', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(1, 240), what: 'how long a gh call GitHub rate-limits may wait in all, in minutes, after its REST fallback (#1735): until a spent budget resets, or as long as GitHub asks, else 30 s, doubling (#2288)', readers: Object.freeze(['rational-trains/lib/code-host/github/gh/run.mjs']) },
    { key: 'codeHost', variable: 'RT_CODE_HOST', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: (v) => CODE_HOSTS.some((h) => h === v), invalid: `is not ${CODE_HOSTS.join(' or ')}, the code host this release knows`, what: "the code host the product's repository, its issues and its CI are on (#2906): github; another is refused by name, never taken for GitHub. The system's own source has its host apart", readers: DEPLOYMENT },
    { key: 'codeHostTransport', variable: 'RT_CODE_HOST_TRANSPORT', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: (v) => TRANSPORTS.some((t) => t === v), invalid: `is not ${TRANSPORTS.slice(0, -1).join(', ')} or ${TRANSPORTS.at(-1)}`, what: 'how the code host is reached (#2289): graphql-then-rest, GraphQL first, then REST where GraphQL is limited, timed out or failed (a write only where GitHub refused it, so it never lands twice); rest, REST first, GraphQL only for a command with no REST twin, which is said; graphql, no fallback. Each adapter names its default: GitHub graphql-then-rest', readers: Object.freeze(['rational-trains/lib/code-host/github/gh/run.mjs']) },
    { key: 'githubAppFile', variable: 'RT_GITHUB_APP_FILE', scope: 'machine', levels: LOCAL, valid: (v) => v === NONE || homePath(v), invalid: `${HOME_PATH.invalid}, nor none`, what: "the file of the GitHub App the factory acts as (#2959): its client_id, its slug and its private key as JSON, at mode 600, outside any checkout; unset or none: no App, and the person's login; none in the environment, which a rehearsal gives what it starts, holds over a file that names one (#2967)", readers: Object.freeze(['rational-trains/lib/code-host/github/app/account.mjs']) },
    { key: 'waitCeilingMinutes', variable: 'RT_WAIT_CEILING_MIN', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...wholeBetween(1, 240), what: 'the longest a wait of train/wait-for.mjs runs, in minutes, whatever its --timeout asks (#1587): every wait ends', readers: Object.freeze(['rational-trains/train/wait-for.mjs']) }, { key: 'stepCeilingMinutes', variable: 'RT_STEP_CEILING_MIN', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...wholeBetween(1, 480), what: "the longest a lane's command run by train/lane-run.mjs runs, in minutes, whatever its --timeout asks (#1588): then its whole group is stopped and the car's block pushed; the release's record (RT_RELEASE_RECORD) is held to it too", readers: Object.freeze(['rational-trains/train/lane-run.mjs', 'rational-trains/train/train-release.mjs']) },
    { key: 'appDir', variable: 'RT_APP_DIR', scope: 'team', levels: PROJECT, ...APP_DIR, what: "the app's folder", readers: PRODUCT },
    { key: 'qaDir', variable: 'RT_QA_DIR', scope: 'team', levels: PROJECT, ...PLAIN_PATH, what: "the app's end-to-end flows and sweep folder", readers: PRODUCT },
    { key: 'flagRegistry', variable: 'RT_FLAG_REGISTRY', scope: 'team', levels: PROJECT, ...PLAIN_PATH, what: "the app's feature-flag registry", readers: PRODUCT },
    { key: 'reviewFacts', variable: 'RT_REVIEW_FACTS', scope: 'team', levels: PROJECT, ...PLAIN_PATH, what: "the product's facts for the reviewers' prompt", readers: PRODUCT },
    { key: 'tabooFile', variable: 'RT_TABOO_FILE', scope: 'team', levels: PROJECT, ...PLAIN_PATH, what: "the product's own taboo patterns, a JSON file outside the copy (#448): the taboo scan fails on a line of what the copy ships that matches one, its name, hosts or people; unset: the scan reads only the patterns it is given", readers: Object.freeze(['rational-trains/lib/taboo.mjs']) },
    // Never defaulted (any default is one product's line); not a productFact (no old path, deaf to RT_PRODUCT_FACTS=off).
    { key: 'versionLine', variable: 'RT_VERSION_LINE', scope: 'team', levels: PROJECT, valid: /^(?:none|(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,4}))$/, invalid: 'is not major.phase, two whole numbers with no leading zero (1.0, 2.3), nor none', what: "the first version of the product's train line, as major.phase (1.0: its first train is 1.0.0.0); a version below it is of an older line, and no version is worked out without it; none: no train line, every version three parts and each release the next third (the system's own repository)", readers: ['rational-trains/train/versions.mjs', 'rational-trains/train/deployment.mjs'] },
    // Not a productFact: unset is the system's test folders, not an old path.
    { key: 'systemLanes', variable: 'RT_SYSTEM_LANES', scope: 'team', levels: PROJECT, valid: /^(?:run|skip)$/, invalid: 'is not run or skip', what: "whether the product's cloud runs run the system's own test lanes (reviewer, ci): run, or skip (the system smoke and the copy check in their place); unset: skip for a named deployment or a system that came without its test folders (the plugin's), run otherwise", readers: [...PRODUCT, 'rational-trains/ci/run-tests.sh'] },
    // Not a productFact: RT_PRODUCT_FACTS=off would hide every code, and unset has no old path.
    { key: 'systemRepo', variable: 'RT_SYSTEM_REPO', scope: 'team', levels: PROJECT, valid: /^(?:none|[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100})$/, invalid: 'is not owner/name, nor none', what: "the system's own repository, owner/name, where a product holding a copy files what names only the system's files: an Ambulance's backlog issue, a known issue (#122); none: every item stays in the product; unset: the same until the public source exists (#1969), then a new installation's items go there. The 0.8.0 update writes none where an existing installation left it unset, so its items stay where they went (#2001)", readers: [...PRODUCT, 'rational-trains/train/ambulance.mjs', 'rational-trains/cloud-reviewer/known-issue.mjs'] }, { key: 'owners', variable: 'RT_OWNERS', scope: 'team', levels: PROJECT, processOnly: true, valid: (v) => v.toLowerCase() !== NONE && ((list) => list.every((o) => /^[A-Za-z0-9][A-Za-z0-9._@-]{0,99}$/.test(o)) && new Set(list.map((o) => o.toLowerCase())).size === list.length)(v.split(',')), invalid: 'is not identities separated by commas, each once (a letter or a digit, then letters, digits and . _ @ -, at most 100); none is no identity: leave it unset for any go', what: "the deployment's operators (#2158: an operator is a person who runs the deployment; a deployment may have several, all with the same rights), the people whose go a train accepts (#1979), each as the code host names them (a GitHub login), separated by commas: a go another one ticked, or one whose author was not read, holds the train; the wizard proposes the person running it; unset: any go passes as before, with a notice, for one release (#923), but none does where the factory has an account of its own, a GitHub App, which is never an owner (#2963). The 0.8.0 update writes the authors of the deployment's recorded goes, else the repository's owner where the code host says it is a person (#2001)", readers: ['rational-trains/train/plan-digest.mjs', 'rational-trains/train/signal.mjs', 'rational-trains/train/ingest.mjs', 'rational-trains/train/status/go-wait.mjs', 'rational-trains/train/setup/steps/30-deployment.mjs'] },
    { key: 'repoCodes', variable: 'RT_REPO_CODE', scope: 'team', levels: PROJECT, valid: isRepoCodes, invalid: 'is not code=owner/name pairs separated by single spaces (a code: a lowercase letter, then letters and digits, at most 12; . for this repository), each code once', what: "the repositories' codes a decision anchor (<code>#N) may carry, code=owner/name pairs separated by spaces, . for this repository (RT_REPO_OWNER/RT_REPO_NAME), its own first", readers: [...PRODUCT, 'rational-trains/quality/pr-size.mjs'] },
    // Product facts: optional, UNSET IS TODAY'S BEHAVIOUR (the old path); `none` is a value, not an unset key.
    { key: 'productAdapter', variable: 'RT_PRODUCT_ADAPTER', scope: 'team', levels: PROJECT, valid: (v) => v === NONE || v === 'js' || (v.endsWith('.json') && plainPath(v)), invalid: 'is not none, js, nor the path of an adapter declaration ending in .json', productFact: true, what: "the product adapter (#1935): js, the factory's reference (pnpm, npm and yarn by their lockfiles), or the path of a declaration of lib/seams/adapter.schema.json, the product's lockfiles and how its manager installs, runs a package script and runs a binary; none: no adapter, nothing JavaScript assumed; unset: js where the root holds one of its lockfiles, else none", readers: [...PRODUCT, 'rational-trains/lib/seams/product-adapter.mjs', 'rational-trains/ci/runner-tag.mjs', 'rational-trains/ci/static/osv.mjs', 'rational-trains/train/deployment.mjs', 'rational-trains/train/setup/steps/40-product.mjs', 'rational-trains/ci/run-tests.sh', 'rational-trains/ci/local-run.sh'] }, { key: 'installFilters', variable: 'RT_INSTALL_FILTERS', scope: 'team', levels: PROJECT, ...INSTALL_FILTERS, productFact: true, what: "the workspace packages the cloud runner's image installs, as the selectors of a manager whose adapter takes filters (pnpm's --filter), separated by spaces; for a manager that takes none (npm), none or unset: the whole package; with an install command that is a pnpm install, its selectors, none unless named (#457)", readers: [...PRODUCT, 'rational-trains/ci/runner-tag.mjs'] },
    { key: 'installCommand', variable: 'RT_INSTALL_COMMAND', scope: 'team', levels: PROJECT, valid: (v) => v.length <= 300 && !/[\r\n\0~]/.test(v), invalid: 'is not one line of at most 300 characters without ~', productFact: true, what: "the command that installs the product's dependencies in a fresh worktree, set by the agent on the product's side, or none: it installs nothing, and no lockfile is asked for; unset: by the root's lockfile, the one the product adapter installs by (RT_PRODUCT_ADAPTER). A command is the runner image's profile (#457): run in the image over RT_INSTALL_INPUTS, and in a host run's scratch tree", readers: [...PRODUCT, 'rational-trains/ci/runner-tag.mjs', 'rational-trains/train/brief-check.mjs', 'rational-trains/ci/run-tests.sh', 'rational-trains/ci/local-run.sh'] }, { key: 'runnerDockerfile', variable: 'RT_RUNNER_DOCKERFILE', scope: 'team', levels: PROJECT, ...PLAIN_PATH, productFact: true, what: "the image profile's Dockerfile (#457), the product's environment: Node of the system's version, git, bash and its own tools; the factory adds the install inputs and RT_INSTALL_COMMAND after it. Unset: the system's image", readers: [...PRODUCT, 'rational-trains/ci/runner-tag.mjs'] }, { key: 'installInputs', variable: 'RT_INSTALL_INPUTS', scope: 'team', levels: PROJECT, valid: (v) => v !== NONE && pathsOrNone(v), invalid: 'is not plain paths inside the repository separated by single spaces', productFact: true, what: "the files RT_INSTALL_COMMAND reads (pyproject.toml uv.lock), separated by spaces: copied into the runner's image before its install, their content its cache identity (#457)", readers: [...PRODUCT, 'rational-trains/ci/runner-tag.mjs'] },
    { key: 'prepareCommand', variable: 'RT_PREPARE_COMMAND', scope: 'team', levels: PROJECT, ...COMMAND_OR_NONE, productFact: true, what: "the prepare seam's command (#456): run at the root of a lane's fresh worktree after the install, and of a local run's scratch tree before its tests (uv sync, make deps), or none; unset: nothing more than the install", readers: [...PRODUCT, 'rational-trains/train/brief-check.mjs', 'rational-trains/ci/local-run.sh'] }, { key: 'prepareOutputs', variable: 'RT_PREPARE_OUTPUTS', scope: 'team', levels: PROJECT, ...PATHS_OR_NONE, productFact: true, what: "the folders RT_PREPARE_COMMAND makes, separated by spaces (.venv), or none: a local run fails when one is not made", readers: [...PRODUCT, 'rational-trains/ci/local-run.sh'] }, { key: 'sweepBuild', variable: 'RT_SWEEP_BUILD', scope: 'team', levels: PROJECT, valid: (v) => v === NONE || (/^\S+ \S/.test(v) && plainPath(v.split(' ')[0]) && v.length <= 400 && !/[\r\n\0~]/.test(v)), invalid: 'is not none, nor the folder the build writes, a space and the command (one line, at most 400 characters, without ~)', productFact: true, what: "the layout sweep's build (#1937): the folder under RT_APP_DIR the build writes, a space and the command the shell runs in RT_APP_DIR (dist npm run build:site); none: nothing to build, the sweep takes --url; unset: the product adapter's run of the build script, its folder build", readers: [...PRODUCT, 'rational-trains/ci/sweep-build.mjs', 'rational-trains/ci/cloud-sweep.sh', 'rational-trains/ci/cloud-e2e.sh'] },
    { key: 'testCommand', variable: 'RT_TEST_COMMAND', scope: 'team', levels: PROJECT, ...TEST_COMMAND, productFact: true, what: "the product's main suite: the package.json script in RT_APP_DIR the cloud run runs, or cmd:<command>, run by the shell in RT_APP_DIR with no package manager and no argument added, its exit the verdict, the scope handed in as RT_SCOPE (full or affected) and RT_CHANGED_FILE (the file of the paths it reaches, one a line) (#458)", readers: [...PRODUCT, ...TEST_RUN] },
    { key: 'testReport', variable: 'RT_TEST_REPORT', scope: 'team', levels: PROJECT, valid: /^(?:vitest-json|none|junit-xml:(?:pytest|gradle|jest-junit):(?!\/)[^:\s]+(?::(?!\/)[^:\s]+)?)$/, invalid: 'is not a report the runner reads (vitest-json, none, junit-xml:<pytest|gradle|jest-junit>:<path or glob>[:<inventory>])', productFact: true, what: "how the main suite's result is read: vitest-json; junit-xml:<dialect>:<path or glob>[:<inventory>], the JUnit XML files the command wrote in RT_APP_DIR, read as pytest, gradle or jest-junit names a case's file and retries, the inventory a file of <path>::<id> lines for a case that names no file (#459); or none (a product with no suite: \"no tests ran\", never a crash)", readers: [...PRODUCT, ...TEST_RUN] },
    { key: 'testLanes', variable: 'RT_TEST_LANES', scope: 'team', levels: PROJECT, ...TEST_LANES, productFact: true, what: "the product's extra test lanes, run beside the system's own: a JSON file of {name, command, report?} lanes (tests.schema.json's lanes), each command run by the shell at the root (#458); or name=script pairs separated by spaces, read until 0.7.32", readers: [...PRODUCT, ...TEST_RUN] }, { key: 'testSource', variable: 'RT_TEST_SOURCE', scope: 'team', levels: PROJECT, valid: (v) => v === 'cloud' || (v.startsWith('ci:') && v.endsWith('.json') && plainPath(v.slice(3))), invalid: 'is not cloud, nor ci: and a plain path ending in .json', what: "where a car's test evidence comes from: cloud, the cloud run (cloud-test.sh); or ci:<file>.json, the product's own CI read as one commit's statuses, the file tests.schema.json's ci table: the checks that must pass, how long they are waited for (#1193); unset: the cloud run", readers: ['rational-trains/ci/ci-status.mjs', 'rational-trains/train/queue-ci.mjs', 'rational-trains/ci/car-evidence.mjs', 'rational-trains/train/brief-check.mjs', 'rational-trains/cloud-reviewer/car-report.mjs'] }, ...[['lint', 'RT_LINT', 'the lint check'], ['formatCheck', 'RT_FORMAT_CHECK', 'the format check'], ['formatFix', 'RT_FORMAT_FIX', "the format check's remedy, printed as written when it fails"], ['typecheck', 'RT_TYPECHECK', 'the type check']].map(([key, variable, what]) => ({ key, variable, scope: 'team', levels: PROJECT, valid: (/** @type {string} */ v) => v === NONE || (key !== 'formatFix' && v.endsWith('.json') && plainPath(v)) || TEST_COMMAND.valid(v), invalid: `is not a package.json script's name, cmd: and a command of one line, at most 400 characters, without ~${key === 'formatFix' ? '' : ', a declaration file (a plain path ending in .json)'}, nor none`, productFact: true, what: `${what} (#460): a package.json script's name (lint and typecheck in RT_APP_DIR, the format check at the root), cmd:<command> run by the shell there${key === 'formatFix' ? '' : ", its exit the verdict, a JSON file of checks.schema.json's declaration (its command, fix, files and count pattern)"}, or none (absent: neither pass nor fail); unset: the lint, format:check and typecheck scripts, the remedy \`pnpm run format\`, as before`, readers: [...PRODUCT, 'rational-trains/lib/seams/checks.mjs', ...TEST_RUN] })), { key: 'testOne', variable: 'RT_TEST_ONE', scope: 'team', levels: PROJECT, valid: (v) => v === NONE || (v.length <= 400 && ['{file}', '{report}'].every((p) => v.split(p).length === 2) && words(v, /^(?:[\w./@=:+,-]|\{file\}|\{report\}){1,200}$/, 33) && ['node-tap', 'vitest-json', 'junit-xml'].includes(v.split(' ')[0]) && !/^[-{]/.test(v.split(' ')[1])), invalid: 'is not none, nor the report it writes (node-tap, vitest-json, junit-xml), a space and a command of plain words separated by single spaces that names {file} and {report} once each', what: "the product's command for one test file (#1740): the report it writes, then the command, run with no shell in RT_APP_DIR with {file} the file's absolute path and {report} the file it writes that report to; a locked test must fail there in a test case that ran, never by a file that did not load (train/one-test-run.mjs); none or unset: no locked test is run", readers: ['rational-trains/train/one-test-run.mjs'] },
    { key: 'versionFile', variable: 'RT_VERSION_FILE', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, productFact: true, what: 'the file that carries the version, or none', readers: PRODUCT },
    { key: 'versionManifest', variable: 'RT_VERSION_MANIFEST', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, productFact: true, what: "a manifest that carries the version's three-part translation, or none", readers: PRODUCT },
    { key: 'notesChangelog', variable: 'RT_NOTES_CHANGELOG', scope: 'team', levels: PROJECT, ...PLAIN_PATH, productFact: true, what: "the developers' release notes", readers: PRODUCT },
    { key: 'notesClient', variable: 'RT_NOTES_CLIENT', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, productFact: true, what: "the client's release notes, or none", readers: PRODUCT },
    { key: 'notesGenerate', variable: 'RT_NOTES_GENERATE', scope: 'team', levels: PROJECT, ...COMMAND_OR_NONE, productFact: true, what: 'the command that regenerates a notes artefact after a release, or none', readers: PRODUCT }, { key: 'releaseRecord', variable: 'RT_RELEASE_RECORD', scope: 'team', levels: PROJECT, ...COMMAND_OR_NONE, productFact: true, what: "the product's record of the head a train's release releases (#2116): a command the shell runs at the root of the train branch's worktree before the release writes anything, given the head and the paths the release writes after it, and no secret, its files committed in the release commit; unset or none: no record", readers: [...PRODUCT, 'rational-trains/train/train-release.mjs'] },
    { key: 'notesGenerated', variable: 'RT_NOTES_GENERATED', scope: 'team', levels: PROJECT, ...PLAIN_PATH, productFact: true, what: 'the file RT_NOTES_GENERATE writes', readers: PRODUCT },
    { key: 'copyUpdateRelease', variable: 'RT_COPY_UPDATE_RELEASE', scope: 'team', levels: PROJECT, valid: /^(?:version|none)$/, invalid: 'is not version or none', what: "whether an update of the system's copy is a release of the product: version (unset: the next manual version and both notes), or none (no version and no notes; the queue merges it into main only when every path it changes is the copy's, #599)", readers: ['rational-trains/train/copy-update.mjs', 'rational-trains/train/update-release.mjs', 'rational-trains/train/release-queue.mjs'] },
    { key: 'releaseTextCheck', variable: 'RT_RELEASE_TEXT_CHECK', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, productFact: true, what: 'a module whose check(text) returns the release words the product forbids, or none', readers: PRODUCT },
    { key: 'analyticsSource', variable: 'RT_ANALYTICS_SOURCE', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, productFact: true, what: 'the source folder the tile check reads analytics events from, or none', readers: PRODUCT },
    { key: 'migrationsDir', variable: 'RT_MIGRATIONS_DIR', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, productFact: true, what: "the database's migrations folder (one <14-digit version>_<name>.sql each) the ledger, the board and the hours estimate read, or none", readers: [...PRODUCT, ...DATABASE_READERS] }, { key: 'tripwirePaths', variable: 'RT_TRIPWIRE_PATHS', scope: 'team', levels: PROJECT, valid: (v) => v === NONE || testGlobList(v) != null, invalid: 'is not globs separated by single spaces, each once (a path from the root; * and ? in a part, ** a part of its own), nor none', what: "the product's own paths whose change in a car the release queue's tripwire holds for the owner (#1980), globs separated by single spaces, beside the system's own (the workflows, RT_MIGRATIONS_DIR, the merge and review policy files); none or unset: the system's alone", readers: ['rational-trains/train/tripwire.mjs'] }, { key: 'autopilot', variable: 'RT_AUTOPILOT', scope: 'team', levels: Object.freeze(['project', 'system']), noOverride: true, valid: /^(?:soft|full)$/, invalid: 'is not soft or full', what: `how far a train runs on its own (#2193), a team's key: its product file's or the system's default, never the environment's nor a local file's. soft: the release queue's tripwire holds a car its diff trips (a workflow, a migration, the merge and review policy, RT_TRIPWIRE_PATHS, an added skip) for the owner unless the go carried its **Tripwire:** expected line, and any move of the plan after the go asks a fresh go. full: the tripwire journals such a trip as done and holds only a security change (${PRODUCT_FILE} dropping a gate from RT_GATES, or setting it where it was unset, or changing RT_OWNERS, RT_AUTOPILOT, RT_AUTOPILOT_DECIDED, RT_TRIPWIRE_PATHS, RT_CHECK_DECISIONS or the file that one names, and the system's defaults changing RT_AUTOPILOT; a workflow that widens its permissions, loses or narrows its trigger, removes a job or a step, or weakens a check with continue-on-error or if: false), and a move of the plan after the go asks a fresh go only when it is wholesale: the lanes or a train's model changed, a value that could not be read, or more cars added and moved out since the go than half of those it approved; a car's touches, depends and settings lines, and cars added or moved out within that half, are routine and pass. The tripwire reads it at the car's base, so no car changes its own; unset: the system's full (#2373), and RT_AUTOPILOT=soft in the product file keeps every trip held; soft where it cannot be read. The owner's choice of it is recorded in RT_AUTOPILOT_DECIDED (#2599)`, readers: ['rational-trains/train/tripwire.mjs', 'rational-trains/train/plan-digest.mjs', 'rational-trains/train/manual-step.mjs', 'rational-trains/train/dispatch.mjs', 'rational-trains/train/brief-check.mjs', 'rational-trains/train/autopilot.mjs'] }, { key: 'autopilotDecided', variable: 'RT_AUTOPILOT_DECIDED', scope: 'team', levels: PROJECT, noOverride: true, valid: (v) => /^(?:soft|full) /.test(v) && isDay(v.slice(5)), invalid: 'is not soft or full, one space and a day (full 2026-12-08)', what: "the owner's recorded choice of RT_AUTOPILOT (#2599): the mode they chose, a space and the day. Only setup's question or the owner writes it, never an agent on its own: a car that changes it is a security change the release queue holds for the owner. It counts only while it names the mode in effect: with none, or one that names another mode, setup asks, and the deployment check, an update's summary and the make-up lint say so", readers: ['rational-trains/train/autopilot.mjs', 'rational-trains/train/setup/steps/40-product.mjs'] },
    { key: 'functionsDir', variable: 'RT_FUNCTIONS_DIR', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, productFact: true, what: "the database's Supabase functions folder (one folder each) the board's deploy step reads, or none", readers: [...PRODUCT, 'rational-trains/quality/project-fields.mjs'] },
    { key: 'importRoots', variable: 'RT_IMPORT_ROOTS', scope: 'team', levels: PROJECT, ...PATHS_OR_NONE, productFact: true, what: "the folders of code the lockfile does not cover (Edge or Pages Functions), whose npm:, jsr: and esm.sh imports the OSV check reads, separated by spaces, or none", readers: [...PRODUCT, 'rational-trains/ci/static/osv.mjs'] },
    { key: 'analyticsLanding', variable: 'RT_ANALYTICS_LANDING', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, productFact: true, what: "a second source folder the tile check reads .capture() calls from (a landing page's), or none", readers: [...PRODUCT, 'rational-trains/quality/tile-check.mjs'] },
    { key: 'analyticsElsewhere', variable: 'RT_ANALYTICS_ELSEWHERE', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, productFact: true, what: 'a JSON file of the events sent from code the tile check does not read, {"<event>": "<what sends it>"}, or none', readers: [...PRODUCT, 'rational-trains/quality/tile-check.mjs'] },
    { key: 'reportProductFolders', variable: 'RT_REPORT_PRODUCT_FOLDERS', scope: 'team', levels: PROJECT, ...PATHS_OR_NONE, productFact: true, what: "the product's folders inside tools/ or ci/, which the weekly report's lines by area count as the product's, separated by spaces, or none", readers: [...PRODUCT, 'rational-trains/lib/config.mjs'] }, { key: 'reportQueries', variable: 'RT_REPORT_QUERIES', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, what: "the product's own queries for the weekly report, a file in report/queries.sql's form (numbered, each under its -- heading, the journal's names as placeholders) that its collection runs after the system's (#1973), or none; unset: the system's alone", readers: ['rational-trains/report/collect.mjs'] },
    { key: 'productionUrl', variable: 'RT_PRODUCTION_URL', scope: 'team', levels: PROJECT, ...PRODUCTION_URL, productFact: true, what: "the product's production and what proves a release is served there: an https origin ending in / (no path), a space, and bundle (the page's main bundle carries the version as the build stamps it) or page (the page itself carries it), or none; a car's preview is held to the same proof", readers: [...PRODUCT, 'rational-trains/quality/prod-verify.mjs', 'rational-trains/train/preview-verify.mjs'] },
    { key: 'previewProject', variable: 'RT_PREVIEW_PROJECT', scope: 'team', levels: PROJECT, ...PAGES_PROJECT, productFact: true, what: "the product's Cloudflare Pages project: its branch previews end a car, its builds of a release are read while production is waited for, and its live is the product's own; or none", readers: [...PRODUCT, 'rational-trains/train/preview-verify.mjs', 'rational-trains/quality/prod-verify.mjs'] },
    { key: 'productLabel', variable: 'RT_PRODUCT_LABEL', scope: 'team', levels: PROJECT, valid: isProductLabel, invalid: "is not a label's name (letters, digits, ., _ and -, from a letter or a digit, at most 50), or is the system's own rational-trains, none, or a label that steers trains (P1, P2, P3, blocks-trains, quality-history, ops)", productFact: true, what: "the product's side label: its train, close-out and known-issues issues, its cars and the Quality history carry it; read under every RT_PRODUCT_FACTS (#796); unset: the core's fallback, the first deployment's label, which the deployment check warns of with the line to add until 0.8.0 removes it (bootstrap writes a new installation's repository name; an update from before 0.7.21 writes the label it read)", readers: [...PRODUCT, 'rational-trains/lib/boundary.mjs', 'rational-trains/train/deployment.mjs', 'rational-trains/train/setup/bootstrap.mjs', 'rational-trains/lib/update-migrations.mjs'] },
    { key: 'appEnvSecret', variable: 'RT_APP_ENV_SECRET', scope: 'team', levels: PROJECT, valid: (/** @type {string} */ v) => /^[A-Za-z0-9_-]{1,255}$/.test(v), invalid: "is not a Secret Manager secret's name (letters, digits, _ and -), nor none", productFact: true, what: "the Secret Manager secret the cloud builds write into the app's .env, or none (no .env); unset: the first deployment's ci-app-env, a named deployment's none", readers: [...PRODUCT, 'rational-trains/ci/cloud-test.sh', 'rational-trains/ci/cloud-sweep.sh', 'rational-trains/ci/cloud-e2e.sh', 'rational-trains/ci/coverage-daily.sh'] },
    { key: 'gates', variable: 'RT_GATES', scope: 'team', levels: PROJECT, valid: isGates, invalid: `is not names separated by single spaces, each once (the gates ${GATE_NAMES.gates.join(', ')}; the static tools ${[...GATE_NAMES.tools, ...GATE_NAMES.system].join(', ')}, and the product's own in RT_STATIC_ADAPTERS), nor none`, productFact: true, what: "the gates a product's cloud run enforces and the static tools it runs, by name (#73): tests, lint, format, typecheck, typing and lanes (the product's RT_TEST_LANES), and each static tool, the product's own in RT_STATIC_ADAPTERS among them (a name no adapter has fails the static analysis, #461); a gate left out still runs and fails nothing, a tool left out does not run, and a named tool keeps its baseline's mode; none: no gate of the product's; unset: every gate and tool, as before; the system's own checks (its lanes, the system smoke, the copy's integrity) hold under any value; services, retired (#493), is accepted with a note and enforces nothing", readers: [...PRODUCT, 'rational-trains/ci/static/run.mjs', 'rational-trains/ci/static/ratchet.mjs', 'rational-trains/ci/static/local.mjs', 'rational-trains/ci/report.mjs', 'rational-trains/ci/cloud-test.sh', 'rational-trains/ci/run-tests.sh', 'rational-trains/train/setup/steps/40-product.mjs'] },
    { key: 'analysisClasses', variable: 'RT_ANALYSIS_CLASSES', scope: 'team', levels: PROJECT, valid: (v) => v === NONE || (v.endsWith('.json') && plainPath(v)), invalid: 'is not none, nor a plain path inside the repository ending in .json', productFact: true, what: "the operator's record of the analysis classes (#2589): a JSON file, per class { \"inapplicable\": \"<reason>\" }, which alone makes a class inapplicable, or { \"required\": true }, whose missing reading RT_STATIC_MISSING judges in a car's run and which fails a release, with or without the owner's \"policy\" for it (#2603): report, recommend, ratchet, gate (held at its \"limit\", a number for every figure of the class or one per figure) or off; a class with none is judged by its tool's baseline mode, and a car that lowers one needs the CEO's approval; unset or none: no class has any", readers: [...PRODUCT, 'rational-trains/ci/static/ratchet.mjs', 'rational-trains/ci/static/raises.mjs', 'rational-trains/ci/static/run.mjs', 'rational-trains/ci/static/class-files.mjs', 'rational-trains/train/queue-crap.mjs'] }, { key: 'checkDecisions', variable: 'RT_CHECK_DECISIONS', scope: 'team', levels: PROJECT, noOverride: true, valid: (v) => v === NONE || (v.endsWith('.json') && plainPath(v)), invalid: 'is not none, nor a plain path inside the repository ending in .json', what: "the owner's decisions to leave a check off (#2602): a JSON list, each entry { checks, reason, decided, until, approved, stack }, which node rational-trains/lib/seams/check-decisions.mjs --draft <check> prints. A train starts with a check off only while an entry covers it: until its review date, on the stack it was made on, and where approved links the comment in which one of RT_OWNERS names the checks, the reason and the date. A car that changes this key or the file it names is a security change the release queue holds for the owner; unset or none: no decision", readers: ['rational-trains/lib/seams/check-decisions.mjs', 'rational-trains/train/tripwire-scope.mjs', 'rational-trains/train/tripwire.mjs'] },
    { key: 'staticSource', variable: 'RT_STATIC_SOURCE', scope: 'team', levels: PROJECT, valid: isStaticSource, invalid: "is not plain paths separated by single spaces, at most 16, each inside the app, or inside the repository after :/", productFact: true, what: "the folders ESLint, knip and dependency-cruiser read, separated by single spaces (#879): a plain path is under RT_APP_DIR, one that opens with :/ is from the repository's root (:/packages/domain/src, a sibling of the app, #2452); unset: src", readers: [...PRODUCT, 'rational-trains/ci/static/eslint.mjs', 'rational-trains/ci/static/knip.mjs', 'rational-trains/ci/static/depcruise.mjs'] },
    { key: 'staticExtensions', variable: 'RT_STATIC_EXTENSIONS', scope: 'team', levels: PROJECT, valid: isExtensions, invalid: 'is not file extensions (.js) separated by commas, each once, at most 16', productFact: true, what: "the file extensions ESLint and knip's count of source files read in RT_STATIC_SOURCE's folders, separated by commas (#879); unset: ESLint .js,.jsx, knip .js,.jsx,.ts,.tsx; dependency-cruiser takes the folders whole either way, its config's exclude narrowing them", readers: [...PRODUCT, 'rational-trains/ci/static/eslint.mjs', 'rational-trains/ci/static/knip.mjs'] },
    { key: 'eslintConfig', variable: 'RT_ESLINT_CONFIG', scope: 'team', levels: PROJECT, ...PLAIN_PATH, productFact: true, what: "the ESLint config file under RT_APP_DIR the eslint tool reads, both its passes (#880); unset: ESLint's own lookup, the app's eslint.config.*", readers: [...PRODUCT, 'rational-trains/ci/static/eslint.mjs'] },
    { key: 'railgunBaselineRepo', variable: 'RT_RAILGUN_BASELINE_REPO', scope: 'team', levels: PROJECT, valid: /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/, invalid: 'is not owner/name', what: "the repository, owner/name, that check-views' #1085 hand baseline was measured on (#874): the baseline reads that repository's rows only, whichever deployment runs the check; unset: the baseline is not applicable here", readers: ['rational-trains/quality/railgun-check.mjs'] },
    { key: 'carTokenFile', variable: 'RT_CAR_TOKEN_FILE', scope: 'machine', levels: LOCAL, ...HOME_PATH, productFact: true, what: "the file holding a car's own limited identity on the code host (#1463); unset: the car's token comes from the factory's own account where it has one (#2964), else off", readers: PRODUCT },
    // off: every product fact reads as unset, and RT_HOT_FILES and RT_STATIC_BASELINES as their old places.
    { key: 'productFacts', variable: 'RT_PRODUCT_FACTS', scope: 'machine', levels: LOCAL, valid: /^(?:on|off)$/, invalid: 'is not on or off', what: "the product's facts, on (unset: on) or off: off, every reader takes its old path, whatever rational-trains.product.conf says (#1545), but the product's label (RT_PRODUCT_LABEL), read either way (#796)", readers: ['rational-trains/lib/product.mjs', 'rational-trains/ci/cloud-test.sh', 'rational-trains/ci/report.mjs'] },
    // The Gemini job's image takes these from its environment, which deploy.sh fills (env-names.mjs IMAGE_VARIABLES).
    { key: 'reviewModel', variable: 'REVIEW_MODEL', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: /^\S{1,100}$/, what: "the cloud Gemini reviewer's model (deploy.sh keeps the job's own unless told, and refuses one with no price or no HIGH thinking)", readers: [...REVIEWER('deploy.sh', 'review.mjs', 'gemini-direct.mjs')] },
    { key: 'reviewTimeoutSeconds', variable: 'REVIEW_TIMEOUT_SECONDS', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(60, 1740), what: "the cloud Gemini review's budget in seconds, inside the job task's 30 minutes", readers: [...REVIEWER('deploy.sh', 'entrypoint.sh')] },
    { key: 'geminiCliLine', variable: 'RT_GEMINI_CLI_LINE', scope: 'team', levels: SYSTEM, valid: /^\d{1,3}\.\d{1,3}$/, invalid: 'is not a release line (major.minor)', what: 'the Gemini CLI release line whose read-only tool allowlist was verified live (#464)', readers: [...REVIEWER('review.mjs')] },
    { key: 'geminiTimeoutSeconds', variable: 'RT_GEMINI_TIMEOUT_SECONDS', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(60, 7200), what: "a Gemini review's whole budget in seconds when its caller names none (review.mjs --timeout, the toolless harness)", readers: [...REVIEWER('lib/direct.mjs', 'review.mjs')] },
    { key: 'toollessMaxPromptTokens', variable: 'RT_TOOLLESS_MAX_PROMPT_TOKENS', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(1000, 1_000_000), what: 'the most one toolless Gemini request may carry, in estimated tokens (#847, #1023)', readers: [...REVIEWER('lib/direct.mjs')] },
    { key: 'agyBin', variable: 'RT_AGY_BIN', scope: 'machine', levels: LOCAL, valid: (v) => v.startsWith('/') && plainPath(v.slice(1)), invalid: 'is not an absolute plain path', what: "the pinned Antigravity CLI (agy) a Gemini review runs in its own mount namespace, root-owned and read-only so that its self-update cannot replace it; unset: no Gemini review on this machine (#2095)", readers: [...REVIEWER('lib/agy.mjs')] },
    { key: 'agyVersion', variable: 'RT_AGY_VERSION', scope: 'team', levels: SYSTEM, valid: SEMVER, invalid: 'is not a version (x.y.z)', what: 'the agy version whose read-only test passed: a binary that prints another runs no review (#2095)', readers: [...REVIEWER('lib/agy.mjs')] },
    { key: 'agyModel', variable: 'RT_AGY_MODEL', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...VERTEX_MODEL, what: "the Gemini review's model in agy (#2095)", readers: [...REVIEWER('lib/agy.mjs')] },
    { key: 'agyEffort', variable: 'RT_AGY_EFFORT', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: /^(?:low|medium|high|xhigh)$/, invalid: 'is not low, medium, high or xhigh', what: "the Gemini review's effort in agy (#2095)", readers: [...REVIEWER('lib/agy.mjs')] },
    { key: 'sonnetModel', variable: 'RT_SONNET_MODEL', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: /^[a-z0-9][a-z0-9.-]{0,79}$/, what: "the per-car Sonnet review's model", readers: [...REVIEWER('claude-pr.mjs')] },
    { key: 'sonnetEffort', variable: 'RT_SONNET_EFFORT', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...EFFORT_OF, what: "the per-car Sonnet review's effort when the car's issue has no **Review effort:** line (#185)", readers: ['rational-trains/train/settings.mjs', ...REVIEWER('claude-pr.mjs')] },
    { key: 'sonnetTimeoutSeconds', variable: 'RT_SONNET_TIMEOUT_SECONDS', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(60, 7200), what: "the per-car Sonnet review's timeout in seconds", readers: [...REVIEWER('claude-pr.mjs')] },
    { key: 'reviewMinReadPercent', variable: 'RT_REVIEW_MIN_READ_PERCENT', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...wholeBetween(1, 100), what: "the share of a car's changed files, in percent, under which its gating review is run once more as a cross-check before its round counts, on a car of RT_REVIEW_READ_GATE_FILES or more (#1136, #1544)", readers: [...REVIEWER('lib/read-gate.mjs', 'car-report.mjs', 'claude-pr.mjs', 'lib/pr-checkout.mjs'), 'rational-trains/train/queue-reviews.mjs'] },
    { key: 'reviewReadGateFiles', variable: 'RT_REVIEW_READ_GATE_FILES', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...wholeBetween(1, 10_000), what: "the changed files from which RT_REVIEW_MIN_READ_PERCENT applies (#1136); on a smaller car any read counts", readers: [...REVIEWER('lib/read-gate.mjs', 'car-report.mjs', 'claude-pr.mjs', 'lib/pr-checkout.mjs'), 'rational-trains/train/queue-reviews.mjs'] },
    { key: 'deepseekModel', variable: 'RT_DEEPSEEK_MODEL', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: /^claude-[a-z0-9.-]{1,72}$/, invalid: "is not a Claude name DeepSeek's endpoint maps", what: "the Claude name a DeepSeek review sends (DeepSeek's endpoint serves claude-opus-* as deepseek-v4-pro)", readers: [...REVIEWER('claude-pr.mjs')] },
    { key: 'deepseekTimeoutSeconds', variable: 'RT_DEEPSEEK_TIMEOUT_SECONDS', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(60, 14_400), what: "a DeepSeek review's timeout in seconds (#1020)", readers: [...REVIEWER('claude-pr.mjs')] },
    { key: 'deepseekEffort', variable: 'RT_DEEPSEEK_EFFORT', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: /^(?:low|medium|high|xhigh|max)$/, what: "a DeepSeek review's effort when its caller names none", readers: [...REVIEWER('lib/deepseek.mjs', 'claude-pr.mjs', 'deepseek-train.mjs')] },
    { key: 'deepseekKeyFile', variable: 'RT_DEEPSEEK_KEY_FILE', scope: 'machine', levels: LOCAL_SYSTEM, ...HOME_PATH, what: "the file holding DeepSeek's key (DEEPSEEK_API_KEY, mode 600, written by deepseek-login)", readers: [...REVIEWER('lib/deepseek.mjs')] },
    { key: 'deepseekRatesFile', variable: 'RT_DEEPSEEK_RATES_FILE', scope: 'machine', levels: LOCAL_SYSTEM, ...HOME_PATH, what: "the file of DeepSeek's prices and peak hours", readers: [...REVIEWER('lib/deepseek.mjs')] },
    { key: 'kimiModel', variable: 'RT_KIMI_MODEL', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: /^[a-z0-9][a-z0-9.-]{0,79}$/, what: "the model a Kimi review asks Moonshot's endpoint for, set on every Claude Code model tier (#1708)", readers: [...REVIEWER('claude-pr.mjs')] },
    { key: 'kimiTimeoutSeconds', variable: 'RT_KIMI_TIMEOUT_SECONDS', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(60, 7200), what: "a Kimi review's timeout in seconds, its guard against a runaway bill (#1708)", readers: [...REVIEWER('claude-pr.mjs')] },
    { key: 'kimiEffort', variable: 'RT_KIMI_EFFORT', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: /^(?:low|medium|high|xhigh|max)$/, what: "a Kimi review's effort when its caller names none (#1708)", readers: [...REVIEWER('lib/deepseek.mjs', 'claude-pr.mjs')] },
    { key: 'kimiKeyFile', variable: 'RT_KIMI_KEY_FILE', scope: 'machine', levels: LOCAL_SYSTEM, ...HOME_PATH, what: "the file holding Moonshot's key for Kimi (KIMI_API_KEY, mode 600, written by kimi-login)", readers: [...REVIEWER('lib/deepseek.mjs')] },
    { key: 'kimiRatesFile', variable: 'RT_KIMI_RATES_FILE', scope: 'machine', levels: LOCAL_SYSTEM, ...HOME_PATH, what: "the file of Kimi's prices (#1708)", readers: [...REVIEWER('lib/deepseek.mjs')] },
    { key: 'claudeTrainModel', variable: 'RT_CLAUDE_TRAIN_MODEL', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...MODEL_OF, what: "the train-level Claude review's model, on the operator's own Claude login (#184)", readers: [...REVIEWER('claude-train.mjs')] },
    { key: 'claudeTrainEffort', variable: 'RT_CLAUDE_TRAIN_EFFORT', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...EFFORT_OF, what: "the train-level Claude review's effort when its caller names none (#184)", readers: [...REVIEWER('claude-train.mjs')] },
    { key: 'claudeTrainTimeoutSeconds', variable: 'RT_CLAUDE_TRAIN_TIMEOUT_SECONDS', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...wholeBetween(60, 14_400), what: "a train-level Claude review's timeout in seconds, per PR (#184)", readers: [...REVIEWER('claude-train.mjs')] },
    { key: 'carReviewers', variable: 'RT_CAR_REVIEWERS', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), valid: (v) => carReviewerList(v) != null, invalid: `is not a list of the reviewers' keys (${CAR_REVIEWER_KEYS.join(', ')}), separated by commas, each once, naming ${CAR_GATING_REVIEWER}`, what: "the reviewers a car's round 1 starts unless its own **Reviewers:** line says otherwise (#1707); sonnet always, its review gates the merge", readers: ['rational-trains/lib/reviewers.mjs', 'rational-trains/train/settings.mjs', 'rational-trains/train/gate.sh', ...REVIEWER('car-report.mjs'), 'rational-trains/skills/train-review/SKILL.md'] }, { key: 'carFixPushesMax', variable: 'RT_CAR_FIX_PUSHES_MAX', scope: 'team', levels: Object.freeze(['project', 'system']), ...wholeBetween(1, 20), what: "the most pushes a car's branch takes after its last counted ladder round (#2157), counted from the forge's own record of each successful push: past it the heartbeat's car line reads ⛔ loop and the lane driver hands the car back blocked before another developer turn, never a round of its own; a count the records cannot give is unknown and stops nothing", readers: ['rational-trains/train/heartbeat.mjs', 'rational-trains/train/lane-exec.mjs'] }, { key: 'testSecondsBudget', variable: 'RT_TEST_SECONDS_BUDGET', scope: 'team', levels: Object.freeze(['project', 'system']), valid: (v) => v === NONE || /^[1-9][0-9]{0,8}$/.test(v), invalid: 'is not a whole number of seconds from 1, nor none', what: "the test time a train is shown against (#2855): the summed seconds of the deployment's own test files in a full run without coverage; over it the train's report has a ⚠️ line, and nothing is ever stopped or held by it; none: the report shows the growth alone", readers: ['rational-trains/quality/suite-time.mjs'] }, { key: 'skillDescriptionBytes', variable: 'RT_SKILL_DESCRIPTION_BYTES', scope: 'team', levels: SYSTEM, ...wholeBetween(100, 4000), what: "the most UTF-8 bytes of a skill's description, its pointer's `(pointer) ` label included (#2159): every session lists each skill's description at its start, so the skills' check refuses a source over it and a machine-wide pointer's description is cut to it", readers: ['rational-trains/lib/skills.mjs', 'rational-trains/lib/skill-pointers.mjs'] },
    { key: 'reviewFocus', variable: 'RT_REVIEW_FOCUS', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), valid: (v) => REVIEW_FOCUSES.includes(v), invalid: `is not a review focus: the allowed values are ${REVIEW_FOCUSES.join(', ')}`, what: "the focus every reviewer of lib/reviewers.mjs reviews under, its prompt chosen by it and carried in each round and car report (#1576); general is today's review", readers: ['rational-trains/lib/reviewers.mjs', ...REVIEWER('lib/prompt.mjs', 'car-report.mjs')] },
    { key: 'closeoutReviewers', variable: 'RT_CLOSEOUT_REVIEWERS', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), valid: (v) => closeoutReviewerList(v) != null, invalid: `is not a list of the close-out's reviewers: ${CLOSEOUT_REVIEWERS.join(', ')}, separated by commas, at least one, each once`, what: 'the reviewers that read the whole train at its close-out (#1705); one left out exits 0 and says it is off', readers: [...REVIEWER('lib/train-run.mjs', 'codex-train.mjs', 'deepseek-train.mjs', 'claude-train.mjs'), 'rational-trains/train/snapshot.mjs'] }, { key: 'testAuthors', variable: 'RT_TEST_AUTHORS', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), valid: (v) => closeoutReviewerList(v, ['codex', 'claude-other', 'claude-same']) != null, invalid: 'is not a list of the test authors: codex, claude-other, claude-same, separated by commas, at least one, each once', what: "who writes a bug-fix car's locked test, tried in this order until one answers (#1740): codex (Codex on the ChatGPT plan alone), claude-other (a fresh Claude session on a model that is not the developer's), claude-same (a fresh session of the developer's model); never the developer's own session", readers: ['rational-trains/lib/execution-identity.mjs'] }, { key: 'testAuthorModels', variable: 'RT_TEST_AUTHOR_MODELS', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: (v) => ((ids) => ids.every((id) => isModelName(id) && id.startsWith('claude-')) && new Set(ids).size === ids.length)(v.split(',').map((id) => id.trim())), invalid: "is not a list of Claude models' ids (claude-sonnet-5-6), separated by commas, at least one, each once", what: "the Claude models the test author claude-other may run on (#2596), in order: it takes the first that is not the developer's model; none other, and that author is skipped, saying so", readers: ['rational-trains/lib/execution-identity.mjs'] }, { key: 'testAuthorEffort', variable: 'RT_TEST_AUTHOR_EFFORT', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...EFFORT_OF, what: "the locked test's authors' effort, Codex's and Claude's (#2596); Codex takes no max, so at max its author is skipped, saying so, and the next one runs", readers: ['rational-trains/lib/execution-identity.mjs', 'rational-trains/train/locked-tests.mjs'] }, { key: 'testAuthorCodexModel', variable: 'RT_TEST_AUTHOR_CODEX_MODEL', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: (v) => isModelName(v) && !isClaudeName(v), invalid: "is not a model name Codex takes (a letter, then letters, digits and . : @ [ ] - _, no space; never a Claude name)", what: "the model the test author codex runs on, at a revision too (#2596); unset: the Codex driver's own, CODEX_MODEL", readers: ['rational-trains/lib/execution-identity.mjs', 'rational-trains/train/locked-tests.mjs'] },
    // Each call carries the text whole, so the text's cap bounds the bill.
    { key: 'codexPlanUsd', variable: 'RT_CODEX_PLAN_USD', scope: 'team', levels: LOCAL_PROJECT, valid: /^[1-9][0-9]{0,4}(?:\.[0-9]{1,2})?$/, invalid: 'is not a monthly price in dollars (100, or 19.99)', what: "the ChatGPT plan Codex runs on, its price a month in dollars (#292): the weekly report's Cash adds its price × 12 / 52 for each week the plan is active; unset: no plan, Codex on its key alone", readers: PLAN_SHARE },
    { key: 'codexPlanSince', variable: 'RT_CODEX_PLAN_SINCE', scope: 'team', levels: LOCAL_PROJECT, ...DAY, what: "the plan's first day (#292), never read from the journal's rows: RT_CODEX_PLAN_USD needs it", readers: PLAN_SHARE },
    { key: 'codexPlanUntil', variable: 'RT_CODEX_PLAN_UNTIL', scope: 'team', levels: LOCAL_PROJECT, ...DAY, what: "the plan's last day (#292); unset: still active", readers: PLAN_SHARE },
    { key: 'marketPanelModel', variable: 'RT_MARKET_PANEL_MODEL', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...VERTEX_MODEL, what: "the market panel's model for its personas and their answers (a Flash-class Gemini on Vertex)", readers: MARKET },
    { key: 'marketSynthesisModel', variable: 'RT_MARKET_SYNTHESIS_MODEL', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...VERTEX_MODEL, what: "the market panel's stronger model, which groups the answers (it never counts them: the script does)", readers: MARKET },
    { key: 'marketLocation', variable: 'RT_MARKET_LOCATION', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: /^[a-z0-9-]{1,40}$/, invalid: 'is not a Vertex location (global, or a region)', what: 'the Vertex location the market panel calls', readers: MARKET },
    { key: 'marketParallel', variable: 'RT_MARKET_PARALLEL', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(1, 50), what: "how many of the market panel's requests run at once", readers: MARKET },
    { key: 'marketTimeoutSeconds', variable: 'RT_MARKET_TIMEOUT_SECONDS', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(30, 3600), what: "one market panel request's budget in seconds, its retries included", readers: MARKET },
    { key: 'marketMaxTextChars', variable: 'RT_MARKET_MAX_TEXT_CHARS', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(100, 1_000_000), what: 'the longest text the market panel reads, in characters (every answer carries it whole)', readers: MARKET },
    { key: 'staticLimitMs', variable: 'RT_STATIC_LIMIT_MS', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(1000, 300_000), what: "a static analysis tool's time limit in milliseconds, at most 300000, unless its adapter sets its own, up to run.mjs's MAX_LIMIT_MS; the system's default grows on a machine of fewer cores than 32, as each adapter's own limit and the stage's do, and a value set at any other level is kept as set (#2220)", readers: ['rational-trains/ci/static/run.mjs'] },
    { key: 'staticMissing', variable: 'RT_STATIC_MISSING', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), valid: (v) => ['warn', 'fail'].includes(v), invalid: 'is not warn or fail', what: "what a car's run does with a static analysis tool that did not run: one its baseline turns on (report or enforce) on a machine without its command or folder (#745), and one it enforces that ran out of time or left no result (#2220). warn, the default, names it in the report and the wrapper's lines, the enforced one on the report's first line, and fails nothing; fail fails the run, and since #2220 an installation that set fail also fails a car's run on that timeout or missing result; a release whose baseline enforces the tool fails either way", readers: ['rational-trains/ci/static/ratchet.mjs'] },
    { key: 'region', variable: 'RT_GCP_REGION', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: GCP_REGION, invalid: 'is not a Google Cloud region (europe-west1, us-central1)', what: "the Google Cloud region of the builds, the Gemini and probe jobs, the runner's repository, the buckets and the schedules, rendered as {{region}} and handed to the test builds (#69); a change moves nothing already deployed, so the old region's jobs and schedules run on until deleted there", readers: ['rational-trains/lib/config.mjs', 'rational-trains/ci/cloud-test.sh', 'rational-trains/ci/cloud-e2e.sh', 'rational-trains/ci/cloud-sweep.sh', 'rational-trains/ci/coverage-daily.sh', 'rational-trains/ci/report.mjs', 'rational-trains/quality/testRuns.mjs', 'rational-trains/quality/backfill-test-runs.mjs', 'rational-trains/quality/write-sweep-run.mjs', 'rational-trains/quality/probe.sh', ...REVIEWER('cloud-run.mjs', 'deploy.sh'), 'rational-trains/train/deployment.mjs', 'rational-trains/train/setup/steps/30-deployment.mjs', 'rational-trains/train/setup/steps/50-cloud.mjs'] },
    { key: 'runnerRepository', variable: 'RT_RUNNER_REPOSITORY', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...ARTIFACT_REPOSITORY, what: `the Artifact Registry Docker repository in RT_GCP_REGION that holds the test runner's, the probe's and the Gemini reviewer's images, rendered as {{runner_repository}} (#609); a deployment with a Google Cloud project that updated from before 0.7.18 keeps its old name (OLD_CLOUD_NAMES.runnerRepository), which its update wrote into its product file, one with RT_GCP_PROJECT=none gets nothing written (#662)`, readers: ['rational-trains/lib/config.mjs', 'rational-trains/ci/cloud-test.sh', 'rational-trains/ci/cloud-e2e.sh', 'rational-trains/ci/cloud-sweep.sh', 'rational-trains/quality/probe.sh', ...REVIEWER('deploy.sh'), 'rational-trains/train/deployment.mjs', 'rational-trains/train/setup/steps/50-cloud.mjs'] }, { key: 'runnerRegistry', variable: 'RT_RUNNER_REGISTRY', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), valid: /^(?:none|[a-z0-9][a-z0-9.-]*(?::\d+)?(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)+)$/, invalid: 'is not an OCI repository, <registry>/<path> in lowercase, or none', what: "the OCI repository the test runner's image is published to by its tag, for linux/amd64 and linux/arm64 (#2231), <registry>/<path>: ensure_runner reads the tag there with oras and, where it is missing, builds and pushes it from this machine with docker buildx, by this machine's registry login; a Cloud Build run pulls it from there, so Cloud Build must be able to read it. none: Artifact Registry's, RT_RUNNER_REPOSITORY in RT_GCP_REGION, built by Cloud Build", readers: ['rational-trains/ci/lib.sh', 'rational-trains/ci/coverage-daily.sh'] },
    { key: 'probeJob', variable: 'RT_PROBE_JOB', scope: 'team', levels: LOCAL_PROJECT, ...CLOUD_JOB, what: `the availability probe's Cloud Run job and its Cloud Scheduler trigger (#609); unset: ${newCloudJob('<RT_DEPLOYMENT>', 'probeJob')}, ${newCloudJob(null, 'probeJob')} for the first deployment; a deployment with a Google Cloud project that updated from before 0.7.18 keeps its old name, written into its product file; a named deployment's is never the first deployment's`, readers: ['rational-trains/lib/config.mjs', 'rational-trains/quality/probe.sh'] },
    { key: 'coverageJob', variable: 'RT_COVERAGE_JOB', scope: 'team', levels: LOCAL_PROJECT, ...CLOUD_JOB, what: `the Cloud Scheduler job of main's nightly coverage build (#609); unset: ${newCloudJob('<RT_DEPLOYMENT>', 'coverageJob')}, ${newCloudJob(null, 'coverageJob')} for the first deployment; kept and refused as RT_PROBE_JOB is`, readers: ['rational-trains/lib/config.mjs', 'rational-trains/ci/coverage-daily.sh'] },
    { key: 'trainJob', variable: 'RT_NIGHTLY_TRAIN_JOB', scope: 'team', levels: LOCAL_PROJECT, ...CLOUD_JOB, what: `the Cloud Scheduler job of the running train branch's nightly full run (#609); unset: ${newCloudJob('<RT_DEPLOYMENT>', 'trainJob')}, ${newCloudJob(null, 'trainJob')} for the first deployment; kept and refused as RT_PROBE_JOB is`, readers: ['rational-trains/lib/config.mjs', 'rational-trains/ci/coverage-daily.sh'] },
    { key: 'testMachine', variable: 'RT_TEST_MACHINE', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), valid: /^E2_HIGHCPU_(?:8|32)$/, invalid: 'is not a test build machine (E2_HIGHCPU_8, E2_HIGHCPU_32)', what: "the Cloud Build machine of the full-suite runs (cloud-test.sh --release, --coverage, --survey) and of the nightly builds, rendered as {{test_machine}}; a minute's price follows its vCPUs and RT_GCP_REGION (#69)", readers: ['rational-trains/lib/config.mjs', 'rational-trains/ci/cloud-test.sh', 'rational-trains/quality/backfill-test-runs.mjs', 'rational-trains/train/setup/steps/30-deployment.mjs'] }, { key: 'carTestMachine', variable: 'RT_CAR_TEST_MACHINE', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), valid: /^E2_HIGHCPU_(?:8|32)$/, invalid: 'is not a test build machine (E2_HIGHCPU_8, E2_HIGHCPU_32)', what: "the Cloud Build machine of every other cloud-test.sh run: a car's, the release queue's into a train branch, a --full one by hand (#1663); the run is priced at it", readers: ['rational-trains/lib/config.mjs', 'rational-trains/ci/cloud-test.sh'] },
    { key: 'testExecutor', variable: 'RT_TEST_EXECUTOR', scope: 'machine', levels: LOCAL, valid: (v) => ['cloud-build', 'local', 'image', 'kubernetes', 'image,local'].includes(v), invalid: 'is not cloud-build, local, image, kubernetes or image,local', what: "where a test run's step runs (#2221): cloud-build, in the deployment's Google Cloud project; local, on this machine's tools; image, in the cloud's runner image here, by docker or podman, a run with neither answering stopped with the reason, exit 64, nothing recorded; image,local, the image, else this machine's tools, recorded as fallen back from image; kubernetes, one Indexed Job in RT_KUBERNETES_CONTEXT's namespace (#2229), in the parts its quota leaves room for (#2236). A set value wins over RT_LOCAL_RUNNER, its legacy alias; unset, Cloud Build where RT_GCP_PROJECT names a project, else RT_LOCAL_RUNNER's choice. Where the journal is never chooses it: a local or image run of a deployment with a project records into its BigQuery journal", readers: ['rational-trains/lib/test-executor/select.mjs', 'rational-trains/ci/cloud-test.sh', 'rational-trains/ci/local-run.sh', 'rational-trains/train/deployment.mjs', 'rational-trains/train/analysers.mjs'] }, { key: 'localRunner', variable: 'RT_LOCAL_RUNNER', scope: 'machine', levels: LOCAL_SYSTEM, valid: (v) => ['host', 'image', 'image,host'].includes(v), invalid: 'is not host, image or image,host', what: "RT_TEST_EXECUTOR's legacy alias (#2221), read only where that is unset and a run is on this machine (RT_GCP_PROJECT=none, or local-run.sh alone), said once a run: host is local, the default, on the machine's own tools; image is image, the cloud's runner image built here by docker or podman and run with the caller's uid (#746), built for this machine's own architecture (#2231), and with neither engine answering the run stops with the reason, exit 64, nothing recorded (#2168); image,host is image,local, the image, else this machine's tools, its record saying it fell back from image. A rollback below 0.8.6, whose loader refuses image,host, writes image in its place, marked, and the update back restores it", readers: ['rational-trains/lib/test-executor/select.mjs', 'rational-trains/ci/cloud-test.sh', 'rational-trains/ci/local-run.sh'] }, { key: 'testBundleSigner', variable: 'RT_TEST_BUNDLE_SIGNER', scope: 'machine', levels: LOCAL, valid: /^cmd:\S.*$/, invalid: 'is not cmd:<command>', what: "the deployment's own signer of the presigned URLs a run elsewhere takes its source and puts its report by (#2226), cmd:<command>: run with three more arguments, GET or PUT, the object's name (<run>/source.tgz, <run>/report-<part>.tgz) and the seconds it holds, it prints one http(s) URL of the deployment's own bucket, signed by its own key (gcloud storage sign-url, say); the executor gets no other access, and no journal credential. Unset: an executor that needs it refuses the run, naming it", readers: ['rational-trains/lib/test-executor/bundle.mjs'] }, { key: 'testBundleRepository', variable: 'RT_TEST_BUNDLE_REPOSITORY', scope: 'machine', levels: LOCAL, valid: /^(?:none|[a-z0-9][a-z0-9.-]*(?::\d+)?(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)+)$/, invalid: 'is not an OCI repository, <registry>/<path> in lowercase, or none', what: "the OCI repository a run elsewhere's source bundle goes to as an artifact (#2227), <registry>/<path>, beside the runner image: the launcher pushes it with oras, which it needs on its PATH (refused, with the pinned install line, where it has none), by its own registry login, and the run pulls it by digest with the runner image's oras and RT_TEST_BUNDLE_PULL_SECRET's read-only login; its report still goes by RT_TEST_BUNDLE_SIGNER's URL. Unset or none: the source goes by that signer's URL too", readers: ['rational-trains/lib/test-executor/bundle.mjs'] }, { key: 'testBundlePullSecret', variable: 'RT_TEST_BUNDLE_PULL_SECRET', scope: 'machine', levels: LOCAL, valid: /^[a-z0-9](?:[-a-z0-9.]{0,251}[a-z0-9])?$/, invalid: "is not a Kubernetes Secret's name", what: "the Secret, of type kubernetes.io/dockerconfigjson in the run's namespace, whose login only reads RT_TEST_BUNDLE_REPOSITORY (#2227): mounted read-only into the run's container, where the runner image's oras reads it, as imagePullSecrets never is; it may be the image pull secret where that one only reads. Its login is the run's to read, its tests' included. Unset with a repository: the run is refused, naming it", readers: ['rational-trains/lib/test-executor/bundle.mjs'] }, { key: 'kubernetesContext', variable: 'RT_KUBERNETES_CONTEXT', scope: 'machine', levels: LOCAL, valid: /^[\w.@:/+=-]{1,253}$/, invalid: "is not a kubeconfig context's name", what: "the kubeconfig context RT_TEST_EXECUTOR=kubernetes runs in (#2228), named on every kubectl call, never kubectl's current one, which a person may switch under a run; its login creates, watches, annotates, reads the logs of and deletes Jobs in RT_KUBERNETES_NAMESPACE, reads its events and ResourceQuotas (#2230), and needs no pods/exec. Unset: a Kubernetes run is refused, naming it", readers: ['rational-trains/lib/test-executor/kubernetes-job.mjs'] }, { key: 'kubernetesNamespace', variable: 'RT_KUBERNETES_NAMESPACE', scope: 'machine', levels: LOCAL, valid: /^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/, invalid: "is not a Kubernetes namespace's name", what: "the namespace a Kubernetes run's Job goes to (#2228), which holds the Secrets the Job names: RT_KUBERNETES_PULL_SECRET, RT_TEST_BUNDLE_PULL_SECRET, and RT_APP_ENV_SECRET's as APP_ENV, key .env. Unset: a Kubernetes run is refused, naming it", readers: ['rational-trains/lib/test-executor/kubernetes-job.mjs'] }, { key: 'kubernetesRegistry', variable: 'RT_KUBERNETES_REGISTRY', scope: 'machine', levels: LOCAL, valid: /^[a-z0-9][a-z0-9.-]*(?::\d+)?(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)+$/, invalid: 'is not an OCI repository, <registry>/<path> in lowercase', what: "the runner image's repository the cluster pulls it from (#2228), <registry>/<path>: a run spec that gives the image by its manifest digest alone (sha256:…) runs <repository>@sha256:…, one that gives a name and its digest runs it as given, and never a tag. Unset: a digest alone is refused", readers: ['rational-trains/lib/test-executor/kubernetes-job.mjs'] }, { key: 'kubernetesPullSecret', variable: 'RT_KUBERNETES_PULL_SECRET', scope: 'machine', levels: LOCAL, valid: /^[a-z0-9](?:[-a-z0-9.]{0,251}[a-z0-9])?$/, invalid: "is not a Kubernetes Secret's name", what: "the Secret, of type kubernetes.io/dockerconfigjson in RT_KUBERNETES_NAMESPACE, the kubelet pulls the runner image with (#2228): the Job's imagePullSecrets, which the container never reads. Unset: none, for a registry that serves the image to anyone", readers: ['rational-trains/lib/test-executor/kubernetes-job.mjs'] }, { key: 'testWaitSeconds', variable: 'RT_TEST_WAIT_SECONDS', scope: 'machine', levels: LOCAL_SYSTEM, ...wholeBetween(1, 86400), what: "how long a Kubernetes run waits for room, in seconds (#2230): while the namespace's ResourceQuota refuses a part's Pod, the run is waiting (quota), said and journaled, and its Job nudged to try again; past this it is not run (waited too long), its Job deleted, never failed. The run's own two-hour limit counts from when every part has its Pod", readers: ['rational-trains/lib/test-executor/select.mjs'] },
    { key: 'vitestWorkers', variable: 'VITEST_WORKERS', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, ...wholeBetween(1, 256), what: "the cloud test run's Vitest workers", readers: ['rational-trains/ci/run-tests.sh'] },
    { key: 'surveyCoverageMinutes', variable: 'RT_SURVEY_COVERAGE_MINUTES', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...wholeBetween(1, 25), what: "rt-survey's limit on the suite's one coverage run, in minutes (#1757); at most 25, inside the cloud build's 30", readers: ['rational-trains/ci/survey.mjs', 'rational-trains/ci/run-tests.sh'] },
    { key: 'testScope', variable: 'RT_TEST_SCOPE', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), valid: (v) => TEST_SCOPES.includes(v), invalid: `is not a scope (${TEST_SCOPES.join(', ')})`, what: "what a car's cloud run tests: affected (the tests its change can reach) or full (the whole suite); full whatever it says for a product that cannot select (RT_TEST_COMMAND none, RT_TEST_REPORT none but for a cmd: suite, or RT_PRODUCT_FACTS=off)", readers: PRODUCT },
    { key: 'carMaxCodeLines', variable: 'RT_CAR_MAX_CODE_LINES', scope: 'team', levels: Object.freeze(['project', 'system']), ...wholeBetween(50, 5000), what: "a car's most code lines without comments and blanks before it is large (#801): the make-up lint refuses a **Size:** over it without large and a reason, the car report marks a car over it large and records it on the car's row while the PR is open; nothing blocks a merge on it", readers: ['rational-trains/quality/pr-size.mjs', 'rational-trains/train/plan-lint.mjs', 'rational-trains/quality/sync.mjs'] }, { key: 'carSplitCodeLines', variable: 'RT_CAR_SPLIT_CODE_LINES', scope: 'team', levels: Object.freeze(['project', 'system']), ...wholeBetween(50, 100_000), what: "a car's most code lines without comments and blanks before planning splits it (#2141): over RT_CAR_MAX_CODE_LINES and up to this, a car is kept whole and says large with its reason; above it, a split is the default, unless the halves cannot stand alone and the owner gives their word for large. The system's value reads as at least the effective cap; a deployment's own value below that cap is refused", readers: ['rational-trains/quality/pr-size.mjs', 'rational-trains/train/plan-lint.mjs', 'rational-trains/skills/train-groom/SKILL.md', 'rational-trains/skills/train-grill/SKILL.md'] }, { key: 'ambulanceLinesPerItem', variable: 'RT_AMBULANCE_LINES_PER_ITEM', scope: 'team', levels: Object.freeze(['project', 'system']), ...wholeBetween(50, 100_000), what: "the backlog's density at which the audits that find new work stop (#1483): an Ambulance whose decision list has more open items than its product's code lines over this runs /health alone, not /cso, /test-audit or /simplify", readers: ['rational-trains/train/ambulance-density.mjs', 'rational-trains/.github/ISSUE_TEMPLATE/ambulance-train.md', 'rational-trains/train/setup/templates/ambulance-train.md'] },
    { key: 'testAlways', variable: 'RT_TEST_ALWAYS', scope: 'team', levels: PROJECT, ...TEST_GLOBS, what: "the product's test files that run in every scope, as globs from the app's folder separated by spaces (one with no / matches that name in any folder); unset: none", readers: PRODUCT },
    { key: 'testFullTriggers', variable: 'RT_TEST_FULL_TRIGGERS', scope: 'team', levels: Object.freeze(['project', 'system']), ...TEST_GLOBS, what: "the files whose change makes a car's run full, as globs from the app's folder separated by spaces (one with no / matches that name in any folder); a product's value adds to the system's, never replaces it", readers: PRODUCT },
    { key: 'nightlyCron', variable: 'RT_NIGHTLY_CRON', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...CRON, what: "the nightly builds' schedule, the coverage build's and the train branch's full run's (#1828), in RT_TIME_ZONE (#1758); off Cloud Build, this machine's crontab line at it, in the machine's time, with the mutation run (#2237)", readers: ['rational-trains/ci/coverage-daily.sh', 'rational-trains/lib/test-executor/schedule.mjs'] }, { key: 'mutationShare', variable: 'RT_MUTATION_SHARE', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...wholeBetween(1, 366), what: "the nights a pass of the nightly mutation run takes over every source file (#2233): each night the share its ledger names, by a file's path, advanced only once every file of it finished; a changed value starts a new pass", readers: ['rational-trains/ci/mutation-nightly.mjs'] }, { key: 'mutationHours', variable: 'RT_MUTATION_HOURS', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...wholeBetween(1, 24), what: "the hours a night's mutation run may take (#2233); the files its limit leaves wait in the ledger for the next night", readers: ['rational-trains/ci/mutation-nightly.mjs'] },
    { key: 'timeZone', variable: 'RT_TIME_ZONE', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...TIME_ZONE, what: "the deployment's time zone, an IANA name: the journal's days and weeks (its views and the weekly report's queries, as {{time_zone}}), every comment's times and the zone they name, a release's CHANGELOG day, a Gemini discount's days (the Gemini job takes it from deploy.sh), and the nightly builds' schedule (#1758)", readers: ['rational-trains/lib/config.mjs', 'rational-trains/quality/ride.mjs', 'rational-trains/quality/summary.mjs', 'rational-trains/quality/history.mjs', 'rational-trains/quality/project-fields.mjs', 'rational-trains/quality/check-views.mjs', 'rational-trains/quality/backfill-human.mjs', 'rational-trains/quality/sqlite-views.mjs', ...REVIEWER('car-report.mjs', 'lib/gemini-rates.mjs', 'deploy.sh'), 'rational-trains/train/release-queue.mjs', 'rational-trains/ci/coverage-daily.sh'] }, { key: 'billingExport', variable: 'RT_BILLING_EXPORT', scope: 'team', levels: PROJECT, processOnly: true, valid: (v) => v === NONE || /^[a-z][a-z0-9-]{4,28}[a-z0-9]\.\w{1,1024}\.\w{1,1024}$/.test(v), invalid: "is not a BigQuery table's full id, <project>.<dataset>.<table> (a project's id, then letters, digits and _), nor none", what: "the Google Cloud billing export the cost views read (#1986), its table's full id, <project>.<dataset>.<table>, or none: no billing export, and those views say the cost is not read, never 0; unset: as none. The 0.8.0 update writes the table a deployment's views read until then (#2001)", readers: ['rational-trains/lib/config.mjs', 'rational-trains/quality/billing.mjs', 'rational-trains/quality/journal-install.mjs', 'rational-trains/train/deployment.mjs', 'rational-trains/train/setup/steps/50-cloud.mjs'] },
    { key: 'inbox', variable: 'RT_INBOX', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), valid: (v) => inboxSpec(v) != null, invalid: 'is not folder:<~/ or an absolute plain path>, gcs:<bucket>/<prefix>, nor gcs (the reports bucket)', what: "where producers put their result files and the station takes them from (#1850): folder:<path>, gcs:<bucket>/<prefix>, or gcs, the reports bucket's inbox/<deployment, or first>/ (its objects expire after 30 days)", readers: ['rational-trains/lib/inbox.mjs'] },
    { key: 'inboxMaxFiles', variable: 'RT_INBOX_MAX_FILES', scope: 'team', levels: Object.freeze(['local', 'project', 'system']), ...wholeBetween(1, 10_000), what: 'the most result files the station takes from the inbox in one tick (#1851); the rest wait for the next, so a backlog never holds the dispatcher up', readers: ['rational-trains/quality/ingest-inbox.mjs'] },
    { key: 'telemetry', variable: 'RT_TELEMETRY', scope: 'machine', levels: LOCAL_SYSTEM, valid: /^(?:on|off)$/, invalid: 'is not on or off', what: "whether this installation sends each finished car's anonymous envelope to the Omicron journal, once a day from the tick: on is the wizard's yes; the system's default is off", readers: TELEMETRY }, { key: 'qualityHistory', variable: 'RT_QUALITY_HISTORY', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: /^(?:on|off)$/, invalid: 'is not on or off', what: "whether a car's end and the close-out render the Quality history issue (#1281): on, the system's default; off, it is left untouched (the Factory Center's Telemetry tab shows the same) while the Gemini sync and the railgun comment go on, and the train status links Earlier trains to the Factory Center", readers: ['rational-trains/quality/history.mjs', 'rational-trains/quality/train-status.mjs'] },
    { key: 'telemetryUrl', variable: 'RT_TELEMETRY_URL', scope: 'team', levels: LOCAL_PROJECT_SYSTEM, valid: isTelemetryUrl, invalid: 'is not an https:// address ending in /v1/ (no query, no login)', what: "the telemetry receiver's address, where registration and the daily send post", readers: Object.freeze(['rational-trains/quality/telemetry.mjs']) }, { key: 'todoList', variable: 'RT_TODO_LIST', scope: 'team', levels: LOCAL_PROJECT, valid: (v) => v === NONE || /^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}\/discussions\/[1-9][0-9]{0,8}$/.test(v) || /^git (?:[A-Za-z][A-Za-z0-9._-]{0,99}|https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?\/[A-Za-z0-9._~/-]{1,200}|(?:ssh:\/\/)?git@[A-Za-z0-9.-]+[:/][A-Za-z0-9._~/-]{1,200}|\/[A-Za-z0-9._~/-]{1,200}) (?![/.-])(?!\S*\.\.)[A-Za-z0-9._/-]{1,100} (?![/.-])(?!\S*\.\.)[A-Za-z0-9._/-]{1,200}\.md$/.test(v), invalid: "is not a GitHub Discussion's address (https://github.com/<owner>/<repo>/discussions/<number>), git <remote> <branch> <path>.md (a remote's name, an https:// or git@ address with no login, or an absolute path), nor none", what: "where this deployment's to-do list lives (#1260, #1293): git <remote> <branch> <path>.md, a Markdown file on a branch (rt/todo, an orphan never merged) or a wiki, written by train/todo-list.mjs with a push, never forced; a GitHub Discussion's address, read only; or none; unset or none, the deployment has no list and the Factory Center's To-do tab says so (no factory Discussion is assumed)", readers: ['rational-trains/train/ops/server.mjs', 'rational-trains/train/todo-list.mjs'] }, { key: 'productDoc', variable: 'RT_PRODUCT_DOC', scope: 'team', levels: Object.freeze(['project', 'system']), valid: (v) => v === NONE || (plainPath(v) && v.endsWith('.md')), invalid: 'is not a Markdown file inside the repository (a plain path ending in .md), nor none', what: "the product's direction (#1578): what exists, where it is going, who it is for, no task lists; a Markdown file of the product's repository, or none; the to-do step and train-groom check every item and car against it, AGENTS.md points to it, and setup and the update crossing 0.7.40 write a draft where it is not there", readers: ['rational-trains/train/todo-list.mjs', 'rational-trains/train/ops/server.mjs', 'rational-trains/train/setup/steps/30-deployment.mjs', 'rational-trains/train/update-migrate.mjs'] }, { key: 'principlesDoc', variable: 'RT_PRINCIPLES_DOC', scope: 'team', levels: Object.freeze(['project', 'system']), valid: (v) => v === NONE || (plainPath(v) && v.endsWith('.md')), invalid: 'is not a Markdown file inside the repository (a plain path ending in .md), nor none', what: "the product's principles (#1578): why the work is done this way, changed rarely; a Markdown file of the product's repository, or none; read beside the direction by the same steps", readers: ['rational-trains/train/todo-list.mjs', 'rational-trains/train/ops/server.mjs', 'rational-trains/train/setup/steps/30-deployment.mjs', 'rational-trains/train/update-migrate.mjs'] },
    { key: 'primaryFollowsMain', variable: 'RT_PRIMARY_FOLLOWS_MAIN', scope: 'machine', levels: LOCAL_SYSTEM, valid: /^(?:yes|no)$/, invalid: 'is not yes or no', what: "whether a session started in this repository moves its primary checkout to origin/main when that is safe, by the SessionStart hook the wizard installs (#428): yes or no, read from the repository's rational-trains.env (or its deployment's file in ~/.config/rt-train/); the system's default is no, so the hook never acts where the operator has not chosen", readers: SESSION_HOOK },
    { key: 'primaryBusyCommand', variable: 'RT_PRIMARY_BUSY_COMMAND', scope: 'team', levels: LOCAL_PROJECT, ...COMMAND_OR_NONE, what: "a command run in the primary checkout before the session hook moves it, its exit 0 meaning the checkout is in use and stays as it is (the product's own check, #428), or none; rational-trains.env wins over rational-trains.product.conf; unset: none", readers: SESSION_HOOK },
    { key: 'primaryAfterMoveCommand', variable: 'RT_PRIMARY_AFTER_MOVE_COMMAND', scope: 'team', levels: LOCAL_PROJECT, ...COMMAND_OR_NONE, what: "a command run in the background in the primary checkout after the session hook moved it, its log primary-after-move.log in the deployment's state folder (the product's own, #428), or none; rational-trains.env wins over rational-trains.product.conf; unset: none", readers: SESSION_HOOK },
    { key: 'stateStore', variable: 'RT_STATE_STORE', scope: 'machine', levels: LOCAL_SYSTEM, valid: /^(?:files|sqlite)$/, invalid: 'is not files or sqlite', what: "where the machine's state the runs share is kept: files, the state folder's JSON files, or sqlite, the state folder's state.db (its first tenant the gate's usage cache); the wizard writes sqlite for a new installation", readers: Object.freeze(['rational-trains/train/usage.mjs', 'rational-trains/train/setup/steps/30-deployment.mjs']) }, { key: 'releaseFetch', variable: 'RT_RELEASE_FETCH', scope: 'machine', levels: LOCAL_SYSTEM, valid: /^(?:on|off)$/, invalid: 'is not on or off', what: "whether the Factory Center's hub fetches the next release by itself (#2674), one minute after its start and then every six hours: on, or off, which keeps the whole machine from it, whichever of its deployments says so; `rt check` by hand fetches either way", readers: Object.freeze(['rational-trains/train/ops/hub-fetch.mjs']) },
    { key: 'supabaseTokenFile', variable: 'RT_SUPABASE_TOKEN_FILE', scope: 'machine', levels: Object.freeze(['local', 'project', 'system']), ...PLAIN_PATH, what: "the Supabase Management API token's file, in the checkout (gitignored; a worktree reads the primary checkout's)", readers: ['rational-trains/quality/migration-ledger.mjs'] },
    { key: 'hotFiles', variable: 'RT_HOT_FILES', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, calibration: true, what: 'the hot shared files the lanes plan around, and where the cars met on them (#704), or none (#1811)', readers: ['rational-trains/train/release-queue.mjs'] },
    { key: 'staticBaselines', variable: 'RT_STATIC_BASELINES', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, calibration: true, what: "the product's static analysis baselines, one <tool>.json each (#670), read as ratchet.mjs's BASELINE_DIR (#1550), or none: no product tool is listed, run or held (#1811)", readers: ['rational-trains/ci/static/ratchet.mjs'] }, { key: 'staticAdapters', variable: 'RT_STATIC_ADAPTERS', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, what: "the folder of the product's own static analysers (#461), each a static seam declaration, <tool>.json, found beside the system's: one adds a tool or replaces one of the system's, never rt-*; a cloud run runs them as the merge base has them; its doctor/ sub-folder holds the doctor's checks of the product, one doctor seam declaration each, read on this machine (#1506); unset or none: the system's alone", readers: Object.freeze(['rational-trains/ci/static/registry.mjs']) },
    { key: 'probeTargets', variable: 'RT_PROBE_TARGETS', scope: 'team', levels: PROJECT, ...PATH_OR_NONE, what: "the availability probe's targets (#1759): a JSON list of {name, url, method, status, body}, no secret in it, beside the product's calibration; unset or none: nothing is probed or deployed", readers: ['rational-trains/quality/probe.mjs', 'rational-trains/quality/probe.sh'] },
    { key: 'geminiSettings', variable: 'RT_GEMINI_SETTINGS', scope: 'team', levels: SYSTEM, ...PLAIN_PATH, what: "the Gemini CLI's settings: the read-only tool allowlist and the thinking aliases (#464, #974; review.mjs copies it from beside itself)", readers: [] },
    { key: 'claudeOauthToken', variable: 'CLAUDE_CODE_OAUTH_TOKEN', scope: 'machine', levels: LOCAL, ...TOKEN, what: "the Claude subscription's long-lived token (`claude setup-token`), for a claude with no login of its own", readers: ['rational-trains/cloud-reviewer/claude-pr.mjs (passes it on from its environment)', 'the claude CLI, from its environment'], secret: true, fromEnvironment: true },
    { key: 'anthropicApiKey', variable: 'ANTHROPIC_API_KEY', scope: 'machine', levels: LOCAL, ...TOKEN, what: "Anthropic's API key, billed per token: Claude runs on it only under RT_CLAUDE_ACCESS=api-key, and beside the subscription it is never used", readers: ["rational-trains/train/conductor-start.mjs (the conductor's claude asks the loader for it, its key helper, under RT_CLAUDE_ACCESS=api-key)", "rational-trains/cloud-reviewer/claude-pr.mjs (the Sonnet review's child, from the loader, the same)", 'rational-trains/train/setup/key-probe.mjs'], secret: true },
    { key: 'openaiApiKey', variable: 'OPENAI_API_KEY', scope: 'machine', levels: LOCAL, ...TOKEN, what: "the OpenAI Platform key Codex reviews with (or `codex login`)", readers: ['rational-trains/cloud-reviewer/codex-train.mjs (passes it on from its environment)', 'the codex CLI'], secret: true, fromEnvironment: true },
    { key: 'deepseekApiKey', variable: 'DEEPSEEK_API_KEY', scope: 'machine', levels: LOCAL, ...TOKEN, what: "DeepSeek's API key (its old place, RT_DEEPSEEK_KEY_FILE, is the fallback)", readers: [...REVIEWER('lib/deepseek.mjs')], secret: true },
    { key: 'geminiApiKey', variable: 'GEMINI_API_KEY', scope: 'machine', levels: LOCAL, ...TOKEN, what: 'a Gemini API key, for a Gemini CLI outside Vertex (the cloud reviewer runs on Vertex, through the Google Cloud project)', readers: ['the gemini CLI, from its environment'], secret: true, fromEnvironment: true },
    { key: 'githubToken', variable: 'GH_TOKEN', scope: 'machine', levels: LOCAL, ...TOKEN, what: 'a GitHub token, in place of `gh auth login`', readers: ['the gh CLI, from its environment'], secret: true, fromEnvironment: true },
    { key: 'googleCredentials', variable: 'GOOGLE_APPLICATION_CREDENTIALS', scope: 'machine', levels: LOCAL, ...HOME_PATH, what: "a Google Cloud service account's key file, in place of `gcloud auth application-default login`", readers: ['rational-trains/cloud-reviewer/review.mjs (passes it on from its environment)', 'rational-trains/cloud-reviewer/lib/agy.mjs (binds it read-only into its namespace)', "Google's client libraries, from their environment"], fromEnvironment: true },
    { key: 'supabaseAccessToken', variable: 'SUPABASE_ACCESS_TOKEN', scope: 'machine', levels: LOCAL, ...TOKEN, what: "the Supabase Management API token (its old place, RT_SUPABASE_TOKEN_FILE, is the fallback)", readers: ['rational-trains/quality/migration-ledger.mjs', 'the supabase CLI, from its environment'], secret: true },
    { key: 'posthogHost', variable: 'POSTHOG_HOST', scope: 'machine', levels: LOCAL, valid: /^https:\/\/[A-Za-z0-9.-]{1,200}$/, invalid: 'is not https://<a host>', what: "PostHog's API host (feature flags, tiles)", readers: ["the sessions' PostHog work"] },
    { key: 'posthogProjectId', variable: 'POSTHOG_PROJECT_ID', scope: 'machine', levels: LOCAL, valid: /^[1-9][0-9]{0,11}$/, invalid: 'is not a project number', what: "the product's PostHog project", readers: ["the sessions' PostHog work"] },
    { key: 'productPosthogProject', variable: 'RT_POSTHOG_PROJECT_ID', scope: 'team', levels: LOCAL_PROJECT, valid: (v) => v === NONE || /^[1-9][0-9]{0,11}$/.test(v), invalid: 'is not a PostHog project id (a whole number, from 1), nor none', what: "the product's PostHog project id (project-get's id), the one project a production reliability reading may come from (#1702), or none: no PostHog project, no reading to take", readers: ['rational-trains/quality/reliability.mjs'] },
    { key: 'posthogApiKey', variable: 'POSTHOG_PERSONAL_API_KEY', scope: 'machine', levels: LOCAL, ...TOKEN, what: 'a PostHog personal API key', readers: ["the sessions' PostHog work"], secret: true },
    { key: 'cloudflareAccountId', variable: 'CLOUDFLARE_ACCOUNT_ID', scope: 'machine', levels: LOCAL, valid: /^[0-9a-f]{32}$/, invalid: 'is not an account id (32 hex digits)', what: 'the Cloudflare account of the Pages projects', readers: ['wrangler, from its environment', 'rational-trains/train/preview-verify.mjs (passes it on to wrangler from rational-trains.env when the environment has none)'], fromEnvironment: true },
    { key: 'cloudflareApiToken', variable: 'CLOUDFLARE_API_TOKEN', scope: 'machine', levels: LOCAL, ...TOKEN, what: 'a Cloudflare API token, in place of `wrangler login` (Pages checks, deploys)', readers: ['wrangler, from its environment', 'rational-trains/train/preview-verify.mjs (passes it on to wrangler from rational-trains.env when the environment has none)'], secret: true, fromEnvironment: true },
  ]));

/**
 * @typedef {'platform' | 'step' | 'stand-in'} NotSettingKind
 * @typedef {object} NotSetting
 * @property {NotSettingKind} kind
 * @property {string} why
 * @property {readonly string[]} names
 */

/** Names the code reads from the environment that are NOT settings; no file may set them. @type {readonly NotSetting[]} */
export const NOT_SETTINGS = Object.freeze([
  { kind: 'platform', why: "the shell's and the operating system's own", names: ['HOME', 'PATH', 'PWD', 'TMPDIR', 'USER', 'LOGNAME', 'LANG', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'TMUX_TMPDIR'] },
  { kind: 'platform', why: 'set by Google Cloud on the machine a tool runs on (Cloud Run, Cloud Build, the metadata server), or by the runner image', names: ['K_SERVICE', 'CLOUD_RUN_JOB', 'BUILD_ID', 'GCE_METADATA_HOST', 'RT_SEMGREP_RULES'] },
  { kind: 'platform', why: "a CLI's own folder, the CLI's setting: read only to find its login", names: ['CODEX_HOME', 'CLAUDE_CONFIG_DIR'] },
  { kind: 'platform', why: "gh's, git's and gcloud's own config, the CLI's setting: the rehearsal's isolated profiles read them where they are, never copied (#777, #828)", names: ['GH_CONFIG_DIR', 'GIT_CONFIG_GLOBAL', 'CLOUDSDK_CONFIG'] }, { kind: 'platform', why: "gcloud's own active configuration and account, read with its configuration folder to key the cached access token by the identity gcloud runs as (#2258)", names: ['CLOUDSDK_ACTIVE_CONFIG_NAME', 'CLOUDSDK_CORE_ACCOUNT'] }, { kind: 'platform', why: "git's and Node's own: the repository and working tree a git command works on, and the folder a node process writes its coverage to, which the test reach trace reads to tell a git run over the system from one over a test's own folder, and to leave a measured child's coverage untouched (#1511)", names: ['GIT_DIR', 'GIT_WORK_TREE', 'NODE_V8_COVERAGE'] }, { kind: 'platform', why: "git's own: the count of the configuration it takes from the environment, which the factory's git adds its helper to, whatever is there kept (#2961)", names: ['GIT_CONFIG_COUNT'] },
  { kind: 'platform', why: "set by Claude Code on a hook it runs: the folder the session started in, which the session hook's repository is found from (#428)", names: ['CLAUDE_PROJECT_DIR'] },
  { kind: 'platform', why: "set by launchd on a job it runs: its label, which the hub names as the LaunchAgent that runs it on /hub.json (#2217)", names: ['XPC_SERVICE_NAME'] }, { kind: 'platform', why: "set by Claude Code where a plugin runs: the plugin's folder, whose manifest names the version a journal row records (#939)", names: ['CLAUDE_PLUGIN_ROOT'] }, { kind: 'platform', why: "set by Claude Code on every command it runs: that it runs there, and the session, which the execution's identity is read from (lib/execution-identity.mjs, #1574)", names: ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID'] }, { kind: 'step', why: "set by the launcher of a session on what runs in it: verify-findings.mjs gives the car report it starts the fresh session it chose and the model that answered, so its verdicts carry that verifier (#1574)", names: ['RT_EXECUTION', 'RT_EXECUTION_MODEL'] },
  { kind: 'step', why: "the Gemini job's environment: deploy.sh puts the repository, the project and the location there (from RT_REPO_OWNER, RT_REPO_NAME and RT_GCP_PROJECT), the GitHub token from Secret Manager, and cloud-run.mjs each review's brief (see the Cloud Run job below)", names: ['REPO', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GITHUB_TOKEN', 'BRIEF'] },
  { kind: 'step', why: 'set by one tool on the child it starts: claude-pr.mjs routes a DeepSeek review (from DEEPSEEK_API_KEY) and a Kimi review (from RT_KIMI_KEY_FILE, every model tier from RT_KIMI_MODEL, #1708), the dispatcher names its conductor\'s subagents\' model (from DISPATCH_SUBAGENT_MODEL) and, to every gh call of the conductor and of its own tick, the deployment\'s repository (gh\'s own GH_REPO, from RT_REPO_OWNER and RT_REPO_NAME, #1669), train/host.mjs, to its own, that repository\'s host as well (gh\'s own GH_HOST, #2921), and update.mjs, to its release step, cloud run and queue, the product\'s repository (from its checkout\'s origin, rt#500), and setup.sh, to journal-install.mjs, the token of the account its bq runs as, the operator\'s, never RT_GCP_ACCOUNT\'s (#523, #999)', names: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'GH_REPO', 'GH_HOST', 'RT_JOURNAL_TOKEN'] },
  { kind: 'step', why: "a cloud build's step hands it to the next (the cloudbuild-*.yaml files, run-tests.sh, the report): the run's identity, each lane's verdict, the product's suite and lanes as the run read them (#1547), whether it skipped the system's lanes (#2154), as its launcher resolved that too (#2192), the product's install command as its launcher resolved it (#604), and its adapter, for the adapter's readers alone (#1935), the sweep's build as its launcher resolved it (#1937), the prepare seam's command and outputs as a local run resolved them (#456), the image profile's install a host run makes in its scratch tree (#457), the product's suite and lanes as its launcher resolved them (#1588), and its lint, format and type checks (#460), the OSV stage's folders as its launcher resolved them (#1633), RT_GATES as its launcher resolved it, for the static stage, the ratchet and the report alone (#73), RT_STATIC_MISSING as its launcher resolved it, for the ratchet and the report alone, and RT_STATIC_LIMIT_MS where a level above the system's sets it, for the static stage alone (#2220), the deployment's name for the report's heading (#1637), the machine its kind took for the report's head (#1663) and its display name, RT_SYSTEM_NAME as its launcher read it (#470), whether the run is a survey's (#1757) and its limit as its launcher resolved it (#2015), the app's .env secret as its launcher resolved it (#1694), a car's evidence folder as its launcher resolved it (#1831), Dependabot's token for the static stage alone (#1756), the inbox the test run's result file goes to, for its writer alone (#1852), the workspace a local run copied the tree into, for the report's readers alone (#295), an image run on this machine whose journal the host writes once it ends (rt#823), the file Vitest's retries reporter writes for the report (#1883), where a run on this machine runs and why it fell back, as its launcher chose it (#2168), the immutable image an image run takes and the project its host recorder writes to (#2221), the seconds run-tests.sh had run when it started again without that token (#2810), the build's context and the pinned versions", names: ['RUN_BRANCH', 'RUN_COMMIT', 'RUN_DIR', 'RUN_LABEL', 'RUN_SECONDS', 'RUN_VERSION', 'CI_STATUS', 'FORMAT_STATUS', 'LINT_STATUS', 'REVIEWER_STATUS', 'TYPECHECK_STATUS', 'VITEST_STATUS', 'VITEST_COVERAGE', 'VITEST_RETRIES','SUITE_COMMAND', 'SUITE_REPORT', 'PRODUCT_LANES', 'SYSTEM_LANES', 'RUN_SYSTEM_LANES', 'RUN_INSTALL_COMMAND', 'RUN_PRODUCT_ADAPTER', 'RUN_SWEEP_BUILD', 'RUN_INSTALL_HERE', 'RUN_PREPARE_COMMAND', 'RUN_PREPARE_OUTPUTS','RUN_TEST_COMMAND', 'RUN_TEST_REPORT', 'RUN_TEST_LANES', 'RUN_LINT', 'RUN_FORMAT_CHECK', 'RUN_FORMAT_FIX', 'RUN_TYPECHECK', 'RUN_IMPORT_ROOTS', 'RUN_GATES', 'RUN_STATIC_MISSING', 'RUN_STATIC_LIMIT_MS', 'RUN_DEPLOYMENT', 'RUN_MACHINE', 'RUN_SYSTEM_NAME', 'RUN_SURVEY', 'RUN_SURVEY_MINUTES', 'STATIC_CONTEXT', 'TYPING_CONTEXT', 'CHANGED_LINES', 'APP_SRC', 'APP_ENV', 'RUN_APP_ENV_SECRET', 'RT_GITHUB_ALERTS_TOKEN', 'REPORTS_BUCKET', 'PLAYWRIGHT_VERSION', 'E2E_URL', 'E2E_FLOWS', 'RUN_EVIDENCE', 'RUN_INBOX', 'RUN_WORKSPACE', 'RUN_JOURNAL', 'SWEEP_URL', 'SWEEP_PAGES', 'RUN_RUNNER', 'RUN_ENGINE', 'RUN_IMAGE', 'RUN_JOURNAL_PROJECT', 'RUN_RUNNER_LOCATION', 'RUN_FELL_BACK_FROM', 'RUN_FALLBACK_REASON', 'RUN_TESTS_GONE'] },
  { kind: 'step', why: "a run's context, given by its caller where the branch cannot say it: the flag guard's train issue and base (ci/flag-context.mjs), and the branch of a run in a detached worktree, which the coverage build of a train ref passes to cloud-test.sh (#1217)", names: ['RT_TRAIN', 'RT_FLAG_BASE', 'RT_RUN_BRANCH'] },
  { kind: 'step', why: "the install's id, from its state folder's install.json (lib/files.mjs), handed by cloud-test.sh and the nightly builds to a cloud build, which has no state folder: its rows' stamp and its inbox's prefix carry it (#674)", names: ['RT_INSTALL_ID'] }, { kind: 'step', why: "a run elsewhere's handles, from its launcher to the bootstrap the executor starts (#2226): the presigned GET of its source bundle, or its OCI artifact by digest and the registry login mounted for it (#2227), the presigned PUT of each part's report, the product's test-environment descriptor, the image's installed root, /app unless its executor says otherwise, the launcher's reports place the report's links name, and that the launcher keeps the report, so run-tests.sh puts it nowhere", names: ['RUN_SOURCE_GET', 'RUN_SOURCE_OCI', 'RUN_SOURCE_REGISTRY_CONFIG', 'RUN_REPORT_PUT', 'RUN_TEST_ENV', 'RUN_IMAGE_APP', 'RUN_REPORTS_AT', 'RUN_REPORT_BY'] },
  { kind: 'step', why: "set by mutator's adapter on the mutator it starts and every test under it (#744): Node's options that keep a test run through a link in the overlay, and Node's test-runner context, dropped so a nested `node --test` runs its files", names: ['NODE_OPTIONS', 'NODE_TEST_CONTEXT'] },
  { kind: 'step', why: "a person's word to one run of the install script, bin/install.sh, or of the launcher, bin/rt, before any checkout or settings file is read: the release it lays or runs, and a mirror in place of https://nodejs.org/dist (#2669, #2670)", names: ['RT_VERSION', 'RT_NODE_MIRROR'] },
  { kind: 'step', why: "a lane's test budget, from its brief's line (train/lane-budget.mjs), which the product's Vite config narrows its workers to (#964)", names: ['RT_TEST_WORKERS'] }, { kind: 'step', why: 'cloud-test.sh, cloud-e2e.sh and cloud-sweep.sh hand it to themselves as they start again from the pinned release: their own process id, so they do it once (#2753)', names: ['LAID_FOR'] }, { kind: 'step', why: "set by lib/seams/validate.mjs on the seam adapter it invokes, which ci/static/declare.mjs --run is for the factory's static adapters: the invocation's file and the result's, the seam's contract (#454, #455)", names: ['RT_SEAM_INVOCATION', 'RT_SEAM_RESULT'] }, { kind: 'step', why: "set by the Factory Center hub's unit and LaunchAgent (train/machine.mjs --hub) on the hub they start, so it alone exits on its checkout's new code, to be started again (#2011)", names: ['RT_HUB_SUPERVISED'] },
  { kind: 'step', why: 'the dispatcher and the gate pass it to the script they call: what this tick is, the reserves already resolved, who asked and for which car', names: ['DISPATCH_KICK', 'DISPATCH_TICK_WAIT', 'DISPATCH_TICK_LOCKED', 'GATE_RESERVE_NOW', 'GATE_WEEKLY_RESERVE_NOW', 'GATE_SOURCE', 'GATE_USAGE_TRAIN', 'GATE_USAGE_CAR', 'GATE_USAGE_LANE', 'GATE_USAGE_SOURCE'] }, { kind: 'step', why: "a push that needs the owner, which commandPush gives the notify command it runs for what waits (train/notify.mjs), as notify.sh --urgent does: notify.sh sends it urgent, its first words ⛔ BLOCK or ⏳ DECIDE, a custom command may ignore it (#1545)", names: ['RT_NOTIFY_URGENT'] }, { kind: 'step', why: "a push's severity, action, warn or info, which notify() gives the push command it runs (train/notify.mjs), and the watchdog and the update's health check theirs: notify.sh holds what the machine's notifications level does not let through, its default action (#1651)", names: ['RT_NOTICE_SEVERITY'] }, { kind: 'step', why: "an issue's address as its host writes it, {n} the number, which the push's senders give notify.sh for the link a tap opens (train/notify.mjs), and the watchdog from the beat: with none the push has no link (#2914)", names: ['RT_ISSUE_URL'] }, { kind: 'step', why: "the ticks' HOME, given for one run: the rehearsal sets it on update.mjs, and update.mjs and activate.mjs on the machine step they start, so the ledger, the state and the machine's settings files go where cron's ticks read them while Claude's accounts stay on HOME (#1484)", names: ['RT_TICKS_HOME'] }, { kind: 'step', why: "set by train/activate.mjs on the machine step it starts, whose check after it reads a deployment's own tick minute: the 0.8.7 tick-minute step moves the line then, and under an older activation, whose check reads 4-59/20 alone, leaves it for the next update (#2537)", names: ['RT_TICK_MINUTE_READ'] },
  { kind: 'stand-in', why: "a test's stand-in for a command, a clock or a check the dispatcher runs, or for the platform it runs on (lib/platform.mjs, which says so on stderr)", names: ['DISPATCH_GH', 'DISPATCH_GIT', 'DISPATCH_PS', 'DISPATCH_TMUX', 'DISPATCH_CRONTAB', 'DISPATCH_SIGNAL', 'DISPATCH_GATE', 'DISPATCH_CHECKOUT', 'DISPATCH_SOURCE', 'DISPATCH_START_CHECK_MS', 'RT_PLATFORM_STANDIN'] },
  { kind: 'stand-in', why: "a test's stand-in for a reading, a file or a service the gate uses: the usage windows, the load, the board, the lease store, the journal, the trains' versions and admissions, and the plan's journal reading (#1581)", names: ['GATE_LEFT_PCT', 'GATE_WEEKLY_LEFT_PCT', 'GATE_LOADAVG', 'GATE_LOADAVG_FILE', 'GATE_NO_BOARD', 'GATE_SETTINGS_STAND_IN', 'GATE_TOUCHES_STAND_IN', 'GATE_TRAIN_BODY_DIR', 'GATE_USAGE_URL', 'GATE_USAGE_CACHE', 'GATE_USAGE_ROWS_FILE', 'GATE_RUNS_FILE', 'GATE_RUNS_SEND', 'GATE_WAITS_DIR', 'GATE_LEASE_URL', 'GATE_LEASE_TIMEOUT_S', 'GATE_ADMIT_DIR', 'GATE_VERSIONS_ROOT', 'GATE_PLAN_STAND_IN'] },
  { kind: 'stand-in', why: "moves a file, a folder or a program a tool finds in its usual place: a test (or a second install) points it elsewhere, and an update's trial points RT_LOCAL_SETTINGS_DIR at its migrated copy of ~/.config/rt-train/ (#561)", names: ['DISPATCH_LOG', 'DISPATCH_STATE_DIR', 'DISPATCH_WORKTREE', 'TRAIN_WATCH_STATE_DIR', 'RT_NOTIFY_ENV', 'GITLEAKS_BIN', 'RT_CHROMIUM', 'RT_PRODUCT_ROOT', 'RT_LOCAL_SETTINGS_DIR'] },
  { kind: 'stand-in', why: "lib/test-names.mjs turns a write to the journal, the ledger or the lease store off under a test, and names the HOME of its own, under the temporary folder, whose ~/.config/rt-train/ the loader never reads (TEST_REAL_HOME), and the checkout under test, whose rational-trains.env and its primary checkout's it never reads either (TEST_CHECKOUT, #650)", names: ['RT_QUALITY_OFF', 'RT_LEDGER_OFF', 'RT_LEASES_OFF', 'RT_TEST_REAL_HOME', 'RT_TEST_CHECKOUT'] },
  { kind: 'stand-in', why: 'the real tools a test may reach in place of its stub (rational-trains/ci/test/fixtures/stub.sh): the cloud run names pnpm, which has no login there', names: ['RT_TEST_REAL_TOOLS'] }, { kind: 'stand-in', why: "set by lib/test-names.mjs in each test file's process: the file where a stub writes a call it has no answer for; those of systemctl, systemd-run, loginctl, launchctl and crontab are printed by name when that process ends (#2808)", names: ['RT_STUB_REACHED'] }, { kind: 'step', why: "set by run-tests.sh on a full run's system lanes, and by the test reach trace on each process it follows: the records folder, the lane test, the system's copies and a quiet copy's silence (#1511)", names: ['RT_TEST_REACH', 'RT_TEST_REACH_OWNER', 'RT_TEST_REACH_ALIAS', 'RT_TEST_REACH_QUIET'] },
  { kind: 'stand-in', why: "set by a release check's machine (train/setup/rehearsal-machine.mjs), whose systemctl and launchctl are stand-ins that start nothing: the hub's install skips its wait for the served hub, which would poll the owner's real port (#2062)", names: ['RT_SERVICES_STAND_IN'] }, { kind: 'stand-in', why: "the health check's retry delay under a test (lib/test-names.mjs sets 0): train/update-health.mjs takes it only when shorter than its 60 s, and 60 s when unset or unreadable (#1226)", names: ['RT_TEST_HEALTH_RETRY_MS'] },
]);

/** The line that opens rational-trains.env's own part for the project: `# project` or `# ---- project ----`. */
export const PROJECT_SECTION = /^#[\s-]*project[\s-]*$/;


/** A linked worktree's primary checkout, from git's files (no process); null for a submodule or bare repo. @param {string | null} root @returns {string | null} */
export function primaryCheckout(root) {
  if (!root) return null;
  const dotGit = path.join(root, '.git');
  try {
    if (fs.statSync(dotGit).isDirectory()) return root;
    const gitdir = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'))?.[1]?.trim();
    if (!gitdir) return null;
    const worktreeGit = path.resolve(root, gitdir);
    const common = path.resolve(worktreeGit, fs.readFileSync(path.join(worktreeGit, 'commondir'), 'utf8').trim());
    return path.basename(common) === '.git' ? path.dirname(common) : null;
  } catch {
    return null;
  }
}

/** Each checkout's rational-trains.env, then its primary checkout's. @param {(string | null)[]} roots */
const envFilesOf = (roots) => new Set(roots.flatMap((d) => [d, primaryCheckout(d)]).filter((d) => d != null).map((d) => path.join(/** @type {string} */ (d), ENV_FILE)));

/**
 * #2093: the one settings fingerprint, the status MCP's guard and the hub's alike: the rational-trains.env the loader reads for
 * `root`, then `root`'s product file (#2158), named before one SHA-256 of their bytes, so a reader that names the file before the
 * last colon names both; null where neither is there or one cannot be read.
 * @type {(root: string | null) => string | null}
 */
export const settingsHash = (root) => ((files) => { try { return files.length ? `${files.join(', ')}:${files.reduce((h, f) => h.update(fs.readFileSync(f)).update('\0'), crypto.createHash('sha256')).digest('hex')}` : null; } catch { return null; } })([[...envFilesOf([root])].find((f) => fs.existsSync(f)), root && path.join(root, PRODUCT_FILE)].flatMap((f) => (f && fs.existsSync(f) ? [f] : [])));

/** Owner and name from a GitHub remote URL; null otherwise. @param {string | null | undefined} url @returns {{ owner: string, name: string } | null} */
export function parseRemote(url) {
  if (!url?.trim()) return null;
  // On call: a copy of the loader beside none of the code host's files still loads, and reads its files.
  const { HOSTS, remoteOf } = createRequire(import.meta.url)('./code-host/remotes.mjs');
  const r = remoteOf(url);
  return r?.host === HOSTS.github.host ? { owner: r.owner, name: r.name } : null;
}

/** @param {string} file @param {string[]} args @param {number} timeout */
const run = (file, args, timeout) => {
  try {
    return execFileSync(file, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
};

// A child process keeps the loader synchronous; outside Google Cloud the name does not resolve (about 0.4 s).
const METADATA = `fetch('http://' + (process.env.GCE_METADATA_HOST || 'metadata.google.internal') + '/computeMetadata/v1/project/project-id', { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(1500) }).then((r) => (r.ok ? r.text() : '')).then((t) => process.stdout.write(t.trim())).catch(() => {})`;

/** The lookups a `probe` key tries after every level, each null when it has nothing. */
export const PROBES = Object.freeze({
  /** @returns {string | null} */
  metadata: () => run(process.execPath, ['-e', METADATA], 5000),
  /** @returns {string | null} */
  gcloud: () => {
    const v = run('gcloud', ['config', 'get-value', 'project'], 30_000);
    return v && v !== '(unset)' ? v : null;
  },
  /** @param {string | null} root @returns {string | null} */
  gitRemote: (root) => run('git', ['-C', root ?? process.cwd(), 'remote', 'get-url', 'origin'], 10_000),
});


/** @param {string} a @param {string} b */
function distance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** The first entry at the least distance, null for none. @param {string} name @param {readonly Entry[]} entries @returns {Entry | null} */
export function nearest(name, entries) {
  return entries.reduce((/** @type {Entry | null} */ best, e) => (best && distance(name, best.variable) <= distance(name, e.variable) ? best : e), null);
}

/** @type {Readonly<Record<FileLevel, string>>} */
export const HOMES = Object.freeze({ local: `${ENV_FILE}, or ${LOCAL_FILES.join(' or ')} in ~/.config/${MACHINE_DIR}/`, project: PRODUCT_FILE, system: `${systemPrefix()}settings.defaults.conf` });

/** @param {Entry} entry @param {string} value */
export const isValid = (entry, value) => (typeof entry.valid === 'function' ? entry.valid(value) : entry.valid.test(value));
/** A value as an error or --show prints it: never a secret's. @param {Entry} entry @param {string} value */
export const shown = (entry, value) => (entry.secret ? '(a secret, not shown)' : JSON.stringify(value.slice(0, 80)));


/**
 * @typedef {object} Found
 * @property {string} value
 * @property {'env' | FileLevel | 'probe'} level
 * @property {string | null} file   null: the environment or a probe
 * @property {number | null} line
 * @property {string} text          where, in words
 *
 * @typedef {object} LevelRead
 * @property {string[]} files
 * @property {Map<string, { value: string, file: string, line: number }>} vars  each non-empty variable
 *
 * @typedef {object} Options
 * @property {Record<string, string | undefined>} [env]
 * @property {string | null} [root]       whose rational-trains.env is read
 * @property {string} [repoRoot]          whose product file is read
 * @property {string | null} [localDir]   in place of $HOME/.config/rt-train, file by file with its old name (machinePath); null: none
 * @property {string} [systemFile]
 * @property {Partial<typeof PROBES>} [probes]
 * @property {readonly Entry[]} [registry]
 * @property {string | null} [version]    this copy's, which a pending name must be newer than and a retired one's `until` not older than
 * @property {readonly Retired[]} [retired]
 * @property {(line: string) => void} [notice]
 */

/** @type {Set<string>} */
const told = new Set();
/** @param {string} line */
const tellOnce = (line) => {
  if (told.has(line)) return;
  told.add(line);
  process.stderr.write(`${line}\n`);
};
// Off unless a command a person reads turns it on: gate.sh reads `settings.mjs NAME 2>&1` as the value (#560).
/** @type {(line: string) => void} */
let defaultNotice = () => {};
export const noticesToStderr = () => { defaultNotice = tellOnce; };

/** The file's text, or null. @param {string} file */
export function readIfThere(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw new ConfigError(`${file} cannot be read (${code ?? error}): a settings file that is there is read, never skipped.`);
  }
}

/** @type {readonly Entry[]} */
let inUse = REGISTRY;
/** The registry every later loader reads by: the merged tree's, once the release queue has merged it under itself (#2702). @param {readonly Entry[]} registry */
export const useRegistry = (registry) => { inUse = registry; };

/** A resolver over its own environment, files and probes. @param {Options} [options] */
export function loadSettings({ env = process.env, root = checkoutOf(env), repoRoot = productOf(env), localDir, systemFile = SYSTEM_FILE, probes = {}, registry = inUse, version, retired = RETIRED, notice = defaultNotice } = {}) {
  const p = { ...PROBES, ...probes };
  const home = env.HOME?.trim();
  const realHome = readSwitch('TEST_REAL_HOME', env)?.trim();
  const tested = Boolean(home && realHome && path.resolve(home) === path.resolve(realHome));
  const given = localDir === undefined ? env.RT_LOCAL_SETTINGS_DIR?.trim() || null : localDir;
  /** @type {((name: string) => string) | null} */
  const inDir = given ? (f) => path.join(given, f) : localDir === undefined && home && !tested ? (f) => machinePath(home, f) : null;
  // Under a test this checkout's rational-trains.env gives no secret; a sandbox checkout's is read as a run would.
  const ownEnvFiles = realHome ? envFilesOf([repoRoot]) : new Set();
  const byVariable = new Map(registry.map((e) => [e.variable, e]));
  const byOldName = new Map(registry.filter((e) => e.was).map((e) => [String(e.was), e]));
  const byKey = new Map(registry.map((e) => [e.key, e]));
  // Under a test (its env, or this process's) the tested checkout and its primary give no setting; a fixture's is read: #650
  const testedCheckout = (env[TEST_CHECKOUT] ?? process.env[TEST_CHECKOUT])?.trim();
  const codeEnvFiles = testedCheckout ? envFilesOf([testedCheckout]) : new Set();
  // The worktree's own rational-trains.env, else the primary checkout's, whole (never name by name).
  const envCandidates = [...envFilesOf([root])].filter((f) => !codeEnvFiles.has(f));
  /** @type {string | null | undefined} */
  let envFileRead;

  // The deployment's name comes only from env or rational-trains.env (checkoutOnly); a refused one is an error, never the first deployment's files.
  /** @type {readonly string[] | undefined} */
  let localNames;
  const localFiles = () => {
    if (!inDir) return [];
    if (localNames === undefined) {
      let name = env.RT_DEPLOYMENT?.trim() || null;
      const file = name ? null : envCandidates.find((f) => fs.existsSync(f));
      const text = file ? readIfThere(file) : null;
      if (file && text != null) name = new Map(checked('local', file, text).map((x) => [x.name, x.value])).get('RT_DEPLOYMENT') || null;
      localNames = localFilesOf(name);
    }
    return localNames.map(inDir);
  };

  /** @type {ReturnType<typeof pendingNames> | undefined} */
  let pending;
  // RT_DEPLOYMENT as written, never through `checked`, whose refusal path asks for this.
  const pendingOf = () => {
    if (pending !== undefined) return pending;
    pending = null;
    if (!home || tested) return pending;
    try {
      let name = env.RT_DEPLOYMENT?.trim() || null;
      const file = name ? null : envCandidates.find((f) => fs.existsSync(f));
      const text = file ? readIfThere(file) : null;
      if (file && text != null) name = parseEnvLines(text, file, { quote: false }).findLast((l) => l.name === 'RT_DEPLOYMENT')?.value || null;
      if (name == null || isDeployment(name)) pending = pendingNames(path.join(stateFolder(home, name), PENDING_NAMES), version === undefined ? ownVersion() : version);
    } catch {
      // A file the loader cannot read is refused by `checked`, with its own words.
    }
    return pending;
  };

  const homeless = homelessIn({ root, repoRoot });

  /** @param {FileLevel} level @returns {string[]} */
  const filesOf = (level) => {
    if (level === 'project') return [path.join(repoRoot, PRODUCT_FILE)];
    if (level === 'system') return [systemFile];
    return [...envCandidates, ...localFiles()];
  };

  /** @param {FileLevel} level @param {string} file @param {string} text @returns {{ name: string, value: string, line: number }[]} */
  const checked = (level, file, text) => {
    // A local file may hold a secret, so a refused line there is named, never quoted.
    const lines = parseEnvLines(text, file, { quote: level !== 'local' });
    const allowed = registry.filter((e) => e.levels.includes(level));
    // Below `# project`: the project's own keys. One the registry knows is refused: it would look set and apply nowhere.
    const sectionAt = envCandidates.includes(file) ? String(text).split(/\r?\n/).findIndex((raw) => PROJECT_SECTION.test(raw.trim())) + 1 : 0;
    const kept = [];
    for (const l of lines) {
      const entry = byVariable.get(l.name) ?? byOldName.get(l.name);
      if (sectionAt && l.line > sectionAt) {
        if (entry) throw new ConfigError(`${file}, line ${l.line}: ${l.name} is ${entry.what}, a setting of the system, and it sits below the project's line (line ${sectionAt}), where no tool of the system reads: move it above that line.`, l.name);
        continue;
      }
      const known = entry ? null : pendingOf();
      if (known?.names.has(l.name)) {
        notice(`${l.name}: known to ${known.version}, read once this deployment runs it`);
        continue;
      }
      const gone = entry ? null : retired.find((r) => r.variable === l.name);
      // No readable VERSION keeps the window open: a retired name sets nothing either way.
      if (gone && !isNewer((version === undefined ? ownVersion() : version) ?? '0.0.0', gone.until)) {
        notice(`${file}, line ${l.line}: ${l.name} (${gone.what}) is retired in ${gone.removedIn}, read by nothing: take it out`);
        continue;
      }
      if (!entry) {
        // The nearest name this level may set, unless another level's is nearer.
        const ofLevel = allowed.length ? nearest(l.name, allowed) : null;
        const any = nearest(l.name, registry);
        const near = ofLevel && any && distance(l.name, ofLevel.variable) <= distance(l.name, any.variable) ? ofLevel : any;
        const nearLine = near && lines.find((o) => o.name === near.variable);
        const hint = !near
          ? ''
          : nearLine
            ? ` The nearest known one is ${near.variable} (${near.what}), which line ${nearLine.line} sets: take this line out.`
            : ` The nearest known one is ${near.variable} (${near.what}), and ${file} has no ${near.variable}. Add ${near.variable}=… to ${file} in its place, or take the line out.`;
        throw new ConfigError(`${file}, line ${l.line}: ${l.name}, which no tool reads: ${gone ? `it was ${gone.what}, retired in ${gone.removedIn} and let through with a notice up to ${gone.until}. Take the line out.` : `a misspelt name?${hint}`} An unknown name is refused, never ignored (#1440).`, l.name);
      }
      if (!entry.levels.includes(level)) {
        throw new ConfigError(`${file}, line ${l.line}: ${l.name} is ${entry.what}, a setting of the ${entry.levels.join(' or ')} level (${entry.levels.map((lv) => HOMES[lv]).join('; ')}), and this file is the ${level} level's: set it there, or in the environment.`, l.name);
      }
      if (entry.checkoutOnly && l.value !== '' && !envCandidates.includes(file)) {
        throw new ConfigError(`${file}, line ${l.line}: ${l.name} is ${entry.what}, and only ${ENV_FILE} at the checkout's root (or the environment) may set it: this file is read by every deployment on this machine. Move it to that deployment's ${ENV_FILE}.`, l.name);
      }
      if (l.value !== '' && !isValid(entry, l.value)) {
        throw new ConfigError(`${file}, line ${l.line}: ${entry.what} (${l.name}) ${entry.invalid ?? 'is not valid'}: ${shown(entry, l.value)}. Correct it there.`, l.name);
      }
      if (l.name === entry.variable) {
        kept.push(l);
        continue;
      }
      const both = lines.find((o) => o.name === entry.variable && o.value !== l.value);
      if (both) throw new ConfigError(`${file}, lines ${both.line} and ${l.line}: ${entry.variable} and ${l.name}, its old name, are both set, to different values: keep ${entry.variable} alone.`, entry.variable);
      notice(`${file}, line ${l.line}: ${l.name} is read as ${entry.variable}, its new name: rename it there`);
      kept.push({ ...l, name: entry.variable });
    }
    return kept;
  };

  /** @type {Map<FileLevel, LevelRead>} */
  const levels = new Map();
  /** @param {FileLevel} level @returns {LevelRead} */
  const readLevel = (level) => {
    const hit = levels.get(level);
    if (hit) return hit;
    needProduct(homeless(level));
    /** @type {LevelRead} */
    const read = { files: [], vars: new Map() };
    let envSeen = false;
    for (const file of filesOf(level)) {
      const isEnvFile = envCandidates.includes(file);
      if (isEnvFile && envSeen) continue;
      const text = readIfThere(file);
      if (text == null) continue;
      envSeen ||= isEnvFile;
      read.files.push(file);
      // Last wins within one file, and only then is an empty value dropped: a later `NAME=` unsets.
      for (const l of new Map(checked(level, file, text).map((x) => [x.name, x])).values()) {
        if (l.value === '') continue;
        const other = read.vars.get(l.name);
        // Two files of one level that both set a name are an error, not an order.
        if (other && other.file !== file) throw new ConfigError(`${l.name} is set in ${other.file} (line ${other.line}) and in ${file} (line ${l.line}), both the ${level} level: one value has one home. Take one of them out.`, l.name);
        read.vars.set(l.name, { value: l.value, file, line: l.line });
      }
    }
    if (level === 'local') envFileRead = read.files.find((f) => envCandidates.includes(f)) ?? null;
    levels.set(level, read);
    return read;
  };

  /** @type {string | null | undefined} */
  let remote;
  const repoProbe = () => (remote === undefined ? (remote = p.gitRemote(root)) : remote);

  /** @param {Entry} entry @returns {Found | null} */
  const probe = (entry) => {
    /** @param {string | null} value @param {string} text @returns {Found | null} */
    const found = (value, text) => (value ? { value, level: 'probe', file: null, line: null, text } : null);
    if (entry.probe === 'project') return found(p.metadata(), "the metadata server (this machine's own project)") ?? found(p.gcloud(), '`gcloud config get-value project`');
    const r = entry.probe === 'repo-owner' || entry.probe === 'repo-name' ? parseRemote(repoProbe()) : null;
    return r ? found(entry.probe === 'repo-owner' ? r.owner : r.name, '`git remote get-url origin`') : null;
  };

  /** @param {string} key */
  const entryOf = (key) => {
    const entry = byKey.get(key) ?? byVariable.get(key);
    if (!entry) throw new ConfigError(`no setting is called ${JSON.stringify(String(key).slice(0, 80))}: the keys are ${registry.map((e) => e.key).join(', ')}`);
    return entry;
  };

  /** @param {Entry} entry @returns {{ name: string, value: string } | null} */
  const envOf = (entry) => {
    if (entry.noOverride && env[entry.variable]?.trim()) throw new ConfigError(`${entry.variable} is set in the environment, and it is a team's key (#2193) no machine overrides (#2158): ${PRODUCT_FILE} or the system's defaults set it, never a process's environment. Unset it there.`, entry.variable);
    const [now, old] = [entry.variable, entry.was].map((n) => (n ? env[n]?.trim() || null : null));
    if (now && old && now !== old) throw new ConfigError(`${entry.variable} and ${entry.was}, its old name, are both set in the environment, to different values: keep ${entry.variable} alone.`, entry.variable);
    if (now || !old) return now ? { name: entry.variable, value: now } : null;
    notice(`${entry.was} in the environment is read as ${entry.variable}, its new name: rename it there`);
    return { name: String(entry.was), value: old };
  };

  /** @type {Map<string, Found | null>} */
  const resolved = new Map();
  /**
   * The environment's or the first level's value, never a probe's. With no product given the system's default stands, and a key
   * without one is refused, never read as unset (#2668). @param {Entry} entry @returns {Found | null}
   */
  const fromLevels = (entry) => {
    const fromEnv = envOf(entry);
    if (fromEnv) return { value: fromEnv.value, level: 'env', file: null, line: null, text: `${fromEnv.name} in the environment` };
    const levelsOf = /** @type {FileLevel[]} */ (['local', 'project', 'system']).filter((level) => entry.levels.includes(level));
    for (const level of levelsOf.filter((l) => !homeless(l))) {
      const hit = readLevel(level).vars.get(entry.variable);
      if (hit && !(entry.secret && ownEnvFiles.has(hit.file))) return { value: hit.value, level, file: hit.file, line: hit.line, text: `${entry.variable} in ${hit.file}` };
    }
    needProduct(levelsOf.some(homeless));
    return null;
  };

  /** A key's value and where it came from, or null. @param {string} key @returns {Found | null} */
  const resolve = (key) => {
    const entry = entryOf(key);
    if (resolved.has(entry.key)) return /** @type {Found | null} */ (resolved.get(entry.key));
    // The product's repository is named only once its host is known: a refused RT_CODE_HOST never goes on to GitHub (#2906).
    if (entry.probe?.startsWith('repo-') && byKey.has('codeHost')) resolve('codeHost');
    const found = fromLevels(entry) ?? (entry.probe ? probe(entry) : null);
    if (found && !isValid(entry, found.value)) throw new ConfigError(`${entry.what} (${entry.variable}) ${entry.invalid ?? 'is not valid'}: ${shown(entry, found.value)}, from ${found.text}. Correct it there.`, entry.variable);
    resolved.set(entry.key, found);
    return found;
  };

  return {
    registry,
    /** @param {string} key */
    entry: entryOf,
    resolve,
    /** @param {string} key */
    get: (key) => resolve(key)?.value ?? null,
    /** What resolve gave or would give with no probe run: undefined where only a probe not tried yet could tell. @param {string} key @returns {Found | null | undefined} */
    known: (key) => ((entry) => (resolved.has(entry.key) ? (resolved.get(entry.key) ?? null) : (fromLevels(entry) ?? (entry.probe ? undefined : null))))(entryOf(key)),
    /** That one level's value only, never a probe's, or null. @param {string} key @param {'env' | FileLevel} level */
    atLevel: (key, level) => (level === 'env' ? (envOf(entryOf(key))?.value ?? null) : (readLevel(level).vars.get(entryOf(key).variable)?.value ?? null)),
    /** @param {string} key */
    sourceOf: (key) => ((r) => (r ? { level: r.level, file: r.file, line: r.line, text: r.text } : null))(resolve(key)),
    /** @param {FileLevel} level */
    filesOf,
    /** The files a level read that were there. @param {FileLevel} level */
    read: (level) => readLevel(level).files,
    envFile: () => {
      readLevel('local');
      return envFileRead ?? null;
    },
    check: () => { for (const level of /** @type {FileLevel[]} */ (['local', 'project', 'system'])) readLevel(level); },
  };
}

/** @typedef {ReturnType<typeof loadSettings>} Settings */

/** @type {Settings | undefined} */
let own;
/** This process's own loader, made once: config() and the journal resolve through it, so its settings digest sees their probes (#938). */
export const ownSettings = () => (own ??= loadSettings());

/** RT_GCP_PROJECT=none, from the environment, a local file or the product file (#2158); never the probe, which every importer would pay for. @param {Settings} settings */
export const googleCloudOff = (settings) => (settings.atLevel('project', 'env') ?? settings.atLevel('project', 'local') ?? settings.atLevel('project', 'project')) === NONE;

/**
 * #2158: each team key whose value comes from the environment or a local file over another value in the product file, no probe
 * run; a key no machine overrides is refused by the loader instead. @param {Settings} s
 * @returns {{ variable: string, value: string, level: string, file: string | null, team: string }[]}
 */
export const overridesOf = (s) =>
  s.registry.flatMap((e) => {
    const own = e.scope === 'team' && !e.noOverride && e.levels.includes('project') ? s.known(e.key) : null;
    const team = own && (own.level === 'env' || own.level === 'local') ? s.atLevel(e.key, 'project') : null;
    return own && team != null && team !== own.value ? [{ variable: e.variable, value: own.value, level: own.level, file: own.file, team }] : [];
  });

/** RT_CLAUDE_ACCESS, unset the subscription; a refused value throws. @param {{ get: (key: string) => string | null }} settings */
export const claudeAccess = (settings) => settings.get('claudeAccess') ?? 'subscription';
/** The access as a log line names it, never a value. @param {string} access */
export const accessName = (access) => (access === API_KEY ? 'API key' : 'subscription');

/** Whether the module at `url` is node's command, by any path, symlink or space. @param {string} url */
export function isMainModule(url) {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(url));
  } catch {
    // `node -e '...' <args>`: argv[1] is an argument, not a file. Never the command.
    return false;
  }
}

/** Every key: `VARIABLE  value (level)  from where`, and a team key this machine overrides marked (#2158). @param {Settings} s @returns {string[]} */
export function showLines(s) {
  const over = new Map(overridesOf(s).map((o) => [o.variable, o.team]));
  return s.registry.map((entry) => {
    const name = entry.variable.padEnd(17);
    const r = s.resolve(entry.key);
    if (!r) return `${`${name} (not set)`.padEnd(50)}  ${entry.probe ? 'no level has it, and no probe found it' : 'no level has it'} (${entry.noOverride ? '' : 'the environment, or '}${entry.levels.join(' or ')}, may set it)`;
    return `${`${name} ${entry.secret ? '(set)' : r.value} (${r.level})`.padEnd(50)}  from ${r.text}${entry.calibration ? '  (calibration: measured, not chosen)' : ''}${over.has(entry.variable) ? `  (overrides the team's ${JSON.stringify(over.get(entry.variable))} in ${PRODUCT_FILE}: this machine's own)` : ''}`;
  });
}

/** What `--names` prints: an update records it as the pending file (#560). @param {readonly Entry[]} [registry] */
export const registryNames = (registry = REGISTRY) => ({ version: ownVersion(), names: registry.map((e) => e.variable), was: registry.flatMap((e) => (e.was ? [e.was] : [])) });

/** @param {string[]} argv */
export function main(argv) {
  const [first] = argv;
  if (first === '--names' && argv.length === 1) {
    process.stdout.write(`${JSON.stringify(registryNames())}\n`);
    return 0;
  }
  try {
    if (first === '--show') noticesToStderr();
    needProduct(!productGiven());
    const s = loadSettings();
    if (first === '--show') {
      s.check();
      for (const line of showLines(s)) console.log(line);
      return 0;
    }
    if (!first || first.startsWith('-')) {
      console.error(`usage: node ${systemPrefix()}lib/settings.mjs NAME | --show | --names (NAME: a key or its variable: ${REGISTRY.map((e) => e.key).join(', ')})`);
      return 64;
    }
    if (!s.registry.some((e) => e.key === first || e.variable === first)) {
      console.error(`usage: node ${systemPrefix()}lib/settings.mjs NAME | --show | --names (no setting is called ${JSON.stringify(first.slice(0, 80))}; NAME: a key or its variable: ${REGISTRY.map((e) => e.key).join(', ')})`);
      return 64;
    }
    const entry = s.entry(first);
    const value = s.get(entry.key);
    if (value == null) {
      console.error(`settings: ${entry.what} (${entry.variable}) is not set: not in the environment, nor at the ${entry.levels.join(' or ')} level`);
      return 1;
    }
    process.stdout.write(`${value}\n`);
    return 0;
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(`settings: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
