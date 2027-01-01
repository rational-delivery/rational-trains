import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { config } from '../../lib/config.mjs';
import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { itemState } from '../../quality/board.mjs';
import { postUnposted } from '../../train/signal-post.mjs';
import { addItemById, boardItems, boardPage, itemsOf, optionOf, statusItemOf, writeValues } from '../../lib/code-host/github/board.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODULE = 'lib/code-host/github/board.mjs';
const PROJECT = 'PVT_board2295';
const LIMIT = 'GraphQL: was submitted too quickly. You have exceeded a secondary rate limit.';
const FIELDS = [
  { id: 11, node_id: 'PVTF_title', name: 'Title', data_type: 'title' },
  { id: 12, node_id: 'PVTSSF_status', name: 'Status', data_type: 'single_select', options: [{ id: 'todo', name: { raw: 'Todo' } }, { id: 'prog', name: { raw: 'In Progress' } }] },
  { id: 13, node_id: 'PVTF_car', name: 'Car #', data_type: 'number' },
  { id: 14, node_id: 'PVTF_version', name: 'Version', data_type: 'text' },
  { id: 15, node_id: 'PVTF_live', name: 'Live', data_type: 'date' },
  { id: 16, node_id: 'PVTF_labels', name: 'Labels', data_type: 'labels' },
];
const KIND = { single_select: 'select', number: 'number', text: 'text', date: 'date' };
const ISSUES = [101, 102, 103, 104, 105];
const nodeOf = (n) => `PVTI_${n}`;
const urlOf = (n) => `https://github.com/${config().repo}/issues/${n}`;

