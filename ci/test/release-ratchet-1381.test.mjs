// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  brief,
  findRun,
  formatBaseline,
  logLines,
  lowerBaselines,
  markRelease,
  missingOnly,
  NO_RESULT_AT_RELEASE,
  oneLine,
  parseRunName,
  readBaseline,
  readRelease,
  releaseLines,
  releaseLowering,
  releaseSection,
  verdict,
} from '../static/ratchet.mjs';
import { renderReport, summarise, summaryLines } from '../report.mjs';
import { cloudRunCache, cloudTestArgs, runCloudTests } from '../../train/release-queue.mjs';
import { releaseBody, trainRelease } from '../../train/train-release.mjs';
import { releaseFiles } from '../../train/release-files.mjs';

// The made-up product's release files, where the fixture's facts name them: the release reads those.
const { manifest: MANIFEST, client: CLIENT, generated: MADE } = releaseFiles();
const GENERATOR = releaseFiles().generate?.at(-1) ?? '';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { oneSide, productTextCheck } from './fixtures/product.mjs';

const textCheck = await productTextCheck();

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const RATCHET = path.join(systemRoot(), 'ci/static/ratchet.mjs');
const RT = systemPrefix();
const SHA = 'abc1234e5f60718293a4b5c6d7e8f90123456789';
const RUN = `2026-10-22T01-00-00Z_train-0.5.25.1_${SHA.slice(0, 8)}_0a1b2c`;

const made = [];
function scratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function writeBaselines(dir, baselines) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [tool, b] of Object.entries(baselines)) fs.writeFileSync(path.join(dir, `${tool}.json`), formatBaseline({ tool, note: null, reportOnly: {}, ...b }));
}

function writeResults(reportDir, results) {
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  for (const [tool, r] of Object.entries(results)) {
    const data = typeof r === 'string' ? { status: 'did not run', reason: r } : { status: 'ok', rules: Object.fromEntries(Object.entries(r).map(([rule, count]) => [rule, { count }])) };
    fs.writeFileSync(path.join(reportDir, 'static', `${tool}.json`), JSON.stringify(data));
  }
}

const BASELINES = {
  jscpd: { mode: 'enforce', rules: { 'duplicated-lines': 1080 } },
  eslint: { mode: 'enforce', rules: { complexity: 5, 'max-lines': 2 } },
  knip: { mode: 'report', rules: { 'unused-exports': 9 } },
  semgrep: { mode: 'enforce', rules: { 'some-rule': 4 } },
  osv: { mode: 'enforce', rules: { high: 1 } },
};
const RESULTS = { jscpd: { 'duplicated-lines': 1004 }, eslint: { complexity: 5 }, knip: { 'unused-exports': 3 }, semgrep: 'it ran past its 120 seconds', osv: { high: 2 } };

function stage({ baselines = BASELINES, results = RESULTS } = {}) {
  const dir = scratch('r1381-');
  const baselineDir = path.join(dir, 'baseline');
  const reportDir = path.join(dir, 'report');
  writeBaselines(baselineDir, baselines);
  writeResults(reportDir, results);
  return { dir, baselineDir, reportDir, rules: (tool) => ({ ...readBaseline(baselineDir, tool).rules }) };
}

