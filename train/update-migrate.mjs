#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/update-migrate.mjs --settings --root <trial> --from <version> --to <version>
//   node rational-trains/train/update-migrate.mjs --prepare --stage <dir> --from <version> --to <version>
//   node rational-trains/train/update-migrate.mjs --machine --from <version> --to <version> [--held | --dry-run]
//   RT_DEPLOYMENT=<deployment> node train/update-migrate.mjs --machine
//   node rational-trains/train/update-migrate.mjs --restore --update <from>-<to> [--dry-run]
// The update's child, run from the copy it brings (#561), the activation's (#933: --prepare from its candidate, --machine
// --held once it installs), or, bare, the system's own deployment's machine step (#678); --settings and --dry-run write
// nothing of the machine's (#947), and the plugin's refresh only checks there (#950); --restore puts back what that update's
// settings steps rewrote where the files still read it (#952); its last line is one JSON line. 0 done, 1 a step failed (an
// activation running too), 2 usage.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { ignoredFiles } from '../ci/copy-integrity.mjs';
import { compareVersions } from '../ci/copy-refresh.mjs';
import { isMain } from '../lib/main.mjs';
import { chosenHost, portsAt } from '../lib/code-host/hosts.mjs';
import { wordsOf } from '../lib/code-host/words.mjs';
import { activationFile, activationHolder, activationLock, heldBy, holdActivation, installId, journalRepo, readJson, stateDir } from '../lib/files.mjs';
import { DIRECTION_SINCE, DIRECTION_STRENGTHS_SINCE, directionFilesAt, placesAt, SESSIONS_RULE_SINCE, sessionsRuleFilesAt, strengthsFilesAt, TODO_RULE_SINCE, todoRuleFilesAt, uncarried } from '../lib/instructions.mjs';
import { OLD_WORKTREE_PREFIX } from '../lib/product.mjs';
import { isRelease, RELEASE_HEAD } from '../lib/release.mjs';
import { ENV_FILE, isDeployment, isValid, localFilesOf, MACHINE_DIR, machinePath, NONE, OLD_MACHINE_NAMES, ownVersion, parseEnvFile, parseRemote, primaryCheckout, PRODUCT_FILE, readIfThere, REGISTRY } from '../lib/settings.mjs';
import { installationOf, productRoot, sourceOf, SYSTEM_FOLDER, systemRoot } from '../lib/system-root.mjs';
import { reinstallLine } from '../lib/reinstall.mjs';
import { inRange, order, outsideLine, supportedRange } from '../lib/version.mjs';
import { due, inversesOf, keepLeft, keepMigrated, keepUpdate, LABEL_BRIDGE, labelOf, LEDGER, ledgerFile, ledgerRefused, machineLines, MIGRATIONS, migrateText, movedValues, moveSources, pinPlugin, projectNames, readLedger, readLeft, redactHistory, reopened, restoreOwned, sameLabel, SHARED_FILE, sourceMoves, UPDATE_ID, updateId, writeLedger } from '../lib/update-migrations.mjs';
import { quote } from '../lib/command-result.mjs';
import { lockDispatcher, lockOf, moveTickMinute, placesOf, taggedLines } from './dispatch-cron.mjs';
import { readSchedule, SCHEDULE, scheduleOf } from '../lib/schedule.mjs';
import { hubPlaces, hubStep, installWatchdog, refreshTw, stateStep } from './machine.mjs';
import { GRANT } from './plan-digest.mjs';
import { ALLOW_SINCE, missingRules, withRules } from './setup/claude-settings.mjs';
import { catalog, CLAUDE_SETTINGS, readClaudeSettings, writeClaudeSettings } from '../lib/plugin-settings.mjs';
import { lineRunsIn } from './watch/schedule-line.mjs';
import { LOCAL_SETTINGS, runCommand, TIMEOUT_MS } from './update-trial.mjs';

const USAGE = 'node rational-trains/train/update-migrate.mjs --settings --root <trial> --from <version> --to <version> | --prepare --stage <dir> --from <version> --to <version> | --machine [--from <version> --to <version>] [--held | --dry-run] | --restore --update <from>-<to> [--dry-run]';
/** #678: below the first release with a machine step, so a machine with no ledger runs them all; each one is repeatable. */
export const MIGRATION_FLOOR = '0.7.17';
const LOCAL_VIEW = 'rational-trains-settings';

/**
 * @typedef {import('../lib/update-migrations.mjs').Migration} Migration
 * @typedef {import('../lib/update-migrations.mjs').Machine} Machine
 * @typedef {import('./update-trial.mjs').Run} Run
 * @typedef {{ ok: boolean, lines: string[], did: string[], left: string[], why?: string }} Installed
 * @typedef {{ journal?: (sql: string) => Record<string, any>[], run?: (cmd: string, args: string[]) => { status: number | null, stdout: string } }} Readers  #2001: the journal's and the code host's reads, a test's stand-ins
 */

/**
 * `from` into `to`, then a link at `from`, so an older copy reading the old path reads the new folder. A name both hold stays
 * `to`'s when `same` says so; any other stops the step before anything moves. Null when there is nothing to move. `dry`: the
 * same refusals, nothing moved (#947).
 * @param {string} from @param {string} to @param {(a: string, b: string) => boolean} same @param {boolean} [dry]
 */
export function moveFolder(from, to, same, dry = false) {
  const plan = movePlan(from, to, same);
  if (!plan || dry) return plan && `would ${plan.merge ? `merge ${from} into` : `move ${from} →`} ${to}, a link left at the old name`;
  if (plan.alias) fs.unlinkSync(to);
  if (plan.merge) {
    for (const n of fs.readdirSync(from).filter((x) => !fs.lstatSync(path.join(to, x), { throwIfNoEntry: false }))) fs.renameSync(path.join(from, n), path.join(to, n));
    fs.rmSync(from, { recursive: true, force: true });
  } else {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
  }
  fs.symlinkSync(path.basename(to), from);
  return `${from} → ${to}, a link left at the old name`;
}

/** What moveFolder does, its refusals thrown here; null: nothing to move. @param {string} from @param {string} to @param {(a: string, b: string) => boolean} same */
function movePlan(from, to, same) {
  const was = fs.lstatSync(from, { throwIfNoEntry: false });
  if (!was || was.isSymbolicLink()) return null;
  if (!was.isDirectory()) throw new Error(`${from} is not a folder: move it aside, then run the update again`);
  // #641: a new name that resolves to the old folder holds nothing of its own; merged into, every file would read as a duplicate.
  const alias = fs.existsSync(to) && fs.realpathSync(to) === fs.realpathSync(from);
  if (alias && !fs.lstatSync(to).isSymbolicLink()) throw new Error(`${to} is ${from} under another name: keep one, then run the update again`);
  const merge = !alias && fs.existsSync(to);
  const differ = merge ? fs.readdirSync(from).filter((n) => fs.lstatSync(path.join(to, n), { throwIfNoEntry: false }) && !same(path.join(from, n), path.join(to, n))) : [];
  if (differ.length) throw new Error(`${from} and ${to} both hold ${differ.join(', ')}, not the same: keep one of each, then run the update again`);
  return { alias, merge };
}

