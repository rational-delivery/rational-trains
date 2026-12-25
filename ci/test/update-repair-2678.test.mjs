import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { stateDir } from '../../lib/files.mjs';
import { pollUntil, running } from '../../lib/supervise.mjs';
import { releasesDir } from '../../lib/system-root.mjs';
import { childEnv } from '../../train/ops/hub.mjs';
import { keepRun, keptRun } from '../../train/update-trial.mjs';
import { closeRepair, completeRepair, leaveRepair, openRepair, workspaceAt } from '../../train/update-repair.mjs';
import { beginUpgrade, endUpgrade, readUpgrade, setEntry } from '../../train/upgrade-record.mjs';
import { copySystem } from './fixtures/product.mjs';
import { layTmux } from './fixtures/session-tmux.mjs';
import { BRANCH, CONF, copyOn, DECIDED, dir, elsewhere, forge, git, go, product, QUEUED, SYSTEM, tools } from './fixtures/updated-product.mjs';

const VERSION = '0.3.0';
/** @type {number[]} */
const pids = [];
// protects: #2701 C13 a stand-in session that runs on for ever after this file; the fixture's own hook, the first registered, has ended it (process)
after(async () => {
  assert.equal(pids.length, 1, 'one test here starts a session');
  assert.equal((await pollUntil(() => (pids.some(running) ? null : true), { timeoutMs: 30_000, everyMs: 50 })).timedOut, false, `still running: ${pids.filter(running)}`);
});

const at = (p) => workspaceAt({ root: p.repo, version: VERSION, deployment: null });
/** A session's work in the trial: one file changed and committed. */
const commit = (p, file, text = 'export const fixed = true;\n') => {
  fs.mkdirSync(path.dirname(path.join(p.trial, file)), { recursive: true });
  fs.appendFileSync(path.join(p.trial, file), text);
  git(p.trial, 'add', file);
  git(p.trial, 'commit', '-qm', `a repair of ${file}`);
};
const NO_PUSH = tools({ over: (cmd, args) => (args.join(' ').endsWith(`push -q -u origin ${BRANCH}`) ? { status: 1, stdout: '', stderr: 'error: failed to push some refs' } : null) });
/** The updater's tools, the copy's smoke run red. */
const RED = (cmd, args, options) => (String(args[0]).endsWith('ci/system-smoke.mjs') ? { status: 1, stdout: 'FAILED  imports train/dispatch.mjs (exit 1)\n', stderr: '' } : tools()(cmd, args, options));

