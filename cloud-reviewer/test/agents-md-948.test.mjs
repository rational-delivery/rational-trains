import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { hideAgentInstructions, NOT_FOR_REVIEWERS, notForReviewers, withPrCheckout, withoutAgentInstructions } from '../lib/pr-checkout.mjs';
import { boundaryFor } from '../lib/prompt.mjs';
import { runTrain } from '../lib/train-run.mjs';
import { productRoot, SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { readProduct } from '../../ci/test/fixtures/product.mjs';

const root = productRoot();
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const RT = `${SYSTEM_FOLDER}/`;
const INSTRUCTIONS = [`${RT}instructions/trains.md`, `${RT}instructions/INVENTORY.md`];
const LOOKALIKE = 'src/rational-trains/instructions/notes.md';

function repoWithRules() {
  const top = tmp('agents-md-948-');
  const dir = path.join(top, 'repo');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Rules\nNever review like this.\n');
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '@AGENTS.md\n');
  fs.writeFileSync(path.join(dir, 'src', 'AGENTS.md'), '# Nested rules\n');
  fs.writeFileSync(path.join(dir, 'src', 'AGENTS.override.md'), '# Override\n');
  for (const f of [...INSTRUCTIONS, LOOKALIKE]) {
    fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), `# ${f}\n**A rule.**\n`);
  }
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'export const a = 1;\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'export const a = 2;\n');
  git(dir, 'commit', '-qam', 'change');
  const head = git(dir, 'rev-parse', 'HEAD');
  const origin = path.join(top, 'origin.git');
  git(top, 'init', '-q', '--bare', origin);
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '-q', 'origin', `${base}:refs/heads/main`);
  return { top, dir, base, head, done: () => fs.rmSync(top, { recursive: true, force: true }) };
}

const ALL = ['AGENTS.md', 'src/AGENTS.md', 'src/AGENTS.override.md', ...INSTRUCTIONS, 'CLAUDE.md', LOOKALIKE, 'src/a.js'];
const seen = (checkout, allFiles) => ({
  onDisk: ALL.filter((f) => fs.existsSync(path.join(checkout, f))),
  allFiles: [...allFiles].sort(),
});
const WITHOUT = { onDisk: ['CLAUDE.md', LOOKALIKE, 'src/a.js'], allFiles: ['CLAUDE.md', 'src/a.js', LOOKALIKE].sort() };

test('#948 withoutAgentInstructions removes the instruction files and nothing else', () => {
  const t = repoWithRules();
  try {
    assert.deepEqual(NOT_FOR_REVIEWERS, ['AGENTS.md', 'AGENTS.override.md']);
    const all = git(t.dir, 'ls-files').split('\n');
    assert.deepEqual(seen(t.dir, withoutAgentInstructions(t.dir, all)), WITHOUT);
    assert.deepEqual(ALL.filter((f) => notForReviewers(f, RT)), ['AGENTS.md', 'src/AGENTS.md', 'src/AGENTS.override.md', ...INSTRUCTIONS]);
    assert.equal(notForReviewers(`${RT}instructionsX.md`, RT), false);
    assert.ok(boundaryFor(RT).includes(` ${RT}instructions/ `));
  } finally {
    t.done();
  }
});

test('#1443 hideAgentInstructions hides what a reviewer never reads, and puts it back', () => {
  const t = repoWithRules();
  try {
    fs.chmodSync(path.join(t.dir, INSTRUCTIONS[0]), 0o640);
    const all = git(t.dir, 'ls-files').split('\n');
    const hidden = hideAgentInstructions(t.dir, all);
    assert.deepEqual(seen(t.dir, hidden.kept), WITHOUT);
    assert.deepEqual([...hidden.hidden].sort(), ['AGENTS.md', ...INSTRUCTIONS, 'src/AGENTS.md', 'src/AGENTS.override.md'].sort());
    assert.deepEqual(hidden.restore(), []);
    assert.equal(git(t.dir, 'status', '--porcelain'), '', 'every file is back as it was');
    assert.equal(fs.statSync(path.join(t.dir, INSTRUCTIONS[0])).mode & 0o777, 0o640, 'with its mode');
    fs.rmSync(path.join(t.dir, 'AGENTS.md'));
    assert.deepEqual(hidden.restore(), [], 'a second call does nothing');
    assert.equal(fs.existsSync(path.join(t.dir, 'AGENTS.md')), false);
  } finally {
    t.done();
  }
});

test('#948 a train review checkout carries no AGENTS.md', async () => {
  const t = repoWithRules();
  try {
    const out = path.join(t.top, 'out');
    fs.mkdirSync(out);
    const results = await runTrain({ repo: t.dir, to: t.head, train: [{ pr: 1 }], out, review: async (pr, ctx) => ({ pr: pr.pr, ...seen(ctx.checkout, ctx.allFiles) }) });
    assert.deepEqual(results, [{ pr: 1, ...WITHOUT }]);
    assert.ok(fs.existsSync(path.join(t.dir, 'AGENTS.md')));
  } finally {
    t.done();
  }
});