/** @param {string} a @param {string} b */
const sameFile = (a, b) => {
  try {
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
};

/** The wizard's own WATCHDOG_NOTIFY_CMD (60-machine-install.mjs) in the old folder; any other command is the operator's and stays. @param {string} value */
const notifyMoved = (value) => {
  const [at, end] = [`~/.local/lib/${OLD_MACHINE_NAMES.dir}/`, 'notify.sh'];
  const own = value.startsWith(at) && value.endsWith(end) ? value.slice(at.length, -end.length) : null;
  return own === '' || (own?.endsWith('/') && isDeployment(own.slice(0, -1))) ? `~/.local/lib/${MACHINE_DIR}/${own}${end}` : null;
};

/**
 * #494: the settings folder and the watchdog's copies to their rt-* names, the machine's (the first deployment to update moves
 * them, a link left for the others), then this deployment's own files' wizard push command.
 * @param {{ home: string, deployment: string | null, dry?: boolean }} o
 */
function machineNames({ home, deployment, dry = false }) {
  const moved = ['.config', path.join('.local', 'lib')].flatMap((at) => moveFolder(path.join(home, at, OLD_MACHINE_NAMES.dir), path.join(home, at, MACHINE_DIR), at === '.config' ? sameFile : () => true, dry) ?? []);
  const rewritten = localFilesOf(deployment).flatMap((name) => {
    const file = machinePath(home, name);
    if (!fs.existsSync(file)) return [];
    const m = migrateText(fs.readFileSync(file, 'utf8'), file, { renamed: [], removed: [], values: [['WATCHDOG_NOTIFY_CMD', notifyMoved]] });
    if (!m.changed.length) return [];
    if (!dry) fs.writeFileSync(file, m.text);
    return m.changed.map((c) => `${name}${dry ? ', would rewrite' : ''}: ${c}`);
  });
  return [...moved, ...rewritten].join('; ') || `nothing to move: no ~/.config/${OLD_MACHINE_NAMES.dir} or ~/.local/lib/${OLD_MACHINE_NAMES.dir} folder here`;
}

/** @param {{ home: string, dry?: boolean }} o */
const twRefresh = ({ home, dry = false }) => refreshTw({ from: systemRoot(), home, dry });

/** #1340: this deployment's journal pull, its dataset's one entry on this machine, by the copy's own installer. @param {{ env: NodeJS.ProcessEnv, dry?: boolean }} o */
function journalPull({ env, dry = false }) {
  const tool = path.join(systemRoot(), 'train', 'journal-pull-schedule.mjs');
  const p = runCommand(process.execPath, [tool, '--install', ...(dry ? ['--dry-run'] : [])], { env });
  const said = String(p.stdout || p.stderr || `exit ${p.status}`).trim().split('\n').filter(Boolean);
  if (p.status === 0) return said.join('; ');
  const why = `the journal's pull is not installed (${said.at(-1)}): node ${quote(tool)} --install, once it is fixed`;
  // #1445 L5: thrown, so the ledger never records a failed install as applied.
  if (!dry) throw new Error(why);
  return why;
}

/** The release from which a deployment's pull records its own cadence (#2261). */
export const PULL_SINCE = '0.8.7';

/**
 * #2261: a pull recorded at its own cadence laid back at the 5 minutes a release before 0.8.7 reads, by this copy's tool; an
 * older record, or none, is left as it is. @param {{ home: string, deployment: string | null, env: NodeJS.ProcessEnv }} o @returns {string[]}
 */
export function pullBack({ home, deployment, env }) {
  if (readJson(path.join(stateDir(home, deployment), 'journal-pull.json'))?.every === undefined) return [];
  const tool = path.join(systemRoot(), 'train', 'journal-pull-schedule.mjs');
  const p = runCommand(process.execPath, [tool, '--back'], { env });
  const said = String(p.stdout || p.stderr || `exit ${p.status}`).trim().split('\n').filter(Boolean).join('; ');
  return [p.status === 0 ? `the journal's pull: ${said}` : `the journal's pull is NOT laid back at 5 minutes (${said}): node ${quote(tool)} --back`];
}

/** #2237: the nightly schedule installed here moved to the test executor's, by the copy's own step. @param {{ env: NodeJS.ProcessEnv, dry?: boolean }} o */
function nightlySchedule({ env, dry = false }) {
  const tool = path.join(systemRoot(), 'lib', 'test-executor', 'schedule.mjs');
  const p = runCommand(process.execPath, [tool, '--migrate', ...(dry ? ['--dry-run'] : [])], { env });
  const said = String(p.stdout || p.stderr || `exit ${p.status}`).trim().split('\n').filter(Boolean);
  if (p.status === 0 || dry) return said.join('; ');
  if (p.status === 75) return { left: said.join('; ') };
  throw new Error(`the nightly schedule is not moved (${said.at(-1)}): node ${quote(tool)} --migrate, once it is fixed`);
}

/** #1780: the ledger's records, each neighbour's value and a secret's own taken out. @param {{ home: string, deployment: string | null, dry?: boolean }} o */
function historyRedact({ home, deployment, dry = false }) {
  const file = ledgerFile(home, deployment);
  const n = redactHistory(file, dry);
  return `${n.redacted} of ${n.of} record(s) in ${file} ${dry ? 'would be ' : ''}redacted: a neighbour line kept by its name, a secret's value by none`;
}

/**
 * #1870: the copy's push guard in the product's primary checkout; a hook it keeps away from is its line, never a failed step.
 * The hook finds the guard where git's top level holds the copy, so the child reads its place from git, not RT_PRODUCT_ROOT.
 * @param {{ env: NodeJS.ProcessEnv, dry?: boolean }} o
 */
function pushGuard({ env, dry = false }) {
  const root = productRoot(env);
  const p = runCommand(process.execPath, [path.join(systemRoot(), 'train', 'push-guard.mjs'), '--install', ...(dry ? ['--dry-run'] : []), '--root', primaryCheckout(root) ?? root], { env: { ...env, RT_PRODUCT_ROOT: undefined } });
  return String(p.stdout || p.stderr || `exit ${p.status}`).trim().split('\n').filter(Boolean).join('; ');
}

/**
 * #2011: the hub as this machine's service, from where hubSource finds it (#2676); a failure puts the hub back and fails the
 * step. Under the activation's lock (`held`): the hand-made unit's file waits for the record. #2217: an install that could not run
 * here (no user bus, from cron) is left, never applied.
 * @param {{ home: string, deployment: string | null, env: NodeJS.ProcessEnv, run?: Run, held?: boolean }} o
 */
function factoryHub({ home, deployment, env, run = runCommand, held = false }) {
  const r = hubStep({ home, env, deployment, run, held });
  if (r.left) return { left: r.lines.join('; ') };
  if (!r.ok && !r.lines.at(-1)?.startsWith('no dispatcher worktree')) throw new Error(r.lines.at(-1));
  return r.lines.join('; ');
}

const HUB_KEY = '0.8.0 machine factory-hub';

/**
 * #2374: the hub's service where the 0.8.0 step was recorded applied with none laid (before #2217, with no user bus), only where
 * neither the hub's record nor its unit is here; a 0.8.0 step not applied lays the hub itself, so it is never run twice.
 * @param {{ home: string, deployment: string | null, env: NodeJS.ProcessEnv, run?: Run, held?: boolean }} o
 */
function factoryHubRepair(o) {
  if (!readLedger(ledgerFile(o.home, o.deployment)).applied[HUB_KEY]) return `${HUB_KEY} is not recorded applied here, so that step lays the hub: nothing to repair`;
  const p = hubPlaces(o.home);
  const there = [p.record, p.unit, p.agent].filter((f) => fs.existsSync(f));
  return there.length ? `the hub's service is recorded here (${there.join(', ')}): nothing to repair` : factoryHub(o);
}

/**
 * #2094: this deployment's scheduled dispatcher worktree locked against removal, as --install now leaves it; the schedule is
 * only read, and a lock there already, a person's reason included, is kept.
 * @param {{ home: string, deployment: string | null, env: NodeJS.ProcessEnv, run?: Run, dry?: boolean }} o
 */
function dispatcherLock({ home, deployment, env, run = runCommand, dry = false }) {
  const root = productRoot(env);
  const repo = primaryCheckout(root) ?? root;
  const wt = placesOf({ env, home, checkout: () => repo, deployment }).worktree;
  let tagged;
  try {
    tagged = taggedLines(readSchedule({ home, crontab: env.DISPATCH_CRONTAB || 'crontab' }, run), deployment);
  } catch (error) {
    return `the dispatcher's worktree not locked: the schedule could not be read (${String(error instanceof Error ? error.message : error).split('\n')[0]}); dispatch.sh --install locks it`;
  }
  if (!fs.existsSync(wt) || !tagged.some((l) => lineRunsIn(l, wt))) return `no scheduled dispatcher worktree at ${wt}: nothing locked`;
  if (!dry) return lockDispatcher(run, repo, wt, deployment).replace(/^== /, '');
  return typeof lockOf(run, repo, wt) === 'string' ? `the dispatcher's worktree ${wt} is locked already: left as it is` : `would lock the dispatcher's worktree ${wt} against removal`;
}

/** #2537: an activation whose own check reads a deployment's tick minute sets it on its machine step; an older one checks for 4-59/20 alone. */
export const TICK_READER = 'RT_TICK_MINUTE_READ';

/**
 * #2260: this deployment's tick at its own minute; crontab writes need stdin, so the step runs crontab through dispatch-cron's runner.
 * #2537: under an older activation the line stays at 4-59/20, which its check reads, until a machine step of a newer one.
 * @param {{ home: string, deployment: string | null, env: NodeJS.ProcessEnv, dry?: boolean }} o @returns {string | { left: string } | { later: string }}
 */
const tickMinute = ({ home, deployment, env, dry = false }) =>
  env[TICK_READER] === '1' || scheduleOf(deployment) === SCHEDULE
    ? moveTickMinute({ home, deployment, crontab: env.DISPATCH_CRONTAB || 'crontab', dry })
    : { later: `the tick stays at ${SCHEDULE}, which this update's older check reads as its own: the next update moves it to ${scheduleOf(deployment)}` };

/**
 * Each one repeatable; it returns what it did, what it left for a person and a later run (#2217), or what waits for a later run
 * alone (#2537). @type {Readonly<Record<string, (o: { home: string, deployment: string | null, env: NodeJS.ProcessEnv, run?: Run, held?: boolean }) => string | { left: string } | { later: string }>>}
 */
export const MACHINE = Object.freeze({ 'machine-names': machineNames, 'tw-refresh': twRefresh, 'journal-pull': journalPull, 'history-redact': historyRedact, 'push-guard': pushGuard, 'factory-hub': factoryHub, 'factory-hub-repair': factoryHubRepair, 'dispatcher-lock': dispatcherLock, 'nightly-schedule': nightlySchedule, 'tick-minute': tickMinute });
/** #2011: run once every other part of the machine step passed, so no later failure leaves the switched hub behind. */
export const LAST = Object.freeze(['factory-hub', 'factory-hub-repair', 'journal-pull']);
/** #947: what a step would do, writing nothing; a step with none runs only at the install. @type {Readonly<Record<string, (o: { home: string, deployment: string | null, env: NodeJS.ProcessEnv }) => string>>} */
const DRY = Object.freeze({ 'machine-names': (/** @type {{ home: string, deployment: string | null }} */ o) => machineNames({ ...o, dry: true }), 'tw-refresh': (/** @type {{ home: string }} */ o) => twRefresh({ ...o, dry: true }), 'journal-pull': (/** @type {{ env: NodeJS.ProcessEnv }} */ o) => journalPull({ ...o, dry: true }), 'history-redact': (/** @type {{ home: string, deployment: string | null }} */ o) => historyRedact({ ...o, dry: true }), 'push-guard': (/** @type {{ env: NodeJS.ProcessEnv }} */ o) => pushGuard({ ...o, dry: true }), 'dispatcher-lock': (/** @type {{ home: string, deployment: string | null, env: NodeJS.ProcessEnv }} */ o) => dispatcherLock({ ...o, dry: true }), 'nightly-schedule': (/** @type {{ env: NodeJS.ProcessEnv }} */ o) => /** @type {string} */ (nightlySchedule({ ...o, dry: true })), 'tick-minute': (/** @type {{ home: string, deployment: string | null, env: NodeJS.ProcessEnv }} */ o) => {
  const r = tickMinute({ ...o, dry: true });
  return typeof r === 'string' ? r : 'left' in r ? `left: ${r.left}` : `later: ${r.later}`;
} });

/**
 * A product file that is not there reads as empty, so a kept value is written all the same (#609); any other file is skipped.
 * @param {string} file @param {Migration[]} entries @param {Machine} machine
 * @returns {{ text: string, changed: string[], edits: import('../lib/update-migrations.mjs').Edit[] } | null}
 */
function migrateFile(file, entries, machine) {
  const there = fs.existsSync(file);
  if (!there && path.basename(file) !== PRODUCT_FILE) return null;
  let text = there ? fs.readFileSync(file, 'utf8') : '';
  /** @type {string[]} */
  const changed = [];
  /** @type {import('../lib/update-migrations.mjs').Edit[]} */
  const edits = [];
  for (const e of entries) {
    const r = migrateText(text, file, e.settings, machine);
    text = r.text;
    changed.push(...r.changed.map((c) => `${e.version} ${c}`));
    edits.push(...r.edits);
  }
  return { text, changed, edits };
}

/**
 * RT_DEPLOYMENT as the updater passes it, never through the loader, which refuses a name a migration takes out; RT_TICKS_HOME, the
 * ticks' HOME, before the env's own, and `ticks` the env on it (#1484). @param {NodeJS.ProcessEnv} env
 */
function machineHome(env) {
  const home = env.RT_TICKS_HOME || env.HOME || os.homedir();
  return { home, deployment: env.RT_DEPLOYMENT?.trim() || null, ticks: env.RT_TICKS_HOME ? { ...env, HOME: home } : env };
}

/**
 * A machine setting as the loader reads it, the environment before the local files, never through the loader; as the loader
 * does, a file's last line wins before an empty one is dropped (#662, #727).
 * @param {NodeJS.ProcessEnv} env @param {string[]} files @param {string} name @returns {{ value: string, from: string } | null}
 */
function machineSetting(env, files, name) {
  const set = env[name]?.trim();
  if (set) return { value: set, from: 'the environment' };
  const found = files.filter((f) => fs.existsSync(f)).flatMap((f) => {
    const value = machineLines(fs.readFileSync(f, 'utf8'), f).findLast((l) => l.name === name)?.value;
    return value ? [{ value, from: f }] : [];
  });
  return found.at(-1) ?? null;
}

/**
 * #2158: a team's fact as the loader reads it, the environment and the machine's files first, then `root`'s product file; no probe.
 * @param {NodeJS.ProcessEnv} env @param {string[]} files @param {string} root @param {string} name
 */
const teamSetting = (env, files, root, name) => machineSetting(env, files, name) ?? machineSetting({}, [path.join(root, PRODUCT_FILE)], name);

/** RT_GCP_PROJECT=none as googleCloudOff reads it. @param {NodeJS.ProcessEnv} env @param {string[]} files @param {string} root */
const cloudOff = (env, files, root) => teamSetting(env, files, root, 'RT_GCP_PROJECT')?.value === NONE;

/** #1415: each moved name's value in `files` alone, never the environment's or notify.env's. @param {readonly Migration[]} entries @param {string[]} files */
const movedIn = (entries, files) => movedValues(entries, (name) => machineSetting({}, files.filter((f) => path.basename(f) !== SHARED_FILE), name)?.value ?? null);
/** `root`'s product file's values of the moved and dropped names, which a machine file's line is compared with. @param {readonly Migration[]} entries @param {string} root @returns {Record<string, string>} */
function projectOf(entries, root) {
  const file = path.join(root, PRODUCT_FILE);
  return Object.fromEntries(
    projectNames(entries).flatMap((n) => {
      const value = machineSetting({}, [file], n)?.value;
      return value ? [[n, value]] : [];
    }),
  );
}

/**
 * The product's owner/name as the loader resolves it, its settings before the origin. #923
 * @param {NodeJS.ProcessEnv} env @param {string[]} files @param {string} root @returns {string | null}
 */
function productRepoOf(env, files, root) {
  const [owner, name] = ['RT_REPO_OWNER', 'RT_REPO_NAME'].map((n) => teamSetting(env, files, root, n)?.value);
  if (owner && name) return `${owner}/${name}`;
  const origin = runCommand('git', ['-C', root, 'remote', 'get-url', 'origin']);
  const remote = origin.status === 0 ? parseRemote(origin.stdout) : null;
  return remote && `${owner ?? remote.owner}/${name ?? remote.name}`;
}

// #2001: the facts the 0.8.0 entry writes, each read only for a name the product file leaves unset; a read that fails writes nothing.
const BILLING_VIEWS = "SELECT view_definition FROM `{{project}}.{{dataset}}.INFORMATION_SCHEMA.VIEWS` WHERE table_name IN ('v_costs', 'v_gemini_reconcile')";
const BILLING_TABLE = /`([^`]+\.billing_export\.\w+)`/g;
const GRANTS = `SELECT repo, value FROM \`{{project}}.{{dataset}}.train_inputs\` WHERE input LIKE '${GRANT}%'`;
const GRANT_BY = /^digest \S+ at \S+ by (\S+)$/;

