// A file of its own (#2968): one train end to end as the factory's GitHub App, which no one module's test holds. The traps stand
// before the modules under test load.
import { REPO } from '../../lib/test-names.mjs';
import './port-smoke/settings.mjs';
import { asked } from './port-smoke/traps.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { RIGHTS } from '../../lib/code-host/github/app/rights.mjs';
import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { boards, factoryAccount } from '../../lib/code-host/hosts.mjs';
import { COPIED, copyDir, entryCommand } from '../../lib/session-hook-install.mjs';
import { MARK as REPORT_MARK } from '../../cloud-reviewer/lib/report-comment.mjs';
import { setStatusOf } from '../../quality/board.mjs';
import { STATUS_MARK } from '../../quality/ride.mjs';
import { updateTrainStatus } from '../../quality/train-status.mjs';
import { MARK as SIGNAL_MARK } from '../../train/signal-post.mjs';
import { ALL, digestOf } from './fixtures/github-app.mjs';
import { asApp, BOT, OWNERS, passed } from './port-smoke/as-app.mjs';
import { walk } from './port-smoke/walk.mjs';
import { BRANCH, CAR, TRAIN } from './port-smoke/world.mjs';

const LEVELS = ['read', 'write'];
/** Each permission a call needed that its token had not, or that the table does not give, by its name and the call's. */
const lacking = (calls, table = RIGHTS) =>
  calls.filter((c) => c.permission && (c.lacks || !table.some((r) => r.permission === c.permission && LEVELS.indexOf(r.level) >= LEVELS.indexOf(c.level)))).map((c) => `${c.permission}: ${c.level}, for ${c.call}`);
/** The walk's error with what it lacked before it: GitHub's own refusal names no permission. */
const named = (error, calls) => new Error([...lacking(calls).map((l) => `the App was not given ${l}`), error.message].join('\n'), { cause: error });

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'app-smoke-')));
const ends = [() => fs.rmSync(dir, { recursive: true, force: true })];
after(async () => {
  for (const end of ends) await end();
});
let ride;
/** What was asked of a person while the train rode. */
let wanted;
before(async () => {
  const w = await asApp(/** @type {any} */ ({ after: (end) => ends.push(end) }), dir);
  ride = await walk(dir, w).catch((error) => {
    throw named(error, w.github.calls());
  });
  wanted = [asked(), ...w.github.calls().filter((c) => c.person).map((c) => c.call)];
});

