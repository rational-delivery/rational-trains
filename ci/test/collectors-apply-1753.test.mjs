// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { NO_COVERAGE, notApplicable, runStage, SYSTEM_ONLY_REASON, tally } from '../static/run.mjs';
import { formatBaseline, listTools, verdict } from '../static/ratchet.mjs';
import { CONFIG_FILE, LOCKFILES, lockfileAt, lockfileChanges, lockfilePackages, run as osv } from '../static/osv.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { copySystem, notHeld } from './fixtures/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tree = (files) => {
  const dir = tmp('rt-1753-');
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
};

test('#1753 FROM_ROOT: a repository without the file reads "not applicable", naming it', async () => {
  const tools = {
    config: "['.tool.yml']",
    present: "['here.yml']",
    either: "[['a.lock', 'here.lock']]",
    neither: "[['a.lock', 'b.lock']]",
    both: "['.tool.yml']",
    broken: "'.tool.yml'",
  };
  const dir = tree({ 'app/package.json': '{}', 'here.yml': '', 'here.lock': '' });
  const staticDir = path.join(dir, 'static');
  const baselineDir = path.join(staticDir, 'baseline');
  fs.mkdirSync(baselineDir, { recursive: true });
  for (const [tool, from] of Object.entries(tools)) {
    const app = tool === 'both' ? "export const FROM_APP = ['some-linter'];\n" : '';
    fs.writeFileSync(path.join(staticDir, `${tool}.mjs`), `${app}export const FROM_ROOT = ${from};\nexport async function run() { return { version: '1', findings: [] }; }\n`);
    fs.writeFileSync(path.join(baselineDir, `${tool}.json`), JSON.stringify({ tool, mode: 'enforce', rules: {} }));
  }
  const reportDir = path.join(dir, 'report');
  const results = Object.fromEntries((await runStage({ root: dir, staticDir, baselineDir, reportDir, appDir: 'app', log: () => {} })).map((r) => [r.tool, r]));
  assert.deepEqual([results.config.status, results.config.reason], ['not applicable', 'the repository has no .tool.yml']);
  assert.deepEqual([results.neither.status, results.neither.reason], ['not applicable', 'the repository has no a.lock or b.lock']);
  assert.equal(results.both.reason, 'the app (app) does not install some-linter; the repository has no .tool.yml');
  for (const tool of ['present', 'either']) assert.equal(results[tool].status, 'ok', tool);
  assert.equal(results.broken.status, 'did not run');
  assert.match(results.broken.reason, /FROM_ROOT/);
  const removed = Object.fromEntries((await runStage({ root: dir, staticDir, baselineDir, reportDir, appDir: 'app', log: () => {}, changed: { files: [], removed: ['.tool.yml', 'b.lock'] } })).map((r) => [r.tool, r]));
  assert.deepEqual([removed.config.status, removed.config.reason], ['did not run', 'this branch removed .tool.yml, which config cannot run without']);
  assert.deepEqual([removed.neither.status, removed.neither.reason], ['did not run', 'this branch removed b.lock, which neither cannot run without']);
  assert.equal(verdict({ reportDir, baselineDir, release: true }).tools.find((t) => t.tool === 'config').failed, true);
});

// protects: a tool with nothing to read called failed for the machine it is on, or one that only the cloud runs gone quiet here
test('[2649-76f4f3] on this machine a cloud-only tool with nothing to read is not applicable, and one that applies still says why it is not run here', async () => {
  for (const [files, said] of [[{}, ['not applicable', 'the repository has no a.lock']], [{ 'a.lock': '' }, ['did not run', 'the network is the cloud run’s']]]) {
    const dir = tree({ ...files, 'package.json': '{}', 'static/tele.mjs': "export const FROM_ROOT = ['a.lock'];\nexport const NOT_LOCAL = 'the network is the cloud run’s';\nexport async function run() { return { version: '1', findings: [] }; }\n", 'baseline/tele.json': formatBaseline({ tool: 'tele', mode: 'report', rules: {}, reportOnly: {} }) });
    const [r] = await runStage({ root: dir, staticDir: path.join(dir, 'static'), baselineDir: [path.join(dir, 'baseline')], reportDir: path.join(dir, 'report'), appDir: '.', changed: null, local: true, log: () => {} });
    assert.deepEqual([r.status, r.reason], said);
  }
});

