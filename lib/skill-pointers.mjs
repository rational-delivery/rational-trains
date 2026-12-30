// @ts-check
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runner } from './command-result.mjs';
import { linesOf, readSchedule } from './schedule.mjs';
import { INSTALL_LAUNCHER, masked, readScheduleLine } from '../train/watch/schedule-line.mjs';
import { accountPlugin, catalog, enables, readClaudeSettings } from './plugin-settings.mjs';
import { activationLock, holdActivation, readJson, refuseRealHome } from './files.mjs';
import { claudeAccountList, loadSettings, parseRemote, readIfThere } from './settings.mjs';
import { ruleAccounts } from './plugin-accounts.mjs';
import { descriptionBudget, frontMatter, POINTER_LABEL } from './front-matter.mjs';
import { readPin } from './pin.mjs';
import { compareReleases, isRelease } from './release.mjs';
import { releasesDir, SYSTEM_FOLDER, systemPrefix } from './system-root.mjs';
import { rtVersion } from './version.mjs';

/** #2865: never the older one's words, by which a release from before `rt skill` knows the pointers it may write over or remove. */
export const MARKER = '<!-- rt-pointer: runs rt skill; written by lib/skills.mjs --pointers, rewritten, never edit -->';
export const OLD_MARKER = '<!-- rt-skill-pointer: written by lib/skills.mjs --pointers; rewritten, never edit -->';
const MARKERS = Object.freeze([MARKER, OLD_MARKER]);
/** @param {string} text @param {readonly string[]} [markers] */
export const isPointer = (text, markers = MARKERS) => markers.some((m) => text.includes(m));

/**
 * @typedef {{ name: string, description: string }} Head
 * @typedef {{ repo: string, checkout: string, prefix: string, system: string, release?: string | null }} Deployment  release: releaseOf's
 * @typedef {{ folder: string, texts: Map<string, string>, carried?: string[], held?: string, make?: boolean }} Place  a folder whose skills/ holds pointers;
 *   carried: the names its plugin lists, which get none; held: the deployments that would write those back; make: made where it is missing
 * @typedef {typeof runner} Run
 */

/** The system folder of each dispatcher the schedule names, as dispatch-cron.mjs writes its line. @param {string} text */
export const dispatcherSystems = (text) => [...new Set(linesOf(text).flatMap((l) => {
  const r = readScheduleLine(l);
  return r && 'system' in r ? [r.system] : [];
}))];

/** #2127: each tagged line no reader can read, a deployment not read, so nothing is pruned or switched off for want of it. @param {string} text */
export const scheduleUnread = (text) => linesOf(text).flatMap((l) => {
  const r = readScheduleLine(l);
  return r && 'unread' in r ? [`unread: the schedule's line ${masked(l.trim())} (${r.unread})`] : [];
});

/**
 * The folder a pinned product's skills are read from, since git holds none of them: the installed release its origin/main names, else,
 * until that one is installed, the release laid here; null where the commit holds them itself.
 * @param {Deployment} d @param {string} [home] @returns {string | null}
 */
function releaseOf({ checkout, system }, home = os.homedir()) {
  try {
    const pin = readPin(checkout, { ref: 'origin/main' });
    if (!pin) return null;
    const installed = path.join(releasesDir(home), pin.release, SYSTEM_FOLDER);
    return fs.existsSync(path.join(installed, 'skills')) ? installed : system;
  } catch {
    return null;
  }
}

