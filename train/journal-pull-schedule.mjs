#!/usr/bin/env node
// @ts-check
// node rational-trains/train/journal-pull-schedule.mjs --install [--dry-run]  this deployment's pull recorded, its dataset's one entry on this machine
// node rational-trains/train/journal-pull-schedule.mjs --remove [--dry-run]   this deployment's pull taken out, the entry with its dataset's last
// node rational-trains/train/journal-pull-schedule.mjs --run <project>.<dataset> [--count]  the scheduled pull of every deployment here on that dataset
// node rational-trains/train/journal-pull-schedule.mjs --back [--dry-run]     this deployment's pull laid back at 5 minutes, for a release before 0.8.7
// Exit 0 done, 1 a step failed, 2 usage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config } from '../lib/config.mjs';
import { readSwitch } from '../lib/env-names.mjs';
import { obsoleteOf } from '../lib/deployment-obsolete.mjs';
import { DEPLOYMENTS_DIR, holdLock, installOf, readJson, stateDir, stateRoot } from '../lib/files.mjs';
import { agentFile, agentState, LABEL_PREFIX, loadAgent, readAgent, renderAgent, unloadAgent } from '../lib/launchd.mjs';
import { jobEnv, nodeCommand, platformOf } from '../lib/platform.mjs';
import { googleCloudOff, isDeployment, isMainModule, isValid, loadSettings, primaryCheckout, REGISTRY } from '../lib/settings.mjs';
import { productRoot, systemPrefix, systemRoot } from '../lib/system-root.mjs';
import { gcloudToken, LEGACY_PULL_MINUTES, pullMinutes, pullSource, repoStamp } from '../quality/journal.mjs';
import { pull } from '../quality/journal-pull.mjs';
import { journalFile } from '../quality/sqlite-schema.mjs';
import { firstLine, quote, runner } from '../lib/command-result.mjs';
import { placesOf } from './dispatch-cron.mjs';
import { readCrontab as readCron } from '../lib/schedule.mjs';

/** @typedef {import('../quality/journal-pull.mjs').Target} Target */
/** @typedef {{ dataset: string, repo: string | null, first: boolean, source: string, script: string, node: string, every?: number }} Record  every: the minutes this deployment asks, none in a record older than #2261 */
/** @typedef {(cmd: string, args: string[], o?: { input?: string, timeout?: number }) => { status: number | null, stdout: string, stderr: string, error: string | null }} Run */
/** @typedef {{ home: string, platform: 'linux' | 'darwin', run: Run, crontab: string, dry: boolean }} Machine */
/** @typedef {{ key: string, script: string, node: string, every: number }} Entry */

export const RECORD = 'journal-pull.json';
const CADENCE = /** @type {import('../types/settings.d.ts').Entry} */ (REGISTRY.find((e) => e.key === 'journalPullMinutes'));
const TAG = '# #1340 journal pull, dataset ';
const OWN = /# #1340 journal pull, dataset (\S+)\s*$/;
const KEY = /^[a-z][a-z0-9-]{4,62}\.[A-Za-z0-9_]{1,1024}$/;
const SCRIPT = path.join('train', 'journal-pull-schedule.mjs');

/** @param {string} key */
export const labelFor = (key) => `${LABEL_PREFIX}.pull.${key}`;
/** @param {string} home @param {string} key */
export const logOf = (home, key) => path.join(home, '.claude', 'logs', `journal-pull-${key}.log`);
/** @param {string} home @param {string} key */
const lockOf = (home, key) => path.join(stateRoot(home), `journal-pull-${key}.lock`);

/** Every state folder of this machine, the first deployment's included. @param {string} home @returns {{ dir: string, deployment: string | null }[]} */
function stateFolders(home) {
  const named = path.join(stateRoot(home), DEPLOYMENTS_DIR);
  const names = fs.existsSync(named) ? fs.readdirSync(named).filter(isDeployment).sort() : [];
  return [{ dir: stateRoot(home), deployment: null }, ...names.map((d) => ({ dir: path.join(named, d), deployment: d }))];
}