/** @param {string} variable @param {string | null} value */
const fits = (variable, value) => (value != null && REGISTRY.some((e) => e.variable === variable && isValid(e, value)) ? value : null);

// #2001: the update's reads change no journal; a SQLite one is opened read-only, never made, upgraded or given views (#798).
const JOURNAL = new URL('../quality/journal.mjs', import.meta.url).href;
const READ_ONLY = `const j = await import(process.argv[1]);
const given = [];
for await (const c of process.stdin) given.push(c);
const token = j.writeStore() === 'bigquery' ? j.gcloudToken() : null;
process.stdout.write(JSON.stringify(await j.readOnlyQuery(Buffer.concat(given).toString(), { token, from: 'write' })));`;

/** @param {string} root @param {NodeJS.ProcessEnv} env @returns {(sql: string) => Record<string, any>[]} */
const readOnlyJournal = (root, env) => (sql) => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', READ_ONLY, JOURNAL], { cwd: root, env: { ...env, RT_PRODUCT_ROOT: root }, input: sql, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`the journal could not be read: ${String(r.stderr || r.error || `exit ${r.status}`).split('\n')[0]}`);
  return JSON.parse(r.stdout);
};

/** @param {(sql: string) => Record<string, any>[]} journal @returns {string | null} the one table both views read, never a guess between two */
function billingOf(journal) {
  try {
    const tables = new Set(journal(BILLING_VIEWS).flatMap((r) => [...String(r.view_definition ?? '').matchAll(BILLING_TABLE)].map((m) => m[1])));
    return tables.size === 1 ? fits('RT_BILLING_EXPORT', [...tables][0]) : null;
  } catch {
    return null;
  }
}

