#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/setup/claude-settings.mjs --auto-mode
// #2156: the factory's narrow allow rules, which the setup and the update merge into the product's .claude/settings.json, and
// auto mode's lines, which only the operator adds to each account's own settings.json; --auto-mode prints them, writing nothing.
import fs from 'node:fs';
import path from 'node:path';

import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { PIN_FILE } from '../../lib/pin.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';

export const CLAUDE_SETTINGS = '.claude/settings.json';
/** The first release whose update merges the rules. */
export const ALLOW_SINCE = '0.8.4';
export const FACTORY = 'Rational Trains';
const NAMED = /rational[ -]trains/i;
const COPY_VERSION = `${SYSTEM_FOLDER}/VERSION`;
const TEMPLATES = path.join(systemRoot(), 'train', 'setup', 'templates');

/** @typedef {Record<string, any>} Json @typedef {{ rules: string[], file: boolean, permissions: boolean, allow: boolean }} Owned whether the file, its `permissions` and their `allow` were there before */

/** @param {unknown} v @returns {v is Json} */
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** One factory script under the copy, its arguments fixed or one trailing ` *`: no rule auto mode drops has this shape (permission-modes, "How the classifier evaluates actions"). */
const NARROW = new RegExp(`^Bash\\(node ${SYSTEM_FOLDER}/(?:[a-z0-9-]+/)*[a-z0-9-]+\\.mjs(?: [a-z0-9-]+)*(?: \\*)?\\)$`);

/** #2377: the conductor's announcements, two tools allowed by name, which auto mode keeps where it drops an `Agent` or `Monitor` rule; no other bare tool passes. */
export const ANNOUNCE_TOOLS = Object.freeze(['SendMessage', 'ListAgents']);

/** Why `rule` is not narrow, null when it is. @param {unknown} rule */
export const broad = (rule) => (typeof rule === 'string' && (NARROW.test(rule) || ANNOUNCE_TOOLS.includes(rule)) ? null : `${JSON.stringify(rule)} is not one factory command, Bash(node ${SYSTEM_FOLDER}/<script>.mjs[ <fixed arguments>][ *]), nor one of ${ANNOUNCE_TOOLS.join(', ')}`); // nosemgrep: javascript.lang.security.html-in-template-string -- a refusal's words for the terminal, never HTML: <script> is the rule's shape, not a tag

/** The template's rules; throws naming the first that is not narrow. @param {string} [file] @returns {string[]} */
export function factoryRules(file = path.join(TEMPLATES, 'claude-allow.json')) {
  const list = JSON.parse(fs.readFileSync(file, 'utf8'))?.permissions?.allow;
  if (!Array.isArray(list) || !list.length) throw new Error(`${file} holds no permissions.allow list`);
  const why = list.map(broad).find(Boolean);
  if (why) throw new Error(`${file}: ${why}`);
  return list;
}

/** @param {Json | null | undefined} value @returns {string[]} */
const allowOf = (value) => (Array.isArray(value?.permissions?.allow) ? value.permissions.allow : []);

/** @param {Json | null | undefined} value @param {string[]} [rules] */
export const missingRules = (value, rules = factoryRules()) => rules.filter((r) => !allowOf(value).includes(r));

/** Every other key and rule kept, the missing rules after the product's own; null: none missing. @param {Json | null} value @param {string[]} [rules] @returns {Json | null} */
export function withRules(value, rules = factoryRules()) {
  const permissions = value?.permissions ?? {};
  if (!isObject(permissions) || (permissions.allow != null && !Array.isArray(permissions.allow))) throw new Error(`${CLAUDE_SETTINGS}: its permissions.allow is not a list, so it is left as it is: correct it by hand`);
  const missing = missingRules(value, rules);
  return missing.length ? { ...(value ?? {}), permissions: { ...permissions, allow: [...allowOf(value), ...missing] } } : null;
}

/** @param {Json} o @param {string} key */
const omit = (o, key) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/**
 * `value` without the owned rules, a container they leave empty gone unless it was there before, null for a file they alone filled;
 * `value` itself when none is in it. @param {Json | null} value @param {Owned} owned @returns {Json | null}
 */
