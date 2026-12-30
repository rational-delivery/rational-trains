#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/skills.mjs [--sync | --listing | --pointers [--dry-run | --held]]: holds each tracked copy in .claude/skills/
// to its source, and in the system's own repository the plugin's pointers too (#2866); --sync writes them first, --listing prints
// what the skills add to a session's start. Exit 1 when out of step. --pointers writes a pointer per shipped skill into ~/.claude,
// each RT_CLAUDE_ACCOUNTS folder and ~/.agents: #425; and into an account the setup put the plugin into, the overrides of a skill
// the plugin lists since, so it is listed once: #2869
// Both folders are three deep, so a copy's relative links resolve alike and it stays the source byte for byte.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain } from './main.mjs';
import { activationLock, holdActivation } from './files.mjs';
import { descriptionBudget, frontMatter, listedBytes, POINTER_LABEL } from './front-matter.mjs';
import { REPO_ROOT } from './product.mjs';
import { systemPrefix } from './system-root.mjs';
import { estimateTokens } from './tokens.mjs';
import { catalog, CLAUDE_SETTINGS, enables, MARKETPLACE_FILE, readClaudeSettings, ruleSkills, unruled } from './plugin-settings.mjs';
import { pointerText, skillsIn, writePointers } from './skill-pointers.mjs';

export { descriptionBudget, frontMatter, listedBytes, POINTER_LABEL };

export const SKILLS_SOURCE = `${systemPrefix()}skills/`;
export const SKILLS_HOST = '.claude/skills/';
/** The pointers the plugin lists in place of the skills' texts (#2866), from the system's root. */
const PLUGIN_SKILLS = 'plugin/skills/';
const SYSTEM_PREFIX = 'train-';
/** Skills in SKILLS_HOST that need no source; boundary.mjs reads it too. Never a `train-*` name. @type {readonly string[]} */
export const PRODUCT_SKILLS = Object.freeze([]);

/** @param {string} file */
export const hostPathOf = (file) => (file.startsWith(SKILLS_SOURCE) ? `${SKILLS_HOST}${file.slice(SKILLS_SOURCE.length)}` : null);
/** @param {string} file */
export const sourcePathOf = (file) => (file.startsWith(SKILLS_HOST) ? `${SKILLS_SOURCE}${file.slice(SKILLS_HOST.length)}` : null);
/** The skill folder of a path under either folder, '' for a loose file, null outside. @param {string} file */
export const skillOf = (file) => {
  const rest = file.startsWith(SKILLS_SOURCE) ? file.slice(SKILLS_SOURCE.length) : file.startsWith(SKILLS_HOST) ? file.slice(SKILLS_HOST.length) : null;
  if (rest === null) return null;
  return rest.includes('/') ? rest.split('/')[0] : '';
};

/** @param {string} main @param {string} skill @param {{ name: string, description: string } | null} head @param {number} budget @returns {string | null} */
function headProblem(main, skill, head, budget) {
  if (!head) return `${main}: no front matter (--- name: … description: … ---): Claude Code would not list it`;
  if (head.name !== skill) return `${main}: its front matter names "${head.name}", its folder "${skill}": Claude Code lists it by the name, the copy lands by the folder`;
  if (!head.description) return `${main}: no description: Claude Code chooses a skill by it`;
  const bytes = listedBytes(head.description);
  return bytes > budget ? `${main}: its description is ${bytes} bytes with the pointer's label, over RT_SKILL_DESCRIPTION_BYTES (${budget}): every session lists it at its start, so move its detail into the skill's body` : null;
}

/**
 * What does not hold, one line each.
 * @param {string[]} files relative, with forward slashes
 * @param {(file: string) => string} read
 * @param {{ productSkills?: readonly string[], budget?: number }} [options] budget: RT_SKILL_DESCRIPTION_BYTES
 * @returns {string[]}
 */