/** The account a product's repository is; null for an organisation, an answer not read, or a login of no shape: never a guess. @param {string} repo owner/name @param {NonNullable<Readers['run']>} run */
function personOwning(repo, run) {
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    const r = run(cmd, args);
    if (r.status !== 0) throw new Error(`${cmd} exited ${r.status}`);
    return String(r.stdout);
  };
  const read = portsAt(chosenHost(), repo, { sh }).codeHost.repository();
  return read.ok && read.value.ownedBy === 'person' ? wordsOf(chosenHost()).identity(read.value.owner) : null;
}

/**
 * The authors of the installation's recorded goes, its journal identity exact (a NULL row the unnamed deployment's alone), else the
 * repository's owner where the code host says it is a person; null where neither is read.
 * @param {{ journal: (sql: string) => Record<string, any>[], run: NonNullable<Readers['run']>, repo: string, env: NodeJS.ProcessEnv, home: string, deployment: string | null }} o
 */
function ownersOf({ journal, run, repo, env, home, deployment }) {
  let rows, install;
  try {
    install = installId({ env, home, deployment });
    rows = journal(GRANTS);
  } catch {
    return null;
  }
  const own = rows.filter((r) => (r.repo == null ? deployment == null : r.repo === journalRepo(repo, install)));
  const authors = own.map((r) => GRANT_BY.exec(String(r.value ?? ''))?.[1]).filter((by) => by != null && by !== 'unknown');
  const logins = [...new Set(authors.map(wordsOf(chosenHost()).identity).filter((a) => a != null))].sort();
  return fits('RT_OWNERS', logins.length ? logins.join(',') : personOwning(repo, run));
}

/**
 * @param {{ root: string, env: NodeJS.ProcessEnv, home: string, read: string, conf: string, entries: readonly Migration[], repo: string | null, off: boolean, readers?: Readers }} o
 * @returns {{ billing: string | null, owners: string | null, prefix: string | null }}
 */
function factsOf({ root, env, home, read, conf, entries, repo, off, readers = {} }) {
  const writes = new Set(entries.flatMap((e) => [...(e.settings.kept ?? []), ...(e.settings.wanted ?? [])].map(([name]) => name)));
  const unset = (/** @type {string} */ name) => writes.has(name) && !machineSetting({}, [conf], name)?.value;
  const deployment = machineSetting(env, [read], 'RT_DEPLOYMENT')?.value ?? null;
  const { journal = readOnlyJournal(root, env), run = (cmd, args) => runCommand(cmd, args, { cwd: root, env }) } = readers;
  return {
    billing: unset('RT_BILLING_EXPORT') && !off ? billingOf(journal) : null,
    owners: unset('RT_OWNERS') && repo ? ownersOf({ journal, run, repo, env, home, deployment }) : null,
    prefix: unset('RT_WORKTREE_PREFIX') && deployment == null ? OLD_WORKTREE_PREFIX : null,
  };
}

/**
 * #838: the trial's registration pinned at the copy it brings, so the update's PR moves copy and pin as one step.
 * @param {string} root @param {string} to @returns {{ line: string, changed: boolean } | null}
 */
function pinSettings(root, to) {
  let value;
  try {
    value = readClaudeSettings(root);
  } catch (error) {
    return { line: String(error instanceof Error ? error.message : error).split('\n')[0], changed: false };
  }
  const pin = pinPlugin(value, catalog(), to);
  if (pin?.value) writeClaudeSettings(root, pin.value);
  return pin && { line: pin.line, changed: Boolean(pin.value) };
}

/**
 * #2156: the factory's allow rules the product's settings lack, on an update forward to ALLOW_SINCE or later, every other rule and
 * key kept; the system's own root, and a file git ignores, are left. @param {string} root @param {{ from: string, to: string }} r
 * @returns {{ line: string, changed: boolean } | null}
 */
function allowSettings(root, { from, to }) {
  if (compareVersions(to, from) <= 0 || compareVersions(to, ALLOW_SINCE) < 0 || !fs.existsSync(path.join(root, SYSTEM_FOLDER))) return null;
  let value, next, ignored;
  try {
    value = readClaudeSettings(root);
    next = withRules(value);
    ignored = next != null && ignoredFiles(root, [CLAUDE_SETTINGS]).length > 0;
  } catch (error) {
    return { line: String(error instanceof Error ? error.message : error).split('\n')[0], changed: false };
  }
  if (!next) return null;
  const added = missingRules(value).length;
  if (ignored) return { line: `the factory's ${added} allow rule(s) not written: git ignores ${CLAUDE_SETTINGS}, so no commit would carry them`, changed: false };
  writeClaudeSettings(root, next);
  return { line: `the factory's allow rules: ${added} added, every other rule and key kept`, changed: true };
}

/** The env file a checkout's loader reads, its own else its primary checkout's, then this deployment's local files. @param {string} root @param {string} home @param {string | null} deployment */
function machineFilesOf(root, home, deployment) {
  const own = path.join(root, ENV_FILE);
  const read = fs.existsSync(own) ? own : path.join(primaryCheckout(root) ?? root, ENV_FILE);
  return { read, local: localFilesOf(deployment).map((name) => ({ name, file: machinePath(home, name) })) };
}

/**
 * The due entries' part for `root`'s product file as this machine reads it, nothing written; null where it changes nothing. The
 * update's trial applies it; the root release never does, to the system's own file (#2075).
 * @param {{ root: string, from: string, to: string, env: NodeJS.ProcessEnv, list?: readonly Migration[], readers?: Readers }} o @returns {{ text: string, changed: string[] } | null}
 */
export function migrateProductFile({ root, from, to, env, list, readers }) {
  const { home, deployment } = machineHome(env);
  const { read, local } = machineFilesOf(root, home, deployment);
  const machineFiles = [read, ...local.map((l) => l.file)];
  const conf = path.join(root, PRODUCT_FILE);
  const before = fs.existsSync(conf) ? fs.readFileSync(conf, 'utf8') : '';
  const facts = machineSetting(env, machineFiles, 'RT_PRODUCT_FACTS');
  const hides = (/** @type {string} */ version) => (facts?.value === 'off' && compareVersions(version, LABEL_BRIDGE) < 0 ? facts.from : null);
  const was = labelOf({ env, text: before, file: PRODUCT_FILE, hidden: hides(from) });
  // #872 as noNightly reads it; the first deployment's unset lanes keep the names, whether its copy holds the test folders or not.
  const lanes = machineSetting(env, [conf], 'RT_SYSTEM_LANES')?.value ?? (deployment == null ? null : 'skip');
  const noTests = facts?.value !== 'off' && machineSetting(env, [conf], 'RT_TEST_COMMAND')?.value === NONE && lanes === 'skip';
  const entries = due(from, to, list);
  const [repo, off] = [productRepoOf(env, machineFiles, root), cloudOff(env, machineFiles, root)];
  const found = factsOf({ root, env, home, read, conf, entries, repo, off, readers });
  const product = migrateFile(conf, entries, { deployment, cloudOff: off, productLabel: was.label, noTests, repo, local: movedIn(entries, machineFiles), ...found });
  sameLabel(was, labelOf({ env, text: product?.text ?? before, file: PRODUCT_FILE, hidden: hides(to) }));
  return product?.changed.length ? product : null;
}

/**
 * Files written once, by the update that crosses `since` (#1294: the to-do rule's pointer; #1578: the direction's drafts and
 * pointer; #2326: that pointer's line refreshed; #2139: the session rules' pointer); a file the product ignores stays its own. @param {string} root
 * @param {{ since: string, from: string, to: string, files: () => Record<string, string>, said: (rel: string) => string }} o
 */
function layOnce(root, { since, from, to, files, said }) {
  if (compareVersions(from, since) >= 0 || compareVersions(to, since) < 0) return { files: [], steps: [] };
  return layEntries(root, files(), said);
}

/** `due` written over the checkout's own files, one the product ignores or whose link leaves the checkout left as it is; `files`: where each write landed. @param {string} root @param {Record<string, string>} due @param {(rel: string) => string} said */
export function layEntries(root, due, said) {
  /** @type {{ files: string[], steps: string[] }} */
  const out = { files: [], steps: [] };
  const ignored = uncarried(Object.keys(due), (paths) => ignoredFiles(root, paths));
  for (const [rel, text] of Object.entries(due).filter(([r]) => !ignored.includes(r))) {
    const written = landing(root, rel);
    if (written == null) {
      out.steps.push(`${rel}: left as it is, since its link leaves the checkout (#2139)`);
      continue;
    }
    out.steps.push(`${rel}: ${said(rel)}`);
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
    if (!out.files.includes(written)) out.files.push(written);
  }
  return out;
}