test('[2601-ea714c] #1753 the blank product: every tool is not applicable, with its reason, and the release passes, not measured', () => {
  const scratch = tmp('rt-1753-blank-');
  const product = path.join(scratch, 'product');
  fs.cpSync(path.join(here, 'fixtures/blank-product'), product, { recursive: true });
  copySystem(path.join(product, 'rational-trains'));
  fs.mkdirSync(path.join(scratch, 'home'));
  const baselineDir = path.join(product, '.rational/baseline');
  fs.mkdirSync(baselineDir, { recursive: true });
  for (const tool of ['crapper', 'depcruise', 'deps', 'eslint', 'gitleaks', 'jscpd', 'knip', 'mutator', 'osv', 'semgrep']) fs.writeFileSync(path.join(baselineDir, `${tool}.json`), formatBaseline({ tool, mode: 'report', note: null, rules: {}, reportOnly: {} }));
  const reportDir = path.join(product, 'report');
  const env = { PATH: process.env.PATH ?? '', HOME: path.join(scratch, 'home'), ...NAMES_ENV, RT_STATIC_MISSING: 'fail', RT_STATIC_BASELINES: '.rational/baseline' };
  for (const pass of [[], ['--after-tests']]) {
    const out = spawnSync(process.execPath, ['rational-trains/ci/static/run.mjs', '--report', reportDir, ...pass], { cwd: product, env, encoding: 'utf8', timeout: 60_000 });
    assert.equal(out.status, 0, out.stderr);
  }
  const tools = listTools(baselineDir);
  const results = Object.fromEntries(tools.map((tool) => [tool, JSON.parse(fs.readFileSync(path.join(reportDir, 'static', `${tool}.json`), 'utf8'))]));
  for (const [tool, r] of Object.entries(results)) assert.deepEqual([r.status, r.total, typeof r.reason], ['not applicable', null, 'string'], tool);
  assert.equal(results.osv.reason, 'the repository has no pnpm-lock.yaml or package-lock.json or npm-shrinkwrap.json or yarn.lock');
  assert.equal(results.semgrep.reason, 'the repository has no .semgrep.yml');
  assert.equal(results.gitleaks.reason, 'the repository has no .gitleaks.toml');
  assert.equal(results.knip.reason, 'the app (.) does not install knip; the repository has no knip.config.mjs');
  assert.equal(results.eslint.reason, 'the app (.) does not install eslint, eslint-plugin-sonarjs');
  assert.equal(results.deps.reason, 'the repository has no pnpm-lock.yaml or package-lock.json');
  assert.match(results.depcruise.reason, /\.dependency-cruiser\.cjs$/);
  for (const tool of ['crapper', 'mutator']) assert.equal(results[tool].reason, NO_COVERAGE, `${tool} waits for the tests, and the blank product has no coverage`);
  const release = verdict({ reportDir, baselineDir, release: true, missing: 'fail' });
  assert.deepEqual([release.verdict, release.counts.notApplicable, release.counts.didNotRun ?? 0], ['NOT MEASURED', tools.length, 0], '#745: a tool that cannot apply is never "not installed", under fail too');
});

test('#1753 the first product: every tool applies, and the file-bound ones say which files', { skip: notHeld('pnpm-lock.yaml') }, async () => {
  const declares = [];
  for (const tool of listTools()) {
    const adapter = await import(pathToFileURL(path.join(systemRoot(), 'ci/static', `${tool}.mjs`)).href);
    assert.equal(await notApplicable(tool), adapter.SYSTEM_ONLY ? SYSTEM_ONLY_REASON : null, `${tool} applies to the first product`);
    if (adapter.FROM_ROOT) declares.push(tool);
  }
  assert.deepEqual(declares.sort(), ['depcruise', 'deps', 'gitleaks', 'jscpd', 'knip', 'osv', 'semgrep']);
  assert.equal(lockfileAt(root), LOCKFILES.pnpm);
});

