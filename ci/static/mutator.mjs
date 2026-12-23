// mutator: the mutation score of the source files changed since the coverage build's base, report-only (#744), or of a
// whole-code share a night (#2232); each file with every test that can notice it (#551), in a copy of the tree under ctx.tmp.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { coveringTests } from '../covering-tests.mjs';
import { readReach } from '../reach-map.mjs';
import { changesSince, gitIn } from '../select-tests.mjs';
import { measuredSources, stage } from './crapper.mjs';
import { parseEdn } from './edn.mjs';
import { ROOT, SYSTEM_DIR } from './ratchet.mjs';
import { GROUPS, MAX_LIMIT_MS, lcovFiles } from './run.mjs';
import { stateDir } from '../../lib/files.mjs';
import { product, testTiers } from '../../lib/product.mjs';
import { profileSaid, SCORE, scoreOf } from '../../lib/seams/mutation.mjs';
import { loadSettings } from '../../lib/settings.mjs';

export const AFTER_TESTS = 'it mutates the changed files under the LCOV the coverage build leaves';
export const REPORT_ONLY = 'a mutation score is reported for two weeks before any gate, rt#690';
export const FROM_PATH = ['mutator'];
/** @public as crapper's: run.mjs reads it through import() */
export { FROM_SOURCES } from './crapper.mjs';
/** @public the analysis classes it serves (#2589): run.mjs and declare.mjs read it through import(), which knip cannot follow */
export const CLASSES = Object.freeze([
  { class: 'mutation', metric: 'score_pct', unit: '%', direction: 'higher' },
  { class: 'mutation', metric: 'mutant-survived', unit: 'findings', direction: 'lower' },
  { class: 'mutation', metric: 'uncovered', unit: 'uncovered sites', direction: 'lower' },
]);
export const LIMIT_MS = MAX_LIMIT_MS;
export const RULE = 'mutant-survived';
/** The part of the limit kept to stop the tests and return the files that finished. */
export const RESERVE_MS = 20_000;
/** Inherited by every process a run starts, so one that left mutator's groups is still found and stopped. */
export const MARK = 'MUTATOR_RUN_MARK';
const SKIP = new Set(['.git', '.metrics', 'target']);
const OUTPUT_TAIL = 64 * 1024;

const quote = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export const changedPaths = (context) => [...new Set(Array.isArray(context?.paths) ? context.paths : Object.keys(context?.files ?? {}))];

/** Whole or not at all: a reader never sees half a file. @param {string} file @param {unknown} value */
export function writeJson(file, value) {
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
}

/** @param {string} root @returns {string | null} */
export const headOf = (root) => spawnSync('git', ['-C', root, 'rev-parse', '-q', '--verify', 'HEAD'], { encoding: 'utf8' }).stdout?.trim() || null;

/** A file's night, 0 to `of` - 1, by its path alone: a file added or removed never moves another to a second night of a pass. */
export const nightOf = (/** @type {string} */ file, /** @type {number} */ of) => createHash('sha256').update(file).digest().readUInt32BE(0) % of;
/** Tonight's place in a pass of `of`: the days since 1970 in UTC, so `of` nights in a row take every share once. */
export const tonight = (/** @type {number} */ of, now = Date.now()) => Math.floor(now / 86_400_000) % of;

/** Real files, never links: mutator's overlay copies only the importers it finds as files. @param {string} from @param {string} to @returns {string[]} */
export function copyTree(from, to, rel = '') {
  fs.mkdirSync(path.join(to, rel), { recursive: true });
  return fs.readdirSync(path.join(from, rel), { withFileTypes: true }).flatMap((e) => {
    const next = rel ? `${rel}/${e.name}` : e.name;
    const [src, dst] = [path.join(from, next), path.join(to, next)];
    if (SKIP.has(e.name) || (e.isDirectory() && fs.existsSync(path.join(src, '.git')))) return [];
    if (e.name === 'node_modules' || e.isSymbolicLink()) {
      fs.symlinkSync(e.name === 'node_modules' ? src : fs.readlinkSync(src), dst);
      return [];
    }
    if (e.isDirectory()) return copyTree(from, to, next);
    if (!e.isFile()) return [];
    fs.copyFileSync(src, dst);
    return [next];
  });
}

