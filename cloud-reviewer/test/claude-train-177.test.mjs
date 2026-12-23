import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { LETTER, REVIEWER, SOURCE } from '../claude-train.mjs';
import { renderPrPosted, withIds } from '../lib/train-run.mjs';
import { parseTrainVerdict, recordTrainReview, recordTrainVerdicts, trainRows } from '../../quality/train-reviews.mjs';

const RUNNERS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FINDING = ['### [P1] the guard throws once the session is signed out', 'File: src/guard.js:1', 'Quote:', '```', 'export const guard = (session) => session.user.id;', '```', 'Scenario: car 902 signs out, session.user is null, the guard throws.', 'Fix: return null without a user.'].join('\n');

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-train-177-'));
  const repo = path.join(dir, 'repo');
  const origin = path.join(dir, 'origin.git');
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  const log = path.join(dir, 'claude.log');
  for (const d of [repo, origin, bin, home]) fs.mkdirSync(d, { recursive: true });
  const genv = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env: genv }).trim();
  git(origin, 'init', '-q', '--bare');
  git(repo, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'guard.js'), 'export const guard = (s) => s;\n');
  fs.writeFileSync(path.join(repo, 'src', 'auth.js'), 'export const signIn = () => true;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  const from = git(repo, 'rev-parse', 'HEAD');
  const car = (branch, file, text, n) => {
    git(repo, 'checkout', '-q', '-b', branch);
    fs.writeFileSync(path.join(repo, 'src', file), text);
    git(repo, 'commit', '-qam', branch);
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'merge', '-q', '--no-ff', '-m', `Merge pull request #${n} from o/${branch}`, '-m', branch, branch);
  };
  car('feat/1', 'guard.js', 'export const guard = (session) => session.user.id;\n', 901);
  car('feat/2', 'auth.js', 'export const signIn = () => true;\nexport const signOut = () => null;\n', 902);
  const to = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  const stub = `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const version = process.argv.includes('--version');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ version, env: Object.keys(process.env), args: process.argv.slice(2) }) + '\\n');
if (version) { console.log('9.9.9 (stub)'); process.exit(0); }
const first = fs.readFileSync(0, 'utf8').includes('PR #901');
const file = path.join(process.cwd(), first ? 'src/guard.js' : 'src/auth.js');
const lines = [
  { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't0', name: 'Read', input: { file_path: file } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't0' }] } },
  { type: 'result', subtype: 'success', is_error: false, result: first ? ${JSON.stringify(FINDING)} : 'NO FINDINGS', num_turns: 2, total_cost_usd: 0.9, usage: { input_tokens: 1000, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0, output_tokens: 500 } },
];
process.stdout.write(lines.map((l) => JSON.stringify(l)).join('\\n') + '\\n');
`;
  fs.writeFileSync(path.join(bin, 'claude'), stub, { mode: 0o755 });
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, XDG_CACHE_HOME: path.join(dir, 'cache'), RT_QUALITY_OFF: '1', GIT_CONFIG_GLOBAL: os.devNull, RT_TEST_REAL_HOME: os.homedir() };
  const run = (args, extra = {}) => spawnSync(process.execPath, [path.join(RUNNERS, 'claude-train.mjs'), ...args], { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8', timeout: 120_000 });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { dir, from, to, run, calls, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('--dry-run reviews each PR on the operator\'s login, at the settings\' model and effort, and records nothing', () => {
  const w = world();
  try {
    const out = path.join(w.dir, 'out');
    const r = w.run(['--from', w.from, '--to', w.to, '--dry-run', '--out', out], { RT_CLOSEOUT_REVIEWERS: 'codex,deepseek,claude', ANTHROPIC_API_KEY: 'not-a-key-177', ANTHROPIC_BASE_URL: 'https://example.invalid' });
    assert.equal(r.status, 0, r.stderr);
    const [r1, r2] = [901, 902].map((pr) => JSON.parse(fs.readFileSync(path.join(out, `pr-${pr}`, 'result.json'), 'utf8')));
    for (const x of [r1, r2]) assert.deepEqual([x.reviewer, x.model, x.effort, x.harness], ['claude', 'claude-opus-5-6', 'xhigh', 'agentic']);
    assert.match(r1.gate, /FAIL \(1 critical finding\)/);
    assert.match(r2.gate, /^PASS/);
    assert.equal(r1.costUsd, 0.9, "the CLI's figure, at API prices, as Sonnet's");
    assert.match(fs.readFileSync(path.join(out, 'report.md'), 'utf8'), /^### Claude train review \(claude-opus-5-6, xhigh\): 2 PRs/);
    assert.ok(!fs.existsSync(path.join(out, 'checkout')), 'the end-state worktree is removed');
    const done = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.deepEqual([done.kind, done.dryRun, done.kept, done.record], ['claude-train-review', true, 1, null]);
    const reviews = w.calls().filter((c) => !c.version);
    assert.equal(reviews.length, 2, 'one brief per PR');
    for (const c of reviews) {
      assert.deepEqual(c.env.filter((k) => k.startsWith('ANTHROPIC_')), [], 'no ANTHROPIC_* variable reaches the child');
      assert.equal(c.args[c.args.indexOf('--model') + 1], 'claude-opus-5-6');
      assert.equal(c.args[c.args.indexOf('--effort') + 1], 'xhigh');
    }
  } finally {
    w.done();
  }
});

test('an installation that leaves claude out of RT_CLOSEOUT_REVIEWERS exits 0 and runs no claude', () => {
  const w = world();
  try {
    const r = w.run(['--from', w.from, '--to', w.to, '--dry-run'], { RT_CLOSEOUT_REVIEWERS: 'codex' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '== claude at the close-out: off by RT_CLOSEOUT_REVIEWERS (codex)\n');
    assert.deepEqual(w.calls(), []);
  } finally {
    w.done();
  }
});

test("claude's train-level findings are L1, L2…, and a verdict naming one is read and recorded", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-train-record-177-'));
  const file = path.join(dir, 'train-184.json');
  const recordImpl = async () => ({});
  try {
    assert.deepEqual([REVIEWER, LETTER, SOURCE], ['claude', 'L', 'claude-train']);
    const kept = (line) => ({ severity: 'P2', title: 'a finding', where: `src/guard.js:${line}`, text: 'x' });
    const results = [{ pr: 901, merge: 'a'.repeat(40), title: 't', gate: 'FAIL', kept: [kept(1), kept(40)], dropped: [], stray: [], readable: 1, changedRead: 1, seconds: 60, costUsd: 0.9 }];
    const { run } = await recordTrainReview({ train: 184, reviewer: 'claude', results, model: 'claude-opus-5-5', effort: 'xhigh', to: 'a'.repeat(40), source: SOURCE, file, recordImpl });
    assert.deepEqual(run.findings.map((f) => f.id), ['L1', 'L2']);
    assert.match(renderPrPosted(withIds(results, run)[0]), /^- \*\*L1\*\* \*\*\[P2\]\*\*/m);
    const given = parseTrainVerdict('L1=real:fixed in #12');
    assert.deepEqual(given, ['L1', { verdict: 'real', note: 'fixed in #12' }]);
    const { store } = await recordTrainVerdicts({ train: 184, given: [given], file, recordImpl });
    const rows = trainRows(store);
    assert.deepEqual(rows.findings.map((f) => [f.finding_id, f.reviewer, f.verdict]), [['L1', 'claude', 'real'], ['L2', 'claude', 'pending']]);
    assert.deepEqual(rows.review_runs.map((r) => [r.reviewer, r.round, r.billing, r.harness]), [['claude', null, 'subscription', 'agentic']]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
