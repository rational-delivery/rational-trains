// @ts-check
// The plugin in a person's own Claude accounts (#2869): what the setup writes there, the record that lets each write be undone, and
// the overrides a skill shipped later needs. The record's shape: docs/designs/setup-wizard.md
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { refuseRealHome } from './files.mjs';
import { userSettings } from './marketplace-source.mjs';
import { catalog, changeLines, enables, isObject, merged, overridesFor, readSettingsFile, settingsText } from './plugin-settings.mjs';
import { POINTER_READERS_SINCE } from './plugin-version.mjs';
import { compareReleases, isRelease } from './release.mjs';
import { changeState, readState, stateDbFile } from './state-db.mjs';

/** The record's name in the machine's state.db. */
const PLUGIN_ACCOUNTS = 'plugin-accounts';

/**
 * @typedef {import('./plugin-settings.mjs').Json} Json
 * @typedef {{ before?: unknown, wrote: unknown, empty?: true }} Written  before: what the key held, left out where it was not there; empty: its container was there and held nothing
 * @typedef {Record<string, Record<string, Written>>} Account  by the settings' container, then its key
 * @typedef {(value: Json | null) => Record<string, Json>} EntriesOf  what an account's settings are to hold, from what they hold
 */

/** @param {string} p */
export const real = (p) => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p));
/** @param {unknown} error */
export const wordsOf = (error) => String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 300);

/** Only what the settings do not say already, which is the person's. @param {Json | null} value @param {Record<string, Json>} entries @returns {Account} */
function changesOf(value, entries) {
  /** @type {Account} */
  const changes = {};
  for (const [container, add] of Object.entries(entries)) {
    const held = value?.[container] ?? {};
    const empty = isObject(value?.[container]) && !Object.keys(held).length;
    for (const [key, wrote] of Object.entries(add)) {
      if (!isDeepStrictEqual(held[key], wrote)) (changes[container] ??= {})[key] = { ...(Object.hasOwn(held, key) ? { before: held[key] } : {}), wrote, ...(empty ? { empty } : {}) };
    }
  }
  return changes;
}

/** Whether an entry serves products on every release: it names none, or one whose plugin is of pointers, as an update's refresh writes it (#2417). @param {any} source */
function servesAll(source) {
  if (!source || typeof source !== 'object') return false;
  const release = String(source.ref ?? '').replace(/^v/, '');
  return !source.ref || (isRelease(release) && compareReleases(release, POINTER_READERS_SINCE) >= 0);
}

/** What an account is to hold: the marketplace with no pin, unless the entry there serves all products already. @param {Json | null} value @param {string} repo @param {string[]} skills @param {import('./plugin-settings.mjs').Catalog} cat @returns {Record<string, Json>} */
export function accountEntries(value, repo, skills, cat) {
  const known = value?.extraKnownMarketplaces?.[cat.marketplace];
  return {
    extraKnownMarketplaces: { [cat.marketplace]: servesAll(known?.source) ? known : { ...known, source: { source: 'github', repo } } },
    enabledPlugins: { [cat.key]: true },
    skillOverrides: overridesFor(skills, cat),
  };
}

/** What a write would do, nothing written. Throws, naming the file, where it does not parse. @param {string} folder @param {EntriesOf} entriesOf */
export function accountPlan(folder, entriesOf) {
  const file = userSettings(folder);
  const value = readSettingsFile(file);
  const entries = entriesOf(value);
  const after = merged(value, entries, file);
  const changes = changesOf(value, entries);
  return { file, after, changes, lines: Object.keys(changes).length ? changeLines(value, after) : [] };
}

/** The first `before` of a key stays, whatever was written since. @param {Account | undefined} was @param {Account} changes @returns {Account} */
function recorded(was, changes) {
  const out = { ...was };
  for (const [container, keys] of Object.entries(changes)) {
    out[container] = { ...out[container], ...Object.fromEntries(Object.entries(keys).map(([key, now]) => [key, { ...(was?.[container]?.[key] ?? now), wrote: now.wrote }])) };
  }
  return out;
}