/**
 * It records its session first: mutator starts each test command apart from its own group.
 * @param {{ suite: 'system' | 'app', scope: string, paths: string[] }} covering @param {{ prefix: string, appDir: string, sessions: string }} where
 */
export function testCommand(covering, { prefix, appDir, sessions }) {
  const record = `echo $$ >> ${quote(sessions)}; `;
  if (covering.suite === 'system') return `${record}exec node --test --test-concurrency=1 --import ./${prefix}lib/test-names.mjs ${covering.paths.map(quote).join(' ')}`;
  const related = covering.scope === 'full' ? ['run'] : ['related', ...covering.paths.map((p) => quote(path.posix.relative(appDir, p))), '--run'];
  return `${record}cd ${quote(appDir)} && exec ./node_modules/.bin/vitest ${related.join(' ')} --maxWorkers=1`;
}

/** A recorded session's group, and on Linux whatever carries the run's mark; resolves to the pids that outlived it. */
async function stopAll({ sessions, token }) {
  const kill = (pid) => {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Gone already.
    }
  };
  const groups = fs.existsSync(sessions) ? fs.readFileSync(sessions, 'utf8').split('\n').map(Number).filter((n) => Number.isInteger(n) && n > 1) : [];
  for (const group of groups) kill(-group);
  fs.rmSync(sessions, { force: true });
  if (!fs.existsSync('/proc/self/environ')) return [];
  const marked = () =>
    fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid) && Number(pid) !== process.pid && readEnv(pid).includes(`${MARK}=${token}`));
  for (let round = 0; round < 50; round += 1) {
    const left = marked();
    if (!left.length) return [];
    left.forEach((pid) => kill(Number(pid)));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return marked();
}

function readEnv(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
  } catch {
    return [];
  }
}

function mutate({ dir, args, env, timeoutMs, stop, sessions }) {
  return new Promise((resolve, reject) => {
    const child = spawn('mutator', args, { cwd: dir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (child.pid) fs.appendFileSync(sessions, `${child.pid}\n`);
    let output = '';
    let timedOut = false;
    const keep = (chunk) => {
      output = (output + chunk.toString('utf8')).slice(-OUTPUT_TAIL);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Gone already.
      }
    }, Math.max(0, timeoutMs));
    child.on('error', (/** @type {NodeJS.ErrnoException} */ error) => {
      clearTimeout(timer);
      reject(new Error(`mutator cannot be started (${error.code ?? error.message})`));
    });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      stop().then((left) => resolve({ code, signal, timedOut, output, left }), reject);
    });
  });
}

const count = (form, key, i) => {
  if (!Number.isInteger(form[key]) || form[key] < 0) throw new Error(`a mutator snapshot's form ${i} has no whole ${key}`);
  return form[key];
};

