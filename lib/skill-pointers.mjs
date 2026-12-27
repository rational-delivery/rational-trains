// @ts-check
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { quote, runner } from '../train/command-result.mjs';
import { linesOf, readSchedule } from '../train/dispatch-cron.mjs';
import { masked, readScheduleLine } from '../train/watch/schedule-line.mjs';
import { catalog, enables, readClaudeSettings } from '../train/setup/plugin-settings.mjs';
import { activationLock, holdActivation, refuseRealHome } from './files.mjs';
import { claudeAccountList, loadSettings, parseRemote, readIfThere } from './settings.mjs';
import { descriptionBudget, frontMatter, POINTER_LABEL } from './front-matter.mjs';
import { readPin } from './pin.mjs';
import { releasesDir, SYSTEM_FOLDER, systemPrefix } from './system-root.mjs';

export const MARKER = '<!-- rt-skill-pointer: written by lib/skills.mjs --pointers; rewritten, never edit -->';

/**
 * @typedef {{ repo: string, checkout: string, prefix: string, system: string, release?: string | null }} Deployment  release: releaseOf's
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
export function deploymentsOf(systems, run, home) {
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

/** @param {string} system @returns {{ name: string, description: string }[]} */
export function skillsIn(system) {
  const dir = path.join(system, 'skills');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).sort().flatMap((name) => {
    const head = frontMatter(readIfThere(path.join(dir, name, 'SKILL.md')) ?? '');
    return head?.name === name && head.description ? [head] : [];
  });
}

/**
 * #660: the label leads, since the menu cuts a description's end; #2159: the repositories it reads are the body's, and a
 * description over the budget is cut on a character, never inside one. @param {string} description @param {number} budget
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

/** One deployment per repository: two of one repository are one product (#520). @param {{ name: string, description: string }} head @param {Deployment[]} all @param {number} budget */
export function pointerText(head, all, budget) {
  const ships = all.filter((d, i) => all.findIndex((e) => e.repo === d.repo) === i);
  const file = `skills/${head.name}/SKILL.md`;
  const read = (/** @type {Deployment} */ d) => {
    const release = d.release === undefined ? releaseOf(d) : d.release;
    return release ? `\`cat ${quote(path.join(release, file))}\`, its pinned release` : `\`git -C ${quote(d.checkout)} fetch -q origin && git -C ${quote(d.checkout)} show ${quote(`origin/main:${d.prefix}${file}`)}\``;
  };
  const own = ['.claude/', 'rational-trains/', ''].map((p) => `\`${p}skills/${head.name}/SKILL.md\``).join(', ');
  const outside = ships.length === 1 ? `read it from ${ships[0].repo}'s \`origin/main\`, step 2's command` : 'ask which product\'s repository is meant, then read it by step 2\'s command for that one';
  return [
    '---', `name: ${head.name}`, `description: ${pointerDescription(head.description, budget)}`, '---', MARKER, '',
    `This is a machine-wide pointer: it runs the skill \`${head.name}\` of the session's own product, never another product's.`, '',
    '1. Find the session\'s repository: `git rev-parse --show-toplevel` and `git remote get-url origin` in the folder the session started in.',
    "2. If its `origin` is one of these, read the skill from that repository's `origin/main`, so a checkout that is behind still runs the current one:",
    ...ships.map((d) => `   - ${d.repo}: ${read(d)}`),
    `3. Otherwise, if that repository has its own copy (${own} under its root), read that copy: it is this product's skill.`,
    `4. Only in a session with neither: ${outside}.`,
    '5. Follow it exactly; a file it links to is read the same way, from the same place.',
    '6. If the read fails, say so in one sentence and stop.', '',
  ].join('\n');
}

/**
 * Every skill any deployment ships, its front matter from the first by repository.
 * @param {Deployment[]} deployments @param {(system: string) => { name: string, description: string }[]} [read] @param {number} [budget]
 */
export function pointerTexts(deployments, read = skillsIn, budget = descriptionBudget()) {
  /** @type {Map<string, { head: { name: string, description: string }, ships: Deployment[] }>} */
  const by = new Map();
  for (const d of deployments) {
    for (const head of read(d.release ?? d.system)) {
      if (!by.has(head.name)) by.set(head.name, { head, ships: [] });
      by.get(head.name)?.ships.push(d);
    }
  }
  return new Map([...by].sort(([a], [b]) => a.localeCompare(b)).map(([name, { head, ships }]) => [name, pointerText(head, ships, budget)]));
}