/** @param {string[]} systems @param {Run} run @param {string} home @returns {{ deployments: Deployment[], unread: string[] }} */
function deploymentsOf(systems, run, home) {
  const git = (/** @type {string} */ dir, /** @type {string[]} */ args) => {
    const r = run('git', ['-C', dir, ...args], { timeout: 20_000 });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  /** @type {Deployment[]} */
  const deployments = [];
  const unread = [];
  for (const system of systems) {
    const checkout = git(system, ['rev-parse', '--show-toplevel']);
    const prefix = checkout && git(system, ['rev-parse', '--show-prefix']);
    const remote = checkout && parseRemote(git(checkout, ['remote', 'get-url', 'origin']));
    if (checkout && prefix != null && remote) {
      const d = { repo: `${remote.owner}/${remote.name}`, checkout, prefix, system };
      deployments.push({ ...d, release: releaseOf(d, home) });
    } else unread.push(`unread: ${system} is no checkout with a GitHub origin`);
  }
  return { deployments: deployments.sort((a, b) => a.repo.localeCompare(b.repo)), unread };
}

/** @param {string} system @returns {Head[]} */
export function skillsIn(system) {
  const dir = path.join(system, 'skills');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).sort().flatMap((name) => {
    const head = frontMatter(readIfThere(path.join(dir, name, 'SKILL.md')) ?? '');
    return head?.name === name && head.description ? [head] : [];
  });
}

/**
 * #660: the label leads, since the menu cuts a description's end; #2159: one over the budget is cut on a character, never
 * inside one. @param {string} description @param {number} budget
 */
export function pointerDescription(description, budget) {
  const text = `${POINTER_LABEL}${description}`;
  if (Buffer.byteLength(text, 'utf8') <= budget) return text;
  let bytes = Buffer.byteLength('…', 'utf8');
  let cut = '';
  for (const ch of text) {
    bytes += Buffer.byteLength(ch, 'utf8');
    if (bytes > budget) break;
    cut += ch;
  }
  return `${cut.trimEnd()}…`;
}

/** The name the launcher is laid by: `rt`, or its second one where rt is another program, as bin/install.sh has it. @param {string} home */
function launcherName(home) {
  try {
    return /^# @rt-launcher@$/m.test(fs.readFileSync(path.join(home, '.local', 'bin', 'rt'), 'utf8')) ? 'rt' : 'rational-trains';
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT' ? 'rt' : 'rational-trains';
  }
}

/** Step 3, where no system is found: rt-setup is the skill that installs it (#2866), any other stops. @param {string} name */
function notInstalled(name) {
  const line = `   \`${INSTALL_LAUNCHER}\``;
  if (name !== 'rt-setup') return ['3. Where neither file is there, say in one sentence that Rational Trains is not installed here, give this line, which installs it and renews an old launcher, and stop:', line];
  return [
    '3. Where neither file is there, Rational Trains is not installed on this machine, or its launcher is older than the command. Say so in one sentence, show this line, which installs it and renews an old launcher, and ask whether to run it:',
    line,
    "   On the person's yes run it, then the command of step 1, chosen anew, and follow what it prints. On a no, say that nothing was installed and that this line is the way to it whenever they want it, and stop.",
  ];
}

/**
 * A pointer's SKILL.md. @param {Head} head its description as it is listed
 * @param {string | null} launcher the machine's; null in the plugin (#2866), whose one text serves every machine, so it tells the two names apart
 */
export function pointerText({ name, description }, launcher) {
  const plugin = launcher === null;
  const commandOf = (/** @type {string} */ each) => `~/.local/bin/${each} skill ${name}`;
  const [first, second] = [commandOf(launcher ?? 'rt'), commandOf('rational-trains')];
  return [
    '---', `name: ${name}`, `description: ${description}`, `allowed-tools: Bash(${first})${plugin ? `, Bash(${second})` : ''}`, '---', MARKER, '',
    'This is a pointer: the skill\'s text is in the release of Rational Trains that the session\'s checkout runs.', '',
    `1. In the folder the session started in, run \`${first}\`${plugin ? ` (\`${second}\` where \`~/.local/bin/rt\` is another program, one without the line \`# @rt-launcher@\`)` : ''} and follow what it prints. A file it links to is read from the folder its first line names.`,
    `2. Only where ${plugin ? 'that program is not there' : `there is no \`~/.local/bin/${launcher}\``}, or it exits 2 and prints no skill, being older than the command: read \`rational-trains/skills/${name}/SKILL.md\` under the product's root, or \`skills/${name}/SKILL.md\` in the system's own checkout, and follow that. A file it links to is read from its folder.`,
    ...notInstalled(name),
    '4. If the command fails in any other way, say its line in one sentence and stop.',
    '5. Skip the text\'s **Versions** step where it has one: the text and the commands it runs are of one release, whatever the plugin\'s is.', '',
  ].join('\n');
}