/** A finished file's own forms and survivors among every snapshot; throws on another shape. @param {string} dir @param {string} file */
export function readSnapshots(dir, file) {
  const base = path.join(dir, '.metrics/mutate');
  const source = fs.readFileSync(path.join(dir, file));
  const totals = { sites: 0, killed: 0, survived: 0, uncovered: 0 };
  const survivors = [];
  const snapshots = fs.existsSync(base) ? fs.readdirSync(base, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.edn')) : [];
  for (const name of snapshots.sort()) {
    const data = /** @type {any} */ (parseEdn(fs.readFileSync(path.join(base, name), 'utf8')));
    if (data === null || typeof data !== 'object' || !Array.isArray(data.forms) || data.outcomes === null || typeof data.outcomes !== 'object' || Array.isArray(data.outcomes)) {
      throw new Error(`the mutator snapshot ${name} is not {:outcomes {...} :forms [...]}`);
    }
    data.forms.forEach((form, i) => {
      if ((form?.file ?? data.source) !== file) return;
      for (const key of Object.keys(totals)) totals[key] += count(form, key, i);
    });
    for (const [key, status] of Object.entries(data.outcomes)) {
      const id = JSON.parse(key);
      if (!Array.isArray(id) || id[0] !== file || status !== 'survived') continue;
      const [, , form, start, , original, mutant] = id;
      if (!Number.isInteger(start) || start < 0 || start > source.length) throw new Error(`the mutator snapshot ${name} places a mutant outside ${file}`);
      const line = source.subarray(0, start).toString('utf8').split('\n').length;
      const change = mutant === '' ? `delete ${original}` : `${original} -> ${mutant}`;
      survivors.push({ line, description: `${change} in ${String(form).replace(/^defn-?\//, '')}` });
    }
  }
  return { totals, survivors };
}

/**
 * The tests' environment: the run's mark, an npm tree's links kept (#744), and none of the stage's own settings, which
 * a lane's test would read as the machine's (#2220).
 * @param {Record<string, string | undefined>} from @param {{ own: boolean, token: string }} options
 * @returns {Record<string, string | undefined>}
 */
export function testEnv(from, { own, token }) {
  const env = {
    ...from,
    [MARK]: token,
    // An npm tree only: a test run through a link stays in the overlay, and so do the scripts it starts (#744).
    ...(own ? { NODE_OPTIONS: [from.NODE_OPTIONS, '--preserve-symlinks', '--preserve-symlinks-main'].filter(Boolean).join(' '), RT_TEST_REAL_TOOLS: from.RT_TEST_REAL_TOOLS || 'pnpm' } : {}),
  };
  // NODE_TEST_CONTEXT: under a test runner's child (this adapter's own tests), a nested `node --test` would report to it and run nothing.
  for (const name of ['NODE_TEST_CONTEXT', 'RT_STATIC_LIMIT_MS', 'RT_STATIC_MISSING']) delete env[name];
  return env;
}

const budgetOf = (/** @type {{ limitMs?: number | null }} */ ctx) => (ctx.limitMs ?? LIMIT_MS) - RESERVE_MS - performance.now();
const defaultWorkers = () => Math.max(1, Math.min(Number(loadSettings().get('vitestWorkers')) || 1, os.availableParallelism()));

/**
 * The files a run mutates and its first words, or why it has none: those changed since the base, or tonight's share of every
 * source file (`whole`, its `night` from 0) whatever changed (#2232), only its `files` where the ledger names them (#2233).
 * @param {string} root @param {{ systemDir: string, appDir: string, changedLines?: string, whole?: Whole | null }} options
 * @returns {{ files: string[], said: string } | { notApplicable: string, notDue?: boolean }}
 */
function chosen(root, { systemDir, appDir, changedLines, whole }) {
  const all = measuredSources(root, { systemDir, appDir });
  if (whole) {
    const named = whole.files ? new Set(whole.files) : null;
    const files = all.filter((f) => nightOf(f, whole.of) === whole.night && (!named || named.has(f)));
    const night = `night ${whole.night + 1} of ${whole.of}`;
    const left = named ? ', those its ledger has left' : '';
    return files.length ? { files, said: `${night}: ${plural(files.length, 'source file')} of ${all.length}${left}` } : { notApplicable: `no source file falls on ${night}${left}` };
  }
  const contextFile = changedLines ?? path.join(root, systemDir, 'ci/changed-lines.json');
  if (!fs.existsSync(contextFile)) return { notApplicable: `no changed lines on this run (${path.relative(root, contextFile)})` };
  const context = JSON.parse(fs.readFileSync(contextFile, 'utf8'));
  if (context.error || !context.base?.commit) return { notApplicable: `the changed lines are not known: ${context.error ?? 'they name no base'}` };
  const since = `${String(context.base.commit).slice(0, 8)} (${context.base.from ?? context.base.ref ?? 'its base'})`;
  const changed = new Set(changedPaths(context));
  const files = all.filter((f) => changed.has(f));
  return files.length ? { files, said: `${plural(files.length, 'source file')} changed since ${since}` } : { notApplicable: `no source file changed since ${since}`, notDue: true };
}

/**
 * The reach map (#1511, the machine's by default) against `root` as mutator copies it, as a car's selection reads it (#1512):
 * what the working tree changed since HEAD, untracked files too, differs since the map as well; `{ none }` saying why there is none.
 * @param {string} root @param {string} [file]
 * @returns {import('../covering-tests.mjs').Reach | { none: string }}
 */
export function reachFor(root, file) {
  try {
    const git = gitIn(root);
    const map = readReach({ file: file ?? path.join(stateDir(), 'test-reach.json'), git });
    if ('none' in map) return map;
    for (const [status, f] of changesSince(git, 'HEAD')) {
      map.differ.push(f);
      if (status === 'A' || status === 'D') map.added.add(f);
    }
    return map;
  } catch (error) {
    return { none: `the map cannot be read: ${error instanceof Error ? error.message : error}` };
  }
}

/** What the map left out over a run: its distinct tests, and the files it narrowed. @param {import('../covering-tests.mjs').Reach | { none: string }} reach */
function reachTally(reach) {
  const skipped = new Set();
  let narrowed = 0;
  return {
    note: (/** @type {import('../covering-tests.mjs').Covering} */ covering) => {
      const left = covering.reach?.skipped ?? [];
      for (const test of left) skipped.add(test);
      if (left.length) narrowed += 1;
    },
    said: (/** @type {number} */ files) => ('none' in reach ? `reach: no map (${reach.none})` : `the reach map of ${reach.commit.slice(0, 8)} skipped ${plural(skipped.size, 'unbounded test')} (for ${narrowed} of ${plural(files, 'file')})`),
  };
}

/**
 * What a file's mutator run came to, or the words of an exit it cannot read: a throw in the stage, a file skipped in the
 * whole-code mode, whose night goes on past it (#2232).
 * @param {{ timedOut: boolean, code: number | null, signal?: string | null, output: string }} out @param {string} file @param {boolean} whole
 */
function outcomeOf(out, file, whole) {
  if (out.timedOut) return 'limit';
  if (out.code === 2 && /Baseline failed/.test(out.output)) return 'baseline';
  if (out.code === 0 || out.code === 3) return 'done';
  const why = `mutator exited ${out.code ?? out.signal} on ${file}: ${out.output.split('\n').find((l) => l.trim())?.trim() ?? 'it printed nothing'}`;
  if (whole) return why;
  throw new Error(why);
}

/** @typedef {{ night: number, of: number, files?: string[] }} Whole */
/** @typedef {{ kind: 'no-test' | 'tool' | 'limit' | 'baseline' | 'exit', reason: string, givenMs?: number }} Pending */

/** A run's counts and each file's end (#2233): completed, or pending with its kind and reason, never read from the totals. @param {string[]} files @param {boolean} whole */
function tallyOf(files, whole) {
  const totals = { files: 0, files_skipped: 0, sites: 0, killed: 0, survived: 0, uncovered: 0 };
  /** @type {{ rule: string, severity: string, file: string, line: number, description: string }[]} */
  const findings = [];
  /** @type {Record<string, { sites: number, killed: number, survived: number, uncovered: number }>} */
  const perFile = {};
  /** @type {string[]} */
  const failed = [];
  /** @type {string[]} */
  const completed = [];
  /** @type {Record<string, Pending>} */
  const pending = {};
  return {
    failed,
    outlived: /** @type {string[]} */ ([]),
    /** @param {string[]} list @param {Pending['kind']} kind @param {string} reason @param {{ givenMs?: number }} [extra] */
    hold(list, kind, reason, extra = {}) {
      for (const file of list) pending[file] = { kind, reason, ...extra };
      totals.files_skipped += list.length;
    },
    /** @param {string} file @param {ReturnType<typeof readSnapshots>} snapshot */
    finish(file, { totals: counts, survivors }) {
      totals.files += 1;
      perFile[file] = counts;
      completed.push(file);
      for (const [key, n] of Object.entries(counts)) totals[key] += n;
      for (const s of survivors) findings.push({ rule: RULE, severity: 'warning', file, line: s.line, description: s.description });
    },
    view: () => ({ inventory: files, completed, pending, perFile, findings }),
    /** Every file finished, and none of them has a mutation site: nothing to measure (#2589). */
    nothing: () => !totals.sites && !totals.files_skipped,
    metrics() {
      const { uncovered, ...counts } = totals;
      // The tool says no mutant unviable, timed out, skipped or failed: 0 of each, a file it left being files_skipped.
      const m = { ...counts, ...(totals.sites ? { uncovered } : {}), caught: totals.killed, unviable: 0, timed_out: 0, skipped: 0, failed: 0, sample: whole ? 'share' : 'changed', complete: !totals.files_skipped, baseline: failed.length && !totals.files ? 'failed' : 'passed' };
      const { score } = scoreOf(m);
      return score === null ? m : { ...m, [SCORE]: score };
    },
  };
}

/**
 * One file's mutator run, its end in the tally; false where the run stops at it: the limit, or (whole) no mutator to start.
 * @param {string} file @param {string[]} rest the files after it @param {import('../covering-tests.mjs').Covering} covering
 * @param {{ dir: string, env: Record<string, string | undefined>, workers: number, prefix: string, appDir: string, session: { sessions: string, token: string }, until: number, whole: boolean, said: string[], t: ReturnType<typeof tallyOf> }} s
 */
async function mutateOne(file, rest, covering, s) {
  const command = testCommand(covering, { prefix: s.prefix, appDir: s.appDir, sessions: s.session.sessions });
  const args = ['--root', s.dir, '--use-existing-coverage', '--max-workers', String(s.workers), '--test-command', command, file];
  const left = s.until - performance.now();
  const started = left > 0 ? mutate({ dir: s.dir, args, env: s.env, timeoutMs: left, stop: () => stopAll(s.session), sessions: s.session.sessions }) : Promise.resolve({ timedOut: true, code: null, output: '', left: [] });
  // Whole: no mutator to start leaves the night's files pending with the reason, never the night thrown away (#2233).
  const out = await started.catch((/** @type {Error} */ error) => {
    if (!s.whole) throw error;
    return { error };
  });
  if ('error' in out) {
    s.t.hold([file, ...rest], 'tool', out.error.message);
    s.said.push(`${out.error.message}: ${plural(rest.length + 1, 'file')} left`);
    return false;
  }
  s.t.outlived.push(...out.left);
  const outcome = outcomeOf(out, file, s.whole);
  if (outcome === 'limit') {
    s.t.hold([file], 'limit', 'stopped by the limit', { givenMs: Math.max(0, Math.round(left)) });
    s.t.hold(rest, 'limit', `not started: the limit was reached at ${file}`);
    s.said.push(`the limit was reached at ${file}: it and ${plural(rest.length, 'file')} after it skipped`);
    return false;
  }
  if (outcome === 'done') s.t.finish(file, readSnapshots(s.dir, file));
  else if (outcome === 'baseline') {
    s.t.failed.push(file);
    s.t.hold([file], 'baseline', 'its tests failed before any mutant');
  } else {
    s.said.push(outcome);
    s.t.hold([file], 'exit', outcome);
  }
  return true;
}

/**
 * A file's covering tests: where the map cleared its last ones, those it had before the map (#2474); where no test reaches
 * it, the whole suite, as any doubt is (#750), never node's own search for tests.
 * @param {string} file @param {(file: string, triggers: string[], mapped?: boolean) => import('../covering-tests.mjs').Covering} choose
 * @param {string[]} triggers @param {boolean} system
 */
function coveringOf(file, choose, triggers, system) {
  const covering = choose(file, triggers);
  if (covering.paths.length || !system) return covering;
  const unmapped = covering.reach?.skipped.length ? choose(file, triggers, false) : covering;
  return unmapped.paths.length ? unmapped : choose(file, [path.posix.basename(file)]);
}

/**
 * The run's answer once its files ended; `said`: its first words, then each file's; `reached`: the reach map's. No reading is
 * due where no changed file has a mutation site (#2589); a night's ledger needs the files it finished, so it always has them.
 * @param {ReturnType<typeof tallyOf>} t @param {{ said: string[], reached: string | null, whole: boolean }} words
 */
function ended(t, { said, reached, whole }) {
  if (!whole && t.nothing()) return { notApplicable: `${said[0]}, with no mutation site`, notDue: true };
  const last = [
    ...(t.failed.length ? [`the tests failed before any mutant in ${t.failed.join(', ')}`] : []),
    ...(t.outlived.length ? [`${t.outlived.length} test process${t.outlived.length === 1 ? '' : 'es'} outlived the stop: ${t.outlived.join(', ')}`] : []),
  ];
  const words = [said[0], ...(reached === null ? [] : [reached]), ...said.slice(1), ...last];
  return { version: null, ...t.view(), metrics: t.metrics(), reason: words.join('; ') };
}

/**
 * @param {{ root: string, tmp: string, lcov: string[], limitMs?: number | null }} ctx
 * @param {{ systemDir?: string, appDir?: string, changedLines?: string, whole?: Whole | null, reach?: import('../covering-tests.mjs').Reach | { none: string }, token?: string, workers?: number, budgetMs?: number, tiers?: { always: string[], triggers: string[] }, progress?: (view: ReturnType<ReturnType<typeof tallyOf>['view']>) => void }} [options]
 */
export async function run(ctx, { systemDir = SYSTEM_DIR, appDir = product().appDir, changedLines, whole, reach, token = randomUUID(), workers = defaultWorkers(), budgetMs = budgetOf(ctx), tiers = testTiers(), progress = () => {} } = {}) {
  const until = performance.now() + budgetMs;
  if (!ctx.lcov.length) throw new Error('no LCOV given: mutator runs only in a coverage build');
  const picked = chosen(ctx.root, { systemDir, appDir, changedLines, whole });
  if ('notApplicable' in picked) return picked;
  const { files } = picked;

  const dir = path.join(ctx.tmp, 'root');
  const tree = copyTree(ctx.root, dir);
  const { covered } = stage({ root: ctx.root, tmp: ctx.tmp, files, lcov: ctx.lcov, appDir });
  const own = systemDir === '.';
  const prefix = own ? '' : `${systemDir}/`;
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null);
  const session = { sessions: path.join(ctx.tmp, GROUPS), token };
  const t = tallyOf(files, Boolean(whole));
  const said = [picked.said];
  if (covered < files.length) said.push(`${files.length - covered} not in the LCOV, their sites uncovered`);
  const suite = own ? 'system' : 'app';
  const map = suite === 'system' ? (reach ?? reachFor(ctx.root)) : null;
  const tally = reachTally(map ?? { none: '' });
  const choose = (file, triggers, mapped = true) => coveringTests({ file, suite, files: tree, read, appDir, prefix, always: tiers.always, triggers, reach: mapped && map && 'tests' in map ? map : undefined });
  const step = { dir, env: testEnv(process.env, { own, token }), workers, prefix, appDir, session, until, whole: Boolean(whole), said, t };
  for (const [i, file] of files.entries()) {
    const covering = coveringOf(file, choose, tiers.triggers, suite === 'system');
    const runnable = covering.paths.length > 0 || suite !== 'system';
    if (runnable) tally.note(covering);
    else {
      t.hold([file], 'no-test', 'no lane test in the tree runs it');
      said.push(`no lane test in the tree to run ${file} with`);
    }
    const goOn = !runnable || (await mutateOne(file, files.slice(i + 1), covering, step));
    progress(t.view());
    if (!goOn) break;
  }
  return ended(t, { said, reached: map ? tally.said(files.length) : null, whole: Boolean(whole) });
}

