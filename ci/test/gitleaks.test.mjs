// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  COMMITS_FILE,
  CONFIG_FILE,
  IGNORE_FILE,
  runFiles,
  UNREASONED,
  buildCommitsContext,
  checkCommitsContext,
  history,
  ignoresForCommits,
  parseDiff,
  readCommitsContext,
  readReport,
  scan,
  stageCommits,
  treeConfig,
  unquotePath,
  unreasonedAllowlists,
  unreasonedIgnores,
  writeCommits,
} from '../static/gitleaks.mjs';
import { context, shape } from '../static/run.mjs';
import { inApp } from '../../lib/product.mjs';
import { BASELINE_DIRS, readBaseline } from '../static/ratchet.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { notHeld, PRODUCT, readProduct } from './fixtures/product.mjs';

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

function madeUpToken() {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return ['gh', 'p_', ...Array.from(crypto.randomBytes(36), (b) => letters[b % letters.length])].join('');
}

const SHA_A = 'a'.repeat(40);
const SHA_B = '0123abcd'.padEnd(40, 'e');

test('a suppression with no reason is a finding of its own, in .gitleaks.toml and in .gitleaksignore', () => {
  const toml = [
    '[extend]',
    'useDefault = true',
    '',
    '[[allowlists]]',
    'description = "a fixture, made up"',
    "paths = ['''x''']",
    '',
    '[[allowlists]]  # no description',
    "paths = ['''y''']",
    '',
    '[[allowlists]]',
    'description = "   "',
    '',
    '[[rules]]',
    'id = "custom"',
    '[[rules.allowlists]]',
    "description = 'a reason in single quotes'",
    '[[rules.allowlists]]',
    'regexes = []',
    '[allowlist]',
  ].join('\n');
  assert.deepEqual(unreasonedAllowlists(toml), [8, 11, 18, 20]);

  const ignore = ['# what this file is', '', '# a real one: #1', `${SHA_A}:a.js:jwt:1`, `${SHA_A}:b.js:jwt:2`, '', `${SHA_A}:c.js:jwt:3`, '#', `${SHA_A}:d.js:jwt:4`, '# tree only', 'a.js:jwt:9'].join('\n');
  assert.deepEqual(unreasonedIgnores(ignore), [7, 9]);
  assert.deepEqual(ignoresForCommits(ignore), [`${SHA_A}/a.js:jwt:1`, `${SHA_A}/b.js:jwt:2`, `${SHA_A}/c.js:jwt:3`, `${SHA_A}/d.js:jwt:4`]);
});

