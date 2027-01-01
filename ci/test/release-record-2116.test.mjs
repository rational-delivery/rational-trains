import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { copySystem } from './fixtures/product.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { loadSettings, REGISTRY } from '../../lib/settings.mjs';

const BRANCH = 'train/0.5.1';
const ANCHOR = '<!-- new entries go directly below this line -->\n';
const BASELINE = 'baseline/eslint.json';
const RECORD_FILES = ['docs/quality.md', 'docs/gate.txt'];
const PRODUCT_FILES = ['VERSION', 'package.json', 'CHANGELOG.md', 'docs/whats-new.md', 'docs/generated.json'];
const SYSTEM_FILES = ['rational-trains/VERSION', 'rational-trains/.claude-plugin/plugin.json', 'rational-trains/CHANGELOG.md'];
const FRAGMENTS = ['changelog.d/2116.md', 'rational-trains/changelog.d/615.md'];
const COMMAND = 'node scripts/record.mjs';

const RECORD_SCRIPT = String.raw`
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const mode = process.argv[2];
const recordFiles = ['docs/quality.md', 'docs/gate.txt'];
if (mode === '--check') {
  const record = JSON.parse(fs.readFileSync(recordFiles[0], 'utf8'));
  assert.match(record.head, /^[a-f0-9]{40}$/);
  const allowed = new Set([...record.allowance, ...recordFiles]);
  const changed = git('diff', '--name-only', record.head, 'HEAD').split('\n').filter(Boolean);
  assert.ok(changed.length > 0);
  assert.deepEqual(changed.filter((file) => !allowed.has(file)), [], 'every post-record release write must be allowed');
  assert.equal(record.tree, git('rev-parse', record.head + '^{tree}'));
  console.log('record check passed');
} else if (mode === 'fail') {
  for (let i = 1; i <= 30; i++) console.log('record-line-' + i);
  console.error('record-final-stderr');
  process.exitCode = 23;
} else if (mode === 'timeout') {
  console.log('record-still-running');
  setInterval(() => {}, 1000);
} else if (mode === 'forbidden') {
  fs.appendFileSync(process.argv[3], '\nrecord must not write here\n');
} else if (mode !== 'empty') {
  assert.equal(process.env.RT_RECORD_COMMIT, git('rev-parse', 'HEAD'));
  const record = {
    head: process.env.RT_RECORD_COMMIT,
    tree: git('rev-parse', 'HEAD^{tree}'),
    allowance: (process.env.RT_RELEASE_FILES || '').split(' ').filter(Boolean),
    version: fs.readFileSync('VERSION', 'utf8'),
    baseline: fs.readFileSync('baseline/eslint.json', 'utf8'),
    fragments: ['changelog.d/2116.md', 'rational-trains/changelog.d/615.md', 'changelog.d/616.md'].filter((f) => fs.existsSync(f)),
    secrets: ['GH_TOKEN', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY'].filter((name) => Boolean(process.env[name])),
    cwd: fs.realpathSync(process.cwd()),
  };
  fs.writeFileSync(recordFiles[0], JSON.stringify(record) + '\n');
  fs.writeFileSync(recordFiles[1], record.head + '\n');
  console.log('record output saved');
}
`;

const RUN_RELEASE = String.raw`
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { trainRelease } from './rational-trains/train/train-release.mjs';
const options = JSON.parse(process.argv[1]);
const calls = [], lines = [], writes = [];
const sh = (command, args, extra = {}) => {
  calls.push([command, ...args]);
  if (command === 'gh') {
    if (args[0] !== 'pr' || !['list', 'create', 'edit'].includes(args[1])) throw new Error('unexpected forge call: ' + args.join(' '));
    return args[1] === 'list' ? '[]' : 'https://github.com/fixture/product/pull/28\n';
  }
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...extra });
};
const lowerImpl = ({ commit, write }) => {
  if (write !== false) throw new Error('baseline planning must not write');
  if (commit !== sh('git', ['rev-parse', 'HEAD']).trim()) throw new Error('wrong baseline head');
  const before = JSON.parse(fs.readFileSync('baseline/eslint.json', 'utf8')).rules.warnings;
  return {
    run: 'fixture-run', files: ['baseline/eslint.json'], didNotRun: [], above: [], invalid: [],
    lowered: [{ tool: 'eslint', rule: 'warnings', before, after: before - 1 }],
    writes: [['baseline/eslint.json', JSON.stringify({ rules: { warnings: before - 1 } }) + '\n']],
  };
};
try {
  const out = await trainRelease({
    train: 12, dryRun: options.dryRun, sh, lowerImpl,
    readTrainImpl: () => ({ title: 'Release record', cars: [2116, 615, 616], body: [
      '**Short name:** Record', '**Version:** 0.5.1', '',
      '| # | car |', '|---|---|', '| 1 | #2116: product record |', '| 2 | #615: system fix |', '| 3 | #616: late fix |', '',
      "## What's new", '', 'A release with a gate record.',
    ].join('\n') }),
    today: () => '2026-12-05', log: (line) => lines.push(line),
    writeFile: (file, text) => { writes.push(file); fs.writeFileSync(file, text); },
    textCheck: { check: null, by: 'none' },
  });
  fs.writeSync(1, JSON.stringify({ error: null, out, calls, lines, writes }));
} catch (error) {
  fs.writeSync(1, JSON.stringify({ error: String(error.message), calls, lines, writes }));
}
`;

