#!/usr/bin/env node
// @ts-check
//   node rational-trains/lib/seams/product-adapter.mjs --held [--root <dir>]
// The product adapter (#1935): the declaration RT_PRODUCT_ADAPTER names, or JS where it is unset and the root holds one
// of JS's lockfiles. --held prints the adapter's lockfiles the root holds, one a line: local-run.sh links node_modules by
// them. Exit 1 when the declaration breaks adapter.schema.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { isMain } from '../main.mjs';
import { readJson } from '../files.mjs';
import { productFact } from '../product.mjs';
import { ConfigError, NONE, PRODUCT_FILE } from '../settings.mjs';
import { adapterProblems } from './validate.mjs';

/** @typedef {{ file: string, manager: string, format: string, osv: boolean, installs: boolean }} Lockfile */
/** @typedef {{ install: string, run: { command: string, separator: string }, exec: string[], filters: boolean }} Manager */
/** @typedef {{ kind: 'product-adapter', id: string, lockfiles: Lockfile[], managers: Record<string, Manager>, scripts: string }} Adapter */
/** @typedef {{ adapter: Adapter | null, value: string | null }} Selection */
/** @typedef {(file: string) => boolean} Exists */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REFERENCE = 'js';
const VARIABLE = 'RT_PRODUCT_ADAPTER';
const SET_INSTALL = `Set RT_INSTALL_COMMAND in ${PRODUCT_FILE} (or none: the product installs nothing)`;
const NO_SCRIPTS = "RT_PRODUCT_ADAPTER is none: no package manager runs the product's package scripts. Name each script the run asks for as cmd:<command>, or name an adapter";

/** @param {string} name @param {unknown} doc @returns {Adapter} */
function held(name, doc) {
  const problems = adapterProblems(doc);
  if (problems.length) throw new ConfigError(`${name} (${VARIABLE}) breaks adapter.schema.json: ${problems.join('; ')}`);
  return /** @type {Adapter} */ (doc);
}

/** JS, the reference adapter: pnpm, npm and yarn as the wizard knows them, a declaration of adapter.schema.json. @type {Adapter} */
export const JS = Object.freeze(held('lib/seams/js.adapter.json', readJson(path.join(HERE, 'js.adapter.json'))));

/** @param {string} root @returns {Exists} */
const onDisk = (root) => (file) => fs.existsSync(path.join(root, file));

/** RT_PRODUCT_ADAPTER as the facts read it: null unset, and under RT_PRODUCT_FACTS=off. @returns {string | null} */
export const declared = () => productFact('productAdapter');

/**
 * The adapter a value names: js, the reference; any other, a declaration file from the root, refused with the file and
 * the field it breaks, never read as JS. @param {string} value @param {string} root @returns {Adapter}
 */
function readAdapter(value, root) {
  if (value === REFERENCE) return JS;
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(path.resolve(root, value), 'utf8'));
  } catch (error) {
    throw new ConfigError(`${value} (${VARIABLE}) cannot be read: ${/** @type {Error} */ (error).message}`);
  }
  return held(value, doc);
}

/**
 * The adapter the product runs by: the one declared; none, no adapter; unset, JS where the root holds one of its
 * lockfiles, else no adapter, so nothing JavaScript is assumed. @param {string} root
 * @param {string | null} [value] RT_PRODUCT_ADAPTER; null: unset @param {Exists} [exists] @returns {Selection}
 */
export function selection(root, value = declared(), exists = onDisk(root)) {
  if (value === NONE) return { adapter: null, value };
  if (value) return { adapter: readAdapter(value, root), value };
  return { adapter: JS.lockfiles.some((l) => exists(l.file)) ? JS : null, value: null };
}

/** The adapter's lockfiles the root holds, in its order. @param {Adapter | null} adapter @param {Exists} exists @returns {Lockfile[]} */
export const lockfilesHeld = (adapter, exists) => adapter?.lockfiles.filter((l) => exists(l.file)) ?? [];

/** The lockfiles the runner's image installs by: the adapter's, none where there is no adapter (#1938). @param {Adapter | null} adapter */
const installNames = (adapter) => adapter?.lockfiles.filter((l) => l.installs).map((l) => l.file) ?? [];

