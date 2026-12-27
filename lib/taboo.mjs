#!/usr/bin/env node
// @ts-check
//   node rational-trains/lib/taboo.mjs [--patterns FILE]... [--write] [--list]
// Reads what the copy ships for the patterns given (each --patterns, then RT_TABOO_FILE): exit 1 on a hit the debt does
// not hold or a debt line no longer there; --write re-baselines the debt, refusing an addition; 2 usage or a bad file.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { REPOSITORY_OWN } from './release-names.mjs';
import { TEMPLATE_DIR, TEMPLATES, unlabelled } from './issue-templates.mjs';
import { treeFiles } from './boundary.mjs';
import { commentRuleOf, lineKind } from './line-kinds.mjs';
import { productLabel } from './product.mjs';
import { isMainModule, loadSettings } from './settings.mjs';
import { productRoot, systemPrefix, systemRoot } from './system-root.mjs';

export const DEBT_FILE = 'lib/taboo-debt.generated.json';

/** What ships but is not read, each with its reason. */
export const EXCLUDED = Object.freeze({
  'CHANGELOG.md': "history: the releases' notes as they were written",
  'changelog.d/': "history: each car's note until its train releases",
  'quality/backfill/': "evidence: a one-time backfill's record (#986), compiled from the first product's close-outs",
  'quality/fixtures/': 'evidence: captured exports the tests read',
  'quality/check-views/': "the views' self-check fixtures: made-up rows in the first product's shapes",
  'train/setup/templates/': `a release's copy of ${TEMPLATE_DIR}/ (train-release.mjs, withTemplates): read once, there`,
});

/** @typedef {'exec' | 'comment' | 'description' | 'prose'} Kind */
/** @typedef {{ id: string, re: RegExp }} Pattern */
/** @typedef {{ pattern: string, file: string, lines: string[], why?: string }} Exception */
/** @typedef {{ file: string, at: number, pattern: string, line: string }} Passed */
/** @typedef {{ patterns: Pattern[], exceptions: Exception[] }} Taboo */
/** @typedef {{ file: string, at: number, text: string, pattern: string, kind: Kind }} Hit */
/** @typedef {{ file: string, pattern: string, line: string, kind: Kind, count: number, car: number }} DebtEntry */

const templates = new Set(TEMPLATES.map((t) => `${TEMPLATE_DIR}/${t}`));

/** A system-relative path the copy carries (copy-refresh.mjs's rules) and no EXCLUDED entry names. @param {string} rel */
export function shipped(rel) {
  const parts = rel.split('/');
  if (REPOSITORY_OWN.includes(parts[0]) || parts.includes('test')) return false;
  return !Object.keys(EXCLUDED).some((e) => (e.endsWith('/') ? rel.startsWith(e) : rel === e));
}

/**
 * The files read, as `{ file, rel }`: `file` from the root that holds the system at `prefix`, `rel` from the system's own root.
 * @param {string[]} files @param {string} [prefix] @returns {{ file: string, rel: string }[]}
 */
export function universe(files, prefix = systemPrefix()) {
  return files
    .map((file) => (templates.has(file) ? { file, rel: file } : file.startsWith(prefix) && shipped(file.slice(prefix.length)) ? { file, rel: file.slice(prefix.length) } : null))
    .filter((e) => e !== null)
    .sort((a, b) => a.rel.localeCompare(b.rel));
}

/** @param {string} file @param {string} line @param {RegExp | undefined} rule @returns {Kind} */
export function kindOf(file, line, rule) {
  if (/\.(?:md|txt)$/.test(file)) return 'prose';
  if (/\.json$/.test(file)) return /"description"\s*:/.test(line) ? 'description' : 'exec';
  return lineKind(rule, line) === 'code' ? 'exec' : 'comment';
}

/** @param {string} text */
const fingerprint = (text) => crypto.createHash('sha256').update(text.trim()).digest('hex').slice(0, 16);

/**
 * `{ patterns: [{ id, regex }], exceptions: [{ pattern, file, lines: [the trimmed line] }] }`, every field checked.
 * @param {string} text @param {string} source @returns {Taboo}
 */