export function withoutOwned(value, owned) {
  const allow = allowOf(value);
  const kept = allow.filter((r) => !owned.rules.includes(r));
  if (!value || kept.length === allow.length) return value;
  const permissions = kept.length || owned.allow ? { ...value.permissions, allow: kept } : omit(value.permissions, 'allow');
  const out = Object.keys(permissions).length || owned.permissions ? { ...value, permissions } : omit(value, 'permissions');
  return Object.keys(out).length || owned.file ? out : null;
}

/** The settings as a comparison reads them: no factory rule, and no empty `allow` or `permissions`, whoever left it. @param {Json | null} value @param {string[]} [rules] @returns {Json | null} */
export function withoutRules(value, rules = factoryRules()) {
  if (!isObject(value?.permissions)) return value;
  const allow = value.permissions.allow;
  const kept = Array.isArray(allow) ? allow.filter((r) => !rules.includes(r)) : allow;
  const permissions = kept === undefined || (Array.isArray(kept) && !kept.length) ? omit(value.permissions, 'allow') : { ...value.permissions, allow: kept };
  return Object.keys(permissions).length ? { ...value, permissions } : omit(value, 'permissions');
}

/** @param {unknown} v @returns {unknown} */
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);

/** The same content, whatever the keys' order. @param {unknown} a @param {unknown} b */
export const sameSettings = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** @param {string | null | undefined} text @returns {Json | null} */
function parsed(text) {
  try {
    const v = JSON.parse(String(text));
    return isObject(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * The factory rules the last update added: its own commit, the last to move the copy's VERSION or the pin, is the record, its parent the
 * structure before it; null where it added none. @param {(args: string[]) => string | null} git null where git fails @param {string} rev
 * @returns {Owned | null}
 */
export function ownedAt(git, rev) {
  const sha = git(['log', '-1', '--format=%H', rev, '--', COPY_VERSION, PIN_FILE])?.trim();
  if (!sha) return null;
  const [was, now] = [`${sha}^`, sha].map((r) => parsed(git(['show', `${r}:${CLAUDE_SETTINGS}`])));
  const [before, ours] = [allowOf(was), factoryRules()];
  const rules = allowOf(now).filter((r) => ours.includes(r) && !before.includes(r));
  return rules.length ? { rules, file: was != null, permissions: isObject(was?.permissions), allow: Array.isArray(was?.permissions?.allow) } : null;
}

/** @param {string} [file] @returns {string[]} */
export const autoModeLines = (file = path.join(TEMPLATES, 'auto-mode-environment.txt')) => fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());

/** An account's settings whose auto mode lines name the factory. @param {Json | null} value */
export function knowsFactory(value) {
  const lines = value?.autoMode?.environment;
  return Array.isArray(lines) && lines.some((l) => typeof l === 'string' && NAMED.test(l));
}

/** The block the operator adds, the built-in lines kept by "$defaults" (auto-mode-config). */
export const autoModeBlock = () => JSON.stringify({ autoMode: { environment: ['$defaults', ...autoModeLines()] } }, null, 2).split('\n');

/** #2377: the user-scope line a conductor's account needs, or a message to its session, which runs without a person, expires unread after 5 minutes; only the operator adds it. */
export const INBOUND_LINE = '"crossSessionInbound": "accept"';

/** @param {Json | null} value an account's settings */
export const acceptsInbound = (value) => value?.crossSessionInbound === 'accept';

/** @param {string} dir a Claude Code account's folder */
export const accountSettings = (dir) => path.join(dir, 'settings.json');

/** @param {string} file @returns {Json | null} null: none there, or not JSON */
export const readAccount = (file) => parsed(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

if (isMain(import.meta.url)) {
  if (process.argv.slice(2).join(' ') !== '--auto-mode') {
    console.error('node rational-trains/train/setup/claude-settings.mjs --auto-mode');
    process.exit(2);
  }
  console.log(autoModeBlock().join('\n'));
}
