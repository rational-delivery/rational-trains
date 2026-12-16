import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { main, night } from '../mutation-nightly.mjs';
import { nightOf, writeJson } from '../static/mutator.mjs';
import { letGo, tryHold } from '../../lib/lock.mjs';

const SOURCES = Array.from({ length: 12 }, (_, i) => `lib/m${i}.mjs`);
const SHARE = SOURCES.filter((f) => nightOf(f, 2) === 0);
const ARGS = { whole: { type: 'boolean' }, report: { type: 'string' }, share: { type: 'string' }, night: { type: 'string' }, hours: { type: 'string' }, out: { type: 'string' }, file: { type: 'string', multiple: true } };
const dirs = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/**
 * mutator.mjs's whole-code mode as its manifest shows it: each `--file` ends as `plan` says (done, skip, stop for a run killed
 * there, or a pending entry), the manifest rewritten after each.
 * @param {{ plan?: (file: string) => any, commit?: string | null, code?: number }} [o]
 */
function fakeMutator({ plan = () => 'done', commit = null, code = 0 } = {}) {
  /** @type {string[][]} */
  const calls = [];
  const mutate = async (/** @type {string[]} */ argv) => {
    const { values } = parseArgs({ args: argv, options: /** @type {any} */ (ARGS) });
    const files = /** @type {string[]} */ (values.file);
    calls.push(files);
    const m = { commit, share: { night: Number(values.night) - 1, of: Number(values.share) }, inventory: files, completed: [], pending: {}, perFile: {}, findings: [], finished: false };
    for (const file of files) {
      const end = plan(file);
      if (end === 'stop') throw new Error('killed');
      if (end === 'done') {
        m.completed.push(file);
        m.perFile[file] = { sites: 2, killed: 1, survived: 1, uncovered: 0 };
        m.findings.push({ rule: 'mutant-survived', severity: 'warning', file, line: 3, description: `+ -> - in ${path.basename(file)}` });
      } else if (end !== 'skip') m.pending[file] = end;
      writeJson(String(values.out), m);
    }
    writeJson(String(values.out), { ...m, finished: true });
    return code;
  };
  return { calls, mutate };
}

function place() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2233-'));
  dirs.push(dir);
  return { ledger: path.join(dir, 'mutation-ledger.json'), out: path.join(dir, 'mutation.json'), root: dir };
}

/** @param {ReturnType<typeof place>} at @param {ReturnType<typeof fakeMutator>} fake @param {object} [extra] */
async function oneNight(at, fake, extra = {}) {
  const printed = [];
  const code = await night({ ...at, report: '/reports/run', share: 2, hours: 8, sources: SOURCES, mutate: fake.mutate, print: (l) => printed.push(l), ...extra });
  return { code, printed: printed.join('\n'), ledger: JSON.parse(fs.readFileSync(at.ledger, 'utf8')), out: JSON.parse(fs.readFileSync(at.out, 'utf8')) };
}

// protects: [2233-e66f51] a ledger that moves on a night whose share did not finish, or a pass that ends with a file never mutated
test('[2233-e66f51] each completed night advances the ledger by its share, and the pass ends with every file mutated', async () => {
  const at = place();
  const fake = fakeMutator();
  const first = await oneNight(at, fake);
  assert.equal(first.code, 0, first.printed);
  assert.deepEqual(fake.calls, [SHARE], 'the share its ledger names, every file of it');
  assert.deepEqual([first.ledger.night, first.ledger.pass, Object.keys(first.ledger.done)], [1, 1, SHARE]);
  assert.equal(first.out.complete, true);
  assert.deepEqual(first.out.findings.map((f) => f.file), SHARE, "the share's survivors merged, one per file");
  assert.match(first.printed, /^== the mutation run: night 1 of 2, pass 1: \d+ of \d+ files finished, the share complete/);
  const second = await oneNight(at, fake);
  assert.equal(second.code, 0);
  assert.deepEqual(fake.calls.flat().toSorted(), SOURCES.toSorted(), 'every source file once in the pass');
  assert.deepEqual([second.ledger.night, second.ledger.pass, second.ledger.done], [0, 2, {}], 'a new pass begins');
  assert.equal(second.ledger.passed.files, SOURCES.length);
  assert.equal(second.ledger.passed.survived, SOURCES.length);
});