export function parseTaboo(text, source) {
  const bad = (/** @type {string} */ why) => new Error(`${source}: ${why}`);
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw bad(`not JSON (${/** @type {Error} */ (error).message})`);
  }
  if (!Array.isArray(raw?.patterns)) throw bad('no "patterns" list');
  const patterns = raw.patterns.map((/** @type {any} */ p, /** @type {number} */ i) => {
    if (typeof p?.id !== 'string' || !/^[\w.-]{1,40}$/.test(p.id)) throw bad(`pattern ${i}: an id is letters, digits, _, . and -`);
    try {
      return { id: p.id, re: new RegExp(p.regex) }; // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- the patterns are the operator's own file, never a request's input
    } catch (error) {
      throw bad(`pattern ${p.id}: ${/** @type {Error} */ (error).message}`);
    }
  });
  const ids = new Set(patterns.map((/** @type {Pattern} */ p) => p.id));
  const exceptions = (raw.exceptions ?? []).map((/** @type {any} */ e) => {
    if (!ids.has(e?.pattern) || typeof e?.file !== 'string' || !Array.isArray(e?.lines) || !e.lines.every((/** @type {unknown} */ l) => typeof l === 'string' && l.trim() === l && l)) throw bad(`an exception names a pattern of this file, a file and its exact trimmed lines: ${JSON.stringify(e).slice(0, 120)}`);
    return { pattern: e.pattern, file: e.file, lines: e.lines, ...(typeof e.why === 'string' ? { why: e.why } : {}) };
  });
  return { patterns, exceptions };
}

/**
 * An exception names its pattern by id alone, so an id two files share is refused (#644).
 * @param {Taboo[]} list @param {string[]} [sources] @returns {Taboo}
 */
export function joinTaboo(list, sources = list.map((_, i) => `file ${i + 1}`)) {
  const seen = new Map();
  list.forEach((t, i) => {
    for (const p of t.patterns) {
      if (seen.has(p.id)) throw new Error(`pattern ${p.id}: in ${seen.get(p.id)} and ${sources[i]}: give each its own id`);
      seen.set(p.id, sources[i]);
    }
  });
  return { patterns: list.flatMap((t) => t.patterns), exceptions: list.flatMap((t) => t.exceptions) };
}

/**
 * A file as the copy ships it: a template before bootstrap wrote the product's side label into it (#644).
 * @param {string} root @param {string} [label] @returns {(file: string) => string}
 */
export const shippedReader = (root, label = productLabel()) => (file) => {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  return templates.has(file) ? unlabelled(text, label) : text;
};

/** A file with a NUL byte, which the scan does not read. @param {string} text */
export const isBinary = (text) => text.includes('\0');

/**
 * One hit per line and pattern, every line kind read; an exception's exact lines in its file are no hit, and each is passed.
 * @param {{ file: string, rel: string }[]} files @param {(file: string) => string} read @param {Taboo} taboo @returns {{ hits: Hit[], passed: Passed[] }}
 */
export function scanned(files, read, { patterns, exceptions }) {
  /** @type {Hit[]} */
  const hits = [];
  /** @type {Passed[]} */
  const passed = [];
  for (const { file, rel } of files) {
    const text = read(file);
    if (isBinary(text)) continue;
    const rule = commentRuleOf(rel, text);
    text.split('\n').forEach((line, i) => {
      for (const p of patterns) {
        if (!p.re.test(line)) continue;
        const trimmed = line.trim();
        if (exceptions.some((e) => e.pattern === p.id && e.file === rel && e.lines.includes(trimmed))) passed.push({ file: rel, at: i + 1, pattern: p.id, line: trimmed });
        else hits.push({ file: rel, at: i + 1, text: trimmed, pattern: p.id, kind: kindOf(rel, line, rule) });
      }
    });
  }
  return { hits, passed };
}

/** @param {{ file: string, rel: string }[]} files @param {(file: string) => string} read @param {Taboo} taboo @returns {Hit[]} */
export const scan = (files, read, taboo) => scanned(files, read, taboo).hits;

