// @ts-check
// #1063: a release check runs each repository on a machine of its own in the scratch folder, its service managers stood in, and
// reads yours only: your crontab, timers, LaunchAgents and Claude files byte for byte, before the run and after it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { compareVersions } from '../../ci/copy-refresh.mjs';
import { PROVIDER_ENV } from '../../lib/config.mjs';
import { readJson } from '../../lib/files.mjs';
import { loadSettings, localFilesOf, machinePath, NOT_SETTINGS, parseEnvLines, readIfThere } from '../../lib/settings.mjs';
import { sourceHost } from '../../lib/code-host/hosts.mjs';
import { jobCommands, MARK } from '../deployment.mjs';
import { gateAccounts } from './claude-accounts.mjs';
import { catalog } from '../../lib/plugin-settings.mjs';
import { NAME, redOf, tried } from './rehearsal-repos.mjs';

/**
 * @typedef {import('./rehearsal.mjs').Ctx} Ctx
 * @typedef {import('./rehearsal.mjs').Repo} Repo
 * @typedef {import('./rehearsal.mjs').Ran} Ran
 */

const DROPPED = /^(?:CLAUDE|ANTHROPIC|XDG_(?:CONFIG|DATA|STATE|CACHE)_HOME$|RT_CLAUDE_ACCOUNTS$|RT_LOCAL_SETTINGS_DIR$)/;
/** #1082: yours, which a release check's machine never inherits, your deployment's name among them (#1813); a test's own isolation (RT_TEST_*, *_OFF) it keeps, and the services' marker it sets itself (#2062). */
export const MOVED = Object.freeze([...NOT_SETTINGS.filter((n) => n.kind === 'stand-in').flatMap((n) => n.names).filter((k) => !/^RT_TEST_|_OFF$|^RT_SERVICES_STAND_IN$/.test(k)), 'RT_DEPLOYMENT']);
/** #1082: a release check's state made since #1063, whose every rung ran on the repository's own machine. */
export const MACHINE_MARK = 1063;
/** The stand-ins' own records, in the machine's HOME. */
const RECORDS = '.rehearsal-machine';
/** #871 F1: the wizard's lines that ask for a Claude sign-in, which the rehearsal never makes. */
export const SIGN_IN = /claude auth login|type \/login/;
/** The check's login item, read as the wizard's sign-in lines are. */
export const LOGIN = /^(?: {2}\S+ )?the Claude login: /;

/**
 * An isolated Claude profile in the scratch folder (#777): its own HOME and CLAUDE_CONFIG_DIR, so every Claude default, account,
 * trust, session hook and skill pointer lands there, and no provider or session variable of this one; gh, git and gcloud
 * read this machine's own config files where they are, never copied. A release check's is a whole machine (#1063): the stand-ins of
 * its HOME first on PATH, as dispatch.sh puts `$HOME/.local/bin` first too. @param {Ctx} c @param {Repo} repo @param {'profile' | 'teammate'} who
 */
export function profileEnv(c, repo, who) {
  const { env, home } = c.io;
  const config = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const gitGlobal = env.GIT_CONFIG_GLOBAL || [path.join(home, '.gitconfig'), path.join(config, 'git', 'config')].find((f) => fs.existsSync(f));
  const own = path.join(c.scratch, `${repo.name}.profiles`, who);
  const kept = Object.entries(env).filter(([k]) => !DROPPED.test(k) && !PROVIDER_ENV.test(k) && !(c.state?.check && MOVED.includes(k)));
  const gcloud = env.CLOUDSDK_CONFIG || path.join(home, '.config', 'gcloud');
  const bin = path.join(own, '.local', 'bin');
  const machine = c.state?.check ? { PATH: `${bin}${path.delimiter}${env.PATH ?? ''}`, DISPATCH_CRONTAB: path.join(bin, 'crontab'), RT_SERVICES_STAND_IN: '1' } : {};
  return { ...Object.fromEntries(kept), HOME: own, CLAUDE_CONFIG_DIR: path.join(own, '.claude'), GH_CONFIG_DIR: env.GH_CONFIG_DIR || path.join(config, 'gh'), ...(gitGlobal ? { GIT_CONFIG_GLOBAL: gitGlobal } : {}), CLOUDSDK_CONFIG: gcloud, ...machine };
}