/** Whole or not at all; a linked file stays a link. @param {string} file @param {string} text @returns {() => void} what puts the file back */
function replace(file, text) {
  const at = refuseRealHome(real(file));
  const was = fs.existsSync(at) ? { bytes: fs.readFileSync(at), mode: fs.statSync(at).mode & 0o777 } : null;
  const put = (/** @type {string | Buffer} */ data) => {
    const part = `${at}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(part, data, { mode: was?.mode ?? 0o644 });
      fs.renameSync(part, at);
    } finally {
      fs.rmSync(part, { force: true });
    }
  };
  put(text);
  return () => (was ? put(was.bytes) : fs.rmSync(at, { force: true }));
}

/**
 * An account's settings and their record, both or neither. Throws naming the file.
 * @param {{ home: string, file: string, writer: string }} o @param {(now: Record<string, Account> | undefined, write: (text: string) => void) => Record<string, Account> | undefined} change
 */
function both({ home, file, writer }, change) {
  let putBack = () => {};
  try {
    changeState(PLUGIN_ACCOUNTS, (now) => change(now, (text) => (putBack = replace(file, text))), { file: refuseRealHome(stateDbFile(home)), writer });
  } catch (error) {
    putBack();
    throw new Error(`${file} is left as it was: ${wordsOf(error)}`, { cause: error });
  }
}

/** @param {{ home: string, folder: string, entriesOf: EntriesOf, writer: string }} o */
export function writeAccount({ home, folder, entriesOf, writer }) {
  const at = real(folder);
  both({ home, file: userSettings(at), writer }, (now, write) => {
    const { after, changes } = accountPlan(at, entriesOf);
    if (!Object.keys(changes).length) return undefined;
    write(settingsText(after));
    return { ...now, [at]: recorded(now?.[at], changes) };
  });
}

/** The accounts the setup wrote into, by their real folders; none where nothing was ever recorded, and no file is made. @param {string} home @returns {Record<string, Account>} */
export function accountsRecorded(home) {
  const file = stateDbFile(home);
  return fs.existsSync(file) ? /** @type {Record<string, Account>} */ (readState(PLUGIN_ACCOUNTS, { file }) ?? {}) : {};
}

/** The setup wrote into it, and its plugin is still on, whatever else the person changed there since. @param {string} home @param {string} folder */
export const stillOurs = (home, folder) => Object.hasOwn(accountsRecorded(home), real(folder)) && enables(readSettingsFile(userSettings(folder)), catalog());

/**
 * The overrides of a skill the plugin began to list since the setup wrote into an account. One the person set, or took out since, stays as they left it.
 * @param {{ home: string, carried: (folder: string) => string[], dryRun?: boolean }} o  carried: the skills an account lists from its plugin
 * @returns {{ lines: string[], changed: number }}
 */
export function ruleAccounts({ home, carried, dryRun = false }) {
  const cat = catalog();
  /** @type {string[]} */
  const lines = [];
  let changed = 0;
  for (const [folder, was] of Object.entries(accountsRecorded(home))) {
    /** @type {EntriesOf} */
    const entriesOf = (value) => {
      const known = { ...was.skillOverrides, ...value?.skillOverrides };
      return { skillOverrides: overridesFor(carried(folder).filter((n) => !Object.hasOwn(known, n) && !Object.hasOwn(known, `${cat.plugin}:${n}`)), cat) };
    };
    try {
      const { file, changes } = accountPlan(folder, entriesOf);
      const added = Object.keys(changes.skillOverrides ?? {}).filter((n) => !n.includes(':'));
      if (!added.length) continue;
      if (!dryRun) writeAccount({ home, folder, entriesOf, writer: 'lib/skills.mjs --pointers' });
      changed++;
      lines.push(`${dryRun ? 'would turn off' : 'turned off'} the bare ${added.join(', ')} beside the plugin's in ${file}`);
    } catch (error) {
      lines.push(`NOT turned off, a new skill's bare name beside the plugin's: ${wordsOf(error)}`);
    }
  }
  return { lines, changed };
}

