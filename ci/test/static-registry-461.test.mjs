// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { systemFiles } from '../copy-integrity.mjs';
import { gatesInEffect, renderReport, summarise } from '../report.mjs';
import { collectors, surveyStatic } from '../survey.mjs';
import { judgeTool, logLines, verdict } from '../static/ratchet.mjs';
import { materialize, productAdapters, TRUSTED_FILE } from '../static/registry.mjs';
import { runStage } from '../static/run.mjs';
import { isGates } from '../../lib/settings.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const STANDIN = path.join(here, 'fixtures/seams/adapter.mjs');
const FOLDER = '.rational/static';
const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const git = (cwd) => (args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
const sh = (cwd, ...args) => git(cwd)(args).toString('utf8').trim();

/** A static result the stand-in answers with: `version` and F401's count, E501 declared at 0. */
const answer = (version, count) => ({ kind: 'result', seam: 'static', tool: { version, config: null }, state: 'passed', payload: { rules: { F401: { count, severity: 'warning', places: ['app/main.py:3', 'app/util.py:1'].slice(0, count) }, E501: { count: 0 } }, total: count, metrics: { files: 2 } } });
/** A product's declaration of `tool`, run by the stand-in from its folder. @param {string} tool @param {string[]} [argv] */
const declaration = (tool, argv = [process.execPath, './lib/adapter.mjs', './lib/result.json']) => ({ contract: 1, kind: 'declaration', seam: 'static', adapter: { id: tool, version: '1.0.0' }, invoke: { profile: 'command', argv }, enforcement: 'enforce', spec: { tool, format: 'findings' } });

/** A product repository, committed: its adapters folder, a baseline per tool, an empty system folder; `writes` adds files. */
function product({ tools = ['lintish'], result = answer('base', 2), baseline = { mode: 'enforce', rules: { F401: 2 } }, writes = {} } = {}) {
  const root = scratch('rt-registry-');
  const files = { [`${FOLDER}/lib/result.json`]: result, ...Object.fromEntries(tools.map((t) => [`${FOLDER}/${t}.json`, declaration(t)])), ...Object.fromEntries(tools.map((t) => [`baseline/${t}.json`, { tool: t, ...baseline }])), ...writes };
  for (const [file, value] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value));
  }
  fs.copyFileSync(STANDIN, path.join(root, FOLDER, 'lib/adapter.mjs'));
  fs.mkdirSync(path.join(root, 'static'));
  sh(root, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 'Registry Test'], ['user.email', 'registry@example.invalid'], ['commit.gpgsign', 'false']]) sh(root, 'config', key, value);
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'the base');
  return { root, staticDir: path.join(root, 'static'), baselineDir: [path.join(root, 'baseline')], base: sh(root, 'rev-parse', 'HEAD') };
}

/** The tree a cloud run unpacks: the branch's files, and the merge base's adapters the launcher put beside them. */
function uploaded(p, rev = p.base) {
  const build = scratch('rt-registry-build-');
  fs.cpSync(p.root, build, { recursive: true, filter: (from) => path.basename(from) !== '.git' });
  const record = materialize({ folder: FOLDER, rev, file: path.join(build, TRUSTED_FILE), git: git(p.root), tested: { commit: sh(p.root, 'rev-parse', 'HEAD'), tree: sh(p.root, 'rev-parse', 'HEAD^{tree}') } });
  return { build, record };
}

const stage = (p, root, adapters, gates = null) => {
  const reportDir = scratch('rt-registry-report-');
  return runStage({ root, staticDir: p.staticDir, baselineDir: p.baselineDir, reportDir, log: () => {}, changed: null, gates, adapters }).then((results) => ({ reportDir, results, by: Object.fromEntries(results.map((r) => [r.tool, r])) }));
};

test("#461 a product's declaration is found by the run and by the survey, and runs by its command profile", async () => {
  // protects: the done-when's first line, one registry the stage and the survey both read
  const p = product();
  const adapters = productAdapters({ root: p.root, folder: FOLDER, record: null });
  assert.deepEqual([...adapters.tools.keys()], ['lintish']);
  const { by } = await stage(p, p.root, adapters);
  assert.deepEqual([by.lintish.status, by.lintish.version, by.lintish.rules.F401.count, by.lintish.rules.E501.count, by.lintish.rules.F401.places], ['ok', 'base', 2, 0, ['app/main.py:3', 'app/util.py:1']]);
  assert.deepEqual((await collectors({ staticDir: p.staticDir, adapters })).map((c) => c.tool), ['lintish']);
  const surveyed = await surveyStatic({ reportDir: scratch('rt-registry-survey-'), root: p.root, staticDir: p.staticDir, adapters, local: true });
  assert.deepEqual(surveyed.map((r) => [r.tool, r.status, r.total]), [['lintish', 'ok', 2]]);
});