/** GitHub with one board, both ways: its GraphQL and its REST read and write the same items. Every GraphQL call kept. */
function github({ limited = false } = {}) {
  const asked = /** @type {string[]} */ ([]);
  const items = new Map([
    [101, new Map([[12, 'prog'], [13, 4], [14, '0.8.8'], [15, '2026-12-20']])],
    [104, new Map([[12, 'todo']])],
  ]);
  const add = (n) => (items.has(n) || items.set(n, new Map()), nodeOf(n));
  const byNode = (node) => Number(/^PVTI_(\d+)$/.exec(node)?.[1]);
  const set = (n, id, v) => (v == null ? items.get(n).delete(id) : items.get(n).set(id, v));
  const field = (key) => FIELDS.find((f) => f.node_id === key || String(f.id) === String(key));
  const graphValue = (f, v) => ({ select: { optionId: v }, number: { number: v }, text: { text: v }, date: { date: v } })[KIND[f.data_type]];
  const graphNodes = (n) => [{ text: `issue ${n}`, field: { id: 'PVTF_title', name: 'Title' } }, ...[...items.get(n)].map(([id, v]) => ({ ...graphValue(field(id), v), field: { id: field(id).node_id, name: field(id).name } }))];
  const restValue = (f, v) => (v == null ? null : { select: { id: v, name: { raw: f.options?.find((o) => o.id === v)?.name.raw } }, number: v, text: { raw: v, html: v }, date: `${v}T00:00:00+00:00` }[KIND[f.data_type]]);
  const restItem = (n, ids = []) => ({ id: 9000 + n, node_id: nodeOf(n), content_type: 'Issue', content: { number: n, title: `issue ${n}`, repository_url: `https://api.github.com/repos/${config().repo}` }, fields: ids.map((id) => ({ id: Number(id), name: field(id).name, data_type: field(id).data_type, value: restValue(field(id), items.get(n).get(Number(id)) ?? null) })) });

  const graphql = (args) => {
    const q = String(args.find((a) => String(a).startsWith('query='))).slice(6);
    asked.push(q);
    if (limited) throw Object.assign(new Error('Command failed'), { stderr: LIMIT });
    const n = Number(args.find((a) => String(a).startsWith('n='))?.slice(2) ?? /issue\(number: (\d+)\)/.exec(q)?.[1]);
    if (q.includes('url projectItems(first: 20)') && n === 105) return { data: { repository: { issue: null } } };
    if (q.includes('url projectItems(first: 20)')) return { data: { repository: { issue: { url: urlOf(n), projectItems: { nodes: items.has(n) ? [{ id: nodeOf(n), project: { number: config().boardNumber }, fieldValues: { nodes: graphNodes(n) } }] : [] } } } } };
    if (q.includes('fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name optionId updatedAt')) return { data: { repository: { issue: { projectItems: { nodes: [{ id: nodeOf(n), project: { number: config().boardNumber }, fieldValueByName: { name: 'In Progress', optionId: 'prog', updatedAt: '2026-12-20T10:00:00Z' } }] } } } } };
    if (q.startsWith('query($id: ID!)')) {
      const at = byNode(String(args.find((a) => String(a).startsWith('id=')).slice(3)));
      const f = FIELDS.find((x) => q.includes(`fieldValueByName(name: ${JSON.stringify(x.name)})`));
      return { data: { node: { content: { repository: { nameWithOwner: config().repo } }, fieldValueByName: items.get(at)?.get(f.id) ? { optionId: items.get(at).get(f.id) } : null } } };
    }
    if (q.includes('addProjectV2ItemById')) return { data: { addProjectV2ItemById: { item: { id: add(Number(/contentId: "I_(\d+)"/.exec(q)[1])) } } } };
    return q.startsWith('mutation') ? mutate(q) : timed(q);
  };
  const mutate = (q) => {
    const writes = [...q.matchAll(/(?:(\w+): )?(?:update|clear)ProjectV2ItemFieldValue\(input: \{ projectId: "([^"]+)", itemId: "([^"]+)", fieldId: "([^"]+)"(?:, value: \{ \w+: ("[^"]*"|[\d.]+) \})? \}\)/g)];
    assert.ok(writes.length && writes.every(([, , project]) => project === PROJECT), q);
    for (const [, , , item, f, v] of writes) set(byNode(item), field(f).id, v == null ? null : JSON.parse(v));
    return { data: Object.fromEntries(writes.map(([whole, key]) => [key ?? whole.match(/\w+ProjectV2ItemFieldValue/)[0], { clientMutationId: null }])) };
  };
  const timed = (q) => {
    if (q.includes('ProjectV2 { items(first: 100')) return { data: { node: { items: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } };
    if (q.includes('projectItems(first: 10)')) return { data: { repository: Object.fromEntries([...q.matchAll(/(?:(i\d+): )?issue\(number: \d+\)/g)].map(([, alias]) => [alias ?? 'issue', { projectItems: { nodes: [] } }])) } };
    throw new Error(`unexpected GraphQL ${q.slice(0, 80)}`);
  };

  const base = `users/${config().repoOwner}/projectsV2/${config().boardNumber}`;
  const rest = (argv, input) => {
    const url = String(argv.filter((a, i) => i > 0 && !String(a).startsWith('-') && !['PATCH', 'POST', 'GET'].includes(a)).find((a) => a !== '-'));
    const [where, query = ''] = url.split('?');
    const p = new URLSearchParams(query);
    if (where === `users/${config().repoOwner}`) return { login: config().repoOwner, type: 'User' };
    if (where === base) return { id: 2, node_id: PROJECT };
    if (where === `${base}/fields`) return [FIELDS];
    if (where === `${base}/items` && argv.includes('POST')) {
      const n = Number(JSON.parse(input).id) - 5000;
      add(n);
      return restItem(n);
    }
    if (where === `${base}/items`) return [[...items.keys()].map((n) => restItem(n, p.get('fields')?.split(',') ?? []))];
    const one = new RegExp(`^${base}/items/(\\d+)$`).exec(where);
    if (one && argv.includes('PATCH')) {
      for (const { id, value } of JSON.parse(input).fields) set(Number(one[1]) - 9000, id, value);
      return restItem(Number(one[1]) - 9000);
    }
    if (one) return restItem(Number(one[1]) - 9000, p.get('fields')?.split(',') ?? []);
    const issue = new RegExp(`^repos/${config().repo}/issues/(\\d+)$`).exec(where);
    const moved = Number(issue?.[1]) === 105 ? 'example-owner/elsewhere' : config().repo;
    if (issue && ISSUES.includes(Number(issue[1]))) return { id: 5000 + Number(issue[1]), node_id: `I_${issue[1]}`, number: Number(issue[1]), title: `issue ${issue[1]}`, html_url: urlOf(Number(issue[1])), repository_url: `https://api.github.com/repos/${moved}` };
    throw new Error(`unexpected gh ${argv.join(' ')}`);
  };
  const run = (/** @type {string} */ _, /** @type {string[]} */ argv, /** @type {any} */ opts) => {
    if (argv[0] === 'project' && argv[1] === 'item-add') {
      asked.push(argv.join(' '));
      if (limited) throw Object.assign(new Error('Command failed'), { stderr: LIMIT });
      return add(Number(/\/issues\/(\d+)$/.exec(argv[argv.indexOf('--url') + 1])[1]));
    }
    return JSON.stringify(argv[1] === 'graphql' ? graphql(argv) : rest(argv, opts?.input));
  };
  return { asked, run, items };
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

/** Every item operation the callers make that has a REST form, in order, each one's answer kept. @param {(args: string[], input?: string, opts?: object) => string} gh */
function itemOperations(gh) {
  const before = itemState(101, { gh, on: true });
  const added = itemState(102, { gh, on: true });
  const wrote = writeValues({ projectId: PROJECT, itemId: before.id, writes: [{ key: 's', fieldId: 'PVTSSF_status', type: 'select', value: 'todo' }, { key: 'c', fieldId: 'PVTF_car', type: 'number', value: 7 }, { key: 'v', fieldId: 'PVTF_version', type: 'text', value: '0.8.9' }, { key: 'l', fieldId: 'PVTF_live', type: 'date', value: null }] }, { gh });
  const single = writeValues({ projectId: PROJECT, itemId: added.id, writes: [{ fieldId: 'PVTSSF_status', type: 'select', value: 'prog' }] }, { gh });
  const byId = addItemById(PROJECT, { id: 'I_103', number: 103 }, { gh });
  return { before, added, wrote, single, byId, after: [101, 102, 103].map((n) => itemState(n, { gh, on: true })), options: [optionOf(nodeOf(101), 'Status', { gh }), optionOf(nodeOf(103), 'Status', { gh })] };
}

/** @param {string} dir @returns {string[]} */
function codeFiles(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) return ['node_modules', 'test', 'fixtures', '.git'].includes(e.name) ? [] : codeFiles(rel);
    return /\.(?:mjs|js|cjs|sh)$/.test(e.name) && !/\.test\./.test(e.name) ? [rel] : [];
  });
}