/** @param {any} v @returns {Record | null} */
function recordOfValue(v) {
  const ok = v && typeof v.dataset === 'string' && KEY.test(v.dataset) && (v.repo === null || typeof v.repo === 'string') && typeof v.first === 'boolean' && typeof v.source === 'string' && typeof v.script === 'string' && typeof v.node === 'string' && (v.every === undefined || (Number.isInteger(v.every) && isValid(CADENCE, String(v.every))));
  return ok ? { dataset: v.dataset, repo: v.repo, first: v.first, source: v.source, script: v.script, node: v.node, ...(v.every === undefined ? {} : { every: v.every }) } : null;
}

/** The minutes a record asks; one older than #2261 asks the 5 every pull ran at. @param {Record} r */
const everyOf = (r) => r.every ?? LEGACY_PULL_MINUTES;

/** @param {string} dir @returns {Record | null} */
export const recordIn = (dir) => recordOfValue(readJson(path.join(dir, RECORD)));

/** The health's read (#1487): null where no pull is recorded; a record unreadable, not JSON or not a record throws its reason. @param {string} dir */
export function readRecord(dir) {
  const file = path.join(dir, RECORD);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null;
    throw error;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not JSON`);
  }
  const record = recordOfValue(value);
  if (!record) throw new Error(`${file} is not a pull's record`);
  return { record, at: fs.statSync(file).mtime.toISOString() };
}

/** Every live deployment of this machine that pulls `key`; an uninstalled or obsolete one's record is read as gone (#2420). @param {string} home @param {string} key */
function liveRecords(home, key) {
  return stateFolders(home).flatMap(({ dir, deployment }) => {
    const r = recordIn(dir);
    return r && r.dataset === key && !(deployment != null && installOf(home, deployment)?.removed) && !obsoleteOf(dir) ? [{ dir, record: r }] : [];
  });
}

/**
 * The dataset's one cadence (#2261): the shortest a live deployment here asks, `mine` read as its record will be.
 * @param {string} home @param {string} key @param {{ dir: string, record: Record | null }} mine
 */
export function cadenceOf(home, key, mine) {
  const others = liveRecords(home, key).filter((x) => path.resolve(x.dir) !== path.resolve(mine.dir));
  return Math.min(...[...others.map((x) => x.record), ...(mine.record?.dataset === key ? [mine.record] : [])].map(everyOf));
}

/** @param {string} home @param {string} key @returns {Target[]} */
export const targetsOn = (home, key) => liveRecords(home, key).map(({ dir, record: r }) => ({ file: journalFile(dir), repo: r.repo, first: r.first, source: r.source }));

/** @param {Machine} m */
const readCrontab = (m) => readCron({ crontab: m.crontab }, m.run);

/** @param {string} text */
const linesOf = (text) => text.split('\n').filter((l, i, all) => l !== '' || i < all.length - 1);

/** @param {string} line @returns {string | null} */
export const keyOfLine = (line) => OWN.exec(line)?.[1] ?? null;

/** @param {string} home @param {Entry} e */
export function cronLine(home, e) {
  const command = `PATH=${quote(jobEnv({ home, platform: 'linux' }).PATH)} ${quote(e.node)} ${quote(e.script)} --run ${e.key} >> ${quote(logOf(home, e.key))} 2>&1`;
  // cron reads a bare % as a newline.
  return `*/${e.every} * * * * ${command}  ${TAG}${e.key}`.replace(/%/g, '\\%');
}

/** @param {string} home @param {Entry} e */
const agentText = (home, e) =>
  renderAgent({ label: labelFor(e.key), program: [e.node, e.script, '--run', e.key], env: { ...jobEnv({ home, platform: 'darwin' }), HOME: home }, interval: e.every * 60, log: logOf(home, e.key) });

