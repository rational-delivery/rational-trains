import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ENV_FILE, loadSettings, parseEnvFile, stateFolder } from '../../lib/settings.mjs';
import { ensureTrainOptionNamed, MANUAL_MARK, trainLabel } from '../../quality/train-options.mjs';
import { boardIdFor } from '../../train/board-id.mjs';
import { FIELDS_QUERY, fieldsOf } from '../../lib/code-host/github/board.mjs';
import { boardFieldsVerdict, FIELD_TYPES } from '../../train/deployment.mjs';
import { ATTEMPT_FILE, BoardError, boardOf, createBoard, ghResult, PLACEHOLDER, resultOf, TEMPLATE_TITLE, textOf } from '../../train/setup/board.mjs';
import { main as templateMain, makeTemplate } from '../../train/setup/board-template.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { KEPT_ANSWERS, main } from '../../train/setup/wizard.mjs';

const OLD_TRAIN = { name: `🚅 · 2026-11-01 · Old Train · v0.1.0 · 🚩🚩 · ${MANUAL_MARK} ·`, color: 'BLUE', description: 'train #5' };
const STRING = '("(?:[^"\\\\]|\\\\.)*")';
const valueOf = (q, key) => {
  const m = new RegExp(`${key}: ${STRING}`).exec(q);
  return m ? JSON.parse(m[1]) : undefined;
};
const optionsOf = (q) => [...q.matchAll(new RegExp(`\\{ (?:id: ${STRING}, )?name: ${STRING}, color: ([A-Z]+), description: ${STRING} \\}`, 'g'))].map((m) => ({ ...(m[1] ? { id: JSON.parse(m[1]) } : {}), name: JSON.parse(m[2]), color: m[3], description: JSON.parse(m[4]) }));