/** The skills of the newest installed release, by its manifest as bin/rt finds it. @param {string} home @returns {Head[]} */
function newestSkills(home) {
  const dir = releasesDir(home);
  const newest = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((v) => isRelease(v) && fs.existsSync(path.join(dir, v, 'manifest.json'))).sort(compareReleases).at(-1);
  return newest ? skillsIn(path.join(dir, newest, SYSTEM_FOLDER)) : [];
}

/**
 * Every skill any deployment ships, its front matter from the newest installed release, else from the first deployment by repository.
 * @param {Deployment[]} deployments @param {{ home: string, budget: number }} o
 */
function pointerTexts(deployments, { home, budget }) {
  const newest = new Map(newestSkills(home).map((head) => [head.name, head]));
  /** @type {Map<string, Head>} */
  const heads = new Map();
  for (const head of deployments.flatMap((d) => skillsIn(d.release ?? d.system))) if (!heads.has(head.name)) heads.set(head.name, newest.get(head.name) ?? head);
  const launcher = launcherName(home);
  return new Map([...heads].sort(([a], [b]) => a.localeCompare(b)).map(([name, head]) => [name, pointerText({ name, description: pointerDescription(head.description, budget) }, launcher)]));
}

/** ~/.claude and each RT_CLAUDE_ACCOUNTS folder. @param {NodeJS.ProcessEnv} env */
export function configFolders(env) {
  const home = env.HOME || os.homedir();
  const listed = claudeAccountList(loadSettings({ env }).get('claudeAccounts')) ?? [];
  const inHome = (/** @type {string} */ dir) => path.resolve(dir === '~' || dir.startsWith('~/') ? path.join(home, dir.slice(1)) : dir);
  return [...new Set([path.join(home, '.claude'), ...listed.map((a) => inHome(a.dir))])];
}

/** ~/.agents, whose skills/ Codex and Orca read a person's skills from: no Claude account. @param {NodeJS.ProcessEnv} env */
const agentsFolder = (env) => path.join(env.HOME || os.homedir(), '.agents');
/** Where the pointers are, the accounts first. @param {NodeJS.ProcessEnv} env */
const pointerFolders = (env) => [...configFolders(env), agentsFolder(env)];

/** @param {string} file @param {readonly string[]} [markers] */
const isOurs = (file, markers = MARKERS) => fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() === true && isPointer(String(readIfThere(file)), markers);
/** @param {string} dir a skill's folder, a link to one never ours */
const holdsOurs = (dir, markers = MARKERS) => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true && isOurs(path.join(dir, 'SKILL.md'), markers);

/** @typedef {{ written: number, unchanged: number, kept: number, removed: number, left: number }} Count */

/** Why nothing can be written there, null where something can. @param {Place} place */
function closed({ folder, make }) {
  if (!make && !fs.existsSync(folder)) return `skipped: ${folder} is not there`;
  const file = [folder, path.join(folder, 'skills')].find((p) => fs.lstatSync(p, { throwIfNoEntry: false }) && !fs.statSync(p, { throwIfNoEntry: false })?.isDirectory());
  return file ? `kept: ${file} is no folder` : null;
}