/** The datasets this machine's entries pull. @param {Machine} m @returns {string[]} */
function scheduled(m) {
  if (m.platform === 'linux') return [...new Set(linesOf(readCrontab(m)).flatMap((l) => keyOfLine(l) ?? []))];
  const dir = path.dirname(agentFile(m.home, labelFor('x')));
  const prefix = labelFor('');
  return (fs.existsSync(dir) ? fs.readdirSync(dir) : []).flatMap((n) => (n.startsWith(prefix) && n.endsWith('.plist') ? [n.slice(prefix.length, -'.plist'.length)] : []));
}

/** @param {Machine} m @param {Entry} e @returns {string[]} */
function putEntry(m, e) {
  if (m.platform === 'darwin') {
    if (!m.dry) fs.mkdirSync(path.dirname(logOf(m.home, e.key)), { recursive: true });
    const said = loadAgent({ home: m.home, label: labelFor(e.key), text: agentText(m.home, e), run: /** @type {any} */ (m.run), dry: m.dry });
    return said[0].startsWith('already there') ? [`the pull of ${e.key}: the LaunchAgent is ${said[0]}`] : said.map((l) => `${m.dry ? 'would: ' : ''}${l}`);
  }
  const before = readCrontab(m);
  const line = cronLine(m.home, e);
  const kept = linesOf(before).filter((l) => keyOfLine(l) !== e.key);
  const after = `${[...kept, line].join('\n')}\n`;
  if (linesOf(before).filter((l) => keyOfLine(l) === e.key).join('\n') === line) return [`the pull of ${e.key}: the crontab line is already there`];
  if (m.dry) return [`would write the crontab line: ${line}`];
  fs.mkdirSync(path.dirname(logOf(m.home, e.key)), { recursive: true });
  const r = m.run(m.crontab, ['-'], { input: after, timeout: 30_000 });
  if (r.status !== 0) throw new Error(`crontab - failed (${firstLine(r)})`);
  return [`the pull of ${e.key}: added to the crontab, every ${e.every} minutes`];
}

/** @param {Machine} m @param {string} key @returns {string[]} */
function dropEntry(m, key) {
  if (m.platform === 'darwin') return m.dry ? [`would remove the LaunchAgent ${labelFor(key)}`] : unloadAgent({ home: m.home, label: labelFor(key), run: /** @type {any} */ (m.run) });
  const before = readCrontab(m);
  const kept = linesOf(before).filter((l) => keyOfLine(l) !== key);
  if (m.dry) return [`would remove the crontab line of ${key}`];
  const r = m.run(m.crontab, ['-'], { input: kept.length ? `${kept.join('\n')}\n` : '', timeout: 30_000 });
  if (r.status !== 0) throw new Error(`crontab - failed (${firstLine(r)})`);
  return [`the pull of ${key}: its crontab line removed, no deployment here pulls it`];
}

/** The entry of `key` given to another live deployment's copy, as the removed one's copy may go with it. @param {Machine} m @param {string} key @param {string} dir */
function handOver(m, key, dir) {
  const heir = liveRecords(m.home, key).find((x) => path.resolve(x.dir) !== path.resolve(dir));
  return heir ? putEntry(m, { key, script: heir.record.script, node: heir.record.node, every: cadenceOf(m.home, key, { dir, record: null }) }) : [];
}

/** #1445 C4: the old dataset's entry may run this copy, which now refuses `--run <old>`. @param {Machine} m @param {Record | null} was @param {Record} now @param {string} dir */
const movedOff = (m, was, now, dir) => (was && was.dataset !== now.dataset ? handOver(m, was.dataset, dir) : []);

/**
 * This deployment's record written (`own`) or taken out (null), then its dataset's entry laid and every entry whose dataset
 * no live deployment here pulls removed. A second run changes nothing.
 * @param {{ dir: string, own: Record | null }} me @param {Machine} m @returns {string[]}
 */
