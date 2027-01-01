#!/usr/bin/env node
//   node rational-trains/ci/v8-lcov.mjs <NODE_V8_COVERAGE folder> <out.lcov>   (from the folder the lane ran in)
// Builtins only: a test copies this file alone into its fixture.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAW = /^coverage-(\d+)-\d+-\d+\.json$/;
const MAX_LEFT_OUT = 5;
const NAMED_SCRIPTS = 3;
const TEST_FILE = /(?:^|\/)(?:tests?|specs?|__tests__|fixtures)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;
const outerFirst = (a, b) => a.start - b.start || b.end - a.end;
/** @param {[string, unknown]} a @param {[string, unknown]} b */
const byPath = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

/**
 * A function's blocks, outer-first: every span given and, where two cross, their overlap, until none is missing.
 * Then the smallest block holding a span lies inside every block holding it, in one lane or many (#1083).
 * @param {{ start: number, end: number }[]} spans @returns {{ start: number, end: number }[]}
 */
export function blocksOf(spans) {
  const all = new Map(spans.map((r) => [`${r.start}:${r.end}`, { start: r.start, end: r.end }]));
  for (let grew = true; grew; ) {
    grew = false;
    const now = [...all.values()];
    for (const s of now) {
      for (const r of now) {
        if (s.start < r.start && r.start < s.end && s.end < r.end && !all.has(`${r.start}:${s.end}`)) {
          all.set(`${r.start}:${s.end}`, { start: r.start, end: s.end });
          grew = true;
        }
      }
    }
  }
  return [...all.values()].sort(outerFirst);
}

/**
 * Each block's count summed over `views`: in each, the count of the smallest range that holds the block whole. V8
 * leaves out a block that ran as often as the one around it, and a lane's blocks read back this way count as the
 * processes behind them did. A `null` count (LCOV's `-`) measures nothing: a block no view measures is `null`.
 * @param {{ start: number, end: number }[]} blocks blocksOf's @param {{ start: number, end: number, count: number | null }[][]} views
 * @returns {(number | null)[]}
 */
export function countBlocks(blocks, views) {
  return blocks.map((b) =>
    views.reduce((/** @type {number | null} */ n, view) => {
      let best = null;
      for (const r of view) if (r.start <= b.start && r.end >= b.end && (!best || r.end - r.start < best.end - best.start)) best = r;
      if (!best) return n === null ? 0 : n;
      return best.count === null ? n : (n ?? 0) + best.count;
    }, null)
  );
}

const measured = (url) => url.startsWith('file:') && !url.includes('/node_modules/') && !new URL(url).searchParams.has('node-test-mock') && !TEST_FILE.test(fileURLToPath(url));

/** Equal shapes add up into one view: the memory follows the shapes, never the processes (#2952). */
function addView(views, ranges, block) {
  const shape = `${block}:${ranges.map((r) => `${r.start}:${r.end}`).join()}`;
  const held = views.get(shape);
  if (!held) views.set(shape, ranges);
  else held.forEach((r, i) => (r.count += ranges[i].count));
}

function addFunctions(fns, functions) {
  for (const fn of functions) {
    const ranges = fn.ranges.map((r) => ({ start: r.startOffset, end: r.endOffset, count: r.count }));
    const key = `${ranges[0].start}:${ranges[0].end}`;
    if (!fns.has(key)) fns.set(key, { top: ranges[0], block: false, views: new Map() });
    const at = fns.get(key);
    addView(at.views, fn.isBlockCoverage ? ranges : [ranges[0]], fn.isBlockCoverage);
    at.block ||= fn.isBlockCoverage;
  }
}