// protects: [2233-79cc59] a night that stopped part way read as done, or its finished files lost, run twice or moved to another night
test('[2233-79cc59] an interrupted night keeps its finished files and retries only the rest of the same share', async () => {
  const at = place();
  const stopped = await oneNight(at, fakeMutator({ plan: (f) => (f === SHARE[1] ? 'stop' : 'done') }));
  assert.equal(stopped.code, 1);
  assert.deepEqual([stopped.ledger.night, Object.keys(stopped.ledger.done)], [0, [SHARE[0]]], 'the share is not complete: its night stays');
  assert.deepEqual(Object.keys(stopped.ledger.pending), SHARE.slice(1));
  assert.match(stopped.ledger.pending[SHARE[1]].reason, /^not reached: mutator\.mjs stopped: killed$/);
  assert.match(stopped.printed, /, the share waits for the rest\n(?:.*\n)*   pending lib\/m\d+\.mjs: not reached: mutator\.mjs stopped: killed/);
  assert.equal(stopped.out.complete, false);
  const fake = fakeMutator();
  const retried = await oneNight(at, fake);
  assert.deepEqual(fake.calls, [SHARE.slice(1)], 'the rest alone, never the finished file again');
  assert.equal(retried.code, 0);
  assert.deepEqual([retried.ledger.night, retried.ledger.pending], [1, {}]);
  assert.deepEqual(Object.keys(retried.out.perFile), SHARE, 'the survivors of both attempts merged');

  const kept = place();
  writeJson(`${kept.ledger.replace(/\.json$/, '')}.manifest.json`, { commit: 'an earlier main', share: { night: 0, of: 2 }, completed: [SHARE[0]], pending: {}, perFile: { [SHARE[0]]: { sites: 1, killed: 1, survived: 0, uncovered: 0 } }, findings: [], finished: false });
  const after = fakeMutator();
  let saved = null;
  const resumed = await oneNight(kept, { ...after, mutate: (argv) => ((saved = JSON.parse(fs.readFileSync(kept.ledger, 'utf8'))), after.mutate(argv)) });
  assert.deepEqual(after.calls, [SHARE.slice(1)], 'a manifest left by a launcher stopped mid-night is kept');
  assert.deepEqual(Object.keys(saved.done), [SHARE[0]], 'and saved before the next attempt starts, so a second stop loses nothing');
  assert.equal(resumed.ledger.done[SHARE[0]].commit, 'an earlier main');
  assert.match(resumed.printed, /the files an attempt stopped before its end finished are kept/);
});

// protects: [2233-79cc59] a failed share's files without their reasons, or a successful exit taken for a finished share
test('[2233-79cc59] a failed or incomplete night says why per file, and its exit tells waiting from failing', async () => {
  const limit = { kind: 'limit', reason: 'not started: the limit was reached at lib/m0.mjs' };
  const waits = await oneNight(place(), fakeMutator({ plan: (f) => (f === SHARE[0] ? 'done' : limit) }));
  assert.deepEqual([waits.code, waits.ledger.night], [75, 0], 'only the limit left files: not run, never red');
  assert.equal(waits.ledger.pending[SHARE[1]].reason, limit.reason);

  const baseline = await oneNight(place(), fakeMutator({ plan: (f) => (f === SHARE[0] ? { kind: 'baseline', reason: 'its tests failed before any mutant' } : 'done') }));
  assert.deepEqual([baseline.code, baseline.ledger.night, baseline.ledger.pending[SHARE[0]].kind], [1, 0, 'baseline']);

  const silent = await oneNight(place(), fakeMutator({ plan: (f) => (f === SHARE[0] ? 'skip' : 'done') }));
  assert.deepEqual([silent.code, silent.ledger.night], [1, 0], 'exit 0 with a file in neither list completes nothing');
  assert.match(silent.ledger.pending[SHARE[0]].reason, /not reached: mutator\.mjs ended without it in its manifest/);

  const other = await oneNight(place(), fakeMutator({ commit: 'f'.repeat(40) }));
  assert.deepEqual([other.code, other.ledger.done], [1, {}], 'a manifest of another commit is none');
  assert.match(other.ledger.pending[SHARE[0]].reason, /its manifest is not of this tree and this share/);

  const fake = fakeMutator();
  const bare = await oneNight(place(), fake, { report: undefined, noCoverage: 'no coverage build of abcdef12 is in /reports' });
  assert.deepEqual([bare.code, fake.calls, bare.ledger.night], [75, [], 0]);
  assert.deepEqual(Object.values(bare.ledger.pending).map((p) => [p.kind, p.reason]), SHARE.map(() => ['coverage', 'not run: no coverage: no coverage build of abcdef12 is in /reports']));

  const at = place();
  writeJson(at.ledger, { share: 3, night: 2, pass: 4, done: { 'lib/m0.mjs': {} }, pending: {} });
  const changed = await oneNight(at, fakeMutator());
  assert.deepEqual([changed.ledger.share, changed.ledger.pass, changed.ledger.night], [2, 5, 1], 'a changed share starts a new pass');
  assert.match(changed.printed, /the share changed from 3 to 2 nights: pass 5 starts/);
  assert.equal(await main([], { print: () => {} }), 64);
});