function greenReport(dir) {
  const vitest = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [{ name: '/app/apps/web/src/test/a.test.js', status: 'passed', startTime: 1000, endTime: 2000, assertionResults: [{ fullName: 'a', status: 'passed' }] }] };
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(vitest));
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${name}.txt`), '');
  return { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '100', RUN_BRANCH: 'train/0.5.25.1', RUN_COMMIT: SHA.slice(0, 8), RUN_DIR: RUN };
}

test('a release run with slack fails, naming the rule, both numbers and the command; a car run does not', () => {
  const s = stage({ results: { ...RESULTS, osv: { high: 1 }, semgrep: { 'some-rule': 4 } } });
  const car = verdict({ reportDir: s.reportDir, baselineDir: s.baselineDir });
  assert.equal(car.verdict, 'PASSED', 'a car may pay debt down without lowering anything');
  assert.match(logLines(car, { run: RUN }).join('\n'), new RegExp(`^ {6}the baseline can be lowered \\(duplicated-lines 1080 → 1004\\): node ${RT}ci/static/ratchet\\.mjs --update jscpd --run `, 'm'));

  const release = verdict({ reportDir: s.reportDir, baselineDir: s.baselineDir, release: true });
  assert.equal(release.verdict, 'FAILED');
  assert.equal(release.release, true);
  assert.deepEqual(release.tools.filter((t) => t.failed).map((t) => t.tool), ['eslint', 'jscpd'], 'knip is in report: its slack fails nothing');
  assert.equal(oneLine(release), '2 rules below the baseline at a release, 5 ran');
  const log = logLines(release, { run: RUN }).join('\n');
  assert.match(log, /^!! jscpd · duplicated-lines: 1004 findings, and the baseline still allows 1080: a release into main leaves no slack$/m);
  assert.match(log, /^!! eslint · max-lines: 0 findings, and the baseline still allows 2: a release into main leaves no slack$/m, 'a rule gone to 0 is slack too');
  assert.match(log, new RegExp(`^ {6}lower it: node ${RT}ci/static/ratchet\\.mjs --update jscpd --run ${RUN} \\(train-release\\.mjs does it at the release\\)$`, 'm'));
  assert.doesNotMatch(log, /knip ·/, "knip is in report: its counts are shown, never held");

  const env = greenReport(s.reportDir);
  const failed = summarise(s.reportDir, env, { baselineDir: s.baselineDir, changed: null, release: true });
  assert.equal(failed.verdict, 'FAILED');
  const printed = summaryLines({ ...failed, staticAnalysis: brief(failed.staticAnalysis) }).join('\n');
  assert.match(printed, /^ {3}STATIC jscpd · duplicated-lines: 1004 findings, and the baseline still allows 1080: a release into main leaves no slack$/m);
  assert.match(printed, new RegExp(`^ {3}STATIC lower it: node ${RT}ci/static/ratchet\\.mjs --update jscpd --run ${RUN} `, 'm'));
  const page = renderReport(failed);
  assert.match(page, /below its baseline at a release, which fails it/);
  assert.match(page, /a release into main leaves no slack, and the baseline can be lowered \(duplicated-lines 1080 → 1004\)/);
  assert.equal(summarise(s.reportDir, env, { baselineDir: s.baselineDir, changed: null, release: false }).verdict, 'PASSED', 'the same run, not a release, passes');

  releaseLowering({ reportDir: s.reportDir, baselineDir: s.baselineDir });
  assert.equal(verdict({ reportDir: s.reportDir, baselineDir: s.baselineDir, release: true }).verdict, 'PASSED');
});

test('a release run failed only by a missing enforced result is run once more, and nothing else is', () => {
  const s = stage({ results: { ...RESULTS, jscpd: { 'duplicated-lines': 1080 }, eslint: { complexity: 5, 'max-lines': 2 }, osv: { high: 1 }, semgrep: 'timed out after 250 s' } });
  const env = greenReport(s.reportDir);
  const recorded = (run, extra = {}, results = null) => {
    if (results) writeResults(s.reportDir, results);
    const summary = summarise(s.reportDir, { ...env, ...extra }, { baselineDir: s.baselineDir, changed: null, release: true });
    return { ...summary, staticAnalysis: brief(summary.staticAnalysis), run, exit: summary.verdict === 'PASSED' ? 0 : 1 };
  };
  const rule = `timed out after 250 s, and ${NO_RESULT_AT_RELEASE}`;
  const missing = recorded('run-1');
  assert.deepEqual([missing.verdict, missing.onlyStaticFailed, missingOnly(missing)], ['FAILED', true, [{ tool: 'semgrep', reason: rule }]]);
  const lint = recorded('run-lint', { LINT_STATUS: '1' });
  assert.equal(missingOnly(lint), null, 'lint failed it too');
  const slack = recorded('run-slack', {}, { jscpd: { 'duplicated-lines': 1004 } });
  assert.equal(missingOnly(slack), null, 'slack failed it too');
  writeResults(s.reportDir, { jscpd: { 'duplicated-lines': 1080 } });
  assert.equal(missingOnly({ ...missing, staticAnalysis: { ...missing.staticAnalysis, tools: missing.staticAnalysis.tools.map(({ failed, ...t }) => t) } }), null, 'an older summary, with no failed per tool');

  const queue = ({ target = 'main', runs, cache = { run: 'older', verdict: 'PASSED' } }) => {
    const calls = [];
    const said = [];
    let error = null;
    const sh = (cmd, args) => {
      calls.push([cmd, ...args]);
      const next = runs.shift();
      if (next === 'pass') return '';
      if (next) cache = next;
      throw new Error(`${systemPrefix()}ci/cloud-test.sh exited 1`);
    };
    try {
      runCloudTests({ sh, target, log: (l) => said.push(l), readCache: () => cache, cacheFile: 'stand-in' });
    } catch (e) {
      error = e.message;
    }
    return { calls, said, error };
  };
  const once = queue({ runs: [missing, 'pass'] });
  assert.deepEqual([once.error, once.calls.length], [null, 2]);
  assert.deepEqual(once.calls[1], [`${systemPrefix()}ci/cloud-test.sh`, '--release', 'release-queue'], 'the retry is a release run too');
  assert.deepEqual(once.said, [`== the release run failed only because an enforced static tool did not run: semgrep (${rule}); running the cloud tests once more (#1700)`]);
  const twice = queue({ runs: [missing, recorded('run-2')] });
  assert.deepEqual([twice.error, twice.calls.length], [`the release run failed twice because an enforced static tool did not run: semgrep (${rule})`, 2]);
  for (const [why, runs] of [
    ['another failure', [lint]],
    ['slack', [slack]],
    ['no summary of its own', [null]],
    ['another failure on the retry', [missing, recorded('run-lint-2', { LINT_STATUS: '1' })]],
  ]) {
    const made = runs.length;
    const r = queue({ runs, cache: why === 'no summary of its own' ? missing : undefined });
    assert.equal(r.error, `${systemPrefix()}ci/cloud-test.sh exited 1`, why);
    assert.equal(r.calls.length, made, why);
  }
  const car = queue({ target: 'train/0.5.34.3', runs: [missing] });
  assert.deepEqual([car.error, car.calls], [`${systemPrefix()}ci/cloud-test.sh exited 1`, [[`${systemPrefix()}ci/cloud-test.sh`, 'release-queue']]], 'a merge into a train branch is never retried');
  assert.deepEqual(queue({ runs: ['pass'] }).calls.length, 1);

  assert.equal(cloudRunCache('train/0.5.34.3', { XDG_CACHE_HOME: '/c' }), '/c/rt-cloud-test/train-0.5.34.3.json');
  assert.equal(cloudRunCache('', { XDG_CACHE_HOME: '/c' }), '/c/rt-cloud-test/detached.json');
  assert.equal(cloudRunCache('feat/1700-x', {}), path.join(os.homedir(), '.cache', 'rt-cloud-test', 'feat-1700-x.json'));
  const wrapper = read(`${systemPrefix()}ci/cloud-test.sh`);
  assert.match(wrapper, /branch=\$\{branch:-detached\}/);
  assert.match(wrapper, /branch_tag=\$\(printf '%s' "\$branch" \| tr -c 'A-Za-z0-9_\.-' '-' \| cut -c1-100\)/);
  assert.match(wrapper, /cache=\$\(node \$rt\/lib\/files\.mjs --cache cloud-test\)/);
  assert.match(wrapper, /cache_name="\$branch_tag\.json"/);
  const read2 = [];
  runCloudTests({ sh: (cmd, args) => (cmd === 'git' ? (assert.deepEqual(args, ['branch', '--show-current']), 'train/0.5.34.3\n') : ''), target: 'main', readCache: (f) => (read2.push(f), null) });
  assert.deepEqual(read2, [cloudRunCache('train/0.5.34.3')]);
  assert.match(read(`${systemPrefix()}train/release-queue.mjs`), /if \(skipped \|\| dryRun\) return;\n\s+runCloudTests\(\{ sh, target, log \}\);/, 'the queue runs its cloud tests through it');
});

