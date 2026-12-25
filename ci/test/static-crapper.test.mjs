// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseEdn } from '../static/edn.mjs';
import { AFTER_TESTS, CLASSES, FROM_PATH, RULE, crapEntries, fileOf, measuredSources, mergeLcov, moduleOf, run, sourceOf } from '../static/crapper.mjs';
import { formatBaseline, verdict } from '../static/ratchet.mjs';
import { context, NO_COVERAGE, notApplicable, runStage } from '../static/run.mjs';
import { v8Lcov } from '../v8-lcov.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, 'fixtures/static/crapper');
const LANES = ['system-ci.lcov', 'system-reviewer.lcov'].map((f) => path.join(FIXTURE, f));
const made = [];
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

const repo = () => {
  const dir = scratch('rt-743-repo-');
  fs.cpSync(path.join(FIXTURE, 'repo'), dir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules/dep'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules/dep/index.js'), 'export const dep = (a) => a ?? 1;\n');
  fs.mkdirSync(path.join(dir, '.claude/worktrees/x/lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/worktrees/x/lib/calc.mjs'), 'export const copy = 1;\n');
  return dir;
};
const installed = String(process.env.PATH ?? '').split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, 'crapper')));
const left = (dir) => ['.metrics', 'target'].filter((d) => fs.existsSync(path.join(dir, d)));

