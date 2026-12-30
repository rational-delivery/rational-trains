// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { quote } from './command-result.mjs';
import { declarationsOf, mismatchOf, sameSource, sourceIn } from './marketplace-source.mjs';
import { isRelease } from './release.mjs';
import { systemRoot } from './system-root.mjs';
import { CLAUDE_SETTINGS, withoutRules } from '../train/setup/claude-settings.mjs';

export { CLAUDE_SETTINGS };
export const LOCAL_SETTINGS = '.claude/settings.local.json';
export const VERSIONS_ITEM = "the plugin's version beside the copy's";
export const OWN_REPOSITORY = "the system's own repository never loads the plugin: its .claude/skills/ hold the skills";

/** @typedef {Record<string, any>} Json @typedef {{ marketplace: string, plugin: string, key: string }} Catalog @typedef {import('./marketplace-source.mjs').From} From */

/** @typedef {{ account: string, root: string, system: string } & From} Session */

/** From the system's root. */
export const MARKETPLACE_FILE = '.claude-plugin/marketplace.json';

/** #762: the marketplace's name is read where it is kept, never typed. @param {string} [system] @returns {Catalog} */
export function catalog(system = systemRoot()) {
  const json = JSON.parse(fs.readFileSync(path.join(system, MARKETPLACE_FILE), 'utf8'));
  const plugin = String(json?.plugins?.[0]?.name ?? '');
  return { marketplace: String(json?.name ?? ''), plugin, key: `${plugin}@${json?.name}` };
}