/** Where a write to `rel` lands, relative to `root`, through any link; null where it leaves the checkout. @param {string} root @param {string} rel */
function landing(root, rel) {
  const abs = path.join(root, rel);
  const dangling = fs.lstatSync(abs, { throwIfNoEntry: false })?.isSymbolicLink() && !fs.existsSync(abs);
  let at = dangling ? path.resolve(path.dirname(abs), fs.readlinkSync(abs)) : abs;
  const rest = [];
  while (!fs.existsSync(at)) {
    rest.unshift(path.basename(at));
    at = path.dirname(at);
  }
  const written = path.relative(fs.realpathSync(root), path.join(fs.realpathSync(at), ...rest)).split(path.sep).join('/');
  return written.startsWith('../') ? null : written;
}

/** @param {string} root @param {string} pointer @returns {(rel: string) => string} */
export const pointerSaid = (root, pointer) => (rel) => `${rel === 'CLAUDE.md' ? '@AGENTS.md' : pointer}${fs.existsSync(path.join(root, rel)) ? ', below its own lines' : ', a new file'}`;
/** @param {string} rel */
const directionSaid = (rel) => (rel === 'AGENTS.md' ? "the direction's pointer, below its own lines" : 'a draft, for the owner to write and approve');

/**
 * The trial's product file in place, and copies of this machine's files for its checks, never the files themselves.
 * @param {{ root: string, from: string, to: string, env: NodeJS.ProcessEnv, readers?: Readers }} o
 */
export function migrateSettings({ root, from, to, env, readers }) {
  const entries = due(from, to);
  const { home, deployment } = machineHome(env);
  /** @type {string[]} */
  const files = [];
  /** @type {string[]} */
  const steps = [];
  const own = path.join(root, ENV_FILE);
  const { read, local: localFiles } = machineFilesOf(root, home, deployment);
  const product = migrateProductFile({ root, from, to, env, readers });
  if (product) {
    fs.writeFileSync(path.join(root, PRODUCT_FILE), product.text);
    files.push(PRODUCT_FILE);
    steps.push(...product.changed.map((c) => `${PRODUCT_FILE}: ${c}`));
  }
  const todo = layOnce(root, { since: TODO_RULE_SINCE, from, to, files: () => todoRuleFilesAt(root), said: pointerSaid(root, "the to-do rule's pointer") });
  files.push(...todo.files);
  steps.push(...todo.steps);
  const direction = layOnce(root, { since: DIRECTION_SINCE, from, to, files: () => directionFilesAt(root, placesAt(root)), said: directionSaid });
  files.push(...direction.files.filter((f) => !files.includes(f)));
  steps.push(...direction.steps);
  const strengths = layOnce(root, { since: DIRECTION_STRENGTHS_SINCE, from, to, files: () => strengthsFilesAt(root, placesAt(root)), said: () => "the direction's pointer line, in the words of its two strengths" });
  files.push(...strengths.files.filter((f) => !files.includes(f)));
  steps.push(...strengths.steps);
  const sessions = layOnce(root, { since: SESSIONS_RULE_SINCE, from, to, files: () => sessionsRuleFilesAt(root), said: pointerSaid(root, "the session rules' pointer") });
  files.push(...sessions.files.filter((f) => !files.includes(f)));
  steps.push(...sessions.steps);
  const machine = { deployment, cloudOff: cloudOff(env, [read, ...localFiles.map((l) => l.file)], root), project: projectOf(entries, root) };
  const claude = [pinSettings(root, to), allowSettings(root, { from, to })].flatMap((r) => r ?? []);
  steps.push(...claude.map((r) => `${CLAUDE_SETTINGS}: ${r.line}`));
  if (claude.some((r) => r.changed)) files.push(CLAUDE_SETTINGS);
  // #1969: forward only; a rollback's moves back are its updater's, since the older copy that runs this step has none.
  const moved = moveSources(root, compareVersions(to, from) > 0 ? sourceMoves(from, to) : []);
  steps.push(...moved.steps);
  files.push(...moved.files.filter((f) => !files.includes(f)));
  const envFile = migrateFile(read, entries, machine);
  if (envFile?.changed.length) {
    if (runCommand('git', ['-C', root, 'check-ignore', '-q', ENV_FILE]).status !== 0) throw new Error(`${ENV_FILE} is not ignored in ${root}, so its migrated copy would ride the update's commit: add it to .gitignore on main, then run the update again`);
    fs.writeFileSync(own, envFile.text, { mode: 0o600 });
    steps.push(...envFile.changed.map((c) => `${ENV_FILE}, read by the trial in place of ${read}: ${c}`));
  }
  const local = localFiles.map(({ name, file }) => ({ name, m: migrateFile(file, entries, machine) }));
  let localDir = null;
  if (local.some(({ m }) => m?.changed.length)) {
    const gitDir = runCommand('git', ['-C', root, 'rev-parse', '--absolute-git-dir']);
    if (gitDir.status !== 0) throw new Error(`the trial's git folder is not known: ${gitDir.stderr.trim().split('\n')[0]}`);
    localDir = path.join(gitDir.stdout.trim(), LOCAL_VIEW);
    fs.mkdirSync(localDir, { recursive: true, mode: 0o700 });
    for (const { name, m } of local) {
      if (!m) continue;
      fs.writeFileSync(path.join(localDir, name), m.text, { mode: 0o600 });
      steps.push(...m.changed.map((c) => `~/${path.relative(home, machinePath(home, name))}, read by the trial from ${localDir}: ${c}`));
    }
  }
  return { ok: true, files, steps, localDir };
}

const SHA = /^[0-9a-f]{40}$/;

/**
 * #935: the bootstrap's baseline, from a machine step that passed outside any activation, so SessionStart has a release to
 * move to: the one `source` holds, never the fetched origin/main, and only where the controller's record names none. Its
 * caller holds the activation lock. @param {{ source: string, home: string, deployment: string | null, run: Run, now?: () => Date }} o
 * @returns {string}
 */
