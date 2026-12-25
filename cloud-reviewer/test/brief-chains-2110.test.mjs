import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { worktreePrefix } from '../../quality/sessions.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { copySystem } from '../../ci/test/fixtures/product.mjs';
import { BRIEF_BODY as BODY, trainRepo } from '../../ci/test/fixtures/train-repo.mjs';

const flat = (/** @type {string} */ s) => s.replace(/\s+/g, ' ').trim();

/** The brief --write makes, its body taken off: only the lines the brief writes itself. */
function written() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-2110-'));
  try {
    const body = path.join(d, 'body.md');
    const brief = path.join(d, 'lanes', '2110', 'brief.md');
    fs.writeFileSync(body, BODY);
    copySystem(path.join(d, 'rational-trains'), { tests: false });
    fs.writeFileSync(path.join(d, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_INSTALL_COMMAND=none\n');
    trainRepo(d, '0.8.1');
    const r = spawnSync(process.execPath, ['rational-trains/train/brief-check.mjs', '--write', brief, '--body', body, '--car', '2110', '--title', 'A title', '--branch', 'fix/2110-x', '--version', '0.8.1'], { cwd: d, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: d, ...NAMES_ENV } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const text = fs.readFileSync(brief, 'utf8');
    assert.ok(text.endsWith(`\n\n${BODY}`), 'the body last');
    return text.slice(0, -BODY.length);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
}

const isChainRule = (/** @type {string} */ s) => /\bchain/i.test(s) && s.includes('&&') && s.includes('||');
const isInstallRule = (/** @type {string} */ s) => s.includes('npm install') && /ad hoc/i.test(s) && /\bnever\b/i.test(s);

// protects: [2110-0250d1] a lane chaining git add, commit and the gate, or installing a package nobody planned, both refused by auto mode
test('[2110-0250d1] the brief --write makes says never chain with &&, ; or ||, and never install a package ad hoc', () => {
  const lines = written().split('\n');
  const rules = lines.slice(lines.findIndex((l) => l.startsWith('How to run commands there')));
  assert.ok(rules.some(isChainRule), 'a line under "How to run commands there": never chain two commands with &&, ; or ||');
  assert.ok(rules.some(isInstallRule), 'a line under "How to run commands there": never install a package ad hoc (npm install <package>, …)');
});

// protects: [2110-0250d1] train-lanes.md §4, which the brief's heading cites, without the brief's two rules
test('[2110-0250d1] train-lanes.md §4 carries the same two lines', () => {
  const doc = fs.readFileSync(path.join(productRoot(), 'docs/designs/train-lanes.md'), 'utf8');
  const start = doc.indexOf('\n## 4. What a lane does');
  assert.ok(start >= 0, '§4 is there');
  const end = doc.indexOf('\n## 5.', start);
  const chunks = doc.slice(start, end < 0 ? doc.length : end).split(/\n\s*\n|\n(?=\s*(?:[-*]|\d+\.)\s)/).map(flat);
  assert.ok(chunks.some(isChainRule), '§4: never chain two commands with &&, ; or ||');
  assert.ok(chunks.some(isInstallRule), '§4: never install a package ad hoc');
});

// protects: [2110-e62d69] the brief's own chained forms, git fetch && git worktree add and cd <worktree> && <command>
test('[2110-e62d69] the brief --write makes chains none of its own commands: git fetch and git worktree add are two, and no cd … &&', () => {
  const own = written();
  const wt = `${worktreePrefix()}2110`;
  assert.match(own, /(?:^|\s)git fetch -q origin(?:\s|$)/, 'git fetch -q origin is there');
  assert.match(own, new RegExp(`git worktree add -b fix/2110-x \\S*${wt} origin/train/0\\.8\\.1`), 'git worktree add is there');
  assert.doesNotMatch(own, /git fetch[^\n]*?(?:&&|\|\||;)\s*git worktree add/, 'git fetch and git worktree add chained');
  assert.doesNotMatch(own, /(?:^|[\s(:])cd\s+\S+\s*(?:&&|;|\|\|)/m, 'a command starting with cd … &&');
  for (const line of own.split('\n').filter((l) => !isChainRule(l))) {
    assert.doesNotMatch(line, /\S\s+(?:&&|\|\|)\s+\S/, `two commands chained: ${line.slice(0, 200)}`);
  }
});
