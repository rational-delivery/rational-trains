#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/unfinished.mjs <report dir> --end <seconds> --limit <seconds>
//   node rational-trains/ci/unfinished.mjs --watch <report dir> <lane> <command…>
// What the tests' end stopped in a cloud run (#2810): reads run-tests.sh's <report dir>/stopped.tsv and, for a system lane, the
// files it was given and lane-files.mjs's records, writes <report dir>/unfinished.json and prints its lines.
// --watch runs a system lane, and at the stop's TERM writes its live processes into <lane>-processes.json before it ends them (#2854).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { escape } from './report-html.mjs';
import { readJson } from '../lib/files.mjs';
import { isMain } from '../lib/main.mjs';
import { endTree, seenRows, superviseGroup, TIMED_OUT, treeOf } from '../lib/supervise.mjs';

const FILE = 'unfinished.json';
const NAMED = 20;
/** Of each end of a long command: node --test puts some twenty options of its own before a file's name. */
const COMMAND_KEPT = 150;
/** Under by_end's `timeout -k 10`, the second the list may take included. */
const STOP_GRACE_MS = 7000;

/**
 * `at` the seconds from the run's start, `exit` null where nothing was left to begin it with; `files` a system lane's alone.
 * `processes` null: the list was not read; `left`: the lane's processes whose parents have gone, under no file.
 * @typedef {import('../lib/supervise.mjs').Seen & { file?: string }} LaneProcess
 * @typedef {{ report: string, name: string, at: number, exit: number | null, part?: string, files?: { unfinished: string[], notStarted: number, processes?: Record<string, LaneProcess[]> | null, left?: LaneProcess[] } }} Stop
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

/**
 * A lane's processes, each under the test file whose process it is or runs below; `leader` is the lane's own.
 * @param {import('../lib/supervise.mjs').Seen[]} seen @param {number} leader @returns {LaneProcess[]}
 */
export function byFile(seen, leader) {
  const parents = new Map(seen.map((p) => [p.pid, p]));
  const fileOf = (/** @type {import('../lib/supervise.mjs').Seen | undefined} */ p) => {
    for (; p && p.pid !== leader; p = parents.get(p.ppid)) if (p.ppid === leader) return /(\S+\.test\.(?:mjs|ts))$/.exec(p.command)?.[1];
    return undefined;
  };
  return seen.filter((p) => p.pid !== leader).map((p) => {
    const file = fileOf(p);
    return { ...p, command: p.command.length > 2 * COMMAND_KEPT ? `${p.command.slice(0, COMMAND_KEPT)}…${p.command.slice(-COMMAND_KEPT)}` : p.command, ...(file ? { file: path.relative(process.cwd(), path.resolve(file)) } : {}) };
  });
}

/** @param {string} dir @param {string} report @param {string[]} unfinished */
function processesLeft(dir, report, unfinished) {
  const read = readJson(path.join(dir, `${report}-processes.json`));
  if (!Array.isArray(read)) return { processes: null };
  return { processes: Object.fromEntries(unfinished.map((file) => [file, read.filter((p) => p.file === file)])), left: read.filter((p) => !p.file) };
}