/** GitHub's Projects as the board code asks them, in memory; `fault` makes one call refused, or done with its answer lost. */
function github() {
  let seq = 0;
  const id = (p) => `${p}_${(seq += 1)}`;
  const owners = { acme: 'O_acme', 'omicron-soft': 'U_rt' };
  const repos = { 'acme/shop': 'R_shop' };
  const projects = [];
  const calls = [];
  const copied = [];
  const fault = {};
  const hidden = new Set();
  const field = (name, dataType, options) => ({ id: id('F'), name, dataType, ...(options ? { options: options.map((o) => ({ id: id('O'), color: 'GRAY', description: '', ...o })) } : {}) });
  const add = (owner, title, fields, extra = {}) => {
    const number = projects.filter((p) => p.owner === owner).length + 1;
    const p = { id: id('PVT'), owner, number, title, public: false, items: 0, repositories: [], fields, url: `https://github.com/orgs/${owner}/projects/${number}`, ...extra };
    projects.push(p);
    return p;
  };
  const source = add('omicron-soft', 'Rational Trains', [
    field('Title', 'TITLE'),
    ...Object.entries(FIELD_TYPES).map(([name, type]) => field(name, type, name === 'Status' ? ['Todo', 'In Progress', 'Ready for Deployment', 'Done'].map((n) => ({ name: n })) : name === 'Train state' ? ['draft', 'ready', 'running', 'arrived', 'closed'].map((n) => ({ name: n, description: `${n}: the owner's go` })) : name === 'Train' ? [OLD_TRAIN] : undefined)),
  ], { items: 3 });
  const ownerOf = (oid) => Object.keys(owners).find((k) => owners[k] === oid);
  const byId = (pid) => projects.find((p) => p.id === pid);
  const shown = (p) => ({ ...p, items: { totalCount: p.items }, repositories: { nodes: p.repositories.map((r) => ({ id: r })) }, fields: { nodes: p.fields } });
  const ok = (data) => ({ status: 0, stdout: JSON.stringify({ data }), stderr: '' });
  const refused = (message) => ({ status: 1, stdout: JSON.stringify({ data: null, errors: [{ message }] }), stderr: `gh: ${message}` });
  const ops = [
    ['copyProjectV2(', (q) => {
      const from = byId(valueOf(q, 'projectId'));
      copied.push(from.id);
      const p = add(ownerOf(valueOf(q, 'ownerId')), valueOf(q, 'title'), from.fields.map((f) => field(f.name, f.dataType, f.options?.map(({ name, color, description }) => ({ name, color, description })))));
      return { copyProjectV2: { projectV2: p } };
    }],
    ['createProjectV2Field(', (q) => {
      const p = byId(valueOf(q, 'projectId'));
      const f = field(valueOf(q, 'name'), /dataType: ([A-Z_]+)/.exec(q)[1], q.includes('singleSelectOptions') ? optionsOf(q) : undefined);
      p.fields.push(f);
      return { createProjectV2Field: { projectV2Field: { id: f.id } } };
    }],
    ['createProjectV2(', (q) => {
      const p = add(ownerOf(valueOf(q, 'ownerId')), valueOf(q, 'title'), [field('Title', 'TITLE'), field('Status', 'SINGLE_SELECT', ['Todo', 'In Progress', 'Done'].map((n) => ({ name: n })))]);
      p.repositories.push(valueOf(q, 'repositoryId'));
      return { createProjectV2: { projectV2: p } };
    }],
    ['updateProjectV2Field(', (q) => {
      const f = projects.flatMap((p) => p.fields).find((x) => x.id === valueOf(q, 'fieldId'));
      f.options = optionsOf(q).map((o) => ({ id: o.id ?? id('O'), ...o }));
      return { updateProjectV2Field: { projectV2Field: { options: f.options } } };
    }],
    ['updateProjectV2(', (q) => {
      const p = byId(valueOf(q, 'projectId'));
      if (valueOf(q, 'title') != null) p.title = valueOf(q, 'title');
      if (q.includes('public: true')) p.public = true;
      return { updateProjectV2: { projectV2: { id: p.id } } };
    }],
    ['linkProjectV2ToRepository(', (q) => {
      byId(valueOf(q, 'projectId')).repositories.push(valueOf(q, 'repositoryId'));
      return { linkProjectV2ToRepository: { repository: { id: valueOf(q, 'repositoryId') } } };
    }],
    ['node(id:', (q) => {
      const nid = /node\(id: ("[^"]+")/.exec(q)[1];
      const p = byId(JSON.parse(nid));
      const f = projects.flatMap((x) => x.fields).find((x) => x.id === JSON.parse(nid));
      return { node: p ? shown(p) : f ? { options: f.options } : null };
    }],
    ['projectsV2(', (q) => {
      const owner = valueOf(q, 'login');
      const search = valueOf(q, 'query');
      return { repositoryOwner: { projectsV2: { nodes: projects.filter((p) => p.owner === owner && p.title.includes(search) && !hidden.has(p.id)) } } };
    }],
    ['projectV2(number:', (q, vars) => {
      const owner = vars.owner ?? valueOf(q, 'login');
      const number = Number(vars.number ?? /projectV2\(number: (\d+)/.exec(q)[1]);
      const p = projects.find((x) => x.owner === owner && x.number === number);
      return { repositoryOwner: { id: owners[owner], projectV2: p ? shown(p) : null } };
    }],
    ['repository(owner:', (q) => ({ repositoryOwner: { id: owners[valueOf(q, 'login')] }, repository: { id: repos[`${valueOf(q, 'owner')}/${valueOf(q, 'name')}`] } })],
  ];
  const gh = (args) => {
    if (args[0] === 'project' && args[1] === 'view') return { status: 0, stdout: `${projects.find((p) => p.owner === args[args.indexOf('--owner') + 1] && p.number === Number(args[2]))?.id ?? ''}\n`, stderr: '' };
    const q = args.find((a) => a.startsWith('query=')).slice('query='.length);
    const vars = Object.fromEntries(args.flatMap((a, i) => (['-f', '-F'].includes(args[i - 1]) && !a.startsWith('query=') ? [a.split('=')] : [])));
    const [key, run] = ops.find(([k]) => q.includes(k));
    calls.push(key);
    const wanted = fault[key];
    delete fault[key];
    if (wanted === 'refused') return refused(`${key} refused`);
    const data = run(q, vars);
    return wanted === 'lost' ? { status: 1, stdout: '', stderr: 'gh: read tcp: i/o timeout' } : ok(data);
  };
  return { gh, projects, calls, copied, fault, hidden, source, count: (key) => calls.filter((c) => c === key).length };
}

const SCOPES = (scopes) => `github.com\n  ✓ Logged in to github.com account alice (keyring)\n  - Active account: true\n  - Token scopes: ${scopes}\n`;

function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-board-'));
  for (const args of [['init', '-q'], ['remote', 'add', 'origin', 'https://github.com/acme/shop.git']]) assert.equal(spawnSync('git', ['-C', root, ...args]).status, 0);
  fs.writeFileSync(path.join(root, '.gitignore'), `${ENV_FILE}\n`);
  return { root, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** The deployment step alone, as `--only deployment` runs it: no machine facts, so the step reads gh's scopes itself. */
async function deployment(root, hub, { answers = {}, scopes = "'repo', 'project'", template, plan = false, quick = false, dry = false } = {}) {
  const said = [];
  const env = template ? { RT_BOARD_TEMPLATE: template } : {};
  const io = {
    root,
    home: root,
    env,
    dryRun: false,
    tty: false,
    run: (file, args) => {
      if (file === 'git') return spawnSync(file, args, { encoding: 'utf8' });
      if (file === 'gh' && args[0] === 'auth') return { status: 0, stdout: SCOPES(scopes), stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    },
    gh: (args) => {
      if (args[1] === 'user') throw new Error('not asked here');
      const r = hub.gh(args);
      if (r.status !== 0) throw Object.assign(new Error('gh failed'), r);
      return r.stdout;
    },
    say: (line) => said.push(line),
    ask: async () => false,
    prompt: async () => '',
    settings: () => loadSettings({ env, root, localDir: null, repoRoot: root }),
  };
  const file = path.join(root, '.answers.json');
  fs.writeFileSync(file, JSON.stringify(answers));
  const status = await main(['--answers', file, '--only', 'deployment', ...(plan ? ['--plan'] : []), ...(quick ? ['--quick'] : []), ...(dry ? ['--dry-run'] : [])], { io, steps: [deploymentStep(() => ({ lines: [], status: 0 }))] });
  return { status, text: said.join('\n') };
}

const envOf = (root) => parseEnvFile(fs.readFileSync(path.join(root, ENV_FILE), 'utf8'));
const attemptOf = (root) => path.join(stateFolder(root, 'shop'), ATTEMPT_FILE);
const YES = { 'deployment.board': 'yes' };
const sayNothing = () => {};
const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };

function templated() {
  const hub = github();
  const t = makeTemplate({ gh: hub.gh, owner: 'omicron-soft', from: hub.source.number, dryRun: false, say: sayNothing });
  return { hub, template: t.id };
}

/** The deployment check's own read of the board's fields, and a reader's resolution of RT_BOARD_NUMBER under the repository's owner. */
function readersSee(hub, number) {
  const text = textOf(hub.gh);
  const fields = fieldsOf(text(['api', 'graphql', '-f', `query=${FIELDS_QUERY}`, '-f', 'owner=acme', '-F', `number=${number}`]));
  const id = boardIdFor({ owner: 'acme', number, read: (owner, n) => text(['project', 'view', String(n), '--owner', owner, '--format', 'json', '--jq', '.id']) });
  return { verdict: boardFieldsVerdict(fields), id };
}

// protects: the template is made once, item-free and public, with no source train's identity, flags or mark
test('#1104 the template: a dry run copies nothing, the copy is sanitized, a second run makes no second template', () => {
  const hub = github();
  const said = [];
  const from = hub.source.number;
  assert.equal(makeTemplate({ gh: hub.gh, owner: 'omicron-soft', from, dryRun: true, say: (l) => said.push(l) }), null);
  assert.equal(hub.count('copyProjectV2('), 0);
  assert.match(said.join('\n'), /\+ copies omicron-soft's board 1, with no items, to "Train Guard \(template\)"/);
  const made = makeTemplate({ gh: hub.gh, owner: 'omicron-soft', from, dryRun: false, say: sayNothing });
  assert.equal(made.title, TEMPLATE_TITLE);
  assert.deepEqual([made.items, made.public], [0, true]);
  assert.deepEqual(made.fields.find((f) => f.name === 'Train').options.map((o) => [o.name, o.description]), [[PLACEHOLDER.name, '']]);
  assert.ok(!JSON.stringify(made.fields).includes('Owner'));
  const again = [];
  assert.equal(makeTemplate({ gh: hub.gh, owner: 'omicron-soft', from, dryRun: false, say: (l) => again.push(l) }).id, made.id);
  assert.equal(hub.count('copyProjectV2('), 1);
  assert.match(again.join('\n'), /is the template already: no second one is made/);
});

// protects: a private template holding items is refused before any write, so it is never made public
test('#1148 a private, populated template: refused, left private and unchanged', () => {
  const hub = github();
  const template = { ...hub.source, id: 'PVT_private', number: 2, title: TEMPLATE_TITLE, items: 2, fields: structuredClone(hub.source.fields) };
  hub.projects.push(template);
  const before = hub.calls.length;
  assert.throws(() => makeTemplate({ gh: hub.gh, owner: 'omicron-soft', from: hub.source.number, dryRun: false, say: sayNothing }), /the template holds 2 items/);
  assert.equal(template.public, false);
  assert.ok(JSON.stringify(template.fields).includes('Old Train'));
  assert.deepEqual(hub.calls.slice(before).filter((c) => c.startsWith('update') || c.startsWith('copy')), []);
});

// protects: the step's yes copies the template under the repository's owner, links it, writes the number, and every reader finds it whole
test('#1104 --only deployment with the project scope: yes copies once into the organisation, links, writes the number; a re-run makes none', async () => {
  const { root, done } = scratch();
  const { hub, template } = templated();
  try {
    const plan = await deployment(root, hub, { plan: true, template });
    assert.match(plan.text, /\? deployment\.board: Create a board for your trains on GitHub, for acme\/shop\? \(default "no"/);
    assert.match((await deployment(root, hub, { plan: true, quick: true, template })).text, /\? deployment\.board: /);
    const yes = await deployment(root, hub, { answers: YES, template });
    assert.equal(yes.status, 0, yes.text);
    assert.deepEqual(hub.copied.filter((c) => c === template), [template]);
    const board = hub.projects.at(-1);
    assert.deepEqual([board.owner, board.title, board.repositories], ['acme', 'Train Guard: shop', ['R_shop']]);
    assert.equal(envOf(root).RT_BOARD_NUMBER, String(board.number));
    assert.match(yes.text, /✅ the board: number 1, linked to acme\/shop, with every field the trains read/);
    assert.equal(hub.count('linkProjectV2ToRepository('), 1);
    assert.ok(!fs.existsSync(attemptOf(root)));
    const seen = readersSee(hub, board.number);
    assert.deepEqual([seen.verdict.ok, seen.id], [true, board.id]);
    const again = await deployment(root, hub, { template });
    assert.equal(again.status, 0, again.text);
    assert.doesNotMatch(again.text, /Create a board/);
    assert.deepEqual(hub.copied.filter((c) => c === template), [template]);
  } finally {
    done();
  }
});

// protects: without the project scope nothing is made, the line names the rerun, and the rerun asks the board
test('#1104 #1180 no project scope is ➖ with its fix, whose rerun asks the board; no is no change', async () => {
  const { root, done } = scratch();
  const { hub, template } = templated();
  const before = hub.calls.length;
  try {
    const plan = await deployment(root, hub, { plan: true, scopes: "'repo'", template });
    assert.doesNotMatch(plan.text, /deployment\.board/);
    const unscoped = await deployment(root, hub, { scopes: "'repo'", template });
    assert.match(unscoped.text, /➖ a board for your trains needs gh's project permission: `gh auth refresh -s project`, then `node (?:rational-trains\/)?train\/setup\/wizard\.mjs --only deployment`, which asks the board question/);
    const retry = await deployment(root, hub, { plan: true, template });
    assert.match(retry.text, /deployment\.board/);
    const no = await deployment(root, hub, { answers: { 'deployment.board': 'no' }, template });
    assert.equal(no.status, 0, no.text);
    assert.equal(hub.calls.length, before);
    assert.equal(envOf(root).RT_BOARD_NUMBER, undefined);
  } finally {
    done();
  }
});

// protects: a failed link or settings write leaves the attempt, and the next run finishes that board, never a second
test('#1104 a link refused, then a settings write refused: each re-run resumes the same board', async () => {
  const { root, done } = scratch();
  const { hub, template } = templated();
  try {
    hub.fault['linkProjectV2ToRepository('] = 'refused';
    const linkless = await deployment(root, hub, { answers: YES, template });
    assert.equal(linkless.status, 1);
    assert.match(linkless.text, /❌ the board: GitHub refused it \(linkProjectV2ToRepository\( refused\) for the board's link to acme\/shop; board-attempt\.json/);
    assert.ok(fs.existsSync(attemptOf(root)));
    const envFile = path.join(root, ENV_FILE);
    const kept = fs.readFileSync(envFile, 'utf8');
    const gh = hub.gh;
    hub.gh = (args) => (fs.writeFileSync(envFile, `${kept}not a setting line\n`), gh(args));
    const unwritten = await deployment(root, hub, { answers: YES, template });
    hub.gh = gh;
    assert.equal(unwritten.status, 1, unwritten.text);
    assert.match(unwritten.text, /✅ the board: number 1[\s\S]*❌ the settings: [^\n]*rational-trains\.env, line \d+: not a NAME=value line/);
    assert.ok(fs.existsSync(attemptOf(root)));
    fs.writeFileSync(envFile, kept);
    const finished = await deployment(root, hub, { answers: YES, template });
    assert.equal(finished.status, 0, finished.text);
    assert.deepEqual([hub.count('copyProjectV2('), hub.count('linkProjectV2ToRepository(')], [2, 2]);
    assert.equal(envOf(root).RT_BOARD_NUMBER, '1');
    assert.ok(!fs.existsSync(attemptOf(root)));
  } finally {
    done();
  }
});

// protects: a copy whose answer was lost is found by the attempt's mark on the next run, never made twice or taken from a title alone
test("#1104 a successful copy whose answer was lost: the next run finds it by the attempt's mark; a board of the same title is not it", async () => {
  const { root, done } = scratch();
  const { hub, template } = templated();
  try {
    hub.projects.push({ id: 'PVT_stranger', owner: 'acme', number: 1, title: 'Train Guard: shop', public: false, items: 0, repositories: [], fields: [], url: 'https://github.com/orgs/acme/projects/1' });
    const realCopy = hub.gh;
    hub.fault['copyProjectV2('] = 'lost';
    hub.gh = (args) => {
      const r = realCopy(args);
      if (hub.calls.at(-1) === 'copyProjectV2(') for (const p of hub.projects) if (p.title.includes('(setup ')) hub.hidden.add(p.id);
      return r;
    };
    const lost = await deployment(root, hub, { answers: YES, template });
    assert.equal(lost.status, 1);
    assert.match(lost.text, /❌ the board: GitHub's answer was lost, and no board carries this attempt's mark yet/);
    hub.gh = realCopy;
    hub.hidden.clear();
    fs.rmSync(path.join(stateFolder(root, 'shop'), KEPT_ANSWERS));
    const asked = await deployment(root, hub, { plan: true, quick: true, template });
    assert.match(asked.text, /\? deployment\.board: [^\n]*\(default "no": an earlier run started a board and did not finish it/);
    const found = await deployment(root, hub, { answers: YES, template });
    assert.equal(found.status, 0, found.text);
    assert.equal(hub.count('copyProjectV2('), 2);
    const made = hub.projects.filter((p) => p.owner === 'acme' && p.id !== 'PVT_stranger');
    assert.equal(made.length, 1);
    assert.equal(envOf(root).RT_BOARD_NUMBER, String(made[0].number));
  } finally {
    done();
  }
});

// protects: a refused copy falls back to a board made field by field that passes the check, with the view named as the one step left
test('#1104 a refused copy: the board is made field by field, whole for the check, and Next steps name its view', async () => {
  const { root, done } = scratch();
  const { hub, template } = templated();
  try {
    hub.fault['copyProjectV2('] = 'refused';
    const r = await deployment(root, hub, { answers: YES, template });
    assert.equal(r.status, 0, r.text);
    const board = hub.projects.at(-1);
    assert.deepEqual(board.fields.find((f) => f.name === 'Status').options.map((o) => o.name), ['Todo', 'In Progress', 'Ready for Deployment', 'Done']);
    assert.equal(readersSee(hub, board.number).verdict.ok, true);
    assert.match(r.text, /⚠️ the board was made field by field, as GitHub refused the template's copy/);
    assert.match(r.text, /group it by Train, sort it by Car # ascending[^\n]*\n\s+yours: gh project view 1 --owner acme --web/);
  } finally {
    done();
  }
});

// protects: a destination train whose number a source option had takes no flags or mark from it
test('#1104 a source Train option of the same number as a destination train leaves no identity, flags or mark', () => {
  const { hub, template } = templated();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-board-'));
  try {
    assert.ok(hub.source.fields.find((f) => f.name === 'Train').options.some((o) => o.description === 'train #5'));
    const made = createBoard({ gh: hub.gh, dir, owner: 'acme', name: 'shop', template });
    assert.equal(made.copied, true);
    const board = boardOf(hub.gh, made.id);
    const label = trainLabel({ started: '2026-11-14', shortName: 'New Train' });
    const option = ensureTrainOptionNamed({ projectId: board.id, fields: board.fields, train: 5, label, gh: textOf(hub.gh) });
    assert.equal(option.name, label);
    assert.ok(!option.name.includes('🚩') && !option.name.includes(MANUAL_MARK));
    assert.ok(!JSON.stringify(boardOf(hub.gh, board.id).fields).includes('Old Train'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the template's id is a registered setting the committed defaults hold, read clean with no board configured
test('#1104 RT_BOARD_TEMPLATE: a project node id or none, in the defaults, refused otherwise', () => {
  const s = loadSettings({ env: {}, root: null, localDir: null, repoRoot: os.tmpdir(), probes: NO_PROBES });
  assert.doesNotThrow(() => s.check());
  assert.match(s.get('boardTemplate'), /^PVT_/);
  assert.equal(s.get('boardNumber'), null);
  assert.doesNotThrow(() => loadSettings({ env: { RT_BOARD_TEMPLATE: 'none' }, root: null, localDir: null, repoRoot: os.tmpdir(), probes: NO_PROBES }).check());
  assert.throws(() => loadSettings({ env: { RT_BOARD_TEMPLATE: 'board 4' }, root: null, localDir: null, repoRoot: os.tmpdir(), probes: NO_PROBES }).get('boardTemplate'), /RT_BOARD_TEMPLATE/);
});

// protects: the dry run names every write and makes none; a yes beside a board number is refused; none makes the board field by field
test('#1104 the dry run says its + lines and writes nothing; yes and a number together are refused; RT_BOARD_TEMPLATE=none makes it field by field', async () => {
  const { root, done } = scratch();
  const { hub, template } = templated();
  const before = hub.calls.length;
  try {
    const dry = await deployment(root, hub, { answers: YES, template, dry: true });
    assert.match(dry.text, /\+ copies the trains' template board \(RT_BOARD_TEMPLATE\) into acme's GitHub Projects as "Train Guard: shop"[\s\S]*\+ links acme\/shop to it[\s\S]*\+ RT_BOARD_NUMBER, the new board's number/);
    const dryNone = await deployment(root, hub, { answers: YES, template: 'none', dry: true });
    assert.match(dryNone.text, /\+ makes the board "Train Guard: shop" in acme's GitHub Projects, field by field/);
    assert.equal(hub.calls.length, before);
    const both = await deployment(root, hub, { answers: { ...YES, 'deployment.RT_BOARD_NUMBER': '3' }, template });
    assert.match(both.text, /❌ answer either a board's number or yes to a new board, not both/);
    assert.equal(hub.calls.length, before);
    const none = await deployment(root, hub, { answers: { ...YES, 'deployment.RT_BOARD_NUMBER': 'none' }, template: 'none' });
    assert.equal(none.status, 0, none.text);
    assert.match(none.text, /⚠️ the board was made field by field, as `RT_BOARD_TEMPLATE` is none/);
    assert.deepEqual([hub.count('copyProjectV2('), hub.count('createProjectV2(')], [1, 1]);
  } finally {
    done();
  }
});

const answer = (status, stdout) => () => ({ status, stdout, stderr: '' });
const graphql = (gh) => resultOf(gh());

// protects: a dropped answer reads as lost, never as a refusal that would let a fallback make a second board
test("#1104 GitHub's answer: data, a refusal in GitHub's words, or lost; gh's throw read as its exit", () => {
  assert.deepEqual(graphql(answer(0, '{"data":{"a":1}}')), { data: { a: 1 }, refused: null, lost: false });
  assert.deepEqual(graphql(answer(1, '{"data":null,"errors":[{"message":"no"}]}')), { data: null, refused: 'no', lost: false });
  assert.deepEqual(graphql(answer(1, '{"message":"Bad credentials"}')), { data: null, refused: 'Bad credentials', lost: false });
  assert.deepEqual(graphql(answer(1, '{}')), { data: null, refused: 'gh exit 1', lost: false });
  for (const text of ['', '5', 'null']) assert.equal(graphql(answer(null, text)).lost, true, text);
  assert.throws(() => boardOf(answer(null, ''), 'PVT_x'), /GitHub gave no answer for the board/);
  assert.throws(() => textOf(answer(1, ''))(['x']), /refused an option list \(gh exit 1\)/);
  assert.deepEqual(ghResult(() => 'out')(['x']), { status: 0, stdout: 'out', stderr: '' });
  assert.deepEqual(ghResult(() => { throw Object.assign(new Error('e'), { status: 1, stdout: '{}', stderr: 'gh: no' }); })(['x']), { status: 1, stdout: '{}', stderr: 'gh: no' });
  assert.deepEqual(ghResult(() => { throw new Error('timeout'); })(['x']), { status: null, stdout: '', stderr: '' });
});

// protects: createBoard stops with its reason, keeping the attempt, wherever GitHub cannot give a whole board
test('#1104 createBoard refuses: no repository, two boards with the mark, every write refused, a field of the wrong type', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-board-'));
  const run = (hub, over = {}) => () => createBoard({ gh: hub.gh, dir, owner: 'acme', name: 'shop', template: null, ...over });
  try {
    assert.throws(run(github(), { name: 'nope' }), /GitHub found no repository for acme\/nope/);
    assert.throws(run(github(), { owner: 'ghost' }), BoardError);
    const both = github();
    both.fault['createProjectV2('] = 'refused';
    assert.throws(run(both), /GitHub refused the board \(create: createProjectV2\( refused\)/);
    const attempt = JSON.parse(fs.readFileSync(path.join(dir, ATTEMPT_FILE), 'utf8'));
    for (const number of [7, 8]) both.projects.push({ id: `PVT_${number}`, owner: 'acme', number, title: `Train Guard: shop (${attempt.mark})`, public: false, items: 0, repositories: [], fields: [], url: '' });
    assert.throws(run(both), /2 boards carry this attempt's mark \(numbers 7, 8\)/);
    fs.rmSync(path.join(dir, ATTEMPT_FILE));
    const { hub, template } = templated();
    hub.projects.find((p) => p.id === template).fields.find((f) => f.name === 'Car #').dataType = 'TEXT';
    assert.throws(run(hub, { template }), /its field Car # is TEXT, not NUMBER/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the template script stops on two templates, a missing source, a refused or lost copy, refused settings, or a template left unclean
test('#1104 the template script: each failure is its exit 1 and its reason; the usage is 64; a dry run names the template it found', () => {
  const said = [];
  const say = (l) => said.push(l);
  const run = (hub, argv = ['--owner', 'omicron-soft', '--from', '1']) => templateMain(argv, { gh: hub.gh, say });
  assert.equal(templateMain(['--owner', 'omicron-soft'], { gh: github().gh, say }), 64);
  const lost = github();
  lost.fault['copyProjectV2('] = 'lost';
  assert.equal(run(lost), 1);
  const refused = github();
  refused.fault['copyProjectV2('] = 'refused';
  assert.equal(run(refused), 1);
  assert.equal(run(github(), ['--owner', 'omicron-soft', '--from', '9']), 1);
  const settings = github();
  settings.fault['updateProjectV2('] = 'refused';
  assert.equal(run(settings), 1);
  const { hub } = templated();
  assert.equal(run(hub, ['--owner', 'omicron-soft', '--from', '1', '--dry-run']), 0);
  hub.projects.find((p) => p.title === TEMPLATE_TITLE).items = 2;
  assert.equal(run(hub), 1);
  hub.projects.push({ ...hub.projects.find((p) => p.title === TEMPLATE_TITLE), id: 'PVT_twin', number: 9 });
  assert.equal(run(hub), 1);
  const words = said.join('\n');
  for (const reason of [/^usage: /m, /the copy was not answered: run this again/, /the copy was refused \(copyProjectV2\( refused\)/, /omicron-soft's board 9 is not found/, /GitHub refused the template's settings \(updateProjectV2\( refused\)/, /board 2 is the template already/, /the template holds 2 items: remove them and run this again \(nothing was changed\)/, /has 2 boards titled "Train Guard \(template\)" \(numbers 2, 9\)/]) assert.match(words, reason);
  assert.equal(run(templated().hub), 0);
  assert.match(said.at(-1), /^RT_BOARD_TEMPLATE=PVT_\d+\n2 /);
});
