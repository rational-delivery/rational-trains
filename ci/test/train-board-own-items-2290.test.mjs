// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { optionFilter, trainBoard } from '../../quality/train-board.mjs';

const REPO = 'example-owner/example-repo';
const TRAIN = 700;
const CARS = Array.from({ length: 11 }, (_, i) => 701 + i);
const NAME = '🚅 · 2026-12-09 · Own Items · v0.8.8 ·';
const OPTIONS = [
  { id: 'mine', name: NAME, description: `train #${TRAIN}` },
  { id: 'other', name: '🚅 · 2026-12-08 · Other · v0.8.7 ·', description: 'train #600' },
];
const BODY = '**Short name:** Own Items\n**Version:** 0.8.8.\n**State:** ready';

/** @typedef {{ n: number, train: string | null, car: number | null, repo?: string }} Item */

/** A board of 2,000 items: the train, its cars, then `extra`, then other trains' items. @param {Item[]} [extra] */
function board(extra = []) {
  /** @type {Map<string, Item>} */
  const items = new Map();
  const add = (/** @type {Item} */ item) => items.set(`${item.repo ?? REPO}#${item.n}`, item);
  [TRAIN, ...CARS].forEach((n, i) => add({ n, train: 'mine', car: i }));
  extra.forEach(add);
  for (let n = 5000; items.size < 2000; n += 1) add({ n, train: 'other', car: 1 });
  const state = {
    items,
    /** @type {string[][]} */ calls: [],
    /** What the filter's index holds, where it is behind the items. @type {((item: Item) => string | null) | null} */ indexed: null,
  };
  const json = (/** @type {unknown} */ v) => JSON.stringify(v);
  /** @param {string[]} args */
  const gh = (args) => {
    state.calls.push(args);
    const value = (/** @type {string} */ key) => args.find((a) => a.startsWith(`${key}=`))?.slice(key.length + 1) ?? '';
    const q = value('query');
    if (args[1] === 'view') return 'P';
    if (args[1] === 'field-list') return json({ fields: [{ id: 'T', name: 'Train', options: OPTIONS }, { id: 'C', name: 'Car #' }] });
    if (args[1] === 'users/example-owner') return 'User';
    if (args.includes('users/example-owner/projectsV2/2/items')) {
      const option = OPTIONS.find((o) => optionFilter('Train', o.name) === value('q'));
      const on = [...items].filter(([, i]) => option && (state.indexed ?? ((x) => x.train))(i) === option.id);
      return on.map(([id, i]) => json({ id, number: i.n, repo: i.repo ?? REPO })).join('\n');
    }
    if (q.startsWith('query { node(')) return json({ data: { node: { options: OPTIONS } } });
    if (q.includes('projectItems')) {
      const id = `${REPO}#${value('n')}`;
      const item = /** @type {Item} */ (items.get(id));
      const nodes = [{ optionId: item.train, field: { name: 'Train' } }, { number: item.car, field: { name: 'Car #' } }];
      return json({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [{ id, project: { number: 2 }, fieldValues: { nodes } }] } } } } });
    }
    if (q.includes('... on ProjectV2Item {')) {
      const item = /** @type {Item} */ (items.get(value('id')));
      return json({ data: { node: { content: { repository: { nameWithOwner: item.repo ?? REPO } }, fieldValueByName: item.train && { optionId: item.train } } } });
    }
    if (q.includes('clearProjectV2ItemFieldValue')) {
      const item = /** @type {Item} */ (items.get(/itemId: "([^"]+)"/.exec(q)?.[1] ?? ''));
      if (q.includes('fieldId: "T"')) item.train = null;
      if (q.includes('fieldId: "C"')) item.car = null;
      return '{}';
    }
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 120)}`);
  };
  const issue = () => ({ data: { repository: { issue: { repository: { nameWithOwner: REPO }, title: 'Autopilot train: Own Items', body: BODY, createdAt: '2026-12-09T08:00:00Z', subIssues: { nodes: CARS.map((number) => ({ number, title: `car ${number}`, state: 'OPEN', repository: { nameWithOwner: REPO } })) } } } } });
  const post = (over = {}) => trainBoard(TRAIN, { post: true, gh, json: issue, tokenImpl: () => 'token', startImpl: async () => '2026-12-09', versionsImpl: async () => [], manualImpl: async () => ({ manual: null }), sleep() {}, ...over });
  return Object.assign(state, { post, at: (/** @type {number} */ n, repo = REPO) => items.get(`${repo}#${n}`) });
}

