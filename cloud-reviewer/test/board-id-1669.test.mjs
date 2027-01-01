// Imported first: the made-up names, before the code it tests.
import { NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, loadConfig, repoOf } from '../../lib/config.mjs';
import { boardId, boardIdFor, ofThisRepo, onBoard } from '../../train/board-id.mjs';
import { boardOf, FIELDS, readAll, readFields, readIssues, setOption, setState, STATES } from '../../train/signal.mjs';
import { config as dispatchConfig, conductorCommand, pause, runTick } from '../../train/dispatch.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';
import { issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const SIGNAL = path.join(systemRoot(), 'train/signal.mjs');
const D = 'rational-delivery';
const OWN_BOARD = 'PVT_kwDOrationaldelivery7';
const FIRST_BOARD = 'PVT_kwHOfirstdeployment2';
const cfgOf = (/** @type {Record<string, string>} */ env = {}) => loadConfig({ env: { ...NAMES_ENV, ...env }, root: null });

/** A gh that must never be called. @param {string[]} args */
const noGh = (args) => {
  throw new Error(`gh called: ${args.join(' ')}`);
};

// protects: #470: the first deployment's board is read by its number as a named one's is: no pinned board
test('#470: the first deployment resolves its board by RT_BOARD_NUMBER, once, as a named one does', () => {
  /** @type {string[][]} */
  const asked = [];
  /** @param {string[]} args */
  const lookup = (args) => (asked.push(args), `${FIRST_BOARD}\n`);
  const first = cfgOf({ RT_BOARD_NUMBER: '3' });
  assert.equal(boardId({ gh: lookup, cfg: first }), FIRST_BOARD);
  assert.equal(boardId({ gh: lookup, cfg: first }), FIRST_BOARD);
  assert.deepEqual(asked, [['project', 'view', '3', '--owner', NAMES_ENV.RT_REPO_OWNER, '--format', 'json', '--jq', '.id']], 'once per process');

  /** @type {string[]} */
  const queries = [];
  /** @type {string[]} */
  const urls = [];
  const rest = restTrains({ asked: urls });
  /** @param {string[]} args */
  const gh = (args) => {
    const q = String(args.find((a) => a.startsWith('query=')) ?? '');
    assert.notEqual(args[0], 'project', 'the board is resolved before the reads');
    if (q.includes('... on ProjectV2 { items(')) queries.push(q);
    const answer = rest(args);
    if (answer != null) return answer;
    queries.push(q);
    if (q.includes('fields(first: 100)')) return JSON.stringify({ data: { node: { fields: { nodes: [{ id: FIELDS['Train state'], name: 'Train state', options: [{ id: 'o1', name: 'ready' }] }] } } } });
    return '{}';
  };
  readAll({ gh, board: FIRST_BOARD });
  readFields({ gh, board: FIRST_BOARD });
  setOption('item-1', 'Train state', 'ready', { gh, board: FIRST_BOARD });
  // #2311: with the journal off readAll lists the board's items by this deployment's board node id.
  assert.equal(queries.length, 4);
  for (const q of queries) assert.ok(q.includes(FIRST_BOARD), q.slice(0, 120));
  assert.ok(!urls.some((u) => u.includes('/projectsV2/')), 'no REST read of the board');
});

test("#1669: a named deployment resolves its own board by number, once, and never the first deployment's", () => {
  /** @type {string[][]} */
  const asked = [];
  const answer = { id: OWN_BOARD };
  /** @param {string[]} args */
  const gh = (args) => (asked.push(args), answer.id);
  const named = cfgOf({ RT_DEPLOYMENT: D, RT_BOARD_NUMBER: '7' });
  assert.equal(boardId({ gh, cfg: named }), OWN_BOARD);
  assert.deepEqual(asked, [['project', 'view', '7', '--owner', NAMES_ENV.RT_REPO_OWNER, '--format', 'json', '--jq', '.id']]);
  assert.equal(boardId({ gh, cfg: named }), OWN_BOARD);
  assert.equal(asked.length, 1, 'once per process');

  answer.id = 'PVT_x") { evil';
  assert.throws(() => boardId({ gh, cfg: cfgOf({ RT_DEPLOYMENT: D, RT_BOARD_NUMBER: '8' }) }), /could not be read: GitHub answered with no board id/);
  answer.id = '';
  assert.throws(() => boardId({ gh, cfg: cfgOf({ RT_DEPLOYMENT: D, RT_BOARD_NUMBER: '8' }) }), /could not be read: no id/);
  answer.id = 'PVT_eight';
  assert.equal(boardId({ gh, cfg: cfgOf({ RT_DEPLOYMENT: D, RT_BOARD_NUMBER: '8' }) }), 'PVT_eight', 'asked again after the refusals');
  answer.id = OWN_BOARD;
  assert.throws(
    () => boardIdFor({ deployment: D, owner: NAMES_ENV.RT_REPO_OWNER, number: 8, read: () => '' }),
    (/** @type {any} */ e) => !e.message.includes(NAMES_ENV.RT_REPO_OWNER) && !e.message.includes('8'),
    'the message names the settings, never their values',
  );
});

test('#1669: two boards: the vehicles, --set-state and its field go to the named deployment\'s board only', async () => {
  /** @type {string[]} */
  const queries = [];
  const fields = [{ id: 'PVTSSF_rd_train_state', name: 'Train state', options: STATES.map((n) => ({ id: `ts-${n}`, name: n })) }];
  let text = '**Kind:** cart\n**Short name:** Dark Theme\n**Version:** 0.1.0.1\n**State:** draft\n';
  /** @type {string[]} */
  const urls = [];
  const rest = restTrains({ asked: urls });
  /** @param {string[]} args @param {string} [input] */
  /** @type {string[]} */
  const listed = [];
  const gh = (args, input) => {
    if (args[0] === 'issue' && args[1] === 'edit') return (text = String(input)), '';
    if (args[0] === 'issue' && args[1] === 'view') return issueSaid(text, { number: 53, title: 'Autopilot train: 🛒 Dark Theme' });
    const listing = String(args.find((a) => a.startsWith('query=')) ?? '');
    if (listing.includes('... on ProjectV2 { items(')) listed.push(listing);
    const answer = rest(args);
    if (answer != null) return answer;
    const q = String(args.find((a) => a.startsWith('query=')) ?? '');
    queries.push(q);
    if (q.includes('issue(number:')) return JSON.stringify({ data: { repository: { issue: { id: 'I_53', number: 53, title: 'Autopilot train: 🛒 Dark Theme', state: 'OPEN', body: text, projectItems: { nodes: [] }, subIssues: { nodes: [] } } } } });
    if (q.includes('addProjectV2ItemById')) return JSON.stringify({ data: { addProjectV2ItemById: { item: { id: 'item-53' } } } });
    if (q.includes('fields(first: 100)')) return JSON.stringify({ data: { node: { fields: { nodes: fields } } } });
    if (q.includes('updateProjectV2ItemFieldValue')) return '{}';
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 120)}`);
  };
  const board = boardId({ gh: () => OWN_BOARD, cfg: cfgOf({ RT_DEPLOYMENT: 'second-board', RT_BOARD_NUMBER: '7' }) });
  readAll({ gh, board });
  const r = setState(53, 'ready', { gh, board, write: async () => ({ ok: true }) });
  await r.journal;
  assert.equal(r.board, 'put on the board');
  assert.match(text, /^\*\*State:\*\* ready$/m);
  const boardQueries = queries.filter((q) => /addProjectV2ItemById|fields\(first: 100\)|updateProjectV2ItemFieldValue/.test(q));
  assert.equal(boardQueries.length, 3, queries.join('\n'));
  // #2311: the vehicles by this deployment's own board node id, never another board's.
  assert.equal(listed.length, 1);
  for (const q of [...boardQueries, ...listed]) {
    assert.ok(q.includes(OWN_BOARD), q.slice(0, 160));
    assert.ok(!q.includes(FIRST_BOARD), "never the first deployment's board");
  }
  assert.ok(queries.find((q) => q.includes('updateProjectV2ItemFieldValue'))?.includes('PVTSSF_rd_train_state'), 'its own field, found by name');
});

function fakeGhDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-1669-'));
  const log = path.join(dir, 'calls.jsonl');
  const issue = { id: 'I_53', number: 53, title: 'Autopilot train: 🛒 Dark Theme', state: 'OPEN', body: '**Kind:** cart\n**Short name:** Dark Theme\n**Version:** 0.1.0.1\n**State:** draft\n', projectItems: { nodes: [] }, subIssues: { nodes: [] } };
  const fields = [{ id: 'PVTSSF_train_state', name: 'Train state', options: STATES.map((n) => ({ id: `ts-${n}`, name: n })) }];
  const script = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const q = String(args.find((a) => a.startsWith('query=')) || '');
const out = (s) => process.stdout.write(s);
if (args[0] === 'project' && args[1] === 'view') out(${JSON.stringify(OWN_BOARD)} + '\\n');
else if (args[0] === 'issue' && args[1] === 'edit') fs.readFileSync(0);
else if (args[0] === 'issue' && args[1] === 'view') out(JSON.stringify({ ...${JSON.stringify(issue)}, url: 'https://github.com/o/r/issues/53' }));
else if (q.includes('issue(number:')) out(JSON.stringify({ data: { repository: { issue: ${JSON.stringify(issue)} } } }));
else if (q.includes('addProjectV2ItemById')) out(JSON.stringify({ data: { addProjectV2ItemById: { item: { id: 'item-53' } } } }));
else if (q.includes('fields(first: 100)')) out(JSON.stringify({ data: { node: { fields: { nodes: ${JSON.stringify(fields)} } } } }));
else if (q.includes('updateProjectV2ItemFieldValue')) out('{}');
else { process.stderr.write('unexpected gh ' + args.join(' ').slice(0, 120) + '\\n'); process.exit(1); }
`;
  fs.writeFileSync(path.join(dir, 'gh'), script, { mode: 0o755 });
  const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => /** @type {string[]} */ (JSON.parse(l)));
  return { dir, calls };
}

