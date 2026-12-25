import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { main, STATE } from '../../train/setup/rehearsal.mjs';
import { MACHINE_MARK } from '../../train/setup/rehearsal-machine.mjs';
import { create, owedOf, ownerStep, OWED, settle } from '../../train/setup/rehearsal-repos.mjs';
import { MARK } from '../../train/deployment.mjs';

const DATE = '2026-12-24';
const NOW = `${DATE}T09:30:00.000Z`;
const OWNER = 'first-owner';
const names = (count) => Array.from({ length: count }, (_, i) => `rt-rehearsal-${DATE}-${i + 1}`);

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rehearsal-leftovers-2334-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scratch = path.join(root, 'scratch');
  const home = path.join(root, 'home');
  const candidate = path.join(root, 'candidate');
  for (const dir of [scratch, home, candidate]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(candidate, 'VERSION'), '0.3.0\n');
  const calls = [];
  const said = [];
  const standing = new Set();
  const io = {
    home, env: { HOME: home, PATH: '' }, platform: 'linux', tty: false,
    copy: () => null, now: () => new Date(NOW), say: (line) => said.push(line),
    run: (file, args) => {
      calls.push([file, ...args]);
      if (file === 'git' && args.includes('rev-parse')) return { status: 0, stdout: 'fixture-current-head\n', stderr: '' };
      assert.equal(file, 'git');
      assert.equal(args[0], 'clone');
      return { status: 1, stdout: '', stderr: 'fixture stops before building release artifacts' };
    },
    gh: (args) => {
      calls.push(['gh', ...args]);
      assert.equal(args[0], 'repo');
      if (args[1] === 'list') return JSON.stringify([...standing].filter((full) => full.startsWith(`${args[2]}/`)).map((full) => ({ name: path.basename(full) })));
      if (args[1] === 'delete') {
        if (args[2].startsWith(`${OWNER}/`)) throw new Error('HTTP 403: delete_repo');
        standing.delete(args[2]);
        return '';
      }
      assert.equal(args[1], 'view');
      if (!standing.has(args[2])) throw new Error('GraphQL: Could not resolve to a Repository');
      return JSON.stringify({ name: path.basename(args[2]) });
    },
  };
  return {
    scratch, io, calls, standing,
    seed: (state) => fs.writeFileSync(path.join(scratch, STATE), JSON.stringify(state)),
    state: () => JSON.parse(fs.readFileSync(path.join(scratch, STATE), 'utf8')),
    report: () => fs.readFileSync(path.join(scratch, `rehearsal-${DATE}.md`), 'utf8'),
    async run() {
      const before = said.length;
      const code = await main(['--release-check', '--owner', 'second-owner', '--from', candidate, '--source', 'example/system', '--walk', 'v0.1.0,v0.2.0', '--scratch', scratch], { io });
      return { code, text: said.slice(before).join('\n') };
    },
  };
}

// protects: [2334-5fea45] replacing a check qualifies each old debt before its owner changes, and resumes prune only debts read gone by their original full names (integration)
test('[2334-5fea45] another candidate passes settlement and keeps the previous owner when starting its fresh check', async (t) => {
  const w = fixture(t);
  const [name, system] = names(2);
  w.standing.add(`${OWNER}/${name}`);
  w.standing.add(`${OWNER}/${system}`);
  w.standing.add(`second-owner/${name}`);
  w.seed({ date: DATE, owner: OWNER, check: true, created: true, machine: MACHINE_MARK,
    repos: [{ name, tasks: [], rungs: { delete: { mark: OWED } } }],
    system: { name: system, initial: '0.1.0', target: '0.2.0', commit: 'fixture-earlier-head', owed: 'delete_repo' } });
  const result = await w.run();
  assert.equal(result.code, 1, 'settlement must reach the deliberate artifact-build stop instead of refusing the candidate');
  assert.match(result.text, /⏳ left from the earlier check, still for the owner to delete:/);
  assert.match(result.text, /fixture stops before building release artifacts/);
  assert.deepEqual(w.state().left, [{ owner: OWNER, name }, { owner: OWNER, name: system }]);
  assert.equal(w.state().owner, 'second-owner');
  assert.ok(w.calls.some((args) => args[0] === 'gh' && args[2] === 'list' && args[3] === 'second-owner'), 'the fresh check lists names under its new owner');
  assert.ok(w.standing.has(`second-owner/${name}`), 'an identical name under the new owner is untouched');
});

