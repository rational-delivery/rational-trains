// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { isRelease } from '../../lib/release.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { CLAUDE_SETTINGS, withoutRules } from './claude-settings.mjs';

export { CLAUDE_SETTINGS };
export const LOCAL_SETTINGS = '.claude/settings.local.json';
export const VERSIONS_ITEM = "the plugin's version beside the copy's";
export const OWN_REPOSITORY = "the system's own repository never loads the plugin: its .claude/skills/ hold the skills";

/** @typedef {Record<string, any>} Json @typedef {{ marketplace: string, plugin: string, key: string }} Catalog */

/** #762: the marketplace's name is read where it is kept, never typed. @param {string} [system] @returns {Catalog} */
export function catalog(system = systemRoot()) {
  const json = JSON.parse(fs.readFileSync(path.join(system, '.claude-plugin/marketplace.json'), 'utf8'));
  const plugin = String(json?.plugins?.[0]?.name ?? '');
  return { marketplace: String(json?.name ?? ''), plugin, key: `${plugin}@${json?.name}` };
}

/** @param {unknown} v @returns {v is Json} */
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** null: no file. Throws, naming the file, when it holds no JSON object: it is the product's, never written over. @param {string} root @returns {Json | null} */
export function readClaudeSettings(root) {
  const file = path.join(root, CLAUDE_SETTINGS);
  if (!fs.existsSync(file)) return null;
  let value;
  try {
    value = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    value = null;
  }
  if (!isObject(value)) throw new Error(`${file} does not parse as a JSON object, so it is left as it is: correct it by hand`);
  return value;
}

/** In Claude Code's own order (#871 F5; since 2.1.323 `enabledPlugins`, then `extraKnownMarketplaces`, last, #1064), so a teammate's install leaves the file as it is. @param {Json} value */
export function settingsText(value) {
  const { enabledPlugins, extraKnownMarketplaces, ...rest } = value;
  return `${JSON.stringify({ ...rest, ...(enabledPlugins === undefined ? {} : { enabledPlugins }), ...(extraKnownMarketplaces === undefined ? {} : { extraKnownMarketplaces }) }, null, 2)}\n`;
}

/** @param {string} root @param {Json} value */
export function writeClaudeSettings(root, value) {
  const file = path.join(root, CLAUDE_SETTINGS);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, settingsText(value));
}

/** #871 F2: Claude Code installs a project's plugin on no trust alone, so each teammate runs this once in the trusted folder. @param {Catalog} cat */
export const teammateInstall = (cat) => ['claude', 'plugin', 'install', cat.key, '--scope', 'project'];

/** The `marketplace add` source of a settings entry, `<repo>@<ref>`; null: no GitHub repository to add. @param {Json | null} value @param {Catalog} cat */
export function pinnedSource(value, cat) {
  const source = value?.extraKnownMarketplaces?.[cat.marketplace]?.source;
  if (source?.source !== 'github' || typeof source.repo !== 'string' || !source.repo) return null;
  return typeof source.ref === 'string' && source.ref ? `${source.repo}@${source.ref}` : source.repo;
}

/**
 * #1064: `claude plugin install` never reads a project's extraKnownMarketplaces, so in an empty profile it finds no plugin: each
 * teammate adds the marketplace at the product's pin first, then installs. @param {Catalog} cat @param {string} source `<repo>@<ref>`
 */
export const teammateSteps = (cat, source) => [['claude', 'plugin', 'marketplace', 'add', source], teammateInstall(cat)];

/** The skills a system folder ships: a folder with a SKILL.md. @param {string} system @returns {string[]} */
export const skillsIn = (system) => {
  const dir = path.join(system, 'skills');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, 'SKILL.md'))).sort() : [];
};

/** The rule (#763): a bare name off hides a project copy and a pointer alike; the plugin's own name on, so the bare one never hides it. @param {string[]} skills @param {Catalog} cat */
const overridesFor = (skills, cat) => Object.fromEntries(skills.flatMap((n) => [[n, 'off'], [`${cat.plugin}:${n}`, 'on']]));

/** The tag a marketplace source is pinned at: the copy's release. @param {string} version */
export const pinRef = (version) => `v${version}`;

/** The release a copy holds, x.y.z, which its plugin is pinned to. @param {string} [system] */
export function copyRelease(system = systemRoot()) {
  const file = path.join(system, 'VERSION');
  const version = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
  if (!isRelease(version)) throw new Error(`${file} names no release (x.y.z), so the plugin has no version to be pinned to: update the copy first`);
  return version;
}

/**
 * #838: pinned to the copy's release like a dependency, with no autoUpdate, so the plugin moves only when the copy does.
 * @param {string} repo the marketplace's repository @param {string[]} skills @param {Catalog} cat
 * @param {string} version the target product's copy's, never the runner's (#909) @returns {Record<string, Json>}
 */
