// The coverage build's LCOV: every lane's merged into one record per measured file (crapper and mutator stage it),
// and the summary its lines and branches make (coverage.mjs), where no Vitest summary is (#1539).
import fs from 'node:fs';
import path from 'node:path';

import { blocksOf, countBlocks } from './v8-lcov.mjs';

/**
 * This run's LCOV files, absolute: the app's `coverage/lcov.info` and each system lane's `coverage/system-<lane>.lcov`.
 * @param {string} reportDir @returns {string[]}
 */
export function lcovFiles(reportDir) {
  const dir = path.join(reportDir, 'coverage');
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const files = names.filter((f) => f === 'lcov.info' || LANE.test(f)).sort();
  return files.map((f) => path.join(dir, f)).filter((file) => fs.statSync(file).size > 0);
}

const LANE = /^system-([\w-]+)\.lcov$/;
/** @param {string} file @returns {string | null} the system lane an LCOV file is, or null for the app's */
export const laneOf = (file) => LANE.exec(path.basename(file))?.[1] ?? null;

const posix = (file) => file.split(path.sep).join('/');
const segments = (file) => posix(file).replace(/^file:/, '').split('/').filter((s) => s && s !== '.');

/** The measured file an LCOV `SF:` names, or null: the path itself, under the app, then its longest measured tail. */
export function sourceOf(sf, measured, appDir = '.') {
  const parts = segments(sf);
  if (parts.includes('node_modules')) return null;
  const relative = !path.isAbsolute(sf) && parts[0] !== '..';
  const tries = relative ? [parts.join('/'), posix(path.join(appDir, ...parts))] : [];
  for (let i = 0; i < parts.length; i += 1) tries.push(parts.slice(i).join('/'));
  return tries.find((t) => measured.has(t)) ?? null;
}

const SPAN = /^(\d+):(\d+)$/;
const sum = (a, b) => (a === null ? b : b === null ? a : a + b);

function addBranch(file, line, record) {
  const m = /^BRDA:(\d+),([^,]*),([^,]*),(-|\d+)$/.exec(line);
  if (!m) throw new Error(`an LCOV line this cannot read: ${line.slice(0, 80)}`);
  const [, at, fn, block, taken] = m;
  const count = taken === '-' ? null : Number(taken);
  const range = SPAN.exec(block);
  if (!SPAN.test(fn) || !range) {
    const id = `${at},${fn},${block}`;
    file.ids.set(id, sum(file.ids.get(id) ?? null, count));
    return;
  }
  if (!file.blocks.has(fn)) file.blocks.set(fn, { line: new Map(), by: new Map() });
  const { line: lines, by } = file.blocks.get(fn);
  lines.set(Number(range[1]), Math.min(lines.get(Number(range[1])) ?? Infinity, Number(at)));
  if (!by.has(record)) by.set(record, []);
  by.get(record).push({ start: Number(range[1]), end: Number(range[2]), count });
}

/** A block blocksOf adds starts where a listed one does, so its line is that one's. */
function branchLines({ ids, blocks }) {
  const out = [...ids].map(([id, t]) => [Number(id.split(',')[0]), id, `BRDA:${id},${t ?? '-'}`]);
  for (const [fn, { line, by }] of blocks) {
    const records = [...by.values()];
    const all = blocksOf(records.flat());
    const counts = countBlocks(all, records);
    all.forEach((b, i) => {
      const block = `${b.start}:${b.end}`;
      out.push([line.get(b.start), `${fn},${block}`, `BRDA:${line.get(b.start)},${fn},${block},${counts[i] ?? '-'}`]);
    });
  }
  return out.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)).map((b) => b[2]);
}

/**
 * Every lane's LCOV as one record per measured file: line hits summed, a v8-lcov.mjs branch one block of its
 * function counted in every record by its offsets, so no order changes the result (#981), nor how the processes
 * were split into lanes (#1083); any other by its id.
 * @param {string[]} texts @param {Set<string>} measured @param {string} [appDir] @returns {{ text: string, files: number }}
 */
