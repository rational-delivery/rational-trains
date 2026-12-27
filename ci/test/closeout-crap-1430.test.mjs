import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { definedAt, run } from '../static/crapper.mjs';
import { BASELINE_DIRS, ROOT, brief, judgeTool, parseBaseline, update } from '../static/ratchet.mjs';
import { resultOf, shape } from '../static/run.mjs';
import { addedFunctions, addedLine, check, coverageCache, crapGate, crapHeld } from '../../train/queue-crap.mjs';
import { cloudRunCache } from '../../train/queue-skip.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (prefix = 'rt-1430-') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};

const BRANCH = 'train/0.7.35';
const A = 'aaaaaaa1111111111111111111111111111111aa';
const B = 'bbbbbbb2222222222222222222222222222222bb';
const fn = (name, line, crap = 40, namespace = 'lib.calc') => ({ name, namespace, file: 'lib/calc.mjs', line, crap });
const tool = (functions, count = functions?.length ?? 0, baseline = 1) => ({
  tool: 'crapper', mode: 'enforce', state: 'ok', reason: null, failed: count > baseline,
  increases: count > baseline ? [{ rule: 'crap-over-30', count, baseline }] : [], ...(functions ? { functions } : {}),
});
const record = (head, crapper, run = `cov-${head.slice(0, 3)}`) => ({ run, commit: head.slice(0, 7), coverageBuild: true, exit: 0, staticAnalysis: { tools: [crapper] } });
const LIST = { run: '2026-11-19T22-00-00Z_main_c5b23b8_abcdef', commit: 'c5b23b8', list: ['lib.calc/route'] };

function tree(mode, functions = LIST) {
  const root = tmp('rt-1430-tree-');
  const dir = path.join(root, path.relative(ROOT, BASELINE_DIRS.at(-1)));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'crapper.json'), JSON.stringify({ tool: 'crapper', mode, rules: { 'crap-over-30': 1 }, ...(functions ? { functions } : {}) }));
  return root;
}

// protects: a function's line found by its definition, and a name defined twice or nowhere left without one
test('#1430 definedAt finds a declaration, a bound function and a method, and every line of a name defined twice', () => {
  const text = ['export function route(k) {', 'const pick = async (a) => a;', 'class L {', '  static total() {', '  }', '}', 'const $x = y => y;', 'route(1);', 'function twice() {}', 'const twice2 = 1;', 'obj.twice = function () {};'].join('\n');
  assert.deepEqual(definedAt(text, 'route'), [1]);
  assert.deepEqual(definedAt(text, 'pick'), [2]);
  assert.deepEqual(definedAt(text, 'total'), [4]);
  assert.deepEqual(definedAt(text, '$x'), [7]);
  assert.deepEqual(definedAt(text, 'twice'), [9, 11]);
  assert.deepEqual(definedAt(text, 'GET /a'), []);
});

// protects: the adapter keeping each function over 30 whole, its file and line, an ambiguous or unmapped one said so
test('#1430 the adapter returns every function over 30 with its module, file, line and score', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'lib'));
  fs.writeFileSync(path.join(root, 'lib/calc.mjs'), 'export function route(k) {\n  return k;\n}\nexport const twice = () => 1;\nfunction twice() {}\n');
  const lcov = path.join(root, 'lane.lcov');
  fs.writeFileSync(lcov, 'SF:lib/calc.mjs\nDA:1,1\nend_of_record\n');
  const edn = '{:entries [{:name "route", :namespace "lib.calc", :complexity 8, :coverage 0.0, :crap 72.0} {:name "twice", :namespace "lib.calc", :complexity 6, :coverage 0.0, :crap 42.0} {:name "ghost", :namespace "gone", :complexity 7, :coverage 0.0, :crap 56.0} {:name "add", :namespace "lib.calc", :complexity 1, :coverage 100.0, :crap 1.0}]}';
  const exec = async (_cmd, _args, { cwd }) => {
    fs.mkdirSync(path.join(cwd, '.metrics'), { recursive: true });
    fs.writeFileSync(path.join(cwd, '.metrics/crap.edn'), edn);
    return { code: 0, signal: null, stdout: '', stderr: '' };
  };
  const out = await run({ root, tmp: tmp(), lcov: [lcov], exec }, { systemDir: '.', appDir: '.' });
  assert.deepEqual(out.functions, [
    { name: 'route', namespace: 'lib.calc', file: 'lib/calc.mjs', line: 1, crap: 72 },
    { name: 'twice', namespace: 'lib.calc', file: 'lib/calc.mjs', line: null, lines: [4, 5], crap: 42 },
    { name: 'ghost', namespace: 'gone', file: null, line: null, crap: 56 },
  ]);
  assert.equal(out.findings.length, 3);
});

