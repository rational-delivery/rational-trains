// @ts-check
// The nightly mutation run (#2233): tonight's share of every source file, as the ledger names it, by mutator.mjs's whole-code
// mode; the ledger moves to the next share only once the night's manifest accounts every file of it finished. A product whose
// declaration serves mutation has its own tools asked for the share (#2604), which need no coverage: neither option below.
//   node rational-trains/ci/mutation-nightly.mjs --report <coverage build's report folder> | --no-coverage <why> [--out <file>] [--ledger <file>]
//   exit 0 the share finished, 75 files wait for the limit or for coverage, 1 a file too long for a night or pending for another reason
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { gitIn } from './select-tests.mjs';
import { measuredSources } from './static/crapper.mjs';
import { headOf, main as mutator, nightOf, perFileLines, writeJson } from './static/mutator.mjs';
import { ROOT, SYSTEM_DIR } from './static/ratchet.mjs';
import { folderOf, mutationRun, NOT_RUN as RAN, productAdapters, sourcesOf } from './static/registry.mjs';
import { nightTools, runTool, stopOnSignal } from './static/run.mjs';
import { readJson, stateDir } from '../lib/files.mjs';
import { letGo, tryHold } from '../lib/lock.mjs';
import { loadFacts, product as facts } from '../lib/product.mjs';
import { profileSaid } from '../lib/seams/mutation.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { NOT_RUN } from '../lib/test-executor/port.mjs';

/** @typedef {{ kind: import('./static/mutator.mjs').Pending['kind'] | 'interrupted' | 'coverage' | 'too-long', reason: string, at?: string, givenMs?: number }} Pending */
/** @typedef {{ commit: string | null, at: string, sites: number, killed: number, survived: number, uncovered: number, survivors: { line: number, description: string }[] }} Done */
/** @typedef {{ share: number, night: number, pass: number, done: Record<string, Done>, pending: Record<string, Pending>, tooLong?: Record<string, Pending>, survived?: number, passed?: { pass: number, at: string, files: number, survived: number, tooLong?: string[] } }} Ledger */
/** @typedef {{ tool: string, ask: (paths: string[]) => Promise<Record<string, any>> }} Own  a product's mutation tool, asked for a share (#2604) */
/** @typedef {{ ledger: string, report?: string, noCoverage?: string, out?: string, root: string, share: number, hours: number, sources: string[], own?: Own | null, mutate: (argv: string[]) => Promise<number>, print: (line: string) => void, now?: Date }} Night */

const LEDGER = 'mutation-ledger.json';
const WAITING = new Set(['limit', 'coverage']);
/** The share of the night's hours a stopped file must have been given to be too long for any night (#2474). */
const WHOLE_NIGHT = 0.9;
const USAGE = 'node ci/mutation-nightly.mjs --report <a coverage build\'s report folder> | --no-coverage <why> [--out <file>] [--ledger <file>]';

/** The ledger kept, or a new pass where there is none or its share changed. @param {string} file @param {number} share @param {string[]} said @returns {Ledger} */
function readLedger(file, share, said) {
  const kept = /** @type {Ledger | null} */ (readJson(file));
  if (kept?.share === share) return kept;
  if (kept) said.push(`the share changed from ${kept.share} to ${share} nights: pass ${kept.pass + 1} starts`);
  return { share, night: 0, pass: (kept?.pass ?? 0) + 1, done: {}, pending: {} };
}

/**
 * A manifest's finished files into the ledger, its pending ones with their reasons; false, and nothing taken, for a manifest
 * of another share or, `commit` given, of another commit.
 * @param {Ledger} ledger @param {any} manifest @param {{ assigned: Set<string>, at: string, commit?: string | null }} o
 */
function fold(ledger, manifest, { assigned, at, commit }) {
  if (manifest?.share?.night !== ledger.night || manifest.share.of !== ledger.share) return false;
  if (commit !== undefined && manifest.commit !== commit) return false;
  const findings = /** @type {{ file: string, line: number, description: string }[]} */ (manifest.findings ?? []);
  for (const file of (manifest.completed ?? []).filter((/** @type {string} */ f) => assigned.has(f))) {
    const survivors = findings.filter((f) => f.file === file).map(({ line, description }) => ({ line, description }));
    ledger.done[file] = { commit: manifest.commit, at, ...manifest.perFile[file], survivors };
  }
  for (const [file, p] of Object.entries(manifest.pending ?? {})) if (assigned.has(file)) ledger.pending[file] = { ...p, at };
  return true;
}