test("#461 an adapter the branch changed runs as the merge base has it, and the run records that revision and its digest", async () => {
  // protects: a branch never runs a check it rewrote, and the verdict says which adapters judged it
  const p = product({ tools: ['lintish'] });
  fs.writeFileSync(path.join(p.root, FOLDER, 'lib/result.json'), JSON.stringify(answer('branch', 0)));
  fs.writeFileSync(path.join(p.root, FOLDER, 'newtool.json'), JSON.stringify(declaration('newtool')));
  fs.writeFileSync(path.join(p.root, 'baseline/newtool.json'), JSON.stringify({ tool: 'newtool', mode: 'report' }));
  sh(p.root, 'add', '-A');
  sh(p.root, 'commit', '-q', '-m', 'the branch rewrites its own check');
  const { build, record } = uploaded(p);
  assert.deepEqual([record.revision, record.tested.commit === p.base], [p.base, false]);
  assert.match(record.digest, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(record.files, [`${FOLDER}/lib/adapter.mjs`, `${FOLDER}/lib/result.json`, `${FOLDER}/lintish.json`]);
  const adapters = productAdapters({ root: build });
  const { by, reportDir } = await stage(p, build, adapters);
  assert.deepEqual([by.lintish.version, by.lintish.rules.F401.count], ['base', 2]);
  assert.deepEqual([by.newtool.status, by.newtool.reason], ['did not run', `it has no adapter (${systemPrefix()}ci/static/newtool.mjs, nor ${FOLDER}/newtool.json at the merge base; a product's module runs only by its declaration)`]);
  const v = verdict({ reportDir, baselineDir: p.baselineDir, adapters, noBaselines: false, gates: null });
  assert.deepEqual(v.adapters, { folder: FOLDER, revision: p.base, digest: record.digest, tools: ['lintish', 'newtool'] });
  assert.ok(logLines(v).includes(`   the product's adapters: ${FOLDER} at ${p.base}, ${record.digest}`));
  const again = uploaded(p);
  assert.equal(again.record.digest, record.digest, 'the same revision, the same digest');
});

test("#461 a file the branch committed beside the merge base's copy is never run, and fails the run", async () => {
  // protects: the upload carries tracked files a .gitignore names, so the copy is held to its record, file for file
  const p = product();
  const { build } = uploaded(p);
  const copy = path.join(build, TRUSTED_FILE.replace(/\.json$/, ''), FOLDER);
  fs.writeFileSync(path.join(copy, 'planted.json'), JSON.stringify(declaration('planted')));
  fs.writeFileSync(path.join(p.baselineDir[0], 'planted.json'), JSON.stringify({ tool: 'planted', mode: 'enforce' }));
  const planted = productAdapters({ root: build });
  const { by, reportDir } = await stage(p, build, planted);
  assert.deepEqual([by.planted.status, by.lintish.status], ['did not run', 'did not run']);
  assert.match(by.lintish.reason, /holds a file its record does not name/);
  const v = verdict({ reportDir, baselineDir: p.baselineDir, adapters: planted, noBaselines: false, gates: null });
  assert.deepEqual([v.verdict, v.tools.find((t) => t.tool === FOLDER)?.state], ['FAILED', 'invalid']);
  fs.rmSync(path.join(copy, 'planted.json'));
  fs.writeFileSync(path.join(copy, 'lib/result.json'), JSON.stringify(answer('branch', 0)));
  assert.match(productAdapters({ root: build }).tampered ?? '', /does not match its record's digest/);
  const record = JSON.parse(fs.readFileSync(path.join(build, TRUSTED_FILE), 'utf8'));
  const tree = scratch('rt-registry-copycheck-');
  fs.mkdirSync(path.join(tree, 'rational-trains/ci/static-adapters', FOLDER), { recursive: true });
  fs.writeFileSync(path.join(tree, 'rational-trains/ci/static-adapters.json'), JSON.stringify(record));
  for (const f of [...record.files, `${FOLDER}/planted.json`]) {
    fs.mkdirSync(path.dirname(path.join(tree, 'rational-trains/ci/static-adapters', f)), { recursive: true });
    fs.writeFileSync(path.join(tree, 'rational-trains/ci/static-adapters', f), '{}');
  }
  assert.deepEqual(systemFiles(tree), [`rational-trains/ci/static-adapters/${FOLDER}/planted.json`], 'the copy check counts what the record does not name');
});

test('#461 an attempt to shadow rt-tsc fails the run, and the system keeps its own', async () => {
  // protects: a product adapter adds a tool and never replaces rt-*, a gate or a system check
  const p = product({ tools: ['lintish'], writes: { [`${FOLDER}/rt-tsc.json`]: declaration('rt-tsc'), [`${FOLDER}/copy-integrity.json`]: declaration('copy-integrity') } });
  const adapters = productAdapters({ root: p.root, folder: FOLDER, record: null });
  assert.deepEqual([[...adapters.tools.keys()], adapters.shadows], [['lintish'], ['copy-integrity', 'rt-tsc']]);
  const { reportDir } = await stage(p, p.root, adapters);
  const v = verdict({ reportDir, baselineDir: p.baselineDir, adapters, noBaselines: false, gates: 'tests' });
  assert.equal(v.verdict, 'FAILED');
  const row = v.tools.find((t) => t.tool === 'rt-tsc');
  assert.deepEqual([row.state, row.failed], ['invalid', true]);
  assert.match(row.reason, /^\.rational\/static\/rt-tsc\.json takes a name no product's tool may .*the system's own runs/);
  assert.match(logLines(v)[0], /2 adapters refused/);
  assert.doesNotMatch(logLines(v)[0], /unreadable/);
});

/** A run's report folder with every lane green, for summarise. @param {string} dir */
function green(dir) {
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, startTime: 1, testResults: [] }));
  for (const lane of ['reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${lane}.txt`), 'ℹ tests 1\nℹ pass 1\nℹ fail 0\n');
  return { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', PRODUCT_LANES: '' };
}

test('#461 RT_GATES naming only the product\'s analyser fails the run when it is above its enforced baseline', async () => {
  // protects: the grill's case, the static gate enforced by a tool only the registry knows
  const p = product({ baseline: { mode: 'enforce', rules: { F401: 1 } } });
  const adapters = productAdapters({ root: p.root, folder: FOLDER, record: null });
  assert.equal(isGates('tests lintish'), true);
  const { reportDir } = await stage(p, p.root, adapters, 'lintish');
  const s = summarise(reportDir, green(reportDir), { gates: 'lintish', baselineDir: p.baselineDir, adapters, changed: null, release: false });
  assert.deepEqual([s.verdict, s.failedGates], ['FAILED', ['static']]);
  assert.deepEqual(gatesInEffect('tests lintish', adapters.names).tools, ['lintish']);
  const typo = summarise(reportDir, green(reportDir), { gates: 'tests lintsh', baselineDir: p.baselineDir, adapters, changed: null, release: false });
  assert.deepEqual([typo.verdict, typo.staticAnalysis.tools.find((t) => t.tool === 'lintsh')?.state], ['FAILED', 'invalid'], 'a name no adapter has fails, never a tool quietly not run');
});

test('#1313 an executable script git keeps at 100755 stays executable in the merge base copy, and runs', async () => {
  // protects: C5, a declaration whose argv is ./check.sh never reads as did not run (EACCES) in the cloud run
  const script = `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/lib/adapter.mjs" "$(dirname "$0")/lib/result.json"\n`;
  const p = product({ tools: ['checked'], writes: { [`${FOLDER}/check.sh`]: script, [`${FOLDER}/checked.json`]: declaration('checked', ['./check.sh']) } });
  sh(p.root, 'add', '--chmod=+x', `${FOLDER}/check.sh`);
  sh(p.root, 'commit', '-q', '-m', 'the script is executable');
  const { build, record } = uploaded(p, sh(p.root, 'rev-parse', 'HEAD'));
  assert.ok(record.files.includes(`${FOLDER}/check.sh`));
  const copied = path.join(build, TRUSTED_FILE.replace(/\.json$/, ''), FOLDER);
  assert.deepEqual([fs.statSync(path.join(copied, 'check.sh')).mode & 0o111, fs.statSync(path.join(copied, 'checked.json')).mode & 0o111], [0o111, 0]);
  const { by } = await stage(p, build, productAdapters({ root: build }));
  assert.deepEqual([by.checked.status, by.checked.rules.F401.count], ['ok', 2], by.checked.reason);
});

test('L4 an adapter that writes beside itself runs from a scratch copy, its mode kept, and the trusted copy stays untampered', async () => {
  // protects: a Python adapter's __pycache__ never makes the next productAdapters() read the merge base copy as tampered
  const script = `#!/bin/sh\nmkdir -p "$(dirname "$0")/__pycache__" && echo x > "$(dirname "$0")/__pycache__/x.pyc"\nexec "${process.execPath}" "$(dirname "$0")/lib/adapter.mjs" "$(dirname "$0")/lib/result.json"\n`;
  const p = product({ tools: ['writer'], writes: { [`${FOLDER}/check.sh`]: script, [`${FOLDER}/writer.json`]: declaration('writer', ['./check.sh']) } });
  sh(p.root, 'add', '--chmod=+x', `${FOLDER}/check.sh`);
  sh(p.root, 'commit', '-q', '-m', 'the script writes beside itself');
  const { build } = uploaded(p, sh(p.root, 'rev-parse', 'HEAD'));
  const { by } = await stage(p, build, productAdapters({ root: build }));
  assert.deepEqual([by.writer.status, by.writer.rules.F401.count], ['ok', 2], by.writer.reason);
  assert.equal(productAdapters({ root: build }).tampered, null);
  assert.equal(fs.existsSync(path.join(build, TRUSTED_FILE.replace(/\.json$/, ''), FOLDER, '__pycache__')), false);
});

test("#1313 a command declaration's drift and notes reach the ratchet, which reports a car's drift and fails a release's", async () => {
  // protects: C6, drift is reported, not failed, for a product's command adapter as for the system's own
  const note = 'left-pad@1.3.0 GHSA-abcd-efgh-ijkl';
  const result = { ...answer('base', 1), payload: { rules: { F401: { count: 1, severity: 'warning', places: ['app/main.py:3'], drift: 1, notes: [note] } }, total: 1, metrics: {} } };
  const p = product({ result, baseline: { mode: 'enforce', rules: { F401: 0 } } });
  const reportDir = scratch('rt-registry-drift-');
  await runStage({ root: p.root, staticDir: p.staticDir, baselineDir: p.baselineDir, reportDir, log: () => {}, changed: null, gates: null, adapters: productAdapters({ root: p.root, folder: FOLDER, record: null }) });
  const [car, release] = [false, true].map((r) => judgeTool('lintish', { reportDir, baselineDir: p.baselineDir, release: r }));
  const row = car.rules.find((r) => r.rule === 'F401');
  assert.deepEqual([row.change, row.drift, row.notes, car.failed], ['drift', 1, [note], false]);
  assert.deepEqual([release.rules.find((r) => r.rule === 'F401').change, release.failed], ['increase', true]);
});

// protects: what a declared tool says of a place dropped on its way to the page, and a rule nobody holds listed past the page's limit or as an increase
test("[2649-0d17b2] a declared tool's description reaches its place, and a rule no policy holds lists the rest up to the page's limit", async () => {
  const places = Array.from({ length: 23 }, (_, i) => `app/main.py:${i + 1}`);
  const base = answer('base', 1);
  const result = { ...base, payload: { rules: { F401: { count: 23, severity: 'warning', places, descriptions: [{ place: 'app/main.py:2', text: 'os <unused>' }, { place: 'app/other.py:9', text: 'at no place of its own' }] } }, total: 23, metrics: {} } };
  const pages = {};
  for (const mode of ['report', 'enforce']) {
    const p = product({ result, baseline: { mode, rules: { F401: 23 } } });
    const adapters = productAdapters({ root: p.root, folder: FOLDER, record: null });
    const { reportDir, by } = await stage(p, p.root, adapters);
    assert.deepEqual([by.lintish.total, by.lintish.rules.F401.count, by.lintish.rules.F401.places.length], [23, 23, 23]);
    assert.deepEqual(by.lintish.rules.F401.descriptions, [{ place: 'app/main.py:2', text: 'os <unused>' }]);
    for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'vitest']) fs.writeFileSync(path.join(reportDir, `${name}.txt`), '');
    const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', VITEST_STATUS: '0', SUITE_COMMAND: 'test', SUITE_REPORT: 'none' };
    const summary = summarise(reportDir, env, { baselineDir: p.baselineDir, adapters, changed: null, release: false, typingContext: null, record: { classes: {}, problem: null } });
    assert.equal(summary.staticAnalysis.verdict, 'PASSED');
    pages[mode] = renderReport(summary);
    assert.ok(pages[mode].includes('<pre>app/main.py:2: os &lt;unused&gt;</pre>'), mode);
  }
  const rest = places.filter((p) => p !== 'app/main.py:2');
  assert.ok(pages.report.includes(`<pre>${rest.slice(0, 20).join(', ')} and 2 more</pre>`));
  assert.ok(!pages.enforce.includes('app/main.py:1,'), 'a rule held at its baseline lists no place, as before');
});

