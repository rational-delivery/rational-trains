#!/usr/bin/env node
// @ts-check
//   node rational-trains/lib/seams/lanes.mjs [--root <dir>]
// The product's extra lanes (RT_TEST_LANES) as run-tests.sh runs them, NUL-terminated: each lane's name, then what it runs,
// a package script's name or cmd:<command>. Exit 1 with every problem when the lanes file breaks its table.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../main.mjs';
import { ConfigError } from '../settings.mjs';
import { CMD, productFact, testLanesOf } from '../product.mjs';
import { tableProblems } from './validate.mjs';

/** @typedef {{ name: string, script: string, report?: string }} Lane */

/** A lanes file is a plain path ending in .json; pairs always hold an `=`. @param {string} value */
const isLanesFile = (value) => value.endsWith('.json') && !value.includes('=');

/** A file's lanes held to tests.schema.json's, each command as cmd:<command> (#458). @param {string | null} value @param {string} [root] @returns {Lane[]} */
export function lanesOf(value, root = process.cwd()) {
  if (!value || !isLanesFile(value)) return testLanesOf(value);
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(path.resolve(root, value), 'utf8'));
  } catch (error) {
    throw new ConfigError(`RT_TEST_LANES names ${value}, which cannot be read: ${/** @type {Error} */ (error).message}`);
  }
  const problems = tableProblems(doc, 'tests.schema.json', 'lanes');
  /** @type {{ name: string, command: string, report?: { format: string, dialect?: string, path?: string, inventory?: string } }[]} */
  const lanes = problems.length ? [] : doc;
  const names = lanes.map((l) => l.name);
  names.filter((n, i) => names.indexOf(n) !== i).forEach((n) => problems.push(`$: the lane ${n} is named twice`));
  lanes.forEach((l, i) => l.report?.format === 'junit-xml' && !(l.report.dialect && l.report.path) && problems.push(`$[${i}].report: junit-xml names its dialect and its path (#459)`));
  // A space or a colon breaks the junit-xml:<dialect>:<path>[:<inventory>] value junit.mjs reads: #1302
  lanes.forEach((l, i) => l.report?.format === 'junit-xml' && /** @type {const} */ (['path', 'inventory']).forEach((key) => /[\s:]/.test(l.report?.[key] ?? '') && problems.push(`$[${i}].report.${key}: the lane ${l.name}'s junit-xml ${key} holds a space or a colon, which its report cannot carry (#1302)`)));
  lanes.forEach((l, i) => !l.command.trim() && problems.push(`$[${i}].command: the lane ${l.name}'s command is only whitespace, which runs nothing and passes`));
  if (problems.length) throw new ConfigError(`${value} (RT_TEST_LANES) breaks the tests seam's lanes table:\n${problems.join('\n')}`);
  const reportOf = (/** @type {NonNullable<typeof lanes[number]['report']>} */ r) => (r.format === 'junit-xml' ? `junit-xml:${r.dialect}:${r.path}${r.inventory ? `:${r.inventory}` : ''}` : r.format);
  return lanes.map((l) => ({ name: l.name, script: `${CMD}${l.command}`, ...(l.report ? { report: reportOf(l.report) } : {}) }));
}

/** @param {string[]} argv @param {{ print?: (s: string) => void, warn?: (s: string) => void }} [io] */
function main(argv, { print = (s) => process.stdout.write(s), warn = (s) => process.stderr.write(`${s}\n`) } = {}) {
  try {
    const { values } = parseArgs({ args: argv, options: { root: { type: 'string' } } });
    const value = productFact('testLanes');
    const lanes = lanesOf(value, values.root);
    if (value && !isLanesFile(value)) warn(`lanes: RT_TEST_LANES=${value} is name=script pairs, read until 0.7.32: name a lanes file in their place (#458)`);
    print(lanes.map((l) => `${l.name}\0${l.script}\0`).join(''));
    return 0;
  } catch (error) {
    warn(`lanes: ${/** @type {Error} */ (error).message}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
