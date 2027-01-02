// @ts-check
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { EXAMPLE_FILE } from './config.mjs';
import { ConfigError, ENV_FILE, HOMES, isDeployment, isValid, loadSettings, MACHINE_DIR, nearest, OLD_MACHINE_NAMES, parseEnvLines, primaryCheckout, PRODUCT_FILE, PROJECT_SECTION, readIfThere, REGISTRY, shown } from './settings.mjs';
import { systemPrefix, systemRoot } from './system-root.mjs';

/** The secrets whose value the wizard builds itself (a path), never one it read. */
const BUILT_VALUES = Object.freeze(['WATCHDOG_NOTIFY_CMD']);
const HOME_OF = Object.freeze({ local: ENV_FILE, project: PRODUCT_FILE });
const RULE = /^-{2,}$/;
const LINE = /^(\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=)(.*)$/;
const BARE = /^[\w.,:/@%+=-]+$/;

/**
 * @typedef {import('./settings.mjs').Entry} Entry
 * @typedef {'local' | 'project'} Level
 * @typedef {{ variable: string, value: string | null, builtValue?: boolean }} Wanted  value: null takes the setting's lines out (#2966)
 * @typedef {{ text: string, from: string | null }} Line  from: the text read, null for a line the plan adds
 * @typedef {{ of: Map<string, { title: string, header: string }>, order: string[] }} Groups
 * @typedef {{ file: string, level: Level, before: string | null, after: string, changed: boolean, diff: string[] }} Plan
 */

/** `~/.config/rt-train/dispatch[-<deployment>].env`, the dispatcher's own (or in the folder's old name, #494); null for any other file. @param {string} file */
function dispatcherFile(file) {
  const m = /^dispatch(?:-(.+))?\.env$/.exec(path.basename(file));
  if (!m || ![MACHINE_DIR, OLD_MACHINE_NAMES.dir].includes(path.basename(path.dirname(file))) || (m[1] != null && !isDeployment(m[1]))) return null;
  return { deployment: m[1] ?? null };
}

/** @param {string} text */
const bare =(text) => text.replace(/\r$/, '');
/** A header's title without its parenthesis: `GitHub` of `# ---- GitHub (required) ----`. @param {string} text */
const titleOf = (text) => {
  const words = bare(text).trim().split(/\s+/);
  return words[0] === '#' && words.length > 3 && RULE.test(words[1]) && RULE.test(words[words.length - 1]) ? words.slice(2, -1).join(' ').split(' (')[0] : null;
};
/** @param {string} text */
const nameOf = (text) => LINE.exec(bare(text))?.[2] ?? null;
/** A comment's text after its `#`; null for any other line. @param {string} text */
const uncommented = (text) => {
  const line = bare(text).trim();
  return line.startsWith('#') ? line.slice(1).trimStart() : null;
};

/** @param {string} example @returns {Groups} */
function groupsOf(example) {
  /** @type {Groups} */
  const groups = { of: new Map(), order: [] };
  let group = null;
  for (const raw of example.split(/\r?\n/)) {
    const title = titleOf(raw);
    if (title != null) {
      group = { title, header: raw.trim() };
      groups.order.push(title);
      continue;
    }
    const name = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(uncommented(raw) ?? raw.trim())?.[1];
    if (name && group && !groups.of.has(name)) groups.of.set(name, group);
  }
  return groups;
}

/** @param {string} file */
function exampleBeside(file) {
  for (const candidate of [path.join(path.dirname(file), EXAMPLE_FILE), path.join(systemRoot(), EXAMPLE_FILE)]) {
    const text = readIfThere(candidate);
    if (text != null) return text;
  }
  return '';
}

/** The loader's refusal of an entry, thrown before anything is planned. @param {Wanted} wanted @param {Level} level @param {readonly Entry[]} registry @param {string} file */
function admit({ variable, value, builtValue }, level, registry, file) {
  const entry = registry.find((e) => e.variable === variable);
  if (!entry) {
    const near = nearest(String(variable), registry.filter((e) => e.levels.includes(level)));
    throw new ConfigError(`${file}: ${variable}, which no tool reads: a misspelt name?${near ? ` The nearest known one is ${near.variable} (${near.what}).` : ''} An unknown name is refused, never ignored.`, variable);
  }
  if (!entry.levels.includes(level)) {
    throw new ConfigError(`${file}: ${variable} is ${entry.what}, a setting of the ${entry.levels.join(' or ')} level (${entry.levels.map((lv) => HOMES[lv]).join('; ')}), and this file is the ${level} level's: set it there, or in the environment.`, variable);
  }
  const built = Boolean(builtValue && BUILT_VALUES.includes(variable));
  if (entry.secret && !built) throw new ConfigError(`${file}: ${variable} is a secret, and the wizard never writes a key: put it in ${ENV_FILE} yourself.`, variable);
  if (value === null) return;
  // An empty built value is a no the loader reads as unset: #726
  if (typeof value !== 'string' || !(isValid(entry, value) || (built && value === ''))) throw new ConfigError(`${file}: ${entry.what} (${variable}) ${entry.invalid ?? 'is not valid'}: ${shown(entry, String(value))}.`, variable);
}