function fixture(t, command = `${COMMAND} success`) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-record-2116-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const work = path.join(dir, 'work');
  const home = path.join(dir, 'home');
  fs.mkdirSync(work);
  fs.mkdirSync(home);
  const env = {
    ...NAMES_ENV, PATH: process.env.PATH, HOME: home, TEST_REAL_HOME: home,
    RT_QUALITY_OFF: '1', RT_LEASES_OFF: '1', RT_LEDGER_OFF: '1',
    RT_PRODUCT_ROOT: work, RT_STEP_CEILING_MIN: '1',
    GH_TOKEN: 'synthetic-record-test-gh', OPENAI_API_KEY: 'synthetic-record-test-openai', ANTHROPIC_API_KEY: 'synthetic-record-test-anthropic',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_DATE: '2026-12-05T12:00:00Z', GIT_COMMITTER_DATE: '2026-12-05T12:00:00Z',
  };
  if (command != null) env.RT_RELEASE_RECORD = command;
  const g = (...args) => execFileSync('git', args, { cwd: work, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const w = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
    fs.writeFileSync(path.join(work, file), text);
  };
  const read = (file) => fs.readFileSync(path.join(work, file), 'utf8');
  const runtime = new Set(['lib', 'train', 'quality', 'ci', 'cloud-reviewer', 'move', 'prompts', 'settings.defaults.conf', 'VERSION', 'package.json']);
  copySystem(path.join(work, 'rational-trains'), { tests: false, skip: (rel) => Boolean(rel) && !runtime.has(rel.split('/')[0]) });
  execFileSync('git', ['init', '-q', '--bare', path.join(dir, 'origin.git')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'Release record fixture');
  g('config', 'user.email', 'fixture@example.invalid');
  g('config', 'core.hooksPath', '/dev/null');
  w('.gitignore', '.rational-trains/\n.gstack/\n');
  w('rational-trains.product.conf', [
    'RT_VERSION_LINE=0.5', 'RT_VERSION_FILE=VERSION', 'RT_VERSION_MANIFEST=package.json',
    'RT_NOTES_CHANGELOG=CHANGELOG.md', 'RT_NOTES_CLIENT=docs/whats-new.md',
    'RT_NOTES_GENERATE=node scripts/generate.mjs', 'RT_NOTES_GENERATED=docs/generated.json',
    'RT_RELEASE_TEXT_CHECK=none', 'RT_STATIC_BASELINES=baseline', '',
  ].join('\n'));
  w('VERSION', '0.5.0.0\n');
  w('package.json', '{"name":"fixture","version":"0.5.0"}\n');
  w('CHANGELOG.md', `# Changelog\n\n${ANCHOR}\n## 0.5.0.0 — 2026-12-04\n\n- Before.\n`);
  w('docs/whats-new.md', '<!--\n  fixture notes\n-->\n\n## 0.5.0.0\n\nBefore.\n');
  w('docs/generated.json', '["0.5.0.0"]\n');
  w('docs/quality.md', 'No release record yet.\n');
  w(BASELINE, '{"rules":{"warnings":9}}\n');
  w('scripts/generate.mjs', "import fs from 'node:fs'; fs.writeFileSync('docs/generated.json', JSON.stringify([fs.readFileSync('VERSION', 'utf8').trim()]) + '\\n');\n");
  w('scripts/record.mjs', RECORD_SCRIPT);
  w('changelog.d/README.md', 'Product fragments.\n');
  w('rational-trains/VERSION', '1.0.0\n');
  w('rational-trains/.claude-plugin/plugin.json', '{"name":"rational-trains","version":"1.0.0"}\n');
  w('rational-trains/CHANGELOG.md', `# System changelog\n\n${ANCHOR}\n## 1.0.0 — 2026-12-04\n\n- Before.\n`);
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('remote', 'add', 'origin', path.join(dir, 'origin.git'));
  g('push', '-q', 'origin', 'main');
  g('checkout', '-qb', BRANCH);
  w(FRAGMENTS[0], '**Change:** feature\n\n- A product thing.\n');
  w(FRAGMENTS[1], '**Change:** fix\n\n- A system fix.\n');
  g('add', '-A');
  g('commit', '-qm', 'cars');
  g('push', '-q', 'origin', BRANCH);
  const run = (options = {}) => {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', RUN_RELEASE, JSON.stringify(options)], { cwd: work, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 80_000 });
    assert.equal(child.error, undefined, `release fixture must finish: ${child.error}`);
    assert.equal(child.status, 0, `release fixture must load and return a result: ${child.stderr}`);
    assert.ok(child.stdout, `release fixture must return its result: ${child.stderr}`);
    return JSON.parse(child.stdout);
  };
  return { dir, work, home, env, g, w, read, run, head: g('rev-parse', 'HEAD').trim() };
}

function checkRecord(r, head, fragments, systemFiles = SYSTEM_FILES) {
  const text = r.g('show', 'HEAD:docs/quality.md');
  assert.ok(text.startsWith('{'), 'the release commit must contain the command\'s record');
  const record = JSON.parse(text);
  assert.equal(record.head, head);
  assert.equal(record.cwd, r.work);
  assert.equal(record.tree, r.g('rev-parse', `${head}^{tree}`).trim());
  assert.deepEqual(record.secrets, [], 'the record command inherits no credentials');
  for (const file of [...PRODUCT_FILES, ...systemFiles, BASELINE, ...fragments]) {
    assert.ok(record.allowance.includes(file), `RT_RELEASE_FILES must include ${file}`);
  }
  assert.equal(record.allowance.some((file) => RECORD_FILES.includes(file)), false, 'record outputs are separate from release writes');
  assert.equal(r.g('show', 'HEAD:docs/gate.txt'), `${head}\n`, 'an untracked record output is committed too');
  assert.equal(r.g('status', '--porcelain'), '');
  const checked = spawnSync(process.execPath, ['scripts/record.mjs', '--check'], { cwd: r.work, env: r.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(checked.status, 0, `the gate must accept the completed release tree: ${checked.stderr}`);
  return record;
}

test('[2116-bad6ed] RT_RELEASE_RECORD is a project product fact accepting a command or none', (t) => {
  const entry = REGISTRY.find((item) => item.variable === 'RT_RELEASE_RECORD');
  assert.ok(entry, 'the product must be able to configure its release record');
  assert.equal(entry.productFact, true);
  assert.deepEqual(entry.levels, ['project']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-record-setting-2116-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const value of [`${COMMAND} success`, 'none']) {
    fs.writeFileSync(path.join(dir, 'rational-trains.product.conf'), `RT_RELEASE_RECORD=${value}\n`);
    const settings = loadSettings({ env: {}, root: null, localDir: null, repoRoot: dir });
    assert.equal(settings.get(entry.key), value);
  }
});

test('[2116-bad6ed] the product record is made at the released head and ships with all release writes', (t) => {
  const r = fixture(t);
  const result = r.run();
  assert.equal(result.error, null);
  const record = checkRecord(r, r.head, FRAGMENTS);
  assert.equal(record.version, '0.5.0.0\n', 'record before VERSION is written');
  assert.equal(record.baseline, '{"rules":{"warnings":9}}\n', 'record before the baseline is lowered');
  assert.deepEqual(record.fragments, FRAGMENTS, 'record before fragments are consumed');
  assert.deepEqual(JSON.parse(r.read(BASELINE)).rules, { warnings: 8 });
  for (const file of FRAGMENTS) assert.equal(fs.existsSync(path.join(r.work, file)), false);
  assert.equal(r.g('rev-parse', 'HEAD^').trim(), r.head, 'one release commit includes the record');
  assert.equal(r.g('rev-parse', 'HEAD').trim(), r.g('rev-parse', `origin/${BRANCH}`).trim());
  const changed = r.g('diff', '--name-only', 'HEAD^', 'HEAD').trim().split('\n');
  assert.deepEqual(changed.sort(), [...PRODUCT_FILES, ...SYSTEM_FILES, BASELINE, ...FRAGMENTS, ...RECORD_FILES].sort());
  const recordLine = result.lines.find((line) => line.startsWith("== the product's record (RT_RELEASE_RECORD): "));
  assert.ok(recordLine?.endsWith(`, of ${r.head}`), result.lines.join('\n'));
  for (const file of RECORD_FILES) assert.ok(recordLine.includes(file));
  const pr = result.calls.find((call) => call[0] === 'gh' && call[2] === 'create');
  const body = pr[pr.indexOf('--body') + 1];
  assert.ok(body.indexOf(r.head) > body.indexOf('**Static baselines**'), 'the PR names the recorded head under the baselines');
  for (const file of RECORD_FILES) assert.ok(body.includes(file), body);
  assert.ok(r.read('CHANGELOG.md').includes('- A product thing.'));
  assert.doesNotMatch(r.read('CHANGELOG.md'), /\*\*Change:\*\*/, '[2113-af394b] product fragments keep their bullets without the kind line');
});

test('[2116-bad6ed] a dry run names the record command and head without running or writing it', (t) => {
  const r = fixture(t, `${COMMAND} fail`);
  const result = r.run({ dryRun: true });
  assert.equal(result.error, null);
  assert.ok(result.lines.includes(`== would run RT_RELEASE_RECORD (${COMMAND} fail) on ${r.head}`), result.lines.join('\n'));
  assert.deepEqual(result.writes, []);
  assert.equal(r.read('docs/quality.md'), 'No release record yet.\n');
  assert.equal(r.g('rev-parse', 'HEAD').trim(), r.head);
  assert.equal(r.g('status', '--porcelain'), '');
  assert.equal(result.calls.some((call) => call[0] === 'gh'), false);
});

for (const [mode, reason] of [
  ['fail', /\b23\b/], ['empty', /nothing|no (?:file|change)|did not (?:write|change)/i],
  ...[...PRODUCT_FILES, 'changelog.d/999.md'].map((file) => [`forbidden ${file}`, new RegExp(file.replaceAll('.', '\\.'))]),
  ['timeout', /timed?\s*out|timeout|\b124\b|ceiling/i],
]) {
  test(`[2116-68a6e8] a record command that ${mode} stops before the release writes or commits`, (t) => {
    const r = fixture(t, `${COMMAND} ${mode}`);
    const before = Object.fromEntries([...PRODUCT_FILES, ...SYSTEM_FILES, BASELINE, ...FRAGMENTS].map((file) => [file, r.read(file)]));
    const result = r.run();
    assert.ok(result.error, 'the record must refuse this release');
    const diagnostic = [result.error, ...result.lines].join('\n');
    assert.match(diagnostic, /RT_RELEASE_RECORD/);
    assert.match(diagnostic, reason);
    assert.deepEqual(result.writes, [], 'no release write happens after a failed record');
    assert.equal(r.g('rev-parse', 'HEAD').trim(), r.head);
    assert.equal(r.g('rev-parse', `origin/${BRANCH}`).trim(), r.head);
    assert.equal(result.calls.some((call) => call[0] === 'git' && ['add', 'rm', 'commit', 'push'].includes(call[1])), false);
    assert.equal(result.calls.some((call) => call[0] === 'gh'), false);
    const forbidden = mode.startsWith('forbidden ') ? mode.slice('forbidden '.length) : null;
    for (const [file, text] of Object.entries(before)) if (file !== forbidden) assert.equal(r.read(file), text, `${file} stays unwritten`);
    if (mode === 'fail' || mode === 'timeout') {
      assert.match(diagnostic, /\d+(?:\.\d+)?\s*(?:s\b|seconds?\b)/i, 'failure names elapsed seconds');
      assert.match(diagnostic, /log/i);
      const lastLine = mode === 'fail' ? 'record-final-stderr' : 'record-still-running';
      assert.ok(diagnostic.includes(lastLine), 'failure includes the command\'s last output');
      if (mode === 'fail') for (let i = 12; i <= 30; i++) assert.ok(diagnostic.includes(`record-line-${i}`), `last twenty lines include ${i}`);
      const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
      const logs = [r.home, path.join(r.work, '.rational-trains'), path.join(r.work, '.gstack')].filter((dir) => fs.existsSync(dir)).flatMap(walk);
      assert.ok(logs.some((file) => fs.readFileSync(file, 'utf8').includes(lastLine)), 'the output survives in a state log');
    }
  });
}

test('[2116-9a21fe] unset and none produce identical release trees with no record writes', (t) => {
  const trees = [];
  for (const setting of [null, 'none']) {
    const r = fixture(t, setting);
    const result = r.run();
    assert.equal(result.error, null);
    assert.equal(r.read('docs/quality.md'), 'No release record yet.\n');
    assert.equal(fs.existsSync(path.join(r.work, 'docs/gate.txt')), false);
    const changed = r.g('diff', '--name-only', 'HEAD^', 'HEAD').trim().split('\n').sort();
    assert.deepEqual(changed, [...PRODUCT_FILES, ...SYSTEM_FILES, BASELINE, ...FRAGMENTS].sort());
    trees.push(changed.map((file) => [file, fs.existsSync(path.join(r.work, file)) ? r.read(file) : null]));
  }
  assert.deepEqual(trees[0], trees[1], 'every released byte and consumed fragment is the same');
});

test('[2116-f1e6b0] a late car records its new head and permits the lowered baseline and consumed note', (t) => {
  const r = fixture(t);
  assert.equal(r.run().error, null);
  r.g('checkout', '-qb', 'fix/616-late');
  r.w('changelog.d/616.md', '**Change:** fix\n\n- A late product fix.\n');
  r.w('src/late.mjs', 'export const late = true;\n');
  r.g('add', '-A');
  r.g('commit', '-qm', 'late car');
  r.g('checkout', '-q', BRANCH);
  r.g('merge', '-q', '--no-ff', 'fix/616-late', '-m', 'Merge pull request #900 from fixture/fix/616-late', '-m', 'Late fix (#616)');
  r.g('push', '-q', 'origin', BRANCH);
  const head = r.g('rev-parse', 'HEAD').trim();
  const dry = r.run({ dryRun: true });
  assert.equal(dry.error, null);
  assert.ok(dry.lines.includes(`== would run RT_RELEASE_RECORD (${COMMAND} success) on ${head}`));
  const result = r.run();
  assert.equal(result.error, null);
  const record = checkRecord(r, head, ['changelog.d/616.md'], []);
  assert.equal(record.baseline, '{"rules":{"warnings":8}}\n');
  assert.deepEqual(record.fragments, ['changelog.d/616.md']);
  assert.equal(r.read('VERSION'), '0.5.1.0\n');
  assert.equal(r.g('rev-parse', 'HEAD^').trim(), head);
  assert.deepEqual(JSON.parse(r.read(BASELINE)).rules, { warnings: 7 });
  assert.ok(r.read('CHANGELOG.md').includes('- A late product fix.'));
  assert.doesNotMatch(r.read('CHANGELOG.md'), /\*\*Change:\*\*/, '[2113-1bb3ee] late product notes drop their kind line');
});

for (const [branch, title] of [
  ['fix/12-record', 'Gate record (#2116)'],
  ['fix/record', 'Gate record (#12)'],
  ['fix/record', '#12 Gate record'],
]) {
  test(`[2116-5bf026] the queue holds the train itself from ${branch}, ${title}`, async () => {
    const calls = [];
    const head = 'a'.repeat(40), base = 'b'.repeat(40);
    const revParse = (args) => {
      if (args.includes('MERGE_HEAD')) throw new Error('no merge in progress');
      if (args.includes('--git-path')) return '';
      return args.includes('--abbrev-ref') ? `${branch}\n` : `${head}\n`;
    };
    const sh = (command, args) => {
      calls.push([command, ...args]);
      if (command === 'git') {
        if (args[0] === 'status' || args[0] === 'fetch') return '';
        if (args[0] === 'rev-parse') return revParse(args);
        if (args[0] === 'merge-base') return `${base}\n`;
        if (args[0] === 'diff') return 'M\tdocs/quality.md\n';
      }
      if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ headRefName: branch, headRefOid: head, title });
      if (command === 'gh' && args[0] === 'issue') return '';
      throw new Error('queue reached a later operation: ' + [command, ...args].join(' '));
    };
    await assert.rejects(releaseCar({ pr: 28, target: BRANCH, train: 12, dryRun: true, sh, log: () => {}, reviews: async () => null, doneIds: async () => null, lockedTests: async () => null, tripwire: async () => null }), (error) => {
      assert.match(error.message, /PR #28 names the train #12 itself, not a car/);
      assert.ok(error.message.includes(`branch ${branch}`), error.message);
      assert.ok(error.message.includes('fix/<car>-'), error.message);
      assert.match(error.message, /RT_RELEASE_RECORD/);
      assert.match(error.message, /instructions\/release\.md/);
      return true;
    });
    assert.equal(calls.some((call) => call[0] === 'git' && ['merge', 'commit', 'push'].includes(call[1])), false);
    assert.equal(calls.some((call) => call[0].endsWith('cloud-test.sh')), false);
  });
}