/** @param {string[]} names @param {'and' | 'or'} word */
const listed = (names, word) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${word} ${names.at(-1)}`);

/**
 * The lockfile the adapter reads at the root: its one installing lockfile, else the first other one it holds; null when
 * it holds none. Two installing lockfiles are refused, as the runner's image is (#457).
 * @param {Adapter | null} adapter @param {Exists} exists @returns {Lockfile | null}
 */
export function lockfileOf(adapter, exists) {
  const found = lockfilesHeld(adapter, exists);
  const installs = found.filter((l) => l.installs);
  if (installs.length > 1) throw new ConfigError(`the repository's root has ${installs.length === 2 ? 'both ' : ''}${listed(installs.map((l) => l.file), 'and')}: the runner's image installs by one lockfile, and stops rather than pick one. Remove the one the product does not use`);
  return installs[0] ?? found[0] ?? null;
}

/**
 * Why no lockfile tells how the product installs: the open question RT_INSTALL_COMMAND answers.
 * @param {Selection} chosen @returns {string}
 */
export function installOpen({ adapter, value }) {
  if (value === NONE) return `${VARIABLE} is none: no lockfile installs the product's dependencies. ${SET_INSTALL}`;
  if (!adapter) return `the repository's root has no product adapter: ${VARIABLE} is unset and no adapter's lockfile is at the root, so none tells how the product installs. ${SET_INSTALL}`;
  const names = installNames(adapter);
  if (!names.length) return `the adapter ${adapter?.id} declares no lockfile the runner's image installs by. ${SET_INSTALL}`;
  const none = names.length === 1 ? `no ${names[0]}` : names.length === 2 ? `neither ${names[0]} nor ${names[1]}` : `none of ${listed(names, 'or')}`;
  return `the repository's root has ${none}: the runner's image installs the product's dependencies by its lockfile. ${SET_INSTALL}`;
}

/** The installing lockfiles a root lacks, worded for a question: `pnpm-lock.yaml or package-lock.json`; empty with no adapter. @param {Selection} chosen */
export const installNamesOf = ({ adapter }) => listed(installNames(adapter), 'or');

/**
 * Whether the root holds a lockfile the runner's image installs by. @param {Selection} chosen @param {Exists} exists
 */
export const installsByLockfile = ({ adapter }, exists) => lockfilesHeld(adapter, exists).some((l) => l.installs);

/**
 * The same, under the adapter a value selects: a declaration that breaks its table is refused even where nothing asks.
 * @param {string} root @param {string | null} value RT_PRODUCT_ADAPTER; null: unset @param {Exists} exists
 */
export const installsAt = (root, value, exists) => installsByLockfile(selection(root, value, exists), exists);

/**
 * The manager's name: with RT_INSTALL_COMMAND set, the adapter's scripts manager (JS's npm, which ships with Node, where
 * there is no adapter: #457); unset, its installing lockfile's, refused with both or neither.
 * @param {string} root @param {string | null} [install] @param {string | null} [value] RT_PRODUCT_ADAPTER; null: unset
 * @returns {string}
 */
export function managerOf(root, install = null, value = declared()) {
  const chosen = selection(root, value);
  if (install != null) return (chosen.adapter ?? JS).scripts;
  const lock = lockfileOf(chosen.adapter, onDisk(root));
  if (!lock?.installs) throw new ConfigError(installOpen(chosen));
  return lock.manager;
}

/**
 * How the product's package scripts and binaries run: the manager's run command, the word before a script's arguments
 * and the words before a binary. A prepare command stands in for a lockfile the root lacks, as the lane brief reads it (#456).
 * @param {string} root @param {{ install?: string | null, prepared?: boolean, value?: string | null }} [options]
 * @returns {{ pm: string, separator: string, exec: string[] }}
 */
export function wordsOf(root, { install = null, prepared = false, value = declared() } = {}) {
  const chosen = selection(root, value);
  if (!chosen.adapter && value === NONE) throw new ConfigError(NO_SCRIPTS);
  const standIn = install == null && prepared && !installsByLockfile(chosen, onDisk(root)) ? NONE : install;
  const name = managerOf(root, standIn, value);
  const m = (chosen.adapter ?? JS).managers[name];
  return { pm: m.run.command, separator: m.run.separator, exec: m.exec };
}

if (isMain(import.meta.url)) {
  try {
    const { values } = parseArgs({ args: process.argv.slice(2), options: { held: { type: 'boolean' }, root: { type: 'string' } } });
    if (!values.held) throw new ConfigError('usage: node rational-trains/lib/seams/product-adapter.mjs --held [--root <dir>]');
    const at = path.resolve(values.root ?? '.');
    process.stdout.write(lockfilesHeld(selection(at).adapter, onDisk(at)).map((l) => `${l.file}\n`).join(''));
  } catch (error) {
    if (!(error instanceof ConfigError) && !(error instanceof TypeError)) throw error;
    console.error(`product-adapter: ${error.message}`);
    process.exitCode = 1;
  }
}
