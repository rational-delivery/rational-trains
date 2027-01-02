#!/usr/bin/env node
// @ts-check
// node train/setup/rehearsal.mjs --create --owner <login> [--count 2] [--initial v<x.y.z> --target v<x.y.z> [--from <candidate>] [--source <owner/repo>]]
//   | --install [--resume] [--via checkout|plugin] [--mode local,cloud] [--project <id>] [--yes proof,canary] [--from <url|path>] [--to v<x.y.z>]
//   | --release-check [--owner <login>] [--initial v<x.y.z>] [--target v<x.y.z>] [--from <candidate>] [--source <owner/repo>] [--walk v<x.y.z>,v<x.y.z>] [--train <N>]
//   | --delete --owner <login>; each [--scratch DIR].
//   Exit 0 done, 1 a rung ❌, 2 refused, 3 waiting for your terminal or your yes, 4 every other rung ✅ and the repositories it could not delete left for the owner, 64 usage
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';

import { COPY_FILE, SYSTEM_DIR } from '../../ci/copy-integrity.mjs';
import { compareVersions, versionAt } from '../../ci/copy-refresh.mjs';
import { conductorsDir, INSTALL_FILE, installOf, named, readJson, stateDir, stateRoot } from '../../lib/files.mjs';
import { labelOf } from '../../lib/launchd.mjs';
import { platformOf } from '../../lib/platform.mjs';
import { LOCKS, LOG as REFRESH_LOG } from '../../lib/plugin-refresh.mjs';
import { PIN_FILE, PINNED_START_SINCE } from '../../lib/pin.mjs';
import { pluginVersion } from '../../lib/plugin-version.mjs';
import { AFTER_LOG } from '../../lib/session-hook.mjs';
import { ENV_FILE, isMainModule, localFilesOf, MACHINE_NAMES, machinePath, OLD_MACHINE_NAMES, PRODUCT_FILE } from '../../lib/settings.mjs';
import { SKILLS_HOST } from '../../lib/skills.mjs';
import { copyPrefix, systemRoot } from '../../lib/system-root.mjs';
import { ledgerFile, readLedger } from '../../lib/update-migrations.mjs';
import { ghText } from '../../lib/code-host/github/gh/run.mjs';
import { noLogin, withoutApp } from '../../lib/code-host/github/person.mjs';
import { outboxDir, tokenFile } from '../../quality/telemetry.mjs';
import { MARK, notesFileOf, watchdogTimer } from '../deployment.mjs';
import { manualStep } from '../manual-step.mjs';
import { isHealthHold, PAUSED } from '../dispatch-pause.mjs';
import { systemRepository } from '../release-artifact.mjs';
import { ENV_EXAMPLE, KEPT } from '../uninstall.mjs';
import { directionOff, outOf } from '../wizard-changes.mjs';
import { HEALTH_FILE, VERDICTS } from '../update-health.mjs';
import { catalog, CLAUDE_SETTINGS, copyRelease, enables, hasPointers, pinnedSource, readClaudeSettings, ruledIn, skillsIn, teammateSteps } from '../../lib/plugin-settings.mjs';
import { argsOf, misused, modeRefusal, stateRefusal, tagOf, USAGE, versionRefusal, VIAS, walkOf, walkRefusal } from './rehearsal-args.mjs';
import { changedIn, checkRed, contentOf, digestOf, inside, layMachines, LOGIN, MACHINE_MARK, OWN_MACHINE, profileEnv, rulesLeft, SIGN_IN, ticksLines, trustOn, untouched, updateApart, updateEnv, updateWhere } from './rehearsal-machine.mjs';
import { bad, carried, carryOn, create, deleteOf, deleteReleases, failedWhole, follow, gh, lastLine, leftBefore, leftIn, NAME, notesMoved, ok, otherOwner, OWED, owedOf, PREFIX, recordOwed, rehearses, repoAct, runTool, sayOwed, TEAMMATES, staged, toMain, tried, urlOf, WAIT, waiting, wizardCommits } from './rehearsal-repos.mjs';
import { laidForMate, lastRungsOf, moveRung, offPin, pinLeft, releaseToReach, releaseToStart, startRung, startsPinned } from './rehearsal-pin.mjs';
import { pathsOf, reportOf, standInOf, writeReport } from './rehearsal-report.mjs';
import { installedIn, sessionOf, trust } from './rehearsal-session.mjs';
import { BRIDGE_WALK, HOOKS, WALK, WALK_RUNGS } from './rehearsal-walk.mjs';
import { fileTrain } from './steps/95-proof.mjs';