export const pluginEntries = (repo, skills, cat, version) => ({
  extraKnownMarketplaces: { [cat.marketplace]: { source: { source: 'github', repo, ref: pinRef(version) } } },
  enabledPlugins: { [cat.key]: true },
  skillOverrides: overridesFor(skills, cat),
});

/** Every other key kept; a container that is not an object stops it. @param {Json | null} value @param {Record<string, Json>} entries @returns {Json} */
export function merged(value, entries) {
  const out = { ...(value ?? {}) };
  for (const [key, add] of Object.entries(entries)) {
    if (out[key] != null && !isObject(out[key])) throw new Error(`${CLAUDE_SETTINGS}: its ${key} is not an object, so it is left as it is: correct it by hand`);
    out[key] = { ...(out[key] ?? {}), ...add };
  }
  return out;
}

/** Exactly the entries named, and a container they leave empty. @param {Json} value @param {Record<string, Json>} entries @returns {Json} */
function without(value, entries) {
  const out = { ...value };
  for (const [key, drop] of Object.entries(entries)) {
    if (!isObject(out[key])) continue;
    const rest = Object.fromEntries(Object.entries(out[key]).filter(([k]) => !Object.hasOwn(drop, k)));
    if (Object.keys(rest).length) out[key] = rest;
    else delete out[key];
  }
  return out;
}

/** Each entry a write adds, changes or removes, as JSON. @param {Json | null} before @param {Json} after @returns {string[]} */
export function changeLines(before, after) {
  const lines = [];
  for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after)])) {
    const was = isObject(before?.[key]) ? before[key] : {};
    const now = isObject(after[key]) ? after[key] : {};
    for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) {
      const [a, b] = [JSON.stringify(was[k]), JSON.stringify(now[k])];
      if (a !== b) lines.push(b === undefined ? `- ${key}.${k}: ${a}` : `+ ${key}.${k}: ${b}${a === undefined ? '' : ` (was ${a})`}`);
    }
  }
  return lines;
}

/** @param {Json | null} value @param {Catalog} cat */
export const enables = (value, cat) => value?.enabledPlugins?.[cat.key] === true;

/** #822 C21: the plugin on and its marketplace known, without which Claude Code cannot fetch it. @param {Json | null} value @param {Catalog} cat */
export const registered = (value, cat) => enables(value, cat) && isObject(value?.extraKnownMarketplaces?.[cat.marketplace]);

/** The skills whose overrides the rule lacks. @param {Json | null} value @param {string[]} skills @param {Catalog} cat */
export const unruled = (value, skills, cat) => skills.filter((n) => value?.skillOverrides?.[n] !== 'off' || value?.skillOverrides?.[`${cat.plugin}:${n}`] !== 'on');

/**
 * What a session lists, as Claude Code lists it: a personal skill over a project one of its name, a plugin's apart under its
 * own name; an override off hides a name, and a plugin's skill with no override of its own takes its bare name's.
 * @param {{ project: string[], personal: string[], plugin: string[], prefix: string, overrides?: Record<string, string> }} o @returns {string[]}
 */
export function listed({ project, personal, plugin, prefix, overrides = {} }) {
  const off = (/** @type {string} */ n, bare = n) => (overrides[n] ?? overrides[bare]) === 'off';
  return [...new Set([...personal, ...project])].filter((n) => !off(n)).concat(plugin.filter((n) => !off(`${prefix}:${n}`, n)).map((n) => `${prefix}:${n}`));
}

/** The names a listing holds more than once, by their bare name. @param {string[]} names */
export const twice = (names) => [...new Set(names.map((n) => n.split(':').at(-1)).filter((n, i, all) => all.indexOf(n) !== i))];