export function adoptInstalled({ source, home, deployment, run, now = () => new Date() }) {
  const file = activationFile(home, deployment);
  const record = readJson(file);
  const at = (/** @type {{ version?: string | null, sha: string }} */ r) => `${r.version ?? 'no version'} (${r.sha.slice(0, 8)})`;
  if (typeof record?.sha === 'string' && SHA.test(record.sha)) return `the activation record keeps ${at(record)}`;
  const sha = run('git', ['-C', source, 'rev-parse', 'HEAD']).stdout.trim();
  const version = ownVersion(path.join(source, 'VERSION'));
  if (!SHA.test(sha) || !version) return `the activation record is not written: ${source}'s commit or version cannot be read`;
  const failed = record?.failed && record.failed.sha !== sha ? { failed: record.failed } : {};
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}`;
  fs.writeFileSync(part, `${JSON.stringify({ version, sha, at: now().toISOString(), caller: 'machine', ...failed })}\n`, { mode: 0o644 });
  fs.renameSync(part, file);
  return `the activation record: ${at({ version, sha })}, the release this machine step installed, in ${file}`;
}

/**
 * What update.mjs's machine step did in process before #561, and still does for a copy with no update-migrate.mjs.
 * `held`: its caller holds the machine's activation lock, which its children then take as theirs (#933). `adopt`: a machine
 * step outside any activation records its release as the activated baseline before the hook is laid (#935). `dry`: each
 * part's dry run, a line diff of each file the watchdog's install would change, no record (#947); the plugin's refresh only
 * checks then (#950). `root`: the product whose pin the refresh follows, else the one the environment names. `refresh`: false
 * where an activation refreshes after its record, which the lock alone does not say (#1047 C9).
 * @param {{ source: string, home: string, deployment: string | null, env: NodeJS.ProcessEnv, run?: Run, held?: boolean, refresh?: boolean, adopt?: boolean, dry?: boolean, root?: string }} o
 * @returns {Installed}
 */
export function installMachine({ source, home, deployment, env, run = runCommand, held = false, refresh = !held, adopt = false, dry = false, root }) {
  /** @type {Installed} */
  const r = { ok: true, lines: [], did: [], left: [] };
  const w = installWatchdog({ from: source, home, deployment, dry });
  r.lines.push(...w.lines);
  if (!w.ok) return { ...r, ok: false, why: `the watchdog: ${w.lines.at(-1)}` };
  r.did.push(`the watchdog: from ${source}, ${w.lines.filter((l) => /: (would be )?(updated|installed)( \(mode \d+\))?$/.test(l)).length} file(s) ${dry ? 'would be ' : ''}laid`);
  r.left.push(...w.lines.filter((l) => l.includes('; the copies are installed, and what is left is: ')));
  const st = stateStep({ home, dry });
  r.lines.push(...st.lines);
  r.did.push(`the state: ${st.lines[0]}`);
  if (!st.ok) r.left.push(...st.lines);
  if (adopt) {
    const baseline = adoptInstalled({ source, home, deployment, run });
    r.lines.push(baseline);
    r.did.push(baseline);
  }
  if (!refresh) r.lines.push(POINTERS_HELD, REFRESH_HELD);
  for (const [script, args, limit] of installers({ held, refresh, dry, root })) {
    const file = path.join(source, 'lib', script);
    if (!fs.existsSync(file)) continue;
    const p = run(process.execPath, [file, ...args], { env, ...limit });
    const last = p.stdout.trim().split('\n').at(-1) || String(p.stderr || `exit ${p.status}`).trim().split('\n')[0];
    r.lines.push(last);
    if (p.status === 0) r.did.push(last);
    else r.left.push(`${last}: node ${quote(file)} ${args[0]}, once it is fixed`);
  }
  return r;
}

const POINTERS_HELD = "the skill pointers: at the first tick after the activation's record, outside its rollback";
const REFRESH_HELD = "the plugin's refresh: after the activation's record (train/activate.mjs), outside its rollback";

/**
 * Each installer the machine step runs from the copy, its arguments and its time limit; #950: an activation's rollback
 * restores no marketplace, so in an activation (`refresh` false) the refresh waits for its record, and it runs unkilled, since
 * it bounds each of its own calls and a kill could land between its removal and its restore (REFRESH_UNKILLED). #2865: the
 * pointers wait for the release's own tick, since a release from before `rt skill` can roll this one back and never removes them.
 * @param {{ held: boolean, refresh: boolean, dry: boolean, root?: string }} o @returns {[string, string[], { timeout?: number }][]}
 */
function installers({ held, refresh, dry, root }) {
  const marks = [...(held ? ['--held'] : []), ...(dry ? ['--dry-run'] : [])];
  const follow = [dry ? '--check' : '--refresh', ...(root ? ['--root', root] : [])];
  /** @type {[string, string[], { timeout?: number }]} */
  const hook = ['session-hook-install.mjs', ['--install', ...marks], {}];
  return refresh ? [['skills.mjs', ['--pointers', ...marks], {}], hook, ['plugin-refresh.mjs', follow, REFRESH_UNKILLED]] : [hook];
}

/** spawnSync's 0: no limit. */
export const REFRESH_UNKILLED = Object.freeze({ timeout: 0 });

const JOURNAL_TOOL = path.join('quality', 'journal-install.mjs');

/** A child's stdout lines and its last one read as JSON, null where it is none. @param {{ stdout?: string | null }} p @returns {{ lines: string[], out: any }} */
function jsonTail(p) {
  const lines = String(p.stdout ?? '').trim().split('\n').filter(Boolean);
  try {
    return { lines, out: JSON.parse(lines.at(-1) ?? '') };
  } catch {
    return { lines, out: null };
  }
}

/**
 * #931, #932, D2 of #961: whatever this copy's journal-install.mjs could not apply is a line of `left`, never a failed machine step.
 * @param {{ what: 'tables' | 'views', env: NodeJS.ProcessEnv, run: Run }} o @returns {{ lines: string[], did: string[], left: string[], cloud: boolean, ran: boolean }}
 */
function journalStep({ what, env, run }) {
  const tool = path.join(systemRoot(), JOURNAL_TOOL);
  const p = run(process.execPath, [tool, `--${what}`], { env });
  const { lines, out } = jsonTail(p);
  if (!Array.isArray(out?.did) || !Array.isArray(out?.left)) {
    const said = String(p.stderr || p.stdout || 'nothing').trim().split('\n')[0];
    return { lines, did: [], left: [`the journal's ${what}: ${tool} printed no JSON line (exit ${p.status}: ${said}); once it is fixed: node ${quote(tool)} --${what}`], cloud: false, ran: false };
  }
  return { lines: lines.slice(0, -1), did: out.did, left: out.left, cloud: out.store === 'bigquery' && !out.off && !out.held && !out.left.length, ran: !out.off && !out.held };
}

const PRICES_TOOL = path.join('quality', 'backfill-test-runs.mjs');

/**
 * #1328: only after both journal steps passed on BigQuery; the next upgrade retries one not run or failed.
 * @param {{ journal: { cloud: boolean }[], env: NodeJS.ProcessEnv, run: Run }} o @returns {{ lines: string[], did: string[], left: string[] }}
 */
function pricesStep({ journal, env, run }) {
  if (!journal.every((j) => j.cloud)) return { lines: ["the test costs' repair: not run, the journal's tables and views are not both applied on BigQuery here"], did: [], left: [] };
  const tool = path.join(systemRoot(), PRICES_TOOL);
  const p = run(process.execPath, [tool, '--prices'], { env });
  const { lines, out } = jsonTail(p);
  if (!Array.isArray(out?.did) || !Array.isArray(out?.left)) return { lines, did: [], left: [`the test costs' repair: ${tool} printed no JSON line (exit ${p.status}); the next machine step tries again`] };
  return { lines: lines.slice(0, -1), did: out.did, left: out.left };
}

const ROUNDS_TOOL = path.join('cloud-reviewer', 'car-report.mjs');
/** #1745: the first release whose reports read the review rounds from the journal. */
export const ROUNDS_SINCE = '0.7.41';
/** #1775: what the rounds step leaves of the activation's limit for the machine step's own end, and the least it starts with. */
export const ROUNDS_MARGIN_MS = 15_000;
export const ROUNDS_FLOOR_MS = 10_000;

/**
 * #1745: only into a release that reads the rounds there, and only once the rest of the step passed, so a failed install
 * never leaves the journal their authority; a part done is a no-op, a failure a line of `left`. #1775: `deadline`, the
 * activation's end, bounds it, so a slow import is a line of `left`, never a killed step and a rollback.
 * @param {{ to: string, passed: boolean, journal: { ran: boolean }[], env: NodeJS.ProcessEnv, run: Run, deadline: number | null }} o @returns {{ lines: string[], did: string[], left: string[] }}
 */
function roundsStep({ to, passed, journal, env, run, deadline }) {
  if (!passed) return { lines: [], did: [], left: [] };
  const skipped = (/** @type {string} */ why) => ({ lines: [`the review rounds' import and activation: not run, ${why}`], did: [], left: [] });
  if (compareVersions(to, ROUNDS_SINCE) < 0) return skipped(`v${to} is older than v${ROUNDS_SINCE}, whose reports read them from the journal`);
  if (!journal.every((j) => j.ran)) return skipped("the journal's tables and views did not both run here; the next machine step tries again");
  const tool = path.join(systemRoot(), ROUNDS_TOOL);
  const again = `the next machine step tries again, or node ${quote(tool)} --machine-rounds once it is fixed`;
  const limit = `the activation's ${TIMEOUT_MS / 1000} s machine step`;
  const timeout = deadline == null ? undefined : Math.floor(deadline - Date.now() - ROUNDS_MARGIN_MS);
  if (timeout !== undefined && timeout < ROUNDS_FLOOR_MS) return { lines: [], did: [], left: [`the review rounds' import and activation: not run, ${limit} has under ${(ROUNDS_FLOOR_MS + ROUNDS_MARGIN_MS) / 1000} s left; ${again}`] };
  const p = run(process.execPath, [tool, '--machine-rounds'], { env, timeout });
  const { lines, out } = jsonTail(p);
  if (!Array.isArray(out?.did) || !Array.isArray(out?.left)) {
    const why = timeout !== undefined && p.status === null ? `stopped after the ${Math.round(timeout / 1000)} s ${limit} left it` : `${tool} printed no JSON line (exit ${p.status})`;
    return { lines, did: [], left: [`the review rounds' import and activation: ${why}; ${again}`] };
  }
  return { lines: lines.slice(0, -1), did: out.did, left: out.left };
}

/** @param {Migration} e */
const changesSettings = (e) => e.settings.renamed.length > 0 || e.settings.removed.length > 0 || (e.settings.values?.length ?? 0) > 0 || (e.settings.bridged?.length ?? 0) > 0 || projectNames([e]).length > 0;

/** null: no file. @param {Buffer | null | undefined} bytes */
export const digestOf = (bytes) => (bytes ? createHash('sha256').update(bytes).digest('hex') : null);

/** @param {string} file @returns {Buffer | null} */
function bytesOf(file) {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null;
    throw error;
  }
}

/** One read makes the staged copy and `was`, which the switch holds the live file to (#961 C2). @param {{ live: string, staged: string }} f */
function copied(f) {
  const bytes = bytesOf(f.live);
  if (bytes) fs.writeFileSync(f.staged, bytes, { mode: 0o600 });
  return { ...f, was: digestOf(bytes) };
}

/**
 * #933: the activation's staged migration, for the candidate's checks before anything live changes. The due settings land on
 * copies (the env file's in `root`, the candidate, whose loader reads it there; the machine files' in `<stage>/local`) and in
 * a private copy of the ledger, so --machine at the install runs only the machine steps, each one this copy's own.
 * @param {{ root: string, stage: string, from: string, to: string, env: NodeJS.ProcessEnv }} o
 * @returns {{ ok: true, files: { live: string, staged: string, was: string | null }[], localDir: string, steps: string[] }}
 */