const USAGE = "node ci/static/mutator.mjs --whole --report <a coverage build's report folder> [--share <nights>] [--night <1 to nights>] [--hours <h>] [--out <file>] [--file <source>]...";

/**
 * Each finished file's line, its survivors under it, the most survivors first.
 * @param {{ perFile?: Record<string, { killed: number, survived: number, uncovered: number }>, findings?: { file: string, line: number, description: string }[] }} result
 */
export function perFileLines({ perFile = {}, findings = [] }) {
  const order = Object.entries(perFile).sort(([a, x], [b, y]) => y.survived - x.survived || a.localeCompare(b));
  return order.flatMap(([file, c]) => [`   ${file}: ${c.survived} survived of ${c.killed + c.survived} run (${c.uncovered} uncovered)`, ...findings.filter((f) => f.file === file).map((f) => `      :${f.line} ${f.description}`)]);
}

/**
 * The whole-code mode (#2232): tonight's share of every source file within `--hours`, under a coverage build's LCOV, or of
 * it the `--file`s alone; the result as JSON in `--out`, and survivors per file printed. `--out` is the night's manifest
 * (#2233): its commit, share and inventory, each file completed or pending with its reason, rewritten after every file
 * and `finished` once the run ended, so a run stopped mid-night still says which files it finished.
 * @param {string[]} argv @param {{ print?: (s: string) => void, now?: number, root?: string, options?: Parameters<typeof run>[1] }} [io]
 */