/** @param {string} s */
const sq = (s) => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * #1147: the deployment's own settings file as the profile's wizard wrote it (the push's no in it), which cron's ticks and the watchdog
 * read on your HOME: the command that copies the lines yours lacks, their values never shown, or null when it lacks none.
 * @param {string} profile the profile's HOME @param {string} home yours @param {string} name the deployment's @returns {string | null}
 */
export function ticksLines(profile, home, name) {
  const [from, to] = [profile, home].map((h) => machinePath(h, localFilesOf(name)[0]));
  const read = (/** @type {string} */ f) => tried(() => new Map(parseEnvLines(readIfThere(f) ?? '', f, { quote: false }).map((l) => [l.name, l.value])));
  const yours = read(to);
  const lacking = [...(read(from) ?? [])].filter(([k, v]) => yours?.get(k) !== v).map(([k]) => k);
  if (!lacking.length) return null;
  return `(umask 077 && mkdir -p ${sq(path.dirname(to))} && grep -E ${sq(`^[[:space:]]*(export[[:space:]]+)?(${lacking.join('|')})[[:space:]]*=`)} ${sq(from)} >> ${sq(to)})`;
}

/** #1484: the first release whose update.mjs keeps the ticks' items on RT_TICKS_HOME and Claude's accounts on HOME. */
export const TICKS_HOME_SINCE = '0.7.36';

/** #1484: N's updater and N+1's machine step both run in the update and rollback rungs, so both must carry it. @param {Ctx} c @param {boolean} apart ticksApart's */
export const updateApart = (c, apart) => apart && compareVersions(String(c.state.system?.initial), TICKS_HOME_SINCE) >= 0;

/** update.mjs's env, with your own HOME as the ticks' where they run apart. @param {Ctx} c @param {NodeJS.ProcessEnv | undefined} env envOf's @param {boolean} apart */
export const updateEnv = (c, env, apart) => (updateApart(c, apart) ? { ...env, RT_TICKS_HOME: c.io.home } : env);

/** The update rung's words on the HOME it ran on, via the plugin. @param {Ctx} c @param {boolean} apart */
export const updateWhere = (c, apart) =>
  !apart ? '' : updateApart(c, apart) ? ", its ledger, health.json and the machine's settings files on your own HOME, where the ticks read them, Claude's accounts in the profile" : `, run on the profile's HOME as before #1484: v${c.state.system?.initial}'s update.mjs predates RT_TICKS_HOME`;

/** Each records in the machine's HOME and runs nothing: no line of its crontab, no timer, no LaunchAgent ever starts. */
const STAND_INS = Object.freeze({
  crontab: (/** @type {string} */ home) => `#!/bin/sh
tab=${sq(path.join(home, RECORDS, 'crontab'))}
case "$*" in
  -l) [ -f "$tab" ] || { echo "no crontab for this machine of the release check" >&2; exit 1; }; exec cat "$tab" ;;
  -) mkdir -p "\${tab%/*}" && exec cat >"$tab" ;;
  -r) exec rm -f "$tab" ;;
esac
echo "crontab: the release check's takes -l, - or -r, not $*" >&2
exit 1
`,
  systemctl: (/** @type {string} */ home) => `#!/bin/sh
units=${sq(path.join(home, '.config', 'systemd', 'user'))}
[ "$1" = --user ] && [ $# -ge 2 ] || { echo "systemctl: the release check's stands in for --user alone, not $*" >&2; exit 1; }
verb=$2
shift 2
unit=
for unit; do :; done
link="$units/timers.target.wants/$unit"
case "$verb" in
  show) echo Version=0 ;;
  is-system-running) echo running ;;
  daemon-reload | start | stop | restart | reset-failed) ;;
  is-enabled) if [ -L "$link" ]; then echo enabled; else echo disabled; exit 1; fi ;;
  is-active) if [ -L "$link" ]; then echo active; else echo inactive; exit 3; fi ;;
  enable)
    file="$units/$unit"
    [ -f "$file" ] || file="$units/\${unit%%@*}@.\${unit##*.}"
    [ -f "$file" ] || { echo "Failed to enable unit: Unit file $unit does not exist." >&2; exit 1; }
    mkdir -p "\${link%/*}" && ln -sfn "$file" "$link" ;;
  disable) rm -f "$link" ;;
  *) echo "systemctl: the release check's has no $verb" >&2; exit 1 ;;
esac
`,
  launchctl: (/** @type {string} */ home) => `#!/bin/sh
loaded=${sq(path.join(home, RECORDS, 'launchd'))}
on() { [ -f "$loaded" ] && grep -qxF -- "$1" "$loaded"; }
label=\${2##*/}
case "$1" in
  print)
    case "$2" in
      */*/*) on "$label" || { echo "Could not find service \\"$label\\" in this machine of the release check" >&2; exit 113; }; printf '%s = {\\n\\tstate = not running\\n}\\n' "$2" ;;
      *) printf '%s = {\\n}\\n' "$2" ;;
    esac ;;
  print-disabled) printf 'disabled services = {\\n}\\n' ;;
  enable | disable | kickstart) ;;
  bootstrap)
    label=$(basename "$3" .plist)
    on "$label" && { echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; }
    mkdir -p "\${loaded%/*}" && echo "$label" >>"$loaded" ;;
  bootout)
    on "$label" || { echo "Boot-out failed: 3: No such process" >&2; exit 3; }
    grep -vxF -- "$label" "$loaded" >"$loaded.next"
    mv "$loaded.next" "$loaded" ;;
  list) [ ! -f "$loaded" ] || cat "$loaded" ;;
  *) echo "launchctl: the release check's has no $1" >&2; exit 1 ;;
esac
`,
});