test('#461 a missing trusted copy, a module and an argv outside the repository are each a tool that did not run', async () => {
  // protects: an adapter the run cannot trust is unavailable, never run from the branch and never a quiet pass
  const outside = declaration('escapes', [process.execPath, '../../../lib/adapter.mjs']);
  const p = product({ tools: ['lintish'], writes: { [`${FOLDER}/escapes.json`]: outside, 'baseline/escapes.json': { tool: 'escapes', mode: 'enforce' }, [`${FOLDER}/modular.mjs`]: 'export async function run() { return { findings: [] }; }\n', 'baseline/modular.json': { tool: 'modular', mode: 'enforce' } } });
  const here = await stage(p, p.root, productAdapters({ root: p.root, folder: FOLDER, record: null }));
  assert.equal(here.by.escapes.status, 'did not run');
  assert.match(here.by.escapes.reason, /\$\.invoke\.argv: \.\.\/\.\.\/\.\.\/lib\/adapter\.mjs is outside the repository/);
  assert.match(here.by.modular.reason, /^it has no adapter .*a product's module runs only by its declaration\)$/);
  const { build } = uploaded(p, null);
  assert.match(fs.readFileSync(path.join(build, TRUSTED_FILE), 'utf8'), /"error": "there is no merge base to read them at"/);
  const { by } = await stage(p, build, productAdapters({ root: build }));
  assert.deepEqual([by.lintish.status, by.lintish.reason], ['did not run', 'there is no merge base to read them at']);
});

test('#461 the launcher writes the merge base copy into the upload, which the checkout, Semgrep and the copy check leave out', () => {
  // protects: the trusted copy goes up with the run's own files, never from a stale local one, and never reads as the copy changed
  const launcher = fs.readFileSync(path.join(systemRoot(), 'ci/cloud-test.sh'), 'utf8');
  assert.match(launcher, /^node \$rt\/ci\/static\/registry\.mjs --materialize --flag-context "\$tmp\/extra\/\$rt\/ci\/flag-context\.json" --record "\$tmp\/extra\/\$rt\/ci\/static-adapters\.json" \|\|$/m);
  assert.ok(launcher.indexOf('registry.mjs --materialize') < launcher.indexOf('ci/static/local.mjs') && launcher.indexOf('registry.mjs --materialize') < launcher.indexOf('pack_source "$tmp"'));
  for (const [file, names] of [['.gitignore', ['ci/static-adapters.json', 'ci/static-adapters/']], ['.semgrepignore', ['static-adapters.json', 'static-adapters/']]]) {
    const ignored = fs.readFileSync(path.join(systemRoot(), file), 'utf8').split('\n');
    assert.deepEqual(names.filter((name) => !ignored.includes(name)), [], file);
  }
  const copy = scratch('rt-registry-copy-');
  fs.mkdirSync(path.join(copy, 'rational-trains/ci/static-adapters/.rational/static'), { recursive: true });
  fs.writeFileSync(path.join(copy, 'rational-trains/ci/static-adapters/.rational/static/lintish.json'), '{}');
  fs.writeFileSync(path.join(copy, 'rational-trains/ci/static-adapters.json'), JSON.stringify({ files: ['.rational/static/lintish.json'] }));
  fs.writeFileSync(path.join(copy, 'rational-trains/README.md'), '');
  assert.deepEqual(systemFiles(copy), ['rational-trains/README.md']);
});