/** mutator.mjs over the files left; the words for a file its manifest does not account. @param {Night} o @param {Ledger} ledger @param {string[]} left @param {string} manifest */
async function attempt(o, ledger, left, manifest) {
  const argv = ['--whole', '--report', String(o.report), '--share', String(o.share), '--night', String(ledger.night + 1), '--hours', String(o.hours), '--out', manifest, ...left.flatMap((f) => ['--file', f])];
  try {
    const code = await o.mutate(argv);
    return code === 0 ? 'mutator.mjs ended without it in its manifest' : `mutator.mjs exited ${code}`;
  } catch (error) {
    return `mutator.mjs stopped: ${error instanceof Error ? error.message : error}`;
  }
}

/** Each file neither finished nor pending, pending for `why`. @param {Ledger} ledger @param {string[]} files @param {Pending} why */
function hold(ledger, files, why) {
  for (const file of files) if (!ledger.done[file] && !ledger.pending[file]) ledger.pending[file] = why;
}

/** The files left run, and what the manifest left of them. @param {Night} o @param {Ledger} ledger @param {{ left: string[], assigned: Set<string>, manifest: string, at: string }} night */
async function runLeft(o, ledger, { left, assigned, manifest, at }) {
  let why = await attempt(o, ledger, left, manifest);
  const commit = headOf(o.root);
  if (!fold(ledger, readJson(manifest), { assigned, at, commit })) why = `its manifest is not of ${commit ?? 'this tree'} and this share: ${why}`;
  fs.rmSync(manifest, { force: true });
  hold(ledger, left, { kind: 'interrupted', reason: `not reached: ${why}`, at });
  exclude(ledger, left, o.hours, at);
}

/**
 * The night's first file run to the limit, none finished before it and given about the whole night (a manifest that does not
 * say is read as given it), left out of the pass (#2474): kept, it would hold itself and every file after it each night.
 * @param {Ledger} ledger @param {string[]} left @param {number} hours @param {string} at
 */
function exclude(ledger, left, hours, at) {
  const first = left.find((f) => ledger.done[f] || ledger.pending[f]?.kind === 'limit');
  const p = first ? ledger.pending[first] : undefined;
  if (!first || p?.kind !== 'limit' || (p.givenMs ?? Infinity) < WHOLE_NIGHT * hours * 3_600_000) return;
  ledger.tooLong = { ...ledger.tooLong, [first]: { kind: 'too-long', reason: `${p.reason}, given the night's ${hours} hours with no file finished before it: left out of pass ${ledger.pass}`, at } };
  delete ledger.pending[first];
}

/** The next share; after the last, the pass recorded and a new one begun. @param {Ledger} ledger @param {string} at */
function advance(ledger, at) {
  ledger.night = (ledger.night + 1) % ledger.share;
  ledger.pending = {};
  if (ledger.night) return;
  const records = Object.values(ledger.done);
  ledger.passed = { pass: ledger.pass, at, files: records.length, survived: records.reduce((n, r) => n + (r.survived ?? 0), ledger.survived ?? 0), tooLong: Object.keys(ledger.tooLong ?? {}) };
  ledger.pass += 1;
  ledger.done = {};
  delete ledger.survived;
  ledger.tooLong = {};
}