export function skillProblems(files, read, { productSkills = PRODUCT_SKILLS, budget = Infinity } = {}) {
  const problems = [];
  const have = new Set(files);
  const sync = `node ${systemPrefix()}lib/skills.mjs --sync`;
  const skills = new Set();
  const sourced = new Set(files.filter((f) => f.startsWith(SKILLS_SOURCE)).map(skillOf).filter(Boolean));
  for (const file of files) {
    const skill = skillOf(file);
    if (skill === null) continue;
    if (skill === '') {
      problems.push(`${file}: a file loose in ${file.startsWith(SKILLS_SOURCE) ? SKILLS_SOURCE : SKILLS_HOST}: a skill is a folder with a SKILL.md`);
      continue;
    }
    if (file.startsWith(SKILLS_SOURCE)) {
      skills.add(skill);
      const copy = /** @type {string} */ (hostPathOf(file));
      if (!have.has(copy)) problems.push(`${copy}: the copy of ${file} is missing: run ${sync}`);
      else if (read(copy) !== read(file)) problems.push(`${copy}: differs from its source ${file}: edit the source, then run ${sync}`);
      continue;
    }
    const source = /** @type {string} */ (sourcePathOf(file));
    if (have.has(source)) continue;
    if (productSkills.includes(skill) && !skill.startsWith(SYSTEM_PREFIX)) continue;
    problems.push(
      sourced.has(skill)
        ? `${file}: ${source} is gone, so its copy is stale: run ${sync}, which removes it`
        : skill.startsWith(SYSTEM_PREFIX)
        ? `${file}: a ${SYSTEM_PREFIX}* skill with no source: the system's skills live in ${SKILLS_SOURCE}${skill}/ and ${SKILLS_HOST} holds their copies (#1423); move it there and run ${sync}`
        : `${file}: no source in ${SKILLS_SOURCE}${skill}/: put the system's skill there and run ${sync}, or name a product's own skill in PRODUCT_SKILLS (lib/skills.mjs)`,
    );
  }
  for (const skill of [...skills].sort()) {
    const main = `${SKILLS_SOURCE}${skill}/SKILL.md`;
    const problem = have.has(main) ? headProblem(main, skill, frontMatter(read(main)), budget) : `${SKILLS_SOURCE}${skill}/: no SKILL.md: Claude Code would not list it`;
    if (problem) problems.push(problem);
  }
  return problems;
}

/** @param {string} root @param {string} dir from the root, ending in / @returns {string[]} */
export function filesUnder(root, dir) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return [];
  return fs
    .readdirSync(abs, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => path.relative(root, path.join(d.parentPath, d.name)).split(path.sep).join('/'))
    .sort();
}

/**
 * #2866: a pointer per shipped skill and the marketplace entry that lists them, as --sync writes them. Null where no plugin is
 * written: a product's copy is its release's, held by its digest. @param {string} root @returns {Map<string, string> | null}
 */
function pluginFiles(root) {
  if (systemPrefix() || !fs.existsSync(path.join(root, MARKETPLACE_FILE))) return null;
  const heads = skillsIn(root);
  const market = JSON.parse(fs.readFileSync(path.join(root, MARKETPLACE_FILE), 'utf8'));
  market.plugins[0].skills = heads.map((h) => `./${PLUGIN_SKILLS}${h.name}`);
  return new Map([[MARKETPLACE_FILE, `${JSON.stringify(market, null, 2)}\n`], ...heads.map((h) => /** @type {[string, string]} */ ([`${PLUGIN_SKILLS}${h.name}/SKILL.md`, pointerText(h, null)]))]);
}

/** The plugin's files that are not as --sync writes them, and those with no skill. @param {string} root @param {Map<string, string>} files */
function pluginDrift(root, files) {
  const textOf = (/** @type {string} */ f) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8') : null);
  return { stale: [...files].filter(([f, text]) => textOf(f) !== text).map(([f]) => f), extra: filesUnder(root, PLUGIN_SKILLS).filter((f) => !files.has(f)) };
}

/** @param {string} root @returns {{ wrote: string[], removed: string[] }} */
function syncPlugin(root) {
  const files = pluginFiles(root);
  if (!files) return { wrote: [], removed: [] };
  const { stale, extra } = pluginDrift(root, files);
  for (const f of stale) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), String(files.get(f)));
  }
  for (const f of extra) fs.rmSync(path.join(root, f));
  return { wrote: stale, removed: extra };
}

/** @param {string} root @returns {string[]} */
function pointerProblems(root) {
  const files = pluginFiles(root);
  if (!files) return [];
  const { stale, extra } = pluginDrift(root, files);
  const run = 'run node lib/skills.mjs --sync';
  return [
    ...stale.map((f) => (f === MARKETPLACE_FILE ? `${f}: its entry does not list each of ${PLUGIN_SKILLS} once, as the sync writes it: ${run}` : `${f}: ${fs.existsSync(path.join(root, f)) ? 'differs from' : 'missing,'} the pointer its skill's front matter gives: ${run}`)),
    ...extra.map((f) => `${f}: the plugin's pointer to no skill in ${SKILLS_SOURCE}: ${run}`),
  ];
}

/**
 * A host folder with no source at all is left alone: it may be a skill in progress, and the check names it.
 * @param {string} root
 * @returns {{ wrote: string[], removed: string[] }}
 */