test('#1669: signal.mjs --set-state writes to the board of the deployment it runs in', () => {
  for (const [deployment, want] of /** @type {const} */ ([
    [D, OWN_BOARD],
    [null, OWN_BOARD],
  ])) {
    const fake = fakeGhDir();
    try {
      const env = { ...process.env, ...NAMES_ENV, RT_BOARD_NUMBER: deployment ? '7' : '2', PATH: `${fake.dir}:${process.env.PATH}`, RT_QUALITY_OFF: '1' };
      delete env.RT_DEPLOYMENT;
      if (deployment) env.RT_DEPLOYMENT = deployment;
      const r = spawnSync(process.execPath, [SIGNAL, '--set-state', '53', 'draft', '--force'], { env, encoding: 'utf8', timeout: 60_000, cwd: root });
      assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
      assert.match(r.stdout, /#53: draft -> draft .*put on the board/);
      const calls = fake.calls();
      const lookups = calls.filter((a) => a[0] === 'project');
      assert.deepEqual(lookups, [['project', 'view', deployment ? '7' : '2', '--owner', NAMES_ENV.RT_REPO_OWNER, '--format', 'json', '--jq', '.id']], 'each deployment looks its board up once (#470)');
      const writes = calls.map((a) => String(a.find((x) => x.startsWith('query=')) ?? '')).filter((q) => /addProjectV2ItemById|fields\(first: 100\)|updateProjectV2ItemFieldValue/.test(q));
      assert.equal(writes.length, 3, calls.map((a) => a.join(' ').slice(0, 100)).join('\n'));
      for (const q of writes) assert.ok(q.includes(want), q.slice(0, 160));
    } finally {
      fs.rmSync(fake.dir, { recursive: true, force: true });
    }
  }
});

const dispatcherOf = (/** @type {Record<string, string>} */ env = {}) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dispatch-1669-'));
  return { home, c: dispatchConfig({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_PS: 'PS', DISPATCH_CLAUDE: '/home/x/.local/bin/claude', DISPATCH_CRONTAB: 'CRONTAB', ...env }) };
};

