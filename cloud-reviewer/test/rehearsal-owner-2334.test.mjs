import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { manualStep } from '../../train/manual-step.mjs';
import { main, STATE } from '../../train/setup/rehearsal.mjs';
import { MACHINE_MARK } from '../../train/setup/rehearsal-machine.mjs';
import { reportOf, writeReport } from '../../train/setup/rehearsal-report.mjs';
import { OWED, recordOwed, sayOwed } from '../../train/setup/rehearsal-repos.mjs';

const NOW = '2026-12-24T09:30:00.000Z';
const [ONE, TWO, THREE] = [1, 2, 3].map((n) => `rt-rehearsal-2026-12-24-${n}`);
const repo = (/** @type {string} */ name) => ({ name, tasks: [], rungs: { delete: { mark: OWED, at: NOW, text: '' } } });

/** A scratch folder whose kept check rehearsed the candidate now at `head`, and a GitHub that refuses every deletion. */
function kept(/** @type {import('node:test').TestContext} */ t, /** @type {Record<string, unknown>} */ more = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rehearsal-owner-2334-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scratch = path.join(root, 'scratch');
  fs.mkdirSync(scratch);
  fs.writeFileSync(path.join(root, 'VERSION'), '0.3.0\n');
  fs.writeFileSync(path.join(scratch, STATE), JSON.stringify({ date: '2026-12-24', owner: 'first', check: true, created: true, machine: MACHINE_MARK, repos: [repo(ONE)], system: { name: TWO, repo: `first/${TWO}`, dir: scratch, initial: '0.2.0', target: '0.3.0', commit: 'head', deleted: NOW }, ...more }));
  /** @type {string[]} */
  const said = [];
  /** @type {string[]} */
  const calls = [];
  const io = /** @type {any} */ ({
    home: root, env: {}, platform: 'linux', tty: false, copy: () => null, now: () => new Date(NOW), say: (/** @type {string} */ l) => said.push(l),
    run: (/** @type {string} */ _file, /** @type {string[]} */ args) => (args.includes('rev-parse') ? { status: 0, stdout: 'head\n', stderr: '' } : { status: 1, stdout: '', stderr: 'nothing is built here' }),
    gh: (/** @type {string[]} */ args) => {
      calls.push(args.slice(0, 3).join(' '));
      if (args[1] === 'delete') throw new Error('HTTP 403: delete_repo');
      return args[1] === 'list' ? '[]' : '{}';
    },
  });
  const run = async (/** @type {string[]} */ ...args) => ({ code: await main([...args, '--scratch', scratch], { io }), text: said.join('\n') });
  return { root, calls, run, state: () => JSON.parse(fs.readFileSync(path.join(scratch, STATE), 'utf8')) };
}

// protects: [2334-5fea45] the same candidate checked under another --owner never resumes the first owner's check, whose deletions would reach the second owner's repositories of the same names (integration)
test("[2334-5fea45] another --owner starts afresh, and the first owner's repositories stay the first owner's", async (t) => {
  const w = kept(t);
  const r = await w.run('--release-check', '--owner', 'second', '--from', w.root, '--source', 'example/system', '--walk', 'v0.1.0,v0.2.0');
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /cannot go on for this candidate: its repositories are first's, and --owner is second$/m);
  assert.deepEqual([w.state().owner, w.state().left], ['second', [{ owner: 'first', name: ONE }]]);
  assert.deepEqual(w.calls.filter((c) => /repo (?:delete|view)/.test(c)), [`repo delete first/${ONE}`, `repo view first/${ONE}`]);
});

// protects: [2334-5fea45] --delete under another owner would relabel the state's repositories, and the next check delete that owner's (integration)
test('[2334-5fea45] --delete under another owner is refused before gh runs, and the state stays', async (t) => {
  const w = kept(t);
  const r = await w.run('--delete', '--owner', 'second');
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /its repositories are first's, and --owner is second; or give another --scratch$/);
  assert.deepEqual([w.calls, w.state().owner], [[], 'first']);
});

