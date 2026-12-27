#!/usr/bin/env node
// @ts-check
// node ui-settings.mjs [--status-line auto|always|off] [--notifications important|all|off] [--json]   the plugin's settings of this machine, printed after the change
// The status line reads it each minute in every session, so it imports no lib/settings.mjs, whose import asks git: #766
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain } from '../../lib/main.mjs';

/** Copies of lib/settings.mjs's, held equal by trains-line-766.test.mjs. */
export const HOMES = Object.freeze({ STATE_HOME: '.rational-trains', LEGACY_HOME: '.gstack', LEGACY_MARKS: ['release.lock', 'dispatch-tick.lock', 'deployments'] });
export const FILE = 'ui-settings.json';
/** Each setting's values, its default first. */
const CHOICES = Object.freeze({ status_line: Object.freeze(['auto', 'always', 'off']), notifications: Object.freeze(['important', 'all', 'off']) });
const FLAGS = Object.freeze({ '--status-line': 'status_line', '--notifications': 'notifications' });
/** #1651: the severities each notifications level lets through to Desktop's toasts and the phone; watchdog.mjs and notify.sh carry copies, held equal by notify-level-1651.test.mjs. @type {Readonly<Record<'important' | 'all' | 'off', readonly string[]>>} */
export const LETS_THROUGH = Object.freeze({ important: Object.freeze(['action']), all: Object.freeze(['action', 'warn', 'info']), off: Object.freeze([]) });

/** @typedef {{ status_line: 'auto' | 'always' | 'off', notifications: 'important' | 'all' | 'off' }} Ui */

/** lib/settings.mjs's stateRoot. @param {string} home */
export const machineRoot = (home) => {
  const unlinked = (/** @type {string} */ mark) => fs.lstatSync(path.join(home, HOMES.LEGACY_HOME, mark), { throwIfNoEntry: false })?.isSymbolicLink() === false;
  return path.join(home, HOMES.LEGACY_MARKS.some(unlinked) ? HOMES.LEGACY_HOME : HOMES.STATE_HOME);
};

/** @param {string} home @returns {Record<string, unknown>} */
const savedIn = (home) => {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(machineRoot(home), FILE), 'utf8'));
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  } catch {
    return {};
  }
};

/** @param {keyof typeof CHOICES} key @param {unknown} v */
const known = (key, v) => typeof v === 'string' && CHOICES[key].includes(v);

/** Never throws: a file that does not read, or a value it does not know, is the default. @param {string} [home] @returns {Ui} */
export function readUi(home = os.homedir()) {
  const s = savedIn(home);
  return /** @type {Ui} */ (Object.fromEntries(Object.entries(CHOICES).map(([key, values]) => [key, known(/** @type {keyof typeof CHOICES} */ (key), s[key]) ? s[key] : values[0]])));
}

/** #1651: a severity the level does not let through is held, its journal row kept. @param {string} level @param {string} severity */
export const letsThrough = (level, severity) => LETS_THROUGH[Object.hasOwn(LETS_THROUGH, level) ? /** @type {keyof typeof LETS_THROUGH} */ (level) : 'important'].includes(severity);

/** Keeps the keys it does not know; renamed into place, so a reader never sees half a file. @param {Partial<Record<keyof typeof CHOICES, string>>} change @param {string} [home] */
export function writeUi(change, home = os.homedir()) {
  for (const [key, v] of Object.entries(change)) {
    const values = CHOICES[/** @type {keyof typeof CHOICES} */ (key)];
    if (!values?.includes(String(v))) throw new Error(`the ${key.replace('_', ' ')} is ${values?.join(', ') ?? 'no setting of this file'}, not ${v}`);
  }
  const file = path.join(machineRoot(home), FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.${process.pid}`, `${JSON.stringify({ ...savedIn(home), ...change }, null, 2)}\n`);
  fs.renameSync(`${file}.${process.pid}`, file);
  return readUi(home);
}

/** @param {string[]} argv @returns {{ change: Record<string, string>, json: boolean } | null} null: a usage error */
function argsOf(argv) {
  const json = argv.includes('--json');
  const rest = argv.filter((a) => a !== '--json');
  /** @type {Record<string, string>} */
  const change = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = FLAGS[/** @type {keyof typeof FLAGS} */ (rest[i])];
    if (!key || !known(key, rest[i + 1]) || key in change) return null;
    change[key] = rest[i + 1];
  }
  return { change, json };
}

if (isMain(import.meta.url)) {
  const args = argsOf(process.argv.slice(2));
  if (!args) {
    process.stderr.write(`usage: node ui-settings.mjs [--status-line ${CHOICES.status_line.join('|')}] [--notifications ${CHOICES.notifications.join('|')}] [--json]\n`);
    process.exit(64);
  }
  const ui = Object.keys(args.change).length ? writeUi(args.change) : readUi();
  process.stdout.write(args.json ? `${JSON.stringify(ui)}\n` : `status line: ${ui.status_line}\nnotifications: ${ui.notifications}\n`);
}