test('the queue marks a run into main as a release, and only that run', () => {
  assert.deepEqual(cloudTestArgs('main'), ['--release', 'release-queue']);
  assert.deepEqual(cloudTestArgs('train/0.5.25.1'), ['release-queue']);
  assert.deepEqual(cloudTestArgs('train/0.5.26'), ['release-queue']);
  assert.match(read(`${systemPrefix()}train/release-queue.mjs`), /sh\(`\$\{systemPrefix\(\)\}ci\/cloud-test\.sh`, cloudTestArgs\(target\), \{ inherit: true, log: output \}\)/);

  const wrapper = read(`${systemPrefix()}ci/cloud-test.sh`);
  assert.match(wrapper, /--release\) release=1; shift ;;/);
  assert.match(wrapper, /--coverage\) coverage=1; shift ;;/);
  assert.match(wrapper, /if \[ "\$release" = 1 \]; then\n\s+node \$rt\/ci\/static\/ratchet\.mjs --mark-release "\$tmp\/extra\/\$rt\/ci\/static-context\.json" \|\|\n\s+\{ echo "!! [^"]+" >&2; exit 1; \}/);
  assert.ok(wrapper.indexOf('--mark-release') > wrapper.indexOf('ratchet.mjs --changed'), 'after the context it marks');
  assert.ok(wrapper.indexOf('--mark-release') < wrapper.indexOf('pack_source "$tmp"'), 'before the upload');

  const tree = scratch('r1381-tree-');
  const file = path.join(tree, `${RT}ci/static-context.json`);
  assert.equal(readRelease(tree), false, 'no context: not a release');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, base: { ref: 'origin/main', mergeBase: 'x' }, files: ['a.js'] }));
  assert.equal(readRelease(tree), false, 'a car run');
  const cli = spawnSync(process.execPath, [RATCHET, '--mark-release', file], { encoding: 'utf8' });
  assert.equal(cli.status, 0);
  assert.match(cli.stdout, /a release into main: an enforced rule below its baseline fails this run/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, base: { ref: 'origin/main', mergeBase: 'x' }, files: ['a.js'], release: true });
  assert.equal(readRelease(tree), true);
  fs.rmSync(file);
  markRelease(file);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, release: true });
  assert.equal(readRelease(tree), true);
});

