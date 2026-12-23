// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { NAMES_ENV } from '../../lib/test-names.mjs';
import { PRODUCT_FILE } from '../../lib/settings.mjs';
import { baselineDirs, EMPTY_OLD_PLACE, formatBaseline, NO_BASELINES, OLD_BASELINE_DIR, raisesOf, SYSTEM_BASELINE_DIR } from '../static/ratchet.mjs';
import { copySystem } from './fixtures/product.mjs';

const RATCHET = fileURLToPath(new URL('../static/ratchet.mjs', import.meta.url));
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

const baseline = (dir, tool, rules, mode = 'enforce') => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${tool}.json`), formatBaseline({ tool, mode, note: null, rules, reportOnly: {} }));
};
const found = (reportDir, tool, rules) => {
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  fs.writeFileSync(path.join(reportDir, 'static', `${tool}.json`), JSON.stringify({ tool, status: 'ok', seconds: 1, rules: Object.fromEntries(Object.entries(rules).map(([rule, count]) => [rule, { count, places: [] }])) }));
};

/** A product holding the system at rational-trains/ with no rational-trains.copy: an archive install, laid by hand. */
function archive(conf) {
  const dir = tmp('rt-878-archive-');
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/package.json'), JSON.stringify({ name: 'site' }));
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), `RT_APP_DIR=app\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_TEST_COMMAND=none\n${conf}`);
  return dir;
}

const PROBE = `const q = await import('./rational-trains/ci/static/ratchet.mjs');
const rel = (d) => d && d.slice(process.cwd().length + 1);
const v = q.verdict({ reportDir: process.argv[2] });
console.log(JSON.stringify({ dir: rel(q.BASELINE_DIR), dirs: q.BASELINE_DIRS.map(rel), tools: q.listTools(), note: q.PRODUCT_NOTE, verdict: v.verdict, rows: v.tools.map((t) => [t.tool, t.state, t.held?.baseline ?? null]) }));`;

function probe(dir, env = {}) {
  const reportDir = path.join(dir, 'report');
  found(reportDir, 'osv', { high: 1 });
  found(reportDir, 'eslint', { complexity: 2 });
  fs.writeFileSync(path.join(dir, 'probe.mjs'), PROBE);
  const r = spawnSync(process.execPath, ['probe.mjs', reportDir], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...NAMES_ENV, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

// protects: an archive install never loads the factory's counts, and a tool named in both never conflicts
test('#878 an archive install with its own folder, or none, reads no factory baseline', () => {
  const own = archive('RT_STATIC_BASELINES=.rational/baseline\n');
  baseline(path.join(own, '.rational/baseline'), 'osv', { high: 1 });
  assert.deepEqual(probe(own), { dir: '.rational/baseline', dirs: ['.rational/baseline'], tools: ['osv'], note: null, verdict: 'PASSED', rows: [['osv', 'ok', 1]] });
  assert.deepEqual(probe(archive('RT_STATIC_BASELINES=none\n')), { dir: null, dirs: [], tools: [], note: NO_BASELINES, verdict: 'NOT MEASURED', rows: [] });
});

// protects: an unset or switched-off reader keeps the counts its old place holds, and an emptied one says so rather than fail
test('#878 the old place: its own files are read as before, and an empty one says no baselines', () => {
  const kept = archive('');
  baseline(path.join(kept, 'rational-trains/ci/static/baseline'), 'eslint', { complexity: 2 });
  const read = { dir: 'rational-trains/ci/static/baseline', dirs: ['rational-trains/ci/static/baseline'], tools: ['eslint'], note: null, verdict: 'PASSED', rows: [['eslint', 'ok', 2]] };
  assert.deepEqual(probe(kept), read, 'unset');
  assert.deepEqual(probe(kept, { RT_PRODUCT_FACTS: 'off' }), read, 'RT_PRODUCT_FACTS=off');

  const emptied = archive('');
  for (const env of [{}, { RT_PRODUCT_FACTS: 'off' }]) assert.deepEqual(probe(emptied, env), { dir: null, dirs: [], tools: [], note: EMPTY_OLD_PLACE.replace('ci/static/', 'rational-trains/ci/static/'), verdict: 'NOT MEASURED', rows: [] }, JSON.stringify(env));
  const said = spawnSync(process.execPath, ['rational-trains/ci/static/ratchet.mjs', '--report', path.join(emptied, 'report')], { cwd: emptied, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: emptied, ...NAMES_ENV } });
  assert.equal(said.status, 0, said.stderr);
  assert.match(said.stdout, /^== static analysis: NOT MEASURED: no tool: no baselines \(the old place, rational-trains\/ci\/static\/baseline\/, holds none since #878/m);
  assert.doesNotMatch(said.stdout, /cannot be read/);
});

// protects: the factory under RT_PRODUCT_FACTS=off still holds its own counts, the old place said empty
test("#878 the system's own repository: system-baseline/ at its root alone, and off keeps it", () => {
  assert.deepEqual([...baselineDirs(null, { prefix: '' })], [SYSTEM_BASELINE_DIR]);
  assert.deepEqual([...baselineDirs('/p', { prefix: 'rational-trains/' })], ['/p'], 'nested, copy or no copy');
  assert.equal(fs.existsSync(OLD_BASELINE_DIR), false, "the first product's leftover numbers are gone");
  const probeOff = "const q = await import(process.env.PROBED); console.log(JSON.stringify({ dir: q.BASELINE_DIR, note: q.PRODUCT_NOTE, dirs: q.BASELINE_DIRS, tools: q.listTools() }));";
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', probeOff], { encoding: 'utf8', env: { ...process.env, RT_PRODUCT_FACTS: 'off', PROBED: RATCHET } });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  assert.deepEqual([got.dir, got.note, got.dirs], [null, EMPTY_OLD_PLACE, [SYSTEM_BASELINE_DIR]]);
  for (const tool of ['osv', 'gitleaks', 'deps', 'jscpd']) assert.ok(got.tools.includes(tool), tool);
});

// protects: a branch that empties the old place an unset key reads is a raise to approve, never a silent loss
test('#878 deleting the old place under an unset key is held as a raise; under none it is not read', () => {
  const repo = tmp('rt-878-raise-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const raises = (conf) => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.mkdirSync(repo);
    git(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, PRODUCT_FILE), conf);
    baseline(path.join(repo, 'ci/static/baseline'), 'eslint', { complexity: 2 });
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'base']);
    const base = git(['rev-parse', 'HEAD']).trim();
    fs.rmSync(path.join(repo, 'ci/static/baseline'), { recursive: true });
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'emptied']);
    return raisesOf({ mergeBase: base, git, files: [], root: repo, baselineDirs: [], copy: null }).map((r) => [r.file, r.rule, r.unheld, r.approved]);
  };
  assert.deepEqual(raises(''), [['ci/static/baseline/eslint.json', 'complexity', 'deleted', false]]);
  assert.deepEqual(raises('RT_STATIC_BASELINES=none\n'), []);
});

// protects: a system outside the product's root reads no folder at all: it stops, never "every tool off"
test('#878 a system outside the product root stops before reading any baseline', () => {
  const outside = tmp('rt-878-outside-');
  const r = spawnSync(process.execPath, [RATCHET, '--report', outside], { cwd: outside, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: outside, ...NAMES_ENV, RT_PRODUCT_ROOT: outside } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /is not inside the product's root/);
  assert.doesNotMatch(r.stdout, /PASSED/);
});