/** @param {string} form @param {string} value @param {string} file */
const readsAs = (form, value, file) => {
  try {
    return !/[\r\n]/.test(form) && parseEnvLines(`X=${form}`, file, { quote: false })[0]?.value === value;
  } catch {
    return false;
  }
};

/** The value as a shell, systemd and parseEnvLines read it alike: bare, '…', or "…" with nothing a shell expands. @param {string} value @param {string} variable @param {string} file */
function written(value, variable, file) {
  const forms = [BARE.test(value) ? value : null, `'${value}'`, /["$`\\]/.test(value) ? null : `"${value}"`];
  const form = forms.find((f) => f != null && readsAs(f, value, file));
  if (form == null) throw new ConfigError(`${file}: ${variable}'s value cannot be written on one line that a shell and the loader read alike (its text is not shown).`, variable);
  return form;
}

/** What follows a line's value, as parseEnvLines leaves it out: kept when the value changes. @param {string} rest */
function commentOf(rest) {
  if (/^\s+#/.test(rest)) return rest;
  const value = rest.trimStart();
  const quoted = /^(["'])(?:(?!\1).)*(?<!\\)\1(\s+#.*)?$/.exec(value);
  return quoted ? (quoted[2] ?? '') : (/\s+#.*$/.exec(value)?.[0] ?? '');
}

/** @param {Line[]} lines */
const tail = (lines) => (lines.at(-1)?.text === '' ? lines.length - 1 : lines.length);

/** Inserts `text` under its `# NAME=` placeholder, else at its group's end, else in the example's group order with its header. @param {Line[]} lines @param {Groups | null} groups @param {number} end @param {string} variable @param {string} text @param {string} cr */
function insert(lines, groups, end, variable, text, cr) {
  /** @param {number} at @param {string[]} texts */
  const add = (at, texts) => lines.splice(at, 0, ...texts.map((t) => ({ text: `${t}${cr}`, from: null })));
  /** A block of its own, a blank line between it and its neighbours. @param {number} at @param {string[]} texts */
  const block = (at, texts) => add(at, [...(at === 0 || bare(lines[at - 1].text).trim() === '' ? [] : ['']), ...texts, ...(at < tail(lines) ? [''] : [])]);
  if (!groups) return add(end, [text]);
  const placeholder = lines.slice(0, end).findLastIndex((l) => uncommented(l.text)?.startsWith(`${variable}=`));
  if (placeholder >= 0) return add(placeholder + 1, [text]);
  const group = groups.of.get(variable);
  if (!group) return block(end, [text]);
  const titles = lines.slice(0, end).map((l) => titleOf(l.text));
  const own = titles.indexOf(group.title);
  if (own >= 0) {
    const next = titles.findIndex((t, i) => i > own && t != null);
    let last = (next < 0 ? end : next) - 1;
    while (last > own && bare(lines[last].text).trim() === '') last -= 1;
    return add(last + 1, [text]);
  }
  const rank = groups.order.indexOf(group.title);
  const later = titles.findIndex((t) => t != null && groups.order.indexOf(t) > rank);
  return block(later >= 0 ? later : end, [group.header, text]);
}

/** @param {string} text @param {readonly Entry[]} registry */
const masked = (text, registry) => {
  const entry = registry.find((e) => e.variable === nameOf(text));
  return entry?.secret ? `${entry.variable}=${shown(entry, '')}` : bare(text);
};

/** A worktree with no env file of its own reads its primary checkout's whole: one created here would hide every line of that one. @param {string} file */
function refuseHidingPrimary(file) {
  const dir = path.dirname(file);
  const primary = primaryCheckout(dir);
  const theirs = primary && path.resolve(primary) !== path.resolve(dir) ? path.join(primary, ENV_FILE) : null;
  if (theirs && fs.existsSync(theirs)) throw new ConfigError(`${file} is not there, and this worktree reads ${theirs} whole: one written here would hide every line of that one. Write ${theirs} instead.`);
}

/** @param {Wanted} wanted @returns {wanted is Wanted & { value: string }} */
const given = (wanted) => wanted.value !== null;

/** Where a file's own lines end: the project line in the env file, else its tail. @param {Line[]} lines @param {Level} level */
function endOf(lines, level) {
  const section = level === 'local' ? lines.findIndex((l) => PROJECT_SECTION.test(l.text.trim())) : -1;
  return section >= 0 ? section : tail(lines);
}

/** The lines of the settings given no value, taken out. @param {Line[]} lines @param {Wanted[]} entries @param {Level} level @returns {Line[]} */
function takenOut(lines, entries, level) {
  const names = entries.filter((e) => e.value === null).map((e) => e.variable);
  const end = endOf(lines, level);
  const gone = lines.slice(0, end).filter((l) => names.includes(nameOf(l.text) ?? ''));
  lines.splice(0, end, ...lines.slice(0, end).filter((l) => !gone.includes(l)));
  return gone;
}

/**
 * The edit, planned and never written: each entry's last line above the project line in place, or a new line by its group; with no value, every one of its lines there out.
 * @param {{ file: string, level: Level, entries: Wanted[], registry?: readonly Entry[], example?: string }} o
 * @returns {Plan}
 */
export function planFile({ file, level, entries, registry = REGISTRY, example }) {
  const dispatcher = level === 'local' ? dispatcherFile(file) : null;
  const home = dispatcher ? path.basename(file) : HOME_OF[level];
  if (!home || path.basename(file) !== home) throw new ConfigError(`${file}: the settings writer writes ${ENV_FILE} at the local level (and the dispatcher's dispatch[-<deployment>].env in ~/.config/${MACHINE_DIR}/) and ${PRODUCT_FILE} at the project level, nothing else`);
  for (const wanted of entries) admit(wanted, level, registry, file);
  const before = readIfThere(file);
  if (before != null) parseEnvLines(before, file, { quote: level === 'project' });
  else if (level === 'local' && !dispatcher) refuseHidingPrimary(file);
  const cr = before?.includes('\r\n') ? '\r' : '';
  const start = before ?? `# ${home}: written by ${systemPrefix()}train/setup/wizard.mjs; edit it by hand, or run the wizard again.\n`;
  /** @type {Line[]} */
  const lines = start.split('\n').map((text) => ({ text, from: before == null ? null : text }));
  const groups = level === 'local' && !dispatcher ? groupsOf(example ?? exampleBeside(file)) : null;
  const out = takenOut(lines, entries, level);
  for (const { variable, value } of entries.filter(given)) {
    const end = endOf(lines, level);
    const at = lines.slice(0, end).findLastIndex((l) => nameOf(l.text) === variable);
    if (at < 0) {
      insert(lines, groups, end, variable, `${variable}=${written(value, variable, file)}`, cr);
      continue;
    }
    const line = lines[at];
    if (parseEnvLines(bare(line.text), file, { quote: false })[0].value === value) continue;
    const [, lead, , rest] = /** @type {RegExpExecArray} */ (LINE.exec(bare(line.text)));
    line.text = `${lead}${written(value, variable, file)}${commentOf(rest)}${line.text.endsWith('\r') ? '\r' : ''}`;
  }
  const after = lines.map((l) => l.text).join('\n');
  const diff = [...out.map((l) => `- ${masked(l.text, registry)}`), ...lines.flatMap((l) => (l.from === l.text || (l.from == null && bare(l.text).trim() === '') ? [] : [...(l.from == null ? [] : [`- ${masked(l.from, registry)}`]), `+ ${masked(l.text, registry)}`]))];
  return { file, level, before, after, changed: after !== before && (before != null || entries.length > 0), diff };
}

/** Beside, then renamed over, so no reader sees half a file; the env file is never readable by another user. @param {string} file @param {string} text @param {boolean} secret */
function put(file, text, secret) {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const mode = secret ? 0o600 : fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o644;
  const partial = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.part`);
  fs.writeFileSync(partial, text, { mode, flag: 'wx' });
  try {
    fs.chmodSync(partial, mode);
    fs.renameSync(partial, target);
  } catch (error) {
    fs.rmSync(partial, { force: true });
    throw error;
  }
}

/**
 * Writes a plan that changes something and reads it back as the loader does; a refusal restores the text read and is thrown.
 * @param {Plan} plan
 * @returns {boolean} whether it wrote
 */
export function applyFile(plan) {
  if (!plan.changed) return false;
  const { file, level, before } = plan;
  if (readIfThere(file) !== before) throw new ConfigError(`${file} changed since its plan was made: plan it again, so that no line written since is lost.`);
  const secret = level === 'local';
  put(file, plan.after, secret);
  try {
    parseEnvLines(readIfThere(file) ?? '', file, { quote: !secret });
    const dispatcher = secret ? dispatcherFile(file) : null;
    const dir = path.dirname(file);
    if (dispatcher) loadSettings({ env: dispatcher.deployment ? { RT_DEPLOYMENT: dispatcher.deployment } : {}, root: dir, repoRoot: dir, localDir: dir }).check();
    else loadSettings({ root: dir, repoRoot: dir }).check();
  } catch (error) {
    if (before == null) fs.rmSync(file, { force: true });
    else put(file, before, secret);
    throw error;
  }
  return true;
}

/** Whether git ignores `file` under `root`; a tracked file is not ignored, and null is git unable to say. @param {string} root @param {string} file @returns {boolean | null} */
export function gitignored(root, file) {
  const r = spawnSync('git', ['-C', root, 'check-ignore', '-q', '--', file], { stdio: 'ignore', timeout: 10_000 });
  return r.status === 0 ? true : r.status === 1 ? false : null;
}
