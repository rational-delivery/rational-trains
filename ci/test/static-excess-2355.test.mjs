// Imported first: the made-up names and a HOME of its own, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { registrationOf } from '../../lib/code-host/github/workflows.mjs';
import { chosenHost, portsAt } from '../../lib/code-host/hosts.mjs';
import { wordsOf } from '../../lib/code-host/words.mjs';
import { PRODUCT_FILE } from '../../lib/settings.mjs';
import { findEspree, messageOnly } from '../static/comment-only.mjs';
import { mainStart } from '../../train/copy-update.mjs';
import { goAgain, withChatGo } from '../../train/head-lines.mjs';
import { admit, leases, localStore, queueLanes } from '../../train/lease.mjs';
import { heldMark, markHeld } from '../../train/queue-held.mjs';
import { CLAUDE_SETTINGS, factoryRules } from '../../train/setup/claude-settings.mjs';
import { allowOutFirst } from '../../train/update-allow.mjs';
import { runCommand } from '../../train/update-trial.mjs';

const ESPREE = findEspree(fileURLToPath(new URL('../..', import.meta.url)), '.').espree;
const TOP = fs.mkdtempSync(path.join(os.tmpdir(), 'static-excess-2355-'));
const NO_CONFIG = path.join(TOP, 'gitconfig');
fs.writeFileSync(NO_CONFIG, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: NO_CONFIG, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });

/** The product's code host over a stand-in gh. @param {(args: string[]) => string} gh */
const forge = (gh) => () => portsAt(chosenHost(), 'example-owner/example-product', { gh }).codeHost;

