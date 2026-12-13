import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { desktopCliDir } from '../../lib/config.mjs';
import { COPY_FILE, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { catalog } from '../../train/setup/plugin-settings.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PR = 901;
const VERSION = '0.8.5';
const KEY = catalog().key;

/** All tools and files belong to this temporary machine; no account or remote is used. */
function machine(t, { desktop = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-2400-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home with space');
  const bin = path.join(dir, 'bin');
  const repo = path.join(dir, 'repo');
  const plugin = path.join(dir, 'plugin');
  const log = path.join(dir, 'claude.jsonl');
  const cli = path.join(desktopCliDir(home, 'linux'), '2.1.340', 'bundle', 'claude');
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  for (const d of [home, bin, repo]) fs.mkdirSync(d, { recursive: true });
  // An allowlisted PATH proves absence even on a runner that installed Claude globally.
  for (const tool of ['git', 'sh']) {
    const executable = execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    fs.symlinkSync(fs.realpathSync(executable), path.join(bin, tool));
  }
  const env = {
    ...NAMES_ENV,
    ...(process.env.NODE_OPTIONS ? { NODE_OPTIONS: process.env.NODE_OPTIONS } : {}),
    PATH: bin,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    RT_TEST_REAL_HOME: home,
    RT_TEST_CHECKOUT: ROOT,
    RT_CLAUDE_ACCESS: 'subscription',
    RT_CLOSEOUT_REVIEWERS: 'claude',
    RT_GCP_PROJECT: 'none',
    RT_QUALITY_OFF: '1',
    RT_LEDGER_OFF: '1',
    RT_LEASES_OFF: '1',
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
  const onPath = spawnSync('sh', ['-c', 'command -v claude'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(onPath.error, undefined);
  assert.notEqual(onPath.status, 0, 'no claude on this PATH');
  assert.equal(onPath.stdout, '');

  put(path.join(repo, COPY_FILE), 'a recorded copy\n');
  put(path.join(repo, SYSTEM_FOLDER, 'VERSION'), `${VERSION}\n`);
  put(path.join(repo, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { [KEY]: true } }));
  put(path.join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: VERSION }));

  if (desktop) {
    put(cli, `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const say = (text) => fs.writeSync(1, text + '\\n');
const prompt = args.includes('-p') ? fs.readFileSync(0, 'utf8') : '';
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ executable: process.argv[1], args, prompt }) + '\\n');
if (args.length === 1 && args[0] === '--version') {
  say('2.1.340 (Desktop stand-in)');
} else if (JSON.stringify(args) === JSON.stringify(['plugin', 'list', '--json'])) {
  say(JSON.stringify([{ id: ${JSON.stringify(KEY)}, enabled: true, scope: 'user', installPath: ${JSON.stringify(plugin)} }]));
} else if (args.includes('-p')) {
  const out = (event) => say(JSON.stringify(event));
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'read', name: 'Read', input: { file_path: path.join(process.cwd(), 'src/app.js') } }] } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read', content: 'export const value = 2;' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'NO FINDINGS', num_turns: 2, usage: { input_tokens: 10, output_tokens: 5 } });
} else {
  fs.writeSync(2, 'unexpected Claude arguments: ' + JSON.stringify(args));
  process.exitCode = 64;
}
`);
    fs.chmodSync(cli, 0o755);
  }

  const run = (script, args, extra = {}) => spawnSync(process.execPath, [path.join(ROOT, script), ...args], { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
  const gate = (extra) => run('lib/plugin-version.mjs', ['--gate', '--train', '2215', '--root', repo], extra);
  return { dir, repo, bin, cli, env, put, run, calls, gate };
}

/** A local origin and a single PR, either open for the car review or merged for close-out. */
function reviewRepo(m, merged) {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: m.repo, env: m.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  m.put(path.join(m.repo, 'src/app.js'), 'export const value = 1;\n');
  git('add', 'src/app.js');
  git('commit', '-q', '-m', 'base');
  const from = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'desktop-review');
  m.put(path.join(m.repo, 'src/app.js'), 'export const value = 2;\n');
  git('commit', '-qam', 'change');
  const head = git('rev-parse', 'HEAD');
  if (merged) {
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', `Merge pull request #${PR} from test/desktop-review`, '-m', 'Desktop review', 'desktop-review');
  }
  const to = git('rev-parse', 'HEAD');
  git('remote', 'add', 'origin', m.repo);
  const view = { number: PR, title: 'Desktop review', headRefOid: head, headRefName: 'desktop-review', baseRefName: 'main', state: 'OPEN', closingIssuesReferences: [] };
  m.put(path.join(m.bin, 'gh'), `#!${process.execPath}
const args = process.argv.slice(2);
const fs = require('fs');
if (args[0] === 'pr' && args[1] === 'view') fs.writeSync(1, ${JSON.stringify(JSON.stringify(view))});
else { fs.writeSync(2, 'unexpected gh call: ' + JSON.stringify(args)); process.exitCode = 64; }
`);
  fs.chmodSync(path.join(m.bin, 'gh'), 0o755);
  const out = path.join(m.dir, 'out');
  const script = merged ? 'cloud-reviewer/claude-train.mjs' : 'cloud-reviewer/claude-pr.mjs';
  const args = merged ? ['--from', from, '--to', to, '--dry-run', '--parallel', '1'] : ['--pr', String(PR), '--reviewer', 'sonnet'];
  args.push('--out', out, '--timeout', '10');
  const summary = merged ? path.join(out, `pr-${PR}`, 'result.json') : path.join(out, `sonnet-${PR}`, `pr-${PR}`, 'result.json');
  return { run: (extra) => m.run(script, args, extra), summary };
}

function passed(result) {
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}

function reviewed(m, review) {
  const summary = JSON.parse(fs.readFileSync(review.summary, 'utf8'));
  assert.match(summary.gate, /^PASS/, JSON.stringify(summary));
  assert.equal(summary.changedRead, 1, 'the launched CLI produced evidence of a real review');
  const calls = m.calls();
  assert.ok(calls.some((c) => c.args.includes('--version')), 'the entry point checked the CLI');
  const launches = calls.filter((c) => c.args.includes('-p'));
  assert.equal(launches.length, 1, 'one review process launched');
  assert.equal(launches[0].executable, m.cli, 'the review executed Desktop\'s absolute CLI path');
  assert.match(launches[0].prompt, /src\/app\.js/, 'the process received the review prompt on stdin');
}

// The same fixtures pass on the current tree with the documented PATH workaround.
test('the isolated plugin gate and both review fixtures work when claude is on PATH', (t) => {
  const gate = machine(t);
  passed(gate.gate({ PATH: `${path.dirname(gate.cli)}:${gate.bin}` }));
  for (const merged of [false, true]) {
    const m = machine(t);
    const review = reviewRepo(m, merged);
    passed(review.run({ PATH: `${path.dirname(m.cli)}:${m.bin}` }));
    reviewed(m, review);
  }
});

test('[2400-e440ac] the plugin gate discovers equal versions using Desktop\'s CLI with no claude on PATH', (t) => {
  const m = machine(t);
  const result = m.gate();
  passed(result);
  assert.match(result.stdout, /both 0\.8\.5/);
  assert.deepEqual(m.calls().filter((c) => c.args[0] === 'plugin').map((c) => [c.executable, c.args]), [[m.cli, ['plugin', 'list', '--json']]]);
});

test('[2400-e440ac] runClaude launches Desktop\'s CLI even without an entry-point version check', (t) => {
  const m = machine(t);
  m.put(path.join(m.repo, 'src/app.js'), 'export const value = 2;\n');
  const program = `
    import fs from 'node:fs';
    import { runClaude, claudeArgs, childEnv } from ${JSON.stringify(new URL('../../cloud-reviewer/claude-pr.mjs', import.meta.url).href)};
    const result = await runClaude('Review src/app.js', {
      reviewer: 'sonnet', cwd: process.cwd(),
      args: claudeArgs({ model: 'claude-sonnet-5-5', effort: 'high' }),
      env: childEnv('sonnet'), timeoutMs: 10000,
    });
    fs.writeSync(1, JSON.stringify(result));
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', program], { cwd: m.repo, env: m.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
  passed(result);
  const run = JSON.parse(result.stdout);
  assert.equal(run.code, 0, JSON.stringify(run));
  assert.equal(run.events.answer, 'NO FINDINGS');
  assert.deepEqual(run.events.read, ['src/app.js']);
  assert.deepEqual(m.calls().map((c) => c.executable), [m.cli]);
});

for (const merged of [false, true]) {
  const caller = merged ? 'the close-out reviewer' : 'claude-pr.mjs';
  test(`[2400-e440ac] ${caller} checks and launches Desktop's CLI with no claude on PATH`, (t) => {
    const m = machine(t);
    const review = reviewRepo(m, merged);
    passed(review.run());
    reviewed(m, review);
  });
}

for (const caller of ['plugin gate', 'car reviewer', 'close-out reviewer']) {
  test(`[2400-e440ac] ${caller} fails naming PATH and Desktop's CLI folder when neither has claude`, (t) => {
    const m = machine(t, { desktop: false });
    const result = caller === 'plugin gate' ? m.gate() : reviewRepo(m, caller === 'close-out reviewer').run();
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, caller === 'plugin gate' ? 2 : 1, `${result.stdout}\n${result.stderr}`);
    const diagnostic = result.stdout + result.stderr;
    assert.match(diagnostic, /PATH/, 'the diagnostic names the PATH lookup');
    assert.match(diagnostic, /claude-code/, 'the diagnostic also names Desktop\'s CLI folder');
    assert.deepEqual(m.calls(), [], 'no review or plugin command ran');
  });
}
