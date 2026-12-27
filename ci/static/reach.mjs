#!/usr/bin/env node
// @ts-check
// node ci/static/reach.mjs [--root <tree>] [<module>...]: how many of the repository's own files each module outside the
// tests loads by its imports: the median, p90, the largest, the imports across folders into heavy modules, and each
// <module> named. It reads and prints; it is no gate (docs/designs/quality-metrics.md).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { treeFiles } from '../../lib/boundary.mjs';
import { isMain } from '../../lib/main.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

/** On call: the stage loads every file of ci/static/, and a product has no typescript. @returns {typeof import('typescript')} */
const typescript = () => createRequire(import.meta.url)('typescript');
const LARGEST = 20;
const HEAVY = 100;

/** @typedef {Map<string, string[]>} Graph each module, and the repository's own files it imports */

/** What a source imports, exports from and import()s by a literal name; a JSDoc import() type is a comment to the parser. @param {string} rel @param {string} text */
function importsOf(rel, text) {
  const ts = typescript();
  /** @type {string[]} */
  const found = [];
  /** @param {import('typescript').Node} node */
  const visit = (node) => {
    const from = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
    if (from && ts.isStringLiteralLike(from)) found.push(from.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS));
  return found;
}

/** @param {string[]} files the repository's @param {(rel: string) => string} read @returns {Graph} */
export function graphOf(files, read) {
  const own = new Set(files.filter((f) => !/(?:^|\/)test\//.test(f)));
  const targets = (/** @type {string} */ rel) => importsOf(rel, read(rel)).filter((name) => name.startsWith('.')).map((name) => path.posix.join(path.posix.dirname(rel), name));
  return new Map([...own].filter((f) => f.endsWith('.mjs')).map((rel) => [rel, [...new Set(targets(rel))].filter((to) => own.has(to))]));
}

/** The files `start` loads, itself not counted. @param {Graph} graph @param {string} start */
export function reachOf(graph, start) {
  const seen = new Set([start]);
  for (const rel of seen) for (const to of graph.get(rel) ?? []) seen.add(to);
  return seen.size - 1;
}

/** The nearest rank. @param {number[]} sorted ascending @param {number} share */
const ranked = (sorted, share) => sorted[Math.ceil(share * sorted.length) - 1];
const folderOf = (/** @type {string} */ rel) => rel.split('/')[0];

/** @param {Graph} graph */
export function figures(graph) {
  if (!graph.size) throw new Error('no module here');
  const reach = new Map([...graph.keys()].map((rel) => [rel, reachOf(graph, rel)]));
  const largest = [...reach].sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1));
  const sorted = largest.map(([, n]) => n).reverse();
  /** @type {Map<string, number>} */
  const across = new Map();
  for (const [from, list] of graph) {
    for (const to of list) {
      if ((reach.get(to) ?? 0) < HEAVY || folderOf(from) === folderOf(to)) continue;
      const pair = `${folderOf(from)} -> ${folderOf(to)}`;
      across.set(pair, (across.get(pair) ?? 0) + 1);
    }
  }
  return { modules: graph.size, median: ranked(sorted, 0.5), p90: ranked(sorted, 0.9), largest: largest.slice(0, LARGEST), across: [...across].sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1)) };
}

/** @param {[string, number]} entry */
const row = ([name, n]) => `${String(n).padStart(5)}  ${name}`;

/** @param {Graph} graph @param {string[]} [named] */
export function report(graph, named = []) {
  const unknown = named.filter((rel) => !graph.has(rel));
  if (unknown.length) throw new Error(`no module outside the tests is ${unknown.join(', ')}`);
  const f = figures(graph);
  return [
    `files a module loads by its imports, over ${f.modules} modules outside the tests: median ${f.median}, p90 ${f.p90}`,
    `the ${f.largest.length} largest:`,
    ...f.largest.map(row),
    `imports from another folder into a module that loads ${HEAVY} files or more: ${f.across.reduce((n, [, k]) => n + k, 0)}`,
    ...f.across.map(row),
    ...(named.length ? ['named:', ...named.map((rel) => row([rel, reachOf(graph, rel)]))] : []),
  ].join('\n');
}

/** @param {string[]} args */
export function main(args) {
  const { values, positionals } = parseArgs({ args, options: { root: { type: 'string' } }, allowPositionals: true });
  const root = path.resolve(values.root ?? systemRoot());
  return report(graphOf(treeFiles(root), (rel) => fs.readFileSync(path.join(root, rel), 'utf8')), positionals);
}

if (isMain(import.meta.url)) {
  try {
    console.log(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`reach: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