/** @param {string} name @param {string | undefined} dirs @param {string} skip */
const found = (name, dirs, skip) =>
  String(dirs ?? '')
    .split(path.delimiter)
    .filter((d) => d && path.resolve(d) !== skip)
    .map((d) => path.join(d, name))
    .find((f) => tried(() => (fs.accessSync(f, fs.constants.X_OK), true)));

export const OWN_MACHINE =
  "Each repository ran on a machine of its own (#1063): its HOME and Claude profile in the scratch folder, never signed in to Claude, and stand-ins of crontab, systemctl and launchctl first on its PATH, which record a crontab line, a timer or a LaunchAgent, are read back as recorded and run none of them. Your crontab, timers, LaunchAgents and Claude files are read, never written.";

/**
 * The stand-ins in the machine's `~/.local/bin`, and beside them the commands its scheduled jobs look for there, linked to where
 * yours are found. @param {string} home @param {NodeJS.ProcessEnv} env yours
 */
function layMachine(home, env) {
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  for (const [name, text] of Object.entries(STAND_INS)) {
    const file = path.join(bin, name);
    if (tried(() => fs.readFileSync(file, 'utf8')) !== text(home)) fs.writeFileSync(file, text(home));
    fs.chmodSync(file, 0o755);
  }
  for (const name of jobCommands(sourceHost.needs)) {
    const to = name === 'node' ? process.execPath : found(name, env.PATH, bin);
    if (to && !fs.lstatSync(path.join(bin, name), { throwIfNoEntry: false })) fs.symlinkSync(to, path.join(bin, name));
  }
}

/** Before each rung of a release check, as a rung may empty a profile: the repository's machine, and the teammate's once its rung made it. @param {Ctx} c @param {Repo} repo */
export function layMachines(c, repo) {
  if (!c.state.check) return;
  for (const who of /** @type {const} */ (['profile', 'teammate'])) {
    const home = String(profileEnv(c, repo, who).HOME);
    if (who === 'profile' || fs.existsSync(home)) layMachine(home, c.io.env);
  }
}

/** The `.claude.json` the trains read an account's trust from (train/conductor-worktree.mjs): the default account's beside it. @param {string} home @param {string} account */
const trustFile = (home, account) => path.join(path.resolve(account) === path.join(home, '.claude') ? home : account, '.claude.json');

/**
 * The person's "trust this folder?" in the machine's one account, where the trains read it; with `keys`, those taken back, as the
 * removal leaves the trust it never gave. @param {string} home @param {string[]} folders @param {string[]} [keys] @returns {string[]} the keys trusted
 */
