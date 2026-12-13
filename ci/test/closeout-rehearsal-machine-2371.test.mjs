import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { candidate, created, FACTORY, git, install, names, published, world } from './fixtures/rehearsal-world.mjs';
import { wizardCommits } from '../../train/setup/rehearsal-repos.mjs';

const WORDS = "An older release's words for the direction's pointer.\n";

// The clone's own wizard as an older release's is: it lays its own words in AGENTS.md over the candidate bootstrap's, and its machine
// step offers the dispatcher only once the wizard's files are on origin/main, offering to commit them first.
const OLDER = `const fs = require('node:fs'); const path = require('node:path'); const { spawnSync } = require('node:child_process');
const [tools, older, rel, ...a] = process.argv.slice(2);
const full = rel === 'train/setup/wizard.mjs' && !a.includes('--plan') && !a.includes('--only') && JSON.parse(older).includes(path.basename(process.cwd()));
const was = fs.existsSync('AGENTS.md') ? fs.readFileSync('AGENTS.md', 'utf8') : '';
if (full && !was.includes(${JSON.stringify(WORDS)})) fs.writeFileSync('AGENTS.md', was + ${JSON.stringify(WORDS)});
const r = spawnSync(process.execPath, [tools, rel, ...a], { encoding: 'utf8' });
process.stderr.write(r.stderr);
if (!full || r.status !== 0) { process.stdout.write(r.stdout); process.exit(r.status ?? 1); }
const off = spawnSync('git', ['status', '--porcelain', '--', 'rational-trains.product.conf', '.claude/settings.json', 'AGENTS.md'], { encoding: 'utf8' }).stdout.split('\\n').filter(Boolean).map((l) => l.slice(3));
const report = JSON.parse(r.stdout); const step = report.steps.find((s) => s.id === 'machine-install');
if (off.length) Object.assign(step, { status: 1, lines: [{ mark: '❌', text: 'not on origin/main yet: ' + off.join(', ') + "; the commands below carry the wizard's changes alone" }], commands: [
  { name: 'machine-install.product-commit', kind: 'yes', argv: ['git', '-C', process.cwd(), 'commit', '-m', "Rational Trains: the wizard's facts", '--', ...off], result: 'not run: it waits for your yes' },
  { name: 'machine-install.product-push', kind: 'yes', argv: ['git', '-C', process.cwd(), 'push', 'origin', 'main'], result: 'not run: it waits for your yes' } ] });
process.stdout.write(JSON.stringify(report));
`;

/** The wizard of each repository of `older` run as an older release's. @param {ReturnType<typeof world>} w @param {string[]} older */
function olderWizards(w, older) {
  const wrapper = path.join(path.dirname(w.hub), 'older.cjs');
  fs.writeFileSync(wrapper, OLDER);
  const tool = w.io.tool;
  w.io.tool = (system, rel) => {
    const [node, tools, ...rest] = tool(system, rel);
    return rel === 'train/setup/wizard.mjs' ? [node, wrapper, tools, JSON.stringify(older), ...rest] : [node, tools, ...rest];
  };
}

// protects: [2371-8b9618] the checkout fixtures at the release before, the bridge walk's and the last of the line before, whose older wizard re-words AGENTS.md, carry its commit to main and pass their machine rung
test('[2371-8b9618] --release-check: an older release\'s wizard that re-words AGENTS.md still gets its dispatcher installed, via a checkout at the release before, on the walk and at the last of the line before', async () => {
  const w = world();
  const built = candidate('0.8.0', '0.8.1', '0.7.9');
  published(w, { n: '0.8.0', from: built.candidate, artifact: built.n, line: built.line });
  const [one, , three, , five] = names(5);
  olderWizards(w, [one, three, five]);
  const r = await w.run(['--release-check', '--from', built.candidate, '--source', FACTORY, '--walk', 'v0.1.0,v0.8.0']);
  assert.equal(r.code, 0, r.text);
  for (const name of [one, three, five]) {
    assert.match(r.text, new RegExp(`^✅ ${name} conf: .*, then AGENTS\\.md, which the clone's own wizard offers to commit as its own, pushed to main$`, 'm'));
    assert.match(r.text, new RegExp(`^✅ ${name} machine: read back: dispatch\\.sh --status installed, `, 'm'));
    assert.ok(git(path.join(w.scratch, name), 'show', 'origin/main:AGENTS.md').endsWith(WORDS.trim()), `${name}: the older words on main`);
  }
});

// protects: [2371-8b9618] an install of the version under test never has its own wizard's offer carried, so a candidate that leaves its own file off main stays its machine rung's finding
test("[2371-8b9618] --install: the version under test's own wizard offer is left as it is, never committed by the conf rung", async () => {
  const w = await created();
  const [one] = names(1);
  olderWizards(w, [one]);
  const r = await install(w);
  assert.match(r.text, new RegExp(`^✅ ${one} conf: [^\\n]*committed alone, pushed to main$`, 'm'));
  assert.notEqual(git(path.join(w.scratch, one), 'status', '--porcelain', '--', 'AGENTS.md'), '', 'AGENTS.md left as the wizard laid it');
});

// protects: [2371-8b9618] the files of the machine step's own commit offer are read from its argv after --, and nothing where it offers none
test('[2371-8b9618] wizardCommits reads the files the machine step offers to commit as its own', () => {
  const step = (/** @type {any[]} */ commands) => ({ steps: [{ id: 'deployment', commands: [] }, { id: 'machine-install', commands }] });
  const commit = { name: 'machine-install.product-commit', kind: 'yes', argv: ['git', '-C', '/r', 'commit', '-m', 'm', '--', 'AGENTS.md', 'docs/product.md'] };
  assert.deepEqual(wizardCommits(step([commit])), ['AGENTS.md', 'docs/product.md']);
  assert.deepEqual(wizardCommits(step([{ name: 'machine-install.dispatcher', kind: 'terminal', argv: ['dispatch.sh', '--install'] }])), []);
  assert.deepEqual(wizardCommits(step([{ ...commit, argv: ['git', 'commit'] }])), []);
  for (const report of [null, {}, { steps: 'none' }]) assert.deepEqual(wizardCommits(report), []);
});