const ITEM_GRAPHQL = /projectItems\s*\(|ProjectV2Item\b|ProjectV2Item(?:Field\w*|ById)|\bon ProjectV2 \{ items\(|\[\s*'project',\s*'item-/;

// protects: [2295-7e282a] a caller that writes or reads a board item with its own GraphQL, outside the module the transport routes
test('[2295-7e282a] every board item operation is the module\'s: no ProjectV2 item GraphQL in the code outside it', () => {
  const files = codeFiles('.');
  for (const caller of ['quality/statuses.mjs', 'train/signal-board.mjs', 'quality/train-board.mjs', 'train/signal-journal.mjs', 'train/dispatch.mjs']) assert.ok(files.includes(caller), `${caller} is searched`);
  assert.match(fs.readFileSync(path.join(ROOT, MODULE), 'utf8'), ITEM_GRAPHQL, "the search finds the module's own");
  const outside = files.filter((f) => f !== MODULE && ITEM_GRAPHQL.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  assert.deepEqual(outside, []);
});

// protects: [2295-6d9019] a board item operation that spends GraphQL under rest, or answers otherwise over REST, or one GraphQL alone has that runs in silence
test('[2295-6d9019] under rest the item operations answer as over GraphQL with no GraphQL call, and one GraphQL alone has says so', () => {
  const over = (transport) => {
    const g = github();
    return { answers: itemOperations(ghOver(transport, g)), items: g.items, asked: g.asked };
  };
  const graphql = over('graphql');
  const rest = over('rest');
  assert.equal(graphql.asked.length, 11, 'every operation spends GraphQL under graphql');
  assert.deepEqual(rest.asked.map((q) => q.includes('url projectItems(first: 20)')), [true], 'none under rest but the read of an issue on no item, which REST cannot tell from an archived one');
  const moved = github();
  assert.throws(() => itemState(105, { gh: ghOver('rest', moved), on: true }), /no issue #105/, 'a transferred issue is not read, nor put on the board, over REST');
  assert.equal(moved.items.has(105), false);
  assert.deepEqual(rest.answers, graphql.answers);
  assert.deepEqual(rest.items, graphql.items, 'the board written the same');
  assert.deepEqual(graphql.answers.after[0].values, { Title: 'issue 101', Status: 'todo', 'Car #': 7, Version: '0.8.9' }, 'written, the date cleared');
  assert.deepEqual([graphql.answers.added.id, graphql.answers.byId, graphql.answers.after[2].id], [nodeOf(102), nodeOf(103), nodeOf(103)], 'each added to the board');
  assert.deepEqual(graphql.answers.options.map((o) => o.fieldValueByName), [{ optionId: 'todo' }, null]);

  const refused = github({ limited: true });
  const turned = writeValues({ projectId: PROJECT, itemId: nodeOf(104), writes: [{ fieldId: 'PVTF_car', type: 'number', value: 2 }] }, { gh: ghOver('graphql-then-rest', refused) });
  assert.deepEqual([turned, refused.items.get(104).get(13), refused.asked.length], [true, 2, 1], 'GraphQL refused: the write turns to REST once');
  assert.throws(() => writeValues({ projectId: 'PVT_another', itemId: nodeOf(104), writes: [{ fieldId: 'PVTF_car', type: 'number', value: 3 }] }, { gh: ghOver('graphql-then-rest', github({ limited: true })) }), (/** @type {any} */ e) => /rate limit/.test(e.stderr), "another project's write is never made over REST");

  const said = /** @type {string[]} */ ([]);
  const g = github();
  const gh = ghOver('rest', g, said);
  statusItemOf(101, { gh });
  itemsOf(101, { gh });
  boardPage(gh, PROJECT, null);
  boardItems(gh, [101]);
  assert.equal(g.asked.length, 4);
  assert.deepEqual(said.filter((s) => s.includes('GraphQL only on GitHub')).length, 4, said.join(''));
  assert.match(said.join(''), /== gh: a car's Status, with when it was set: GraphQL only on GitHub/);
});

// protects: [2295-6d9019] the signal tick's board posting dropping the module's REST form on its way to Train Guard's writes
test('[2295-6d9019] the tick posts a train to the board through the REST form under rest', async () => {
  const g = github();
  const board = async (/** @type {number} */ n, /** @type {any} */ o) => {
    const { id } = itemState(n, { gh: o.gh, on: true });
    writeValues({ projectId: PROJECT, itemId: id, writes: [{ key: 'c', fieldId: 'PVTF_car', type: 'number', value: 0 }] }, { gh: o.gh });
    return { ok: true, numbers: new Map() };
  };
  const said = await postUnposted([{ number: 101 }], { board, gh: ghOver('rest', g) });
  assert.match(said[0], /this tick put it there/);
  assert.deepEqual([g.asked, g.items.get(101).get(13)], [[], 0]);
});