export async function main(argv, { print = console.log, now = Date.now(), root = ROOT, options = {} } = {}) {
  const { values } = parseArgs({ args: argv, options: { whole: { type: 'boolean' }, report: { type: 'string' }, share: { type: 'string', default: '7' }, night: { type: 'string' }, hours: { type: 'string', default: '8' }, out: { type: 'string' }, file: { type: 'string', multiple: true } } });
  const of = Number(values.share);
  const night = values.night === undefined ? tonight(of, now) : Number(values.night) - 1;
  const hours = Number(values.hours);
  if (!values.whole || !values.report || !(Number.isInteger(of) && of > 0 && Number.isInteger(night) && night >= 0 && night < of && hours > 0)) {
    print(`usage: ${USAGE}`);
    return 64;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mutator-whole-'));
  const token = randomUUID();
  const stop = () => stopAll({ sessions: path.join(tmp, GROUPS), token }).finally(() => process.exit(130));
  process.once('SIGINT', stop).once('SIGTERM', stop);
  const manifest = { commit: headOf(root), share: { night, of } };
  const keep = (/** @type {object} */ view, /** @type {boolean} */ finished) => values.out && writeJson(values.out, { ...manifest, ...view, finished });
  try {
    const whole = { night, of, ...(values.file ? { files: values.file } : {}) };
    const result = await run({ root, tmp, lcov: lcovFiles(path.resolve(values.report)), limitMs: hours * 3_600_000 }, { ...options, whole, token, progress: (view) => keep(view, false) });
    keep({ inventory: [], completed: [], pending: {}, ...result }, true);
    if ('notApplicable' in result) print(`== mutator: not applicable: ${result.notApplicable}`);
    else print([`== mutator: ${result.reason}`, `   ${profileSaid(result.metrics)}, ${result.metrics.files} files finished, ${result.metrics.files_skipped} skipped`, ...perFileLines(result)].join('\n'));
    return 0;
  } finally {
    process.off('SIGINT', stop).off('SIGTERM', stop);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(`mutator: ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    }
  );
}