/** @param {Place} place @param {{ dryRun: boolean, lines: string[], n: Count }} o */
function write({ folder, texts }, { dryRun, lines, n }) {
  for (const [name, text] of texts) {
    const dir = path.join(folder, 'skills', name);
    const file = path.join(dir, 'SKILL.md');
    const there = fs.lstatSync(dir, { throwIfNoEntry: false });
    if ((there && !there.isDirectory()) || (fs.lstatSync(file, { throwIfNoEntry: false }) && !isOurs(file))) {
      n.kept++;
      lines.push(`kept: ${file} is not the system's pointer`);
      continue;
    }
    if (readIfThere(file) === text) {
      n.unchanged++;
      continue;
    }
    n.written++;
    lines.push(`${dryRun ? 'would write' : 'wrote'} ${file}`);
    if (dryRun) continue;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${file}.${process.pid}.tmp`, text);
    fs.renameSync(`${file}.${process.pid}.tmp`, file);
  }
}

/** @param {Place} place @param {{ dryRun: boolean, prune: boolean, markers: readonly string[], lines: string[], n: Count }} o */
function remove({ folder, texts, carried = [], held }, { dryRun, prune, markers, lines, n }) {
  const skills = path.join(folder, 'skills');
  if (!fs.existsSync(skills)) return;
  for (const name of fs.readdirSync(skills).sort()) {
    if (texts.has(name)) continue;
    const dir = path.join(skills, name);
    const listed = carried.includes(name);
    if (!holdsOurs(dir, markers)) {
      if (!listed) continue;
      n.kept++;
      lines.push(`kept: ${path.join(dir, 'SKILL.md')} is not the system's pointer`);
    } else if (listed && held) {
      n.left++;
    } else if (prune) {
      n.removed++;
      lines.push(`${dryRun ? 'would remove' : 'removed'} ${dir}: ${listed ? `the plugin that ${folder}'s own settings turn on lists ${name}` : `no deployment here ships ${name}`}`);
      if (dryRun) continue;
      fs.rmSync(refuseRealHome(path.join(dir, 'SKILL.md')));
      if (!fs.readdirSync(dir).length) fs.rmdirSync(refuseRealHome(dir));
    }
  }
}

/**
 * Never over a file without a marker; a stale pointer goes only when every deployment was read.
 * @param {{ places: Place[], prune: boolean, dryRun?: boolean, markers?: readonly string[] }} o  markers: whose pointers are removed
 */
function applyPlaces({ places, prune, dryRun = false, markers = MARKERS }) {
  /** @type {string[]} */
  const lines = [];
  const n = { written: 0, unchanged: 0, kept: 0, removed: 0, left: 0 };
  for (const place of places) {
    const why = closed(place);
    if (why) {
      lines.push(why);
      continue;
    }
    write(place, { dryRun, lines, n });
    const before = n.left;
    remove(place, { dryRun, prune, markers, lines, n });
    if (n.left > before) lines.push(`left: ${n.left - before} pointer(s) in ${place.folder}, whose own settings turn the plugin on: ${place.held} would write them back`);
  }
  return { lines, n };
}

/** The same pointers in each folder, none of them made. @param {{ texts: Map<string, string>, folders: string[], prune: boolean, dryRun?: boolean }} o */
export const applyPointers = ({ texts, folders, prune, dryRun }) => applyPlaces({ places: folders.map((folder) => ({ folder, texts })), prune, dryRun });

/** #763: the plugin serves a deployment whose settings enable it, so no Claude account gets a pointer for it. @param {Deployment} d */
const pluginServes = (d) => {
  try {
    return enables(readClaudeSettings(d.checkout), catalog(d.system));
  } catch {
    return false;
  }
};

/**
 * The skills a Claude account lists from the plugin its own settings turn on; none until it loads.
 * @param {string} folder @returns {string[]}
 */
function carriedBy(folder) {
  const cat = catalog();
  if (!enables(readJson(path.join(folder, 'settings.json')), cat)) return [];
  return accountPlugin(folder, cat).skills.map((s) => s.name);
}

/** A deployment whose tick writes the pointers from before `rt skill`, and each one taken away anew. @param {Deployment} d */
function writesOld(d) {
  const writer = readIfThere(path.join(d.system, 'lib', 'skill-pointers.mjs'));
  return writer !== null && !writer.includes(MARKER);
}

