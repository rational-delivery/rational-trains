import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { completeRepair, openRepair, workspaceAt } from '../../train/update-repair.mjs';
import { BRANCH, CONF, DECIDED, elsewhere, forge, git, go, product, QUEUED } from './fixtures/updated-product.mjs';

/** An update of a product of its own, its pull request left open. */
const opened = async () => {
  const p = product([QUEUED]);
  const g = forge(p);
  const open = await go(p, g);
  assert.equal(open.outcome.state, 'waiting', open.text);
  return { p, g };
};
const sh = (/** @type {string} */ command) => execFileSync('sh', ['-c', command], { stdio: 'ignore' });
const commit = (/** @type {string} */ dir, /** @type {string} */ message, /** @type {string} */ file = '') => {
  if (file) fs.writeFileSync(path.join(dir, file), `${message}\n`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', message);
};
/** @param {ReturnType<typeof product>} p */
const branches = (p) => [p.repo, p.origin].map((dir) => git(dir, 'branch', '--list', '--format=%(objectname)', BRANCH));
/** @param {ReturnType<typeof product>} p */
const record = (p) => path.join(git(p.trial, 'rev-parse', '--absolute-git-dir'), 'rational-trains-update.json');

// protects: a person's uncommitted file or commit gone with the trial of a merged update, unsaid (integration)
test("#2703 a run after the merge leaves a trial that holds a person's file or commit, says how to remove it, and is updated all the same", async () => {
  const { p, g } = await opened();
  g.merge();
  const last = git(p.trial, 'rev-parse', 'HEAD');
  const [uncommitted, theirs] = [/ holds changes nobody committed$/, /, a commit of someone else's$/];
  const touches = [
    ['a new file', uncommitted, () => fs.writeFileSync(path.join(p.trial, 'notes.txt'), 'mine\n')],
    ['an edit', uncommitted, () => fs.appendFileSync(path.join(p.trial, CONF), '# mine\n')],
    ['a commit', theirs, () => commit(p.trial, 'a fix by hand', 'notes.txt')],
    ['a merge of their own branch', theirs, () => {
      git(p.trial, 'checkout', '-q', '-b', 'mine');
      commit(p.trial, 'a fix by hand', 'notes.txt');
      git(p.trial, 'checkout', '-q', BRANCH);
      git(p.trial, 'merge', '-q', '--no-ff', '--no-edit', 'mine');
    }],
    ['a commit with no record of what the update pushed', theirs, () => (commit(p.trial, 'a fix by hand'), fs.renameSync(record(p), `${record(p)}.away`))],
    ['a commit on origin alone', /its branch on origin is at [0-9a-f]{8}, a commit of someone else's$/, () => elsewhere(p, BRANCH, '# a fix by hand')],
  ];
  let command = '';
  for (const [i, [what, why, touch]] of touches.entries()) {
    touch();
    const holds = () => [...branches(p), git(p.trial, 'status', '--porcelain')];
    const was = holds();
    const r = await go(p, g, { machine: i % 2 === 1 });
    assert.deepEqual([r.code, r.outcome.state], [0, 'updated'], `${what}: ${r.text}`);
    assert.equal(git(p.wt, 'rev-parse', 'HEAD'), git(p.origin, 'rev-parse', 'main'), what);
    assert.deepEqual(holds(), was, what);
    assert.match(/^ {2}the trial: kept, since (.*)$/m.exec(r.text)?.[1] ?? r.text, why, what);
    command = /^ {2}the trial of the merged update, .*, then remove it: (.*)$/m.exec(r.text)?.[1] ?? assert.fail(r.text);
    git(p.trial, 'reset', '-q', '--hard', last);
    git(p.trial, 'clean', '-qfd');
    if (fs.existsSync(`${record(p)}.away`)) fs.renameSync(`${record(p)}.away`, record(p));
  }
  sh(command);
  assert.deepEqual([fs.existsSync(p.trial), ...branches(p)], [false, '', ''], command);
});

// protects: trials that pile up, each one refusing the next update: the queue's own commits, a session's or an older updater's trial taken for a person's (integration)
test("#2703 the trial goes with the merge where only the update, the queue or a session's recorded repair wrote in it", async () => {
  const push = (p) => git(p.trial, 'push', '-q', 'origin', BRANCH);
  const wrote = {
    'nobody else': () => {},
    'the queue, run by hand': (p) => {
      elsewhere(p, 'main', '# meanwhile');
      git(p.trial, 'fetch', '-q', 'origin');
      git(p.trial, 'merge', '-q', '--no-edit', 'origin/main');
      commit(p.trial, 'chore: release through the queue (#614)');
      push(p);
    },
    "a session's repair": (p) => {
      const at = () => workspaceAt({ root: p.repo, version: '0.3.0', deployment: null });
      openRepair(at());
      commit(p.trial, 'a repair', 'repaired.txt');
      push(p);
      completeRepair(at());
    },
    'an updater that kept no record': (p) => fs.rmSync(record(p)),
  };
  for (const [i, [who, write]] of Object.entries(wrote).entries()) {
    const { p, g } = await opened();
    write(p);
    g.merge();
    const r = await go(p, g, { machine: i % 2 === 0 });
    assert.deepEqual([r.code, r.outcome.state], [0, 'updated'], `${who}: ${r.text}`);
    assert.deepEqual([fs.existsSync(p.trial), ...branches(p)], [false, '', ''], `${who}: ${r.text}`);
  }
});

// protects: a file a person saved in the trial while the queue ran, gone with the merge it made (integration)
test('#2703 the run whose own queue merged keeps a trial somebody wrote in meanwhile', async () => {
  const p = product([QUEUED, DECIDED]);
  const g = forge(p);
  const queue = () => (commit(p.trial, 'chore: release through the queue (#614)'), git(p.trial, 'push', '-q', 'origin', BRANCH), g.merge(), fs.writeFileSync(path.join(p.trial, 'notes.txt'), 'mine\n'), { status: 0 });
  const r = await go(p, g, { queue });
  assert.deepEqual([r.code, r.outcome.state, fs.existsSync(path.join(p.trial, 'notes.txt'))], [0, 'updated', true], r.text);

  const lock = path.join(stateDir(p.home, null), 'dispatch-lock.json');
  for (const pulled of [false, true]) {
    if (pulled) git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');
    fs.writeFileSync(lock, JSON.stringify({ train: 9, startedAt: '2026-11-03T08:00:00Z' }));
    const later = await go(p, g);
    assert.deepEqual([later.code, later.outcome.state, fs.existsSync(path.join(p.trial, 'notes.txt'))], [0, 'updated', true], `a train runs, and the machine step is done: ${later.text}`);
    assert.match(later.text, /^ {2}nothing to update$/m);
    assert.match(later.text, /^ {2}the trial: kept, since /m);
    fs.rmSync(lock);
  }
  fs.rmSync(path.join(p.trial, 'notes.txt'));
  const gone = await go(p, g);
  assert.deepEqual([gone.outcome.state, fs.existsSync(p.trial)], ['updated', false], gone.text);
});

// protects: an update dropped by the commands it printed that can never be made again, its old branch on origin refusing the push (integration)
test('#2703 after the printed commands for a closed pull request, the same update pushes its branch and opens its own', async () => {
  const printed = {
    'by the update run again': async (p, g) => (await go(p, g)).outcome.command,
    'by --machine': async (p, g) => (await go(p, g, { machine: true })).text.split('\n').flatMap((l) => /^ {2}or drop the update: (.*)$/.exec(l)?.[1] ?? []).join(' && '),
    'by a trial refused for a branch whose folder was deleted': async (p, g) => (fs.rmSync(p.trial, { recursive: true }), (await go(p, g)).outcome.command),
    'by a trial refused for the branch an earlier one left': async (p, g) => (git(p.repo, 'worktree', 'remove', '--force', p.trial), (await go(p, g)).outcome.command),
  };
  for (const [where, commandOf] of Object.entries(printed)) {
    const { p, g } = await opened();
    g.state = 'CLOSED';
    const first = git(p.origin, 'rev-parse', BRANCH);
    const command = await commandOf(p, g);
    assert.equal(git(p.origin, 'rev-parse', BRANCH), first, 'the update itself removes nothing on origin');
    sh(command);
    const r = await go(p, g);
    assert.deepEqual([r.code, r.outcome.state, r.outcome.pr, g.opened, g.state], [0, 'waiting', 7, 2, 'OPEN'], `${where}: ${r.text}`);
    assert.equal(git(p.origin, 'rev-parse', BRANCH), git(p.trial, 'rev-parse', 'HEAD'), where);
  }
  const { p, g } = await opened();
  git(p.repo, 'worktree', 'remove', '--force', p.trial);
  const colleagues = await go(p, g);
  assert.match(colleagues.outcome.command, / branch -D /, colleagues.text);
  assert.doesNotMatch(colleagues.text, /push origin/, 'an open pull request, a colleague\'s perhaps, loses no branch');

  git(p.repo, 'worktree', 'add', '-q', p.trial, BRANCH);
  g.state = 'CLOSED';
  git(p.origin, 'branch', '-D', BRANCH);
  assert.doesNotMatch((await go(p, { ...g, gh: (args) => (args.includes('number,state,url,headRefOid') ? JSON.stringify({ number: 7, state: 'CLOSED', url: '', headRefOid: '' }) : g.gh(args)) })).outcome.command, /push origin/, 'gone from origin already');
});