// protects: [2474-41c9a6] a too-long file on a pass's last night read as a finished pass, or one behind an unfinished file never left out
test('[2474-41c9a6] a file too long for the last night ends the pass red, its name kept; a file before it that did not finish does not shield it', async () => {
  const other = SOURCES.filter((f) => nightOf(f, 2) === 1);
  const done = { commit: null, at: 'then', sites: 1, killed: 1, survived: 0, uncovered: 0, survivors: [] };
  const stopped = { kind: 'limit', reason: 'stopped by the limit', givenMs: 8 * 3_600_000 - 60_000 };
  const at = place();
  writeJson(at.ledger, { share: 2, night: 1, pass: 3, done: Object.fromEntries(other.slice(1).map((f) => [f, done])), pending: {} });
  const last = await oneNight(at, fakeMutator({ plan: () => stopped }));
  assert.deepEqual([last.code, last.ledger.night, last.ledger.pass, last.ledger.tooLong], [1, 0, 4, {}], 'red, and the next pass tries it again');
  assert.deepEqual([last.ledger.passed.files, last.ledger.passed.tooLong], [other.length - 1, [other[0]]]);
  assert.match(last.printed, /, the share goes on without the files too long for a night\n/);

  for (const kind of ['no-test', 'baseline', 'exit']) {
    const shielded = place();
    writeJson(shielded.ledger, { share: 2, night: 1, pass: 1, done: Object.fromEntries(other.slice(2).map((f) => [f, done])), pending: {} });
    const behind = await oneNight(shielded, fakeMutator({ plan: (f) => (f === other[0] ? { kind, reason: `it ended ${kind}` } : stopped) }));
    assert.deepEqual([behind.code, Object.keys(behind.ledger.tooLong), behind.ledger.pending[other[0]].kind], [1, [other[1]], kind], kind);
  }

  const starved = place();
  writeJson(starved.ledger, { share: 2, night: 1, pass: 1, done: Object.fromEntries(other.slice(2).map((f) => [f, done])), pending: {} });
  const late = await oneNight(starved, fakeMutator({ plan: (f) => (f === other[0] ? { kind: 'exit', reason: 'it ended after most of the night' } : { ...stopped, givenMs: 600_000 }) }));
  assert.deepEqual([late.code, late.ledger.tooLong ?? {}, late.ledger.pending[other[1]].kind], [1, {}, 'limit'], 'ten minutes of the night is no proof of a file too long');
});

// protects: [2233-79cc59] two launches over one ledger, the later write rolling the other's finished files back
test('[2233-79cc59] a second launch while a night holds the ledger touches nothing and is not run', async () => {
  const at = place();
  const manifest = `${at.ledger.replace(/\.json$/, '')}.manifest.json`;
  writeJson(manifest, { commit: null, share: { night: 0, of: 2 }, completed: [SHARE[0]], pending: {}, perFile: { [SHARE[0]]: { sites: 1, killed: 1, survived: 0, uncovered: 0 } }, findings: [], finished: false });
  const fd = tryHold(`${at.ledger.replace(/\.json$/, '')}.lock`);
  try {
    const fake = fakeMutator();
    const printed = [];
    const code = await night({ ...at, report: '/reports/run', share: 2, hours: 8, sources: SOURCES, mutate: fake.mutate, print: (l) => printed.push(l) });
    assert.deepEqual([code, fake.calls, fs.existsSync(at.ledger), fs.existsSync(manifest)], [75, [], false, true], 'the running night keeps its manifest');
    assert.match(printed.join('\n'), /not run \(waited too long\): another launch holds /);
  } finally {
    letGo(/** @type {number} */ (fd));
  }
  assert.equal(await night({ ...at, report: '/reports/run', share: 2, hours: 8, sources: SOURCES, mutate: fakeMutator().mutate, print: () => {} }), 0, 'once it is let go, the next launch runs');
});