// protects: the function list cut or dropped between the adapter and the coverage build's record (#1430)
test('#1430 the stage, the ratchet and summary.json carry every function, past the 200 a description list keeps', () => {
  const many = Array.from({ length: 250 }, (_, i) => fn(`f${i}`, i + 1));
  const shaped = shape({ findings: many.map(() => ({ rule: 'crap-over-30', file: 'lib/calc.mjs' })), metrics: {}, functions: many });
  assert.equal(shaped.functions.length, 250);
  assert.throws(() => shape({ findings: [], functions: [{ name: 'x' }] }), /function 0 is not/);
  const reportDir = tmp();
  fs.mkdirSync(path.join(reportDir, 'static'));
  fs.writeFileSync(path.join(reportDir, 'static/crapper.json'), JSON.stringify(resultOf('crapper', 'enforce', { ok: true, ...shaped })));
  const root = tree('enforce');
  const baselineDir = [path.join(root, path.relative(ROOT, BASELINE_DIRS.at(-1)))];
  const t = judgeTool('crapper', { reportDir, baselineDir });
  assert.equal(t.functions.length, 250);
  const short = brief({ verdict: 'FAILED', release: false, tools: [t], counts: { tools: 1, ok: 1 } });
  assert.deepEqual(short.tools[0].functions, shaped.functions);
});

// protects: the comparison list pinned to its coverage run and commit, written only by a lowering that raises nothing
test("#1430 a lowering from a run writes the baseline's function list; a count it refuses writes none", () => {
  const write = (count, functions) => {
    const root = tree('enforce', null);
    const baselineDir = [path.join(root, path.relative(ROOT, BASELINE_DIRS.at(-1)))];
    const reportDir = tmp();
    fs.mkdirSync(path.join(reportDir, 'static'));
    const rules = { 'crap-over-30': { count, severity: 'warning', places: [] } };
    fs.writeFileSync(path.join(reportDir, 'static/crapper.json'), JSON.stringify({ tool: 'crapper', mode: 'enforce', status: 'ok', rules, metrics: {}, functions }));
    update({ reportDir, baselineDir, run: '2026-11-21T10-00-00Z_train-0.7.35_aaaaaaa_123abc' });
    return parseBaseline(fs.readFileSync(path.join(baselineDir[0], 'crapper.json'), 'utf8'), 'crapper');
  };
  assert.deepEqual(write(1, [fn('route', 9)]).functions, { run: '2026-11-21T10-00-00Z_train-0.7.35_aaaaaaa_123abc', commit: 'aaaaaaa', list: ['lib.calc/route'] });
  assert.equal(write(2, [fn('route', 9), fn('pricesCli', 3)]).functions, null);
  assert.equal(parseBaseline('{"tool":"crapper","mode":"enforce","rules":{}}', 'crapper').functions, null, 'a count-only baseline reads as no list');
  assert.throws(() => parseBaseline('{"tool":"crapper","mode":"enforce","functions":{"list":[1]}}', 'crapper'), /"functions" is not/);
});

