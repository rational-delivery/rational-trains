import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { config } from '../../lib/config.mjs';
import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { ensureTrainOptionNamed } from '../../quality/train-options.mjs';
import { addField, boardRead, boardSettings, boardsNamed, copyBoard, createField, fieldList, fieldOptions, fieldTypes, linkBoard, makeBoard, ownersBoard, projectView, selectFields, writeOptions } from '../../lib/code-host/github/board.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODULE = 'lib/code-host/github/board.mjs';
const PROJECT = 'PVT_board2300';
const TRAIN = 'PVTSSF_train';
const text = (raw) => ({ raw, html: raw });
const OPTIONS = [
  { id: 'o1', name: text('🚅 · 2026-12-01 · One · v0.8.7 ·'), description: text('train #10'), color: 'GRAY' },
  { id: 'o2', name: text('🛒 · 2026-11-01 · Two · v0.8.6.1 ·'), description: text('train #11'), color: 'BLUE' },
  { id: 'o3', name: text('no train yet'), description: null, color: 'GRAY' },
];
const FIELDS = [
  { id: 21, node_id: 'PVTF_title', name: 'Title', data_type: 'title' },
  { id: 22, node_id: TRAIN, name: 'Train', data_type: 'single_select', options: OPTIONS },
  { id: 23, node_id: 'PVTSSF_signal', name: 'Signal', data_type: 'single_select', options: [{ id: 's1', name: text('🟢'), description: text('green'), color: 'GREEN' }] },
  { id: 24, node_id: 'PVTF_car', name: 'Car #', data_type: 'number' },
];
const STRING = '"(?:[^"\\\\]|\\\\.)*"';
const OPTION_INPUT = new RegExp(`\\{ (?:id: (${STRING}), )?name: (${STRING}), color: ([A-Z]+), description: (${STRING}) \\}`, 'g');

/** GitHub with one board, both ways: its GraphQL and its REST answer from the same fields. Every GraphQL call and gh project command kept. */
function github({ owner = 'User', fields = FIELDS } = {}) {
  const asked = /** @type {string[]} */ ([]);
  const written = /** @type {string[]} */ ([]);
  const graphOptions = (f) => f.options.map((o) => ({ id: o.id, name: o.name.raw, description: o.description?.raw ?? '', color: o.color }));
  const graphql = (q) => {
    asked.push(q);
    if (q.includes(`node(id: "${TRAIN}") { ... on ProjectV2SingleSelectField`)) return { data: { node: { options: graphOptions(fields.find((f) => f.node_id === TRAIN)) } } };
    if (q.includes(`node(id: "${PROJECT}") { ... on ProjectV2 { fields(first: 100)`)) return { data: { node: { fields: { nodes: fields.map((f) => (f.data_type === 'single_select' ? { id: f.node_id, name: f.name, options: graphOptions(f).map(({ id, name }) => ({ id, name })) } : {})) } } } };
    if (q.includes('updateProjectV2Field(')) {
      written.push(q);
      const options = [...q.matchAll(OPTION_INPUT)].map(([, id, name, color, description], i) => ({ id: id ? JSON.parse(id) : `new${i}`, name: JSON.parse(name), color, description: JSON.parse(description) }));
      return { data: { updateProjectV2Field: { projectV2Field: { options } } } };
    }
    if (q.includes('repositoryOwner(login: $owner)')) return { data: { repositoryOwner: { projectV2: { fields: { nodes: [{ id: TRAIN, name: 'Train', dataType: 'SINGLE_SELECT', options: [] }] } } } } };
    return { data: {} };
  };
  const base = `users/${config().repoOwner}/projectsV2/${config().boardNumber}`;
  const orgBase = `orgs/${config().repoOwner}/projectsV2/${config().boardNumber}`;
  const rest = (argv, input) => {
    const url = String(argv.filter((a, i) => i > 0 && !String(a).startsWith('-') && !['PATCH', 'POST', 'GET'].includes(a)).find((a) => a !== '-')).split('?')[0];
    if (url === `users/${config().repoOwner}`) return { login: config().repoOwner, type: owner };
    if (url === base || url === orgBase) return { id: 2, node_id: PROJECT };
    if (url === `${base}/fields` && argv.includes('POST')) return (written.push(`POST ${input}`), { id: 25, node_id: 'PVTF_made', ...JSON.parse(input) });
    if (url === `${base}/fields`) return [fields];
    throw new Error(`unexpected gh ${argv.join(' ')}`);
  };
  const run = (/** @type {string} */ _, /** @type {string[]} */ argv, /** @type {any} */ opts) => {
    if (argv[0] === 'project') {
      asked.push(argv.slice(0, 2).join(' '));
      if (argv[1] === 'view') return argv.at(-1) === '.id' ? PROJECT : `https://github.com/users/${config().repoOwner}/projects/${config().boardNumber}`;
      if (argv[1] === 'field-list') return JSON.stringify({ fields: [], totalCount: 0 });
      return '';
    }
    return JSON.stringify(argv[1] === 'graphql' ? graphql(String(argv.find((a) => String(a).startsWith('query='))).slice(6)) : rest(argv, opts?.input));
  };
  return { asked, written, run };
}