/** An account's settings with the setup's writes undone: a value that is still the one it wrote goes back to what was there, any other is the person's and stays. @param {Json} value @param {Account} account @returns {Json} */
export function restored(value, account) {
  const out = { ...value };
  for (const [container, keys] of Object.entries(account)) {
    const ours = isObject(value[container]) ? Object.entries(keys).filter(([key, { wrote }]) => isDeepStrictEqual(value[container][key], wrote)) : [];
    if (!ours.length) continue;
    const held = { ...value[container] };
    for (const [key, was] of ours) {
      if (Object.hasOwn(was, 'before')) held[key] = was.before;
      else delete held[key];
    }
    if (Object.keys(held).length || ours.some(([, was]) => was.empty)) out[container] = held;
    else delete out[container];
  }
  return out;
}

/** What an account's settings hold of the plugin, whoever wrote it. @param {Json} value @param {string[]} skills @param {import('./plugin-settings.mjs').Catalog} cat @returns {[string, string][]} */
function pluginKeys(value, skills, cat) {
  const has = (/** @type {string} */ container, /** @type {string} */ key) => isObject(value[container]) && Object.hasOwn(value[container], key);
  const own = `${cat.plugin}:`;
  const names = Object.keys(isObject(value.skillOverrides) ? value.skillOverrides : {}).filter((n) => n.startsWith(own) || skills.includes(n) || has('skillOverrides', `${own}${n}`));
  const keys = /** @type {[string, string][]} */ ([['extraKnownMarketplaces', cat.marketplace], ['enabledPlugins', cat.key]]);
  return [...keys.filter(([container, key]) => has(container, key)), ...names.map((n) => /** @type {[string, string]} */ (['skillOverrides', n]))];
}

/**
 * The setup's writes taken out of one account, with their record; a dry run only says them. Throws naming the file.
 * @param {{ home: string, folder: string, skills: string[], cat: import('./plugin-settings.mjs').Catalog, dryRun?: boolean, writer: string }} o
 * @returns {{ file: string, lines: string[], edited: string[], unrecorded: string[] }} edited: changed since the setup; unrecorded: none of its writes
 */
export function undoAccount({ home, folder, skills, cat, dryRun = false, writer }) {
  const at = real(folder);
  const file = userSettings(at);
  const plan = (/** @type {Account} */ record) => {
    const value = readSettingsFile(file) ?? {};
    const after = restored(value, record);
    const others = pluginKeys(value, skills, cat).filter(([container, key]) => !isDeepStrictEqual(record[container]?.[key]?.wrote, value[container][key]));
    const named = (/** @type {boolean} */ inRecord) => others.filter(([container, key]) => Object.hasOwn(record[container] ?? {}, key) === inRecord).map((k) => k.join('.'));
    return { after, said: { file, lines: changeLines(value, after), edited: named(true), unrecorded: named(false) } };
  };
  const record = accountsRecorded(home)[at];
  if (dryRun || !record) return plan(record ?? {}).said;
  let { said } = plan(record);
  both({ home, file, writer }, (now, write) => {
    const { [at]: mine = {}, ...rest } = now ?? {};
    const undone = plan(mine);
    ({ said } = undone);
    if (said.lines.length) write(`${JSON.stringify(undone.after, null, 2)}\n`);
    return rest;
  });
  return said;
}

/**
 * For a refresh that moves an account's entry to `to` (#2870): what brings the record in line with the entry the settings then hold,
 * the refresh's or, put back, the one before it. Nothing where the setup did not write the entry, or the person changed it since.
 * @param {{ home: string, folder: string, container: string, key: string, to: unknown, writer: string }} o @returns {() => void}
 */
export function recordFollower({ home, folder, container, key, to, writer }) {
  const at = real(folder);
  const held = () => readSettingsFile(userSettings(at))?.[container]?.[key];
  const written = accountsRecorded(home)[at]?.[container]?.[key];
  if (!written || !isDeepStrictEqual(held(), written.wrote)) return () => {};
  return () => {
    const wrote = held();
    if (![written.wrote, to].some((known) => isDeepStrictEqual(known, wrote))) return;
    changeState(PLUGIN_ACCOUNTS, (now) => {
      const was = now?.[at]?.[container]?.[key];
      return was ? { ...now, [at]: { ...now[at], [container]: { ...now[at][container], [key]: { ...was, wrote } } } } : undefined;
    }, { file: refuseRealHome(stateDbFile(home)), writer });
  };
}