/** A stand-in crapper on the PATH: it writes the canned EDN and logs its arguments and the LCOV it found. */
function standIn(edn = path.join(FIXTURE, 'crap.edn')) {
  const bin = scratch('rt-743-bin-');
  const log = path.join(bin, 'log.json');
  const script = [
    '#!/usr/bin/env node',
    "const fs = require('node:fs'); const path = require('node:path');",
    "const args = process.argv.slice(2); const root = args[args.indexOf('--root') + 1];",
    "const lcov = fs.readFileSync(path.join(root, 'target/coverage/lcov.info'), 'utf8');",
    `fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args, lcov, cwd: process.cwd() }));`,
    "fs.mkdirSync(path.join(root, '.metrics'), { recursive: true });",
    `fs.copyFileSync(${JSON.stringify(edn)}, path.join(root, '.metrics/crap.edn'));`,
  ].join('\n');
  fs.writeFileSync(path.join(bin, 'crapper'), `${script}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'package.json'), '{"type":"commonjs"}\n');
  return { bin, log: () => JSON.parse(fs.readFileSync(log, 'utf8')) };
}

async function withPath(dir, fn) {
  const was = process.env.PATH;
  process.env.PATH = dir === null ? scratch('rt-743-empty-') : `${dir}${path.delimiter}${was}`;
  try {
    return await fn();
  } finally {
    process.env.PATH = was;
  }
}

// protects: crapper's EDN read as numbers, never a shape the adapter does not know taken for no functions
test('#743 the EDN reader: the snapshot shape, keywords as names, and a throw on anything else', () => {
  const edn = '{:entries [\n  {:name "GET /a\\"b", :namespace "lib.settings", :complexity 3, :coverage 75.0, :crap 3.1}\n]}\n';
  assert.deepEqual(JSON.parse(JSON.stringify(parseEdn(edn))), { entries: [{ name: 'GET /a"b', namespace: 'lib.settings', complexity: 3, coverage: 75, crap: 3.1 }] });
  assert.deepEqual(JSON.parse(JSON.stringify(parseEdn('{:k :killed, "s\\u00e9" [nil true false -2 1.5e3]}'))), { k: 'killed', 'sé': [null, true, false, -2, 1500] });
  assert.equal(Object.getPrototypeOf(parseEdn('{:__proto__ 1}')), null);
  for (const bad of ['(1 2)', '#{1}', '#inst "2026"', 'sym', '{:a 1', '{:a 1 :a 2}', '{1 2}', '[1] 2', '"open', '"\\x"', '; c\n1', '']) {
    assert.throws(() => parseEdn(bad), /not the EDN this reads/, bad);
  }
  assert.throws(() => crapEntries('{:entries [{:name "f", :namespace "m", :complexity 1, :coverage nil, :crap nil}]}'), /has no coverage/);
  assert.throws(() => crapEntries('{:entries [{:name "f", :namespace "m", :complexity 1, :coverage 1.0}]}'), /entry 0 is not/);
  assert.throws(() => crapEntries('{:entries [] :more 1}'), /not \{:entries/);
});

// protects: a test, a declaration file, a dependency or a worktree inside the checkout measured as the code
test('#743 the measured sources: the system its own scope, a product the coverage build’s', () => {
  const dir = repo();
  assert.deepEqual(measuredSources(dir, { systemDir: '.', appDir: '.' }), ['lib/calc.mjs', 'lib/shapes.mjs']);
  const app = scratch('rt-743-app-');
  for (const f of ['app/src/a.js', 'app/src/ui/B.tsx', 'app/src/test/c.js', 'app/src/d.test.js', 'app/src/e.generated.js', 'app/src/f.d.ts', 'app/functions/g.ts', 'app/scripts/h.js', 'rational-trains/lib/i.mjs']) {
    fs.mkdirSync(path.dirname(path.join(app, f)), { recursive: true });
    fs.writeFileSync(path.join(app, f), '');
  }
  assert.deepEqual(measuredSources(app, { systemDir: 'rational-trains', appDir: 'app' }), ['app/functions/g.ts', 'app/src/a.js', 'app/src/ui/B.tsx']);
});

// protects: one lane's record replacing another's, or one branch counted twice, in the coverage crapper reads
test('#743 the lanes merged: a function covered half by each lane reads covered whole, each branch once', () => {
  const measured = new Set(['lib/calc.mjs', 'app/src/a.js']);
  assert.equal(sourceOf('lib/calc.mjs', measured), 'lib/calc.mjs');
  assert.equal(sourceOf('./lib/calc.mjs', measured), 'lib/calc.mjs');
  assert.equal(sourceOf('/workspace/src/lib/calc.mjs', measured), 'lib/calc.mjs');
  assert.equal(sourceOf('../../tmp/x/lib/calc.mjs', measured), 'lib/calc.mjs');
  assert.equal(sourceOf('src/a.js', measured, 'app'), 'app/src/a.js', "Vitest's paths are the app's");
  assert.equal(sourceOf('node_modules/x/lib/calc.mjs', measured), null);
  assert.equal(sourceOf('lib/other.mjs', measured), null);

  const texts = LANES.map((f) => fs.readFileSync(f, 'utf8'));
  const merged = mergeLcov(texts, measured);
  assert.equal(merged.files, 1);
  const lines = merged.text.split('\n');
  assert.equal(lines[0], 'SF:lib/calc.mjs');
  assert.deepEqual(lines.filter((l) => l.startsWith('BRDA:6,')), ['BRDA:6,54:118,101:117,1', 'BRDA:6,54:118,88:101,2'], "pick's two blocks, one from each lane");
  const grade = lines.filter((l) => /^BRDA:1[1-7],/.test(l));
  assert.deepEqual([grade.length, grade.filter((l) => l.endsWith(',0')).length], [13, 0], 'every block of grade taken by one lane or the other');
  assert.ok(grade.includes('BRDA:14,127:344,250:343,4'), 'a block the ci lane listed untaken, counted where the reviewer lane ran the function around it');
  assert.ok(lines.includes('DA:7,1') && lines.includes('DA:11,8') && lines.includes('DA:23,0'));
  assert.equal(mergeLcov([...texts].reverse(), measured).text, merged.text, '#981: the lanes in either order');
  assert.deepEqual(mergeLcov(['SF:a.mjs\nBRDA:3,0,0,-\nend_of_record\n', 'SF:a.mjs\nBRDA:3,0,0,2\nBRDA:3,0,1,-\nend_of_record\n'], new Set(['a.mjs'])).text, 'SF:a.mjs\nBRDA:3,0,0,2\nBRDA:3,0,1,-\nend_of_record\n', 'any other branch by its id');
  assert.throws(() => mergeLcov(['SF:a.mjs\nDA:x,1\n'], new Set(['a.mjs'])), /an LCOV line this cannot read/);
});

/** Each body run in its own process over the fixture with NODE_V8_COVERAGE; `folder` lays the runs out as one lane. */
function processes(dir, calls) {
  const raw = calls.map((body, i) => {
    const driver = path.join(dir, `test/p${i}.mjs`);
    fs.mkdirSync(path.dirname(driver), { recursive: true });
    fs.writeFileSync(driver, `import { pick, grade } from '../lib/calc.mjs';\nimport { dep } from '../node_modules/dep/index.js';\n${body}\n`);
    const out = scratch('rt-981-raw-');
    const r = spawnSync(process.execPath, [driver], { cwd: dir, env: { ...process.env, NODE_V8_COVERAGE: out } });
    assert.equal(r.status, 0, String(r.stderr));
    return path.join(out, fs.readdirSync(out)[0]);
  });
  return (order) => {
    const at = scratch('rt-981-v8-');
    order.forEach((p, k) => fs.copyFileSync(raw[p], path.join(at, `coverage-${k}-0-0.json`)));
    return at;
  };
}

// protects: one coverage build of one tree read the same whatever order its test processes ended in (#981)
test('#981 every process’s raw coverage to one LCOV: no order changes it, a lane apart reads as one lane', () => {
  const dir = repo();
  const folder = processes(dir, ['pick(true); for (const n of [95, 85]) grade(n);', 'pick(false); grade(55);', 'for (const n of [75, 25]) grade(n); dep();']);
  const orders = [[0, 1, 2], [2, 1, 0], [1, 2, 0]];
  const [first, ...rest] = orders.map((o) => v8Lcov(folder(o), dir));
  for (const other of rest) assert.equal(other, first);
  assert.match(first, /^TN:\nSF:lib\/calc\.mjs\n/);
  assert.doesNotMatch(first, /node_modules|test\/p\d/, 'a dependency and the tests left out');
  const measured = new Set(['lib/calc.mjs']);
  assert.equal(mergeLcov([v8Lcov(folder([0, 1]), dir), v8Lcov(folder([2]), dir)], measured).text, mergeLcov([first], measured).text);
  fs.rmSync(path.join(dir, 'lib/calc.mjs'));
  assert.equal(v8Lcov(folder([0]), dir), 'TN:\n', 'a file gone since the run, left out as Node leaves it');
});

// protects: the same runs read the same coverage whether they shared a lane, where V8's ranges cross (#1083)
test('#1083 ranges that cross: one lane reads as the processes apart, a line counted only where it ran', () => {
  const dir = repo();
  const folder = processes(dir, ['for (const n of [95, 85]) grade(n);', 'for (const n of [85, 75]) grade(n);']);
  const one = v8Lcov(folder([0, 1]), dir);
  assert.match(one, /\nBRDA:\d+,127:344,161:198,\d+\n(?:.*\n)*BRDA:\d+,127:344,187:224,/, 'V8 coalesced each run’s blocks into two ranges that cross');
  assert.ok(['DA:11,4', 'DA:12,3', 'DA:13,1', 'DA:14,0'].every((l) => one.split('\n').includes(l)), 'line 13 only by grade(75)');
  const measured = new Set(['lib/calc.mjs']);
  const lanes = [v8Lcov(folder([0]), dir), v8Lcov(folder([1]), dir)];
  const merged = mergeLcov([one], measured).text;
  assert.equal(mergeLcov(lanes, measured).text, merged);
  assert.equal(mergeLcov([...lanes].reverse(), measured).text, merged);
  const grade = merged.split('\n').filter((l) => l.includes(',127:344,'));
  assert.ok(grade.includes('BRDA:12,127:344,187:198,2') && grade.includes('BRDA:12,127:344,198:224,1'), "the overlaps: return 'B' twice, return 'C' once");
});

// protects: a block a lane listed whole, that another lane lists in parts, counted as the lane that listed it ran it
test('#1083 a block tiled by its parts in another lane keeps its own count', () => {
  const a = 'SF:a.mjs\nBRDA:1,0:100,0:100,5\nBRDA:2,0:100,10:60,3\nend_of_record\n';
  const b = 'SF:a.mjs\nBRDA:1,0:100,0:100,4\nBRDA:2,0:100,10:30,0\nBRDA:2,0:100,30:60,2\nend_of_record\n';
  const merged = mergeLcov([a, b], new Set(['a.mjs'])).text;
  assert.deepEqual(merged.split('\n').filter((l) => l.startsWith('BRDA')), ['BRDA:1,0:100,0:100,9', 'BRDA:2,0:100,10:30,3', 'BRDA:2,0:100,10:60,7', 'BRDA:2,0:100,30:60,5']);
});

test('#743 a namespace back to its file: module, module.Class, and none when no one file is it', () => {
  assert.deepEqual(['lib/settings.mjs', 'apps/web/src/ui/Card.tsx', 'src/index.ts', 'functions/send.ts', 'lib/a.config.mjs'].map(moduleOf), ['lib.settings', 'ui.Card', 'index', 'functions.send', 'lib.a.config']);
  const modules = new Map([['lib.calc', ['lib/calc.mjs']], ['lib.a.config', ['lib/a.config.mjs']], ['twice', ['a/src/twice.js', 'b/src/twice.js']]]);
  assert.equal(fileOf('lib.calc', modules), 'lib/calc.mjs');
  assert.equal(fileOf('lib.calc.Ledger.Inner', modules), 'lib/calc.mjs');
  assert.equal(fileOf('lib.a.config', modules), 'lib/a.config.mjs');
  assert.equal(fileOf('twice', modules), null);
  assert.equal(fileOf('gone.module', modules), null);
});

// protects: the findings and metrics read off crapper's snapshot, and crapper never left to run the suite itself
test('#743 the adapter: crap-over-30 findings and the six metrics, the tree left clean', async () => {
  const dir = repo();
  const { bin, log } = standIn();
  const tmp = scratch('rt-743-tmp-');
  const ctx = context({ tool: 'crapper', root: dir, tmp, lcov: LANES });
  const result = await withPath(bin, () => run(ctx, { systemDir: '.', appDir: '.' }));
  assert.deepEqual(result.findings, [
    { rule: RULE, severity: 'warning', file: 'lib/calc.mjs' },
    { rule: RULE, severity: 'warning' },
  ]);
  assert.deepEqual(result.metrics, { functions: 5, crap_over_10: 3, crap_over_30: 2, crap_max: 72, files: 2, files_uncovered: 1 });
  assert.equal(result.reason, '1 function counted with no file: no one measured file is its module');
  const seen = log();
  assert.deepEqual(seen.args, ['--use-existing-coverage', '--root', path.join(tmp, 'root'), 'lib/calc.mjs', 'lib/shapes.mjs']);
  assert.equal(seen.cwd, fs.realpathSync(path.join(tmp, 'root')));
  assert.match(seen.lcov, /^SF:lib\/calc\.mjs\n/);
  assert.deepEqual(left(dir), [], 'no .metrics/ or target/ in the tree');
  assert.equal(fs.lstatSync(path.join(tmp, 'root/lib/calc.mjs')).isFile(), true, 'a real copy, never a link to the tree');
  assert.deepEqual([AFTER_TESTS.length > 0, FROM_PATH], [true, ['crapper']]);

  await assert.rejects(run({ ...ctx, lcov: [] }), /no LCOV given/);
  await assert.rejects(withPath(bin, () => run({ ...ctx, tmp: scratch('rt-743-tmp-'), lcov: [path.join(FIXTURE, 'crap.edn')] }, { systemDir: '.', appDir: '.' })), /the LCOV names none of the 2 measured files/);
  await assert.rejects(run({ ...ctx, root: scratch('rt-743-bare-') }, { systemDir: '.', appDir: '.' }), /no source file in the measured scope/);
});

// protects: a class's policy that never reaches crapper, its figure named as the metric no baseline holds; a clean run read as no reading (#2603)
test('#2603 its classes name the rule it is held by, which a run with no function above the bar gives at 0', async () => {
  assert.deepEqual(CLASSES.map((c) => [c.class, c.metric]), [['coverage', RULE], ['complexity', RULE]]);
  const edn = path.join(scratch('rt-2603-edn-'), 'crap.edn');
  fs.writeFileSync(edn, '{:entries []}');
  const { bin } = standIn(edn);
  const result = await withPath(bin, () => run(context({ tool: 'crapper', root: repo(), tmp: scratch('rt-2603-tmp-'), lcov: LANES }), { systemDir: '.', appDir: '.' }));
  assert.deepEqual([result.findings, result.metrics.crap_over_30], [[{ rule: RULE, count: 0 }], 0]);
});

// protects: crapper read as any tool of the stage: not applicable with no coverage, did not run when it is missing
test('#743 through the stage: no LCOV is not applicable, a missing crapper did not run, the stand-in ok', async () => {
  const dir = repo();
  const baselineDir = scratch('rt-743-baseline-');
  fs.writeFileSync(path.join(baselineDir, 'crapper.json'), JSON.stringify({ tool: 'crapper', mode: 'report', rules: {} }));
  const reportDir = scratch('rt-743-report-');
  const stage = (lcov) => runStage({ root: dir, staticDir: path.join(systemRoot(), 'ci/static'), baselineDir, reportDir, appDir: '.', changed: null, afterTests: true, lcov, log: () => {} });

  const [none] = await stage([]);
  assert.deepEqual([none.tool, none.status, none.reason], ['crapper', 'not applicable', NO_COVERAGE]);
  const [missing] = await withPath(null, () => stage(LANES));
  assert.deepEqual([missing.status, missing.reason], ['did not run', 'not installed on this machine: crapper'], '#745: the stage looks before it starts it');
  const { bin } = standIn();
  const [ran] = await withPath(bin, () => stage(LANES));
  assert.deepEqual([ran.status, ran.total, ran.rules[RULE].count, ran.rules[RULE].places, ran.metrics.functions], ['ok', 2, 2, ['lib/calc.mjs'], 5]);
  assert.deepEqual(left(dir), []);
});

// protects: an enforced CRAP gate gone quiet where the JavaScript has no package.json
test('[2649-3be50d] a repository with measured sources, an LCOV and no manifest keeps its readings, its findings and its enforced check', async () => {
  const dir = repo();
  assert.ok(!fs.existsSync(path.join(dir, 'package.json')));
  const baselineDir = scratch('rt-2649-baseline-');
  fs.writeFileSync(path.join(baselineDir, 'crapper.json'), formatBaseline({ tool: 'crapper', mode: 'enforce', rules: { [RULE]: 1 }, reportOnly: {} }));
  const reportDir = scratch('rt-2649-report-');
  const [ran] = await withPath(standIn().bin, () => runStage({ root: dir, baselineDir, reportDir, appDir: '.', changed: null, afterTests: true, lcov: LANES, log: () => {} }));
  assert.deepEqual([ran.status, ran.rules[RULE].count, ran.metrics.functions], ['ok', 2, 5]);
  const judged = verdict({ reportDir, baselineDir, gates: null });
  assert.deepEqual([judged.verdict, judged.tools[0].increases.map((r) => [r.rule, r.count])], ['FAILED', [[RULE, 2]]]);
});

// protects: a tool that waits for ever on a repository of another language, or a branch that switches its gate off by deleting what it reads
test('[2649-3be50d] crapper and mutator apply by a manifest or a measured source, and what the branch removed is never "not applicable"', async () => {
  const tree = (...files) => {
    const root = scratch('rt-2649-tree-');
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), '{}');
    }
    return root;
  };
  for (const tool of ['crapper', 'mutator']) {
    const asked = (root, more = {}) => notApplicable(tool, { root, appDir: 'app', systemDir: 'rational-trains', ...more });
    const python = tree('app/auth.py', 'pyproject.toml', 'tools/build.js', 'app/src/a.test.js');
    const none = 'the repository has no package.json or app/package.json, and no JavaScript or TypeScript source to measure in app';
    assert.equal(await asked(python), none, tool);
    assert.equal(await asked(python, { removed: ['app/auth.py', 'tools/gone.js', 'app/src/gone.test.js'] }), none, 'none of these was measured');
    for (const has of ['package.json', 'app/package.json', 'app/src/ui/B.tsx']) {
      assert.equal(await asked(tree(has)), null, has);
      await assert.rejects(asked(python, { removed: [has, 'README.md'] }), { message: `this branch removed ${has}, which ${tool} cannot run without` });
    }
    assert.equal(await asked(tree('lib/a.mjs'), { appDir: '.', systemDir: '.' }), null, "the system's own scope");
  }
});

// protects: the real tool's reading of the merged LCOV: a function each lane covered half of scores as covered whole
test('#743 the pinned crapper itself over the fixture', { skip: !installed && 'crapper is not installed here (the runner image has it)' }, async () => {
  const dir = repo();
  const result = await run(context({ tool: 'crapper', root: dir, tmp: scratch('rt-743-real-'), lcov: LANES }), { systemDir: '.', appDir: '.' });
  assert.deepEqual(result.findings, [{ rule: RULE, severity: 'warning', file: 'lib/calc.mjs' }]);
  assert.deepEqual([result.metrics.functions, result.metrics.crap_over_10, result.metrics.crap_over_30], [6, 2, 1], 'grade, covered half by each lane, is not above 10');
  assert.ok(result.metrics.crap_max > 30);
  assert.equal(result.reason, undefined);
  assert.deepEqual(left(dir), []);
});