function prepareMachine({ root, stage, from, to, env }) {
  const primary = primaryCheckout(root) ?? root;
  if (path.resolve(primary) === path.resolve(root)) throw new Error(`${root} is the primary checkout, whose own files would be the staged copies: prepare from a candidate worktree`);
  return staged({ primary, root, envAt: path.join(root, ENV_FILE), stage, entries: due(from, to), env, update: updateId({ from, to }) });
}

/**
 * The due settings on staged copies of the live files and of the ledger, whose own bytes are only read; the staged ledger
 * records each edit under its live file's name, since the switch makes it live with them (#952 G9).
 * @param {{ primary: string, root: string, envAt: string, stage: string, entries: Migration[], env: NodeJS.ProcessEnv, update: string }} o root: the checkout whose product file the release reads @returns {ReturnType<typeof prepareMachine>}
 */
function staged({ primary, root, envAt, stage, entries, env, update }) {
  const { home, deployment } = machineHome(env);
  const unknown = entries.flatMap((e) => e.machine.filter((id) => !MACHINE[id]).map((id) => `${e.version} machine ${id}`));
  if (unknown.length) throw new Error(`${unknown.join(', ')}: no such step in ${systemRoot()}/train/update-migrate.mjs`);
  const localDir = path.join(stage, 'local');
  fs.mkdirSync(localDir, { recursive: true, mode: 0o700 });
  const named = [{ live: path.join(primary, ENV_FILE), staged: envAt }, ...localFilesOf(deployment).map((name) => ({ live: machinePath(home, name), staged: path.join(localDir, name) }))];
  const files = named.map(copied).filter((f) => f.was != null);
  const ledger = copied({ live: ledgerFile(home, deployment), staged: path.join(stage, LEDGER) });
  const l = readLedger(ledger.staged);
  if (l.broken) throw new Error(ledgerRefused(ledger.live, l.broken));
  /** @type {string[]} */
  const steps = [];
  for (const e of entries.filter((x) => changesSettings(x) && !l.applied[`${x.version} settings`])) {
    const machine = { deployment, cloudOff: cloudOff(env, files.map((f) => f.staged), root), project: projectOf([e], root) };
    for (const f of files) {
      const m = migrateFile(f.staged, [e], machine);
      if (!m?.changed.length) continue;
      l.history.push(...inversesOf({ update, entry: e.version, file: f.live, edits: m.edits }));
      fs.writeFileSync(f.staged, m.text, { mode: 0o600 });
      steps.push(...m.changed.map((c) => `${f.live}: ${c}`));
    }
    l.applied[`${e.version} settings`] = new Date().toISOString();
  }
  fs.writeFileSync(ledger.staged, `${JSON.stringify(l)}\n`, { mode: 0o600 });
  return { ok: true, files: [...files, ledger], localDir, steps };
}

/** #947, the dry contract: no live file written, no journal write, no activation record, no activation lock. */
export const DRY_NOTHING = "nothing written: the files above stay as they are, and the journal's tables and views, the review rounds' import and activation, the activation record and the activation lock wait for the install";

/**
 * #947: the machine step as --machine would run it, on --prepare's staging in a scratch folder, removed after: the update's
 * trial runs it before anything is committed. @param {{ from: string, to: string, env: NodeJS.ProcessEnv, root?: string, run?: Run }} o
 * @returns {{ ok: boolean, lines: string[], why?: string }}
 */