test('[2334-5fea45] a resumed check owes inherited repositories until gone and leaves another owner\'s identical name untouched', async (t) => {
  const w = fixture(t);
  const [name, system] = names(2);
  const left = [{ owner: OWNER, name }];
  w.standing.add(`${OWNER}/${name}`);
  w.standing.add(`second-owner/${name}`);
  w.seed({ date: DATE, owner: 'second-owner', check: true, created: true, machine: MACHINE_MARK, repos: [], left,
    system: { name: system, initial: '0.2.0', target: '0.3.0', commit: 'fixture-current-head', deleted: NOW } });
  const resumed = await w.run();
  assert.equal(resumed.code, 4, resumed.text);
  assert.deepEqual(w.state().left, left);
  assert.ok(resumed.text.includes(`gh repo delete ${OWNER}/${name} --yes`), resumed.text);
  const report = w.report();
  assert.match(report, new RegExp(`gh repo delete <[^>]+>/${name} --yes`));
  assert.ok(!report.includes(OWNER), 'the report must replace the earlier owner login with a placeholder');
  w.standing.delete(`${OWNER}/${name}`);
  const gone = await w.run();
  assert.equal(gone.code, 0, gone.text);
  assert.deepEqual(w.state().left ?? [], []);
  assert.doesNotMatch(gone.text, /Left for the owner to delete/);
  assert.doesNotMatch(w.report(), /gh repo delete/);
  assert.ok(w.standing.has(`second-owner/${name}`));
  assert.ok(!w.calls.some((args) => args[0] === 'gh' && args[2] === 'delete' && args[3] === `second-owner/${name}`));
  assert.ok(!w.calls.some((args) => args.includes('clone')), 'resuming never builds another candidate');
});

test('[2334-5fea45] fresh repository names skip the new owner\'s occupied names (integration)', (t) => {
  const w = fixture(t);
  const [occupied, free] = names(2);
  const calls = [];
  const state = { date: DATE, owner: 'second-owner', repos: [] };
  let issue = 0;
  const io = { ...w.io, run: () => ({ status: 0, stdout: '', stderr: '' }), gh: (args) => {
    calls.push(args);
    if (args[0] === 'repo' && args[1] === 'list') return JSON.stringify([{ name: occupied }]);
    if (args[0] === 'issue') return `https://github.com/second-owner/${free}/issues/${++issue}`;
    assert.equal(args[1], 'create');
    return '';
  } };
  const result = create({ io, state, scratch: w.scratch }, 1, null);
  assert.equal(result.mark, MARK.ok, result.text);
  assert.deepEqual(state.repos.map((repo) => repo.name), [free]);
  assert.ok(calls.some((args) => args[1] === 'create' && args[2] === `second-owner/${free}`));
});

test('[2334-5fea45] the owed list includes inherited and current repositories with their own owners (unit)', () => {
  const [name, system] = names(2);
  const state = {
    owner: 'second-owner',
    repos: [{ name, rungs: { delete: { mark: OWED } } }],
    system: { name: system, owed: 'delete_repo' },
    left: [{ owner: 'first-owner', name }, { owner: 'third-owner', name }],
  };
  const lines = ownerStep({ state }, owedOf(state));
  assert.deepEqual(new Set(lines), new Set([
    'gh auth refresh -s delete_repo',
    `gh repo delete second-owner/${name} --yes`,
    `gh repo delete second-owner/${system} --yes`,
    `gh repo delete first-owner/${name} --yes`,
    `gh repo delete third-owner/${name} --yes`,
  ]));
});

test('[2334-5fea45] settling retries inherited repositories by stored owner even when current repositories are already deleted (unit)', () => {
  const [name] = names(1);
  const calls = [];
  const said = [];
  const io = {
    say: (line) => said.push(line),
    gh: (args) => {
      calls.push(args);
      if (args[1] === 'delete') throw new Error('HTTP 403: delete_repo');
      return JSON.stringify({ name });
    },
  };
  const kept = {
    owner: 'second-owner',
    repos: [{ name, rungs: { delete: { mark: MARK.ok } } }],
    left: [{ owner: 'first-owner', name }],
  };
  const result = settle(io, kept, '/unused-scratch');
  assert.ok(calls.some((args) => args[1] === 'delete' && args[2] === `first-owner/${name}`), 'inherited debts are retried');
  assert.ok(calls.some((args) => args[1] === 'view' && args[2] === `first-owner/${name}`), 'an unsuccessful deletion is checked by its original full name');
  assert.ok(calls.every((args) => args[2] !== `second-owner/${name}`));
  assert.notEqual(result, true, 'deletion debts alone do not refuse another candidate');
  assert.match(said.join('\n'), /⏳ left from the earlier check, still for the owner to delete:/);
});

test('[2334-74e44b] a different candidate is still refused while the previous check is under way (unit)', () => {
  const calls = [];
  const said = [];
  const kept = { owner: OWNER, repos: [{ name: names(1)[0], rungs: { create: { mark: MARK.ok } } }] };
  assert.equal(settle({ say: (line) => said.push(line), gh: (args) => calls.push(args) }, kept, '/unused-scratch'), true);
  assert.match(said.join('\n'), /refused, nothing done: .* is under way: --delete it first, or give another --scratch/);
  assert.deepEqual(calls, [], 'an unfinished check is neither deleted nor replaced');
});