/** @param {unknown} v @returns {v is Json} */
export const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** null: no file. Throws, naming the file, when it holds no JSON object: it is another's, never written over. @param {string} file @returns {Json | null} */
export function readSettingsFile(file) {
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

/** The product's. @param {string} root */
export const readClaudeSettings = (root) => readSettingsFile(path.join(root, CLAUDE_SETTINGS));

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

/** @param {any} source */
function githubSource(source) {
  if (source?.source !== 'github' || typeof source.repo !== 'string' || !source.repo) return null;
  return typeof source.ref === 'string' && source.ref ? `${source.repo}@${source.ref}` : source.repo;
}

/** The `marketplace add` source of a settings entry, `<repo>@<ref>`; null: no GitHub repository to add. @param {Json | null} value @param {Catalog} cat */
export const pinnedSource = (value, cat) => githubSource(value?.extraKnownMarketplaces?.[cat.marketplace]?.source);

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
export const overridesFor = (skills, cat) => Object.fromEntries(skills.flatMap((n) => [[n, 'off'], [`${cat.plugin}:${n}`, 'on']]));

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

/** Every other key kept; a container that is not an object stops it. @param {Json | null} value @param {Record<string, Json>} entries @param {string} [file] whose they are @returns {Json} */
export function merged(value, entries, file = CLAUDE_SETTINGS) {
  const out = { ...(value ?? {}) };
  for (const [key, add] of Object.entries(entries)) {
    if (out[key] != null && !isObject(out[key])) throw new Error(`${file}: its ${key} is not an object, so it is left as it is: correct it by hand`);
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
 * The skills a session lists from the plugin rooted at `system`, each with its folder (#2866): those its marketplace entry lists,
 * its pointers; skills/ where the entry lists none, as before 0.8.14.
 * @param {string} system @param {{ read?: (file: string) => string | null, list?: (dir: string) => string[] }} [o]
 */
export function pluginSkills(system, { read = textAt, list = namesAt } = {}) {
  const named = jsonOf(read(path.join(system, MARKETPLACE_FILE)))?.plugins?.[0]?.skills;
  const dirs = Array.isArray(named) ? named.map((d) => path.join(system, String(d))) : list(path.join(system, 'skills')).map((n) => path.join(system, 'skills', n));
  return dirs.map((dir) => ({ name: path.basename(dir), dir })).filter(({ dir }) => read(path.join(dir, 'SKILL.md')) != null).sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Where the plugin's pointers are, one per skill (#2866). */
const POINTERS = path.join('plugin', 'skills');

/** @param {string} system @param {{ dir: string }[]} skills its plugin's */
const allPointers = (system, skills) => skills.length > 0 && skills.every(({ dir }) => path.dirname(dir) === path.join(system, POINTERS));

/** Whether a plugin installed from the marketplace at `system` lists its pointers and no skill's text (#2867). @param {string} system */
export const hasPointers = (system) => allPointers(system, pluginSkills(system));

/** The folders a Claude account's plugin is installed in for every project, by Claude Code's own record. @param {string} account @param {string} key @param {From} [from] @returns {string[]} */
export function userInstalls(account, key, { read = textAt } = {}) {
  const installs = jsonOf(read(path.join(account, 'plugins', 'installed_plugins.json')))?.plugins?.[key];
  return (Array.isArray(installs) ? installs : []).flatMap((i) => (typeof i?.installPath === 'string' && !['project', 'local'].includes(i.scope) ? [i.installPath] : []));
}

/** The skills of the plugin an account installed for every project; none where it installed none. @param {string} account @param {string} key @returns {string[]} */
export const installedSkills = (account, key) => userInstalls(account, key).flatMap((at) => pluginSkills(at).map((s) => s.name));

/**
 * #2900: the plugin an account's own settings turn on, as its sessions load it: the skills of the installation that serves every
 * project, and why, what keeps it from loading. A declaration installs nothing (#871), and Claude Code ignores a marketplace that is
 * not registered, or is registered from another source than its declaration's (#2592).
 * @param {string} account @param {Catalog} cat @param {From} [from]
 */
export function accountPlugin(account, cat, from) {
  const ignored = sourceIn(account, cat.marketplace, from) ? mismatchOf(account, cat.marketplace, from) : `its marketplace, ${cat.marketplace}, is not registered there`;
  const found = ignored ? [] : userInstalls(account, cat.key, from).flatMap((at) => pluginSkills(at, from));
  const skills = [...new Map(found.map((s) => [s.name, s])).values()];
  return { skills, why: ignored ?? (skills.length ? null : 'it is not installed there') };
}

/** What `marketplace add` takes for a source of any kind. @param {any} source @returns {string | undefined} */
const sourceWord = (source) => githubSource(source) ?? source?.path ?? (source?.url && source.ref ? `${source.url}#${source.ref}` : source?.url);

/**
 * What an account still needs to load the plugin from `source`, as Claude Code takes it. An installation whose folder is gone is
 * installed again: an update finds nothing to do. @param {string} account @param {any} source @param {Catalog} cat @param {From} [from] @returns {string[][]}
 */
export function accountCommands(account, source, cat, from) {
  const { read = textAt } = from ?? {};
  const held = sourceIn(account, cat.marketplace, from);
  const add = sourceWord(source);
  const installs = userInstalls(account, cat.key, from).filter((at) => read(path.join(at, MARKETPLACE_FILE)) != null);
  const verb = !installs.length ? 'install' : installs.every((at) => allPointers(at, pluginSkills(at, from))) ? null : 'update';
  return [
    ...(add && !(held && sameSource(held, source)) ? [['claude', 'plugin', 'marketplace', 'add', add]] : []),
    ...(verb ? [['claude', 'plugin', verb, cat.key, '--scope', 'user']] : []),
  ];
}

/** The same in words, from the source the account declares, a managed one over its own; null: it names none. @param {string} account @param {Catalog} cat @param {{ as?: string }} o  as: what points each command at the account @param {From} [from] */
export function accountCure(account, cat, { as = '' }, from) {
  const declared = declarationsOf(account, cat.marketplace, from);
  const last = declared.at(-1);
  const source = last?.source ?? sourceIn(account, cat.marketplace, from);
  if (!source) return null;
  const other = declared.find((d) => !sameSource(d.source, source));
  return [
    ...(other ? [`change the source of extraKnownMarketplaces.${cat.marketplace} in ${other.file} to the one in ${last?.file}`] : []),
    ...accountCommands(account, source, cat, from).map((argv) => `\`${as}${argv.map(quote).join(' ')}\``),
  ].join(', then ');
}

/**
 * #2159: what one Claude account's session lists in a checkout: the account's settings.json, the project's, then its local
 * file, the last that names the plugin or an override winning; a shared pointer the overrides hide is no duplicate.
 * @param {Session & { carries?: { name: string, dir: string }[] }} o  carries: the plugin's skills, the ones at `system` where not given
 */
export function sessionListing({ account, root, system, read = textAt, list = namesAt, carries = pluginSkills(system, { read, list }) }) {
  const cat = catalog(system);
  const files = [path.join(account, 'settings.json'), path.join(root, CLAUDE_SETTINGS), path.join(root, LOCAL_SETTINGS)].map((f) => jsonOf(read(f)) ?? {});
  const plugin = files.map((v) => v.enabledPlugins?.[cat.key]).reduce((on, said) => (typeof said === 'boolean' ? said : on), false);
  const overrides = Object.assign({}, ...files.map((v) => (isObject(v.skillOverrides) ? v.skillOverrides : {})));
  const skills = (/** @type {string} */ dir) => list(dir).filter((n) => read(path.join(dir, n, 'SKILL.md')) != null).sort();
  const personal = skills(path.join(account, 'skills'));
  const carried = plugin ? carries : [];
  const names = listed({ project: skills(path.join(root, '.claude', 'skills')), personal, plugin: carried.map((s) => s.name), prefix: cat.plugin, overrides });
  const dirOf = (/** @type {string} */ n) => carried.find((s) => n === `${cat.plugin}:${s.name}`)?.dir ?? path.join(personal.includes(n) ? path.join(account, 'skills') : path.join(root, '.claude', 'skills'), n);
  return { plugin, key: cat.key, prefix: cat.plugin, names, twice: twice(names), files: names.map((name) => ({ name, file: path.join(dirOf(name), 'SKILL.md') })) };
}

/**
 * The same, true for the account (#2900): where its own settings turn the plugin on and the checkout's do not, its skills are the
 * installed plugin's, never the checkout's, which may be another release; why: what keeps that one from loading.
 * @param {Session} o
 */
export function accountListing({ read = textAt, ...o }) {
  const cat = catalog(o.system);
  const on = (/** @type {string} */ file) => enables(jsonOf(read(file)), cat);
  if (!on(path.join(o.account, 'settings.json')) || [CLAUDE_SETTINGS, LOCAL_SETTINGS].some((f) => on(path.join(o.root, f)))) return { ...sessionListing({ ...o, read }), why: null };
  const { skills, why } = accountPlugin(o.account, cat, { ...o, read });
  const listing = sessionListing({ ...o, read, carries: skills });
  return { ...listing, why: listing.plugin ? why : null };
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

/** @param {string} text */
const good = (text) => ({ ok: true, note: text });
/** @param {string} text */
const bad = (text) => ({ ok: false, note: text });
/** @param {string} text */
const doubt = (text) => ({ ok: true, warn: true, note: text });

/** The product's registration alone, which the whole team loads by. @param {Json | null} value @param {Catalog} cat @param {string} rt */
function productVerdict(value, cat, rt) {
  if (!registered(value, cat)) return bad(`${cat.key} is on, yet ${CLAUDE_SETTINGS} names no ${cat.marketplace} in extraKnownMarketplaces: \`node ${rt}train/setup/wizard.mjs --only plugin\`, then commit ${CLAUDE_SETTINGS}`);
  const open = unruled(value, skillsIn(systemRoot()), cat);
  if (open.length) return bad(`${cat.key} is on, yet ${open.join(', ')} would be listed twice: \`node ${rt}lib/skills.mjs --sync\`, then commit ${CLAUDE_SETTINGS}`);
  return good(`${cat.key} and its marketplace in ${CLAUDE_SETTINGS}, for everyone who opens this product, each skill listed once`);
}

/** #2900: what the product's file also has to lose where the plugin leaves it, or its own copies stay hidden from everyone. @param {Catalog} cat */
export const ruledEntries = (cat) => `each \`${cat.plugin}:<name>\` and its bare \`<name>\``;

/** Where both turn it on, the account's goes: every teammate loads by the product's. One that names no marketplace serves nobody, so it goes itself. @param {{ value: Json | null, mine: Json | null, cat: Catalog, file: string, rt: string }} o */
function twoScopes({ value, mine, cat, file, rt }) {
  const [named, team] = [registered(value, cat), productVerdict(value, cat, rt)];
  if (named && !team.ok) return team;
  const hidden = skillsIn(systemRoot()).some((n) => mine?.skillOverrides?.[n] === 'off') ? `, then its skills' entries, \`<name>\` and \`${cat.plugin}:<name>\`, out of skillOverrides in ${file}, which would hide those skills in your other products` : '';
  const product = `${cat.key} out of enabledPlugins, ${cat.marketplace} out of extraKnownMarketplaces and ${ruledEntries(cat)} out of skillOverrides in ${CLAUDE_SETTINGS}, any other entry kept, then commit it`;
  const out = named ? `the account's, since everyone who opens this product loads it by the product's: \`claude plugin uninstall ${cat.key} --scope user\`${hidden} (where you alone work on it and use the plugin in other products too, the product's instead: ${product})` : `the product's, which names no marketplace to fetch it from: ${product}`;
  return doubt(`${cat.key} is on twice, in ${CLAUDE_SETTINGS} and in ${file}; take one out, ${out}`);
}

/** On in the account alone. @param {{ account: string, root: string, cat: Catalog, file: string, step: string }} o */
function accountVerdict({ account, root, cat, file, step }) {
  const { twice: names, why } = accountListing({ account, root, system: systemRoot() });
  const on = `${cat.key} is on in ${file}, for that account alone, yet`;
  if (why) return doubt(`${on} ${why}, so its sessions list none of the plugin's skills: ${accountCure(account, cat, {}) ?? `${step}, and answer user`}`);
  if (names.length) return doubt(`${on} ${names.join(', ')} are listed twice: ${step}, and answer user`);
  return good(`${cat.key} in ${file}, for that account alone, each skill listed once`);
}

/**
 * The deployment check's item: where the plugin is on, the product or the account the check runs for, and each skill listed once.
 * @param {string | null} root @param {string} rt the system's prefix
 * @param {{ account?: string | null }} [o]
 * @returns {{ ok: boolean | null, note: string, warn?: boolean }}
 */
export function pluginVerdict(root, rt, { account = null } = {}) {
  try {
    if (!root || fs.realpathSync(root) === systemRoot()) return { ok: null, note: OWN_REPOSITORY };
    const value = readClaudeSettings(root);
    const cat = catalog();
    const file = path.join(account ?? '', 'settings.json');
    const mine = account ? jsonOf(textAt(file)) : null;
    const step = `\`node ${rt}train/setup/wizard.mjs --only plugin\``;
    // The product's settings have the last word over the account's.
    if (value?.enabledPlugins?.[cat.key] === false) return good(`${cat.key} is turned off in ${CLAUDE_SETTINGS}, for everyone who opens this product`);
    if (!account || !enables(mine, cat)) return enables(value, cat) ? productVerdict(value, cat, rt) : good(`not registered${account ? `, in ${CLAUDE_SETTINGS} or in ${file}` : ''}, which is optional: ${step} offers it`);
    if (![value, mine].some((v) => isObject(v?.extraKnownMarketplaces?.[cat.marketplace])) && !sourceIn(account, cat.marketplace)) return bad(`${cat.key} is on in ${file}, yet nothing there names ${cat.marketplace}: ${step}, and answer user`);
    if (enables(value, cat)) return twoScopes({ value, mine, cat, file, rt });
    return accountVerdict({ account, root, cat, file, step });
  } catch (error) {
    return bad(String(/** @type {Error} */ (error).message).split('\n')[0].slice(0, 200));
  }
}
