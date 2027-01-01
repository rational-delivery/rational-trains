#!/usr/bin/env node
// @ts-check
//   node rational-trains/lib/code-host/outside.mjs [--list] [--write]
// Finds what reaches the code host past the ports and compares it with outside/'s lists (#2905): exit 1 on a place
// no list holds or a listed place that is gone, 2 on a bad list. --list prints every place; --write takes the gone places
// out, and a list with its last one.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { treeFiles } from '../boundary.mjs';
import { isMainModule } from '../settings.mjs';
import { productRoot, systemPrefix, systemRoot } from '../system-root.mjs';
import { scan, shippedReader, universe } from '../taboo.mjs';

const LISTS = 'lib/code-host/outside';
/** The adapters, this scan and its lists, and npm's record of what other people's packages say of themselves. */
const INSIDE = /^(?:lib\/code-host\/(?:github\/|outside(?:\/|\.mjs$))|package-lock\.json$)/;

/** @typedef {'command' | 'import' | 'address' | 'wrapper'} Kind */
/** `key` the hash of the line's trimmed text. @typedef {{ file: string, at: number, kind: Kind, key: string, text: string }} Place */
/** One line of a list; `*` stands for every kind, or every line. @typedef {{ file: string, kind: string, key: string, times: number, list: string }} Entry */

