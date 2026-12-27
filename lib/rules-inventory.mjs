#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/rules-inventory.mjs [--list] [root]: every rule of RULE_FILES has one INVENTORY.md line,
// and is found in that line's home (a deleted one nowhere); exit 1 if not. --list prints every rule.
// A rule is an H2/H3 heading or a block named by its first bold span, outside code fences and tables.
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './main.mjs';
import { CONCERNS, importsOf, instructionFile } from './instructions.mjs';
import { productRoot, SYSTEM_FOLDER, systemPrefix } from './system-root.mjs';

// The inventory's first three sections: where the rules were recorded from before the move.
export const SOURCES = Object.freeze(['CLAUDE.md', 'AGENTS.md', 'docs/designs/conductor-rules.md']);
export const INVENTORY = `${systemPrefix()}instructions/INVENTORY.md`;
const ALWAYS = Object.freeze(['CLAUDE.md', 'AGENTS.md']);

/**
 * The doctrine pages CLAUDE.md imports besides ALWAYS: read from it, never named here, since the page is the product's.
 * @param {(file: string) => string | null} read
 * @returns {string[]}
 */
export const doctrineOf = (read) => [...new Set(importsOf(read('CLAUDE.md') ?? '').map((name) => path.posix.normalize(name.replace(/^\.\//, ''))))].filter((file) => file.endsWith('.md') && !ALWAYS.includes(file));
// The doctrine is a home, never a source: the product's own rules are not this inventory's.
export const RULE_FILES = Object.freeze([...ALWAYS, ...CONCERNS.map(instructionFile)]);
const PRODUCT_HOMES = Object.freeze(['always', 'doctrine']);

/**
 * Whether the product's entry files are here: everywhere but the system's own repository, which holds no CLAUDE.md;
 * there the rules are the instruction files', and a line homed `always` or `doctrine` is the product's to check (#1978).
 * @param {(file: string) => string | null} read
 */
export const productHeld = (read) => systemPrefix() !== '' || read('CLAUDE.md') !== null;

/** @param {(file: string) => string | null} read */
export const ruleFilesOf = (read) => (productHeld(read) ? RULE_FILES : RULE_FILES.filter((f) => !ALWAYS.includes(f)));

/** The inventory names an instruction file as a product holds it, under `rational-trains/`. @param {string} source */
const sourceFile = (source) => (source.startsWith(`${SYSTEM_FOLDER}/`) ? `${systemPrefix()}${source.slice(SYSTEM_FOLDER.length + 1)}` : source);

/** Whether a line's home is checked here. @param {(file: string) => string | null} read @returns {(e: Entry) => boolean} */
const homeHere = (read) => (productHeld(read) ? () => true : (e) => !PRODUCT_HOMES.includes(e.home));

/** @typedef {{ kind: 'heading' | 'bold', key: string }} Rule */
/** @typedef {{ source: string, key: string, home: string, note: string, line: number }} Entry */

const squash = (/** @type {string} */ s) => s.replace(/\s+/g, ' ').trim();

// A code span is skipped whole; a bold span may hold one.
const BOLD = /(`+)[\s\S]*?\1|\*\*((?:`[^`]*`|[^`])+?)\*\*/g;

/** Paragraphs, list items and headings outside fences and tables. @param {string} text @returns {string[]} */
export function blocksOf(text) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  let cur = [];
  const end = () => {
    if (cur.length) out.push(cur.join('\n'));
    cur = [];
  };
  let fenced = false;
  for (const line of text.split('\n')) {
    const fence = /^\s*(```|~~~)/.test(line);
    if (fence) fenced = !fenced;
    if (fence || fenced || !line.trim() || /^\s*\|/.test(line)) {
      end();
      continue;
    }
    if (/^#{1,6} /.test(line) || /^\s*(?:[-*+]|\d+\.)\s/.test(line)) end();
    cur.push(line);
    if (/^#{1,6} /.test(line)) end();
  }
  end();
  return out;
}

/** @param {string} text @returns {Rule[]} */
export function rulesOf(text) {
  /** @type {Rule[]} */
  const out = [];
  for (const block of blocksOf(text)) {
    const heading = /^#{2,3} (.+)$/.exec(block);
    if (heading) {
      out.push({ kind: 'heading', key: `§ ${squash(heading[1])}` });
      continue;
    }
    // A paragraph that opens with an issue number is no heading.
    if (/^#{1,6} /.test(block)) continue;
    const bold = [...block.matchAll(BOLD)].find((m) => m[2] !== undefined);
    if (bold) out.push({ kind: 'bold', key: `**${squash(bold[2])}**` });
  }
  return out;
}

// An escaped `\|` stays in its cell.
const cellsOf = (/** @type {string} */ row) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());

/** Under each `## \`<source>\`` heading, rows of `| rule | home | note |`. @param {string} text @returns {Entry[]} */
export function parseInventory(text) {
  /** @type {Entry[]} */
  const out = [];
  /** @type {string | null} */
  let source = null;
  text.split('\n').forEach((line, i) => {
    const head = /^## `([^`]+)`\s*$/.exec(line);
    if (head) source = sourceFile(head[1]);
    else if (/^#{1,2} /.test(line)) source = null;
    if (!source || !/^\|/.test(line) || /^\|\s*(rule\s*\||-)/.test(line)) return;
    const [key = '', home = '', note = '', ...rest] = cellsOf(line);
    out.push({ source, key: squash(key), home: rest.length ? `${home} (+${rest.length} cells)` : home, note, line: i + 1 });
  });
  return out;
}

/**
 * @param {string} home
 * @param {readonly string[]} [doctrine]
 * @returns {{ ok: true, files: string[], why?: undefined } | { ok: false, why: string, files?: undefined }}
 */
export function homeOf(home, doctrine = []) {
  if (home === 'always') return { ok: true, files: [...ALWAYS] };
  if (home === 'doctrine') return doctrine.length ? { ok: true, files: [...doctrine] } : { ok: false, why: '"doctrine" names no page: CLAUDE.md imports none besides AGENTS.md' };
  if (home === 'deleted') return { ok: true, files: [] };
  const m = /^instructions\/([a-z-]+)\.md$/.exec(home);
  if (m && CONCERNS.includes(m[1])) return { ok: true, files: [instructionFile(m[1])] };
  return { ok: false, why: `"${home}" is not a home: always, doctrine, deleted, or instructions/{${CONCERNS.join('|')}}.md` };
}

function holds(/** @type {string} */ text, /** @type {string} */ key) {
  if (key.startsWith('"')) return squash(text).includes(key.replace(/^"|"$/g, ''));
  return rulesOf(text).some((r) => r.key === key);
}

/** @param {Entry[]} entries @param {(e: Entry) => boolean} here @param {readonly string[]} doctrine @returns {string[]} */
function lineProblems(entries, here, doctrine) {
  const problems = [];
  const sections = [...new Set([...SOURCES, ...RULE_FILES])];
  const seen = new Set();
  for (const e of entries) {
    if (!sections.includes(e.source)) problems.push(`${INVENTORY}:${e.line}: ${e.source} is not one of ${sections.join(', ')}`);
    if (seen.has(`${e.source}\n${e.key}`)) problems.push(`${INVENTORY}:${e.line}: ${e.key} is listed twice`);
    seen.add(`${e.source}\n${e.key}`);
    if (!/^(§ |\*\*|")/.test(e.key)) problems.push(`${INVENTORY}:${e.line}: "${e.key}" is not a key: a § heading, a **bold** span or a "quoted phrase"`);
    const home = homeOf(e.home, doctrine);
    if (!home.ok && here(e)) problems.push(`${INVENTORY}:${e.line}: ${home.why}`);
    if (e.home === 'deleted' && !e.note) problems.push(`${INVENTORY}:${e.line}: ${e.key} is deleted with no reason`);
  }
  return problems;
}

/** @param {(file: string) => string | null} read @param {Entry[]} entries @param {readonly string[]} doctrine @returns {string[]} */
function ruleProblems(read, entries, doctrine) {
  const problems = [];
  for (const file of ruleFilesOf(read)) {
    const text = read(file);
    if (text === null) {
      problems.push(`${file} is missing`);
      continue;
    }
    for (const r of rulesOf(text)) {
      const lines = entries.filter((e) => e.key === r.key);
      if (!lines.length) problems.push(`${file}: ${r.key} has no line in ${INVENTORY}`);
      else if (!lines.some((e) => homeFiles(e.home, doctrine).includes(file))) problems.push(`${file}: ${r.key} is here, but its line gives it another home (${lines.map((e) => e.home).join(', ')})`);
    }
  }
  return problems;
}

/** @param {(file: string) => string | null} read null for a file that is not there @returns {string[]} */
export function inventoryProblems(read) {
  const inventory = read(INVENTORY);
  if (inventory === null) return [`${INVENTORY} is missing`];
  const entries = parseInventory(inventory);
  const doctrine = doctrineOf(read);
  return [...lineProblems(entries, homeHere(read), doctrine), ...ruleProblems(read, entries, doctrine), ...homeProblems(read)];
}

const homeFiles = (/** @type {string} */ home, /** @type {readonly string[]} */ doctrine) => {
  const h = homeOf(home, doctrine);
  return h.ok ? h.files : [];
};

/** A deleted rule must be nowhere a session or a role reads. @param {(file: string) => string | null} read @returns {string[]} */
export function homeProblems(read) {
  const problems = [];
  const doctrine = doctrineOf(read);
  const everywhere = [...ruleFilesOf(read), ...doctrine];
  for (const e of parseInventory(read(INVENTORY) ?? '').filter(homeHere(read))) {
    const home = homeOf(e.home, doctrine);
    if (!home.ok) continue;
    const look = home.files.length ? home.files : everywhere;
    const found = look.some((f) => {
      const text = read(f);
      return text !== null && holds(text, e.key);
    });
    if (home.files.length && !found) problems.push(`${e.key} (${INVENTORY}:${e.line}) is not in its home, ${home.files.join(' or ')}`);
    if (!home.files.length && found) problems.push(`${e.key} (${INVENTORY}:${e.line}) is deleted, and still there`);
  }
  return problems;
}

/** @param {string} root */
export const reader = (root) => (/** @type {string} */ file) => {
  const full = path.join(root, file);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
};

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const list = args.includes('--list');
  const root = path.resolve(args.find((a) => !a.startsWith('--')) ?? productRoot());
  const read = reader(root);
  if (list) {
    for (const file of ruleFilesOf(read)) for (const r of rulesOf(read(file) ?? '')) console.log(`${file}\t${r.key}`);
  } else {
    const problems = inventoryProblems(read);
    for (const p of problems) console.log(p);
    const lines = parseInventory(read(INVENTORY) ?? '').length;
    console.log(problems.length ? `${problems.length} problem${problems.length === 1 ? '' : 's'} in the rules inventory` : `every rule has one home and is in it: ${lines} lines, and every rule of ${ruleFilesOf(read).length} files has its line`);
    process.exitCode = problems.length ? 1 : 0;
  }
}