/** Two folders that lead to one skills/ are one place, a name either needs written there: else each would undo the other. @param {Place[]} places */
function apart(places) {
  /** @type {Map<string, Place>} */
  const by = new Map();
  for (const place of places) {
    const skills = path.join(place.folder, 'skills');
    const at = fs.existsSync(skills) ? fs.realpathSync(skills) : skills;
    const first = by.get(at);
    by.set(at, first ? { ...first, texts: new Map([...first.texts, ...place.texts]), carried: [...(first.carried ?? []), ...(place.carried ?? [])] } : place);
  }
  return [...by.values()];
}

/** Every deployment the machine's schedule names, and each line or folder of it that is not read. @param {{ env?: NodeJS.ProcessEnv, run?: Run, schedule?: string }} [o] */
export function machineDeployments({ env = process.env, run = runner, schedule } = {}) {
  const home = env.HOME || os.homedir();
  const text = schedule ?? readSchedule({ home, crontab: env.DISPATCH_CRONTAB || 'crontab' }, run);
  const { deployments, unread } = deploymentsOf(dispatcherSystems(text), run, home);
  return { deployments, unread: [...unread, ...scheduleUnread(text)] };
}

/** @param {{ env?: NodeJS.ProcessEnv, run?: Run, schedule?: string }} [o] */
export function pointerPlan({ env = process.env, run = runner, schedule } = {}) {
  const home = env.HOME || os.homedir();
  const { deployments, unread } = machineDeployments({ env, run, schedule });
  const older = deployments.filter(writesOld);
  const plugin = deployments.filter(pluginServes).map((d) => d.repo);
  const texts = pointerTexts(deployments, { home, budget: descriptionBudget(env) });
  const names = new Set(deployments.filter((d) => !plugin.includes(d.repo)).flatMap((d) => skillsIn(d.release ?? d.system).map((s) => s.name)));
  const held = older.map((d) => `${d.repo} (${rtVersion(path.join(d.system, 'VERSION')) ?? 'no version'})`).join(', ');
  /** @param {string} folder @returns {Place} */
  const account = (folder) => {
    const carried = carriedBy(folder);
    return { folder, texts: new Map([...texts].filter(([name]) => names.has(name) && !carried.includes(name))), carried, held };
  };
  const places = deployments.length || unread.length ? apart([...configFolders(env).map(account), { folder: agentsFolder(env), texts, make: true }]) : [];
  return { deployments, unread, older, texts, places, plugin, home };
}

/** #2869: a failure is said, and stops no pointer. @param {string} home @param {boolean} dryRun */
function rulesStep(home, dryRun) {
  try {
    return ruleAccounts({ home, carried: carriedBy, dryRun });
  } catch (error) {
    return { lines: [`the accounts' record is not read (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)})`], changed: 0 };
  }
}

/**
 * `lib/skills.mjs --pointers`: the last line sums it up. @param {{ env?: NodeJS.ProcessEnv, run?: Run, dryRun?: boolean, schedule?: string, plan?: ReturnType<typeof pointerPlan>, rules?: boolean }} [o]
 *   rules: the accounts the setup put the plugin into get a new skill's overrides too
 */
export function writePointers({ env, run, dryRun = false, schedule, plan = pointerPlan({ env, run, schedule }), rules = true } = {}) {
  if (!plan.deployments.length && !plan.unread.length) return { lines: ['skill pointers: none, no dispatcher on this machine names a checkout yet; the first tick after its install writes them'], plan, changed: 0 };
  const { lines, n } = applyPlaces({ places: plan.places, prune: !plan.unread.length, dryRun });
  const ruled = rules ? rulesStep(plan.home, dryRun) : { lines: [], changed: 0 };
  const repos = [...new Set(plan.deployments.map((d) => d.repo))].join(', ') || 'none read';
  const more = [
    ...(plan.unread.length ? [`, ${plan.unread.length} deployment(s) unread, so none removed`] : []),
    ...(n.left ? [`, ${n.left} left beside the plugin until ${plan.places.find((p) => p.held)?.held} is updated`] : []),
    ...(plan.plugin.length ? [`; no Claude account gets one for ${plan.plugin.join(', ')}, whose plugin serves its skills`] : []),
    ...ruled.lines.map((l) => `; ${l}`),
  ].join('');
  const sum = `skill pointers${dryRun ? ' (a dry run, nothing written)' : ''}: ${plan.texts.size} skill(s) of ${repos} in ${plan.places.length} folder(s): ${n.written} written, ${n.unchanged} unchanged, ${n.kept} kept, ${n.removed} removed${more}`;
  return { lines: [...plan.unread, ...lines, sum], plan, changed: n.written + n.removed + ruled.changed };
}