/** One text's lines a pattern matches, by number and pattern, never their text (#955). @param {string} text @param {Pattern[]} patterns @returns {{ at: number, pattern: string }[]} */
export const scanText = (text, patterns) => text.split('\n').flatMap((line, i) => patterns.filter((p) => p.re.test(line)).map((p) => ({ at: i + 1, pattern: p.id })));

/** @param {{ file: string, pattern: string, line: string }} e */
const keyOf = (e) => `${e.file}\0${e.pattern}\0${e.line}`;

/** @param {Hit[]} hits @returns {Map<string, { file: string, pattern: string, line: string, kind: Kind, hits: Hit[] }>} */
function grouped(hits) {
  const out = new Map();
  for (const h of hits) {
    const e = { file: h.file, pattern: h.pattern, line: fingerprint(h.text), kind: h.kind };
    const k = keyOf(e);
    if (!out.has(k)) out.set(k, { ...e, hits: [] });
    out.get(k).hits.push(h);
  }
  return out;
}

const DEBT_ABOUT = 'written by lib/taboo.mjs --write: each line the taboo scan still finds, by its file, pattern and the hash of its trimmed text, with the car that clears it';

/** @param {string} text @param {string} source @returns {DebtEntry[]} */
export function parseDebt(text, source) {
  const raw = JSON.parse(text);
  if (!Array.isArray(raw?.entries)) throw new Error(`${source}: no "entries" list`);
  return raw.entries;
}

/** The debt the copy ships; none when the file is not there. @param {string} [file] @returns {DebtEntry[]} */
const shippedDebt = (file = path.join(systemRoot(), DEBT_FILE)) => (fs.existsSync(file) ? parseDebt(fs.readFileSync(file, 'utf8'), DEBT_FILE) : []);

/** @param {DebtEntry[]} entries */
const renderDebt = (entries) => `{\n "about": ${JSON.stringify(DEBT_ABOUT)},\n "entries": [\n${entries.map((e) => `  ${JSON.stringify(e)}`).join(',\n')}\n ]\n}\n`;

/**
 * A hit the debt does not hold (a count-preserving substitution is one), a debt line gone, an entry with no car.
 * Only the patterns scanned judge the debt: another deployment's entries are not read.
 * @param {Hit[]} hits @param {DebtEntry[]} debt @param {string[]} ids the patterns scanned @returns {string[]}
 */
export function debtProblems(hits, debt, ids) {
  const problems = [];
  const owed = new Map(debt.filter((d) => ids.includes(d.pattern)).map((d) => [keyOf(d), d]));
  const found = grouped(hits);
  for (const [k, g] of found) {
    for (const h of g.hits.slice(owed.get(k)?.count ?? 0)) problems.push(`${h.file}:${h.at}: ${h.kind} line matches ${h.pattern}, and the debt does not hold it: write it without the product's name, or behind a key the product gives`);
  }
  for (const [k, d] of owed) {
    const gone = d.count - (found.get(k)?.hits.length ?? 0);
    if (gone > 0) problems.push(`${d.file}: ${gone} ${d.pattern} line${gone === 1 ? '' : 's'} of the debt gone: lower it with node ${systemPrefix()}lib/taboo.mjs --patterns <file> --write`);
  }
  for (const d of debt) if (!Number.isInteger(d.car) || d.car <= 0) problems.push(`${d.file}: a debt entry for ${d.pattern} names no car that clears it`);
  return problems;
}

/**
 * The debt for today's hits, each keeping its car; null when a hit is new, since the debt only falls.
 * @param {Hit[]} hits @param {DebtEntry[]} debt @param {string[]} ids @returns {{ entries: DebtEntry[] | null, added: string[] }}
 */
export function rebaseline(hits, debt, ids) {
  const owed = new Map(debt.map((d) => [keyOf(d), d]));
  const added = debtProblems(hits, debt, ids).filter((p) => p.includes('does not hold it'));
  if (added.length) return { entries: null, added };
  const kept = debt.filter((d) => !ids.includes(d.pattern));
  const now = [...grouped(hits).entries()].map(([k, g]) => ({ file: g.file, pattern: g.pattern, line: g.line, kind: g.kind, count: g.hits.length, car: /** @type {DebtEntry} */ (owed.get(k)).car }));
  const entries = [...kept, ...now].sort((a, b) => a.file.localeCompare(b.file) || a.pattern.localeCompare(b.pattern) || a.line.localeCompare(b.line));
  return { entries, added: [] };
}

