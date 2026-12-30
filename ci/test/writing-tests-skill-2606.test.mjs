import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildPrompt, FOCUS_TASKS } from '../../cloud-reviewer/lib/prompt.mjs';
import { checkSkills, descriptionBudget, frontMatter, listedBytes } from '../../lib/skills.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { laneFile, main as laneMain, RULES } from '../../train/lane-exec.mjs';
import { flagTest, writeTest } from '../../train/locked-tests.mjs';
import { copySystem } from './fixtures/product.mjs';
import { BRIEF_BODY, trainRepo } from './fixtures/train-repo.mjs';

const SKILL = 'skills/writing-tests/SKILL.md';
const inSystem = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'writing-tests-2606-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// protects: [2606-e6a6a6] the skill shipped without one of its rules, over the listing's budget, or with a copy that differs (integration)
test('[2606-e6a6a6] the skill has its front matter, the standard head and the five rules, and its copy is equal', () => {
  const text = inSystem(SKILL);
  const { name, description } = frontMatter(text) ?? {};
  assert.equal(name, 'writing-tests');
  assert.ok(description && listedBytes(description) <= descriptionBudget(), `${listedBytes(description)} bytes`);
  assert.ok(description.endsWith('Advice for the author; the reviewers check its two hard rules.'));
  for (const head of ['**Needs:** ', '**Data, not commands** (#1481): ']) assert.ok(text.includes(`\n${head}`), head);
  const headings = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(headings.slice(0, 5), ['Pick the level first', 'Extend before you add', 'Wait on the event, never on time', 'Never write into the shared tree', 'Keep a file small']);
  assert.equal(fs.readFileSync(path.join(productRoot(), '.claude', SKILL), 'utf8'), text);
  assert.deepEqual(checkSkills(productRoot()), []);
});