// protects: [2334-5fea45] a --delete that empties the state drops what earlier checks left, so the next check never carries it (integration)
test('[2334-5fea45] what earlier checks left outlives a --delete with nothing to delete, and a check whose --create stopped', async (t) => {
  const left = [{ owner: 'first', name: THREE }];
  const w = kept(t, { left });
  assert.equal((await w.run('--delete', '--owner', 'First')).code, 0);
  assert.deepEqual([w.state().repos, w.state().left], [[], left]);
  for (let i = 0; i < 2; i++) assert.equal((await w.run('--release-check', '--from', w.root, '--source', 'example/system', '--walk', 'v0.1.0,v0.2.0')).code, 1, 'stopped at its build, never refused');
  assert.deepEqual(w.state().left, left);
});

/** A run's end over the manual step's answers. */
function ended(/** @type {Record<string, unknown>} */ state, answer = (/** @type {any} */ o) => ({ ok: true, wrote: true, lines: [`== ${o.train}:m1 added, open: ${o.title}`] })) {
  /** @type {string[]} */
  const titles = [];
  /** @type {string[]} */
  const said = [];
  const c = /** @type {any} */ ({ state: { owner: 'first', repos: [repo(ONE)], ...state }, save: () => {}, io: { say: (/** @type {string} */ l) => said.push(l), manualStep: async (/** @type {any} */ o) => (titles.push(o.title), answer(o)) } });
  return { c, titles, said };
}

const TITLE = "Delete the release check's repositories (access: delete_repo): ";

// protects: [2334-3cd190] a second check of the same train names again a repository its step already names, or another train's check leaves it out (unit)
test("[2334-3cd190] a repository already in the train's step is not added again, and another train's check adds it to its own", async () => {
  const steps = [{ train: 7, id: '7:m1', title: `${TITLE}first/${ONE}`, names: [`first/${ONE}`] }];
  const same = ended({ steps: structuredClone(steps), left: [{ owner: 'first', name: TWO }] });
  await recordOwed(same.c, '7', 4);
  assert.deepEqual(same.titles, [`${TITLE}first/${TWO}`]);
  const next = ended({ steps: structuredClone(steps) });
  await recordOwed(next.c, '8', 1);
  assert.deepEqual(next.c.state.steps, [...steps, { ...steps[0], train: 8, id: '8:m1' }]);
  const none = ended({ steps });
  await recordOwed(none.c, undefined, 4);
  assert.deepEqual([none.titles, none.said], [[], []], 'nothing to ask for: a step names it');
});

/** A journal over the real writer: `shows` says which of its rows a read returns. */
function journal(shows = (/** @type {any} */ _row) => true) {
  const rows = /** @type {any[]} */ ([]);
  const add = (/** @type {any} */ o) => manualStep({ ...o, token: 't', gh: () => '[]', recordImpl: async (/** @type {any} */ tables) => (rows.push(...tables.manual_steps), { ok: true }), queryImpl: async (/** @type {string} */ sql) => (sql.includes('manual_steps_latest') ? rows.filter(shows).map((r) => ({ ...r, train_issue: String(r.train_issue) })) : []) });
  return { rows, add };
}

// protects: [2334-3cd190] steps added one after another take one id where the journal does not show the first yet, and all but one are lost (integration)
test('[2334-3cd190] steps split over 200 characters keep ids of their own while the journal shows none of them', async () => {
  const j = journal(() => false);
  const left = Array.from({ length: 12 }, (_, i) => ({ owner: 'first', name: `rt-rehearsal-2026-12-23-${i + 1}` }));
  const w = ended({ left }, j.add);
  await recordOwed(w.c, '7', 4);
  assert.deepEqual(j.rows.map((r) => r.step_id), ['7:m1', '7:m2', '7:m3', '7:m4']);
  assert.deepEqual(w.c.state.steps.flatMap((/** @type {any} */ s) => s.names), [ONE, ...left.map((o) => o.name)].map((n) => `first/${n}`));
});