const GROUPS = 'api|auth|issue|label|pr|project|release|repo|run|search|secret|variable|workflow';
const ACTS = 'checks|close|comment|copy|create|delete|diff|download|edit|(?:field|item)-[a-z]+|issues|link|list|merge|pin|ready|reopen|set|upload|view';
/** gh as a program, never in a list of programs; a command written out; and its arguments as a list, or a variadic runner's. */
const COMMAND = [
  `(['"])gh\\1(?!\\s*,\\s*['"\`](?!(?:${GROUPS})['"\`]))`,
  `\\bgh\\s+(?:(?:${GROUPS})\\b|"?\\$)`,
  `\\b(?:command -v|which|exec)\\s+gh\\b`,
  `\\bgh(?:[A-Z]\\w*)?\\((?:[\\w.]+,\\s*)?\\[?\\s*['"\`](?:${GROUPS})['"\`]`,
  `\\[\\s*['"\`](?:api['"\`]\\s*,(?!\\s*['"\`][^'"\`]*\\s)|(?:${GROUPS})['"\`]\\s*,\\s*['"\`](?:${ACTS})['"\`])`,
].join('|');
const PATTERNS = Object.freeze([
  { id: 'command', re: new RegExp(COMMAND) }, // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- built from the constants above
  { id: 'import', re: /code-host\/github\/|(?:^|[^.\w])\.{1,2}\/github\// },
  // A pinned host key too, which a build trusts a host by, and a dot a JSON string escapes twice (#2919).
  { id: 'address', re: /\b(?:(?:github(?:usercontent)?|gitlab)\\*\.com|(?:bitbucket|codeberg)\\*\.org)\b|\b(?:ssh-(?:ed25519|rsa)|ecdsa-sha2-[\w-]+)\s+AAAA/ },
]);
/** A function that takes gh's arguments, or those and its input, and hands a gh runner nothing else: a REST twin or a time limit never gets there (#2298). */
const WRAPPER = /\((?:\s*\w+\s*,)*\s*(?:\/\*\*.*?\*\/\s*)?(?:\.\.\.)?(\w+)(?:\s*,\s*(?:\/\*\*.*?\*\/\s*)?((?!o\b|opt)\w+))?\s*\)\s*(?:=>\s*\{?|\{)\s*(?:try\s*\{\s*)?[^;}\n]*?\bgh(?:[A-Z]\w*)?(?:\([^()\n]*\))?\(\s*\1(?:\s*,\s*\2)?\s*\)/g;

/** @param {string} text */
const keyOf = (text) => crypto.createHash('sha256').update(text.trim()).digest('hex').slice(0, 12);

/** @param {string} file @param {string} text @returns {Place[]} */
function wrappersIn(file, text) {
  if (!/\.[cm]?js$/.test(file)) return [];
  const lines = text.split('\n');
  return [...text.matchAll(WRAPPER)].flatMap((m) => {
    const at = text.slice(0, m.index).split('\n').length;
    const line = lines[at - 1].trim();
    return /^(?:\/\/|\*)/.test(line) ? [] : [{ file, at, kind: /** @type {const} */ ('wrapper'), key: keyOf(line), text: line }];
  });
}

/**
 * Every place outside the ports in the files given. A comment or a JSON schema's description is none, but a type imported there is.
 * @param {{ file: string, rel: string }[]} files @param {(file: string) => string} read @returns {Place[]}
 */
export function placesIn(files, read) {
  const outside = files.filter(({ rel }) => !INSIDE.test(rel));
  const hits = scan(outside, read, { patterns: [...PATTERNS], exceptions: [] })
    .filter((h) => (h.kind === 'comment' ? h.pattern === 'import' && h.text.includes('import(') : h.kind !== 'description'))
    .map((h) => ({ file: h.file, at: h.at, kind: /** @type {Kind} */ (h.pattern), key: keyOf(h.text), text: h.text }));
  return [...hits, ...outside.flatMap(({ file, rel }) => wrappersIn(rel, read(file)))].sort((a, b) => a.file.localeCompare(b.file) || a.at - b.at || a.kind.localeCompare(b.kind));
}

/** A list's lines: a place, `<file> <kind> <key> [times]`, or a `#` comment, which gives the reason of the lines under it. @param {string} text @param {string} list @returns {Entry[]} */
export function entriesOf(text, list) {
  return text.split('\n').flatMap((line, i) => {
    if (!line.trim() || line.startsWith('#')) return [];
    const [file, kind, key, times = '1', ...rest] = line.split(' ');
    if (!/^(?:command|import|address|wrapper|\*)$/.test(kind ?? '') || !/^(?:[0-9a-f]{12}|\*)$/.test(key ?? '') || !/^[1-9]\d*$/.test(times) || rest.length) throw new Error(`${list}:${i + 1}: not "<file> <kind> <key> [times]": ${line.slice(0, 120)}`);
    return [{ file, kind, key, times: Number(times), list }];
  });
}

/** @param {string} [dir] @returns {Entry[]} */
export const listed = (dir = path.join(systemRoot(), LISTS)) => fs.readdirSync(dir).sort().flatMap((name) => entriesOf(fs.readFileSync(path.join(dir, name), 'utf8'), name));

/** @param {Entry} e @param {Place} p */
const holds = (e, p) => (e.file.endsWith('/') ? p.file.startsWith(e.file) : p.file === e.file) && ['*', p.kind].includes(e.kind) && ['*', p.key].includes(e.key);

/**
 * Each place taken by the first entry that holds it with room left: `strays` nothing holds, `gone` what an entry has too many of.
 * @param {Place[]} places @param {Entry[]} entries @returns {{ strays: Place[], gone: { entry: Entry, short: number }[] }}
 */
export function compared(places, entries) {
  const taken = new Map(entries.map((e) => [e, 0]));
  const strays = places.filter((p) => {
    const entry = entries.find((e) => holds(e, p) && (e.key === '*' || (taken.get(e) ?? 0) < e.times));
    if (entry) taken.set(entry, (taken.get(entry) ?? 0) + 1);
    return !entry;
  });
  const gone = entries.map((entry) => ({ entry, short: entry.times - (taken.get(entry) ?? 0) })).filter((g) => g.short > 0);
  return { strays, gone };
}

/** @param {ReturnType<typeof compared>} found @returns {string[]} */
const problemsOf = ({ strays, gone }) => [
  ...strays.map((p) => `${p.file}:${p.at}: a place outside the ports (${p.kind}) that no list holds: call the port, or, where a listed line only changed, put its new key for the old one: ${p.file} ${p.kind} ${p.key}: ${p.text.slice(0, 120)}`),
  ...gone.map(({ entry: e, short }) => `${LISTS}/${e.list}: ${short} listed place${short === 1 ? '' : 's'} gone: ${e.file} ${e.kind} ${e.key}: take it out with node ${systemPrefix()}lib/code-host/outside.mjs --write`),
];

/** A list with its gone places taken out, its comments kept: it never gains one. @param {string} text @param {string} list @param {ReturnType<typeof compared>['gone']} gone */
function without(text, list, gone) {
  const left = new Map(gone.map(({ entry: e, short }) => [`${e.list} ${e.file} ${e.kind} ${e.key}`, e.times - short]));
  return text.split('\n').flatMap((line) => {
    const name = line.split(' ').slice(0, 3).join(' ');
    const times = left.get(`${list} ${name}`);
    if (times === undefined) return [line];
    return times === 0 ? [] : [times === 1 ? name : `${name} ${times}`];
  }).join('\n');
}

/** Today's tree. @param {string} [root] */
const placesNow = (root = productRoot()) => placesIn(universe(treeFiles(root)), shippedReader(root));

/** @param {string[]} argv @param {{ places?: Place[], dir?: string, say?: (line: string) => void }} [o] @returns {number} */
export function main(argv, { places = placesNow(), dir = path.join(systemRoot(), LISTS), say = console.log } = {}) {
  if (argv.includes('--list')) for (const p of places) say(`${p.file}:${p.at}\t${p.kind}\t${p.key}\t${p.text.slice(0, 160)}`);
  const { strays, gone } = compared(places, listed(dir));
  const write = argv.includes('--write');
  for (const list of write ? new Set(gone.map((g) => g.entry.list)) : []) {
    const file = path.join(dir, list);
    const text = without(fs.readFileSync(file, 'utf8'), list, gone);
    if (entriesOf(text, list).length) fs.writeFileSync(file, text);
    else fs.rmSync(file);
  }
  const problems = problemsOf({ strays, gone: write ? [] : gone });
  for (const p of problems) say(p);
  say(`outside: ${places.length} places outside the ports, ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
  return problems.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`outside: ${/** @type {Error} */ (error).message}`);
    process.exitCode = 2;
  }
}