// protects: the checkout's own allowlists and history entries each carry their reason, and no path is anchored at the root
test("the repository's own: every allowlist and every history entry with its reason", { skip: notHeld(CONFIG_FILE, IGNORE_FILE) }, () => {
  assert.deepEqual(unreasonedAllowlists(read(CONFIG_FILE)), []);
  assert.deepEqual(unreasonedIgnores(read(IGNORE_FILE)), []);
  assert.match(read(CONFIG_FILE), /^useDefault = true$/m);
  for (const line of read(IGNORE_FILE).split('\n').filter((l) => l && !l.startsWith('#'))) assert.match(line, /^[0-9a-f]{40}:[^:]+:[a-z0-9-]+:\d+$/);
  assert.match(read(IGNORE_FILE), /#\d+\.\n[0-9a-f]{40}:/);
  assert.doesNotMatch(read(CONFIG_FILE), /'''\^/, `a path in ${CONFIG_FILE} is anchored at the root: it would apply to the history scan only as a hole`);
});

test("a branch's commits: the added lines at their numbers, against the merge base", () => {
  const repo = scratch('gitleaks-git-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'diff.noprefix=true', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (name, text) => fs.writeFileSync(path.join(repo, name), text);
  const commit = (message) => {
    git(['add', '-A']);
    git(['commit', '-q', '-m', message]);
    return git(['rev-parse', 'HEAD']).trim();
  };
  git(['init', '-q', '-b', 'main']);
  write('a.js', 'one\ntwo\nthree\n');
  write('moved.js', 'stays the same\nacross the rename\n');
  const base = commit('base');

  write('a.js', 'one\nTWO\nthree\nfour\n');
  write('b.js', 'first\nsecond\n');
  write('img.bin', Buffer.from([0, 1, 2, 0, 255]));
  write('q"uote ä.js', 'quoted\n');
  write('sp ace.js', 'spaced\n');
  const c1 = commit('car 1');
  fs.renameSync(path.join(repo, 'moved.js'), path.join(repo, 'renamed.js'));
  fs.rmSync(path.join(repo, 'b.js'));
  commit('car 2: a rename and a deletion add nothing');
  git(['checkout', '-q', '-b', 'side', base]);
  write('side.js', 'from the side\n');
  const side = commit('side');
  git(['checkout', '-q', 'main']);
  git(['merge', '-q', '--no-ff', '-m', 'merge', 'side']);

  const staged = stageCommits({ mergeBase: base, git });
  assert.equal(staged.version, 1);
  assert.equal(staged.base, base);
  assert.equal(staged.cut, 0);
  // Keyed by commit: two commits made in the same second come out of git log in either order.
  assert.deepEqual(Object.fromEntries(staged.commits.map((c) => [c.sha, c.files.map((f) => [f.path, f.lines])])), {
    [side]: [['side.js', [[1, 'from the side']]]],
    [c1]: [
      ['a.js', [[2, 'TWO'], [4, 'four']]],
      ['b.js', [[1, 'first'], [2, 'second']]],
      ['q"uote ä.js', [[1, 'quoted']]],
      ['sp ace.js', [[1, 'spaced']]],
    ],
  });

  const capped = stageCommits({ mergeBase: base, git, maxBytes: 20 });
  assert.ok(capped.cut > 0);
  assert.ok(capped.commits.flatMap((c) => c.files).length < 5);

  const dir = scratch('gitleaks-out-');
  assert.equal(writeCommits(staged.commits, dir), 5);
  assert.equal(fs.readFileSync(path.join(dir, c1, 'sp ace.js'), 'utf8'), 'spaced\n');
  assert.equal(fs.readFileSync(path.join(dir, c1, 'a.js'), 'utf8'), '\nTWO\n\nfour\n');
  assert.equal(fs.readFileSync(path.join(dir, c1, 'q"uote ä.js'), 'utf8'), 'quoted\n');

  const ctx = buildCommitsContext({ flagContext: { base: { ref: 'origin/train/0.5.21.3', mergeBase: base } }, git });
  assert.deepEqual([ctx.ref, ctx.commits.length, checkCommitsContext(ctx).commits.length], ['origin/train/0.5.21.3', 2, 2]);
  assert.deepEqual(buildCommitsContext({ flagContext: { base: { error: 'no base' } }, git }), { version: 1, error: 'no merge base to compare with (no base)' });
  assert.deepEqual(buildCommitsContext({ flagContext: null, git }), { version: 1, error: 'no merge base to compare with' });
  assert.match(buildCommitsContext({ flagContext: { base: { mergeBase: 'not-a-commit' } }, git }).error, /\S/);

  // A NUL past git's 8,000-byte binary check: git shows the file as text, NUL and all. It is a line like any other,
  // never the start of another commit, and never quoted in an error.
  const head = git(['rev-parse', 'HEAD']).trim();
  write('dump.txt', `${'a'.repeat(9000)}\n\0 after the nul\nsecond line\n`);
  const nul = commit('a dump with a late NUL');
  const late = stageCommits({ mergeBase: head, git });
  assert.deepEqual(
    late.commits.map((c) => [c.sha, c.files.map((f) => [f.path, f.lines.map(([at]) => at)])]),
    [[nul, [['dump.txt', [1, 2, 3]]]]]
  );
  assert.equal(late.commits[0].files[0].lines[1][1], '\0 after the nul');
});

test('the uploaded commits: read back, checked, and refused when they are not a context', () => {
  const tree = scratch('gitleaks-tree-');
  assert.equal(readCommitsContext(tree), null);
  fs.mkdirSync(path.join(tree, path.dirname(COMMITS_FILE)), { recursive: true });
  const put = (data) => fs.writeFileSync(path.join(tree, COMMITS_FILE), typeof data === 'string' ? data : JSON.stringify(data));
  put({ version: 1, base: SHA_A, commits: [{ sha: SHA_B, files: [{ path: 'src/a.js', lines: [[3, 'x']] }] }], cut: 2 });
  assert.deepEqual(readCommitsContext(tree), { commits: [{ sha: SHA_B, files: [{ path: 'src/a.js', lines: [[3, 'x']] }] }], cut: 2, redacted: 0, error: null });
  put({ version: 1, error: 'no merge base to compare with' });
  assert.deepEqual(readCommitsContext(tree), { commits: null, cut: 0, redacted: 0, error: 'no merge base to compare with' });
  for (const [bad, message] of [
    ['{not json', /is not JSON/],
    [{ version: 2, commits: [] }, /not a commits context/],
    [{ version: 1 }, /no commits list/],
    [{ version: 1, commits: [{ sha: 'abc', files: [] }] }, /not a full commit id/],
    [{ version: 1, commits: [{ sha: SHA_B, files: [{ path: '../../etc/x', lines: [] }] }] }, /not a plain path/],
    [{ version: 1, commits: [{ sha: SHA_B, files: [{ path: '/etc/x', lines: [] }] }] }, /not a plain path/],
    [{ version: 1, commits: [{ sha: SHA_B, files: [{ path: 'a.js', lines: [[0, 'x']] }] }] }, /not \[number, text\]/],
  ]) {
    put(bad);
    assert.throws(() => readCommitsContext(tree), message);
  }

  assert.equal(unquotePath('b/plain.js'), 'b/plain.js');
  assert.equal(unquotePath('"b/q\\"uote \\303\\244.js"'), 'b/q"uote ä.js');
  assert.equal(unquotePath('"b/tab\\there"'), 'b/tab\there');
  assert.equal(unquotePath('"b/broken'), null);
  assert.throws(() => parseDiff('diff --git a/x b/x\n--- a/x\n+++ "b/bad\\q"\n@@ -0,0 +1 @@\n+x\n', { sha: SHA_B }), /^Error: the patch names a file this cannot read, in commit 0123abcd$/);
  assert.deepEqual(parseDiff('diff --git a/x b/x\n--- a/x\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\ndiff --git a/y b/y\n--- a/y\n+++ b/y\n@@ -0,0 +7,2 @@\n+++ looks like a header\n+plain\n'), [
    { path: 'y', lines: [[7, '++ looks like a header'], [8, 'plain']] },
  ]);
});

test("gitleaks' report: the rule, the file and the line, and nothing of a finding that is not redacted", () => {
  const finding = { RuleID: 'jwt', File: 'src/a.js', StartLine: 4, Secret: 'REDACTED', Match: 'token = REDACTED', Line: 'const token = REDACTED', Author: 'x', Email: 'x@example.com' };
  assert.deepEqual(readReport(JSON.stringify([finding]), { label: 'the tree' }), [{ rule: 'jwt', file: 'src/a.js', line: 4 }]);
  assert.deepEqual(readReport('[]', { label: 'the tree' }), []);
  assert.throws(() => readReport(JSON.stringify([{ ...finding, Secret: 'abc' }]), { label: 'the tree' }), /is not redacted/);
  assert.throws(() => readReport(JSON.stringify([{ ...finding, Secret: undefined }]), { label: 'the tree' }), /is not redacted/);
  assert.throws(() => readReport('{}', { label: 'the tree' }), /not a list of findings/);
  assert.throws(() => readReport('nope', { label: 'the tree' }), /not JSON/);
  assert.throws(() => readReport(JSON.stringify([{ Secret: 'REDACTED' }]), { label: 'the tree' }), /no rule or no file/);
});

function scratchRoot({ ignore = null } = {}) {
  const dir = scratch('gitleaks-root-');
  fs.copyFileSync(path.join(PRODUCT, CONFIG_FILE), path.join(dir, CONFIG_FILE));
  if (ignore !== null) fs.writeFileSync(path.join(dir, IGNORE_FILE), ignore);
  return dir;
}

function standIn(dir, { found = {}, codes = {}, version = '8.30.1\n' } = {}) {
  const calls = [];
  const exec = async (cmd, args, { cwd = '.' } = {}) => {
    calls.push({ cmd, args, cwd });
    if (cmd !== 'gitleaks') throw new Error(`${cmd} cannot be started (ENOENT)`);
    if (args[0] === 'version') return { code: 0, signal: null, stdout: version, stderr: '' };
    const which = cwd === '.' ? 'tree' : 'commits';
    const report = args[args.indexOf('--report-path') + 1];
    if (found[which] !== undefined) fs.writeFileSync(report, typeof found[which] === 'string' ? found[which] : JSON.stringify(found[which]));
    return { code: codes[which] ?? 0, signal: null, stdout: '', stderr: 'gitleaks writes its log here' };
  };
  const tmp = scratch('gitleaks-tmp-');
  return { calls, ctx: { root: dir, tmp, exec, rel: (f) => f } };
}

const leak = (rule, file, line) => ({ RuleID: rule, File: file, StartLine: line, Secret: 'REDACTED', Match: 'REDACTED' });

test('scan(): the tree and the commits, beside each other, and a scan it could not read throws', async () => {
  const ignore = `# a real one: #1\n${SHA_B}:src/old.js:jwt:2\n${SHA_A}:src/x.js:jwt:1\nsrc/kept.js:jwt:5\n`;
  const dir = scratchRoot({ ignore });
  const commits = { commits: [{ sha: SHA_B, files: [{ path: 'src/gone.js', lines: [[2, 'redacted in the report']] }] }], cut: 1, error: null };
  const { calls, ctx } = standIn(dir, { found: { tree: [leak('github-pat', 'src/leak.js', 3)], commits: [leak('generic-api-key', `${SHA_B}/src/gone.js`, 2)] } });
  const result = await scan(ctx, commits);
  assert.equal(result.version, '8.30.1');
  assert.deepEqual(result.findings, [
    { rule: 'github-pat', file: 'src/leak.js', line: 3 },
    { rule: 'generic-api-key', file: '0123abcd:src/gone.js', line: 2 },
  ]);
  assert.deepEqual(result.metrics, { commits: 1, 'commits-known': 1, 'files-cut': 1, redacted: 0 });
  const shaped = shape(result, { root: dir });
  assert.deepEqual(shaped.rules['generic-api-key'].places, ['0123abcd:src/gone.js:2']);
  assert.doesNotMatch(JSON.stringify(shaped), /REDACTED|redacted in the report/);

  const dirs = calls.filter((c) => c.args[0] === 'dir');
  assert.equal(dirs.length, 2);
  for (const c of dirs) {
    for (const f of ['--redact', '--ignore-gitleaks-allow', '--no-banner']) assert.ok(c.args.includes(f), `a scan ran without ${f}`);
    assert.equal(c.args[c.args.indexOf('--exit-code') + 1], '0');
  }
  const tree = dirs.find((c) => c.cwd === '.');
  const inCommits = dirs.find((c) => c.cwd !== '.');
  assert.equal(inCommits.args[inCommits.args.indexOf('--config') + 1], path.join(dir, CONFIG_FILE));
  const rootToml = fs.readFileSync(path.join(dir, CONFIG_FILE), 'utf8');
  const treeToml = fs.readFileSync(tree.args[tree.args.indexOf('--config') + 1], 'utf8');
  assert.equal(treeToml, treeConfig(rootToml));
  assert.ok(treeToml.startsWith(rootToml.trimEnd()), 'the tree scan keeps every setting of .gitleaks.toml');
  for (const p of runFiles()) assert.ok(treeToml.includes(`'''${p}'''`));
  assert.deepEqual(unreasonedAllowlists(treeToml), []);
  assert.equal(tree.args[tree.args.indexOf('--gitleaks-ignore-path') + 1], path.join(dir, IGNORE_FILE));
  assert.equal(fs.readFileSync(inCommits.args[inCommits.args.indexOf('--gitleaks-ignore-path') + 1], 'utf8'), `${SHA_B}/src/old.js:jwt:2\n${SHA_A}/src/x.js:jwt:1\n`);
  assert.equal(fs.readFileSync(path.join(inCommits.cwd, SHA_B, 'src/gone.js'), 'utf8'), '\nredacted in the report\n');

  const alone = standIn(dir, { found: { tree: [] } });
  assert.deepEqual((await scan(alone.ctx, null)).metrics, { commits: 0, 'commits-known': 0, 'files-cut': 0, redacted: 0 });
  assert.deepEqual((await scan(alone.ctx, { commits: null, cut: 0, error: 'no merge base' })).metrics, { commits: 0, 'commits-known': 0, 'files-cut': 0, redacted: 0 });
  assert.equal(alone.calls.filter((c) => c.args[0] === 'dir').length, 2, 'one tree scan per call, no commits scan');

  const loose = scratchRoot({ ignore: `${SHA_A}:src/x.js:jwt:1\n` });
  fs.appendFileSync(path.join(loose, CONFIG_FILE), "\n[[allowlists]]\npaths = ['''^nothing$''']\n");
  const counted = await scan(standIn(loose, { found: { tree: [] } }).ctx, null);
  assert.deepEqual(
    counted.findings.map((f) => [f.rule, f.file]),
    [
      [UNREASONED, CONFIG_FILE],
      [UNREASONED, IGNORE_FILE],
    ]
  );

  for (const [behaviour, withCommits, message] of [
    [{ found: { tree: [] }, codes: { tree: 1 } }, null, /^gitleaks \(the tree\) exited 1$/],
    [{ found: {} }, null, /^gitleaks \(the tree\) left no report$/],
    [{ found: { tree: [{ ...leak('jwt', 'a.js', 1), Secret: 'abc' }] } }, null, /not redacted/],
    [{ found: { tree: [], commits: [] }, codes: { commits: 2 } }, commits, /^gitleaks \(the commits\) exited 2$/],
    [{ found: { tree: [] } }, commits, /^gitleaks \(the commits\) left no report$/],
    [{ found: { tree: [], commits: [leak('jwt', 'not-a-commit/a.js', 1)] } }, commits, /outside every commit/],
  ]) {
    await assert.rejects(scan(standIn(dir, behaviour).ctx, withCommits), (error) => message.test(error.message) && !/log here/.test(error.message));
  }
  await assert.rejects(scan(standIn(scratch('gitleaks-empty-')).ctx, null), /\.gitleaks\.toml is not at the repository's root/);
});

test('--history: the fingerprints of what is new, never a value', () => {
  const dir = scratchRoot({ ignore: '# x: #1\n' });
  const tmp = scratch('gitleaks-hist-');
  const lines = [];
  let ran = null;
  const exec = (bin, args, opts) => {
    ran = { bin, args, opts };
    fs.writeFileSync(args[args.indexOf('--report-path') + 1], JSON.stringify([{ ...leak('jwt', 'a.js', 1), Fingerprint: `${SHA_A}:a.js:jwt:1` }]));
  };
  assert.equal(history({ root: dir, bin: 'gitleaks', tmp, log: (l) => lines.push(l), exec }), 1);
  assert.deepEqual(lines, [`!! jwt  ${SHA_A}:a.js:jwt:1`, '== gitleaks over the history (--remotes=origin --tags): 1 new finding']);
  assert.equal(ran.args[0], 'git');
  for (const f of ['--redact', '--ignore-gitleaks-allow', '--log-opts=--remotes=origin --tags']) assert.ok(ran.args.includes(f), f);
  assert.equal(ran.args[ran.args.indexOf('--gitleaks-ignore-path') + 1], path.join(dir, IGNORE_FILE));
  const leaky = (bin, args) => fs.writeFileSync(args[args.indexOf('--report-path') + 1], JSON.stringify([{ ...leak('jwt', 'a.js', 1), Secret: 'abc' }]));
  assert.throws(() => history({ root: dir, tmp, log: () => {}, exec: leaky }), /not redacted/);
});

test('the tree: enforced at 0, the commits uploaded by the wrapper, gitleaks pinned in the image', () => {
  const baseline = readBaseline(BASELINE_DIRS, 'gitleaks');
  assert.deepEqual([baseline.mode, Object.keys(baseline.rules), Object.keys(baseline.reportOnly)], ['enforce', [], []]);

  const wrapper = read(`${systemPrefix()}ci/cloud-test.sh`);
  assert.match(wrapper, /node \$rt\/ci\/static\/gitleaks\.mjs --stage --flag-context "\$tmp\/extra\/\$rt\/ci\/flag-context\.json" --out "\$tmp\/extra\/\$rt\/ci\/gitleaks-commits\.json" \|\|\n\s+echo "== WARNING/);
  assert.ok(wrapper.indexOf('$rt/ci/flag-context.mjs --out') < wrapper.indexOf('gitleaks.mjs --stage'), 'after the flag context it reads');
  assert.ok(wrapper.indexOf('gitleaks.mjs --stage') < wrapper.indexOf('pack_source "$tmp" "$tmp/extra"'), 'before the upload, so the upload scans it');
  assert.match(readProduct('.gitignore'), /^rational-trains\/ci\/gitleaks-commits\.json$/m);
  assert.deepEqual(runFiles('apps/web'), ['(^|/)node_modules/', '^apps/web/\\.env$', '^report/', `^${COMMITS_FILE.replace(/\./g, '\\.')}$`]);
  assert.equal(runFiles('web.v2')[1], '^web\\.v2/\\.env$');

  const image = read(`${systemPrefix()}ci/test-runner.Dockerfile`);
  assert.match(image, /^ARG GITLEAKS_VERSION=\d+\.\d+\.\d+$/m);
  assert.match(image, /^ARG GITLEAKS_SHA256_AMD64=[0-9a-f]{64}$/m);
  assert.match(image, /^ARG GITLEAKS_SHA256_ARM64=[0-9a-f]{64}$/m);
  assert.match(image, /echo "\$\{sum\} {2}\/tmp\/gitleaks\.tgz" \| sha256sum -c -/);
  assert.match(image, /&& gitleaks version$/m);
});

function realGitleaks() {
  const bin = process.env.GITLEAKS_BIN || 'gitleaks';
  const probe = spawnSync(bin, ['version'], { encoding: 'utf8' });
  return probe.status === 0 ? bin : null;
}

test('the real gitleaks finds a made-up token in the tree and in a commit, and keeps no value', async (t) => {
  const bin = realGitleaks();
  if (!bin) {
    t.skip('gitleaks is not installed here: the runner image has it, so the cloud run runs this');
    return;
  }
  const dir = scratchRoot({ ignore: '# nothing here\n' });
  const token = madeUpToken();
  const gone = madeUpToken();
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/leak.js'), `// a made-up token\n\nconst token = "${token}";\n`);
  const envFile = inApp('.env');
  fs.mkdirSync(path.dirname(path.join(dir, envFile)), { recursive: true });
  const envToken = madeUpToken();
  fs.writeFileSync(path.join(dir, envFile), `GH_TOKEN=${envToken}\n`);
  const commits = { commits: [{ sha: SHA_B, files: [{ path: 'apps/web/.env', lines: [[2, `const t = "${gone}";`]] }] }], cut: 0, error: null };
  const ctx = context({ tool: 'gitleaks', root: dir, tmp: scratch('gitleaks-real-') });
  const exec = ctx.exec;
  ctx.exec = (cmd, args, opts) => exec(cmd === 'gitleaks' ? bin : cmd, args, opts);

  const result = shape(await scan(ctx, commits), { root: dir });
  assert.deepEqual(Object.keys(result.rules), ['github-pat']);
  assert.deepEqual(result.rules['github-pat'].places, ['0123abcd:apps/web/.env:2', 'src/leak.js:3']);
  assert.match(result.version, /^\d+\.\d+\.\d+/);
  const kept = JSON.stringify(result);
  assert.ok(!kept.includes(token) && !kept.includes(gone), 'a value reached the result');

  fs.rmSync(path.join(dir, 'src/leak.js'));
  const clean = shape(await scan(ctx, { commits: [], cut: 0, error: null }), { root: dir });
  assert.deepEqual([clean.total, clean.rules], [0, {}]);

  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(['init', '-q', '-b', 'main']);
  git(['add', '-A', '-f']);
  git(['commit', '-q', '-m', 'an .env committed by force']);
  const lines = [];
  assert.equal(history({ root: dir, bin, logOpts: '--all', tmp: scratch('gitleaks-real-history-'), log: (l) => lines.push(l) }), 1);
  assert.match(lines[0], new RegExp(`^!! github-pat {2}[0-9a-f]{40}:${envFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:github-pat:1$`));
  assert.ok(!lines.join('\n').includes(envToken), 'a value reached the history lines');
});