test("#1669: the conductor's start line names the deployment's repository in GH_REPO", () => {
  const first = dispatcherOf();
  // #1415: this repository's product file names its trains; the second deployment goes by its own name.
  const second = dispatcherOf({ RT_DEPLOYMENT: D, RT_REPO_NAME: D, RT_SYSTEM_NAME: D });
  try {
    const envWords =(/** @type {string[]} */ args) => args.slice(args.indexOf('env') + 1, args.indexOf('/home/x/.local/bin/claude'));
    assert.deepEqual(envWords(conductorCommand(first.c, 708, '🟢')), ['-u', 'ANTHROPIC_API_KEY', `CLAUDE_CODE_SUBAGENT_MODEL=${first.c.roles.subagentModel}`, 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false', `GH_REPO=${REPO}`]);
    assert.equal(REPO, cfgOf().repo, "the first deployment's: config().repo, the repository every gh call already reached");
    assert.equal(repoOf(process.env), config().repo, "a tick's: this process's config()");
    const named = conductorCommand(second.c, 53, '🟢');
    assert.deepEqual(envWords(named), ['-u', 'ANTHROPIC_API_KEY', `CLAUDE_CODE_SUBAGENT_MODEL=${second.c.roles.subagentModel}`, 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false', `GH_REPO=${NAMES_ENV.RT_REPO_OWNER}/${D}`]);
    assert.ok(named.includes(`🚅 #53 ${D}`), 'and its own Remote Control name, as before');
  } finally {
    for (const d of [first, second]) fs.rmSync(d.home, { recursive: true, force: true });
  }
});

test("#1669: the dispatcher's process carries GH_REPO from its tick on", () => {
  const second = dispatcherOf({ RT_DEPLOYMENT: D, RT_REPO_NAME: D });
  try {
    pause(second.c, 'test');
    /** @type {Record<string, string>} */
    const env = {};
    const r = runTick({ c: second.c, env, run: () => assert.fail('nothing runs while paused') });
    assert.ok(r.ok, r.line);
    assert.equal(env.GH_REPO, `${NAMES_ENV.RT_REPO_OWNER}/${D}`);
    const before = process.env.GH_REPO;
    runTick({ c: second.c, run: () => assert.fail('nothing runs while paused'), dry: true });
    assert.equal(process.env.GH_REPO, before, 'no env given: nothing set');
  } finally {
    fs.rmSync(second.home, { recursive: true, force: true });
  }
});

const OTHER_REPO = 'other-owner/other-repo';
/** A board item's field values: the Status and the Train state, by name. @param {Record<string, string>} values */
const valuesOf = (values) => ({ nodes: Object.entries(values).map(([name, v]) => ({ name: v, field: { name } })) });
/** An issue as signal.mjs's ISSUE fragment reads it. @param {{ number: number, repo?: string, body: string, title?: string, items?: any[] }} o */
const issueOf = ({ number, repo = REPO, body, title = `Autopilot train: ${number}`, items = [] }) => ({ id: `I_${number}`, number, title, state: 'OPEN', body, repository: { nameWithOwner: repo }, projectItems: { nodes: items }, subIssues: { nodes: [] } });

test("#1689: a board item of another repository never replaces this repository's train of the same number", () => {
  const theirs = issueOf({ number: 53, repo: OTHER_REPO, body: '**State:** running\n', title: 'Autopilot train: theirs', items: [{ id: 'item-theirs', project: { id: FIRST_BOARD, number: 2 }, fieldValues: valuesOf({ 'Train state': 'running' }) }] });
  const ours = issueOf({ number: 53, body: '**Kind:** cart\n**Version:** 0.1.0.1.\n**State:** ready\n', title: 'Autopilot train: ours' });
  /** @type {string[]} */
  const urls = [];
  const rest = restTrains({ board: [theirs], open: [ours], boardNode: FIRST_BOARD, asked: urls });
  /** @param {string[]} args */
  const gh = (args) => rest(args) ?? assert.fail(`unexpected gh ${args.join(' ')}`);
  const { trains } = readAll({ gh, board: FIRST_BOARD });
  assert.equal(trains.length, 1);
  assert.equal(trains[0].title, 'Autopilot train: ours');
  assert.equal(trains[0].state, 'ready', "this repository's State line, never the other issue's");
  assert.equal(trains[0].foundBy, 'title');
  // #2311: the board's items are listed with each issue's repository, no body.
  assert.ok(urls.includes('graphql:node'), urls.join('\n'));

  const onBoardToo = { ...ours, repository: { nameWithOwner: REPO.toUpperCase() }, projectItems: { nodes: [{ id: 'item-53', project: { id: FIRST_BOARD, number: 2 }, fieldValues: valuesOf({ 'Train state': 'ready' }) }] } };
  const both = restTrains({ board: [theirs, onBoardToo], boardNode: FIRST_BOARD });
  const kept = readAll({ gh: (args) => both(args) ?? assert.fail(`unexpected gh ${args.join(' ')}`), board: FIRST_BOARD }).trains;
  assert.deepEqual(
    kept.map((t) => [t.title, t.foundBy, t.itemId]),
    [['Autopilot train: ours', 'board', 'item-53']],
  );

  assert.equal(ofThisRepo({ repository: { nameWithOwner: OTHER_REPO } }, { deployment: null, repo: REPO }), false);
  assert.equal(ofThisRepo({ repository: { nameWithOwner: REPO.toUpperCase() } }, { deployment: D, repo: REPO }), true);
  assert.equal(ofThisRepo({}, { deployment: null, repo: REPO }), true, 'the first deployment reads as before');
  assert.equal(ofThisRepo({}, { deployment: D, repo: REPO }), false, 'a named deployment never keeps an issue of no known repository');
});

test("#1689: boardOf reads the item on the resolved board id, never a same-numbered project of another owner", () => {
  const foreign = { id: 'item-foreign', project: { id: 'PVT_another_owner', number: 2 }, fieldValues: valuesOf({ Status: 'Done' }) };
  const ours = { id: 'item-ours', project: { id: FIRST_BOARD, number: 2 }, fieldValues: valuesOf({ Status: 'In Progress' }) };
  const issue = { projectItems: { nodes: [foreign, ours] } };
  assert.equal(boardOf(issue, FIRST_BOARD).Status, 'In Progress');
  assert.equal(boardOf(issue, FIRST_BOARD).itemId, 'item-ours');
  assert.equal(boardOf({ projectItems: { nodes: [foreign] } }, FIRST_BOARD).itemId, null, 'not on this board at all');
  assert.equal(boardOf(issue, OWN_BOARD).itemId, null, "a named deployment's board: neither item is on it");

  /** @type {string[]} */
  const queries = [];
  /** @param {string[]} args */
  const gh = (args) => {
    const q = String(args.find((a) => a.startsWith('query=')) ?? '');
    queries.push(q);
    return JSON.stringify({ data: { repository: { i7: { number: 7, state: 'OPEN', projectItems: { nodes: [foreign] } }, i8: { number: 8, state: 'OPEN', projectItems: { nodes: [foreign, ours] } } } } });
  };
  assert.deepEqual(readIssues([7, 8], { gh, board: FIRST_BOARD }), { 7: { open: true, status: null }, 8: { open: true, status: 'In Progress' } });
  assert.ok(queries[0].includes('project { id number }'), "the dependencies' query asks for each project's id");

  const named = { deployment: D, boardNumber: 2 };
  const first = { deployment: null, boardNumber: 2 };
  assert.equal(onBoard({ project: { id: OWN_BOARD, number: 7 } }, OWN_BOARD, named), true);
  assert.equal(onBoard({ project: { id: 'PVT_another_owner', number: 2 } }, FIRST_BOARD, first), false);
  assert.equal(onBoard({ project: { number: 2 } }, FIRST_BOARD, first), true, 'the first deployment reads an id-less item as before');
  assert.equal(onBoard({ project: { number: 2 } }, OWN_BOARD, named), false, 'a named deployment never matches by number');
});

// protects: #209/#70: no board is null for every deployment
test('#209: no board: boardId() is null for the first and a named deployment, and nothing is on it', (t) => {
  const was = process.env.RT_BOARD_NUMBER;
  t.after(() => {
    process.env.RT_BOARD_NUMBER = was;
  });
  process.env.RT_BOARD_NUMBER = 'none';
  assert.equal(boardId({ gh: noGh, cfg: cfgOf({ RT_BOARD_NUMBER: 'none' }) }), null);
  assert.equal(boardId({ gh: noGh, cfg: cfgOf({ RT_DEPLOYMENT: D, RT_BOARD_NUMBER: 'none' }) }), null);
  assert.equal(boardId({ gh: noGh, cfg: cfgOf(), on: false }), null, 'the stand-in wins over the settings');
  assert.equal(onBoard({ project: { id: FIRST_BOARD, number: 2 } }, null, { deployment: null, boardNumber: 2 }), false);
  assert.equal(onBoard({ project: { number: 2 } }, null, { deployment: null, boardNumber: 2 }), false);
});