// protects: an incomplete build's uncovered count taken for the baseline's, after which every build that lost the same coverage passes (integration)
test("#2342 no baseline is lowered from an incomplete coverage build; an approved raise alone takes its count", () => {
  const run = '2026-11-21T10-00-00Z_train-0.7.35_aaaaaaa_123abc';
  const from = (uncovered, options) => {
    const root = tree('enforce', { ...LIST, uncovered: 1 });
    const baselineDir = [path.join(root, path.relative(ROOT, BASELINE_DIRS.at(-1)))];
    const reportDir = tmp();
    fs.mkdirSync(path.join(reportDir, 'static'));
    const rules = { 'crap-over-30': { count: 1, severity: 'warning', places: [] } };
    fs.writeFileSync(path.join(reportDir, 'static/crapper.json'), JSON.stringify({ tool: 'crapper', mode: 'enforce', status: 'ok', rules, metrics: { files: 455, files_uncovered: uncovered }, functions: [fn('route', 9)] }));
    const { ok, entries } = update({ reportDir, baselineDir, run, ...options });
    return { ok, said: entries[0].error ?? entries[0].skipped, kept: parseBaseline(fs.readFileSync(path.join(baselineDir[0], 'crapper.json'), 'utf8'), 'crapper').functions };
  };
  const named = from(56, { tools: ['crapper'] });
  assert.deepEqual([named.ok, named.kept], [false, { ...LIST, uncovered: 1 }]);
  assert.match(named.said, /its coverage build is incomplete/);
  assert.deepEqual(from(56, {}).kept, { ...LIST, uncovered: 1 }, 'every tool at once passes over it');
  assert.equal(from(56, { tools: ['crapper'], raise: true }).kept.uncovered, 56);
  assert.equal(from(10, { tools: ['crapper'] }).kept.uncovered, 10);
});