const RELEASE = path.join(dir, 'versions', VERSION, 'rational-trains');
/** The session's own tool on this machine, whose `rt upgrade` recorded the failure. */
function session(p, { stage, why }) {
  if (!fs.existsSync(RELEASE)) {
    copySystem(RELEASE, { tests: false });
    fs.writeFileSync(path.join(RELEASE, 'VERSION'), `${VERSION}\n`);
  }
  fs.mkdirSync(path.dirname(releasesDir(p.home)), { recursive: true });
  fs.symlinkSync(path.join(dir, 'versions'), releasesDir(p.home));
  const tmux = layTmux(p.home);
  fs.mkdirSync(path.join(p.home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(p.home, '.claude/.credentials.json'), '{}');
  fs.writeFileSync(path.join(p.home, '.claude.json'), JSON.stringify({ projects: { [p.repo]: { hasTrustDialogAccepted: true } } }));
  const place = at(p);
  const log = path.join(stateDir(p.home, null), 'upgrade.log');
  const entry = { state: 'failed', stage, from: '0.1.0', to: VERSION, by: 'person', waits: null, pr: null, why, command: null, note: null, log, tail: null, trial: place && { path: place.path, branch: place.branch }, session: null };
  beginUpgrade(p.home, { to: VERSION, by: 'person', queued: { first: entry }, kept: [] });
  setEntry(p.home, 'first', entry);
  endUpgrade(p.home);
  const env = { ...childEnv(process.env), HOME: p.home, RT_PRODUCT_ROOT: p.repo, DISPATCH_TMUX: tmux.bin, DISPATCH_START_CHECK_MS: '0' };
  const r = spawnSync(process.execPath, [path.join(releasesDir(p.home), VERSION, 'rational-trains/train/upgrade-session.mjs'), '--deployment', 'first'], { env, encoding: 'utf8', timeout: 120_000 });
  return { ...JSON.parse(r.stdout.trim().split('\n').at(-1) || '{}'), err: r.stderr, words: tmux.calls().find((a) => a.includes('new-session')) };
}

// protects: #2678 a failed push that throws its trial away, or a repair of it that never reaches the pull request (process)
test('a push that failed keeps its trial, a session starts in it, and its repair goes on to the one pull request and the queue\'s merge', async () => {
  const p = product([QUEUED, DECIDED]);
  const g = forge(p);
  const failed = await go(p, g, { run: NO_PUSH });
  assert.deepEqual([failed.code, failed.outcome.state, failed.outcome.stage, g.opened], [1, 'failed', 'pull-request', 0], failed.text);
  assert.match(failed.text, /^ {2}the trial is kept in \S+ \(rational-trains\/v0\.3\.0\) for a session to repair; this update again starts a fresh one$/m);
  assert.equal(git(p.trial, 'status', '--porcelain'), '', 'all of the update is committed there');

  const started = session(p, failed.outcome);
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(started.words[started.words.indexOf('-c') + 1], p.trial);
  const { live, pid } = readUpgrade(p.home).deployments.first.session;
  pids.push(pid);
  assert.equal(live, true);
  const { start } = at(p).kept.repair;

  const early = await go(p, g);
  assert.deepEqual([early.code, early.outcome.state, early.outcome.why], [1, 'failed', `a session began a repair at ${start.slice(0, 8)} and has not completed it`], early.text);
  assert.match(early.text, /^ {2}or drop the update: git -C /m);
  assert.equal(fs.existsSync(p.trial), true, 'and nothing removes what it works on');

  commit(p, 'src/fixed.js');
  completeRepair(at(p));
  const unpushed = await go(p, g, { run: NO_PUSH });
  assert.deepEqual([unpushed.code, unpushed.outcome.stage, at(p).kept.repair], [1, 'pull-request', undefined], unpushed.text);
  assert.match(unpushed.text, /for a session to repair; this update again goes on from the repair in it$/m);
  const r = await go(p, g);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual([r.outcome.state, r.ran.queued, g.opened, copyOn(p, 'main')], ['updated', 1, 1, VERSION], r.text);
  assert.match(r.text, /^ {2}a session's repair, [0-9a-f]{8} to [0-9a-f]{8}: checked again, and the update's to go on with$/m);
  assert.equal(git(p.origin, 'show', 'main:src/fixed.js'), 'export const fixed = true;');
  assert.equal(fs.existsSync(p.trial), false);
});

// protects: #2678 a session offered a folder that is not the update's, or a trial kept that then blocks every later update (process)
test('a failure with no trial left offers no session, and a kept trial nobody repaired makes room for a fresh one', async () => {
  const merged = product([DECIDED]);
  const after1 = await go(merged, forge(merged), { run: tools({ candidate: { status: 1, stdout: 'FAILED\n', stderr: '' } }) });
  assert.deepEqual([after1.outcome.state, after1.outcome.stage, at(merged)], ['failed', 'activation', null], after1.text);
  const none = session(merged, after1.outcome);
  assert.deepEqual([none.ok, none.why, none.words], [false, 'the update left no trial to repair at activation', undefined]);

  const p = product([QUEUED, DECIDED]);
  const g = forge(p);
  const blocked = await go(p, g, { run: tools({ over: (cmd, args) => (args.includes('worktree') && args.includes('add') ? { status: 128, stdout: '', stderr: 'fatal: no room' } : null) }) });
  assert.deepEqual([blocked.outcome.state, blocked.outcome.stage, at(p)], ['failed', 'trial', null], blocked.text);

  const red = await go(p, g, { run: RED });
  assert.deepEqual([red.outcome.state, red.outcome.stage, at(p)?.kept.pr], ['failed', 'trial', null], red.text);
  git(p.trial, 'push', '-q', 'origin', BRANCH);
  const again = await go(p, g);
  assert.deepEqual([again.code, again.outcome.state, g.opened], [0, 'updated', 1], `a session that pushed and changed nothing blocks no later update\n${again.text}`);
});

// protects: #2678 R2S1 a trial kept by a failed update that refuses the update to every later release (process)
test('a trial kept by an update to another release makes room for this one, unless it holds a session\'s repair', async () => {
  const OLDER = 'rational-trains/v0.2.0';
  const p = product([QUEUED, DECIDED]);
  const g = forge(p);
  await go(p, g, { run: RED });
  git(p.trial, 'branch', '-m', OLDER);
  const kept = { ...keptRun(p.trial), branch: OLDER };
  keepRun(p.trial, { ...kept, repair: { start: kept.head, head: kept.head, done: true } });
  const held = await go(p, g);
  assert.deepEqual([held.code, held.outcome.state, held.outcome.why], [1, 'failed', `the trial of another release's update, ${OLDER}, holds a session's repair: drop it, or finish that update first`], held.text);
  assert.match(held.text, /^ {2}or drop the update: git -C \S+ branch -D rational-trains\/v0\.2\.0$/m);

  keepRun(p.trial, kept);
  const r = await go(p, g);
  assert.deepEqual([r.code, r.outcome.state, git(p.repo, 'branch', '--list', OLDER)], [0, 'updated', ''], r.text);
});

// protects: #2678 a person's commits deleted here and on origin with the trial they stand in (process)
test('a kept trial that someone else changed, here or on origin, is left as it is, and goes only as the update left it', async () => {
  const p = product([QUEUED, DECIDED]);
  const g = forge(p);
  const gh = (args) => { if (args[1] === 'create') throw new Error('HTTP 502'); return g.gh(args); };
  const unopened = await go(p, g, { gh });
  assert.deepEqual([unopened.outcome.state, unopened.outcome.stage], ['failed', 'pull-request'], unopened.text);
  const head = git(p.trial, 'rev-parse', 'HEAD');
  const left = async (why) => {
    const [here, there] = [git(p.trial, 'rev-parse', 'HEAD'), git(p.origin, 'for-each-ref', '--format=%(refname) %(objectname)')];
    const r = await go(p, g);
    assert.deepEqual([r.code === 0, r.outcome.state, g.opened], [false, 'failed', 0], r.text);
    assert.match(r.text, why);
    assert.deepEqual([git(p.trial, 'rev-parse', 'HEAD'), git(p.origin, 'for-each-ref', '--format=%(refname) %(objectname)')], [here, there], 'nothing of it is removed');
  };

  commit(p, 'src/mine.js');
  await left(/its branch moved on from [0-9a-f]{8}, the last commit the update made, to [0-9a-f]{8}, a commit of someone else's/);
  git(p.trial, 'reset', '-q', '--hard', head);
  git(p.trial, 'switch', '-qc', 'mine');
  git(p.trial, 'push', '-q', 'origin', 'mine');
  await left(/worktree remove/);
  git(p.trial, 'switch', '-q', BRANCH);
  fs.writeFileSync(path.join(p.trial, 'notes.txt'), 'mine\n');
  await left(/holds changes nobody committed/);
  fs.rmSync(path.join(p.trial, 'notes.txt'));
  elsewhere(p, BRANCH, '# a fix by hand');
  await left(/its branch on origin is at [0-9a-f]{8}, a commit of someone else's/);

  git(p.origin, 'update-ref', `refs/heads/${BRANCH}`, head);
  const r = await go(p, g);
  assert.deepEqual([r.code, r.outcome.state, g.opened], [0, 'updated', 1], r.text);
});

// protects: #2678 a repair merged though someone moved the branch, it touches the owner's files or its checks were never run again; a merge the deployment does not allow (integration)
test('a repair of an open pull request is taken only as the session completed it, clear of the owner\'s paths and checked again, and the merge is still the deployment\'s to allow', async () => {
  const p = product([QUEUED, 'RT_STATIC_BASELINES=.rational/baseline', 'RT_MIGRATIONS_DIR=db/migrations']);
  const g = forge(p);
  const red = await go(p, g, { tests: () => ({ status: 1 }) });
  assert.deepEqual([red.outcome.state, red.outcome.stage], ['failed', 'checks'], red.text);
  const { head } = at(p).kept;
  const fresh = () => (git(p.trial, 'reset', '-q', '--hard', head), openRepair(at(p)));
  const stops = async (code, state, why, over) => {
    const r = await go(p, g, over);
    assert.deepEqual([r.code, r.outcome.state, r.ran, g.state], [code, state, { queued: 0, tested: 0 }, 'OPEN'], `${why}\n${r.text}`);
    assert.match(r.outcome.why, why);
  };

  for (const [file, text] of [[CONF, 'RT_AUTOPILOT=full\n'], ['rational-trains/train/tripwire.mjs', '// x\n'], ['.github/workflows/x.yml', 'on: push\n'], ['db/migrations/1.sql', 'select 1;\n'], ['.claude/settings.local.json', '{}\n']]) {
    fresh();
    commit(p, file, text);
    completeRepair(at(p));
    await stops(1, 'failed', new RegExp(`: the repair changes ${file.replaceAll('.', '\\.')}, which only the owner changes$`));
  }

  fresh();
  commit(p, 'src/fixed.js');
  leaveRepair(at(p));
  await stops(1, 'failed', /: a session began a repair at [0-9a-f]{8} and has not completed it$/);
  completeRepair(at(p));
  await stops(1, 'failed', /: a session's repair, [0-9a-f]{8} to [0-9a-f]{8}, checked again, fails at the smoke/, { run: RED });
  const unread = tools({ over: (cmd, args) => (args.includes(`origin/main:${CONF}`) ? { status: 128, stdout: '', stderr: 'fatal: bad object' } : null) });
  await stops(1, 'failed', /: the owner's paths on origin\/main are not read \(fatal: bad object\)/, { run: unread });

  commit(p, 'src/more.js');
  closeRepair(at(p));
  await stops(2, 'waiting', /: left as it is: its branch moved on from [0-9a-f]{8}, where a session left its repair, to [0-9a-f]{8}, a commit of someone else's$/);
  git(p.trial, 'reset', '-q', '--hard', 'HEAD^');
  git(p.trial, 'commit', '-q', '--amend', '-m', 'the update, rewritten', '--allow-empty');
  await stops(2, 'waiting', /, a commit of someone else's$/);

  fresh();
  commit(p, 'src/fixed.js');
  completeRepair(at(p));
  elsewhere(p, BRANCH, '# a fix by hand');
  await stops(2, 'waiting', /: its branch on origin is at [0-9a-f]{8}, a commit of someone else's$/);
  git(p.origin, 'update-ref', `refs/heads/${BRANCH}`, head);

  const unallowed = await go(p, g);
  assert.deepEqual([unallowed.code, unallowed.outcome.state, unallowed.outcome.stage, unallowed.ran], [0, 'waiting', 'merge', { queued: 0, tested: 1 }], unallowed.text);
  assert.match(unallowed.outcome.why, /the merge is withheld with nobody at the terminal/);
  assert.deepEqual([at(p).kept.repair, git(p.origin, 'rev-parse', BRANCH)], [undefined, git(p.trial, 'rev-parse', 'HEAD')], 'the repair is the update\'s now, and pushed');

  elsewhere(p, 'main', DECIDED);
  const r = await go(p, g);
  assert.deepEqual([r.code, r.outcome.state, r.ran, g.opened, copyOn(p, 'main')], [0, 'updated', { queued: 1, tested: 0 }, 1, VERSION], r.text);
  assert.equal(fs.readFileSync(path.join(SYSTEM, 'VERSION'), 'utf8').trim(), VERSION);
});