/** The share's survivors merged over every attempt at it, into `out` and printed. @param {Night} o @param {Ledger} ledger @param {string[]} share @param {string[]} said */
function report(o, ledger, share, said) {
  const finished = share.filter((f) => ledger.done[f]);
  const perFile = Object.fromEntries(finished.map((f) => [f, ledger.done[f]]));
  const findings = finished.flatMap((file) => ledger.done[file].survivors.map((s) => ({ file, ...s })));
  const tooLong = Object.fromEntries(Object.entries(ledger.tooLong ?? {}).filter(([f]) => share.includes(f)));
  const complete = finished.length === share.length;
  const settled = finished.length + Object.keys(tooLong).length === share.length;
  const head = `night ${ledger.night + 1} of ${ledger.share}, pass ${ledger.pass}: ${finished.length} of ${share.length} files finished`;
  if (o.out) writeJson(o.out, { pass: ledger.pass, night: ledger.night + 1, of: ledger.share, complete, perFile, findings, pending: ledger.pending, tooLong });
  const pending = Object.entries(ledger.pending).map(([file, p]) => `   pending ${file}: ${p.reason}`);
  const long = Object.entries(tooLong).map(([file, p]) => `   too long ${file}: ${p.reason}`);
  o.print([`== the mutation run: ${head}${endingOf(complete, settled)}`, ...said.map((s) => `   ${s}`), ...perFileLines({ perFile, findings }), ...long, ...pending].join('\n'));
  return { complete, settled, red: Object.keys(tooLong).length > 0 };
}

/** @param {boolean} complete @param {boolean} settled */
function endingOf(complete, settled) {
  if (complete) return ', the share complete';
  return settled ? ', the share goes on without the files too long for a night' : ', the share waits for the rest';
}

/** What a tool's answer is to a share: the stage keeps its first survivors' places alone, so `unplaced` counts the rest. @param {Record<string, any>} run */
function shareRead(run) {
  const measured = Boolean(run.ok && run.state !== 'failed');
  const complete = Boolean(run.notApplicable || (measured && run.metrics.complete));
  const survivors = (measured && run.rules['mutant-survived']?.places) || [];
  const read = { complete, metrics: run.metrics ?? null, survivors, unplaced: measured ? Math.max(0, run.metrics.survived - survivors.length) : 0, reason: run.reason ?? null };
  return { read, goesOn: complete || measured || run.cause === RAN.timedOut, words: measured ? profileSaid(run.metrics) : run.reason };
}

/**
 * A night of a product's own tool (#2604), asked for the whole share at once: its answer names no file it left, so one that is
 * incomplete or out of time gives no score and waits for the next pass, while a run that broke keeps the share.
 * @param {Night & { own: Own }} o @param {Ledger} ledger @param {string[]} share @param {{ at: string, said: string[] }} words
 */
async function ownNight(o, ledger, share, { at, said }) {
  const { read, goesOn, words } = shareRead(share.length ? await o.own.ask(share) : { notApplicable: true, reason: 'no source file falls on it' });
  const { complete, metrics, survivors, unplaced } = read;
  const night = { pass: ledger.pass, night: ledger.night + 1, of: ledger.share, tool: o.own.tool, commit: headOf(o.root), at, files: share.length, ...read };
  if (o.out) writeJson(o.out, night);
  o.print([`== the mutation run: night ${night.night} of ${night.of}, pass ${night.pass}: ${o.own.tool} over ${share.length} source files: ${words}`, ...said.map((s) => `   ${s}`), ...survivors.map((/** @type {string} */ p) => `   survived ${p}`), ...(unplaced ? [`   survived ${unplaced} more, their places not kept`] : [])].join('\n'));
  if (complete) {
    for (const file of share) ledger.done[file] = /** @type {Done} */ ({ commit: night.commit, at });
    ledger.survived = (ledger.survived ?? 0) + (metrics?.survived ?? 0);
  }
  if (goesOn) advance(ledger, at);
  writeJson(o.ledger, { ...ledger, last: night });
  if (complete) return 0;
  return goesOn ? NOT_RUN.exit : 1;
}

/** One night of the ledger's pass, under its lock: a second launch beside it touches nothing and is not run. @param {Night} o @returns {Promise<number>} */
export async function night(o) {
  const fd = tryHold(`${o.ledger.replace(/\.json$/, '')}.lock`);
  if (fd == null) return (o.print(`== the mutation run: ${NOT_RUN.words}: another launch holds ${o.ledger}`), NOT_RUN.exit);
  try {
    return await held(o);
  } finally {
    letGo(fd);
  }
}