export function mergeLcov(texts, measured, appDir = '.') {
  const files = new Map();
  let record = 0;
  for (const text of texts) {
    let file = null;
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (line.startsWith('SF:')) {
        const rel = sourceOf(line.slice(3), measured, appDir);
        record += 1;
        file = rel === null ? null : (files.get(rel) ?? { lines: new Map(), ids: new Map(), blocks: new Map() });
        if (file) files.set(rel, file);
      } else if (line === 'end_of_record') file = null;
      else if (file && line.startsWith('DA:')) {
        const m = /^DA:(\d+),(\d+)(?:,.*)?$/.exec(line);
        if (!m) throw new Error(`an LCOV line this cannot read: ${line.slice(0, 80)}`);
        file.lines.set(Number(m[1]), (file.lines.get(Number(m[1])) ?? 0) + Number(m[2]));
      } else if (file && line.startsWith('BRDA:')) addBranch(file, line, record);
    }
  }
  const out = [...files.keys()].sort().flatMap((rel) => {
    const da = [...files.get(rel).lines].sort((a, b) => a[0] - b[0]).map(([l, h]) => `DA:${l},${h}`);
    return [`SF:${rel}`, ...da, ...branchLines(files.get(rel)), 'end_of_record'];
  });
  return { text: out.length ? `${out.join('\n')}\n` : '', files: files.size };
}

/**
 * The parts' LCOV of a run as one file a lane (#2225), each by mergeLcov over every source its records name, so a reader's
 * merge of it reads as it reads the single run's.
 * @param {string[]} reportDirs @param {string} outDir @returns {string[]} the lanes written
 */
export function mergeLaneLcov(reportDirs, outDir) {
  /** @type {Map<string, string[]>} */
  const lanes = new Map();
  for (const file of reportDirs.flatMap(lcovFiles)) {
    const lane = laneOf(file);
    if (lane) lanes.set(lane, [...(lanes.get(lane) ?? []), fs.readFileSync(file, 'utf8')]);
  }
  for (const [lane, texts] of lanes) {
    const named = new Set(texts.flatMap((t) => [...t.matchAll(/^SF:(.+)$/gm)].map((m) => segments(m[1].trim()).join('/'))));
    fs.mkdirSync(path.join(outDir, 'coverage'), { recursive: true });
    // v8-lcov.mjs's header: a lane that measured nothing is still a lane that ran.
    fs.writeFileSync(path.join(outDir, 'coverage', `system-${lane}.lcov`), `TN:\n${mergeLcov(texts, named).text}`);
  }
  return [...lanes.keys()].sort();
}

const count = (into, hits) => {
  into.total += 1;
  if (hits > 0) into.covered += 1;
};

/**
 * The merged LCOV as a json-summary: per measured file and in all, lines (`DA`) and branches (`BRDA`, a `-` left out);
 * statements and functions null, which this LCOV does not carry. `lcov.not_loaded` names the measured files no
 * record names, counted in neither figure.
 * @param {string[]} texts @param {Set<string>} measured @param {string} [appDir]
 */
export function lcovSummary(texts, measured, appDir = '.') {
  /** @type {Record<string, any>} */
  const files = {};
  let file = null;
  for (const line of mergeLcov(texts, measured, appDir).text.split('\n')) {
    if (line.startsWith('SF:')) {
      file = { lines: { covered: 0, total: 0 }, branches: { covered: 0, total: 0 }, statements: null, functions: null };
      files[line.slice(3)] = file;
    } else if (line.startsWith('DA:')) count(file.lines, Number(line.split(',')[1]));
    else if (line.startsWith('BRDA:') && !line.endsWith(',-')) count(file.branches, Number(line.slice(line.lastIndexOf(',') + 1)));
  }
  const all = Object.values(files);
  const total = (metric) => ({ covered: all.reduce((n, f) => n + f[metric].covered, 0), total: all.reduce((n, f) => n + f[metric].total, 0) });
  return {
    total: { lines: total('lines'), branches: total('branches'), statements: null, functions: null },
    ...files,
    lcov: { files: all.length, not_loaded: [...measured].filter((f) => !Object.hasOwn(files, f)).sort() },
  };
}