/** gh as the callers pass it on, over `transport`; what it says on stderr kept in `said`. */
function ghOver(transport, g, said = /** @type {string[]} */ ([])) {
  return (/** @type {string[]} */ args, /** @type {string | undefined} */ input, opts = {}) => {
    const quiet = process.stderr.write;
    process.stderr.write = (/** @type {any} */ s) => (said.push(String(s)), true);
    try {
      return ghRun(args, { ...opts, input, run: /** @type {any} */ (g.run), env: { ...process.env, RT_CODE_HOST_TRANSPORT: transport }, sleep: () => {}, onLimit: () => null, limitDir: null, waits: [] });
    } finally {
      process.stderr.write = quiet;
    }
  };
}

const LABEL = '🚅 · 2026-12-21 · Three · v0.8.8 ·';
const fieldsListed = () => [{ id: TRAIN, name: 'Train', options: OPTIONS.map((o) => ({ id: o.id, name: o.name.raw })) }];

// protects: [2300-4ce52f] an option-list update that drops an existing option's id, which wipes every item's value of it on the board
test('[2300-4ce52f] a new train option is written with every existing option\'s id, its options read over GraphQL or over REST', () => {
  const over = (transport) => {
    const g = github();
    const made = ensureTrainOptionNamed({ projectId: PROJECT, fields: fieldsListed(), train: 30, label: LABEL, gh: ghOver(transport, g) });
    return { made, written: g.written, asked: g.asked.length };
  };
  const graphql = over('graphql');
  const rest = over('rest');
  assert.equal(graphql.written.length, 1);
  for (const id of ['o1', 'o2', 'o3']) assert.match(graphql.written[0], new RegExp(`id: "${id}", name: `), `${id} is sent again with its id`);
  assert.equal([...graphql.written[0].matchAll(OPTION_INPUT)].filter(([, id]) => !id).length, 1, 'only the new option has no id');
  assert.match(graphql.written[0], /id: "o2", name: "🛒 · 2026-11-01 · Two · v0\.8\.6\.1 ·", color: BLUE, description: "train #11"/, 'its color and description kept');
  assert.deepEqual(rest.written, graphql.written, 'the same write from the REST read');
  assert.deepEqual(rest.made, graphql.made);
  assert.equal(graphql.made.name, LABEL);
  assert.deepEqual([graphql.asked, rest.asked], [2, 1], 'over REST only the write, which REST lacks, is GraphQL');

  const blank = github({ fields: FIELDS.map((f) => (f.node_id === TRAIN ? { ...f, options: [...OPTIONS.slice(0, 2), { id: 'o3', name: text('no train yet'), color: 'GRAY' }] } : f)) });
  assert.throws(() => ensureTrainOptionNamed({ projectId: PROJECT, fields: fieldsListed(), train: 30, label: LABEL, gh: ghOver('rest', blank) }), /no description/);
  assert.deepEqual(blank.written, [], 'a REST answer without a description writes nothing, which would blank it');
  assert.throws(() => fieldOptions('PVTSSF_none', { gh: ghOver('graphql', github()) }), /options could not be read/, 'an unread list is never an empty one');
});

/** @param {string} dir @returns {string[]} */
function codeFiles(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) return ['node_modules', 'test', 'fixtures', '.git'].includes(e.name) ? [] : codeFiles(rel);
    return /\.(?:mjs|js|cjs|sh)$/.test(e.name) && !/\.test\./.test(e.name) ? [rel] : [];
  });
}