test('the run of exactly the released commit, from the reports bucket', () => {
  assert.deepEqual(parseRunName(RUN), { time: '2026-10-22T01-00-00Z', branchTag: 'train-0.5.25.1', commit: SHA.slice(0, 8), dirty: false });
  assert.deepEqual(parseRunName('2026-10-22T01-00-00Z_feat_with_underscores_abc1234-dirty_0a1b2c'), { time: '2026-10-22T01-00-00Z', branchTag: 'feat_with_underscores', commit: 'abc1234', dirty: true });
  assert.equal(parseRunName('report.html'), null);

  const calls = [];
  const listing = (names) => (cmd, args) => {
    calls.push([cmd, ...args]);
    return names.map((n) => `gs://example-project-test-reports/${n}/summary.json\n`).join('');
  };
  const runs = [
    `2026-10-22T03-00-00Z_train-0.5.25.1_${SHA.slice(0, 8)}-dirty_111111`,
    `2026-10-22T02-00-00Z_train-0.5.25.1_abc1234f_222222`,
    `2026-10-21T23-00-00Z_detached_${SHA.slice(0, 7)}_333333`,
    RUN,
  ];
  assert.equal(findRun(SHA, { exec: listing(runs) }), RUN, 'the latest clean run of this commit');
  assert.deepEqual(calls[0], ['gcloud', 'storage', 'ls', `gs://example-project-test-reports/*_${SHA.slice(0, 7)}*/summary.json`]);
  assert.equal(findRun(SHA, { exec: listing(runs.slice(0, 2)) }), null, 'a dirty run and a lookalike commit are not this commit');
  const fail = (stderr) => () => {
    throw Object.assign(new Error('Command failed: gcloud storage ls'), { stderr });
  };
  assert.equal(findRun(SHA, { exec: fail('ERROR: (gcloud.storage.ls) One or more URLs matched no objects.\n') }), null);
  assert.throws(() => findRun(SHA, { exec: fail('ERROR: (gcloud.auth) You do not currently have an active account selected.\n') }), /the reports bucket gs:\/\/example-project-test-reports could not be read \(ERROR: \(gcloud\.auth\) You do not currently have an active account selected\.\)/);
  assert.throws(() => findRun('abc1234', { exec: () => assert.fail('not asked') }), /is not a full commit/);
});