/** The post's stderr. @param {() => Promise<any>} run */
async function said(run) {
  const write = process.stderr.write;
  let text = '';
  process.stderr.write = /** @type {any} */ ((/** @type {string} */ s) => ((text += s), true));
  try {
    const r = await run();
    assert.equal(r.ok, true, r.error);
  } finally {
    process.stderr.write = write;
  }
  return text;
}

// protects: [2290-29417e] the board's size never sets how many calls a post makes
test('[2290-29417e] 11 cars on a board of 2,000 items are read in calls bounded by the car count', async () => {
  const b = board();
  assert.equal(b.items.size, 2000);
  assert.equal(await said(() => b.post()), '');
  const graphql = b.calls.filter((a) => a[1] === 'graphql');
  assert.equal(graphql.filter((a) => a.some((x) => x.includes('projectItems'))).length, CARS.length + 1, 'one read per item of the train');
  assert.ok(graphql.length <= CARS.length + 3, `${graphql.length} GraphQL calls`);
  assert.ok(!graphql.some((a) => a.some((x) => /\bitems\(/.test(x))), 'no page of the board');
  assert.equal(b.calls.filter((a) => a.some((x) => x.includes('/projectsV2/'))).length, 1);
});

// protects: [2290-cacfa6] a car moved out keeps its old group on the board
test('[2290-cacfa6] a car moved out of the train has Train and Car # cleared, whatever the journal holds', async () => {
  const down = () => {
    throw new Error('the journal is unavailable');
  };
  for (const over of [{ startImpl: async () => null, versionsImpl: async () => null }, { tokenImpl: down }, { startImpl: async () => down() }]) {
    const b = board([{ n: 750, train: 'mine', car: 12 }]);
    assert.match(await said(() => b.post(over)), /#750 unlinked, Train and Car # cleared/);
    assert.deepEqual(b.at(750), { n: 750, train: null, car: null });
    assert.deepEqual([b.at(TRAIN)?.train, b.at(711)?.train, b.at(5000)?.train], ['mine', 'mine', 'other']);
  }
});

// protects: a stale filter answer clearing the values another train has just written
test('#2290 a car already reassigned to another train keeps its values', async () => {
  const b = board([{ n: 750, train: 'other', car: 3 }]);
  b.indexed = (i) => (i.n === 750 ? 'mine' : i.train);
  assert.equal(await said(() => b.post()), '');
  assert.deepEqual(b.at(750), { n: 750, train: 'other', car: 3 });
});

// protects: another repository's issue on a shared board being cleared as this train's
test('#2290 an item of another repository is never cleared', async () => {
  const b = board([{ n: 750, train: 'mine', car: 4, repo: 'example-owner/elsewhere' }]);
  assert.equal(await said(() => b.post()), '');
  assert.equal(b.at(750, 'example-owner/elsewhere')?.train, 'mine');
});

// protects: a filter GitHub did not understand read as "nothing to clear"
test("#2290 a filter that misses the train's own items is said", async () => {
  const b = board([{ n: 750, train: 'mine', car: 12 }]);
  b.indexed = () => null;
  assert.match(await said(() => b.post()), /filter did not return the train's own items.*next --post tries again/);
});

test("#2290 the filter names the field as GitHub's filter does, and no character of a label ends it early", () => {
  assert.equal(optionFilter('Train', NAME), `train:"${NAME}"`);
  assert.equal(optionFilter('Train Group', '🚅 · The "Big" one · 🫵⛏️ ·'), 'train-group:"🚅 · The *Big* one · 🫵⛏* ·"');
});