/** @param {string} dir @param {{ end: number, limit: number, root?: string }} o @returns {Unfinished} */
export function unfinishedOf(dir, { end, limit, root }) {
  const stopped = linesOf(path.join(dir, 'stopped.tsv')).map((line) => {
    const [report, name, at, exit] = line.split('\t');
    const stop = { report, name, at: Number(at), exit: exit === 'never' ? null : Number(exit) };
    if (name !== `${report} lane`) return stop;
    const files = filesLeft(linesOf(path.join(dir, `${report}-files.jsonl`)), linesOf(path.join(dir, `${report}-given.txt`)), root);
    return { ...stop, files: { ...files, ...processesLeft(dir, report, files.unfinished) } };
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

/** What a stopped lane was waiting on, a line a process. @param {NonNullable<Stop['files']>} files */
function processLines({ unfinished, processes, left = [] }) {
  if (processes === undefined) return [];
  if (processes === null) return ['  its processes could not be listed'];
  const listed = (/** @type {string} */ head, /** @type {LaneProcess[]} */ rows) => [
    `  ${head}${rows.length ? '' : ' none'}`,
    ...rows.slice(0, NAMED).map((p) => `    pid ${p.pid}, parent ${p.ppid}, ${p.age} s, state ${p.state}: ${p.command}`),
    ...(rows.length > NAMED ? [`    and ${rows.length - NAMED} more`] : []),
  ];
  return [...unfinished.slice(0, NAMED).flatMap((file) => listed(`live processes of ${file}:`, processes[file] ?? [])), ...(left.length ? listed('live processes whose parent had gone:', left) : [])];
}

/** @param {Unfinished | null | undefined} left */
export function stoppedLines(left) {
  if (!left) return [];
  return left.stopped.flatMap((s) => {
    // The end as the run was given it: the shell's clock may read a second or the kill's grace more.
    const when = s.at >= left.end ? `at ${left.end} s, ${left.limit - left.end} s before the build's limit` : `at ${s.at} s, exit ${s.exit}, before the tests' end at ${left.end} s`;
    return [`STOPPED ${s.part ? `part ${s.part}'s` : 'the'} ${s.name} ${when}: ${leftOf(s)}`, ...(s.files ? processLines(s.files) : [])];
  });
}

/** @param {Unfinished | null | undefined} left */
// nosemgrep: javascript.lang.security.html-in-template-string -- the report page's section: its one value goes through escape()
export const stoppedSection = (left) => (left ? `<h2>Stopped before it ended</h2><pre>${escape(stoppedLines(left).join('\n'))}</pre>` : '');

/**
 * A lane's command in a group of its own, so by_end's TERM reaches it only once its processes are written down: that signal
 * goes to the whole group of `timeout`, and a child ends before anything could read its name.
 * @param {string} dir @param {string} lane @param {string} command @param {string[]} args
 */
function watch(dir, lane, command, args) {
  const { child, pgid } = superviseGroup(command, args, { stdio: 'inherit' });
  let ending = false;
  // `timeout` signals its child, then its group: the second TERM is the same stop.
  const stop = () => {
    if (ending) return;
    ending = true;
    const tree = treeOf(pgid);
    try {
      const seen = seenRows(tree);
      if (seen.length) fs.writeFileSync(path.join(dir, `${lane}-processes.json`), `${JSON.stringify(byFile(seen, pgid), null, 2)}\n`);
    } catch (error) {
      process.stderr.write(`unfinished: the ${lane} lane's processes were not listed: ${/** @type {Error} */ (error).message}\n`);
    }
    void endTree(pgid, tree, STOP_GRACE_MS).finally(() => process.exit(TIMED_OUT));
  };
  for (const signal of /** @type {const} */ (['SIGTERM', 'SIGINT', 'SIGHUP'])) process.on(signal, stop);
  const end = (/** @type {number} */ status) => {
    if (!ending) process.exit(status);
  };
  child.once('error', (error) => {
    process.stderr.write(`unfinished: ${command} cannot run: ${error.message}\n`);
    end(127);
  });
  child.once('exit', (code, signal) => end(code ?? 128 + (signal ? os.constants.signals[signal] : 0)));
}

/** @param {string[]} argv */
function main(argv) {
  if (argv[0] === '--watch') {
    const [, dir, lane, command, ...args] = argv;
    if (!command) throw new Error('unfinished.mjs --watch <report dir> <lane> <command…>');
    watch(dir, lane, command, args);
    return;
  }
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { end: { type: 'string' }, limit: { type: 'string' } } });
  const [dir] = positionals;
  if (!dir || !Number(values.end) || !Number(values.limit)) throw new Error('unfinished.mjs <report dir> --end <seconds> --limit <seconds>');
  const left = unfinishedOf(dir, { end: Number(values.end), limit: Number(values.limit) });
  fs.writeFileSync(path.join(dir, FILE), `${JSON.stringify(left, null, 2)}\n`);
  for (const line of stoppedLines(left)) console.log(`== ${line}`);
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