// protects: [2334-3cd190] [2334-32c4a2] the printed command, once the owner ran it, is unknown to the check, whose resume adds the same repositories a second time (integration)
test('[2334-3cd190] a step added with the printed command is found on the resume, and what is owed since gets a step of its own', async () => {
  const j = journal();
  let down = true;
  const w = ended({}, (o) => (down ? { ok: false, wrote: false, lines: ['== the journal is down'] } : j.add(o)));
  await recordOwed(w.c, '7', 4);
  const title = /--train 7 --add "(.*)"$/.exec(w.said.at(-1) ?? '')?.[1];
  await j.add({ train: 7, action: 'add', title });
  down = false;
  w.c.state.left = [{ owner: 'first', name: TWO }];
  await recordOwed(w.c, '7', 4);
  assert.deepEqual(j.rows.map((r) => [r.step_id, r.title]), [['7:m1', `${TITLE}first/${ONE}`], ['7:m2', `${TITLE}first/${TWO}`]]);
  assert.deepEqual(w.c.state.steps.map((/** @type {any} */ s) => s.id), ['7:m1', '7:m2']);
});

// protects: [2334-32c4a2] a command printed for a repository since deleted is asked for again (unit)
test('[2334-32c4a2] a step never written is dropped once GitHub finds none of its repositories', async () => {
  const w = ended({ repos: [], left: [{ owner: 'first', name: TWO }], steps: [{ title: `${TITLE}first/${ONE}`, names: [`first/${ONE}`] }] });
  await recordOwed(w.c, '7', 4);
  assert.deepEqual(w.titles, [`${TITLE}first/${TWO}`]);
});

// protects: [2334-5fea45] the report, which is attached to an issue, prints an earlier owner's login, or the current owner's name inside it (integration)
test('[2334-5fea45] the report names each owner by a placeholder of its own, never by its login', (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rehearsal-owner-2334-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const state = { date: '2026-12-24', owner: 'acme', repos: [repo(ONE)], left: [{ owner: 'acme-labs', name: ONE }, { owner: 'acme', name: TWO }, { owner: 'zeta', name: THREE }] };
  const c = /** @type {any} */ ({ scratch, project: null, state });
  writeReport(c);
  const report = fs.readFileSync(path.join(scratch, reportOf(c.state)), 'utf8');
  assert.deepEqual(report.match(/^gh repo delete .*$/gm), [`<owner>/${ONE}`, `<earlier owner 1>/${ONE}`, `<owner>/${TWO}`, `<earlier owner 2>/${THREE}`].map((full) => `gh repo delete ${full} --yes`));
  assert.doesNotMatch(report, /acme|zeta/);
});

// protects: [2334-3cd190] a run that only waits, exit 3, writes a step for a check that is not over (unit)
test('[2334-3cd190] a check that waits writes no step, and says it is not over', async () => {
  const w = ended({});
  await recordOwed(w.c, '7', 3);
  assert.deepEqual([w.titles, w.said], [[], []]);
  sayOwed(w.c, 3);
  assert.match(w.said[0], /; the check is not over\), then --release-check again/);
});

// protects: [2334-3cd190] a step whose row is written and whose close-out then fails to render is added a second time (integration)
test('[2334-3cd190] a step written before its close-out failed counts as written, and is kept', async () => {
  const rows = /** @type {any[]} */ ([]);
  const w = ended({}, (o) => manualStep({ ...o, token: 't', queryImpl: async () => [], recordImpl: async (tables) => (rows.push(...tables.manual_steps), { ok: true }), gh: () => assert.fail('GitHub is down') }));
  await recordOwed(w.c, '7', 4);
  assert.deepEqual([rows.map((r) => r.step_id), w.c.state.steps.map((/** @type {any} */ s) => s.id)], [['7:m1'], ['7:m1']]);
  assert.ok(w.said.some((l) => l.includes('GitHub is down')), w.said.join('\n'));
  assert.ok(!w.said.some((l) => l.includes('--add')), w.said.join('\n'));
});