function stillRuns(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/** The raw file's scripts, or `null` where its text is no whole JSON. @param {string} text */
function scriptsOf(text) {
  try {
    return JSON.parse(text).result ?? [];
  } catch (e) {
    if (e instanceof SyntaxError) return null;
    throw e;
  }
}

function leftOut(name, raw, cwd) {
  const urls = [...raw.toString('utf8').matchAll(/"url":\s*"(file:[^"]+)"/gu)].map((m) => m[1]).filter((url) => !url.includes('/node_modules/'));
  const scripts = [...new Set(urls)].slice(0, NAMED_SCRIPTS).map((url) => path.relative(cwd, fileURLToPath(url)));
  const state = stillRuns(Number(RAW.exec(name)?.[1])) ? 'still running' : 'ended';
  return `v8-lcov: ${name} left out, cut short at ${raw.length} bytes, its process ${state}: ${scripts.join(', ') || 'it names no script'}`;
}

function collect(dir, cwd) {
  const files = new Map();
  const names = fs.readdirSync(dir).filter((n) => RAW.test(n)).sort();
  let short = 0;
  for (const name of names) {
    const raw = fs.readFileSync(path.join(dir, name));
    const scripts = scriptsOf(raw.toString('utf8'));
    if (!scripts) {
      short += 1;
      console.error(leftOut(name, raw, cwd));
      continue;
    }
    for (const script of scripts) {
      if (!measured(script.url)) continue;
      const file = fileURLToPath(script.url);
      if (!files.has(file)) files.set(file, new Map());
      addFunctions(files.get(file), script.functions);
    }
  }
  if (short) console.error(`v8-lcov: ${short} of ${names.length} raw files left out`);
  if (short > MAX_LEFT_OUT || (short && short === names.length)) throw new Error(`no LCOV: at most ${MAX_LEFT_OUT} raw files may be left out, and never all of them`);
  return files;
}

function linesOf(source) {
  let offset = 0;
  return source.split(/(?<=\r?\n)/u).map((text, i) => {
    const start = offset;
    offset += text.length;
    const end = start + text.length - (/\r?\n$/u.exec(text)?.[0].length ?? 0);
    return { line: i + 1, start, end, count: start === end ? 1 : 0 };
  });
}

function lineAt(lines, offset) {
  let [lo, hi] = [0, lines.length - 1];
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (lines[mid].start <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** A function's line counts summed over its processes, each its innermost range's that holds the line whole (#1083). */
function countLines(lines, views) {
  const sum = new Map();
  for (const view of views) {
    const own = new Map();
    for (const r of [...view].sort(outerFirst)) {
      for (let l = lineAt(lines, r.start); l < lines.length && lines[l].start < r.end; l += 1) if (lines[l].start >= r.start && lines[l].end <= r.end) own.set(l, r.count);
    }
    for (const [l, c] of own) sum.set(l, (sum.get(l) ?? 0) + c);
  }
  for (const [l, c] of sum) lines[l].count = c;
}

/**
 * No order of processes changes it (#981), nor which lane a process ran in (#1083). A BRDA id is
 * `<fn start>:<fn end>,<start>:<end>`, which mergeLcov reads.
 * @param {string} dir @param {string} [cwd] @returns {string}
 */
export function v8Lcov(dir, cwd = process.cwd()) {
  const out = ['TN:'];
  for (const [file, fns] of [...collect(dir, cwd)].sort(byPath)) {
    let source;
    try {
      source = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const lines = linesOf(source);
    const brda = [];
    for (const { top, block, views: shapes } of [...fns.values()].sort((a, b) => outerFirst(a.top, b.top))) {
      const views = [...shapes.values()];
      countLines(lines, views);
      if (!block) continue;
      const blocks = blocksOf(views.flat());
      const counts = countBlocks(blocks, views);
      blocks.forEach((b, i) => brda.push(`BRDA:${lines[lineAt(lines, b.start)].line},${top.start}:${top.end},${b.start}:${b.end},${counts[i]}`));
    }
    out.push(`SF:${path.relative(cwd, file)}`, ...brda, ...lines.map((l) => `DA:${l.line},${l.count}`), 'end_of_record');
  }
  return `${out.join('\n')}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, to] = process.argv.slice(2);
  if (!dir || !to) {
    console.error('usage: v8-lcov.mjs <NODE_V8_COVERAGE folder> <out.lcov>');
    process.exit(64);
  }
  fs.writeFileSync(to, v8Lcov(dir));
}