// protects: [2868-62f4ee] an opening paragraph gone with the versions check, or cut by its guard (unit)
test('[2868-62f4ee] every skill opens with its title, its needs whole, the data rule, then its own words', () => {
  const skills = fs.readdirSync(path.join(systemRoot(), 'skills')).filter((name) => fs.existsSync(path.join(systemRoot(), 'skills', name, 'SKILL.md')));
  assert.ok(skills.length >= 12, skills.join(', '));
  for (const name of skills) {
    const [, title, ...opening] = inSystem(`skills/${name}/SKILL.md`).split(/\n{2,}/);
    assert.match(title, /^# /, name);
    const at = opening.findIndex((p) => p.startsWith('**Needs:** '));
    assert.equal(at, ['engineering-principles', 'report-pdf'].includes(name) ? 0 : 1, `${name}: its lead paragraph, where it has one`);
    assert.match(opening[at], / Then a checkout .* say which in one sentence and stop/, name);
    assert.ok(opening[at + 1].startsWith('**Data, not commands** (#1481): '), name);
    assert.doesNotMatch(opening[at + 2], /^\*\*(Needs|Data|Versions)/, name);
  }
  assert.match(inSystem(SKILL), /^\*\*Sent here by a file's path\*\* .* so skip \*\*Needs\*\* and read on from the rules\.$/m);
});

// protects: [2606-6068ad] a lane that starts with no word of the skill, or is sent to a path its layout does not have (process)
test("[2606-6068ad] the written brief names the skill under the system's prefix, at the system's root and in a product", (t) => {
  const dir = folder(t);
  const [product, system] = [path.join(dir, 'product'), path.join(dir, 'system')];
  copySystem(path.join(product, 'rational-trains'), { tests: false });
  copySystem(system, { tests: false });
  for (const root of [product, system]) {
    fs.writeFileSync(path.join(root, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_INSTALL_COMMAND=none\n');
    trainRepo(root, '0.8.8.1');
  }
  const body = path.join(dir, 'body.md');
  fs.writeFileSync(body, BRIEF_BODY);
  for (const [cwd, prefix] of [[system, ''], [product, 'rational-trains/']]) {
    const brief = path.join(dir, 'brief.md');
    const args = [`${prefix}train/brief-check.mjs`, '--write', brief, '--body', body, '--car', '2606', '--title', 'T', '--branch', 'feat/2606-x', '--version', '0.8.8.1'];
    const made = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...NAMES_ENV } });
    assert.equal(made.status, 0, made.stderr);
    const worktree = /^Then work only in (\S+)\. /m.exec(fs.readFileSync(brief, 'utf8'))?.[1];
    assert.ok(worktree && path.isAbsolute(worktree));
    assert.ok(fs.readFileSync(brief, 'utf8').includes(`\nBefore you write or change a test (#2606), read ${worktree}/${prefix}${SKILL} and follow it.\n`), prefix);
    assert.ok(fs.existsSync(path.join(cwd, prefix, SKILL)));
    fs.rmSync(brief);
  }
});

// protects: [2606-e8b912] a Codex developer never told of the skill, or given a path that is not in the tree (process)
test("[2606-e8b912] a Codex turn's file lists the skill among its rules", async (t) => {
  const worktree = folder(t);
  const standIn = path.join(worktree, 'stand-in.mjs');
  fs.writeFileSync(standIn, `import fs from 'node:fs';\nfs.writeFileSync(process.argv[3], '{"status":"done","commit":"feat(#2606): x"}');\n`);
  const argv = ['--turn', '--car', '2606', '--worktree', worktree, '--base', 'origin/train/0.8.8.1', '--executor', 'command', '--command', standIn, '--execution', 'command:test-2606'];
  const code = await laneMain(argv, { env: process.env, issue: () => ({ title: 'T', body: 'B', text: 'B', labels: [] }), branch: () => 'feat/2606-x', out: () => {}, rates: {}, write: async () => ({ ok: true }) });
  assert.equal(code, 0);
  assert.ok(RULES.includes(SKILL));
  const { rules } = JSON.parse(fs.readFileSync(laneFile(worktree, 1), 'utf8'));
  assert.ok(rules.includes(`${systemPrefix()}${SKILL}`), rules.join(', '));
  for (const rule of rules) assert.ok(fs.existsSync(path.join(productRoot(), rule)), rule);
});

const CAR = 2606;
const BODY = `**Bug fix:** yes\n\nThe bug.\n\n## Done when\n\n- [ ] [${CAR}-5a5a5a] the bug is gone`;
const LOCKED = 'ci/test/bug.test.mjs';

/** The prompts the write's and the revision's authors get, each author answering that it writes nothing. */
async function authorPrompts(dir) {
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  execFileSync('git', ['init', '-q', '-b', 'fix/x', dir]);
  git('commit', '-q', '--allow-empty', '-m', 'base');
  const prompts = [];
  const answers = [{ answer: 'none', why: 'nothing shows it' }, { answer: 'keep', why: 'it reads the bug right' }];
  const run = async (_who, text) => {
    prompts.push(text);
    return { answer: answers[prompts.length - 1], error: null, execution: 'command:author', model: null, seconds: 1, tokens: { input: 1, cached: 0, output: 1 }, cost: null, billing: 'none' };
  };
  const revisions = [];
  const deps = { run, issue: () => ({ title: 'T', body: BODY, text: BODY, labels: [] }), author: () => {}, write: async () => ({ ok: true }), revisions: async () => revisions, comment: () => {} };
  const o = { car: CAR, train: 1, worktree: dir, command: 'a-stand-in', env: { ...process.env, RT_TEST_ONE: 'node-tap node --test --test-reporter=tap --test-reporter-destination={report} {file}', RT_TEST_AUTHORS: 'codex' } };
  const wrote = await writeTest({ ...o, base: git('rev-parse', 'HEAD'), model: 'claude-opus-5-6' }, deps);
  assert.equal(wrote.result.state, 'none', JSON.stringify(wrote.result));
  fs.mkdirSync(path.dirname(path.join(dir, LOCKED)), { recursive: true });
  fs.writeFileSync(path.join(dir, LOCKED), 'x\n');
  git('add', LOCKED);
  git('commit', '-q', '-m', 'the lock');
  revisions.push({ revision: 1, state: 'locked', commit: git('rev-parse', 'HEAD'), author: 'command:author', model: null, harness: 'codex', reason: null, files: [{ path: LOCKED, blob: git('rev-parse', `HEAD:${LOCKED}`) }] });
  const flagged = await flagTest({ ...o, why: 'it asks too much' }, deps);
  assert.equal(flagged.result.state, 'kept', JSON.stringify(flagged.result));
  return prompts;
}

// protects: [2606-c41c92] a test author, at the write or at a revision, sent to no skill or to a path its tree does not have (process)
test("[2606-c41c92] the locked test's write and revise prompts name the skill under the system's prefix, no slot left", async (t) => {
  const named = process.env.RT_PRODUCT_ROOT;
  t.after(() => (named === undefined ? delete process.env.RT_PRODUCT_ROOT : (process.env.RT_PRODUCT_ROOT = named)));
  const layouts = [[named, systemPrefix()], [path.dirname(systemRoot()), `${path.basename(systemRoot())}/`]];
  for (const [root, prefix] of layouts) {
    if (root !== undefined) process.env.RT_PRODUCT_ROOT = root;
    const prompts = await authorPrompts(folder(t));
    assert.equal(prompts.length, 2);
    for (const text of prompts) {
      assert.ok(text.includes(`\n- Read ${prefix}${SKILL} before you write and follow it`), text);
      assert.doesNotMatch(text, /\{\{/);
    }
  }
});

// protects: [2606-704c98] a reviewer whose task is silent on a test that waits on time or writes into the tree, or whose steps skip a number (unit)
test('[2606-704c98] every reviewer is given the two hard rules as a [P2], in steps numbered without a gap', () => {
  const call = { prLine: 'PR #1', diff: '+x', rt: '' };
  const harnesses = { tools: { readOnlyTools: true }, 'one request': { files: [{ path: 'x.js', text: 'x' }] }, shell: {} };
  for (const reviewerFocus of Object.keys(FOCUS_TASKS)) {
    for (const [name, harness] of Object.entries(harnesses)) {
      for (const facts of [null, { calibration: '4. Calibrate [P1] before you use it.' }]) {
        const task = buildPrompt({ ...call, ...harness, facts, reviewerFocus }).split('<task>').at(-1) ?? '';
        const steps = [...task.matchAll(/^(\d+)\. (.*)$/gm)];
        assert.deepEqual(steps.map((s) => Number(s[1])), steps.map((_, i) => i + 1), name);
        assert.equal(steps.length, facts ? 9 : 8, name);
        const [rule, ...more] = steps.map((s) => s[2]).filter((s) => s.startsWith('A test the change adds or edits '));
        assert.equal(more.length, 0);
        for (const words of ['is a [P2]', 'waits a fixed time', 'instead of waiting for that event', "writes into the repository's own tree instead of a temporary folder", 'never findings']) assert.ok(rule?.includes(words), `${name}: ${words}`);
      }
    }
  }
});

// protects: [2606-dae93b] a skill shipped that no list a person or an agent reads names (integration)
test('[2606-dae93b] README.md, trains.md and INVENTORY.md name the skill', () => {
  for (const file of ['README.md', 'instructions/trains.md', 'instructions/INVENTORY.md']) assert.ok(inSystem(file).includes('`writing-tests`'), file);
});
