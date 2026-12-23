import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { context } from '../static/run.mjs';
import { BASELINE_DIR, BASELINE_DIRS, SYSTEM_BASELINE_DIR, SYSTEM_DIR, baselineFile, judgeTool, listTools, readBaseline, update, updateLines, verdict } from '../static/ratchet.mjs';
import { run as rtJscpd } from '../static/rt-jscpd.mjs';
import { run as rtMaxLines } from '../static/rt-max-lines.mjs';
import { product } from '../../lib/product.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { notHeld } from './fixtures/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const made = [];
function scratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function writeResult(reportDir, tool, counts) {
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  const rules = Object.fromEntries(Object.entries(counts).map(([rule, count]) => [rule, { count, severity: null, places: [`rational-trains/x/${rule}.mjs:1`] }]));
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  fs.writeFileSync(path.join(reportDir, 'static', `${tool}.json`), JSON.stringify({ tool, mode: 'enforce', status: 'ok', reason: null, version: '1', seconds: 1, total, rules, metrics: {} }));
}

function writeBaseline(dir, tool, rules) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${tool}.json`), `${JSON.stringify({ tool, mode: 'enforce', rules, reportOnly: {} }, null, 2)}\n`);
}

function standIn(act, code = 0) {
  const calls = [];
  const tmp = scratch('rt-tool-');
  const ctx = { ...context({ tool: 'x', root, tmp }), npmVersion: () => '9.9.9' };
  ctx.exec = async (cmd, args, options) => {
    calls.push({ cmd, args, cwd: options?.cwd });
    act(args);
    return { code, signal: null, stdout: '', stderr: '' };
  };
  return { ctx, calls };
}
const valueAfter = (args, flag) => args[args.indexOf(flag) + 1];

// protects: the factory's own counts are in system-baseline/ alone (#878), and rt-jscpd stays off beside jscpd
test("the system's tools have their baselines in the system's folder, and this repository has no product folder", () => {
  assert.deepEqual([BASELINE_DIR, [...BASELINE_DIRS]], [null, [SYSTEM_BASELINE_DIR]]);
  assert.equal(SYSTEM_DIR, systemPrefix().slice(0, -1) || '.');
  const tools = listTools();
  const modes = { 'rt-max-lines': 'enforce', 'rt-tsc': 'enforce', jscpd: 'enforce', osv: 'enforce', gitleaks: 'enforce', deps: 'report', 'rt-jscpd': 'off' };
  for (const [tool, mode] of Object.entries(modes)) {
    assert.ok(tools.includes(tool), `${tool} is not a tool of the stage`);
    assert.equal(baselineFile(BASELINE_DIRS, tool), path.join(SYSTEM_BASELINE_DIR, `${tool}.json`));
    assert.equal(readBaseline(BASELINE_DIRS, tool).mode, mode, tool);
  }
  assert.ok(['clones', 'duplicated-tokens'].every((rule) => rule in readBaseline(BASELINE_DIRS, 'jscpd').reportOnly), 'jscpd holds the lines, as rt-jscpd did: no formatter runs over the system (#1714)');
});

test('a new copy, a file past 800 lines, or a suppressed one fails the run; today passes', () => {
  const allowed = readBaseline(BASELINE_DIRS, 'jscpd').rules['duplicated-lines'] ?? 0;
  const long = readBaseline(BASELINE_DIRS, 'rt-max-lines').rules['max-lines'];
  const judge = (jscpd, maxLines) => {
    const reportDir = scratch('rt-report-');
    writeResult(reportDir, 'jscpd', jscpd);
    writeResult(reportDir, 'rt-max-lines', maxLines);
    return verdict({ reportDir, baselineDir: SYSTEM_BASELINE_DIR });
  };
  assert.equal(judge({ 'duplicated-lines': allowed, clones: 999 }, { 'max-lines': long, 'suppressed-max-lines': 0 }).verdict, 'PASSED');
  const copied = judge({ 'duplicated-lines': allowed + 1 }, { 'max-lines': long });
  assert.equal(copied.verdict, 'FAILED');
  assert.deepEqual(copied.tools.find((t) => t.tool === 'jscpd').increases.map((r) => r.rule), ['duplicated-lines']);
  assert.equal(judge({ 'duplicated-lines': allowed }, { 'max-lines': long + 1 }).verdict, 'FAILED');
  assert.equal(judge({ 'duplicated-lines': allowed }, { 'max-lines': long, 'suppressed-max-lines': 1 }).verdict, 'FAILED');
  assert.equal(judge({ 'duplicated-lines': allowed }, { 'max-lines': long, 'eslint/fatal': 1 }).verdict, 'FAILED', 'a file ESLint cannot parse is a file nobody measured');
});

test('two baseline folders: one list of tools, one file per tool, --update writes where the file is', () => {
  const dir = scratch('rt-dirs-');
  const product_ = path.join(dir, 'baseline');
  const system = path.join(dir, 'system-baseline');
  const dirs = [product_, system];
  writeBaseline(product_, 'alpha', { a: 3 });
  writeBaseline(system, 'beta', { b: 5 });
  assert.deepEqual(listTools(dirs), ['alpha', 'beta']);
  assert.equal(readBaseline(dirs, 'beta').rules.b, 5);
  assert.equal(baselineFile(dirs, 'nobody'), path.join(product_, 'nobody.json'), 'a missing file is named in the first folder');

  const reportDir = path.join(dir, 'report');
  writeResult(reportDir, 'alpha', { a: 3 });
  writeResult(reportDir, 'beta', { b: 2 });
  const done = update({ reportDir, baselineDir: dirs });
  assert.equal(done.ok, true);
  assert.equal(readBaseline([system], 'beta').rules.b, 2, 'lowered in the folder that has it');
  assert.ok(!fs.existsSync(path.join(product_, 'beta.json')), 'and not written into the other');
  assert.match(updateLines(done).join('\n'), /beta: lowered b 5 → 2 \(.*system-baseline\/beta\.json rewritten\)/);

  writeBaseline(system, 'alpha', { a: 3 });
  assert.deepEqual(listTools(dirs), ['alpha', 'beta'], 'a name in both folders is listed once');
  const both = judgeTool('alpha', { reportDir, baselineDir: dirs });
  assert.equal(both.state, 'invalid');
  assert.equal(both.failed, true);
  assert.match(both.reason, /alpha\.json is in 2 baseline folders/);
  assert.equal(verdict({ reportDir, baselineDir: dirs }).verdict, 'FAILED');
});

test('rt-jscpd: the app installs jscpd, the system names what it scans', async () => {
  const file = (name) => path.join(root, SYSTEM_DIR, name);
  const report = {
    duplicates: [{ lines: 7, tokens: 60, firstFile: { name: file('train/a.mjs'), start: 3 }, secondFile: { name: file('quality/b.mjs'), start: 40 } }],
    statistics: { total: { sources: 2, lines: 100, clones: 1, duplicatedLines: 7, duplicatedTokens: 60, percentage: 7 } },
  };
  const { ctx, calls } = standIn((args) => {
    const out = valueAfter(args, '--output');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'jscpd-report.json'), JSON.stringify(report));
  });
  const got = await rtJscpd(ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, path.join(root, product().appDir, 'node_modules', '.bin', 'jscpd'));
  assert.equal(calls[0].cwd, SYSTEM_DIR);
  assert.equal(valueAfter(calls[0].args, '--config'), '.jscpd.json');
  assert.equal(got.version, '9.9.9');
  assert.deepEqual(got.metrics, { percentage: 7 });
  assert.deepEqual(
    got.findings.filter((f) => f.rule === 'duplicated-lines').map((f) => [f.file, f.line, f.count]),
    [[`${systemPrefix()}train/a.mjs`, 3, 7], [`${systemPrefix()}quality/b.mjs`, 40, 0]]
  );
  assert.deepEqual(
    got.findings.filter((f) => f.rule === 'duplicated-tokens').map((f) => [f.file, f.line, f.count]),
    [[`${systemPrefix()}train/a.mjs`, 3, 60], [`${systemPrefix()}quality/b.mjs`, 40, 0]]
  );

  const broken = standIn(() => {}, 2);
  await assert.rejects(rtJscpd(broken.ctx), (e) => e.message.includes(`jscpd exited 2: run it with --config .jscpd.json in ${SYSTEM_DIR}`));
});

test('rt-max-lines: one finding per long file, and a suppression is counted, not hidden', async () => {
  const results = [
    { filePath: path.join(root, SYSTEM_DIR, 'train/big.mjs'), messages: [{ ruleId: 'max-lines', severity: 1, line: 801 }], suppressedMessages: [] },
    { filePath: path.join(root, SYSTEM_DIR, 'train/hid.mjs'), messages: [], suppressedMessages: [{ ruleId: 'max-lines' }] },
    { filePath: path.join(root, SYSTEM_DIR, 'train/ok.mjs'), messages: [] },
  ];
  const { ctx, calls } = standIn((args) => fs.writeFileSync(valueAfter(args, '--output-file'), JSON.stringify(results)), 0);
  const got = await rtMaxLines(ctx);
  assert.equal(calls[0].cmd, path.join(root, product().appDir, 'node_modules', '.bin', 'eslint'));
  assert.equal(calls[0].cwd, SYSTEM_DIR);
  assert.equal(calls[0].args[0], '.');
  assert.ok(calls[0].args.includes('--no-inline-config'), 'inline configuration is off for the run (#1385)');
  assert.deepEqual(got.metrics, { files: 3 });
  assert.deepEqual(got.findings, [
    { rule: 'max-lines', severity: 'warning', file: `${systemPrefix()}train/big.mjs`, line: 801 },
    { rule: 'max-lines', count: 0 },
    { rule: 'suppressed-max-lines', count: 1 },
  ]);

  await assert.rejects(rtMaxLines(standIn(() => {}, 2).ctx), /eslint exited 2/);
});

test("the system's configs carry the app's thresholds over the system's own folder", { skip: notHeld(`${product().appDir}/eslint.config.cjs`) }, () => {
  const mine = JSON.parse(read(`${SYSTEM_DIR}/.jscpd.json`));
  const app = JSON.parse(read(`${product().appDir}/.jscpd.json`));
  assert.deepEqual([mine.minTokens, mine.minLines, mine.failOnEmpty], [app.minTokens, app.minLines, true]);
  assert.deepEqual(mine.path, ['.']);
  assert.ok(mine.ignore.includes('**/test/**'));
  const limit = /'max-lines': \['warn', \{ max: 800, skipBlankLines: true, skipComments: true \}\]/;
  const eslintConfig = read(`${SYSTEM_DIR}/eslint.config.mjs`);
  assert.match(eslintConfig, limit);
  assert.match(eslintConfig, /noInlineConfig: true/, 'no comment turns the rule off (#1385)');
  const appLimit = /'max-lines': \['(warn|error)', \{ max: 800, skipBlankLines: true, skipComments: true \}\]/;
  assert.match(read(`${product().appDir}/eslint.config.cjs`), appLimit, "the app's limit is the same");
  assert.deepEqual([...eslintConfig.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]), ['./lib/strip-types.mjs'], 'the system installs nothing: its config imports its helper alone');
  assert.match(read('docs/designs/quality-metrics.md'), /rt-jscpd/);
  assert.match(read('docs/designs/quality-metrics.md'), /rt-max-lines/);
});

test('rt-max-lines: an inline config or disable comment on a long file is still counted (real ESLint)', async () => {
  const fixture = scratch('rt-inline-');
  fs.copyFileSync(path.join(root, SYSTEM_DIR, 'eslint.config.mjs'), path.join(fixture, 'eslint.config.mjs'));
  fs.mkdirSync(path.join(fixture, 'lib'));
  fs.copyFileSync(path.join(root, SYSTEM_DIR, 'lib/strip-types.mjs'), path.join(fixture, 'lib/strip-types.mjs'));
  const long = (directive) => `${directive}\n${Array.from({ length: 900 }, (_, i) => `export const v${i} = ${i};`).join('\n')}\n`;
  fs.writeFileSync(path.join(fixture, 'off.mjs'), long('/* eslint max-lines: off */'));
  fs.writeFileSync(path.join(fixture, 'disabled.mjs'), long('/* eslint-disable max-lines */'));
  fs.writeFileSync(path.join(fixture, 'short.mjs'), 'export const short = 1;\n');

  const tmp = scratch('rt-inline-out-');
  const ctx = context({ tool: 'rt-max-lines', root, tmp });
  const exec = ctx.exec;
  ctx.exec = (cmd, args, options) => exec(cmd, args, { ...options, cwd: fixture });
  const got = await rtMaxLines(ctx);
  assert.deepEqual(got.metrics, { files: 5 }, 'the three, the config and its helper');
  const byRule = (rule) => got.findings.filter((f) => f.rule === rule);
  assert.deepEqual(byRule('max-lines').filter((f) => f.count !== 0).map((f) => path.basename(f.file)).sort(), ['disabled.mjs', 'off.mjs']);
  assert.deepEqual(byRule('suppressed-max-lines'), [{ rule: 'suppressed-max-lines', count: 0 }]);
  assert.deepEqual(got.findings.map((f) => f.rule).sort(), ['max-lines', 'max-lines', 'max-lines', 'suppressed-max-lines'], 'its own 0 (#2589), and nothing about the comments themselves');
});