test('the release lowers every enforced baseline, never raises, and refuses without its run', () => {
  const s = stage();
  const before = fs.readdirSync(s.baselineDir).map((f) => fs.readFileSync(path.join(s.baselineDir, f), 'utf8'));
  const fetched = [];
  const fetchRunImpl = (run) => {
    const copy = scratch('r1381-fetch-');
    fs.cpSync(path.join(s.reportDir, 'static'), path.join(copy, 'static'), { recursive: true });
    fetched.push([run, copy]);
    return copy;
  };
  const args = { commit: SHA, baselineDir: s.baselineDir, findRunImpl: (c) => (c === SHA ? RUN : null), fetchRunImpl };

  assert.throws(() => lowerBaselines({ ...args, commit: 'f'.repeat(40) }), new RegExp(`no cloud run of ffffffff in the reports bucket.*never an older run's \\(#1381\\): run ${RT}ci/cloud-test\\.sh from this worktree, clean, at this commit`));
  assert.equal(fetched.length, 0);

  const dry = lowerBaselines({ ...args, write: false });
  assert.deepEqual(fs.readdirSync(s.baselineDir).map((f) => fs.readFileSync(path.join(s.baselineDir, f), 'utf8')), before, 'a dry run writes nothing');
  assert.equal(dry.run, RUN);
  assert.deepEqual(dry.lowered, [
    { tool: 'eslint', rule: 'max-lines', before: 2, after: 0 },
    { tool: 'jscpd', rule: 'duplicated-lines', before: 1080, after: 1004 },
  ]);
  assert.deepEqual(dry.above, [{ tool: 'osv', rule: 'high', before: 1, after: 2 }]);
  assert.deepEqual(dry.didNotRun, [{ tool: 'semgrep', reason: 'it ran past its 120 seconds' }]);
  assert.equal(dry.files.length, 2);
  assert.ok(!fs.existsSync(fetched[0][1]), "the run's fetched results are removed");

  const done = lowerBaselines(args);
  assert.deepEqual(done.lowered, dry.lowered);
  assert.deepEqual(s.rules('jscpd'), { 'duplicated-lines': 1004 });
  assert.deepEqual(s.rules('eslint'), { complexity: 5 }, 'a rule at 0 leaves the file');
  assert.deepEqual(s.rules('osv'), { high: 1 }, 'never raised');
  assert.deepEqual(s.rules('semgrep'), { 'some-rule': 4 }, 'a tool that did not run is left as it is');
  assert.deepEqual(s.rules('knip'), { 'unused-exports': 9 }, 'a tool in report is not the release\'s to lower');
  assert.deepEqual(done.files.map((f) => path.basename(f)).sort(), ['eslint.json', 'jscpd.json']);
  assert.deepEqual(dry.writes.map(([file, text]) => [path.isAbsolute(file), text]), dry.writes.map(([file]) => [true, fs.readFileSync(file, 'utf8')]));
  assert.deepEqual(dry.writes.map(([file]) => path.basename(file)).sort(), ['eslint.json', 'jscpd.json']);
  const lines = releaseLines(done);
  assert.equal(lines[0], `== static baselines, from the cloud run ${RUN}: lowered eslint · max-lines: 2 → 0, jscpd · duplicated-lines: 1080 → 1004`);
  assert.ok(lines.includes(`!! semgrep did not run in ${RUN} (it ran past its 120 seconds): its baseline is left as it is`));
  assert.ok(lines.some((l) => /^!! above the baseline in .*, NOT raised .*: osv · high: 1 → 2$/.test(l)));
  const section = releaseSection(done);
  assert.match(section, /^- jscpd · duplicated-lines: 1080 → 1004$/m);
  assert.match(section, /^- eslint · max-lines: 2 → 0$/m);
  assert.match(section, /^- !! semgrep did not run in that run: its baseline is left as it is$/m);

  const again = lowerBaselines(args);
  assert.deepEqual([again.lowered, again.files], [[], []]);
  assert.match(releaseLines(again)[0], /: nothing to lower$/);
  assert.match(releaseSection(again), /\n\nNothing to lower\./);
});