const NPM_LOCK = `${JSON.stringify(
  {
    name: 'p',
    lockfileVersion: 3,
    packages: {
      '': { name: 'p', version: '1.0.0' },
      'packages/w': { name: 'w', version: '2.0.0' },
      'node_modules/@scope/tool': { version: '1.2.3' },
      'node_modules/left-pad': { version: '1.3.0' },
      'node_modules/@scope/tool/node_modules/left-pad': { version: '1.3.0' },
      'node_modules/local': { resolved: 'packages/local', link: true },
      'node_modules/fast': { name: 'lodash', version: '4.17.21' },
    },
  },
  null,
  2
)}\n`;
const lineOf = (text, key) => text.split('\n').findIndex((l) => l.includes(`"${key}"`)) + 1;

test('#1753 osv reads an npm product: package-lock.json', async () => {
  const lock = lockfilePackages(NPM_LOCK, LOCKFILES.npm);
  assert.deepEqual([...lock.lines], [
    ['@scope/tool@1.2.3', lineOf(NPM_LOCK, 'node_modules/@scope/tool')],
    ['left-pad@1.3.0', lineOf(NPM_LOCK, 'node_modules/left-pad')],
    ['lodash@4.17.21', lineOf(NPM_LOCK, 'node_modules/fast')],
  ]);
  assert.equal(lock.plain, 3, 'an alias under its own name, as the scanner names it');
  assert.deepEqual(lockfileChanges(NPM_LOCK, NPM_LOCK.replace('"1.3.0"', '"1.3.1"'), LOCKFILES.npm), ['left-pad@1.3.1']);
  assert.throws(() => lockfilePackages('{"packages":{}}', LOCKFILES.npm), /package-lock\.json has no "packages"/);

  const dir = tree({ [LOCKFILES.npm]: NPM_LOCK, [CONFIG_FILE]: '', 'supabase/functions/.keep': '', 'functions/.keep': '' });
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push(args);
    if (args[0] === '--version') return { code: 0, signal: null, stdout: 'osv-scanner version: 2.6.0\n', stderr: '' };
    const lockfilePath = args[args.indexOf('--lockfile') + 1];
    const packages = [
      { package: { name: '@scope/tool', version: '1.2.3', ecosystem: 'npm' } },
      { package: { name: 'lodash', version: '4.17.21', ecosystem: 'npm' } },
      { package: { name: 'left-pad', version: '1.3.0', ecosystem: 'npm' }, groups: [{ ids: ['GHSA-high-high-high'], aliases: [], max_severity: '7.5' }], vulnerabilities: [{ id: 'GHSA-high-high-high' }] },
    ];
    fs.writeFileSync(args[args.indexOf('--output-file') + 1], JSON.stringify({ results: [{ source: { path: lockfilePath, type: 'lockfile' }, packages }] }));
    return { code: 1, signal: null, stdout: '', stderr: '' };
  };
  const result = await osv({ root: dir, tmp: tree({}), rel: (file) => file, exec });
  assert.equal(calls.find((args) => args[0] === 'scan')[calls.find((args) => args[0] === 'scan').indexOf('--lockfile') + 1], path.join(dir, LOCKFILES.npm));
  assert.deepEqual(tally(result.findings).rules.high.places, [`package-lock.json:${lineOf(NPM_LOCK, 'node_modules/left-pad')}`]);
  assert.equal(result.metrics.packages, 3);

  fs.writeFileSync(path.join(dir, LOCKFILES.pnpm), '');
  assert.throws(() => lockfileAt(dir), /both pnpm-lock\.yaml and package-lock\.json/);
});
