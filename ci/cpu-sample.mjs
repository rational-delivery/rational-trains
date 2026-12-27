// Usage: node rational-trains/ci/cpu-sample.mjs --report <dir> [--parent <pid>] [--every <seconds>] [--stat <file>] [--loadavg <file>]
// run-tests.sh starts it in the background; it ends with its parent, or on the TERM of the run's EXIT trap.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';

const CPU_FILE = 'cpu.tsv';
const MARKS_FILE = 'cpu-marks.tsv';
const HEADER = 'time\tseconds\tbusy\tcores\tload1\n';

/** @param {string} text /proc/stat @returns {{ cores: number, busy: number, all: number } | null} */
export function readStat(text) {
  const lines = String(text ?? '').split('\n');
  const total = lines.find((l) => /^cpu\s/.test(l));
  if (!total) return null;
  // user nice system idle iowait irq softirq steal: guest time is inside user already.
  const n = total.trim().split(/\s+/).slice(1, 9).map((v) => Number(v) || 0);
  const all = n.reduce((a, b) => a + b, 0);
  const cores = lines.filter((l) => /^cpu\d+\s/.test(l)).length;
  return cores && all ? { cores, busy: all - n[3] - (n[4] ?? 0), all } : null;
}

/** The cores busy between two readings. @param {{ busy: number, all: number }} a @param {{ busy: number, all: number, cores: number }} b */
export const busyCores = (a, b) => (b.all > a.all ? (Math.max(0, b.busy - a.busy) / (b.all - a.all)) * b.cores : 0);

const round = (/** @type {number} */ n, /** @type {number} */ places) => Math.round(n * 10 ** places) / 10 ** places;

/** The tests' span in cpu-marks.tsv, `tests start` to `report start`; either end unmarked is open. @param {string | null} text */
export function testsSpan(text) {
  const at = (/** @type {string} */ phase, /** @type {string} */ event) => {
    const line = String(text ?? '').split('\n').find((l) => l.endsWith(`\t${phase}\t${event}`));
    return line ? Number(line.split('\t')[0]) : null;
  };
  return { from: at('tests', 'start') ?? -Infinity, to: at('report', 'start') ?? Infinity };
}

/**
 * summary.json's `cpu` from cpu.tsv's text, over the intervals that overlap the tests' span; null with none.
 * @param {string | null} text @param {{ from: number, to: number }} [span]
 */
export function cpuSummary(text, span = { from: -Infinity, to: Infinity }) {
  // Only whole lines: the sampler may be appending the last one as the report reads it.
  const rows = String(text ?? '')
    .split('\n')
    .slice(0, -1)
    .map((l) => l.split('\t'))
    .filter((f) => f.length === 5)
    .map((f) => f.slice(0, 4).map(Number))
    .filter(([time, seconds, busy, cores]) => seconds > 0 && Number.isFinite(busy) && busy >= 0 && cores > 0 && time > span.from && time - seconds < span.to);
  if (!rows.length) return null;
  const seconds = rows.reduce((a, r) => a + r[1], 0);
  const cores = Math.max(...rows.map((r) => r[3]));
  const busyAvg = rows.reduce((a, r) => a + r[2] * r[1], 0) / seconds;
  const sorted = rows.map((r) => r[2]).sort((a, b) => a - b);
  const rank = (/** @type {number} */ p) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
  return { cores, busyAvg: round(busyAvg, 2), busyP50: round(rank(0.5), 2), busyP90: round(rank(0.9), 2), idleShare: round(Math.min(1, Math.max(0, 1 - busyAvg / cores)), 3), seconds: Math.round(seconds) };
}

/** @param {{ cores: number, busyAvg: number, idleShare: number }} cpu */
export const cpuText = (cpu) => `${cpu.busyAvg.toFixed(1)} of ${cpu.cores} cores busy on average, ${Math.round(cpu.idleShare * 100)}% idle`;

/** @param {string} dir */
export function readCpu(dir) {
  try {
    return cpuSummary(fs.readFileSync(path.join(dir, CPU_FILE), 'utf8'), testsSpan(read(path.join(dir, MARKS_FILE))));
  } catch {
    return null;
  }
}

const read = (/** @type {string} */ file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

const gone = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'ESRCH';
  }
};

/** @param {{ report: string, parent?: number, every?: number, stat?: string, loadavg?: string }} o */
function sample({ report, parent, every = 2, stat = '/proc/stat', loadavg = '/proc/loadavg' }) {
  let last = readStat(read(stat) ?? '');
  if (!last) {
    console.log(`== cpu: not sampled, no ${stat} on this system`);
    return null;
  }
  const out = path.join(report, CPU_FILE);
  const marks = path.join(report, MARKS_FILE);
  fs.writeFileSync(out, HEADER);
  const statuses = () => fs.readdirSync(report).filter((n) => n.endsWith('.status'));
  const seen = new Set(statuses());
  let at = performance.now();
  return setInterval(() => {
    if (parent && gone(parent)) process.exit(0);
    const now = readStat(read(stat) ?? '');
    if (!now) return;
    const t = performance.now();
    const time = Math.round(Date.now() / 1000);
    const load1 = (read(loadavg) ?? '').split(/\s+/)[0] || '';
    fs.appendFileSync(out, `${time}\t${round((t - at) / 1000, 2)}\t${round(busyCores(last, now), 2)}\t${now.cores}\t${load1}\n`);
    // Each lane's end is its .status file appearing: run-tests.sh writes one per lane as the lane ends.
    const ended = statuses().filter((n) => !seen.has(n));
    for (const n of ended) seen.add(n);
    if (ended.length) fs.appendFileSync(marks, ended.map((n) => `${time}\t${n.slice(0, -'.status'.length)}\tend\n`).join(''));
    [last, at] = [now, t];
  }, every * 1000);
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { report: { type: 'string' }, parent: { type: 'string' }, every: { type: 'string' }, stat: { type: 'string' }, loadavg: { type: 'string' } } });
  if (!values.report) {
    console.error('usage: cpu-sample.mjs --report <dir> [--parent <pid>] [--every <seconds>] [--stat <file>] [--loadavg <file>]');
    process.exit(64);
  }
  sample({ report: values.report, parent: Number(values.parent) || undefined, every: Number(values.every) || 2, stat: values.stat, loadavg: values.loadavg });
}