// protects: a release silent on a tool it could not lower, and a page that fails what the run passed (integration)
test('[2656-554fdc] the release names a tool not applicable, and the page says a whole-code mutation slack without failing it', () => {
  const s = stage({ baselines: { mut: { mode: 'enforce', rules: { survived: 9 } }, osv: { mode: 'enforce', rules: {} }, knip: { mode: 'report', rules: {} } }, results: { knip: { x: 1 } } });
  const put = (tool, data) => fs.writeFileSync(path.join(s.reportDir, 'static', `${tool}.json`), JSON.stringify(data));
  put('osv', { status: 'not applicable', reason: 'no lockfile' });
  const metrics = { caught: 8, survived: 2, unviable: 0, timed_out: 0, skipped: 0, failed: 0, sample: 'changed', complete: false, baseline: 'passed' };
  put('mut', { status: 'ok', rules: { survived: { count: 2 } }, metrics });
  const low = { run: RUN, ...releaseLowering({ reportDir: s.reportDir, baselineDir: s.baselineDir, write: false, record: {} }) };
  const said = ['mut was passed over, its baseline left as it is: its sample is incomplete: no baseline is lowered from it', 'osv was passed over, its baseline left as it is: it is not applicable here (no lockfile)'];
  assert.deepEqual(releaseLines(low).slice(1), said.map((l) => `== ${l}`), 'knip is in report, and is not named');
  assert.ok(releaseSection(low).endsWith(`Nothing to lower.\n\n${said.map((l) => `- ${l}`).join('\n')}`));

  put('mut', { status: 'ok', rules: { survived: { count: 2 } }, metrics: { ...metrics, sample: 'whole', complete: true } });
  const run = summarise(s.reportDir, greenReport(s.reportDir), { baselineDir: s.baselineDir, changed: null, release: true });
  assert.equal(run.verdict, 'PASSED');
  assert.match(renderReport(run), /<p><code>mut<\/code>: the baseline can be lowered \(survived 9 → 2\), which fails no release: only a run of the whole code lowers it: <code>node [^<]*--update mut --run /);
  put('mut', { status: 'ok', rules: { survived: { count: 10 } }, metrics: { ...metrics, sample: 'whole', complete: true } });
  assert.equal(verdict({ reportDir: s.reportDir, baselineDir: s.baselineDir, release: true }).verdict, 'FAILED', 'a rise fails it as ever');
});

function fixture(branch) {
  const dir = scratch('r1381-release-');
  execFileSync('git', ['init', '-q', '--bare', 'origin.git'], { cwd: dir });
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (f, t) => {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), t);
  };
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@t');
  g('config', 'user.name', 't');
  w('VERSION', '0.5.25.0\n');
  w(MANIFEST, '{\n  "name": "app",\n  "version": "0.5.25"\n}\n');
  w(MADE, '[]\n');
  w('CHANGELOG.md', '# Changelog\n\n<!-- new entries go directly below this line -->\n\n## 0.5.25.0 — 2026-10-21\n\n- a train\n');
  w(CLIENT, '<!--\n  rules\n-->\n\n## 0.5.25.0\n\nA train.\n');
  w(GENERATOR, `import fs from 'node:fs';\nfs.writeFileSync('${MADE}', JSON.stringify([fs.readFileSync('VERSION', 'utf8').trim()]) + '\\n');\n`);
  w('changelog.d/README.md', 'fragments\n');
  const baselineDir = path.join(work, 'baseline');
  writeBaselines(baselineDir, { jscpd: BASELINES.jscpd });
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  g('checkout', '-qb', branch);
  w('changelog.d/1381.md', '- **Every release lowers the baselines** (#1381).\n');
  g('add', '-A');
  g('commit', '-qm', 'a car');
  g('push', '-q', 'origin', branch);
  const reportDir = path.join(dir, 'report');
  writeResults(reportDir, { jscpd: { 'duplicated-lines': 1027 } });
  return { work, g, baselineDir, reportDir, head: g('rev-parse', 'HEAD').trim() };
}

