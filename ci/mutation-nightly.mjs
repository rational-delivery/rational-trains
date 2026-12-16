// @ts-check
// The nightly mutation run (#2233): tonight's share of every source file, as the ledger names it, by mutator.mjs's whole-code
// mode; the ledger moves to the next share only once the night's manifest accounts every file of it finished.
//   node rational-trains/ci/mutation-nightly.mjs --report <coverage build's report folder> | --no-coverage <why> [--out <file>] [--ledger <file>]
//   exit 0 the share finished, 75 files wait for the limit or for coverage, 1 a file too long for a night or pending for another reason
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { measuredSources } from './static/crapper.mjs';
import { headOf, main as mutator, nightOf, perFileLines, writeJson } from './static/mutator.mjs';
import { ROOT, SYSTEM_DIR } from './static/ratchet.mjs';
import { readJson, stateDir } from '../lib/files.mjs';
import { letGo, tryHold } from '../lib/lock.mjs';
import { product } from '../lib/product.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { NOT_RUN } from '../lib/test-executor/port.mjs';

/** @typedef {{ kind: import('./static/mutator.mjs').Pending['kind'] | 'interrupted' | 'coverage' | 'too-long', reason: string, at?: string, givenMs?: number }} Pending */
/** @typedef {{ commit: string | null, at: string, sites: number, killed: number, survived: number, uncovered: number, survivors: { line: number, description: string }[] }} Done */
/** @typedef {{ share: number, night: number, pass: number, done: Record<string, Done>, pending: Record<string, Pending>, tooLong?: Record<string, Pending>, passed?: { pass: number, at: string, files: number, survived: number, tooLong?: string[] } }} Ledger */
/** @typedef {{ ledger: string, report?: string, noCoverage?: string, out?: string, root: string, share: number, hours: number, sources: string[], mutate: (argv: string[]) => Promise<number>, print: (line: string) => void, now?: Date }} Night */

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
  ledger.passed = { pass: ledger.pass, at, files: records.length, survived: records.reduce((n, r) => n + r.survived, 0), tooLong: Object.keys(ledger.tooLong ?? {}) };
  ledger.pass += 1;
  ledger.done = {};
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

/** @param {string[]} argv @param {{ print?: (line: string) => void, env?: NodeJS.ProcessEnv }} [io] */
export async function main(argv, { print = console.log, env = process.env } = {}) {
  const { values } = parseArgs({ args: argv, options: { report: { type: 'string' }, 'no-coverage': { type: 'string' }, out: { type: 'string' }, ledger: { type: 'string' } } });
  if (!values.report === !values['no-coverage']) return (print(`usage: ${USAGE}`), 64);
  const settings = loadSettings({ env });
  const ledger = values.ledger ?? path.join(stateDir(), LEDGER);
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  const sources = measuredSources(ROOT, { systemDir: SYSTEM_DIR, appDir: product().appDir });
  const [share, hours] = [Number(settings.get('mutationShare')), Number(settings.get('mutationHours'))];
  return night({ ledger, report: values.report, noCoverage: values['no-coverage'], out: values.out, root: ROOT, share, hours, sources, mutate: (args) => mutator(args, { print, root: ROOT }), print });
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