/**
 * #2865: where every deployment left here runs a release from before `rt skill`, whose writer neither updates nor removes these
 * pointers, they are taken back, and that writer lays its own; null anywhere else.
 * @param {{ env?: NodeJS.ProcessEnv, run?: Run, schedule?: string, dryRun?: boolean }} [o] @returns {string[] | null}
 */
export function takeBack({ env = process.env, run, schedule, dryRun = false } = {}) {
  const { deployments, unread, older } = pointerPlan({ env, run, schedule });
  if (unread.length || !older.length || older.length < deployments.length) return null;
  const { n } = applyPlaces({ places: pointerFolders(env).map((folder) => ({ folder, texts: new Map() })), prune: true, dryRun, markers: [MARKER] });
  return n.removed ? [`skill pointers: ${n.removed} ${dryRun ? 'would be taken back' : 'taken back'}, as ${older.map((d) => d.repo).join(', ')} runs a release that writes its own`] : [];
}

/**
 * An uninstall's step, for the deployments `schedule` still has: the pointers a folder already holds are rewritten and none is added
 * (#1107); with no deployment left every one goes (#436).
 * @param {{ env: NodeJS.ProcessEnv, run?: Run, schedule: string, dryRun: boolean }} o @returns {string[]}
 */
export function uninstallPointers({ env, run, schedule, dryRun }) {
  const plan = pointerPlan({ env, run, schedule });
  if (!plan.deployments.length && !plan.unread.length) return [...applyPointers({ texts: new Map(), folders: pointerFolders(env), prune: true, dryRun }).lines, 'skill pointers: no deployment left here, every marked pointer pruned'];
  const places = plan.places.map((p) => ({ ...p, make: false, texts: new Map([...p.texts].filter(([name]) => holdsOurs(path.join(p.folder, 'skills', name)))) }));
  return takeBack({ env, run, schedule, dryRun }) ?? writePointers({ plan: { ...plan, places }, dryRun, rules: false }).lines;
}

/**
 * The tick's step: it writes only what differs on disk (a new or removed skill, a folder that appeared, a pointer deleted),
 * and says a line only then, or when it failed.
 * @param {{ env: NodeJS.ProcessEnv, [place: string]: any }} c  the tick's config: its worktree, home and crontab @param {Run} run @param {{ dry: boolean }} o
 * @returns {string | null}
 */
export function pointerStep(c, run, { dry }) {
  try {
    if (!fs.existsSync(path.join(c.worktree, `${systemPrefix()}skills`))) return null;
    const plan = pointerPlan({ env: c.env, run, schedule: readSchedule(c, run) });
    const would = writePointers({ dryRun: true, plan });
    if (!would.changed) return null;
    if (dry) return would.lines.at(-1) ?? null;
    const home = c.home ?? c.env.HOME ?? os.homedir();
    const hold = holdActivation({ home });
    if (!hold) return `skill pointers not written: an activation runs (it holds ${activationLock(home)}); the next tick writes them`;
    try {
      return writePointers({ plan }).lines.at(-1) ?? null;
    } finally {
      hold.release();
    }
  } catch (error) {
    return `skill pointers not written (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}); the next tick tries again`;
  }
}