export function syncSkills(root) {
  const sources = filesUnder(root, SKILLS_SOURCE).filter((f) => skillOf(f));
  const read = (/** @type {string} */ f) => fs.readFileSync(path.join(root, f));
  const wrote = [];
  for (const file of sources) {
    const copy = /** @type {string} */ (hostPathOf(file));
    const target = path.join(root, copy);
    if (fs.existsSync(target) && read(copy).equals(read(file))) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, file), target);
    wrote.push(copy);
  }
  const synced = new Set(sources.map((f) => skillOf(f)));
  const removed = [];
  for (const copy of filesUnder(root, SKILLS_HOST)) {
    if (!synced.has(skillOf(copy)) || sources.includes(/** @type {string} */ (sourcePathOf(copy)))) continue;
    fs.rmSync(path.join(root, copy));
    removed.push(copy);
  }
  try {
    const settings = ruleSkills(root, [...synced].map(String).sort(), path.join(root, SKILLS_SOURCE, '..'));
    if (settings) wrote.push(settings);
  } catch {
    // The check names a settings file that does not parse.
  }
  const plugin = syncPlugin(root);
  return { wrote: [...wrote, ...plugin.wrote], removed: [...removed, ...plugin.removed] };
}

/** #763: a product that enables the plugin lists each system skill once, the plugin's. @param {string} root @param {string[]} skills @returns {string[]} */
function pluginProblems(root, skills) {
  let value;
  try {
    value = readClaudeSettings(root);
  } catch (error) {
    return [String(/** @type {Error} */ (error).message)];
  }
  if (!value?.enabledPlugins) return [];
  const cat = catalog(path.join(root, SKILLS_SOURCE, '..'));
  const open = enables(value, cat) ? unruled(value, skills, cat) : [];
  return open.length ? [`${CLAUDE_SETTINGS}: it enables ${cat.key}, yet ${open.join(', ')} would be listed twice, a copy or a pointer beside the plugin's: run node ${systemPrefix()}lib/skills.mjs --sync`] : [];
}

/** A session's start lists name and description only. @param {string} root @param {(text: string) => number} estimate */
function listingRows(root, estimate) {
  const skills = filesUnder(root, SKILLS_SOURCE).filter((f) => /^[^/]+\/SKILL\.md$/.test(f.slice(SKILLS_SOURCE.length)));
  return skills.map((file) => {
    const head = frontMatter(fs.readFileSync(path.join(root, file), 'utf8')) ?? { name: skillOf(file) ?? '', description: '' };
    const text = `${head.name}: ${head.description}`;
    return { name: head.name, bytes: Buffer.byteLength(text, 'utf8'), tokens: estimate(text) };
  });
}

/** @param {string} root @param {(text: string) => number} estimate @returns {string[]} */
export function listingLines(root, estimate) {
  const rows = listingRows(root, estimate);
  const sum = (/** @type {'bytes' | 'tokens'} */ k) => rows.reduce((a, r) => a + r[k], 0).toLocaleString('en');
  return [`skills: ${rows.length}, ${sum('bytes')} bytes, ~${sum('tokens')} tokens listed at every session's start`, ...rows.map((r) => `  ${r.name}: ${r.bytes.toLocaleString('en')} bytes, ~${r.tokens.toLocaleString('en')} tokens`)];
}

/** @param {string} root @param {readonly string[]} [productSkills] @param {number} [budget] */
export function checkSkills(root, productSkills = PRODUCT_SKILLS, budget = descriptionBudget()) {
  const sources = filesUnder(root, SKILLS_SOURCE);
  const skills = [...new Set(sources.map(skillOf).filter(Boolean))].map(String);
  return [...skillProblems([...sources, ...filesUnder(root, SKILLS_HOST)], (f) => fs.readFileSync(path.join(root, f), 'utf8'), { productSkills, budget }), ...pluginProblems(root, skills), ...pointerProblems(root)];
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const root = path.resolve(args.find((a) => !a.startsWith('--')) ?? REPO_ROOT);
  if (args.includes('--listing')) {
    for (const line of listingLines(root, estimateTokens)) console.log(line);
  } else if (args.includes('--pointers')) {
    const home = process.env.HOME || os.homedir();
    const hold = holdActivation({ home, held: args.includes('--dry-run') || args.includes('--held') });
    if (!hold) {
      console.log(`skill pointers not written: an activation runs (it holds ${activationLock(home)}); run it again once it ends`);
      process.exitCode = 1;
    } else {
      try {
        for (const line of writePointers({ dryRun: args.includes('--dry-run') }).lines) console.log(line);
      } catch (error) {
        console.log(`skill pointers not written: ${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0]}`);
        process.exitCode = 1;
      } finally {
        hold.release();
      }
    }
  } else {
    if (args.includes('--sync')) {
      const { wrote, removed } = syncSkills(root);
      for (const f of wrote) console.log(`wrote ${f}`);
      for (const f of removed) console.log(`removed ${f}`);
    }
    const problems = checkSkills(root);
    for (const p of problems) console.log(p);
    console.log(problems.length ? `${problems.length} thing${problems.length === 1 ? '' : 's'} out of step` : `every skill has one source in ${SKILLS_SOURCE}, and its copy in ${SKILLS_HOST} is the same`);
    process.exitCode = problems.length ? 1 : 0;
  }
}