/** ~/.claude and each RT_CLAUDE_ACCOUNTS folder. @param {NodeJS.ProcessEnv} env */
export function configFolders(env) {
  const home = env.HOME || os.homedir();
  const listed = claudeAccountList(loadSettings({ env }).get('claudeAccounts')) ?? [];
  const inHome = (/** @type {string} */ dir) => path.resolve(dir === '~' || dir.startsWith('~/') ? path.join(home, dir.slice(1)) : dir);
  return [...new Set([path.join(home, '.claude'), ...listed.map((a) => inHome(a.dir))])];
}

const isOurs = (/** @type {string} */ file) => fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() === true && String(readIfThere(file)).includes(MARKER);

/**
 * Never over a file without the marker; a stale pointer goes only when every deployment was read.
 * @param {{ texts: Map<string, string>, folders: string[], prune: boolean, dryRun?: boolean }} o
 */
export function applyPointers({ texts, folders, prune, dryRun = false }) {
  const lines = [];
  const n = { written: 0, unchanged: 0, kept: 0, removed: 0 };
  for (const folder of folders) {
    if (!fs.existsSync(folder)) {
      lines.push(`skipped: ${folder} is not there`);
      continue;
    }
    const skills = path.join(folder, 'skills');
    for (const [name, text] of texts) {
      const dir = path.join(skills, name);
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
    if (!prune || !fs.existsSync(skills)) continue;
    for (const name of fs.readdirSync(skills).sort()) {
      const dir = path.join(skills, name);
      if (texts.has(name) || !fs.lstatSync(dir).isDirectory() || !isOurs(path.join(dir, 'SKILL.md'))) continue;
      n.removed++;
      lines.push(`${dryRun ? 'would remove' : 'removed'} ${dir}: no deployment here ships ${name}`);
      if (dryRun) continue;
      fs.rmSync(refuseRealHome(path.join(dir, 'SKILL.md')));
      if (!fs.readdirSync(dir).length) fs.rmdirSync(refuseRealHome(dir));
    }
  }
  return { lines, n };
}

/** #763: the plugin serves a deployment whose settings enable it, so no pointer names its repository. @param {Deployment} d */
export const pluginServes = (d) => {
  try {
    return enables(readClaudeSettings(d.checkout), catalog(d.system));
  } catch {
    return false;
  }
};

/** @param {{ env?: NodeJS.ProcessEnv, run?: Run, schedule?: string }} [o] */
export function pointerPlan({ env = process.env, run = runner, schedule } = {}) {
  const home = env.HOME || os.homedir();
  const text = schedule ?? readSchedule({ home, crontab: env.DISPATCH_CRONTAB || 'crontab' }, run);
  const { deployments, unread } = deploymentsOf(dispatcherSystems(text), run, home);
  unread.push(...scheduleUnread(text));
  const plugin = deployments.filter(pluginServes).map((d) => d.repo);
  const texts = pointerTexts(deployments.filter((d) => !plugin.includes(d.repo)), skillsIn, descriptionBudget(env));
  const folders = deployments.length || unread.length ? configFolders(env) : [];
  return { deployments, unread, texts, folders, plugin };
}

/** `lib/skills.mjs --pointers`: the last line sums it up. @param {{ env?: NodeJS.ProcessEnv, run?: Run, dryRun?: boolean, schedule?: string, plan?: ReturnType<typeof pointerPlan> }} [o] */
export function writePointers({ env, run, dryRun = false, schedule, plan = pointerPlan({ env, run, schedule }) } = {}) {
  if (!plan.deployments.length && !plan.unread.length) return { lines: ['skill pointers: none, no dispatcher on this machine names a checkout yet; the first tick after its install writes them'], plan, changed: 0 };
  const { lines, n } = applyPointers({ texts: plan.texts, folders: plan.folders, prune: !plan.unread.length, dryRun });
  const repos = [...new Set(plan.deployments.filter((d) => !plan.plugin?.includes(d.repo)).map((d) => d.repo))].join(', ') || 'none read';
  const plugin = plan.plugin?.length ? `; ${plan.plugin.join(', ')} left out, its plugin serves its skills` : '';
  const sum = `skill pointers${dryRun ? ' (a dry run, nothing written)' : ''}: ${plan.texts.size} skill(s) of ${repos} in ${plan.folders.length} folder(s): ${n.written} written, ${n.unchanged} unchanged, ${n.kept} kept, ${n.removed} removed${plan.unread.length ? `, ${plan.unread.length} deployment(s) unread, so none removed` : ''}${plugin}`;
  return { lines: [...plan.unread, ...lines, sum], plan, changed: n.written + n.removed };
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
