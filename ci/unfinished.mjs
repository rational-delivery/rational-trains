#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/unfinished.mjs <report dir> --end <seconds> --limit <seconds>
// What the tests' end stopped in a cloud run (#2810): reads run-tests.sh's <report dir>/stopped.tsv and, for a system lane, the
// files it was given and lane-files.mjs's records, writes <report dir>/unfinished.json and prints its lines.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { escape } from './report-html.mjs';
import { readJson } from '../lib/files.mjs';
import { isMain } from '../lib/main.mjs';

const FILE = 'unfinished.json';
const NAMED = 20;

/**
 * `at` the seconds from the run's start, `exit` null where nothing was left to begin it with; `files` a system lane's alone.
 * @typedef {{ report: string, name: string, at: number, exit: number | null, part?: string, files?: { unfinished: string[], notStarted: number } }} Stop
 * @typedef {{ end: number, limit: number, stopped: Stop[] }} Unfinished
 */

/** @param {string} file */
const linesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

/** @param {string} line @returns {Record<string, any> | null} */
const parsed = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

/**
 * A lane's files that started and had not ended, and how many of those it was given never started. @param {string[]} records lane-files.mjs's lines @param {string[]} given its paths and globs, from `root` @param {string} [root]
 */
export function filesLeft(records, given, root = process.cwd()) {
  const rows = records.map(parsed).filter((r) => typeof r?.path === 'string');
  const started = new Set(rows.filter((r) => r?.started === true).map((r) => r?.path));
  const ended = new Set(rows.filter((r) => r?.ended === true || r?.counts).map((r) => r?.path));
  const all = new Set(given.flatMap((g) => (g.includes('*') ? fs.globSync(g, { cwd: root }) : [g])).map((f) => path.relative(root, path.resolve(root, f))));
  return { unfinished: [...started].filter((f) => !ended.has(f)).sort(), notStarted: [...all].filter((f) => !started.has(f)).length };
}

/** @param {string} dir @param {{ end: number, limit: number, root?: string }} o @returns {Unfinished} */
export function unfinishedOf(dir, { end, limit, root }) {
  const stopped = linesOf(path.join(dir, 'stopped.tsv')).map((line) => {
    const [report, name, at, exit] = line.split('\t');
    const lane = name === `${report} lane`;
    return { report, name, at: Number(at), exit: exit === 'never' ? null : Number(exit), ...(lane ? { files: filesLeft(linesOf(path.join(dir, `${report}-files.jsonl`)), linesOf(path.join(dir, `${report}-given.txt`)), root) } : {}) };
  });
  return { end, limit, stopped };
}

/** @param {string} dir @returns {Unfinished | null} */
export function readUnfinished(dir) {
  const read = readJson(path.join(dir, FILE));
  return Array.isArray(read?.stopped) && read.stopped.length ? read : null;
}

/** The parts' records as the merged run's, each stop with its part. @param {string[]} dirs @param {string} out */
export function mergeUnfinished(dirs, out) {
  const found = new Map();
  for (const dir of dirs) {
    const [plan, left] = [readJson(path.join(dir, 'part.json')), readUnfinished(dir)];
    if (left && Number.isInteger(plan?.part) && !found.has(plan.part)) found.set(plan.part, { ...left, stopped: left.stopped.map((s) => ({ ...s, part: `${plan.part}/${plan.parts}` })) });
  }
  const parts = [...found].sort(([a], [b]) => a - b).map(([, left]) => left);
  if (parts.length) fs.writeFileSync(path.join(out, FILE), `${JSON.stringify({ ...parts[0], stopped: parts.flatMap((p) => p.stopped) }, null, 2)}\n`);
}

/** The gate a run stopped at the tests' end fails, which no RT_GATES turns off; a command's own earlier limit is its lane's. @param {Unfinished | null} left */
export const endGate = (left) => (left?.stopped.some((s) => s.at >= left.end) ? ['deadline'] : []);

/** @param {Stop} s */
function leftOf(s) {
  if (s.files) {
    const { unfinished, notStarted } = s.files;
    const named = unfinished.length ? ` (${unfinished.slice(0, NAMED).join(', ')}${unfinished.length > NAMED ? `, and ${unfinished.length - NAMED} more` : ''})` : '';
    return `${unfinished.length} test file${unfinished.length === 1 ? '' : 's'} had not ended${named}; ${notStarted} had not started`;
  }
  return s.exit === null ? 'it had not started' : `it had not ended (${s.report}.txt has its output so far)`;
}

/** @param {Unfinished | null | undefined} left */
export function stoppedLines(left) {
  if (!left) return [];
  return left.stopped.map((s) => {
    // The end as the run was given it: the shell's clock may read a second or the kill's grace more.
    const when = s.at >= left.end ? `at ${left.end} s, ${left.limit - left.end} s before the build's limit` : `at ${s.at} s, exit ${s.exit}, before the tests' end at ${left.end} s`;
    return `STOPPED ${s.part ? `part ${s.part}'s` : 'the'} ${s.name} ${when}: ${leftOf(s)}`;
  });
}

/** @param {Unfinished | null | undefined} left */
// nosemgrep: javascript.lang.security.html-in-template-string -- the report page's section: its one value goes through escape()
export const stoppedSection = (left) => (left ? `<h2>Stopped before it ended</h2><pre>${escape(stoppedLines(left).join('\n'))}</pre>` : '');

if (isMain(import.meta.url)) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { end: { type: 'string' }, limit: { type: 'string' } } });
  const [dir] = positionals;
  if (!dir || !Number(values.end) || !Number(values.limit)) throw new Error('unfinished.mjs <report dir> --end <seconds> --limit <seconds>');
  const left = unfinishedOf(dir, { end: Number(values.end), limit: Number(values.limit) });
  fs.writeFileSync(path.join(dir, FILE), `${JSON.stringify(left, null, 2)}\n`);
  for (const line of stoppedLines(left)) console.log(`== ${line}`);
}