const SCHEMA_CALL = /ProjectV2|\[\s*'project',\s*'(?:view|field-|create|copy|edit|link|close|delete|list|mark-template)/;
const CALLERS = ['quality/train-options.mjs', 'train/signal-board.mjs', 'train/setup/board.mjs', 'train/setup/board-template.mjs', 'train/deployment.mjs', 'quality/board.mjs', 'quality/project-fields.mjs', 'quality/train-board.mjs', 'train/board-id.mjs', 'train/ops/train-links.mjs', 'train/setup/steps/95-proof.mjs'];

// protects: [2300-da5118] a caller that reads or changes the board's schema with its own GraphQL or gh project command, outside the module the transport routes
test('[2300-da5118] no ProjectV2 GraphQL and no gh project command in the code outside the board module', () => {
  const files = codeFiles('.');
  for (const caller of CALLERS) {
    assert.ok(files.includes(caller), `${caller} is searched`);
    assert.match(fs.readFileSync(path.join(ROOT, caller), 'utf8'), /lib\/code-host\/(?:github\/board|hosts)\.mjs'/, `${caller} goes through the module`);
  }
  assert.match(fs.readFileSync(path.join(ROOT, MODULE), 'utf8'), SCHEMA_CALL, "the search finds the module's own");
  assert.deepEqual(files.filter((f) => f !== MODULE && SCHEMA_CALL.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))), []);
});

// protects: [2300-da5118] a schema read REST has that spends GraphQL under rest, or answers otherwise than GraphQL does
test('[2300-da5118] under rest the board id, its single selects, a field\'s options and a plain field answer as over GraphQL, with no GraphQL', () => {
  const reads = (transport) => {
    const g = github();
    const gh = ghOver(transport, g);
    const answers = { id: projectView({ key: 'id' }, { gh }), selects: selectFields(PROJECT, { gh }), options: fieldOptions(TRAIN, { gh }), other: selectFields('PVT_another', { gh }) };
    addField('Car #', 'NUMBER', { gh });
    return { answers, asked: g.asked, written: g.written };
  };
  const graphql = reads('graphql');
  const rest = reads('rest');
  assert.deepEqual(rest.answers, graphql.answers);
  assert.equal(graphql.answers.id, PROJECT);
  assert.deepEqual(graphql.answers.selects.map((f) => f.name), ['Train', 'Signal']);
  assert.deepEqual(graphql.answers.options[2], { id: 'o3', name: 'no train yet', description: '', color: 'GRAY' }, 'an empty description reads empty');
  assert.deepEqual(rest.asked, ['query { node(id: "PVT_another") { ... on ProjectV2 { fields(first: 100) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } } } } }'], "only another board's fields, which this board's REST cannot answer");
  assert.deepEqual(rest.written, ['POST {"name":"Car #","data_type":"number"}'], 'the field made over REST');
  assert.deepEqual(graphql.asked.filter((q) => q.startsWith('project ')), ['project view', 'project field-create']);
});

// protects: [2300-51f1c6] a schema operation GitHub's REST lacks that runs over GraphQL under rest in silence
test('[2300-51f1c6] under rest each schema operation without a REST form says GraphQL only on GitHub, and is made', () => {
  const said = /** @type {string[]} */ ([]);
  const g = github();
  const gh = ghOver('rest', g, said);
  const owner = config().repoOwner;
  fieldList({}, { gh });
  projectView({ key: 'url' }, { gh });
  fieldTypes({ owner, number: config().boardNumber }, { gh });
  writeOptions(TRAIN, OPTIONS.map((o) => ({ id: o.id, name: o.name.raw })), { gh });
  createField(gh, { projectId: PROJECT, name: 'Signal', type: 'SINGLE_SELECT', options: [{ name: '🟢', color: 'GREEN' }] });
  boardRead(gh, PROJECT);
  boardsNamed(gh, owner, 'setup ab12');
  ownersBoard(gh, owner, 3);
  copyBoard(gh, { projectId: PROJECT, ownerId: 'U_1', title: 'Train Guard: shop' });
  makeBoard(gh, { ownerId: 'U_1', title: 'Train Guard: shop', repoId: 'R_1' });
  boardSettings(gh, PROJECT, { public: true, readme: 'r' });
  linkBoard(gh, PROJECT, 'R_1');
  addField('Live', 'DATE', { gh: ghOver('rest', github({ owner: 'Organization' }), said) });
  const only = said.filter((s) => s.includes(': GraphQL only on GitHub'));
  assert.equal(only.length, 13, said.join(''));
  assert.equal(g.asked.length, 12, 'each made all the same');
  assert.match(only.join(''), /== gh: a single select's options, which GitHub's REST cannot change: GraphQL only on GitHub/);
  assert.match(only.join(''), /== gh: a field of an organization's board: GraphQL only on GitHub/);
  assert.match(g.asked.find((q) => q.includes('updateProjectV2(')) ?? '', /updateProjectV2\(input: \{ projectId: "PVT_board2300", public: true, readme: "r" \}\)/);
});