/** @param {string} file */
const textAt = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
/** @param {string} dir */
const namesAt = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
/** @param {string | null} text @returns {Json | null} */
const jsonOf = (text) => {
  try {
    const v = JSON.parse(text ?? 'null');
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
};

/**
 * #2159: what one Claude account's session lists in a checkout: the account's settings.json, the project's, then its local
 * file, the last that names the plugin or an override winning; a shared pointer the overrides hide is no duplicate.
 * @param {{ account: string, root: string, system: string, read?: (file: string) => string | null, list?: (dir: string) => string[] }} o
 */
export function sessionListing({ account, root, system, read = textAt, list = namesAt }) {
  const cat = catalog(system);
  const files = [path.join(account, 'settings.json'), path.join(root, CLAUDE_SETTINGS), path.join(root, LOCAL_SETTINGS)].map((f) => jsonOf(read(f)) ?? {});
  const plugin = files.map((v) => v.enabledPlugins?.[cat.key]).reduce((on, said) => (typeof said === 'boolean' ? said : on), false);
  const overrides = Object.assign({}, ...files.map((v) => (isObject(v.skillOverrides) ? v.skillOverrides : {})));
  const skills = (/** @type {string} */ dir) => list(dir).filter((n) => read(path.join(dir, n, 'SKILL.md')) != null).sort();
  const personal = skills(path.join(account, 'skills'));
  const names = listed({ project: skills(path.join(root, '.claude', 'skills')), personal, plugin: plugin ? skills(path.join(system, 'skills')) : [], prefix: cat.plugin, overrides });
  const dirOf = (/** @type {string} */ n) => (n.startsWith(`${cat.plugin}:`) ? path.join(system, 'skills', n.slice(cat.plugin.length + 1)) : path.join(personal.includes(n) ? path.join(account, 'skills') : path.join(root, '.claude', 'skills'), n));
  return { plugin, key: cat.key, prefix: cat.plugin, names, twice: twice(names), files: names.map((name) => ({ name, file: path.join(dirOf(name), 'SKILL.md') })) };
}

/** The sync's part (#763): a product that enables the plugin gets the overrides of a skill its copy adds; null: nothing to write. @param {string} root @param {string[]} skills @param {string} system */
export function ruleSkills(root, skills, system) {
  const value = readClaudeSettings(root);
  if (!isObject(value?.enabledPlugins)) return null;
  const cat = catalog(system);
  if (!enables(value, cat) || !unruled(value, skills, cat).length) return null;
  writeClaudeSettings(root, merged(value, { skillOverrides: overridesFor(skills, cat) }));
  return CLAUDE_SETTINGS;
}

/** What the uninstall takes out: the two keys and the rule's overrides, nothing else. @param {Json} value @param {string[]} skills @param {Catalog} cat */
export const withoutPlugin = (value, skills, cat) =>
  without(value, { extraKnownMarketplaces: { [cat.marketplace]: true }, enabledPlugins: { [cat.key]: true }, skillOverrides: overridesFor(skills, cat) });

/** #827 L3: a skill a newer copy adds is ruled before this copy knows it. @param {Json | null} value @param {Catalog} cat */
export const ruledIn = (value, cat) => Object.keys(isObject(value?.skillOverrides) ? value.skillOverrides : {}).filter((n) => !n.includes(':') && !unruled(value, [n], cat).length);

/** @param {string | null} text */
const parsed = (text) => (text == null ? {} : JSON.parse(text));

/** #871: an object's keys in one order, an array's items as they are. @param {unknown} v @returns {unknown} */
const keyOrdered = (v) => (Array.isArray(v) ? v.map(keyOrdered) : isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, keyOrdered(v[k])])) : v);

/**
 * #763: the settings differ from origin/main's by the plugin's entries alone, so a commit of them carries no change of the person's;
 * key order is no change (#871). #2156: the factory's allow rules are the copy's too, beside the plugin's or with no plugin on.
 * @param {string} text @param {string | null} main
 */
export function pluginChangeAlone(text, main) {
  try {
    const cat = catalog();
    const [now, was] = [parsed(text), parsed(main)];
    const skills = [...new Set([...skillsIn(systemRoot()), ...ruledIn(now, cat), ...ruledIn(was, cat)])];
    const ruled = (/** @type {Json} */ v) => withoutRules(v) ?? {};
    const bare = (/** @type {Json} */ v) => JSON.stringify(keyOrdered(enables(now, cat) ? withoutPlugin(ruled(v), skills, cat) : ruled(v)));
    return bare(now) === bare(was);
  } catch {
    return false;
  }
}

/** #827 L16: the plugin on here and not on origin/main, whatever else changed. @param {string} text @param {string | null} main */
export function pluginUnshared(text, main) {
  try {
    const cat = catalog();
    return enables(parsed(text), cat) && !enables(parsed(main), cat);
  } catch {
    return false;
  }
}

/** The deployment check's item: the two keys, and each skill listed once. @param {string | null} root @param {string} rt the system's prefix @returns {{ ok: boolean | null, note: string }} */
export function pluginVerdict(root, rt) {
  try {
    if (!root || fs.realpathSync(root) === systemRoot()) return { ok: null, note: OWN_REPOSITORY };
    const value = readClaudeSettings(root);
    const cat = catalog();
    if (!enables(value, cat)) return { ok: true, note: `not registered, which is optional: \`node ${rt}train/setup/wizard.mjs --only plugin\` offers it` };
    if (!registered(value, cat)) return { ok: false, note: `${cat.key} is on, yet ${CLAUDE_SETTINGS} names no ${cat.marketplace} in extraKnownMarketplaces: \`node ${rt}train/setup/wizard.mjs --only plugin\`, then commit ${CLAUDE_SETTINGS}` };
    const open = unruled(value, skillsIn(systemRoot()), cat);
    if (open.length) return { ok: false, note: `${cat.key} is on, yet ${open.join(', ')} would be listed twice: \`node ${rt}lib/skills.mjs --sync\`, then commit ${CLAUDE_SETTINGS}` };
    return { ok: true, note: `${cat.key} and its marketplace, each skill listed once` };
  } catch (error) {
    return { ok: false, note: String(/** @type {Error} */ (error).message).split('\n')[0].slice(0, 200) };
  }
}