export const STATE = 'rehearsal.json';
const CANARY = Object.freeze({ short: 'Canary', goal: "The rehearsal's canary: two generated cars as one cart, ridden by the dispatcher to arrived and read back by ride-check.mjs.", kind: /** @type {const} */ ('cart'), lanes: '1, one car after the other', later: 'the canary carries its two cars' });
const LOCAL_RUNGS = Object.freeze(['canary', 'telemetry', 'ride-check']);
const NAMES = [MACHINE_NAMES, OLD_MACHINE_NAMES];
const RUNGS = Object.freeze(['clone', 'bootstrap', 'merge', 'wizard', 'conf', 'machine', 'check', 'proof', ...LOCAL_RUNGS]);
const PLUGIN_RUNGS = Object.freeze(['clone', 'plugin', 'bootstrap', 'merge', 'wizard', 'conf', 'teammate', 'machine', 'check', 'proof', ...LOCAL_RUNGS]);
const LINE_RUNGS = Object.freeze(['update', 'health', 'remove']);
/** #957: what needs a person's ticks or a ride, left out of --release-check. */
const UNCHECKED = Object.freeze(['proof', 'canary', 'ride-check']);
const TEAMMATE = 'teammate';
const HANDED = Object.freeze(['HOME', 'CLAUDE_CONFIG_DIR', 'GH_CONFIG_DIR', 'GIT_CONFIG_GLOBAL', 'CLOUDSDK_CONFIG']);
const THEIRS = Object.freeze(['cloud', 'machine-install']);
const PAST_DRAFT = Object.freeze(['ready', 'running', 'arrived', 'closed']);
const WHO = /** @type {const} */ (['profile', 'teammate']);
const NODE = /^node(?:\.exe)?$/;

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string }} Ran
 * @typedef {{ run: (file: string, args: string[], o?: { cwd?: string, input?: string, timeoutMs?: number, env?: NodeJS.ProcessEnv }) => Ran, gh: (args: string[], input?: string) => string,
 *   say: (line: string) => void, ask: (question: string) => Promise<string>, tty: boolean, now: () => Date, home: string, env: NodeJS.ProcessEnv, platform: string,
 *   tool: (system: string, rel: string) => string[], copy: () => string | null, manualStep: typeof manualStep }} Io copy: the product's prefix where this system is a product's copy (#1100)
 * @typedef {{ owner: string, name: string }} Owed a repository left for its owner to delete
 * @typedef {{ mark: string, at: string, text: string, took?: number }} Rung took: its seconds (#1983)
 * @typedef {'checkout' | 'plugin'} Via
 * @typedef {{ name: string, tasks: { number: number, touches: string }[], mode?: 'local' | 'cloud', via?: Via, rungs: Record<string, Rung>, wait?: string[], presented?: boolean,
 *   canary?: number, ready?: boolean, lines?: Record<string, string[]>, plugin?: { root: string, version: string }, removal?: { done: string[] }, start?: { done: string[] },
 *   settings?: Record<string, string>, parsed?: string | null, walk?: boolean, line?: boolean, injected?: { sha: string, over: string }, trusted?: string[] }} Repo line: installed at the last of the line before (#1983); settings: its settings files' digests before the update, parsed: its .claude/settings.json's content then (#1092); walk: the bridge walk's (#958); trusted: the folders its own machine's account trusts (#1063)
 * @typedef {{ from?: string, why?: string, same?: boolean }} Line the last of the line before, which a repository walks, or why none does (#1983)
 * @typedef {{ name: string, repo: string, dir: string, initial: string, target: string, real?: string, commit?: string, built?: string, walk?: string[], line?: Line, deleted?: string, owed?: string, uncommitted?: string }} System the rehearsal's own N and N+1 of the system (#781, #957), and the bridge walk's releases (#958); real: the candidate's own version where target, the number it is rehearsed under, is another (#2561); commit: the candidate's head (#1247); built: the commit N+1 was built from, once the candidate moved in its notes alone (#1422); owed: why the check could not delete it, left for the owner (#1095); uncommitted: what of the candidate's checkout N+1 left out (#1813)
 * @typedef {{ from: string, to: string, files: string[] } | { why: string }} Moved
 * @typedef {{ date: string, owner: string, project?: string | null, repos: Repo[], report?: string, via?: Via, system?: System, check?: boolean, created?: boolean, machine?: number,
 *   untouched?: { at: string, files: Record<string, string>, line?: string, between?: string }, left?: Owed[], steps?: Step[] }} State machine: a release check's MACHINE_MARK (#1082); left: what earlier checks could not delete, steps: the manual steps that name what is owed (#2334)
 * @typedef {{ title: string, names: string[], train?: number, id?: string }} Step id: once it is in the journal
 * @typedef {{ io: Io, scratch: string, state: State, resume: boolean, yes: Set<string>, project: string | null, from: string | null, to: string | null, checked: Map<string, string[]>, save: () => void }} Ctx
 * @typedef {{ mark: string, text: string, lines?: string[] }} Said
 * @typedef {import('./rehearsal-args.mjs').Args} Args
 * @typedef {import('./rehearsal-args.mjs').Plan} Plan
 * @typedef {Plan & { walk: string[], source: string | null, moved: Moved | null, left: Owed[] }} Started
 */

/** Every call here, and every tool it starts, is the person's: the repositories are theirs, where no App is installed (#2967). @returns {Io} */
export const rehearsalIo = () => ({
  run: (file, args, { cwd, input, timeoutMs = 10 * 60_000, env } = {}) => {
    const r = spawnSync(file, args, { cwd, input, env: withoutApp(env ?? process.env), encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
    return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  },
  gh: (args, input) => ghText(args, input, { as: 'person' }),
  say: (line) => console.log(line),
  ask: async (question) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      return (await rl.question(question)).trim();
    } finally {
      rl.close();
    }
  },
  tty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  now: () => new Date(),
  home: os.homedir(),
  env: process.env,
  platform: platformOf(),
  tool: (system, rel) => (rel.endsWith('.sh') ? [path.join(system, rel)] : [process.execPath, path.join(system, rel)]),
  copy: () => tried(() => copyPrefix()),
  manualStep,
});

/** @param {string} arg */
const quoted = (arg) => (/^[A-Za-z0-9_./=:@%+,-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`);
/** A removal's result, read back: null once gone. @param {Ran} r @param {boolean} still */
const lastOf = (r, still) => (still ? `exit ${r.status}: ${lastLine(r)}` : null);
const CONDUCTORS = "the conductors' folder";
const resume = (/** @type {Ctx} */ c) => (c.state.check ? '--release-check again' : '--install --resume');
/** #957: a release check's repository has its own channel. @param {Ctx} c @param {Repo} repo @returns {Via | undefined} */
const viaOf = (c, repo) => repo.via ?? c.state.via;
/** @param {Ran} r @returns {any} the JSON object a --json run prints last */
const jsonOf = (r, at = r.stdout.search(/^\{/m)) => (at < 0 ? null : tried(() => JSON.parse(r.stdout.slice(at))));

/**
 * The terminal's commands and the ❌ lines of the steps that are the person's.
 * @param {any} got @param {string} [prefix] @param {readonly string[]} [ids] @param {string} [where] @returns {string[]}
 */
const waitOf = (got, prefix = '', ids = THEIRS, where = prefix ? `, in its profile: ${prefix}claude` : '') =>
  got.steps
    .filter((/** @type {any} */ s) => ids.includes(s.id))
    .flatMap((/** @type {any} */ s) => [
      ...s.commands.filter((/** @type {any} */ x) => x.kind !== 'yes' && !String(x.result).startsWith('ran')).map((/** @type {any} */ x) => `${x.kind === 'person' ? '(yours alone) ' : ''}${prefix}${x.argv.map(quoted).join(' ')}`),
      ...s.lines.filter((/** @type {any} */ l) => l.mark === MARK.bad).map((/** @type {any} */ l) => `(to do${where}) ${l.text}`),
    ]);

export { profileEnv };
/** #1063: a release check's every repository on its own machine. @param {Ctx} c @param {Repo} repo @returns {NodeJS.ProcessEnv | undefined} */
const envOf = (c, repo) => (c.state.check || viaOf(c, repo) === 'plugin' ? profileEnv(c, repo, 'profile') : undefined);
/** Where a tool run on envOf keeps its ledger and state; `update`: where update.mjs keeps them (#1484). @param {Ctx} c @param {Repo} repo */
const homeOf = (c, repo, update = false) => (update && updateApart(c, ticksApart(c, repo)) ? c.io.home : String(envOf(c, repo)?.HOME ?? c.io.home));
/**
 * #828: cron runs the dispatcher's ticks on your own HOME, so what reads or drives the train's state runs there too, Claude's
 * profile still isolated; a release check's machine has no ticks of yours. @param {Ctx} c @param {Repo} repo @returns {NodeJS.ProcessEnv | undefined}
 */
const ticksEnv = (c, repo, env = envOf(c, repo)) => env && (c.state.check ? env : { ...env, HOME: c.io.home });
/** #1098: via the plugin the ticks' machine is yours, apart from the profile. @param {Ctx} c @param {Repo} repo */
const ticksApart = (c, repo) => !c.state.check && viaOf(c, repo) === 'plugin';
/** The check, its ticks' items read on your own HOME where they run apart (#1098). @param {Ctx} c @param {Repo} repo */
const checkArgs = (c, repo) => ['--check', '--root', path.join(c.scratch, repo.name), ...(ticksApart(c, repo) ? ['--ticks-home', c.io.home] : [])];
/** The person's terminal gets the same profile. @param {Ctx} c @param {Repo} repo */
const handoff = (c, repo, env = envOf(c, repo)) => (env ? `env ${HANDED.filter((k) => env[k]).map((k) => `${k}=${quoted(String(env[k]))}`).join(' ')} ` : '');
/** @param {Ctx} c @param {Repo} repo @param {string} rel @param {string[]} args @param {{ timeoutMs?: number, env?: NodeJS.ProcessEnv }} [o] */
const tool = (c, repo, rel, args, o = {}) => {
  const dir = path.join(c.scratch, repo.name);
  return runTool(c, path.join(dir, SYSTEM_DIR), rel, args, { cwd: dir, env: envOf(c, repo), ...o });
};
/** ride-check's states rung, from the journal. @param {Ctx} c @param {Repo} repo */
const statesOf = (c, repo) => tool(c, repo, 'train/ride-check.mjs', ['--train', String(repo.canary)], { env: ticksEnv(c, repo) }).stdout.match(/^(\S+) states: (.*)$/m);
/** @param {Ctx} c @param {Repo} repo @param {string[]} args */
const git = (c, repo, args) => c.io.run('git', ['-C', path.join(c.scratch, repo.name), ...args], { env: envOf(c, repo) });
/** The version the plugin must install: --to's, else its source's own. @param {Ctx} c */
const underTest = (c) => (c.to ? c.to.replace(/^v/, '') : pluginVersion(c.from && fs.existsSync(c.from) ? c.from : systemRoot()).version);

/** What of the system a checkout still holds. @param {string} dir @param {string[]} skills @param {import('../../lib/plugin-settings.mjs').Catalog} cat */
function checkoutLeft(dir, skills, cat) {
  const settings = tried(() => readClaudeSettings(dir));
  const keys = /** @type {[string, string][]} */ ([['extraKnownMarketplaces', cat.marketplace], ['enabledPlugins', cat.key]]).filter(([k, v]) => settings?.[k] && Object.hasOwn(settings[k], v));
  return [
    ...pinLeft(dir),
    ...[SYSTEM_DIR, COPY_FILE, ENV_EXAMPLE, ...skills.map((n) => `${SKILLS_HOST}${n}`)].filter((rel) => fs.lstatSync(path.join(dir, rel), { throwIfNoEntry: false })),
    ...keys.map(([k, v]) => `${CLAUDE_SETTINGS}'s ${k}.${v}`),
    ...(settings ? ruledIn(settings, cat) : []).map((n) => `${CLAUDE_SETTINGS}'s skillOverrides.${n} and ${cat.plugin}:${n}`),
  ].map((x) => `${path.basename(dir)}: ${x}`);
}

/** What of the plugin an isolated profile still holds. @param {string} who @param {string} config @param {string[]} skills @param {import('../../lib/plugin-settings.mjs').Catalog} cat */
function profileLeft(who, config, skills, cat) {
  const plugins = path.join(config, 'plugins');
  return [
    ...(readJson(path.join(plugins, 'known_marketplaces.json'), {})?.[cat.marketplace] ? [`the marketplace ${cat.marketplace}`] : []),
    ...(readJson(path.join(plugins, 'installed_plugins.json'), {})?.plugins?.[cat.key]?.length ? [`the installation of ${cat.key}`] : []),
    ...[path.join(plugins, 'cache', cat.marketplace), path.join(plugins, 'data', cat.key.replace(/[^\w-]/g, '-')), ...skills.map((n) => path.join(config, 'skills', n))].filter((p) => fs.lstatSync(p, { throwIfNoEntry: false })),
  ].map((x) => `the ${who} profile: ${x}`);
}

/** The check's items of `groups`, its own lines as `  <mark> <item>`. @param {string} text @param {string[]} groups */
function itemsIn(text, groups) {
  let group = '';
  return text.split('\n').flatMap((line) => {
    if (line && !line.startsWith(' ')) group = line.trim();
    const m = /^ {2}(\S+) (.*)$/.exec(line);
    return m && groups.includes(group) ? [{ mark: m[1], text: m[2] }] : [];
  });
}

/**
 * #1098: via the plugin the machine install is read on your own HOME, as cron runs the ticks, and its trust lines are your own
 * account's, its folders made there first; the rest stays the profile's. @param {Ctx} c @param {Repo} repo @param {any} got @returns {string[] | null}
 */
function handed(c, repo, got) {
  if (!ticksApart(c, repo)) return waitOf(got, handoff(c, repo));
  const dir = path.join(c.scratch, repo.name);
  fs.mkdirSync(conductorsDir(c.io.home, repo.name), { recursive: true });
  const ticks = jsonOf(tool(c, repo, 'train/setup/wizard.mjs', ['--only', 'machine-install', '--dry-run', '--answers', path.join(c.scratch, `${repo.name}.answers.json`), '--json', '--root', dir], { env: ticksEnv(c, repo) }));
  if (!ticks?.steps) return null;
  const profile = THEIRS.filter((id) => id !== 'machine-install');
  const lines = ticksLines(homeOf(c, repo), c.io.home, repo.name);
  return [...waitOf(got, handoff(c, repo), profile), ...(lines ? [lines] : []), ...waitOf(ticks, '', ['machine-install'], ', in your own account, as cron runs the ticks')];
}

/** #1097: on a resume the clone's own file has settled the journal, so the question is no longer open. @param {any} plan @param {Set<string>} open */
function cloudOffered(plan, open) {
  const factsOf = (/** @type {string} */ id) => plan.steps.find((/** @type {any} */ s) => s.id === id)?.facts ?? {};
  return open.has('deployment.journal') || (factsOf('machine').cloud === true && factsOf('cloud').mode === 'cloud');
}

/** @type {Record<string, (c: Ctx, repo: Repo) => Promise<Said> | Said>} */
const STEPS = {
  clone: (c, repo) => {
    if (fs.existsSync(path.join(c.scratch, repo.name, '.git'))) {
      const origin = git(c, repo, ['config', '--get', 'remote.origin.url']).stdout.trim();
      return origin === urlOf(c.state, repo) ? ok('the scratch clone is there') : bad(`${path.join(c.scratch, repo.name)} is no clone of this rehearsal's repository: remove it, then ${resume(c)}`);
    }
    const r = c.io.run('git', ['clone', '-q', urlOf(c.state, repo), path.join(c.scratch, repo.name)], { env: envOf(c, repo) });
    return r.status === 0 ? ok('cloned from GitHub') : bad(`git clone: ${lastLine(r)}`);
  },
  plugin: (c, repo) => {
    const dir = path.join(c.scratch, repo.name);
    const env = profileEnv(c, repo, 'profile');
    const config = String(env.CLAUDE_CONFIG_DIR);
    fs.rmSync(String(env.HOME), { recursive: true, force: true });
    fs.mkdirSync(config, { recursive: true, mode: 0o700 });
    const cat = catalog();
    // #957: the rehearsal's releases on GitHub at N's tag, the source the pin names, so only the update's pin moves it.
    const sys = c.state.system;
    for (const args of [['plugin', 'marketplace', 'add', sys ? `${sys.repo}@v${sys.initial}` : (c.from ?? systemRoot())], ['plugin', 'install', cat.key, '--scope', 'project']]) {
      const r = c.io.run('claude', args, { cwd: dir, env });
      if (r.status !== 0) return bad(`claude ${args.slice(0, 3).join(' ')}: ${lastLine(r)}`);
    }
    const got = installedIn(c, dir, env);
    if (typeof got === 'string') return bad(got);
    const { at } = got;
    const [version, want] = [got.version, underTest(c)];
    if (version == null || version !== want) return bad(`the installed plugin is ${version ?? 'of no version'}, the version under test ${want ?? 'not read'}`);
    const changed = git(c, repo, ['status', '--porcelain', '--untracked-files=all']).stdout.split('\n').filter(Boolean).map((l) => l.slice(3));
    const other = changed.filter((f) => f !== CLAUDE_SETTINGS);
    if (other.length) return bad(`the clone has changes besides ${CLAUDE_SETTINGS} (${other.join(', ')}): bootstrap installs into a clean tree only`);
    const settings = changed.length ? settingsFor(c, repo, at, version) : 'already committed';
    if (typeof settings !== 'string') return settings;
    repo.plugin = { root: at, version };
    return ok(`${cat.key} ${version} installed at project scope in an isolated profile, ${CLAUDE_SETTINGS} ${settings}`);
  },
  bootstrap: (c, repo) => {
    const plugin = viaOf(c, repo) === 'plugin';
    const from = plugin ? repo.plugin?.root : systemRoot();
    if (!from || !fs.existsSync(path.join(from, 'train', 'setup', 'bootstrap.mjs'))) return bad(`the installed plugin's folder holds no train/setup/bootstrap.mjs (${from ?? 'the plugin rung has not run'})`);
    const missing = releaseToStart(c, repo);
    if (missing) return bad(missing);
    const r = boot(c, repo, from);
    if (r.status !== 0) return failedWhole(c, repo, r, 'bootstrap.mjs');
    const off = offPin(c, repo, String(fromOf(c, repo)));
    return off ? bad(off) : ok(`${r.stdout.match(/^committed on .*$/m)?.[0] ?? 'committed'}, the labels made${plugin ? ", by the installed plugin's bootstrap" : ''}${startsPinned(c, repo) ? ', on a pin' : ''}`);
  },
  merge: (c, repo) => {
    const branch = git(c, repo, ['branch', '--list', `${SYSTEM_DIR}/install-*`, '--format=%(refname:short)']).stdout.trim().split('\n')[0];
    if (!branch) return bad("the clone has no bootstrap's install branch");
    const why = toMain((args) => git(c, repo, args), branch);
    return why ? bad(why) : ok(`${branch} merged into main, pushed`);
  },
  wizard: (c, repo) => {
    const dir = path.join(c.scratch, repo.name);
    const planned = tool(c, repo, 'train/setup/wizard.mjs', ['--plan', '--json', '--root', dir]);
    const plan = jsonOf(planned);
    if (!plan) return bad(`wizard.mjs --plan printed no plan (exit ${planned.status}: ${lastLine(planned)})`);
    const open = new Set(plan.steps.flatMap((/** @type {any} */ s) => s.questions.map((/** @type {any} */ q) => q.name)));
    if (repo.mode === 'cloud' && !cloudOffered(plan, open)) return bad('cloud mode is not offered: gcloud signed in with the project first (README step 1), then --install --resume');
    /** @type {Record<string, string>} */
    const wanted = {
      'deployment.RT_DEPLOYMENT': repo.name,
      'deployment.journal': String(repo.mode),
      'telemetry.sync': 'yes',
      'machine-install.push': 'no',
      'machine-install.follows': followsOf(repo),
      ...(repo.mode === 'cloud' && c.project ? { 'deployment.RT_GCP_PROJECT': c.project } : {}),
      ...(viaOf(c, repo) === 'plugin' ? { 'plugin.register': 'yes' } : {}),
    };
    const file = path.join(c.scratch, `${repo.name}.answers.json`);
    fs.writeFileSync(file, `${JSON.stringify(Object.fromEntries(Object.entries(wanted).filter(([k]) => open.has(k))))}\n`, { mode: 0o600 });
    const ran = tool(c, repo, 'train/setup/wizard.mjs', ['--answers', file, '--json', '--root', dir]);
    const got = jsonOf(ran);
    if (!got) return bad(`wizard.mjs --answers printed no report (exit ${ran.status}: ${lastLine(ran)})`);
    const all = got.steps.filter((/** @type {any} */ s) => ![...THEIRS, 'check', 'proof'].includes(s.id)).flatMap((/** @type {any} */ s) => s.lines.filter((/** @type {any} */ l) => l.mark === MARK.bad).map((/** @type {any} */ l) => `${s.id}: ${l.text}`));
    // #1063: a release check's machine is never signed in either, and nothing it runs needs it: those lines are listed, never a wait.
    const unsigned = c.state.check ? all.filter((l) => SIGN_IN.test(l)) : [];
    const red = all.filter((l) => !unsigned.includes(l));
    // #871 F1: nothing signs in to the isolated profile, by design, so its sign-in is the person's, read back on --resume.
    if (red.length && viaOf(c, repo) === 'plugin' && red.every((l) => SIGN_IN.test(l))) return waiting(`waiting for your terminal: the isolated profile's sign-in to Claude, yours alone (the rehearsal never signs in): ${handoff(c, repo)}claude auth login, then ${resume(c)}`);
    if (red.length) return bad(`${red[0]}${red.length > 1 ? ` (and ${red.length - 1} more)` : ''}`);
    repo.wait = waitOf(got, handoff(c, repo));
    if (unsigned.length) (repo.lines ??= {}).wizard = unsigned;
    return ok(`every step before the machine is ✅ or ➖${unsigned.length ? `, but the sign-in to Claude of the repository's own machine, which a release check never makes: ${unsigned.length} line(s), listed below` : ''}`);
  },
  conf: (c, repo) => {
    const dir = path.join(c.scratch, repo.name);
    const notes = notesFileOf(dir);
    // #1062: the wizard registers the plugin by default on a checkout too, so its settings file rides every channel's commit.
    const files = [PRODUCT_FILE, ...[notes, CLAUDE_SETTINGS].filter((f) => fs.existsSync(path.join(dir, f))), ...directionOff((args) => outOf(git(c, repo, args)), dir).flatMap((o) => (o.state === 'uncommitted' ? [o.file] : []))];
    const first = carried((args) => git(c, repo, args), files, `${PRODUCT_FILE}: the wizard's answers`);
    if ('mark' in first) return first;
    // The machine step offers the dispatcher only once the wizard's files are on origin/main: its commands are read again. #592
    const read = () => jsonOf(tool(c, repo, 'train/setup/wizard.mjs', ['--answers', path.join(c.scratch, `${repo.name}.answers.json`), '--json', '--root', dir]));
    let again = read();
    // #2371: an older release's wizard lays its own words over what the candidate's bootstrap laid, and offers to commit them; the candidate's own offer stays its machine rung's ❌.
    const own = again && c.state.system && copyIn(c, repo) !== c.state.system.target ? wizardCommits(again) : [];
    const second = own.length ? carried((args) => git(c, repo, args), own, "Rational Trains: the wizard's facts") : null;
    if (second && 'mark' in second) return second;
    if (second) again = read();
    if (!again) return bad('wizard.mjs --answers, run again after the push, printed no report');
    const wait = handed(c, repo, again);
    if (!wait) return bad('wizard.mjs --only machine-install --dry-run, on your own HOME where cron runs the ticks, printed no report');
    repo.wait = wait;
    return ok(`${files.join(' and ')} ${first.fresh ? 'committed alone' : 'already committed'}${own.length ? `, then ${own.join(' and ')}, which the clone's own wizard offers to commit as its own` : ''}, pushed to main`);
  },
  teammate: (c, repo) => {
    const dir = path.join(c.scratch, `${repo.name}.teammate`);
    const env = profileEnv(c, repo, 'teammate');
    const config = String(env.CLAUDE_CONFIG_DIR);
    for (const d of [dir, String(env.HOME)]) fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(config, { recursive: true, mode: 0o700 });
    const cloned = c.io.run('git', ['clone', '-q', urlOf(c.state, repo), dir], { env });
    const unlaid = cloned.status === 0 ? laidForMate(c, dir, env) : `git clone: ${lastLine(cloned)}`;
    if (unlaid) return bad(unlaid);
    const cat = catalog();
    let settings;
    try {
      settings = readClaudeSettings(dir);
    } catch (error) {
      return bad(String(/** @type {Error} */ (error).message).split('\n')[0]);
    }
    if (!enables(settings, cat) || !settings?.extraKnownMarketplaces?.[cat.marketplace]) return bad(`the fresh clone's ${CLAUDE_SETTINGS} does not register ${cat.marketplace} and enable ${cat.key}`);
    const source = pinnedSource(settings, cat);
    if (!source) return bad(`the fresh clone's ${CLAUDE_SETTINGS} registers ${cat.marketplace} as ${JSON.stringify(settings.extraKnownMarketplaces[cat.marketplace])}, no GitHub repository a teammate can add`);
    // #871 F2, #1064: a teammate's acts, the folder's trust, then the README's two commands; no --plugin-dir, no cache of the first profile.
    trust(dir, env);
    const steps = teammateSteps(cat, source);
    for (const [command, ...args] of steps) {
      const r = c.io.run(command, args, { cwd: dir, env });
      if (r.status !== 0) return bad(`${[command, ...args].join(' ')}: ${lastLine(r)}`);
    }
    const tree = treeOf(c, repo, dir, env);
    if (typeof tree !== 'string') return tree;
    const session = sessionOf(c, dir, env);
    if (typeof session === 'string') return bad(session);
    const copy = tried(() => copyRelease(path.join(dir, SYSTEM_DIR)));
    const held = fs.existsSync(path.join(dir, PIN_FILE)) ? 'laid release' : 'copy';
    if (session.version !== copy) return bad(`the teammate's plugin is ${session.version || 'of no version'}, the clone's ${held} ${copy ?? 'of no release'}: the plugin outruns the ${held}`);
    return ok(`a fresh clone in a second, empty profile, its folder trusted, then the teammate's two commands, ${steps.map((s) => s.join(' ')).join(' and ')}: ${cat.key} ${session.version}, the ${held}'s, loaded, each of its ${session.skills} skills listed once, ${tree}`);
  },
  machine: (c, repo) => {
    const mine = c.state.check ? yourPart(c, repo) : null;
    if (mine) return bad(mine);
    if (!c.state.check && !repo.presented && repo.wait?.length) {
      repo.presented = true;
      return waiting(`waiting for your terminal: run each command below there (the wizard never does), then ${resume(c)}`, repo.wait);
    }
    const status = tool(c, repo, 'train/dispatch.sh', ['--status'], { env: ticksEnv(c, repo) });
    const check = tool(c, repo, 'train/deployment.mjs', checkArgs(c, repo));
    c.checked.set(repo.name, check.stdout.trim().split('\n'));
    const items = itemsIn(check.stdout, repo.mode === 'cloud' ? ['This machine', 'Google Cloud'] : ['This machine']).filter((i) => !(c.state.check && LOGIN.test(i.text)));
    // The conductors' folder is never ❌ by design (#532), so its ⚠️ is not done here. #555
    const lacking = ticksApart(c, repo) ? ticksLines(homeOf(c, repo), c.io.home, repo.name) : null;
    const red = [
      ...(status.status === 0 && /^== installed:/m.test(status.stdout) ? [] : ['dispatch.sh --status: not installed']),
      ...(lacking ? [`your own HOME's settings file of the deployment lacks the lines the wizard wrote in the profile's, which cron's ticks and the watchdog read there (the push's no): ${lacking}`] : []),
      ...items.filter((i) => i.mark === MARK.bad || (i.mark === MARK.warn && i.text.startsWith(CONDUCTORS))).map((i) => i.text),
    ];
    if (!items.length) return bad('the check printed no "This machine" items');
    const own = c.state.check ? ", on the repository's own machine, whose crontab, timers and LaunchAgents are stand-ins that record and never run" : '';
    return red.length ? bad(`read back, still ❌: ${red.join('; ')}`) : ok(`read back: dispatch.sh --status installed, ${items.length} items ✅ or ➖${own}`);
  },
  check: (c, repo) => {
    const lines = c.checked.get(repo.name) ?? tool(c, repo, 'train/deployment.mjs', checkArgs(c, repo)).stdout.trim().split('\n');
    const red = lines.filter((l) => l.startsWith(`  ${MARK.bad}`) && !(c.state.check && LOGIN.test(l))).map((l) => l.trim().slice(2));
    if (!lines.some((l) => /^\d+ ✅/.test(l))) return bad('the check printed no verdict');
    const unsigned = c.state.check && lines.some((l) => l.startsWith(`  ${MARK.bad}`) && LOGIN.test(l)) ? ", its ❌ the own machine's Claude login, which a release check never signs in" : '';
    return red.length ? bad(`${red.length} ❌: ${red.join('; ')}`) : ok(`${lines.at(-1) ?? 'green'}${unsigned}`);
  },
  proof: async (c, repo) => {
    const file = path.join(c.scratch, `${repo.name}.proof.json`);
    fs.writeFileSync(file, '{"proof.car":"yes"}\n', { mode: 0o600 });
    const read = (/** @type {string[]} */ yes) => jsonOf(tool(c, repo, 'train/setup/wizard.mjs', ['--only', 'proof', '--answers', file, '--json', '--root', path.join(c.scratch, repo.name), ...(yes.length ? ['--yes', yes.join(',')] : [])], { env: ticksEnv(c, repo) }))?.steps?.find((/** @type {any} */ s) => s.id === 'proof');
    let step = read([]);
    const offered = (step?.commands ?? []).filter((/** @type {any} */ x) => x.kind === 'yes' && String(x.result).includes('waits for your yes')).map((/** @type {any} */ x) => x.name);
    const agreed = offered.length > 0 && (await said(c, 'proof', `${repo.name}: run ${offered.join(', ')}, the proof car's filing or its ready? [y/N] `));
    if (agreed) step = read(offered);
    if (!step) return bad('wizard.mjs --only proof printed no report');
    (repo.lines ??= {}).proof = step.lines.map((/** @type {any} */ l) => `${l.mark} ${l.text}`.trim());
    const red = step.lines.find((/** @type {any} */ l) => l.mark === MARK.bad);
    if (red) return bad(red.text);
    const failed = (step.commands ?? []).find((/** @type {any} */ x) => String(x.result).startsWith(MARK.bad));
    if (failed) return bad(`${failed.name}: ${failed.result.slice(MARK.bad.length + 1)}`);
    if (step.lines.some((/** @type {any} */ l) => l.mark === MARK.ok && l.text.startsWith('proved:'))) return ok('the proof car merged, its train arrived');
    if (offered.length && !agreed) return waiting(`waiting for your yes: --install --resume --yes proof (${offered.join(', ')})`);
    return waiting(`the proof car: ${step.lines.find((/** @type {any} */ l) => l.mark === WAIT)?.text ?? 'it rides'}; then --install --resume`);
  },
  canary: async (c, repo) => {
    if (!repo.canary) {
      if (!(await said(c, 'canary', `${repo.name}: file the canary cart of two tasks? [y/N] `))) return waiting('waiting for your yes: --install --resume --yes canary files the canary cart');
      const out = path.join(c.scratch, `${repo.name}.canary.json`);
      const r = tool(c, repo, 'train/setup/rehearsal.mjs', ['--file-canary', repo.tasks.slice(0, 2).map((t) => `${t.number}=${t.touches}`).join(','), '--out', out], { env: ticksEnv(c, repo) });
      const got = readJson(out, {});
      if (!got.train) return bad(`the canary was not filed: ${got.error ?? lastLine(r)}`);
      repo.canary = got.train;
      if (!got.lint?.ok) return bad(`the canary #${got.train}: plan-lint.mjs ${got.lint?.line ?? 'did not run'}`);
      return waiting(`the canary cart #${got.train} is filed, every go box unticked: tick them on GitHub, then --install --resume --yes canary`);
    }
    let states = repo.ready ? null : statesOf(c, repo);
    if (!repo.ready) repo.ready = states?.[1] !== MARK.bad && String(states?.[2]).split(',')[0].split(' → ').some((s) => PAST_DRAFT.includes(s));
    if (!repo.ready) {
      if (!(await said(c, 'canary', `${repo.name}: mark the canary #${repo.canary} ready? [y/N] `))) return waiting(`waiting for your yes: --install --resume --yes canary marks #${repo.canary} ready`);
      const r = tool(c, repo, 'train/signal.mjs', ['--set-state', String(repo.canary), 'ready'], { env: ticksEnv(c, repo) });
      if (r.status !== 0) return waiting(`#${repo.canary} is not ready yet (signal.mjs: ${lastLine(r)}); tick its go boxes, then --install --resume --yes canary`);
      repo.ready = true;
      states = null;
    }
    states ??= statesOf(c, repo);
    if (states?.[1] === MARK.bad) return bad(`the canary #${repo.canary}: ${states[2]}`);
    return states?.[1] === MARK.ok ? ok(`the canary #${repo.canary} arrived`) : waiting(`the canary #${repo.canary} rides (${states?.[2] ?? 'no states yet'}): the dispatcher takes it to arrived; --install --resume reads it again`);
  },
  telemetry: (c, repo) => {
    for (const mode of ['--export', '--send']) {
      const r = tool(c, repo, 'quality/telemetry.mjs', [mode]);
      if (r.status !== 0) return bad(`telemetry.mjs ${mode}: ${lastLine(r)}`);
    }
    return ok('exported and sent once (the daily tick sends only once a day)');
  },
  'ride-check': (c, repo) => {
    const r = tool(c, repo, 'train/ride-check.mjs', ['--train', String(repo.canary), '--wait', '240'], { timeoutMs: 245 * 60_000, env: ticksEnv(c, repo) });
    (repo.lines ??= {})['ride-check'] = r.stdout.trim().split('\n');
    return r.status === 0 ? ok(`every rung of #${repo.canary} ✅`) : bad(lastLine(r));
  },
  update: (c, repo) => {
    const sys = /** @type {System} */ (c.state.system);
    const plugin = viaOf(c, repo) === 'plugin';
    const unpinned = plugin && copyIn(c, repo) === sys.initial && pinOf(c, repo, sys.initial);
    if (unpinned) return bad(`the installation is not pinned: ${unpinned}`);
    if (!repo.settings) Object.assign(repo, { settings: settingsOf(c, repo), parsed: contentOf(tried(() => fs.readFileSync(path.join(c.scratch, repo.name, CLAUDE_SETTINGS), 'utf8'))) });
    const r = reach(c, repo, sys.target, 'update');
    if ('mark' in r) return r;
    const hooked = r.hooks ? ' but the lines the session hook takes over, which the rung made and read, listed below' : '';
    return ok(`update.mjs --yes from ${plugin ? 'a pin' : `the ${heldAs(c, repo)}`} at v${fromOf(c, repo)}, the system's own release${repo.line ? ', the last of the line before' : ''}: the ${heldAs(c, repo)}${plugin ? ', the pin and the plugin, which the machine step refreshed,' : ''} at v${sys.target}, nothing left for a person${hooked}${matesOf(r)}, the check green${r.skills ? `, each of its ${r.skills} skills listed once` : ''}${updateWhere(c, ticksApart(c, repo))}`);
  },
  rollback: (c, repo) => {
    const sys = /** @type {System} */ (c.state.system);
    const r = reach(c, repo, sys.initial, 'rollback');
    if ('mark' in r) return r;
    const file = path.join(c.scratch, repo.name, CLAUDE_SETTINGS);
    const moved = changedIn(repo.settings ?? {}, settingsOf(c, repo));
    const text = moved.includes(file) ? tried(() => fs.readFileSync(file, 'utf8')) : null;
    const reordered = oldOrder(c) && text != null && repo.parsed != null && repo.parsed === contentOf(text);
    const ours = skillsIn(path.join(c.scratch, repo.name, SYSTEM_DIR));
    const kept = text == null || reordered ? null : rulesLeft(text, repo.parsed, skillsIn(sys.dir).filter((n) => !ours.includes(n)), tried(() => catalog(sys.dir).plugin) ?? '');
    const other = moved.filter((f) => !((reordered || kept) && f === file));
    if (other.length) return bad(`update.mjs left nothing, and these settings files are not as before the update: ${other.join(', ')}`);
    if (reordered) (repo.lines ??= {}).rollback.push(`${CLAUDE_SETTINGS}: the same content as before the update, its keys in another order, as N's code (v${sys.initial}) from before #1064 writes them`);
    if (kept) (repo.lines ??= {}).rollback.push(`${CLAUDE_SETTINGS}: skillOverrides keeps the rule of ${kept.join(', ')}, which v${sys.target} ships and v${sys.initial} does not, as N's code keeps a newer copy's rule (#827 L3); every other key as before the update`);
    const stays = repo.plugin?.version === sys.target;
    const same = reordered ? `as before the update, byte for byte but ${CLAUDE_SETTINGS}'s key order, listed below` : kept ? `as before the update but the rule ${CLAUDE_SETTINGS} keeps for v${sys.target}'s newer skills, listed below` : 'byte for byte as before the update';
    return ok(`update.mjs --to v${sys.initial} --yes, the release before v${sys.target}: the ${heldAs(c, repo)}${viaOf(c, repo) !== 'plugin' ? '' : stays ? ' and the pin' : ', the pin and the plugin, which the machine step moved down,'} at v${sys.initial}${stays ? `, the plugin's pointers left at v${sys.target}` : ''}, each settings file ${same}, nothing left for a person${matesOf(r)}, the check green${r.skills ? `, each of its ${r.skills} skills listed once` : ''}`);
  },
  health: (c, repo) => {
    const { target } = /** @type {System} */ (c.state.system);
    const state = stateDir(homeOf(c, repo, true), repo.name);
    /** @type {import('../update-health.mjs').Kept | null} */
    const h = readJson(path.join(state, HEALTH_FILE));
    const pause = path.join(state, PAUSED);
    const held = fs.existsSync(pause) ? `; the dispatcher is paused ${isHealthHold(readJson(pause)) ? 'by the health check' : "by an owner's pause"}` : '';
    if (!h?.verdict) return bad(`no health check is recorded in ${state}: none ran after the update${held}`);
    if (h.verdict !== VERDICTS.passed) return bad(`the health check ${h.verdict === VERDICTS.failed ? 'FAILED' : 'is unknown'} at ${h.check} after v${h.version}${h.pushed === h.version ? ', one push sent' : ''}${held}`);
    if (h.version !== target || held) return bad(`the health check passed after v${h.version}, the update's v${target}${held}`);
    return ok(`the health check passed after v${h.version}, nothing paused`);
  },
  remove: (c, repo) => {
    const sys = /** @type {System} */ (c.state.system);
    const cat = catalog(sys.dir);
    const skills = skillsIn(sys.dir);
    const r = (repo.removal ??= { done: [] });
    const plugin = viaOf(c, repo) === 'plugin';
    /** @type {{ who: string, dir: string, env: NodeJS.ProcessEnv }[]} */
    const sides = plugin
      ? WHO.map((who) => ({ who, dir: path.join(c.scratch, who === 'profile' ? repo.name : `${repo.name}.teammate`), env: profileEnv(c, repo, who) }))
      : [{ who: 'checkout', dir: path.join(c.scratch, repo.name), env: envOf(c, repo) ?? { ...c.io.env, HOME: c.io.home } }];
    // #1063: a release check's own machine, where nothing of yours ticks
    const [homes, own] = c.state.check ? [[String(sides[0].env.HOME)], sides[0].env] : [[...new Set([String(sides[0].env.HOME), c.io.home])], undefined];
    // #781: from the rehearsal's own N+1, which outlives the copy its commit takes away, so a rerun still has it.
    const uninstall = (/** @type {typeof sides[number]} */ s, home = s.env.HOME) => runTool(c, sys.dir, 'train/uninstall.mjs', ['--root', s.dir], { cwd: s.dir, env: { ...s.env, HOME: home } });
    const installed = (/** @type {typeof sides[number]} */ s) => typeof installedIn(c, s.dir, s.env) !== 'string';
    const registered = (/** @type {typeof sides[number]} */ s) => Boolean(readJson(path.join(String(s.env.CLAUDE_CONFIG_DIR), 'plugins', 'known_marketplaces.json'), {})?.[cat.marketplace]);
    const still = () => leftOf(c, repo.name, homes, own).left.map((x, i) => `${i ? ', ' : '; still on this machine: '}${x}`).join('');
    /** @type {[string, () => string | null][]} */
    const stages = [
      ['uninstall', () => {
        // #828: the profile's install, then what the ticks wrote on your own HOME
        for (const home of homes) {
          const u = uninstall(sides[0], home);
          if (u.status !== 0) return `train/uninstall.mjs${home === c.io.home ? ' on your own HOME' : ''} exit ${u.status}: ${lastLine(u)}${still()}`;
        }
        const left = still();
        return left ? `train/uninstall.mjs exit 0 on ${own ? "its own machine's HOME" : plugin ? "the profile's HOME and your own" : 'your HOME'}${left}` : null;
      }],
      ...(plugin ? [
        /** @type {[string, () => string | null]} */ (['the teammate uninstall', () => {
          const u = fs.existsSync(sides[1].dir) ? uninstall(sides[1]) : null;
          return !u || u.status === 0 ? null : `train/uninstall.mjs exit ${u.status}: ${lastLine(u)}`;
        }]),
        ...sides.flatMap((s) => /** @type {[string, () => string | null][]} */ ([
          [`the ${s.who}'s plugin`, () => (installed(s) ? lastOf(c.io.run('claude', ['plugin', 'uninstall', cat.key, '--scope', 'project'], { cwd: s.dir, env: s.env }), installed(s)) : null)],
          [`the ${s.who}'s marketplace`, () => (registered(s) ? lastOf(c.io.run('claude', ['plugin', 'marketplace', 'remove', cat.marketplace], { cwd: s.dir, env: s.env }), registered(s)) : null)],
          // #1095: claude plugin uninstall leaves Claude Code's cache of it; the profile is the rehearsal's own.
          [`the ${s.who}'s plugin cache`, () => {
            const cache = path.join(String(s.env.CLAUDE_CONFIG_DIR), 'plugins', 'cache', cat.marketplace);
            fs.rmSync(cache, { recursive: true, force: true });
            return fs.existsSync(cache) ? `${cache} is still there` : null;
          }],
        ])),
      ] : []),
    ];
    const why = staged(c, r, stages);
    if (why) return bad(why);
    if (own && repo.trusted) {
      trustOn(String(own.HOME), [], repo.trusted);
      delete repo.trusted;
    }
    const machine = leftOf(c, repo.name, homes, own);
    const left = [...sides.flatMap((s) => [...checkoutLeft(s.dir, skills, cat), ...(plugin ? profileLeft(s.who, String(s.env.CLAUDE_CONFIG_DIR), skills, cat) : [])]), ...machine.left];
    (repo.lines ??= {}).remove = machine.kept.map((k) => `kept on purpose, as the uninstall keeps it: ${k}`);
    if (left.length) return bad(`left behind: ${left.join('; ')}`);
    return ok(`nothing of the system is left in ${plugin ? 'both checkouts, both profiles' : 'the checkout'} or ${own ? "its own machine (its crontab, timers, LaunchAgents and HOME), the trust it was given taken back" : 'this machine'}${machine.kept.length ? `; ${machine.kept.length} record(s) kept on purpose, listed below` : ''}`);
  },
  pin: moveRung('pin', (c, repo) => STEPS.teammate(c, repo)),
  unpin: moveRung('copy'),
  start: (c, repo) => startRung(c, repo, () => STEPS.remove(c, repo)),
  delete: (c, repo) => {
    const got = deleteOf(c, repo.name);
    return got.why ? { mark: OWED, text: `left for the owner to delete, every rung before it ✅: ${got.why}` } : ok(got.text);
  },
  ...WALK,
};

/** The bootstrap rung's command, from the system's checkout or the installed plugin. @param {Ctx} c @param {Repo} repo @param {string} from @param {string[]} [more] */
function boot(c, repo, from, more = []) {
  const to = repo.walk || repo.line ? `v${fromOf(c, repo)}` : c.to;
  // An older bootstrap makes a committed copy alone, and does not know the word (#2830).
  const copy = !startsPinned(c, repo) && compareVersions(versionAt(path.join(from, 'VERSION')) ?? '0.0.0', PINNED_START_SINCE) >= 0 ? ['--copy'] : [];
  const args = ['--root', path.join(c.scratch, repo.name), '--yes', 'labels', ...copy, ...(c.from ? ['--from', c.from] : []), ...(to ? ['--to', to] : []), ...(c.state.system ? ['--source', c.state.system.repo] : []), ...more];
  return c.io.run(process.execPath, [path.join(from, 'train', 'setup', 'bootstrap.mjs'), ...args], { env: envOf(c, repo) });
}

/** The release a repository installs and updates from: the walk's pre-bridge, the line's last (#1983), else N. @param {Ctx} c @param {Repo} repo */
const fromOf = (c, repo) => (repo.walk ? (c.state.system?.walk ?? BRIDGE_WALK)[0] : repo.line ? c.state.system?.line?.from : c.state.system?.initial);

/** #1099: the first release whose bootstrap takes the install's settings into its commit. */
const SETTINGS_IN_COMMIT = '0.7.28';

/**
 * #1099: bootstrap takes the install's settings into its commit, as a person runs it; a plugin's bootstrap from before it refuses
 * them, so they are committed alone first (#777); a later one that refuses is the bootstrap rung's ❌ (#1145).
 * @param {Ctx} c @param {Repo} repo @param {string} at @param {string | null} version @returns {string | Said}
 */
function settingsFor(c, repo, at, version) {
  if (version && compareVersions(version, SETTINGS_IN_COMMIT) >= 0) return 'left for bootstrap, as the install wrote it';
  const dry = boot(c, repo, at, ['--dry-run']);
  if (dry.status !== 2 || !/uncommitted changes/.test(dry.stdout)) return 'left for bootstrap, as the install wrote it';
  for (const args of [['add', '--', CLAUDE_SETTINGS], ['commit', '-q', '-m', `${CLAUDE_SETTINGS}: the plugin, installed at project scope`, '--', CLAUDE_SETTINGS]]) {
    const r = git(c, repo, args);
    if (r.status !== 0) return bad(`git ${args[0]} ${CLAUDE_SETTINGS}: ${lastLine(r)}`);
  }
  return "committed alone, which this plugin's bootstrap, from before #1099, needs";
}

/** #1064: the first release whose wizard writes Claude Code's key order. */
const KEY_ORDER = '0.7.27';
/** #1092: an N before it writes another key order than Claude Code and N+1 do, the same content. @param {Ctx} c */
const oldOrder = (c) => Boolean(c.state.system && compareVersions(c.state.system.initial, KEY_ORDER) < 0);

/** #1032; #1092: the pre-bridge's own hook reads older than the bridge, newly ❌ in its trial from before #936. @param {Repo} repo */
const followsOf = (repo) => (repo.walk ? 'no' : 'yes');

/**
 * The teammate's tree after its install: clean, or, while N predates #1064, only its settings file reordered by Claude Code, put
 * back as committed and listed (#1092); anything else ❌. @param {Ctx} c @param {Repo} repo @param {string} dir @param {NodeJS.ProcessEnv} env
 * @returns {string | Said} the rung's words for the tree, or its ❌
 */
function treeOf(c, repo, dir, env) {
  const changed = c.io.run('git', ['-C', dir, 'status', '--porcelain', '--untracked-files=all'], { env }).stdout.split('\n').filter(Boolean).map((l) => l.slice(3));
  if (!changed.length) return 'the tree left clean';
  const committed = contentOf(c.io.run('git', ['-C', dir, 'show', `HEAD:${CLAUDE_SETTINGS}`], { env }).stdout);
  const reordered = oldOrder(c) && changed.join() === CLAUDE_SETTINGS && committed != null && committed === contentOf(tried(() => fs.readFileSync(path.join(dir, CLAUDE_SETTINGS), 'utf8')));
  if (!reordered) return bad(`the teammate's install left the clone changed (${changed.join(', ')}): the wizard did not write ${CLAUDE_SETTINGS} as Claude Code does`);
  const back = c.io.run('git', ['-C', dir, 'checkout', '--', CLAUDE_SETTINGS], { env });
  if (back.status !== 0) return bad(`git checkout -- ${CLAUDE_SETTINGS}: ${lastLine(back)}`);
  (repo.lines ??= {}).teammate = [`${CLAUDE_SETTINGS}: the same content in Claude Code's key order, which N's wizard (v${c.state.system?.initial}) predates (#1064): put back as committed`];
  return `the tree clean once its ${CLAUDE_SETTINGS}, reordered alone, was put back, listed below`;
}

/** @param {Ctx} c @param {Repo} repo */
const heldAs = (c, repo) => (startsPinned(c, repo) ? 'laid release' : 'copy');
/** @param {Ctx} c @param {Repo} repo */
const copyIn = (c, repo) => versionAt(path.join(c.scratch, repo.name, SYSTEM_DIR, 'VERSION'));

/** The clone's registration pinned at `v`, or why not. @param {Ctx} c @param {Repo} repo @param {string} v @returns {string | null} */
function pinOf(c, repo, v) {
  const sys = /** @type {System} */ (c.state.system);
  const { marketplace } = catalog(sys.dir);
  const e = readJson(path.join(c.scratch, repo.name, CLAUDE_SETTINGS), {})?.extraKnownMarketplaces?.[marketplace] ?? null;
  return e?.source?.repo === sys.repo && e.source.ref === `v${v}` && e.autoUpdate !== true ? null : `${CLAUDE_SETTINGS} registers ${marketplace} as ${JSON.stringify(e)}, not ${sys.repo} pinned at v${v} without autoUpdate`;
}

/**
 * #958: the deployment's settings files by their digests, no value: the checkout's, and the machine's on update.mjs's HOME. The
 * product file rides the PRs and stays as main has it after a rollback (#953, expand then contract). @param {Ctx} c @param {Repo} repo
 */
const settingsOf = (c, repo, dir = path.join(c.scratch, repo.name)) =>
  Object.fromEntries([...[ENV_FILE, CLAUDE_SETTINGS].map((f) => path.join(dir, f)), ...localFilesOf(repo.name).map((f) => machinePath(homeOf(c, repo, true), f))].map((f) => [f, digestOf(f)]));

/**
 * The clone's own update.mjs --to `to` --yes, the update's or the rollback's (#958), then what it moves read back at `to`: no
 * line left for a person, the checkout on main, the copy, the pin and the plugin, the ledger closed, the check green.
 * @param {Ctx} c @param {Repo} repo @param {string} to @param {string} rung @returns {Said | { hooks: number, teammates: number, skills: number | null }} a ❌,
 *   else the counts of the session hook's lines and the teammates' recorded, and the skills a session listed via the plugin
 */
function reach(c, repo, to, rung) {
  const dir = path.join(c.scratch, repo.name);
  const plugin = viaOf(c, repo) === 'plugin';
  const missing = releaseToReach(c, repo, to);
  if (missing) return bad(missing);
  const r = tool(c, repo, 'train/update.mjs', ['--to', `v${to}`, '--source', String(c.state.system?.repo), '--yes'], { timeoutMs: 3 * 60 * 60_000, env: updateEnv(c, envOf(c, repo), ticksApart(c, repo)) });
  const said = updateSaid(repo, rung, r);
  if ('mark' in said) return said;
  const moved = follow(c, dir, envOf(c, repo)) ?? offPin(c, repo, to) ?? (copyIn(c, repo) === to ? plugin && pinOf(c, repo, to) : `the checkout's ${heldAs(c, repo)} reads ${copyIn(c, repo) ?? 'no version'}, not ${to}`);
  if (moved) return bad(`update.mjs left nothing, and still: ${moved}`);
  if (readLedger(ledgerFile(homeOf(c, repo, true), repo.name)).update) return bad("update.mjs left nothing, and the machine's ledger still holds the update's range: its machine step did not pass");
  const session = plugin ? refreshed(c, repo, dir, { to, down: rung === 'rollback' }) : null;
  if (typeof session === 'string') return bad(session);
  const red = checkRed(c, tool(c, repo, 'train/deployment.mjs', checkArgs(c, repo)));
  return red ? bad(`the check after the ${rung}: ${red}`) : { ...said, skills: session?.skills ?? null };
}

/**
 * update.mjs's own verdict, each line it leaves recorded: one left for a person (but, after an update, the session hook's) or
 * its failure is ❌, with the lines above its summary that name the failed step (#2073); its teammates' steps are recorded,
 * never ❌. @param {Repo} repo @param {string} rung @param {Ran} r @returns {Said | { hooks: number, teammates: number }}
 */
function updateSaid(repo, rung, r) {
  const left = leftIn(r.stdout);
  const teammates = leftIn(r.stdout, TEAMMATES);
  const theirs = rung === 'update' ? left.filter((l) => !HOOKS.some((h) => l.startsWith(h))) : left;
  const failed = theirs.length > 0 || r.status !== 0;
  (repo.lines ??= {})[rung] = [...left, ...teammates, ...(failed ? aboveSummary(r.stdout) : [])];
  if (theirs.length) return bad(`update.mjs --yes left ${theirs.length} step(s) for a person${theirs.length < left.length ? ' besides the lines the session hook takes over' : ''}, listed below: ${theirs[0]}`);
  return failed ? bad(`update.mjs --yes exit ${r.status}: ${lastLine(r)}`) : { hooks: left.length, teammates: teammates.length };
}

/** @param {{ teammates: number }} r */
const matesOf = (r) => (r.teammates ? `; ${r.teammates} step(s) for each teammate's own machine once they pull main, listed below` : '');

const ABOVE = 30;
const NOT_BLOCKING = /^\s+(?:already red|the update's own skew), not blocking: /;
/**
 * #2073: the lines update.mjs printed above its summary, the last ABOVE of them but the items that block nothing, then the
 * summary's FAILED steps; from a setting's `NAME=` on, the rest of its line is out, since a value unquoted may hold spaces
 * (C2), as the report keeps no value. @param {string} text @returns {string[]}
 */
function aboveSummary(text) {
  const lines = text.split('\n');
  const head = [lines.findLastIndex((l) => l.startsWith('== Rational Trains update: ')), lines.lastIndexOf('What it did:')].find((i) => i >= 0) ?? lines.length;
  const kept = lines.slice(0, head).filter((l) => l.trim() && !NOT_BLOCKING.test(l));
  const failed = lines.slice(head).filter((l) => /^ {2}\S.*FAILED/.test(l)).map((l) => l.trim());
  return [...(kept.length > ABOVE ? [`… ${kept.length - ABOVE} line(s) above these`] : []), ...kept.slice(-ABOVE), ...failed].map((l) => l.trimEnd().replace(/\b([A-Z][A-Z0-9_]*)=.*$/, '$1=…'));
}

/**
 * #950: the plugin as the update's machine step refreshed it, read and never refreshed here, then a session on it.
 * A rollback leaves a plugin of pointers where it is (#2867).
 * @param {Ctx} c @param {Repo} repo @param {string} dir @param {{ to: string, down: boolean }} o @returns {{ version: string, skills: number } | string}
 */
function refreshed(c, repo, dir, { to, down }) {
  const env = profileEnv(c, repo, 'profile');
  const got = installedIn(c, dir, env);
  if (typeof got === 'string') return got;
  if (got.version !== to && !(down && got.version === c.state.system?.target && hasPointers(got.at))) return `the plugin is ${got.version ?? 'of no version'} after the machine step's refresh, the pin v${to}: a skew left in place`;
  repo.plugin = { root: got.at, version: got.version };
  const agree = runTool(c, got.at, 'lib/plugin-version.mjs', ['--root', dir, '--plugin-root', got.at], { cwd: dir, env });
  return agree.status === 0 ? sessionOf(c, dir, env) : `the plugin and the copy: ${lastLine(agree)}`;
}

/**
 * #1063: in a release check the person's part, done on the repository's own machine: the checkout and the conductors' folder
 * trusted as the dialog records it, then each command the wizard leaves for a terminal, the clone's own tools and nothing else.
 * @param {Ctx} c @param {Repo} repo @returns {string | null} why not
 */
function yourPart(c, repo) {
  const dir = path.join(c.scratch, repo.name);
  const system = path.join(dir, SYSTEM_DIR);
  repo.trusted = trustOn(homeOf(c, repo), [dir, conductorsDir(homeOf(c, repo), repo.name)]);
  const got = jsonOf(tool(c, repo, 'train/setup/wizard.mjs', ['--answers', path.join(c.scratch, `${repo.name}.answers.json`), '--json', '--root', dir]));
  if (!got) return 'wizard.mjs --answers printed no report for the commands of your terminal';
  const commands = got.steps.filter((/** @type {any} */ s) => THEIRS.includes(s.id)).flatMap((/** @type {any} */ s) => s.commands).filter((/** @type {any} */ x) => x.kind !== 'yes' && !String(x.result).startsWith('ran'));
  const tools = commands.map((/** @type {any} */ x) => {
    const [file, ...args] = /** @type {string[]} */ (x.argv);
    const script = file.endsWith('.sh') ? file : NODE.test(path.basename(file)) || file === process.execPath ? args.shift() : undefined;
    return script && inside(script, system) ? [path.relative(system, script), ...args] : x.argv.map(quoted).join(' ');
  });
  const other = tools.find((t) => typeof t === 'string');
  if (other) return `the wizard leaves ${other} for your terminal, no tool of the clone's copy: a release check runs none of them`;
  for (const [rel, ...args] of /** @type {string[][]} */ (tools)) {
    const r = tool(c, repo, rel, args, { timeoutMs: 30 * 60_000 });
    if (r.status !== 0) return `${[rel, ...args].join(' ')} on the repository's own machine: exit ${r.status}: ${lastLine(r)}`;
  }
  return null;
}

/** The person's yes: --yes <what>, or y on a terminal. @param {Ctx} c @param {string} what @param {string} question */
const said = async (c, what, question) => c.yes.has(what) || (c.io.tty && /^y(es)?$/i.test(await c.io.ask(question)));

/** #1095: a delete left for the owner stops nothing. @param {string} name @param {Said} r */
const stops = (name, r) => r.mark !== MARK.ok && !(name === 'delete' && r.mark === OWED);
/** @param {Repo} repo */
const endOf = (repo) => (repo.rungs.delete?.mark === OWED ? 4 : 0);

/** @param {Ctx} c @param {Repo} repo */
const lastRungs = (c, repo) => (c.state.system ? (repo.walk ? WALK_RUNGS : repo.line ? LINE_RUNGS : lastRungsOf(c, repo)) : []);
/** @param {Ctx} c @param {Repo} repo */
const rungsOf = (c, repo) =>
  [...(viaOf(c, repo) === 'plugin' ? PLUGIN_RUNGS : RUNGS), ...lastRungs(c, repo), ...(c.state.check ? ['delete'] : [])].filter((r) => (repo.mode === 'local' || !LOCAL_RUNGS.includes(r)) && !(c.state.check && UNCHECKED.includes(r)));

/** @param {Ctx} c @param {Repo} repo @returns {Promise<number>} 0 done, 1 a ❌, 3 waiting, 4 its deletion left for the owner */
async function installOne(c, repo) {
  const rungs = rungsOf(c, repo);
  let failed = false;
  for (const name of rungs) {
    // #871 F6: a teammate ❌ is the finding, not a stop: kept, never run again once a later rung started, and the verdict stays failed.
    const kept = name === TEAMMATE && repo.rungs[name]?.mark === MARK.bad && rungs.slice(rungs.indexOf(name) + 1).some((n) => repo.rungs[n]);
    failed ||= kept;
    if (kept || repo.rungs[name]?.mark === MARK.ok) continue;
    layMachines(c, repo);
    const start = c.io.now().getTime();
    const r = await STEPS[name](c, repo);
    repo.rungs[name] = { mark: r.mark, at: c.io.now().toISOString(), text: r.text, took: Math.round((c.io.now().getTime() - start) / 1000) };
    c.save();
    c.io.say(`${r.mark} ${repo.name} ${name}: ${r.text}`);
    for (const line of r.lines ?? []) c.io.say(`    ${line}`);
    if (r.mark === MARK.bad && name === TEAMMATE) failed = true;
    else if (stops(name, r)) return r.mark === MARK.bad ? 1 : 3;
  }
  return failed ? 1 : endOf(repo);
}

/** What removes a rehearsal deployment from this machine, its worktrees, telemetry and folders with it. @param {Ctx} c @param {string} name */
const removal = (c, name) => [`node ${path.join(systemRoot(), 'train', 'uninstall.mjs')} --root ${path.join(c.scratch, name)}`];

/**
 * What of its machine install is still there, and what the uninstall keeps on purpose (its retention contract: every database,
 * the reports, the logs, and the install's receipt once marked removed). @param {Ctx} c @param {string} name @param {string[]} [homes]
 * @param {NodeJS.ProcessEnv} [env] a release check's own machine, whose service managers are read, never yours (#1063)
 * @returns {{ left: string[], kept: string[] }}
 */
function leftOf(c, name, homes = [c.io.home], env = undefined) {
  const left = [];
  const kept = [];
  if (c.io.platform === 'darwin') {
    const uid = String(os.userInfo().uid);
    for (const kind of ['dispatcher', 'watchdog']) if (c.io.run('launchctl', ['print', `gui/${uid}/${labelOf(kind, name)}`], { env }).status === 0) left.push(`its ${kind} LaunchAgent`);
  } else {
    // #494: the names from before rt-* too; whole folder names: a script's path goes on after one, the launcher's --checkout ends with it (#2832).
    const folders = c.io.run('crontab', ['-l'], { env }).stdout.split(/[^\w.-]+/);
    if (NAMES.some((n) => folders.includes(named(n.dispatcher, name)))) left.push("the dispatcher's crontab line");
    if (NAMES.some((n) => c.io.run('systemctl', ['--user', 'is-enabled', watchdogTimer(name, n)], { env }).status === 0)) left.push("the watchdog's timer");
  }
  for (const home of homes) {
    if (NAMES.some((n) => fs.existsSync(path.join(home, '.local', 'lib', n.dir, name)))) left.push("the watchdog's copies");
    if (fs.existsSync(outboxDir({ home, deployment: name }))) left.push('its telemetry folder');
    if (fs.existsSync(tokenFile({ home, deployment: name }))) left.push('its telemetry token');
    const state = stateDir(home, name);
    const retained = (/** @type {string} */ n) => KEPT.test(n) || n === AFTER_LOG || (n === INSTALL_FILE && installOf(home, name)?.removed != null);
    const there = fs.existsSync(state) ? fs.readdirSync(state) : [];
    const extra = there.filter((n) => !retained(n));
    if (extra.length) left.push(`in its state folder ${state}: ${extra.join(', ')}`);
    kept.push(...there.filter(retained).map((n) => path.join(state, n)));
    const logs = path.join(home, '.claude', 'logs');
    kept.push(...[`${named('dispatcher', name)}.log`, `${named('dispatcher', name)}.cron.log`, `${named('watchdog', name)}.log`].map((f) => path.join(logs, f)).filter((f) => fs.existsSync(f)));
    // #957 G16: the plugin refresh's machine-wide state is judged only in the profile's HOME, which is the rehearsal's alone.
    if (home === c.io.home) continue;
    const locks = path.join(stateRoot(home), LOCKS);
    if (tried(() => fs.readdirSync(locks))?.length) left.push(`the plugin refresh's locks in ${locks}`);
    kept.push(...[path.join(stateRoot(home), REFRESH_LOG)].filter((f) => fs.existsSync(f)));
  }
  return { left, kept };
}

/** #1095: the releases too, or the next --release-check refuses it again. @param {State} state @param {string[]} ours what GitHub lists */
function keepListed(state, ours) {
  state.repos = state.repos.filter((x) => ours.includes(x.name));
  if (state.system && !ours.includes(state.system.name)) delete state.system;
}

/** @param {Ctx} c */
async function remove(c) {
  const listed = gh(c, ['repo', 'list', c.state.owner, '--json', 'name', '--limit', '1000']);
  if (!listed.ok) return bad(`gh repo list: ${listed.out}`);
  const ours = JSON.parse(listed.out).map((/** @type {any} */ r) => String(r.name)).filter((/** @type {string} */ n) => NAME.test(n));
  keepListed(c.state, ours);
  if (!ours.length) return ok(`no repository of ${c.state.owner} has the rehearsal's name (${PREFIX}<date>-<n>): nothing to delete`);
  c.io.say("First, from your terminal, each rehearsal deployment's machine removal, so no dispatcher of a deleted repository keeps ticking here:");
  for (const name of ours.filter((n) => n !== c.state.system?.name)) for (const line of removal(c, name)) c.io.say(`  ${line}`);
  c.io.say(`Then type the names to delete, as listed, separated by spaces (${ours.join(' ')}):`);
  const typed = (await c.io.ask('> ')).split(/\s+/).filter(Boolean);
  const gone = typed.filter((n) => ours.includes(n));
  for (const n of typed.filter((x) => !ours.includes(x))) c.io.say(`  ${n}: not a rehearsal repository of ${c.state.owner}, left alone`);
  if (!gone.length) return bad('no name typed back: nothing deleted');
  const failed = [];
  for (const name of gone) {
    const why = repoAct(c, 'delete', name);
    c.io.say(`${why ? MARK.bad : MARK.ok} ${name}: ${why ?? 'deleted'}`);
    if (!why) c.state.repos = c.state.repos.filter((x) => x.name !== name);
    if (!why && name === c.state.system?.name) delete c.state.system;
    const { left } = leftOf(c, name);
    if (left.length) c.io.say(`${MARK.bad} ${name}: still on this machine: ${left.join(', ')}`);
    if (why || left.length) failed.push(name);
  }
  return failed.length ? bad(`not all gone: ${[...new Set(failed)].join(', ')}`) : ok(`${gone.length} deleted, nothing of theirs left on this machine`);
}

/** The canary's cart, from the clone's own copy: its tasks labelled and linked. @param {string} spec `<issue>=<touches>,…` @param {Record<string, any>} got @param {import('./steps/95-proof.mjs').FileOptions} [o] */
export function fileCanary(spec, got, o = {}) {
  const cars = spec.split(',').map((part) => {
    const [n, touches] = part.split('=');
    return { number: Number(n), touches: String(touches ?? '') };
  });
  if (cars.length !== 2 || cars.some((x) => !Number.isInteger(x.number) || x.number <= 0 || !x.touches)) throw new Error('--file-canary takes two <issue>=<touches>, separated by a comma');
  return fileTrain(o, got, () => ({
    shape: CANARY,
    bodies: [],
    cars: ({ gh, repo, milestone, label }) =>
      cars.map((x) => {
        const title = String(JSON.parse(gh(['issue', 'view', String(x.number), '--repo', repo, '--json', 'title'])).title);
        gh(['issue', 'edit', String(x.number), '--repo', repo, '--add-label', label, '--add-label', 'P1', '--milestone', milestone]);
        return { number: x.number, title, touches: x.touches };
      }),
  }));
}

/**
 * #957: a release check's first run makes its rehearsal, N and N+1 and one local repository per channel, and the bridge walk's
 * checkout (#958). @param {Ctx} c @param {import('./rehearsal-repos.mjs').Versions} versions @returns {number | null} null: made, the install goes on
 */
function releaseCheck(c, versions) {
  if (!c.state.owner) {
    const me = gh(c, ['api', 'user', '--jq', '.login']);
    if (!me.ok || !me.out.trim()) return (c.io.say(`${MARK.bad} the owner is not read (gh api user: ${me.out}): give --owner <login>`), 1);
    c.state.owner = me.out.trim();
  }
  const r = create(c, VIAS.length + 1, versions);
  c.io.say(`${r.mark} ${r.text}`);
  if (r.mark !== MARK.ok) return 1;
  c.state.repos.forEach((repo, i) => Object.assign(repo, { via: VIAS[i] ?? 'checkout', mode: 'local', ...(i === VIAS.length ? { walk: true } : i > VIAS.length ? { line: true } : {}) }));
  c.state.created = true;
  c.save();
  return null;
}

/** #1095: its releases deleted and nothing left for the owner; a repository still owed resumes it. @param {State | null} kept */
const finished = (kept) => Boolean(kept?.system?.deleted && !owedOf(kept).length);

/** @param {Io} io @param {string} why */
const refused = (io, why) => (io.say(`rehearsal: refused, nothing done: ${why}`), 2);

/** @param {string} spec @param {string} out */
function canaryOut(spec, out) {
  /** @type {Record<string, any>} */
  const got = {};
  try {
    fileCanary(spec, got);
  } catch (error) {
    got.error = String(/** @type {Error} */ (error).message).split('\n')[0];
  }
  fs.writeFileSync(out, `${JSON.stringify(got)}\n`, { mode: 0o600 });
  return got.error || !got.lint?.ok ? 1 : 0;
}

/** @param {Io} io @param {Args} a @param {State | null} kept @returns {Plan & { moved: Moved | null }} */
function planOf(io, a, kept) {
  const [initial, target] = [a.initial, a.target].map((v) => tagOf(v));
  const made = Boolean(kept?.repos?.length || kept?.system);
  const candidate = path.resolve(a.from ?? systemRoot());
  const other = otherOwner(a.owner, kept);
  const same = !other && rehearses(io, kept, candidate, target);
  const moved = a['release-check'] && kept?.check && made && !same && !finished(kept) ? other ?? notesMoved(io, kept, candidate, target) : null;
  const anew = Boolean(a['release-check']) && (!made || finished(kept) || !(same || (moved && 'to' in moved)));
  return { initial, target, made, anew, moved };
}

/** Who may not rehearse at all. #1100: a product's copy would make repositories on the account of its owner. @param {Io} io @param {Args} a @returns {string | null} */
const barred = (io, a) => (a['release-check'] && io.copy() ? `--release-check rehearses the system's own release, and this is a product's copy of the system (${COPY_FILE}): a product release has no 2c, so tick it not needed; the system's releases are rehearsed in its own repository` : noLogin('rehearsal', io));

/** Every refusal before the scratch folder is made, in this order. @param {Io} io @param {Args} a @param {State | null} kept @param {string} scratch @returns {number | Started} */
function startOf(io, a, kept, scratch) {
  const bar = barred(io, a);
  if (bar) return refused(io, bar);
  const plan = planOf(io, a, kept);
  const walk = walkOf(a);
  const why = stateRefusal(a, kept, scratch, plan) ?? versionRefusal(a, plan) ?? walkRefusal(a, kept, walk);
  if (why) return refused(io, why);
  const source = a.source ?? tried(systemRepository);
  if ((plan.anew || (a.create && plan.initial)) && !source) return refused(io, "the system's repository is not read here: give --source <owner/repo>");
  carryOn(io, plan.moved, kept, scratch);
  const left = a['release-check'] ? leftBefore(io, kept, scratch, plan.anew) : (kept?.left ?? []);
  return left === true ? 2 : { ...plan, walk, source, left };
}

/** @param {Io} io @param {Args} a @param {string} scratch @param {Started & { kept: State | null }} p @returns {State} */
function stateFor(io, a, scratch, { anew, left, kept }) {
  const check = Boolean(a['release-check']);
  /** @type {State} */
  const fresh = { date: io.now().toISOString().slice(0, 10), owner: a.owner ?? '', repos: [], ...(check ? { check, machine: MACHINE_MARK } : {}) };
  const state = a.create || anew || !kept ? fresh : kept;
  for (let n = 2; state === fresh && fs.existsSync(path.join(scratch, reportOf(state))); n++) state.report = `rehearsal-${state.date}-${n}.md`;
  if (left.length) Object.assign(state, { left, steps: kept?.steps });
  else delete state.left;
  return state;
}

/** @param {Io} io @param {Args} a @param {State} state @param {string} scratch @returns {Ctx} */
function ctxOf(io, a, state, scratch) {
  if (a.owner) state.owner = a.owner;
  if (a.project) state.project = a.project;
  const save = () => fs.writeFileSync(path.join(scratch, STATE), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  return { io, scratch, state, resume: Boolean(a.resume), yes: new Set(String(a.yes ?? '').split(',').filter(Boolean)), project: state.project ?? null, from: null, to: null, checked: new Map(), save };
}

/** @param {Ctx} c @param {boolean} check @param {System | undefined} sys @returns {Promise<number>} */
async function installAll(c, check, sys) {
  const { io, state } = c;
  const codes = [];
  // #957: the window spans the plugin's repositories alone, as a checkout's own install and removal write your files by design; #1063: a release check's all.
  const plugged = state.repos.filter((r) => check || viaOf(c, r) === 'plugin');
  for (const repo of state.repos) {
    const between = repo === plugged[0] ? untouched(c, 'start') : null;
    if (between) io.say(between);
    codes.push(await installOne(c, repo));
    if (repo !== plugged.at(-1) || !state.untouched) continue;
    const line = String(untouched(c, 'end'));
    state.untouched.line = line;
    io.say(line);
    if (!line.startsWith(MARK.ok)) codes.push(1);
  }
  if (check && sys && !sys.deleted && state.repos.every((r) => [MARK.ok, OWED].some((m) => r.rungs.delete?.mark === m))) codes.push(deleteReleases(c, sys));
  for (const line of check ? pathsOf(c) : []) io.say(line);
  if (check && state.left) codes.push(4);
  return [1, 3, 4].find((n) => codes.includes(n)) ?? 0;
}

/** @param {Args} a @param {Started} p @returns {import('./rehearsal-repos.mjs').Versions} */
const versionsOf = (a, p) => ({ initial: p.initial, target: p.target, candidate: path.resolve(a.from ?? systemRoot()), source: String(p.source), ...(a['release-check'] ? { walk: p.walk, line: true } : {}) });

/** @param {Ctx} c @param {Args} a @param {Started} p @param {number} count @returns {Promise<number>} */
async function rehearse(c, a, p, count) {
  const check = Boolean(a['release-check']);
  const versions = versionsOf(a, p);
  const code = check && !c.state.created ? releaseCheck(c, versions) : null;
  const sys = a.install || check ? c.state.system : undefined;
  Object.assign(c, { from: sys || check ? null : (a.from ?? null), to: sys ? `v${sys.initial}` : (a.to ?? null) });
  const standIn = standInOf(sys);
  if (standIn) c.io.say(`== ${standIn}`);
  if (a.install || check) {
    const ran = code ?? (await installAll(c, check, sys));
    sayOwed(c, ran);
    if (check) await recordOwed(c, a.train, ran);
    return ran;
  }
  const r = a.create ? create(c, count, p.initial && p.target ? versions : null) : await remove(c);
  c.io.say(`${r.mark} ${r.text}`);
  return r.mark === MARK.ok ? 0 : 1;
}

/** @param {string[]} argv @param {{ io?: Io }} [o] @returns {Promise<number>} */
export async function main(argv, o = {}) {
  const io = o.io ?? rehearsalIo();
  const a = argsOf(argv);
  if (a['file-canary'] && a.out) return canaryOut(a['file-canary'], a.out);
  const count = Number(a.count ?? 2);
  if (misused(a, count)) {
    io.say(USAGE);
    return 64;
  }
  const scratch = path.resolve(a.scratch ?? path.join(io.home, 'rt-rehearsal'));
  const kept = /** @type {State | null} */ (readJson(path.join(scratch, STATE)));
  const p = startOf(io, a, kept, scratch);
  if (typeof p === 'number') return p;
  fs.mkdirSync(scratch, { recursive: true, mode: 0o700 });
  const state = stateFor(io, a, scratch, { ...p, kept });
  const why = modeRefusal(a, kept);
  if (why) return refused(io, why);
  const c = ctxOf(io, a, state, scratch);
  const code = await rehearse(c, a, p, count);
  c.save();
  if (a.delete) return code;
  writeReport(c);
  io.say(`the report: ${path.join(scratch, reportOf(state))}`);
  return code;
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