export function trustOn(home, folders, keys) {
  const file = trustFile(home, path.join(home, '.claude'));
  const was = readJson(file, {}) ?? {};
  const projects = { ...was.projects };
  const named = keys ?? [...new Set(folders.flatMap((f) => [path.resolve(f), ...(fs.existsSync(f) ? [fs.realpathSync(f)] : [])]))];
  for (const k of named) {
    if (keys) delete projects[k];
    else projects[k] = { ...projects[k], hasTrustDialogAccepted: true };
  }
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ ...was, projects })}\n`, { mode: 0o600 });
  return named;
}

/** The check's ❌ lines but a release check's login item. @param {Ctx} c @param {Ran} r */
export const checkRed = (c, r) => redOf({ ...r, stdout: r.stdout.split('\n').filter((l) => !(c.state.check && LOGIN.test(l))).join('\n') });

/** @param {string} file */
export const digestOf = (file) =>
  tried(() => {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) return `link ${fs.readlinkSync(file)}`;
    const read = stat.isDirectory() ? path.join(file, 'SKILL.md') : file;
    return fs.existsSync(read) ? crypto.createHash('sha256').update(fs.readFileSync(read)).digest('hex') : 'a folder';
  }) ?? 'none';

/** @param {unknown} v @returns {unknown} */
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v);
/** A JSON text's content by its digest, whatever its keys' order; null for no text or no JSON. @param {string | null | undefined} text */
export const contentOf = (text) => (text == null ? null : tried(() => crypto.createHash('sha256').update(JSON.stringify(sorted(JSON.parse(text)))).digest('hex')));

/**
 * #1391: N's code keeps the rule of a skill a newer copy added (#827 L3), so a rollback leaves it; null: anything else differs.
 * @param {string | null} text the settings after the rollback @param {string | null | undefined} before their content before the update
 * @param {string[]} newer the skills N+1 ships and N does not @param {string} plugin @returns {string[] | null} the skills whose rule stayed
 */
export function rulesLeft(text, before, newer, plugin) {
  const value = tried(() => JSON.parse(String(text)));
  const rules = value?.skillOverrides;
  const left = newer.filter((n) => rules?.[n] === 'off' && rules?.[`${plugin}:${n}`] === 'on');
  if (!left.length || before == null) return null;
  const drop = new Set(left.flatMap((n) => [n, `${plugin}:${n}`]));
  const kept = Object.fromEntries(Object.entries(rules).filter(([k]) => !drop.has(k)));
  const rest = Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'skillOverrides'));
  const as = [{ ...rest, skillOverrides: kept }, ...(Object.keys(kept).length ? [] : [rest])];
  return as.some((v) => contentOf(JSON.stringify(v)) === before) ? left : null;
}

/** #1189: every path under a folder, each file's content and each link's target, as one digest. @param {string} dir */
function treeDigest(dir) {
  const hash = crypto.createHash('sha256');
  for (const rel of fs.readdirSync(dir, { recursive: true }).map(String).sort()) {
    const at = path.join(dir, rel);
    const stat = fs.lstatSync(at);
    hash.update(`${rel}\0${stat.isSymbolicLink() ? `link ${fs.readlinkSync(at)}` : stat.isDirectory() ? 'folder' : `file ${stat.size}`}\0`);
    if (stat.isFile()) hash.update(fs.readFileSync(at));
  }
  return hash.digest('hex');
}

/** #1189: a trust step in the owner's account adds a product's marketplace and the plugin's cache there. @param {string} account @param {string} name */
function pluginsOf(account, name) {
  const cache = path.join(account, 'plugins', 'cache');
  const entries = fs.existsSync(cache) ? fs.readdirSync(cache).map((n) => [`${name}: plugins/cache/${n}`, fs.lstatSync(path.join(cache, n)).isDirectory() ? treeDigest(path.join(cache, n)) : digestOf(path.join(cache, n))]) : [];
  return { [`${name}: plugins/known_marketplaces.json`]: digestOf(path.join(account, 'plugins', 'known_marketplaces.json')), ...Object.fromEntries(entries) };
}

/** @param {string} dir @param {string} parent */
export const inside = (dir, parent, rel = path.relative(parent, dir)) => !rel.startsWith('..') && !path.isAbsolute(rel);

/** #1063: your crontab's text, and each user unit, timer link and LaunchAgent of yours, by digest. @param {Ctx} c @returns {Record<string, string>} */
function scheduleOf(c) {
  const tab = c.io.run('crontab', ['-l']);
  /** @type {Record<string, string>} */
  const out = { 'your crontab': tab.status === 0 ? crypto.createHash('sha256').update(tab.stdout).digest('hex') : `none (exit ${tab.status})` };
  for (const rel of [path.join('.config', 'systemd', 'user'), path.join('.config', 'systemd', 'user', 'timers.target.wants'), path.join('Library', 'LaunchAgents')]) {
    for (const n of tried(() => fs.readdirSync(path.join(c.io.home, rel))) ?? []) out[`your ${path.join(rel, n)}`] = digestOf(path.join(c.io.home, rel, n));
  }
  return out;
}

/**
 * The owner's Claude files the plugin path leaves as they are (#777), read and never written: each account's settings,
 * skills, known marketplaces and plugin cache (#1189), byte for byte, and its trust of any folder in the scratch. `.claude.json` changes with every session of the owner's
 * own, so of it only that trust is read. Keys name the account and the file, no folder. A release check reads your schedule too. @param {Ctx} c @returns {Record<string, string>}
 */
function ownerFiles(c) {
  const { env, home } = c.io;
  const scratch = fs.realpathSync(c.scratch);
  /** @type {Record<string, string>} */
  const out = {};
  for (const a of gateAccounts(loadSettings({ env }), env)) {
    for (const f of ['settings.json', 'settings.local.json']) out[`${a.name}: ${f}`] = digestOf(path.join(a.dir, f));
    const skills = path.join(a.dir, 'skills');
    for (const n of fs.existsSync(skills) ? fs.readdirSync(skills) : []) out[`${a.name}: skills/${n}`] = digestOf(path.join(skills, n));
    const projects = readJson(trustFile(home, a.dir), {})?.projects ?? {};
    out[`${a.name}: the trust of the scratch folder`] = Object.keys(projects).filter((p) => projects[p]?.hasTrustDialogAccepted === true && inside(p, scratch)).length ? 'trusted' : 'none';
    Object.assign(out, pluginsOf(a.dir, a.name));
  }
  return c.state.check ? { ...out, ...scheduleOf(c) } : out;
}

/** @param {Record<string, string>} was @param {Record<string, string>} now */
export const changedIn = (was, now) => [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((k) => was[k] !== now[k]);

/**
 * Read before the first rung of each run, which is the run's baseline, and after it: the line, ✅ or ❌. A change between two
 * runs may be the owner's own or a tick of the rehearsal's dispatcher, so it is said (⚠️) and never fails a run.
 * @param {Ctx} c @param {'start' | 'end'} when @returns {string | null}
 */
export function untouched(c, when) {
  let now;
  try {
    now = ownerFiles(c);
  } catch (error) {
    return `${MARK.bad} the owner's Claude files could not be read: ${String(/** @type {Error} */ (error).message).split('\n')[0]}`;
  }
  const read = `the owner's ${c.state.check ? 'crontab, timers, LaunchAgents and ' : ''}Claude files (each account's settings, skills, plugin marketplaces and cache, and its trust of the scratch folder)`;
  if (when === 'start') {
    const since = c.state.untouched ? changedIn(c.state.untouched.files, now) : [];
    c.state.untouched = { at: c.io.now().toISOString(), files: now, between: since.length ? `${MARK.warn} ${read}, changed between runs (yours${c.state.check ? '' : ", or a tick of the rehearsal's dispatcher"}): ${since.join(', ')}` : undefined };
    return c.state.untouched.between ?? null;
  }
  const was = c.state.untouched ?? { at: c.io.now().toISOString(), files: now };
  const changed = changedIn(was.files, now);
  const line = `${read}, read at ${was.at.slice(11, 16)}`;
  const moved = tried(() => movedPlugins(c)) ?? [];
  if (moved.length) return `${MARK.bad} ${line}; the plugin's marketplace of ${moved.join(', ')} is a rehearsal's releases, as a tick of its dispatcher refreshed it (#950): from your own product, node rational-trains/lib/plugin-refresh.mjs --refresh --rollback`;
  return changed.length ? `${MARK.bad} ${line}, changed during this run: ${changed.join(', ')}` : `${MARK.ok} ${line}, byte-identical at its end (${Object.keys(now).length} read)`;
}

/** #957: the accounts of yours whose marketplace a rehearsal's pin moved, whichever run's tick moved it. @param {Ctx} c @returns {string[]} */
function movedPlugins(c) {
  const { marketplace } = catalog();
  const repoOf = (/** @type {string} */ account) => String(readJson(path.join(account, 'plugins', 'known_marketplaces.json'), {})?.[marketplace]?.source?.repo ?? '');
  return gateAccounts(loadSettings({ env: c.io.env }), c.io.env).filter((a) => NAME.test(repoOf(a.dir).split('/')[1] ?? '')).map((a) => a.name);
}