function release({ branch, body, dryRun = false, runs = null, mainMoved = false, io = {} }) {
  const r = fixture(branch);
  if (mainMoved) {
    r.g('checkout', '-q', 'main');
    fs.writeFileSync(path.join(r.work, 'hotfix.txt'), 'a hotfix\n');
    r.g('add', '-A');
    r.g('commit', '-qm', 'hotfix');
    r.g('push', '-q', 'origin', 'main');
    r.g('checkout', '-q', branch);
  }
  const cwd = process.cwd();
  process.chdir(r.work);
  try {
    const calls = [];
    const lines = [];
    const sh = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === 'gh') return 'https://github.com/o/r/pull/1400\n';
      return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    };
    const known = runs ?? { [r.head]: RUN };
    const fetchRunImpl = () => {
      const copy = scratch('r1381-fetch-');
      fs.cpSync(path.join(r.reportDir, 'static'), path.join(copy, 'static'), { recursive: true });
      return copy;
    };
    const lowerImpl = (o) => lowerBaselines({ ...o, baselineDir: r.baselineDir, findRunImpl: (c) => known[c] ?? null, fetchRunImpl });
    let out = null;
    let error = null;
    try {
      out = trainRelease({ train: 1349, dryRun, sh, lowerImpl, readTrainImpl: () => ({ title: 'x', body, cars: [1381] }), today: () => '2026-10-22', log: (l) => lines.push(l), textCheck, ...io });
    } catch (e) {
      error = e;
    }
    return {
      out,
      error,
      lines,
      head: r.head,
      jscpd: JSON.parse(fs.readFileSync(path.join(r.baselineDir, 'jscpd.json'), 'utf8')).rules,
      committed: r.g('show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean),
      clean: r.g('status', '--porcelain') === '',
      moved: r.g('rev-parse', 'HEAD').trim() !== r.head,
      pr: calls.find((c) => c[0] === 'gh'),
    };
  } finally {
    process.chdir(cwd);
  }
}

const whatsNew = "\n## What's new\n\nNothing you can see changes in this one.\n\n## Rules\n";
const plan = '| # | car |\n|---|---|\n| 1 | #1381: the ratchet |\n';
const CART = `**Kind:** cart\n\n**Short name:** Definer Grants\n\n**Version:** 0.5.25.1. The fourth digit.\n\n${plan}${whatsNew}`;
const TRAIN = `**Short name:** Next\n**Version:** 0.5.26. The train release.\n\n${plan}${whatsNew}`;

