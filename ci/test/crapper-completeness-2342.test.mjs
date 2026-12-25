import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { run } from '../static/crapper.mjs';
import { functionList } from '../static/functions.mjs';
import { brief, judgeTool, parseBaseline, releaseLowering } from '../static/ratchet.mjs';
import { resultOf, shape } from '../static/run.mjs';

const RULE = 'crap-over-30';
const RUN = '2026-12-24T10-00-00Z_train-0.8.10_aaaaaaa_123abc';
const FN = { name: 'route', namespace: 'lib.calc', file: 'lib/calc.mjs', line: 1, crap: 40 };

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crapper-completeness-2342-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  write('baseline/crapper.json', JSON.stringify({ tool: 'crapper', mode: 'enforce', rules: { [RULE]: 2 } }));
  return { dir, write, baselineDir: [path.join(dir, 'baseline')], reportDir: path.join(dir, 'report') };
}

function recordOf(f, raw) {
  f.write('report/static/crapper.json', JSON.stringify(resultOf('crapper', 'enforce', { ok: true, ...shape(raw) })));
  const judged = judgeTool('crapper', { reportDir: f.reportDir, baselineDir: f.baselineDir, record: {} });
  return JSON.parse(JSON.stringify(brief({ verdict: judged.failed ? 'FAILED' : 'PASSED', tools: [judged], counts: { tools: 1, ok: 1 } })));
}

// protects: the run record losing the measured-file count or mistaking zero hits and duplicate LCOV records for absent files (integration)
test('[2342-9058b1] the coverage record keeps the measured and unnamed file counts from the merged LCOV', async (t) => {
  const f = fixture(t);
  for (const [file, text] of Object.entries({
    'root/lib/calc.mjs': 'export function route() { return 1; }\n',
    'root/lib/zero.mjs': 'export function zero() { return 0; }\n',
    'root/lib/unloaded.mjs': 'export function unloaded() { return 1; }\n',
    'root/lib/empty.mjs': 'export const empty = 1;\n',
    'root/test/ignored.mjs': 'export const ignored = 1;\n',
    'reviewer.lcov': 'SF:lib/calc.mjs\nDA:1,1\nend_of_record\nSF:lib/zero.mjs\nDA:1,0\nend_of_record\n',
    'ci.lcov': 'SF:lib/calc.mjs\nDA:1,2\nend_of_record\nSF:test/ignored.mjs\nDA:1,1\nend_of_record\n',
  })) f.write(file, text);
  const exec = async (_cmd, _args, { cwd }) => {
    fs.mkdirSync(path.join(cwd, '.metrics'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.metrics/crap.edn'), '{:entries [{:name "route" :namespace "lib.calc" :complexity 6 :coverage 0.0 :crap 42.0}]}');
    return { code: 0, signal: null, stdout: '', stderr: '' };
  };
  const out = await run({ root: path.join(f.dir, 'root'), tmp: path.join(f.dir, 'scratch'), lcov: ['reviewer.lcov', 'ci.lcov'].map((file) => path.join(f.dir, file)), exec }, { systemDir: '.', appDir: '.' });
  const record = recordOf(f, out);
  assert.deepEqual([record.tools[0].metrics?.files, record.tools[0].metrics?.files_uncovered], [4, 2]);
});

// protects: coverage counts available in the adapter's JSON but dropped by the summary that the queue reads (integration)
test('[2342-9058b1] brief retains both completeness metrics in the coverage build record', (t) => {
  const f = fixture(t);
  const record = recordOf(f, { findings: [{ rule: RULE, count: 0 }], metrics: { files: 455, files_uncovered: 56 }, functions: [] });
  assert.deepEqual([record.tools[0].metrics?.files, record.tools[0].metrics?.files_uncovered], [455, 56]);
});

for (const uncovered of [0, 2]) {
  // protects: a lowering forgetting the uncovered count of the coverage build that supplied its function list (integration)
  test(`[2342-51a3cd] release lowering pins ${uncovered} uncovered files to the function list and its run`, (t) => {
    const f = fixture(t);
    recordOf(f, { findings: [{ rule: RULE, count: 1 }], metrics: { files: 455, files_uncovered: uncovered }, functions: [FN] });
    const lowered = releaseLowering({ reportDir: f.reportDir, baselineDir: f.baselineDir, run: RUN, write: true, record: {} });
    assert.deepEqual(lowered.invalid, []);
    const base = parseBaseline(fs.readFileSync(path.join(f.baselineDir[0], 'crapper.json'), 'utf8'), 'crapper');
    assert.deepEqual(base.functions, { run: RUN, commit: 'aaaaaaa', uncovered, list: ['lib.calc/route'] });
  });
}

// protects: malformed uncovered counts silently accepted, or a baseline written before the count made unreadable (unit)
test('[2342-51a3cd] the optional baseline uncovered count is a nonnegative whole number', () => {
  const old = { run: RUN, commit: 'aaaaaaa', list: [] };
  assert.deepEqual(functionList(old), old);
  for (const uncovered of [0, 1, 56]) assert.deepEqual(functionList({ ...old, uncovered }), { ...old, uncovered });
  for (const uncovered of [-1, 1.5, '2', null, true, NaN, Infinity]) {
    assert.throws(() => functionList({ ...old, uncovered }), /uncovered|functions/, `uncovered=${String(uncovered)}`);
  }
});