test('#948 a PR review checkout carries no AGENTS.md', async () => {
  const t = repoWithRules();
  const was = { cwd: process.cwd(), path: process.env.PATH };
  try {
    const bin = path.join(t.top, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(t.top, 'pr.json'), JSON.stringify({ number: 7, title: 'a change', headRefOid: t.head, headRefName: 'a-branch', baseRefName: 'main', state: 'OPEN' }));
    fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\ncat '${path.join(t.top, 'pr.json')}'\n`, { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
    process.chdir(t.dir);
    const got = await withPrCheckout({ pr: 7, name: 'test', out: path.join(t.top, 'out') }, async ({ checkout, allFiles, base }) => ({ base, ...seen(checkout, allFiles) }));
    assert.deepEqual(got, { base: t.base, ...WITHOUT });
  } finally {
    process.chdir(was.cwd);
    process.env.PATH = was.path;
    t.done();
  }
});

test('#948 every local reviewer checks out through the two guarded functions', () => {
  const read = (file) => fs.readFileSync(path.join(systemRoot(), 'cloud-reviewer', file), 'utf8');
  for (const file of ['claude-pr.mjs', 'codex-pr.mjs']) assert.match(read(file), /await withPrCheckout\(/, `${file} uses withPrCheckout`);
  for (const file of ['codex-train.mjs', 'deepseek-train.mjs', 'claude-train.mjs']) assert.match(read(file), /\brunTrain\(/, `${file} uses runTrain`);
  for (const file of ['claude-pr.mjs', 'codex-pr.mjs', 'codex-train.mjs', 'deepseek-train.mjs', 'claude-train.mjs', 'lib/claude-train-pr.mjs']) {
    assert.doesNotMatch(read(file), /'worktree',\s*'add'/, `${file} makes no worktree of its own`);
  }
});

test('#1443 the Gemini job reviews a checkout without the rules, and puts them back', () => {
  const t = repoWithRules();
  try {
    const bin = path.join(t.top, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, 'gemini'),
      `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('0.62.0'); process.exit(0); }
const fs = require('fs');
process.stdin.resume();
process.stdin.on('end', () => { fs.writeSync(2, 'SEES ' + ${JSON.stringify(ALL)}.filter((f) => fs.existsSync(f)).join(' ') + '\\n'); process.exit(1); });
`,
      { mode: 0o755 },
    );
    const r = spawnSync(process.execPath, [path.join(systemRoot(), 'cloud-reviewer/review.mjs'), '--repo', t.dir, '--base', t.base, '--head', t.head, '--out', path.join(t.top, 'out'), '--timeout', '30'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    });
    const result = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.match(result.stderrTail, /^SEES CLAUDE\.md src\/rational-trains\/instructions\/notes\.md src\/a\.js$/m, result.stderrTail);
    assert.equal(git(t.dir, 'status', '--porcelain'), '', 'the checkout is as it was');
    for (const f of ['AGENTS.md', ...INSTRUCTIONS]) assert.ok(fs.existsSync(path.join(t.dir, f)), `${f} is back`);
  } finally {
    t.done();
  }
});

test('#948 the Gemini job names no AGENTS.md as its context file', () => {
  const settings = JSON.parse(fs.readFileSync(path.join(systemRoot(), 'cloud-reviewer/gemini-settings.json'), 'utf8'));
  const names = [settings.context?.fileName ?? []].flat();
  for (const name of NOT_FOR_REVIEWERS) assert.equal(names.includes(name), false, `gemini-settings.json loads ${name}`);
});

test('#948 rational-trains/ and rational-trains/ci/ are packages of their own, outside the workspace', () => {
  const json = (file) => JSON.parse(readProduct(file));
  for (const dir of [systemRoot(), path.join(systemRoot(), 'ci')]) {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    assert.equal(pkg.private, true, `${dir}: private`);
    assert.equal(pkg.type, 'module', `${dir}: ES modules`);
    assert.match(pkg.engines?.node ?? '', /^>=\d+$/, `${dir}: engines`);
    assert.ok(Object.keys(pkg.bin ?? {}).length > 0, `${dir}: bin entries`);
    assert.equal(pkg.dependencies, undefined, `${dir}: no runtime dependency`);
    for (const name of Object.keys(pkg.devDependencies ?? {})) assert.ok(pkg.description.includes(name), `${dir}: its description says what ${name} is for`);
    for (const [name, target] of Object.entries(pkg.bin)) {
      const file = path.join(dir, target);
      assert.ok(fs.existsSync(file), `${dir} bin ${name}: ${target} exists`);
      assert.match(fs.readFileSync(file, 'utf8').split('\n')[0], /^#!\/usr\/bin\/env (node|bash)$/, `${dir} bin ${name}: ${target} starts with a shebang`);
    }
  }
  const workspace = readProduct('pnpm-workspace.yaml');
  assert.doesNotMatch(workspace, /["']?(rational-trains|tools)(\/|["'\n])/, 'neither is in the pnpm workspace');
  const scripts = json('package.json').scripts;
  assert.equal(scripts['test:reviewer'], "node --test --import ./rational-trains/lib/test-names.mjs 'rational-trains/cloud-reviewer/test/*.test.mjs'");
  assert.equal(scripts['test:ci'], "node --test --import ./rational-trains/lib/test-names.mjs 'rational-trains/ci/test/*.test.mjs'");
});