test("the release lowers in its own commit and lists it in its PR, a cart's and a train's", { skip: oneSide() }, () => {
  for (const [branch, body, version] of [
    ['train/0.5.25.1', CART, '0.5.25.1'],
    ['train/0.5.26', TRAIN, '0.5.26.0'],
  ]) {
    const dry = release({ branch, body, dryRun: true });
    assert.equal(dry.error, null, String(dry.error));
    assert.equal(dry.out.version, version);
    assert.deepEqual(dry.out.baselines.lowered, [{ tool: 'jscpd', rule: 'duplicated-lines', before: 1080, after: 1027 }]);
    assert.ok(dry.lines.includes(`== static baselines, from the cloud run ${RUN}: lowered jscpd · duplicated-lines: 1080 → 1027`));
    assert.match(dry.lines.at(-1), /; 1 baseline file\(s\) lowered; the PR /);
    assert.deepEqual([dry.jscpd, dry.moved, dry.clean, dry.pr], [{ 'duplicated-lines': 1080 }, false, true, undefined], 'a dry run writes, commits and opens nothing');

    const real = release({ branch, body });
    assert.equal(real.error, null, String(real.error));
    assert.deepEqual(real.jscpd, { 'duplicated-lines': 1027 });
    assert.ok(real.moved && real.clean, 'one commit, nothing left over');
    const manifestMoved = version.endsWith('.0') ? [MANIFEST] : [];
    assert.deepEqual(real.committed.sort(), ['CHANGELOG.md', 'VERSION', ...manifestMoved, CLIENT, MADE, 'baseline/jscpd.json', 'changelog.d/1381.md'], 'the release files, the lowered baseline and the fragment removed, in one commit');
    const prBody = real.pr.at(-1);
    assert.match(prBody, new RegExp(`\\*\\*Static baselines\\*\\*, lowered from the cloud run \`${RUN}\``));
    assert.match(prBody, /^- jscpd · duplicated-lines: 1080 → 1027$/m);
    const closing = [...prBody.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)/gi)].map((m) => Number(m[1]));
    assert.deepEqual(closing, [1349], 'closes its own issue and nothing else');

    for (const dryRun of [true, false]) {
      const none = release({ branch, body, dryRun, runs: {} });
      assert.match(String(none.error?.message), /no cloud run of [0-9a-f]{8} in the reports bucket/);
      assert.deepEqual([none.jscpd, none.moved, none.clean, none.pr], [{ 'duplicated-lines': 1080 }, false, true, undefined], `refused with nothing written (dry run: ${dryRun})`);
    }
  }
  for (const dryRun of [true, false]) {
    const behind = release({ branch: 'train/0.5.25.1', body: CART, dryRun, mainMoved: true });
    assert.match(String(behind.error?.message), new RegExp(`^origin/main is not merged into train/0\\.5\\.25\\.1: .*Merge it first \\(git merge origin/main, push\\), run ${RT}ci/cloud-test\\.sh at the new head, then release$`));
    assert.deepEqual([behind.jscpd, behind.moved, behind.clean, behind.pr], [{ 'duplicated-lines': 1080 }, false, true, undefined], `refused with nothing written (dry run: ${dryRun})`);
  }
  const body = releaseBody({ train: 1, name: 'n', version: '0.5.25.1', branch: 'train/0.5.25.1', cars: [2], noun: 'cart', kind: 'manual', baselines: { run: RUN, lowered: [], files: [], didNotRun: [], above: [], invalid: [] } });
  assert.match(body, /\*\*Static baselines\*\*.*\n\nNothing to lower\.\n\nCloses #1$/m);
});

test('a release that stops after the lowering leaves the worktree clean', { skip: oneSide() }, () => {
  const headerless = (f) => (f === CLIENT ? '## 0.5.25.0\n\nA train.\n' : fs.readFileSync(f, 'utf8'));
  const noWrite = () => assert.fail('no write may be asked for before every text is made');
  const failing = () => {
    throw new Error('ENOSPC: no space left on device');
  };
  for (const [io, said] of [
    [{ readFile: headerless, writeFile: noWrite }, new RegExp(`^${path.basename(CLIENT).replaceAll('.', '\\.')} has no header comment$`)],
    [{ writeFile: failing }, /^ENOSPC: no space left on device$/],
  ]) {
    const r = release({ branch: 'train/0.5.26', body: TRAIN, io });
    assert.match(String(r.error?.message), said);
    assert.ok(r.lines.includes(`== static baselines, from the cloud run ${RUN}: lowered jscpd · duplicated-lines: 1080 → 1027`), 'stopped after the lowering');
    assert.deepEqual([r.jscpd, r.moved, r.clean, r.pr], [{ 'duplicated-lines': 1080 }, false, true, undefined], `nothing written, committed or opened: ${said}`);
  }
});