/** gh with one token and nothing else of the factory's. */
const ghAs = (token, ...args) => spawnSync('gh', args, { encoding: 'utf8', env: { PATH: process.env.PATH, GH_TOKEN: token } });
/** git's environment with nothing of the factory's, and no helper but this HOME's: the system's own may hold a person's login. */
const gitAlone = () => ({ PATH: process.env.PATH, HOME: process.env.HOME, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' });
/** git asking GitHub for a repository's branches, with that token. */
const gitAs = (token, repo) => spawnSync('git', ['-c', 'credential.helper=', '-c', `credential.helper=!f() { echo username=x-access-token; echo password=${token}; }; f`, 'ls-remote', `https://github.com/${repo}.git`], { encoding: 'utf8', env: gitAlone() });
const calls = () => ride.w.github.calls();

// protects: a step between a train's forming and its arrival that still takes a person's login, or writes under another name than the App's (end to end)
test('[2968-08e7c9] a train formed, given its go, started, carried, merged, released and arrived as the App, with no credential of a person asked for', () => {
  const { w, plan, given, started, car, release, waiting, arrived, rows } = ride;
  assert.deepEqual(wanted, ['']);
  assert.deepEqual(calls().filter((c) => c.unanswered), [], 'the stand-in knows every call');
  assert.deepEqual([plan.wrote, plan.errors], [1, []]);
  assert.match(started.line, new RegExp(`the owner's go, given by @bea at .*STARTED #${TRAIN} on 🟢`));
  assert.deepEqual([w.prOf(car.pr).mergeCommit, w.prOf(release.pr).mergeCommit], [car.merged.targetSha, release.merged.targetSha]);
  assert.deepEqual([w.tip('main'), w.github.bare('rev-parse', 'v0.9.1^{}').trim()], [release.merged.targetSha, release.merged.targetSha], 'released and tagged');
  assert.deepEqual([release.stamped.closed, w.issueOf(CAR).state], [[CAR], 'CLOSED']);
  assert.deepEqual([waiting.state, arrived.state, rows.trains], ['running', 'arrived', [{ state: 'arrived', version: '0.9.1' }]]);

  assert.deepEqual(given.map((g) => /by (\w+)$/.exec(g.get(`go_grant:${g.get('go_edit')}`))[1]), [...OWNERS], 'each owner under their own account');
  const { issues, pulls, comments } = w.github.kept.read();
  const boxless = (text) => text.replace(/^- \[[ x]\]/gm, '- [ ]');
  const edits = Object.values(issues).flatMap((i) => i.edits.map((e, n) => ({ by: e.by, number: i.number, boxes: n + 1 < i.edits.length && boxless(e.body) === boxless(i.edits[n + 1].body) })));
  assert.deepEqual(edits.filter((e) => e.by !== BOT), ['bea', 'bea', 'ada'].map((by) => ({ by, number: TRAIN, boxes: true })), "an owner's edits are the go alone");
  assert.deepEqual([...new Set([...Object.values(issues), ...Object.values(pulls), ...comments.slice(2)].map((x) => x.author))], [BOT]);
  assert.ok(edits.length > 3 && comments.length > 5);
});

// protects: a train that stops, or writes twice, when a token runs out or is taken back on the way (end to end)
test('over two hours and one token taken back before its time, every call has a token that lasts, and the refused write is made once', () => {
  const { w, car } = ride;
  const refused = calls().filter((c) => c.dead);
  assert.deepEqual(refused.map((c) => c.call), [`pr comment ${car.pr} --body-file -`]);
  assert.equal(w.github.kept.read().comments.filter((c) => c.body.startsWith(REPORT_MARK)).length, 1);
  const ordinary = w.github.app.asks().filter((r) => r.body.permissions.discussions);
  assert.deepEqual([ordinary.length, ordinary[1].gave], [4, refused[0].dead], 'one for each hour, and one in place of the refused');
  const signedIn = w.github.remote.signedIn();
  assert.ok(signedIn.length > 10 && signedIn.every((r) => r.taken && r.user === 'x-access-token'));
});

// protects: a train's page with two status comments, one of them dead, after the App is switched on or on a second machine (end to end)
test("an owner's earlier status comments are each gone on from once, and a machine with another key of the App keeps the same one", async () => {
  const { w } = ride;
  const marked = (mark) => w.github.kept.read().comments.filter((c) => c.number === TRAIN && c.body.startsWith(mark));
  for (const mark of [STATUS_MARK, SIGNAL_MARK]) {
    const [theirs, ours, ...more] = marked(mark);
    assert.deepEqual([theirs.author, theirs.body, ours.author, more], ['ada', `${mark}\nwritten before the App`, BOT, []]);
    assert.equal(ours.body.split(`(https://github.com/${REPO}/issues/${TRAIN}#issuecomment-${theirs.id})`).length, 2);
  }
  const [, first] = marked(STATUS_MARK);
  const here = Object.fromEntries(Object.keys(w.second.env).map((k) => [k, process.env[k]]));
  const minted = w.github.app.asks().length;
  Object.assign(process.env, w.second.env);
  try {
    assert.equal((await updateTrainStatus(TRAIN, { post: true, token: 't', tracker: w.tracker })).ok, true);
  } finally {
    for (const [k, v] of Object.entries(here)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
  assert.equal(w.github.app.asks().length, minted + 1, 'its own key, and no token of the first machine');
  const [, kept, ...more] = marked(STATUS_MARK);
  assert.deepEqual([kept.id, more], [first.id, []]);
  assert.ok(kept.updatedAt > first.updatedAt, 'the same comment, edited');
});

// protects: a car's token that reaches another repository, merges, or outlives its hour (end to end)
test('[2968-95d20b] a token made for the car is refused on another repository, on a merge and after its hour', () => {
  const { w, car } = ride;
  w.git('checkout', '-q', BRANCH);
  const token = passed(w.asCar('node', '-e', 'process.stdout.write(process.env.GH_TOKEN)'));
  const issue = ['api', `repos/${REPO}/issues/${CAR}/comments`];
  assert.deepEqual([ghAs(token, ...issue).status, gitAs(token, REPO).status], [0, 0], 'on its own repository');

  const other = 'example-owner/another';
  assert.match(ghAs(token, 'api', `repos/${other}`).stderr, /HTTP 404/);
  assert.notEqual(gitAs(token, other).status, 0);
  assert.equal(w.github.remote.signedIn().at(-1).taken, false);
  assert.match(w.asCar('git', 'ls-remote', `https://github.com/${other}.git`).stderr, /is not https:\/\/github\.com\/example-owner\/example-repo, the one repository/);

  const made = calls().length;
  for (const merge of [['gh', 'pr', 'merge', String(car.pr), '--merge'], ['node', w.host, 'pr', 'merge', String(car.pr)]]) {
    const r = w.asCar(...merge);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /pr merge: the merge is the conductor's, through the queue/);
  }
  assert.equal(calls().length, made, 'nothing was sent');

  w.later();
  assert.match(ghAs(token, ...issue).stderr, /HTTP 401/);
  assert.notEqual(gitAs(token, REPO).status, 0);
  const next = passed(w.asCar('node', '-e', 'process.stdout.write(process.env.GH_TOKEN)'));
  assert.ok(next !== token && ghAs(next, ...issue).status === 0);
});

// protects: a hook or a night, started by no train, that needs a login of a person (process)
test('beside the train, the session hook and the nightly launcher, each alone, fetch as the App the setup connected', () => {
  const { station, home, tip, github } = ride.w;
  const copy = copyDir(home);
  for (const file of COPIED) {
    fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
    fs.copyFileSync(path.join(station.system, file), path.join(copy, file));
  }
  const old = station.git('rev-parse', 'origin/main').trim();
  for (const [name, run] of Object.entries({
    hook: () => station.ran('sh', ['-c', entryCommand(copy).replace(/ \|\| true .*$/, '')], { CLAUDE_PROJECT_DIR: station.root }),
    night: () => station.run('lib/test-executor/schedule.mjs', ['--run', 'train']),
  })) {
    station.git('update-ref', 'refs/remotes/origin/main', old);
    github.remote.forget();
    passed(run());
    assert.equal(station.git('rev-parse', 'origin/main').trim(), tip('main'), name);
    assert.ok(github.remote.signedIn().length > 0 && github.remote.signedIn().every((r) => r.taken), name);
  }
});

// protects: alerts counted as none where the App may not read them, and an organisation's board out of the App's reach (process)
test("beside the train, Dependabot's alerts are read with their permission and said as not read without, and an organisation's board is written", async () => {
  const { w } = ride;
  assert.deepEqual(await w.tracker.advisories(), { ok: true, value: [] });
  w.later();
  w.world({ permissions: { ...ALL, vulnerability_alerts: undefined } });
  assert.match((await w.tracker.advisories()).cause.message, /^not read: the GitHub App example-trains was not given vulnerability_alerts: read/);
  w.world({ permissions: ALL });

  process.env.RT_BOARD_NUMBER = '4';
  try {
    setStatusOf(CAR, 'Done');
    assert.equal(boards.statusItemOf(CAR).projectItems.nodes[0].fieldValueByName.name, 'Done');
  } finally {
    process.env.RT_BOARD_NUMBER = 'none';
  }
});

// protects: a permission a train needs and the App is never asked to have, found by a person's first train (end to end)
test('[2968-899f6e] the table has every permission the calls needed, one it lacks is named with its call, and those nothing used are listed', () => {
  const { w, car } = ride;
  assert.deepEqual(lacking(calls()), []);
  const without = (right) => lacking(calls(), RIGHTS.filter((r) => r.right !== right));
  assert.ok(without('workflows').includes(`workflows: write, for git push refs/heads/${BRANCH}`), without('workflows').join('\n'));
  assert.ok(without('checks').some((line) => /^checks: read, for api repos\/\S+\/check-runs/.test(line)));

  assert.match(named(new Error('HTTP 403'), [{ call: 'api x', permission: 'checks', level: 'read', lacks: true }]).message, /^the App was not given checks: read, for api x\nHTTP 403$/, 'a walk it stops says so');
  const before = calls().length;
  const { token } = factoryAccount().token({ repo: REPO, rights: { prs: 'read' } });
  assert.match(ghAs(token, 'pr', 'comment', String(car.pr), '--body', 'x').stderr, /HTTP 403/);
  assert.deepEqual(lacking(calls()).slice(0, 1), [`pull_requests: write, for pr comment ${car.pr} --body x`]);
  assert.ok(calls().length > before && !w.github.kept.read().comments.some((c) => c.body === 'x'));

  const used = new Set(calls().filter((c) => !c.lacks).map((c) => `${c.permission}: ${c.level}`));
  assert.deepEqual(RIGHTS.map((r) => `${r.permission}: ${r.level}`).filter((p) => !used.has(p)), ['statuses: write', 'discussions: write', 'administration: read'], 'docs/designs/code-host/github-app.md says what each is for');
});

// protects: a walk that is green because nothing would have told of a person's login (process)
test('a call as a person is caught: gh has no login here, and git asks a helper that only says it was asked', () => {
  const { w } = ride;
  assert.equal(asked(), '');
  assert.throws(() => ghRun(['issue', 'view', String(CAR), '--json', 'title'], { as: 'person' }), /gh auth login/);
  assert.notEqual(spawnSync('git', ['fetch', '-q', 'origin'], { cwd: w.repo, env: gitAlone() }).status, 0);
  assert.deepEqual([calls().filter((c) => c.person).length, asked()], [1, "git asked a person's helper: get\n"]);
});
