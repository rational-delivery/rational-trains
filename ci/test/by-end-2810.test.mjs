// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { summarise, summaryLines } from '../report.mjs';
import { filesLeft, unfinishedOf } from '../unfinished.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const RUN_TESTS = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8');
/** @param {import('node:test').TestContext} t */
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2810-end-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
/** @param {string} open @param {string} close */
const block = (open, close) => {
  const from = RUN_TESTS.indexOf(open);
  const to = RUN_TESTS.indexOf(close, from);
  assert.ok(from >= 0 && to > from, open);
  return RUN_TESTS.slice(from, to + close.length);
};
const BY_END = block('by_end() {', '\n}\n');

/** by_end at `gone` seconds of a clock only the script moves, `timeout` saying its seconds and running the command. @param {import('node:test').TestContext} t @param {number} gone @param {string} code */
function ends(t, gone, code) {
  const src = tmp(t);
  fs.mkdirSync(path.join(src, 'report'));
  const r = spawnSync('bash', ['-c', `set -uo pipefail\nsrc=${JSON.stringify(src)}\ntests_end=2760\nunset SECONDS\nSECONDS=${gone}\ntimeout() { echo "given $3"; shift 3; "$@"; }\n${BY_END}\n${code}`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const file = path.join(src, 'report/stopped.tsv');
  return { said: r.stdout.trim().split('\n'), stopped: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null };
}

// protects: a hook's time handed to its suite again, or a hook of the last second giving each command after it a budget of its own (integration)
test('[2810-fe34ec] a hook and its suite share what is left, and nothing begins once none is', (t) => {
  const shared = ends(t, 100, 'hook() { SECONDS=700; }\nby_end vitest "pretest hook" hook && by_end vitest "main suite" echo ran');
  assert.deepEqual(shared, { said: ['given 2660', 'given 2060', 'ran'], stopped: null });
  const late = ends(t, 2760, 'by_end lane-e2e "product lane e2e" echo ran\necho "exit $?"');
  assert.deepEqual(late, { said: ['exit 124'], stopped: 'lane-e2e\tproduct lane e2e\t2760\tnever\n' });
});

// protects: a survey's suite running past the build's end, or its own shorter limit said to be the build's (integration)
test('[2810-62a087] a survey keeps its own limit where it ends first, else the shared end, and an ordinary failure is no stop', (t) => {
  assert.deepEqual(ends(t, 100, 'by_end vitest "main suite" timeout -k 10 600 bash -c "exit 124"; echo "exit $?"'), { said: ['given 600', 'exit 124'], stopped: null });
  assert.deepEqual(ends(t, 2500, 'by_end vitest "main suite" timeout -k 10 600 bash -c "exit 124"; echo "exit $?"'), { said: ['given 260', 'exit 124'], stopped: 'vitest\tmain suite\t2500\t124\n' });
  assert.deepEqual(ends(t, 100, 'by_end lint "lint check" bash -c "exit 1"; echo "exit $?"'), { said: ['given 2660', 'exit 1'], stopped: null });
});

/** timeout.mjs with the time left to the test: it says its seconds, then stops its command once what the suite said is in out.txt. */
const STAND_IN = `import { spawn } from 'node:child_process';
import fs from 'node:fs';
const [, , seconds, command, ...args] = process.argv.slice(2);
fs.writeFileSync('seconds', seconds);
const child = spawn(command, args, { stdio: 'inherit' });
const poll = setInterval(() => {
  if (!fs.existsSync('out.txt') || !fs.readFileSync('out.txt', 'utf8').endsWith('said this\\n')) return;
  clearInterval(poll);
  child.kill();
}, 10);
child.on('exit', () => clearInterval(poll));
`;

// protects: a process the stopped suite left behind holding its pipe, so no report is written (process)
test('[2810-62a087] the suite\'s tee ends though a process left behind keeps its pipe open', (t) => {
  const dir = tmp(t);
  fs.mkdirSync(path.join(dir, 'lib'));
  fs.writeFileSync(path.join(dir, 'lib/timeout.mjs'), STAND_IN);
  const left = `const { spawn } = require('node:child_process'); const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }); require('node:fs').writeFileSync('pid', String(c.pid)); c.unref(); console.log('the suite said this');`;
  const r = spawnSync('bash', ['-c', `set -uo pipefail\nrt=.\ntests_end=2760\nunset SECONDS\nSECONDS=2700\n${block('  tee() {', '\n  }\n')}\n(node -e "$LEFT"; exit 124) 2>&1 | tee out.txt\necho "exit \${PIPESTATUS[0]}"`], { cwd: dir, encoding: 'utf8', timeout: 120_000, env: { ...process.env, LEFT: left } });
  process.kill(-Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8')), 'SIGKILL');
  assert.equal(r.status, 0, `${r.signal} ${r.stderr}`);
  assert.equal(r.stdout, 'the suite said this\nexit 124\n');
  assert.equal(fs.readFileSync(path.join(dir, 'seconds'), 'utf8'), '80', '20 s past the tests\' end');
});

// protects: a static stage started after a hung listing taking its whole time again, past the build's limit; one on time cut (integration)
test('[2810-fe34ec] a static stage that starts late has only what is left, and is said to be stopped', (t) => {
  const stage = block('static_late=\n', '\nstatic=$!\nfi\n');
  const stageAt = (/** @type {number} */ gone) => ends(t, gone, `static_seconds=1320\nrt=.\ntimeout() { echo "given $3" >&3; return 124; }\ncpu_mark() { :; }\nexec 3>&1\n${stage}\nwait "$static"`);
  assert.deepEqual(stageAt(100), { said: ['given 1320'], stopped: null });
  assert.deepEqual(stageAt(2000), { said: ['given 760'], stopped: 'static\tstatic analysis\t2000\t124\n' });
  assert.deepEqual(stageAt(2765).said, ['given 1']);
});

// protects: the read of Dependabot's alerts, before the run starts again without the token, left out of the seconds gone (integration)
test('[2810-fe34ec] the run started again without the alerts token keeps the seconds gone, its arguments and its one first line', (t) => {
  const dir = tmp(t);
  fs.mkdirSync(path.join(dir, 'static'));
  fs.writeFileSync(path.join(dir, 'static/deps.mjs'), '');
  const head = RUN_TESTS.slice(0, RUN_TESTS.indexOf('\nsrc=$PWD\n')).replace('  mkdir -p report\n', '  mkdir -p report\n  SECONDS=500\n');
  fs.writeFileSync(path.join(dir, 'run-tests.sh'), `${head}\necho "part $part, end $tests_end, token \${RT_GITHUB_ALERTS_TOKEN-none}, carried \${RUN_TESTS_GONE-none}"\necho "$SECONDS"\n`);
  const r = spawnSync('bash', [path.join(dir, 'run-tests.sh'), '--part', '1/2'], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, BUILD_ID: 'b-2810', RT_GITHUB_ALERTS_TOKEN: 'made-up' } });
  const lines = r.stdout.trim().split('\n');
  assert.deepEqual(lines.slice(0, -1), ['== tests started, to end by 2760 s', 'part 1/2, end 2760, token none, carried none'], r.stderr);
  assert.ok(Number(lines.at(-1)) >= 500, lines.at(-1));
});

// protects: a file ended by the stop's own signal read as finished, a torn line losing the rest (unit)
test('[2810-eeacac] filesLeft: a file the stop\'s signal ended had not ended, and what never started is counted from paths and globs', (t) => {
  const root = tmp(t);
  for (const f of ['a', 'b', 'c', 'd']) fs.writeFileSync(path.join(root, `${f}.test.mjs`), '');
  const line = (/** @type {string} */ f, /** @type {object} */ o) => JSON.stringify({ path: `${f}.test.mjs`, ...o });
  const records = [line('a', { started: true }), line('b', { started: true }), line('c', { started: true }), line('a', { passed: true, ended: true }), line('b', { passed: false, ms: 9, counts: null }), '{"path":"c.te'];
  assert.deepEqual(filesLeft(records, ['./*.test.mjs', 'e.test.mjs'], root), { unfinished: ['b.test.mjs', 'c.test.mjs'], notStarted: 2 });
});

/** A run's report folder whose every gate passes, with `stopped` as run-tests.sh leaves it. @param {string} dir @param {string} stopped */
function summaryOf(dir, stopped) {
  const baselineDir = path.join(dir, 'baselines');
  fs.mkdirSync(baselineDir);
  fs.writeFileSync(path.join(dir, 'stopped.tsv'), stopped);
  fs.writeFileSync(path.join(dir, 'unfinished.json'), JSON.stringify(unfinishedOf(dir, { end: 2760, limit: 3000 })));
  const env = { LINT_STATUS: '124', FORMAT_STATUS: 'absent', TYPECHECK_STATUS: '0', REVIEWER_STATUS: 'absent', CI_STATUS: 'absent', VITEST_STATUS: 'none', SUITE_COMMAND: 'none' };
  return summarise(dir, env, { baselineDir, changed: null, release: false, typingContext: null, gates: 'tests' });
}
const stops = (/** @type {Record<string, any>} */ s) => summaryLines(s).filter((l) => l.includes('STOPPED'));

// protects: a stopped check RT_GATES leaves out reading as a pass; a command's own timeout failing a run its gates pass (unit)
test('[2810-fc0913] a check stopped at the end fails the run whatever RT_GATES says; one that ended by its own limit is said as that', (t) => {
  const at = summaryOf(tmp(t), 'lint\tlint check\t2761\t124\n');
  assert.deepEqual([at.verdict, at.failedGates], ['FAILED', ['deadline']]);
  assert.deepEqual(stops(at), ["   STOPPED the lint check at 2760 s, 240 s before the build's limit: it had not ended (lint.txt has its output so far)"]);
  const own = summaryOf(tmp(t), 'lint\tlint check\t60\t124\n');
  assert.deepEqual([own.verdict, own.failedGates], ['PASSED', []]);
  assert.deepEqual(stops(own), ["   STOPPED the lint check at 60 s, exit 124, before the tests' end at 2760 s: it had not ended (lint.txt has its output so far)"]);
});

// protects: a stopped lane's line growing with its files (unit)
test('[2810-eeacac] a stopped lane\'s line names at most 20 files, then a count', (t) => {
  const dir = tmp(t);
  const files = Array.from({ length: 23 }, (_, i) => `t${String(i).padStart(2, '0')}.test.mjs`);
  fs.writeFileSync(path.join(dir, 'ci-files.jsonl'), files.map((f) => JSON.stringify({ path: f, started: true })).join('\n'));
  fs.writeFileSync(path.join(dir, 'ci-given.txt'), [...files, 'u1.test.mjs', 'u2.test.mjs'].join('\n'));
  const [line] = stops(summaryOf(dir, 'ci\tci lane\t2760\t124\n'));
  assert.equal(line, `   STOPPED the ci lane at 2760 s, 240 s before the build's limit: 23 test files had not ended (${files.slice(0, 20).join(', ')}, and 3 more); 2 had not started`);
});