export function reconcile(me, m) {
  const file = path.join(me.dir, RECORD);
  const was = recordIn(me.dir);
  const lines = [];
  if (me.own) {
    const record = me.own;
    if (JSON.stringify(was) !== JSON.stringify(record)) {
      if (!m.dry) {
        fs.mkdirSync(me.dir, { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
      }
      lines.push(`${m.dry ? 'would record' : 'recorded'} this deployment's pull of ${record.dataset} in ${file}`);
    }
    lines.push(...putEntry(m, { key: record.dataset, script: record.script, node: record.node, every: cadenceOf(m.home, record.dataset, { dir: me.dir, record }) }));
    lines.push(...movedOff(m, was, record, me.dir));
  } else if (was) {
    if (!m.dry) fs.rmSync(file, { force: true });
    lines.push(`${m.dry ? 'would take' : 'took'} this deployment's pull of ${was.dataset} out (${file})`, ...handOver(m, was.dataset, me.dir));
  }
  const mine = path.resolve(journalFile(me.dir));
  const live = (/** @type {string} */ key) => me.own?.dataset === key || targetsOn(m.home, key).some((t) => path.resolve(t.file) !== mine);
  for (const key of scheduled(m).filter((k) => !live(k))) lines.push(...dropEntry(m, key));
  return lines;
}

/** #2261: a rollback below 0.8.7, or a failed update to it: this deployment's record as an older release writes it, its dataset's entry at that release's 5 minutes. @param {Machine} m @param {string} dir */
function pullBack(m, dir) {
  const was = recordIn(dir);
  return was ? reconcile({ dir, own: { ...was, every: undefined } }, m) : [];
}

/**
 * The uninstall's step (#1340): this deployment's pull taken out before its copy goes; its dataset's entry handed to another
 * live deployment's copy, or removed. @param {{ home: string, deployment: string | null, run: Run, crontab?: string, dry?: boolean, platform?: 'linux' | 'darwin' }} o
 */
export function removePull({ home, deployment, run, crontab = 'crontab', dry = false, platform = platformOf() }) {
  return reconcile({ dir: stateDir(home, deployment), own: null }, { home, platform, run, crontab, dry });
}

/**
 * The words of the dataset's one live entry and its minutes, null where its schedule is another; or why there is none.
 * @param {{ home: string, key: string, mac: boolean, crontab: () => string | null, run: import('../lib/launchd.mjs').Run }} o @returns {{ words: string[], every: number | null } | string}
 */
function entryWords({ home, key, mac, crontab, run }) {
  if (mac) {
    const file = agentFile(home, labelFor(key));
    const agent = readAgent(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
    if (!agent) return `no LaunchAgent ${labelFor(key)}`;
    return agentState({ label: labelFor(key), run }).loaded ? { words: agent.program, every: agent.interval ? agent.interval / 60 : null } : `the LaunchAgent ${labelFor(key)} is not loaded`;
  }
  const live = linesOf(crontab() ?? '').filter((l) => keyOfLine(l) === key && !/^\s*#/.test(l));
  if (live.length !== 1) return live.length ? `${live.length} crontab lines for this dataset, where one belongs` : 'not in the crontab';
  const step = /^\*\/(\d+) \* \* \* \* /.exec(live[0]);
  return { words: shellWords(live[0]), every: step ? Number(step[1]) : null };
}

/** A crontab line's words as the shell reads them: single quotes and backslashes taken off (#1445 L6). @param {string} line */
export function shellWords(line) {
  /** @type {string[]} */
  const words = [];
  /** @type {string | null} */
  let word = null;
  for (const [t] of line.matchAll(/'[^']*'|\\.|\s+|[^\s'\\]+/g)) {
    if (/^\s/.test(t)) {
      if (word != null) words.push(word);
      word = null;
    } else word = (word ?? '') + (t.startsWith("'") ? t.slice(1, -1) : t.startsWith('\\') ? t.slice(1) : t);
  }
  return word == null ? words : [...words, word];
}

/**
 * The deployment check's verdict: ✅ the entry runs, at least as often as RT_JOURNAL_PULL_MIN asks; ⚠️ never installed
 * here; ❌ installed and broken since, or slower than the readers' freshness limit allows (#2261).
 * @param {{ home: string, deployment: string | null, key: string, mac: boolean, crontab: () => string | null, run: import('../lib/launchd.mjs').Run, fix: string, want?: number }} o
 * @returns {{ ok: boolean, note: string, warn?: true }}
 */
export function scheduleVerdict({ home, deployment, key, mac, crontab, run, fix, want = pullMinutes() }) {
  const record = recordIn(stateDir(home, deployment));
  if (!record) return { ok: true, warn: true, note: `not installed yet: ${fix}, or the update's machine step` };
  if (record.dataset !== key) return { ok: false, note: `recorded for another dataset than this deployment's: ${fix}` };
  const entry = entryWords({ home, key, mac, crontab, run });
  if (typeof entry === 'string') return { ok: false, note: `${entry}: ${fix}` };
  const script = entry.words.find((w) => w.endsWith(SCRIPT));
  if (!script || !fs.existsSync(script)) return { ok: false, note: `it runs ${script ?? 'no pull'}, which is not there: ${fix}` };
  if (entry.every == null || entry.every > want) return { ok: false, note: `it runs ${entry.every == null ? 'on another schedule' : `every ${entry.every} minutes`}, where RT_JOURNAL_PULL_MIN asks ${want}: the readers would find the copy stale: ${fix}` };
  return { ok: true, note: `every ${entry.every} minutes, one pull for ${targetsOn(home, key).length} deployment(s) of this machine on the same dataset` };
}

/** The dispatcher's worktree's copy, which follows origin/main, else this one. @param {NodeJS.ProcessEnv} env @param {string} home @param {string | null} deployment */
function runnerScript(env, home, deployment) {
  const root = productRoot(env);
  const checkout = primaryCheckout(root) ?? root;
  try {
    const there = path.join(placesOf({ env, home, checkout: () => checkout, deployment }).worktree, systemPrefix(env), SCRIPT);
    if (fs.existsSync(there)) return there;
  } catch {
    // No dispatcher's worktree to find: this copy runs it.
  }
  return path.join(systemRoot(), SCRIPT);
}

/**
 * The scheduled pull: one at a time per dataset, every live deployment's journal from one read per table.
 * @param {{ home: string, key: string, own: Target, count?: boolean, log?: (line: string) => void, token?: () => string, pullImpl?: typeof pull }} o
 */
export async function runPull({ home, key, own, count = false, log = console.log, token = gcloudToken, pullImpl = pull }) {
  fs.mkdirSync(stateRoot(home), { recursive: true });
  const fd = holdLock(lockOf(home, key));
  if (fd == null) {
    log(`SKIP  a pull of ${key} still runs: this one is left to the next`);
    return 0;
  }
  try {
    const targets = [own, ...targetsOn(home, key).filter((t) => path.resolve(t.file) !== path.resolve(own.file))].filter((t) => !obsoleteOf(path.dirname(t.file)));
    if (!targets.length) {
      log(`SKIP  ${new Date().toISOString()} every deployment here on ${key} is obsolete: no journal pulled`);
      return 0;
    }
    /** @type {string[]} */
    const said = [];
    const got = await pullImpl(targets, { token: token(), count, log: (l) => said.push(l) });
    const failed = [...got.failed, ...(got.refused ?? [])];
    for (const l of said.filter((x) => !x.startsWith('OK'))) log(l);
    log(`${failed.length ? 'FAIL' : 'OK  '}  ${new Date().toISOString()} ${targets.length} journal(s) from ${key}${failed.length ? `, failed: ${failed.join(', ')}` : ''}`);
    return failed.length ? 1 : 0;
  } finally {
    fs.closeSync(fd);
  }
}

const USAGE = `usage: node ${systemPrefix()}train/journal-pull-schedule.mjs --install [--dry-run] | --remove [--dry-run] | --back [--dry-run] | --run PROJECT.DATASET [--count]`;

/** This process's deployment and, where the journal is BigQuery, its dataset and target. @param {NodeJS.ProcessEnv} env @param {string} home */
function ownOf(env, home) {
  const settings = loadSettings({ env });
  if (googleCloudOff(settings)) return { deployment: settings.get('deployment') ?? null, key: null, target: null };
  const cfg = config();
  const deployment = cfg.deployment ?? null;
  return { deployment, key: `${cfg.project}.${cfg.dataset}`, every: pullMinutes(settings), target: { file: journalFile(stateDir(home, deployment)), repo: repoStamp(), first: deployment == null, source: pullSource() } };
}

/** @typedef {{ env?: NodeJS.ProcessEnv, run?: Run, platform?: 'linux' | 'darwin', log?: (line: string) => void }} Options */

/** @param {Options} o */
const withDefaults = ({ env = process.env, run = runner, platform = undefined, log = console.log }) => ({ env, run, platform, log, home: env.HOME?.trim() || os.homedir(), crontab: env.DISPATCH_CRONTAB?.trim() || 'crontab' });

/** @param {string} asked @param {boolean} count @param {ReturnType<typeof withDefaults>} o */
async function runCli(asked, count, { env, home, log }) {
  const me = ownOf(env, home);
  if (!me.target || me.key !== asked) {
    log(`FAIL  ${new Date().toISOString()} this copy's deployment pulls ${me.key ?? 'nothing (RT_GCP_PROJECT=none)'}, not ${asked}: node ${systemPrefix()}${SCRIPT} --install from the deployment that should pull it`);
    return 1;
  }
  return runPull({ home, key: asked, own: me.target, count, log });
}

/** @param {ReturnType<typeof ownOf>} me @param {NodeJS.ProcessEnv} env @param {string} home */
const recordOf = (me, env, home) => (me.target && me.key ? { dataset: me.key, repo: me.target.repo, first: me.target.first, source: me.target.source, script: runnerScript(env, home, me.deployment), node: nodeCommand(), every: me.every } : null);

/** @param {string} what @param {boolean} dry @param {ReturnType<typeof withDefaults>} o */
function scheduleCli(what, dry, { env, run, platform, log, home, crontab }) {
  if (readSwitch('TEST_REAL_HOME', env) && crontab === 'crontab' && run === runner) {
    log("the journal's pull: under a test, so no schedule is touched (DISPATCH_CRONTAB stands in for crontab)");
    return 0;
  }
  const m = { home, platform: platform ?? platformOf(), run, crontab, dry };
  const me = ownOf(env, home);
  const install = what === '--install';
  const own = install ? recordOf(me, env, home) : null;
  const lines = what === '--back' ? pullBack(m, stateDir(home, me.deployment)) : reconcile({ dir: stateDir(home, me.deployment), own }, m);
  if (install && !own) lines.push("the journal's pull: none, the journal is local here (RT_GCP_PROJECT=none)");
  for (const l of lines.length ? lines : ["the journal's pull: nothing to change"]) log(l);
  return 0;
}

/** @param {string[]} argv @returns {{ what: string, dry: boolean, key?: string, count: boolean } | null} */
function parsed([what, ...rest]) {
  if (what === '--run') return KEY.test(rest[0] ?? '') && rest.slice(1).join(' ') === (rest.length > 1 ? '--count' : '') ? { what, dry: false, key: rest[0], count: rest.length > 1 } : null;
  const dry = rest.join(' ') === '--dry-run';
  return ['--install', '--remove', '--back'].includes(what) && (dry || !rest.length) ? { what, dry, count: false } : null;
}

/** @param {string[]} argv @param {Options} [given] @returns {Promise<number>} */
export async function main(argv, given = {}) {
  const o = withDefaults(given);
  const a = parsed(argv);
  if (!a) {
    o.log(USAGE);
    return 2;
  }
  try {
    return a.key ? await runCli(a.key, a.count, o) : scheduleCli(a.what, a.dry, o);
  } catch (error) {
    o.log(`FAIL  ${a.key ? `${new Date().toISOString()} ` : ''}the journal's pull schedule: ${String(error instanceof Error ? error.message : error).split('\n')[0]}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