// protects: [2355-b2c960] a merge into main read as a copy update, a rules-out PR or a car's version by the wrong branch
test('[2355-b2c960] mainStart: the rules out, a copy update, a car version, and each refusal of the start step', () => {
  /** @type {string[]} */
  const logs = [];
  const base = { sh: () => '', target: 'main', head: 'HEAD', release: { version: 'VERSION' }, readFile: () => '0.8.4\n', log: (/** @type {string} */ l) => logs.push(l) };
  const out = { version: '0.8.4', files: [CLAUDE_SETTINGS], prefix: 'rational-trains/', allowOut: true };
  const copy = { version: '0.8.4', files: ['rational-trains/VERSION', 'rational-trains/lib/a.mjs'], prefix: 'rational-trains/' };
  assert.deepEqual(mainStart({ ...base, check: () => out }), { copyUpdate: out, carVersion: null });
  assert.deepEqual(mainStart({ ...base, check: () => copy }), { copyUpdate: copy, carVersion: null });
  assert.deepEqual(mainStart({ ...base, check: () => null }), { copyUpdate: null, carVersion: '0.8.4' });
  assert.equal(logs.length, 2);
  assert.match(logs[0], /^== the factory's allow rules out ahead of a rollback \(RT_COPY_UPDATE_RELEASE=none\): \.claude\/settings\.json alone/);
  assert.match(logs[1], /^== a copy update \(RT_COPY_UPDATE_RELEASE=none\): \S+ 0\.8\.4, 2 file\(s\), all the copy's: no version, no notes, no tag \(#599\)$/);
  assert.throws(() => mainStart({ ...base, release: { version: null }, check: () => null }), (/** @type {any} */ e) => e.step === 'start');
  assert.throws(() => mainStart({ ...base, readFile: () => 'next\n', check: () => null }), (/** @type {any} */ e) => e.step === 'start' && e.message === 'the car\'s VERSION is not a release version: "next"');
});

// protects: [2355-b2c960] an Error's words blanked where its argument is no string, or code read as words
test("[2355-b2c960] messageOnly blanks an Error's string, template and + parts, and reads any other argument as code", () => {
  const js = (/** @type {string} */ body) => `export function f(x, y) {\n  ${body}\n}\n`;
  const same = (/** @type {string} */ a, /** @type {string} */ b) => messageOnly('a.mjs', js(a), js(b), ESPREE);
  assert.equal(same("throw new Error('one ' + `two ${x}` + 'three');", "throw new Error('uno ' + `dos ${x}` + 'tres');"), null);
  assert.equal(same('throw new TypeError();', 'throw new TypeError();'), null);
  const code = 'it changes more than comments and the words of its Errors';
  assert.equal(same("throw new Error('a' - x);", "throw new Error('b' - x);"), code, 'a - is no message');
  assert.equal(same('throw new Error(x);', 'throw new Error(y);'), code);
  assert.equal(same('throw new Error(1);', 'throw new Error(2);'), code, 'a number is no words');
  assert.equal(same("throw new Error('a' + x);", "throw new Error('b' + y);"), code, 'a name inside + is still code');
});

// protects: [2355-b2c960] a workflow GitHub starts skipped, or one it skips waited for, as the commit's tree and states read
test("[2355-b2c960] registrationOf reads only active YAML blobs, names one the API does not list by its path, and an unreadable one is unknown", () => {
  const SHA = 'a'.repeat(40);
  const blob = (/** @type {string} */ name, /** @type {any} */ object) => ({ name, path: `.github/workflows/${name}`, type: 'blob', object });
  const entries = [
    { name: 'scripts', path: '.github/workflows/scripts', type: 'tree' },
    blob('README.md', { text: 'on: push\n' }),
    blob('ci.yml', { text: 'on: pull_request\n' }),
    blob('unlisted.yaml', { text: 'on: push\n' }),
    blob('off.yml', { text: 'on: pull_request\n' }),
    blob('binary.yml', {}),
    blob('odd.yml', { text: 'jobs: {}\n' }),
  ];
  const listed = { total_count: 2, workflows: [{ path: '.github/workflows/ci.yml', name: 'CI', state: 'active' }, { path: '.github/workflows/off.yml', name: 'Off', state: 'disabled_manually' }] };
  const read = (/** @type {{ tree: any, known: any, runs: any[] }} */ o) => {
    /** @type {(args: string[]) => any} */
    const api = (args) => {
      if (args[0] === 'pr') return { headRefOid: SHA, headRefName: 'feat/x', baseRefName: 'main' };
      if (args[1] === 'graphql') return o.tree;
      if (/actions\/workflows\?/.test(args[1])) return o.known;
      if (/actions\/runs\?/.test(args[1])) return { total_count: o.runs.length, workflow_runs: o.runs };
      throw new Error(`unexpected: gh ${args.join(' ')}`);
    };
    return registrationOf({ api, text: () => 'lib/a.mjs\n', pr: 5, sha: SHA, repo: 'example-owner/example-repo', memo: new Map() });
  };
  const tree = { data: { repository: { object: { entries } } } };
  const ran = (/** @type {string} */ name, /** @type {number} */ suite) => ({ workflow_id: suite, name, check_suite_id: suite, run_attempt: 1, status: 'completed', conclusion: 'success', path: `.github/workflows/${name}@refs/heads/feat/x` });
  assert.deepEqual(read({ tree, known: listed, runs: [ran('ci.yml', 9)] }), { state: 'incomplete', producers: [{ name: 'ci.yml', run: 9, attempt: 1, done: true, conclusion: 'success' }], reason: 'not registered yet: .github/workflows/unlisted.yaml' });
  const unsure = read({ tree, known: listed, runs: [ran('ci.yml', 9), ran('unlisted.yaml', 10)] });
  assert.equal(unsure.state, 'unknown');
  assert.equal(unsure.reason, 'it cannot be told whether GitHub starts .github/workflows/binary.yml (its on: is not read here (its text is not readable)); .github/workflows/odd.yml (its on: is not read here (no on: at its top level))');
  assert.deepEqual(read({ tree: null, known: null, runs: [] }), { state: 'none', producers: [], reason: '' }, 'no tree and no list read: no workflow');
});

// protects: [2355-b2c960] a queue run that takes or frees a lane where it has no store, no mark, or a store that fails
test('[2355-b2c960] queueLanes: a dry run, no store and no mark take nothing; a mark with no lane is cleared; a renewed lane keeps its hold; a failing store is said', async () => {
  const dir = fs.mkdtempSync(path.join(TOP, 'state-'));
  const store = localStore({ file: path.join(dir, 'leases.db') });
  const TRAIN = 7;
  const now = () => Date.parse('2026-12-11T10:00:00Z');
  /** @type {any[]} */
  const journal = [];
  const write = async (/** @type {any[]} */ rows) => (journal.push(...rows), { ok: true });
  /** @type {string[]} */
  const logs = [];
  const log = (/** @type {string} */ l) => logs.push(l);
  const lanes = queueLanes({ store, cap: async () => 2, dir, now, write, deployment: () => null });

  await lanes.start({ train: TRAIN, car: 1, log, dryRun: true });
  await queueLanes({ cap: async () => 2, dir, now, write }).start({ train: TRAIN, car: 1, log });
  await queueLanes({ store: null, dir }).stop({ train: TRAIN, car: 1, pr: 11, log });
  await lanes.start({ train: TRAIN, car: 1, log });
  markHeld({ train: TRAIN, car: 2, lane: null, dir });
  await lanes.start({ train: TRAIN, car: 2, log });
  assert.equal(heldMark({ train: TRAIN, car: 2, dir }), null, 'a mark with no lane is cleared');
  for (const stop of [{ dryRun: true }, { error: { merged: true } }, { car: null }]) await lanes.stop({ train: TRAIN, car: 3, pr: 13, log, ...stop });
  assert.equal(heldMark({ train: TRAIN, car: 3, dir }), null, 'a dry, merged or carless stop marks nothing');
  assert.deepEqual([logs, journal], [[], []]);

  assert.equal((await admit({ store, lane: '1', train: TRAIN, car: 4, cap: 2, ttlMs: 3_600_000, now, deployment: null })).outcome, 'taken');
  markHeld({ train: TRAIN, car: 4, lane: '1', since: '2026-12-11T09:00:00.000Z', dir });
  await lanes.start({ train: TRAIN, car: 4, log });
  assert.equal(logs.at(-1), '== lease: lane 1 still for car #4, through the lane cap, before its queue run (#1873)');
  await lanes.stop({ train: TRAIN, car: 4, pr: 14, log });
  assert.deepEqual(heldMark({ train: TRAIN, car: 4, dir }), { since: '2026-12-11T09:00:00.000Z', lane: '1', pr: 14 }, "a renewed lane keeps the hold's first time");

  await lanes.stop({ train: TRAIN, car: 5, pr: 15, log });
  assert.equal(logs.at(-1), '== lease: car #5 is held at the queue: the heartbeat frees its lane after one beat, and the gate\'s lease or its next queue run takes it again through the lane cap (#1873)');
  assert.deepEqual(heldMark({ train: TRAIN, car: 5, dir }), { since: new Date(now()).toISOString(), lane: null, pr: 15 });

  await lanes.stop({ train: TRAIN, car: 4, pr: 14, log, error: { tripwire: true } });
  assert.match(String(logs.at(-1)), /^== lease: car #4 is held by the tripwire for the owner: lane 1 freed now,/);
  assert.deepEqual((await leases({ store })).map((l) => l.lease?.car), []);

  markHeld({ train: TRAIN, car: 8, lane: '2', since: '2026-12-11T08:00:00.000Z', dir });
  await lanes.start({ train: TRAIN, car: 8, log });
  assert.equal(logs.at(-1), '== lease: lane 2 taken again for car #8, through the lane cap, before its queue run (#1873)');
  assert.deepEqual(journal.map((r) => [r.stage, r.car_issue, r.lane]).at(-1), ['lease_taken', 8, '2']);
  markHeld({ train: TRAIN, car: 9, lane: '3', since: '2026-12-11T07:00:00.000Z', pr: 19, dir });
  await lanes.stop({ train: TRAIN, car: 9, pr: 19, log });
  assert.deepEqual(heldMark({ train: TRAIN, car: 9, dir }), { since: '2026-12-11T07:00:00.000Z', lane: '3', pr: 19 }, 'no lease and no renewal: the mark keeps its own time and lane');

  const broken = { ...store, list: async () => Promise.reject(new Error('the store is gone')) };
  await queueLanes({ store: /** @type {any} */ (broken), dir, now, write, deployment: () => null }).stop({ train: TRAIN, car: 6, pr: 16, log });
  assert.equal(logs.at(-1), "== lease: car #6's hold was not marked (the store is gone): its lane stays held until it is Done");
});

const sh = (/** @type {string} */ cwd, /** @type {string[]} */ args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const git = (/** @type {string} */ dir, /** @type {string[]} */ args) => runCommand('git', ['-C', dir, ...args]);
const json = (/** @type {unknown} */ v) => `${JSON.stringify(v, null, 2)}\n`;

/** A product whose last update to 0.8.4 added the factory's rules, under none on main, with its origin. */
function product() {
  const at = fs.mkdtempSync(path.join(TOP, 'p-'));
  const [origin, base] = [path.join(at, 'origin.git'), path.join(at, 'product')];
  sh(at, ['init', '-q', '--bare', '-b', 'main', origin]);
  sh(at, ['clone', '-q', origin, base]);
  const put = (/** @type {string} */ file, /** @type {string} */ text) => (fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true }), fs.writeFileSync(path.join(base, file), text));
  put(PRODUCT_FILE, 'RT_COPY_UPDATE_RELEASE=none\n');
  put(CLAUDE_SETTINGS, json({ permissions: { allow: ['Bash(ls)'] } }));
  put('rational-trains/VERSION', '0.8.3\n');
  sh(base, ['add', '-A']);
  sh(base, ['commit', '-qm', '0.8.3']);
  put(CLAUDE_SETTINGS, json({ permissions: { allow: ['Bash(ls)', ...factoryRules()] } }));
  put('rational-trains/VERSION', '0.8.4\n');
  sh(base, ['commit', '-qam', 'the update to 0.8.4']);
  sh(base, ['push', '-q', 'origin', 'main']);
  return { base, origin, worktree: path.join(at, 'rational-trains-update-product'), branch: 'rational-trains/v0.8.3-allow' };
}

/** @param {ReturnType<typeof product>} p @param {Record<string, any>} [over] @param {string[]} [logs] */
async function rollback(p, over = {}, logs = []) {
  const o = { root: p.base, base: p.base, deployment: null, from: '0.8.4', to: '0.8.3', check: false, yes: true, repo: 'example-owner/example-product', pinned: 'GH_REPO=example-owner/example-product', git, own: forge(() => 'https://github.com/example-owner/example-product/pull/7\n'), words: wordsOf(chosenHost()), state: () => 'MERGED', ask: async () => false, queue: async () => ({ status: 0 }), run: runCommand, log: (/** @type {string} */ l) => logs.push(l), ...over };
  return allowOutFirst(/** @type {any} */ (o));
}

const N = factoryRules().length;
const WHAT = `the factory's ${N} allow rule(s) the update to 0.8.4 added`;
const AGAIN = 'then the rollback: node rational-trains/train/update.mjs --to v0.8.3';
const NOTHING = { code: null, did: [], left: [] };
const remote = (/** @type {ReturnType<typeof product>} */ p) => sh(p.origin, ['branch', '--list', p.branch]);

// protects: [2355-b2c960] [2355-0addc9] a rollback under none that skips, half-does or misreports the rules-out PR: each code and line as before
test('[2355-b2c960] allowOutFirst: nothing to take out, the check, a refused trial, a failed step, a PR left open, a queue that stops, and the rules out', async () => {
  const p = product();
  const failing = (/** @type {(dir: string, args: string[]) => boolean} */ when, said = { stdout: '', stderr: 'denied\nmore' }) => (/** @type {string} */ dir, /** @type {string[]} */ args) => (when(dir, args) ? { status: 1, ...said } : git(dir, args));
  const fetchFailed = await rollback(p, { git: failing((_, args) => args[0] === 'fetch') });
  assert.deepEqual(fetchFailed, NOTHING);
  const notNone = await rollback(p, { git: (/** @type {string} */ dir, /** @type {string[]} */ args) => (args[0] === 'show' && args[1].endsWith(PRODUCT_FILE) ? { status: 0, stdout: 'RT_COPY_UPDATE_RELEASE=main\n', stderr: '' } : git(dir, args)) });
  assert.deepEqual(notNone, NOTHING);
  assert.deepEqual(await rollback(p, { git: failing((_, args) => args[0] === 'show') }), NOTHING, 'no product file on main: not none');
  const noneOwned = await rollback(p, { git: failing((_, args) => args[0] === 'log') });
  assert.deepEqual(noneOwned, NOTHING);
  const checked = await rollback(p, { check: true });
  assert.deepEqual(checked, { code: null, did: [`${WHAT}: out first, in a PR of their own through your queue, since 0.8.3's queue takes no change to them (RT_COPY_UPDATE_RELEASE=none)`], left: [] });

  sh(p.base, ['branch', p.branch]);
  const refused = await rollback(p);
  assert.equal(refused.code, 2);
  assert.match(refused.did[0], new RegExp(`^${WHAT.replace(/[()]/g, '\\$&')}: not taken out \\(the branch rational-trains/v0\\.8\\.3-allow from an earlier trial: remove them, then run the trial again\\); nothing was changed$`));
  assert.deepEqual(refused.left, [`do what it names, ${AGAIN}`]);
  sh(p.base, ['branch', '-D', p.branch]);
  const broken = await rollback(p, { run: (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => (args.includes('add') && args.includes('worktree') ? { status: 128, stdout: '', stderr: 'fatal: no room' } : runCommand(cmd, args, o)) });
  assert.deepEqual(broken, { code: 1, did: [`${WHAT}: not taken out (git worktree add failed: fatal: no room); nothing was changed`], left: [`do what it names, ${AGAIN}`] });

  /** @type {string[]} */
  const kept = [];
  const nothingBack = await rollback(p, { run: (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {any} */ o) => (args.includes('log') ? { status: 1, stdout: '', stderr: '' } : runCommand(cmd, args, o)) }, kept);
  assert.deepEqual(nothingBack, NOTHING, 'the trial finds nothing to take out: dropped, and the rollback goes on');
  assert.ok(!fs.existsSync(p.worktree) && kept.some((l) => l.startsWith('removed: git worktree remove')), kept.join('\n'));

  const noPush = await rollback(p, { git: failing((dir, args) => dir !== p.base && args[0] === 'push') });
  assert.deepEqual(noPush, { code: 1, did: [`${WHAT}: git push failed (denied); nothing was changed`], left: [`fix what it names, ${AGAIN}`] });
  const noCommit = await rollback(p, { git: failing((dir, args) => dir !== p.base && args[0] === 'commit', { stdout: 'nothing to commit', stderr: '' }) });
  assert.deepEqual(noCommit.did, [`${WHAT}: git commit failed (nothing to commit); nothing was changed`]);
  const noPr = await rollback(p, { own: forge(() => { throw new Error('HTTP 502\nlater'); }) });
  assert.deepEqual([noPr.code, noPr.did, remote(p)], [1, [`${WHAT}: gh pr create failed (HTTP 502); nothing was changed`], ''], 'its pushed branch deleted');
  const noLink = await rollback(p, { own: forge(() => 'created\n') });
  assert.deepEqual([noLink.code, noLink.did], [1, [`${WHAT}: gh pr create printed no PR link; nothing was changed`]]);
  assert.ok(!fs.existsSync(p.worktree) && remote(p) === '');
});

// protects: [2355-b2c960] [2355-0addc9] the rules-out PR released, left open or stopped at the queue, with its commands to finish by hand
test('[2355-b2c960] allowOutFirst: a PR left open is code 0 with its queue command, one the queue stops is code 1, and a merged one is dropped', async () => {
  const open = product();
  /** @type {string[]} */
  const asked = [];
  const left = await rollback(open, { yes: false, ask: async (/** @type {string} */ q) => (asked.push(q), false) });
  assert.deepEqual([left.code, left.did], [0, [`PR #7 (${WHAT}): left open, not released, so the rollback waits`]]);
  assert.deepEqual(asked, ['Release PR #7, the factory\'s allow rules out before the rollback, through the queue now? [y/N] ']);
  assert.equal(left.left[0], `cd ${open.worktree} && GH_REPO=example-owner/example-product node rational-trains/train/release-queue.mjs --pr 7`);
  assert.match(left.left[1], /^once it is merged: git -C \S+ worktree remove --force \S+ && git -C \S+ branch -D rational-trains\/v0\.8\.3-allow && git -C \S+ push origin --delete rational-trains\/v0\.8\.3-allow$/);
  assert.equal(left.left[2], AGAIN);
  assert.deepEqual(JSON.parse(sh(open.origin, ['show', `${open.branch}:${CLAUDE_SETTINGS}`])), { permissions: { allow: ['Bash(ls)'] } }, 'the PR takes out exactly the rules the update added');

  const stopped = await rollback(product(), { ask: async () => true, yes: false, queue: async () => ({ status: 3 }), state: () => 'OPEN' });
  assert.deepEqual([stopped.code, stopped.did], [1, [`PR #7 (${WHAT}): the queue stopped (exit 3), not merged, so the rollback waits`]]);

  const p = product();
  /** @type {any[]} */
  const queued = [];
  const merged = await rollback(p, { queue: async (/** @type {any} */ o) => (queued.push(o), { status: 0 }) });
  assert.deepEqual([merged.code, merged.did, merged.left], [null, [`PR #7: ${WHAT} taken out, released through the queue ahead of the rollback`], []]);
  assert.deepEqual(queued, [{ worktree: p.worktree, pr: '7', repo: 'example-owner/example-product', local: null }]);
  assert.ok(!fs.existsSync(p.worktree) && remote(p) === '', 'the trial and its branch dropped once merged');
});

// protects: a go box ticked or unticked by the wrong mark once its pattern is a literal, not built from its argument
test('withChatGo ticks only the unticked go boxes it may, and goAgain unticks the first ticked one, bold or not', () => {
  const body = ['## Before the start', '', '- [ ] **Plan** accepted', '- [x] Cars ready', '- [ ] Authority', '', '## Next'].join('\n');
  const ticked = withChatGo(body, { owner: 'owner', at: '2026-12-11T10:00Z', words: 'go', authority: false });
  assert.deepEqual(ticked.split('\n').filter((l) => l.startsWith('- ')), ['- [x] **Plan** accepted', '- [x] Cars ready', '- [ ] Authority']);
  assert.equal(goAgain(['## Before the start', '- **[X]** Plan', '- [x] Cars ready'].join('\n')), ['## Before the start', '- **[ ]** Plan', '- [x] Cars ready'].join('\n'));
  assert.equal(goAgain(['## Before the start', '- [ ] Plan', '- [x] Cars'].join('\n')), null, 'a go not complete');
});