// protects: a missing list read as an empty one, blaming the train for every old high-CRAP function, or a moved line read as new
test('#1430 the new functions: by module and name, a missing list unavailable, an empty one genuine', () => {
  assert.match(addedFunctions(record(A, tool(undefined, 2)), LIST).unavailable, /records no function list: it predates #1430/);
  assert.match(addedFunctions(record(A, tool([fn('route', 1)])), null).unavailable, /baseline records no function list yet/);
  assert.deepEqual(addedFunctions(record(A, tool([fn('route', 1)])), { ...LIST, list: [] }).added, [fn('route', 1)]);
  assert.deepEqual(addedFunctions(record(A, tool([])), LIST).added, []);
  assert.deepEqual(addedFunctions(record(A, tool([fn('route', 90)])), LIST).added, [], 'route only moved');
  assert.deepEqual(addedFunctions(record(A, tool([fn('route', 9), fn('route', 40)])), LIST).added, [fn('route', 40)], 'a second route is new');
  assert.match(addedLine(record(A, tool(undefined, 2)), LIST), /^which functions over 30 are new cannot be said/);
});

const reads = (records) => {
  const files = [];
  return { files, readCache: (file) => (files.push(file), records[file] ?? null) };
};

// protects: #1430's one reading, an excess at 0b failing with the function named and no build taken, the fix then passing at 0b and at the release on 0b's own build
test('#1430 0b fails an end state one over the baseline naming the function, and the release passes on the fixed branch', () => {
  const root = tree('enforce');
  const lines = [];
  const over = reads({ [coverageCache(BRANCH)]: record(A, tool([fn('route', 21), fn('pricesCli', 7)])) });
  assert.equal(check({ branch: BRANCH, commit: A, root, log: (l) => lines.push(l), held: true, readCache: over.readCache }), 1);
  assert.deepEqual(over.files, [coverageCache(BRANCH)]);
  assert.match(lines.join('\n'), /crap-over-30 2 > 1; new over 30 against the baseline's list from run 2026-11-19T22-00-00Z_main_c5b23b8_abcdef \(c5b23b8\): lib\.calc\/pricesCli \(lib\/calc\.mjs:7\) CRAP 40/);
  assert.doesNotMatch(lines.join('\n'), /lib\.calc\/route \(/);
  const fixed = record(A, tool([fn('route', 21)]), 'cov-fixed');
  assert.equal(check({ branch: BRANCH, commit: A, root, log: () => {}, held: true, readCache: reads({ [coverageCache(BRANCH)]: fixed }).readCache }), 0);
  const calls = [];
  const sh = (cmd, args) => (calls.push([cmd, ...args].join(' ')), cmd === 'git' ? `${BRANCH}\n` : '');
  assert.equal(crapGate({ sh, head: A, log: () => {}, readCache: () => fixed, base: LIST }), 'cov-fixed');
  assert.deepEqual(calls, ['git branch --show-current'], "the release reuses 0b's coverage build: one build for both");
});

// protects: the release's own stop naming the function, its gate unchanged
test("#1430 the release's coverage build above the baseline names the new function after the queue's words", () => {
  let built = false;
  const sh = (cmd) => (cmd === 'git' ? `${BRANCH}\n` : ((built = true), ''));
  const after = record(A, tool([fn('route', 21), fn('pricesCli', 7)]), 'cov-2');
  assert.throws(() => crapGate({ sh, head: A, log: () => {}, readCache: () => (built ? after : null), base: LIST }), /crap-over-30 2 > 1: an enforced crapper holds .* \(#883\); new over 30 .*lib\.calc\/pricesCli \(lib\/calc\.mjs:7\)/);
});

// protects: 0b passed once and trusted after a fix car moved the head, or a missing record answered by a build of its own
test('#1430 a head moved after a passing 0b is refused until 0b runs again, and a missing record takes no build', () => {
  const root = tree('enforce');
  const passed = { [coverageCache(BRANCH)]: record(A, tool([fn('route', 21)])) };
  assert.equal(check({ branch: BRANCH, commit: A, root, log: () => {}, held: true, readCache: reads(passed).readCache }), 0);
  const lines = [];
  assert.equal(check({ branch: BRANCH, commit: B, root, log: (l) => lines.push(l), held: true, readCache: reads(passed).readCache }), 1);
  assert.match(lines[0], /run cov-aaa is not a clean coverage build of bbbbbbb2.*coverage-worktree\.sh train\/0\.7\.35 again/);
  const again = { [coverageCache(BRANCH)]: record(B, tool([fn('route', 21), fn('fixCarFn', 3)])) };
  lines.length = 0;
  assert.equal(check({ branch: BRANCH, commit: B, root, log: (l) => lines.push(l), held: true, readCache: reads(again).readCache }), 1);
  assert.match(lines[0], /lib\.calc\/fixCarFn \(lib\/calc\.mjs:3\)/);
  lines.length = 0;
  assert.equal(check({ branch: BRANCH, commit: A, root, log: (l) => lines.push(l), held: true, readCache: () => null }), 1);
  assert.match(lines[0], /no coverage build of the tree being merged is recorded/);
});

// protects: a deployment whose crapper only reports kept from skipping 0b
test('#1430 crapper in report is not held, and 0b reads "not needed" there', () => {
  const root = tree('report');
  assert.equal(crapHeld({ root, gates: null }), false);
  const lines = [];
  assert.equal(check({ branch: BRANCH, commit: A, root, log: (l) => lines.push(l), held: crapHeld({ root, gates: null }), readCache: () => assert.fail('no record is read') }), 3);
  assert.match(lines[0], /not enforced in this tree.*"not needed"/);
});

// protects: [1838-3cb3bd] a fix car refused its own crapper reading because --check took a train branch alone
test("#1838 --check takes a car's branch and reads that branch's own coverage record in a car's words; another branch is refused", () => {
  const CAR = 'fix/1670-crap';
  const home = tmp('rt-1838-home-');
  const env = { ...process.env, HOME: home, XDG_CACHE_HOME: path.join(home, 'cache') };
  delete env.RT_GATES;
  const file = cloudRunCache(CAR, env).replace(/\.json$/, '.coverage.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(record(A, tool([fn('route', 21)]))));
  const cli = (branch, root = tree('enforce', LIST)) => spawnSync(process.execPath, [path.join(here, '../../train/queue-crap.mjs'), '--check', '--branch', branch, '--commit', A], { cwd: root, encoding: 'utf8', env });
  const passed = cli(CAR);
  assert.deepEqual([passed.status, passed.stdout.trim().split('\n').at(-1)], [0, `== crapper passes for ${CAR} at aaaaaaa11111 (run cov-aaa): the train's 0b reads it again on its branch once the car merges`], passed.stderr);
  assert.equal(cli('feat/1838-queue').status, 1, 'another car has no record of its own');
  assert.equal(cli(CAR, tree('report')).status, 3);
  for (const branch of ['main', 'fix/no-car', 'feat/1838', 'train/']) {
    const r = cli(branch);
    assert.deepEqual([r.status, /--branch train\/<version>\|<kind>\/<car>-<slug>/.test(r.stderr)], [64, true], branch);
  }
  const lines = [];
  assert.equal(check({ branch: CAR, commit: B, root: tree('enforce'), log: (l) => lines.push(l), held: true, readCache: reads({ [coverageCache(CAR)]: record(A, tool([fn('route', 21)])) }).readCache }), 1);
  assert.match(lines[0], /^!! crapper on fix\/1670-crap: run cov-aaa is not a clean coverage build of bbbbbbb2.*: a stale or missing record is ci\/cloud-test\.sh --coverage again, from the car's worktree$/);
});

const git = (dir, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

function product() {
  const dir = path.join(tmp(), 'product');
  const rt = path.join(dir, 'rational-trains');
  for (const sub of ['ci', 'lib', 'train']) fs.mkdirSync(path.join(rt, sub), { recursive: true });
  fs.copyFileSync(path.join(here, '../coverage-worktree.sh'), path.join(rt, 'ci/coverage-worktree.sh'));
  fs.writeFileSync(path.join(rt, 'ci/cloud-test.sh'), '#!/usr/bin/env bash\necho build >> "$SEEN"\nexit "${BUILD_EXIT:-0}"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(rt, 'lib/config.mjs'), "process.stdout.write('on\\n');\n");
  fs.writeFileSync(path.join(rt, 'lib/lay.mjs'), '');
  fs.writeFileSync(path.join(rt, 'train/queue-crap.mjs'), "import fs from 'node:fs';\nfs.appendFileSync(process.env.SEEN, `gate ${process.argv.slice(2).join(' ')} in ${process.cwd()}\\n`);\nprocess.exit(Number(process.env.GATE_EXIT ?? 0));\n");
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'one');
  git(dir, 'branch', '-q', 'train/0.1.1');
  return { dir, train: git(dir, 'rev-parse', 'HEAD') };
}

const cover = (dir, ref, env) => {
  const seen = path.join(path.dirname(dir), 'seen.txt');
  fs.rmSync(seen, { force: true });
  const outer = Object.fromEntries(Object.entries(process.env).filter(([name]) => !['RT_RUN_BRANCH', 'RT_FLAG_BASE'].includes(name)));
  const r = spawnSync('bash', ['rational-trains/ci/coverage-worktree.sh', ref], { cwd: dir, encoding: 'utf8', env: { ...outer, SEEN: seen, ...env } });
  return { status: r.status, seen: fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').trim().split('\n') : [] };
};

// protects: 0b's exit decided by crapper's reading of its one build, in the detached tree, and only for a train ref
test("#1430 coverage-worktree.sh runs one build, then the gate in the detached tree, whose reading is a train's exit", () => {
  const { dir, train } = product();
  const r = cover(dir, 'train/0.1.1', { BUILD_EXIT: '0', GATE_EXIT: '1' });
  assert.equal(r.status, 1);
  assert.equal(r.seen.filter((l) => l === 'build').length, 1);
  assert.match(r.seen[1], new RegExp(`^gate --check --branch train/0\\.1\\.1 --commit ${train} in /`));
  assert.ok(!r.seen[1].endsWith(` in ${fs.realpathSync(dir)}`), 'the detached worktree, never the checkout');
  assert.equal(cover(dir, 'train/0.1.1', { BUILD_EXIT: '7', GATE_EXIT: '0' }).status, 0, "crapper's reading decides, not an instrumented timeout");
  assert.equal(cover(dir, 'train/0.1.1', { BUILD_EXIT: '7', GATE_EXIT: '3' }).status, 7, 'not enforced: the build exits as before');
  assert.deepEqual(cover(dir, 'main', { GATE_EXIT: '1' }).seen, ['build'], 'main after the release: no 0b gate');
});

// protects: the close-out templates and the rule letting 0b be skipped where crapper is enforced, or 2b entered on a stale 0b
test('#1430 both templates and trains.md require 0b where crapper is enforced, and its check again before 2b', () => {
  const texts = ['train/setup/templates/train-close-out.md', '.github/ISSUE_TEMPLATE/train-close-out.md'].map((rel) => fs.readFileSync(path.join(here, '../..', rel), 'utf8'));
  assert.equal(texts[0], texts[1]);
  const step = texts[0].slice(texts[0].indexOf('**0b. Coverage'), texts[0].indexOf('**0c.'));
  assert.match(step, /`not needed` only where crapper\s+is not enforced/);
  const release = texts[0].slice(texts[0].indexOf('**2b. '), texts[0].indexOf('**2c. '));
  assert.match(release, /rational-trains\/train\/queue-crap\.mjs --check --branch train\/0\.5\.<x>/);
  const rule = fs.readFileSync(path.join(here, '../../instructions/trains.md'), 'utf8');
  assert.match(rule, /0b, the coverage build[\s\S]*queue-crap\.mjs --check[\s\S]*before 2b/);
});