/** @param {DebtEntry[]} debt @returns {Record<Kind, number>} */
export const debtByKind = (debt) => {
  const out = { exec: 0, comment: 0, description: 0, prose: 0 };
  for (const d of debt) out[d.kind] += d.count;
  return out;
};

/**
 * RT_TABOO_FILE, a path from the product's root outside the copy, read as patterns; none when unset. An id the shipped debt
 * holds is the factory's, and its entries would be judged by the product's pattern (#644).
 * @param {{ root?: string, settings?: { get: (key: string) => string | null | undefined }, prefix?: string, debt?: DebtEntry[] }} [o] @returns {Taboo[]}
 */
export function productTaboo({ root = productRoot(), settings = loadSettings(), prefix = systemPrefix(), debt = shippedDebt() } = {}) {
  const file = settings.get('tabooFile');
  if (!file) return [];
  if (universe([file], prefix).length) throw new Error(`RT_TABOO_FILE: ${file} is a file the copy ships, and no product pattern ships: keep it outside the copy`);
  const taboo = parseTaboo(fs.readFileSync(path.join(root, file), 'utf8'), file);
  const held = new Set(debt.map((d) => d.pattern));
  for (const p of taboo.patterns) if (held.has(p.id)) throw new Error(`RT_TABOO_FILE: ${file}: pattern ${p.id} is an id the copy's debt holds (${DEBT_FILE}): give yours another`);
  return [taboo];
}

if (isMainModule(import.meta.url)) {
  /** @type {{ patterns?: string[], write?: boolean, list?: boolean }} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { patterns: { type: 'string', multiple: true }, write: { type: 'boolean' }, list: { type: 'boolean' } } }));
  } catch (error) {
    console.error(`taboo: ${/** @type {Error} */ (error).message}\nnode ${systemPrefix()}lib/taboo.mjs [--patterns FILE]... [--write] [--list]`);
    process.exit(2);
  }
  const root = productRoot();
  const debtPath = path.join(systemRoot(), DEBT_FILE);
  let taboo, debt;
  try {
    debt = shippedDebt(debtPath);
    const given = a.patterns ?? [];
    taboo = joinTaboo([...given.map((f) => parseTaboo(fs.readFileSync(f, 'utf8'), f)), ...productTaboo({ root, debt })], [...given, 'RT_TABOO_FILE']);
  } catch (error) {
    console.error(`taboo: ${/** @type {Error} */ (error).message}`);
    process.exit(2);
  }
  if (!taboo.patterns.length) {
    console.log('taboo: no patterns to read: give --patterns FILE, or RT_TABOO_FILE in the product file');
    process.exit(0);
  }
  const ids = taboo.patterns.map((p) => p.id);
  const hits = scan(universe(treeFiles(root)), shippedReader(root), taboo);
  if (a.list) for (const h of hits) console.log(`${h.file}:${h.at}\t${h.pattern}\t${h.kind}\t${h.text.slice(0, 160)}`);
  if (a.write) {
    const { entries, added } = rebaseline(hits, debt, ids);
    for (const p of added) console.log(p);
    if (!entries) {
      console.log(`taboo: ${added.length} new line${added.length === 1 ? '' : 's'}: the debt only falls, nothing written`);
      process.exit(1);
    }
    fs.writeFileSync(debtPath, renderDebt(entries));
    console.log(`taboo: ${DEBT_FILE} holds ${entries.reduce((n, e) => n + e.count, 0)} lines`);
    process.exit(0);
  }
  const problems = debtProblems(hits, debt, ids);
  for (const p of problems) console.log(p);
  console.log(problems.length ? `taboo: ${problems.length} problem${problems.length === 1 ? '' : 's'}` : `taboo: ${hits.length} line${hits.length === 1 ? '' : 's'}, every one in the debt`);
  process.exitCode = problems.length ? 1 : 0;
}