/** @param {Night} o @returns {Promise<number>} */
async function held(o) {
  const at = (o.now ?? new Date()).toISOString();
  /** @type {string[]} */
  const said = [];
  const ledger = readLedger(o.ledger, o.share, said);
  const share = o.sources.filter((f) => nightOf(f, o.share) === ledger.night);
  if (o.own) return ownNight({ ...o, own: o.own }, ledger, share, { at, said });
  const assigned = new Set(share);
  const manifest = `${o.ledger.replace(/\.json$/, '')}.manifest.json`;
  // An attempt stopped before it read its own manifest: the files it finished are kept, saved before the manifest goes.
  if (fold(ledger, readJson(manifest), { assigned, at })) {
    said.push('the files an attempt stopped before its end finished are kept');
    writeJson(o.ledger, ledger);
  }
  fs.rmSync(manifest, { force: true });
  ledger.pending = {};
  const left = share.filter((f) => !ledger.done[f] && !ledger.tooLong?.[f]);
  if (o.noCoverage) hold(ledger, left, { kind: 'coverage', reason: `not run: no coverage: ${o.noCoverage}`, at });
  else if (left.length) await runLeft(o, ledger, { left, assigned, manifest, at });
  const { complete, settled, red } = report(o, ledger, share, said);
  const code = complete ? 0 : exitOf(ledger, red);
  if (settled) advance(ledger, at);
  writeJson(o.ledger, ledger);
  return code;
}

/** An unfinished share's exit: 1 for a file too long for a night (#2474) or pending for another reason. @param {Ledger} ledger @param {boolean} red */
function exitOf(ledger, red) {
  return !red && Object.values(ledger.pending).every((p) => WAITING.has(p.kind)) ? NOT_RUN.exit : 1;
}

/**
 * A product's declared mutation tools (#2604), each as a night asks it, with the source files its declaration names and an
 * equal part of the night's hours. @param {string} root @param {ReturnType<typeof loadSettings>} settings @param {number} hours
 */
function ownOf(root, settings, hours) {
  const adapters = productAdapters({ root, folder: folderOf(settings) });
  const found = nightTools({ root, adapters, fact: loadFacts({ settings }).get });
  if (!found.length) return [];
  const [files, running] = [gitIn(root)(['ls-files', '-z']).split('\0').filter(Boolean), stopOnSignal()];
  const limitMs = Math.round((hours * 3_600_000) / found.length);
  return found.map(({ tool, own }) => {
    const ask = async (/** @type {string[]} */ paths) => {
      const scope = { mode: 'affected', paths };
      return mutationRun(await runTool(tool, { root, limitMs, running, declaration: own.at, source: adapters.source, scope }), scope, 'share');
    };
    return { own: { tool, ask }, sources: sourcesOf(own, files) };
  });
}

/** A file's name with the tool's in it, where several tools write one each. @param {string} file @param {string} tool */
const namedFor = (file, tool) => file.replace(/(\.json)?$/, `-${tool}$1`);

/** @param {string[]} argv @param {{ print?: (line: string) => void, env?: NodeJS.ProcessEnv, root?: string }} [io] */
export async function main(argv, { print = console.log, env = process.env, root = ROOT } = {}) {
  const { values } = parseArgs({ args: argv, options: { report: { type: 'string' }, 'no-coverage': { type: 'string' }, out: { type: 'string' }, ledger: { type: 'string' } } });
  const settings = loadSettings({ env });
  const [share, hours] = [Number(settings.get('mutationShare')), Number(settings.get('mutationHours'))];
  const owns = ownOf(root, settings, hours);
  if (!owns.length && !values.report === !values['no-coverage']) return (print(`usage: ${USAGE}`), 64);
  const ledger = values.ledger ?? path.join(stateDir(), LEDGER);
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  const codes = [];
  for (const { own, sources } of owns) {
    const out = values.out && owns.length > 1 ? namedFor(values.out, own.tool) : values.out;
    codes.push(await night({ ledger: namedFor(ledger, own.tool), out, root, share, hours, sources, own, mutate: async () => 1, print }));
  }
  if (codes.length) return codes.find((c) => c !== 0 && c !== NOT_RUN.exit) ?? Math.max(...codes);
  const sources = measuredSources(root, { systemDir: SYSTEM_DIR, appDir: facts().appDir });
  return night({ ledger, report: values.report, noCoverage: values['no-coverage'], out: values.out, root, share, hours, sources, mutate: (args) => mutator(args, { print, root }), print });
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(`mutation-nightly: ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    }
  );
}