export function dryMachine({ from, to, env, root = productRoot(env), run = runCommand }) {
  const { home, deployment } = machineHome(env);
  const done = readLedger(ledgerFile(home, deployment)).applied;
  /** @type {string[]} */
  const lines = [];
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-dry-machine-'));
  try {
    const entries = due(from, to);
    const s = staged({ primary: primaryCheckout(root) ?? root, root, envAt: path.join(stage, ENV_FILE), stage, entries, env, update: updateId({ from, to }) });
    const would = (/** @type {string} */ id) => DRY[id]?.({ home, deployment, env }) ?? 'no dry form, it runs at the install';
    lines.push(...entries.flatMap((e) => e.machine.map((id) => `${e.version} machine ${id}: ${done[`${e.version} machine ${id}`] ? 'already applied' : would(id)}`)));
    lines.push(...s.steps.map((l) => `would rewrite ${l}`));
    const rest = installMachine({ source: systemRoot(), home, deployment, env: { ...env, [LOCAL_SETTINGS]: s.localDir }, run, dry: true, root });
    lines.push(...rest.lines, DRY_NOTHING);
    return rest.ok ? { ok: true, lines } : { ok: false, lines, why: rest.why };
  } catch (error) {
    return { ok: false, lines, why: `the migrations ${from} → ${to}: ${String(error instanceof Error ? error.message : error).split('\n')[0]}` };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/** #2011: a LAST step waits for the rest of the machine step. @param {string} id @param {() => void} apply @param {(() => void)[]} last */
function nowOrLast(id, apply, last) {
  if (LAST.includes(id)) last.push(apply);
  else apply();
}

/** The LAST steps, run once the rest passed; a failure is the step's. @param {(() => void)[]} last @param {string} what @returns {{ ok?: false, why?: string }} */
function runLast(last, what) {
  try {
    for (const apply of last) apply();
    return {};
  } catch (error) {
    return { ok: false, why: `${what}: ${String(error instanceof Error ? error.message : error).split('\n')[0]}` };
  }
}

/**
 * The due entries in release order, each one's machine steps before its settings, each step recorded in the ledger once
 * and each settings edit before its file is written (#952); then the journal's tables, then its views, then the watchdog and
 * the state with this copy's own machine.mjs, then the review rounds' import and activation (#1745).
 * @param {{ from: string, to: string, env: NodeJS.ProcessEnv, run?: Run, held?: boolean, refresh?: boolean, adopt?: boolean, list?: readonly Migration[], deadline?: number | null }} o @returns {Installed}
 */
export function migrateMachine({ from, to, env, run = runCommand, held = false, refresh, adopt = false, list = MIGRATIONS, deadline = null }) {
  // #1484: the machine's steps and the journal on the ticks' HOME; installMachine's installers keep the env's own, Claude's.
  const { home, deployment, ticks } = machineHome(env);
  const ledger = ledgerFile(home, deployment);
  const read = readLedger(ledger);
  if (read.broken) return { ok: false, lines: [], did: [], left: [], why: `the migrations ${from} → ${to}: ${ledgerRefused(ledger, read.broken)}` };
  const done = read.applied;
  // Read after the machine steps, which may move the folder.
  const files = () => [path.join(primaryCheckout(productRoot(env)) ?? productRoot(env), ENV_FILE), ...localFilesOf(deployment).map((f) => machinePath(home, f))];
  /** @type {string[]} */
  const lines = [];
  /** @type {string[]} */
  const applied = [];
  /** @type {string[]} */
  const already = [];
  /** @type {string[]} */
  const leftOpen = [];
  /** @param {string} key @param {() => string[] | null} apply null: left open, not applied */
  const once = (key, apply) => {
    if (done[key]) {
      already.push(key);
      return;
    }
    const said = apply();
    if (!said) return;
    lines.push(...said.map((l) => `${key}: ${l}`));
    writeLedger(ledger, (l) => {
      l.applied[key] = new Date().toISOString();
    });
    keepLeft(ledger, key, false);
    applied.push(key);
  };
  const entries = [...reopened({ from, to }, readLeft(ledger), list, done), ...due(from, to, list)];
  /** @type {(() => void)[]} */
  const last = [];
  try {
    for (const e of entries) {
      for (const id of e.machine) {
        const step = MACHINE[id];
        if (!step) throw new Error(`${e.version} machine ${id}: no such step in ${systemRoot()}/train/update-migrate.mjs`);
        const key = `${e.version} machine ${id}`;
        const apply = () => {
          const said = step({ home, deployment, env: ticks, run, held });
          if (typeof said === 'string') return [said];
          if ('later' in said) lines.push(`${key}: ${said.later}`);
          else leftOpen.push(`${key}: ${said.left}`);
          keepLeft(ledger, key, true);
          return null;
        };
        nowOrLast(id, () => once(key, apply), last);
      }
      if (!changesSettings(e)) continue;
      once(`${e.version} settings`, () => {
        const all = files();
        const machine = { deployment, cloudOff: cloudOff(env, all, productRoot(env)), project: projectOf([e], productRoot(env)) };
        return all.flatMap((f) => {
          const m = migrateFile(f, [e], machine);
          if (!m?.changed.length) return [];
          const records = inversesOf({ update: updateId({ from, to }), entry: e.version, file: f, edits: m.edits });
          writeLedger(ledger, (l) => l.history.push(...records));
          fs.writeFileSync(f, m.text);
          return m.changed.map((c) => `${f}: ${c}`);
        });
      });
    }
  } catch (error) {
    return { ok: false, lines, did: [], left: [], why: `the migrations ${from} → ${to}: ${String(error instanceof Error ? error.message : error).split('\n')[0]}` };
  }
  const saidOf = () => !entries.length
    ? 'none due'
    : `${applied.length ? `applied ${applied.join(', ')}` : 'none applied'}${already.length ? `; ${already.length} already applied, as ${ledger} records: ${already.join(', ')}` : ''}`;
  const steps = /** @type {const} */ (['tables', 'views']).map((what) => journalStep({ what, env: ticks, run }));
  const journal = [...steps, pricesStep({ journal: steps, env: ticks, run })];
  const rest = installMachine({ source: systemRoot(), home, deployment, env, run, held, refresh, adopt });
  const rounds = roundsStep({ to, passed: rest.ok, journal: steps, env: ticks, run, deadline });
  const all = (/** @type {'lines' | 'did' | 'left'} */ key) => [...journal, rest, rounds].flatMap((j) => j[key]);
  const before = lines.length;
  const failed = runLast(rest.ok ? last : [], `the migrations ${from} → ${to}`);
  const lastLines = lines.splice(before);
  return { ...rest, ...failed, lines: [...lines, ...all('lines'), ...lastLines], did: [`the migrations ${from} → ${to}: ${saidOf()}`, ...all('did')], left: [...leftOpen, ...all('left')] };
}

/**
 * #678: the system's own checkout has no copy for update.mjs to move, so its machine migrates here to its own VERSION: from a
 * range left open, else the ledger's last migrated version, else the floor. The range stays open until the step passes.
 * @param {{ env: NodeJS.ProcessEnv, root?: string, run?: Run, held?: boolean, refresh?: boolean, adopt?: boolean }} o @returns {Installed & { range?: import('../lib/update-migrations.mjs').Range }}
 */
export function migrateOwnMachine({ env: given, root = systemRoot(), run = runCommand, held = false, refresh, adopt }) {
  const refused = (/** @type {string} */ why) => ({ ok: false, lines: [], did: [], left: [], why });
  if (productRoot(given) !== root) return refused(`${root} is a product's copy, not the system's own checkout: its machine moves with node ${path.join(root, 'train', 'update.mjs')} --machine`);
  // As the loader reads it, never the first deployment's by default: #734
  const file = [root, primaryCheckout(root)].flatMap((d) => (d ? [path.join(d, ENV_FILE)] : [])).find((f) => fs.existsSync(f));
  const named = (file && parseEnvFile(fs.readFileSync(file, 'utf8'), file).RT_DEPLOYMENT?.trim()) || null;
  const said = given.RT_DEPLOYMENT?.trim() || null;
  if (said && named && said !== named) return refused(`RT_DEPLOYMENT=${said} here, but ${file} names ${named}: run it with the deployment that file names, or change the file`);
  const env = said || !named ? given : { ...given, RT_DEPLOYMENT: named };
  const { home, deployment } = machineHome(env);
  const ledger = () => ledgerFile(home, deployment);
  const l = readLedger(ledger());
  const from = l.update?.from ?? l.migrated ?? MIGRATION_FLOOR;
  const version = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
  const range = { from, to: compareVersions(version, from) < 0 ? from : version };
  keepUpdate(ledger(), range);
  const r = migrateMachine({ ...range, env, run, held, refresh, adopt });
  if (r.ok) keepMigrated(ledger(), range.to);
  return { ...r, range };
}

/**
 * #1982: the target's own check, before any migration writes, so an older updater's trial and an older controller's activation
 * that hand it the range are refused too; its releases are its own CHANGELOG's, its source the pin's, else the copy record's. @param {{ from: string, to: string }} r @param {string} root
 * @param {string} [changelog] @returns {string | null}
 */
export function outsideRange({ from, to }, root, changelog = path.join(systemRoot(), 'CHANGELOG.md')) {
  const releases = [...(readIfThere(changelog) ?? '').matchAll(new RegExp(RELEASE_HEAD, 'gm'))].map((m) => m[1]);
  const range = order(from, to) < 0 ? supportedRange(to, releases) : null;
  return range && !inRange(from, range) ? `${outsideLine(from, to, range)}: ${reinstallLine({ to, root: primaryCheckout(root) ?? root, source: sourceOf(root), copy: installationOf(root)?.kind === 'copy' })}` : null;
}

/** The machine step under the machine's activation lock, taken here unless `held` says the caller owns it (#933); a step that takes it is no activation's, and adopts its release (#935). @param {{ own: boolean, range: { from: string, to: string }, held: boolean }} o */
function machineCli({ own, range, held }) {
  const { home } = machineHome(process.env);
  const hold = holdActivation({ home, held });
  if (!hold) return { ok: false, why: `an activation runs (it holds ${activationLock(home)}; ${heldBy(activationHolder(home))}): run the machine step again once it ends` };
  try {
    // #1775: --held is the activation's run, which runCommand stops TIMEOUT_MS after this process started.
    const deadline = held ? Date.now() - process.uptime() * 1000 + TIMEOUT_MS : null;
    const r = own ? migrateOwnMachine({ env: process.env, held: true, refresh: !held, adopt: !held }) : migrateMachine({ ...range, env: process.env, held: true, refresh: !held, adopt: !held, deadline });
    for (const line of r.lines) console.log(line);
    return { ok: r.ok, did: r.did, left: r.left, why: r.why };
  } finally {
    hold.release();
  }
}

/** #952: the update's settings put back, under the machine's activation lock unless dry. @param {{ update: string, dry: boolean }} o */
function restoreCli({ update, dry }) {
  const { home, deployment } = machineHome(process.env);
  const hold = holdActivation({ home, held: dry });
  if (!hold) return { ok: false, why: `an activation runs (it holds ${activationLock(home)}; ${heldBy(activationHolder(home))}): run the restore again once it ends` };
  try {
    const [from, to] = update.split('-');
    const r = restoreOwned({ ledger: ledgerFile(home, deployment), update: updateId({ from, to }), dry });
    for (const line of r.lines) console.log(line);
    return { ok: r.ok, ...(dry ? { dry: true } : {}), update, restored: r.restored, left: r.left, ...(r.why ? { why: r.why } : {}) };
  } finally {
    hold.release();
  }
}

if (isMain(import.meta.url)) {
  /** @type {{ settings?: boolean, prepare?: boolean, machine?: boolean, restore?: boolean, held?: boolean, 'dry-run'?: boolean, root?: string, stage?: string, from?: string, to?: string, update?: string } | null} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { settings: { type: 'boolean' }, prepare: { type: 'boolean' }, machine: { type: 'boolean' }, restore: { type: 'boolean' }, held: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, root: { type: 'string' }, stage: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, update: { type: 'string' } } }));
  } catch {
    a = null;
  }
  const own = !!a?.machine && a.from === undefined && a.to === undefined;
  const modes = [a?.settings, a?.prepare, a?.machine, a?.restore].filter(Boolean).length;
  const versions = a?.restore ? a.from === undefined && a.to === undefined && UPDATE_ID.test(a.update ?? '') : own || (isRelease(a?.from) && isRelease(a?.to));
  if (!a || modes !== 1 || !versions || !a.settings !== !a.root || !a.prepare !== !a.stage || !a.restore !== !a.update || (a.held && !a.machine) || (a['dry-run'] && !a.restore && (!a.machine || a.held || own))) {
    console.error(USAGE);
    process.exit(2);
  }
  const range = { from: String(a.from), to: String(a.to) };
  /** @type {Record<string, unknown>} */
  let out;
  try {
    const outside = own || a.restore ? null : outsideRange(range, path.resolve(a.root ?? productRoot(process.env)));
    if (outside) out = { ok: false, refused: true, why: outside };
    else if (a.settings) {
      const root = path.resolve(String(a.root));
      const settings = migrateSettings({ root, ...range, env: process.env });
      // #947: here and not only in the trial's own step, so an updater from before that step (0.7.25's) stops on it too.
      const machine = dryMachine({ root, ...range, env: process.env });
      out = { ...settings, ok: machine.ok, machine, ...(machine.ok ? {} : { why: `the machine step, dry: ${machine.why}` }) };
    } else if (a.restore) out = restoreCli({ update: String(a.update), dry: Boolean(a['dry-run']) });
    else if (a['dry-run']) {
      const machine = dryMachine({ ...range, env: process.env });
      for (const line of machine.lines) console.log(line);
      out = { ok: machine.ok, dry: true, why: machine.why };
    } else if (a.prepare) out = prepareMachine({ root: productRoot(process.env), stage: path.resolve(String(a.stage)), ...range, env: process.env });
    else out = machineCli({ own, range, held: Boolean(a.held) });
  } catch (error) {
    out = { ok: false, why: String(error instanceof Error ? error.message : error).split('\n')[0] };
  }
  console.log(JSON.stringify(out));
  process.exitCode = out.ok ? 0 : 1;
}
