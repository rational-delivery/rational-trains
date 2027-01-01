import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planOrder, carNumbers, boardMutation, startLine, trainBoard } from '../../quality/train-board.mjs';
import { ghText } from '../../lib/code-host/github/gh/run.mjs';
import { startFallback } from '../../quality/project-fields.mjs';
import { refreshTrainStatus, stampFile } from '../../quality/refresh.mjs';
import { isLatest } from '../../quality/train-status.mjs';
import { productRoot } from '../../lib/system-root.mjs';

const PLAN = `## Cars

| # | Issue | What |
|---|---|---|
| 1 | #563 To Pay (USD) | ✅ |
| 2 | #564: API price | ✅ |
| 4 | #559 Gemini estimate | |
| 3 | #569 Train Guard live | |

Some text | 5 | #999 is not a row.`;

test('the plan table gives the cars their order', () => {
  assert.deepEqual(planOrder(PLAN), [563, 564, 569, 559]);
  assert.deepEqual(planOrder(''), []);
  assert.deepEqual(planOrder(null), []);
  const numbers = carNumbers([563, 564, 569, 559, 777], [559, 563, 564, 569, 570]);
  assert.deepEqual([...numbers], [[563, 1], [564, 2], [569, 3], [559, 4], [570, 5]]);
  assert.deepEqual([...carNumbers([], [12, 10, 11])], [[12, 1], [10, 2], [11, 3]]);
});

const PLAN_839 = `| # | car | depends on | touches | developer effort | status |
|---|---|---|---|---|---|
| 1 | #839: the gate reads a 429 | — | \`rational-trains/train/gate.sh\`, \`rational-trains/train/dispatch.mjs\` | \`high\`: tooling, well specified | ⏳ |
| 2 | #841: money rounding | #839 | \`apps/web/src/utils/money.js\` | \`xhigh\`: money code | ⏳ |
| 3 | #842: copy | — | \`apps/web/src/content/\` | | ⏳ |
| — | **cut line** (optional): the cars above it are the train's goal | | | | |`;

test('#839 the plan table reads with the developer effort column', async () => {
  assert.deepEqual(planOrder(PLAN_839), [839, 841, 842]);
  const { dependsOn } = await import('../../train/signal.mjs');
  assert.deepEqual([...dependsOn(PLAN_839)], [[839, []], [841, [839]], [842, []]]);
  const { plannedTouches } = await import('../../train/release-queue.mjs');
  assert.deepEqual(plannedTouches(PLAN_839), { 839: ['rational-trains/train/gate.sh', 'rational-trains/train/dispatch.mjs'], 841: ['apps/web/src/utils/money.js'], 842: ['apps/web/src/content/'] });
  const root = productRoot();
  for (const file of ['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md']) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    assert.ok(text.includes('| # | car | depends on | touches | developer effort | status |'), `${file}: the column`);
    assert.match(text, /\*\*The `developer effort` column\*\* \(the owner, 2026-10-12/, `${file}: its rule`);
    assert.match(text, /\*\*is generated from the car issues, never typed\*\*\./, `${file}: the column is generated`);
    assert.match(text, /\*\*The issue wins\*\*, and the generator says where the table disagreed/, `${file}: the issue wins`);
    assert.match(text, /Without a line, the dispatcher's default \(`ROLES\.developerEffort`/, `${file}: the default`);
    assert.match(text, /\*\*Each developer's effort is read per car\*\* from `v_cars`:/, `${file}: the retrospective`);
    const filled = text.replace('#<n>: <title>', '#900: a car').replace('<areas and files>', '`tools/x.mjs`');
    assert.deepEqual(planOrder(filled), [900], `${file}: the template's row reads`);
    assert.deepEqual(plannedTouches(filled), { 900: ['tools/x.mjs'] });
  }
});

// protects: one request sets an item's Train and Car #, and its Status only for the starting car
test('one mutation per item', () => {
  const base = { projectId: 'P', itemId: 'I', trainFieldId: 'T', trainOptionId: 'o1', carFieldId: 'C', carNumber: 3 };
  const plain = boardMutation(base);
  assert.match(plain, /t: updateProjectV2ItemFieldValue\(input: \{ projectId: "P", itemId: "I", fieldId: "T", value: \{ singleSelectOptionId: "o1" \} \}\)/);
  assert.match(plain, /c: updateProjectV2ItemFieldValue\(input: \{ projectId: "P", itemId: "I", fieldId: "C", value: \{ number: 3 \} \}\)/);
  assert.doesNotMatch(plain, /\ts:|\bs: update/);
  assert.equal(boardMutation({ ...base, trainOptionId: null, carNumber: null }), null);
  const starting = boardMutation({ ...base, statusFieldId: 'S', statusOptionId: 'inprog' });
  assert.match(starting, /s: updateProjectV2ItemFieldValue\(input: \{ projectId: "P", itemId: "I", fieldId: "S", value: \{ singleSelectOptionId: "inprog" \} \}\)/);
});

test('a train goes on the board, paced, and never throws', async () => {
  const fields = [
    { id: 'S', name: 'Status', options: [{ id: 'todo', name: 'Todo' }, { id: 'inprog', name: 'In Progress' }] },
    { id: 'T', name: 'Train', options: [{ id: 'o565', name: '🚄 2026-10-07 · #565 · cost you can see' }] },
  ];
  const calls = [];
  let trainOpts = [{ id: 'o565', name: '🚄 2026-10-07 · #565 · cost you can see', description: '', color: 'GRAY' }];
  const gh = (args) => {
    calls.push(args);
    const q = args.find((a) => String(a).startsWith('query=')) ?? '';
    if (q.startsWith('query=query { node(')) return JSON.stringify({ data: { node: { options: trainOpts } } });
    if (q.includes('updateProjectV2Field')) {
      trainOpts = [...q.matchAll(/\{ (?:id: "([^"]+)", )?name: "([^"]+)", color: (\w+), description: "([^"]*)" \}/g)].map(([, id, name, color, description]) => ({ id: id ?? 'oNew', name, color, description }));
      return JSON.stringify({ data: { updateProjectV2Field: { projectV2Field: { options: trainOpts } } } });
    }
    if (args[0] === 'project' && args[1] === 'field-create') {
      fields.push({ id: 'C', name: 'Car #' });
      return '{}';
    }
    if (args[0] === 'project' && args[1] === 'view') return 'P';
    if (args[0] === 'project' && args[1] === 'field-list') return JSON.stringify({ fields });
    if (q.includes('projectItems')) {
      const n = Number(args.find((a) => String(a).startsWith('n=')).slice(2));
      return JSON.stringify({ data: { repository: { issue: { url: `u/${n}`, projectItems: { nodes: [{ id: `item-${n}`, project: { number: 2 } }] } } } } });
    }
    return '{}';
  };
  const json = () => ({ data: { repository: { issue: { repository: { nameWithOwner: 'example-owner/example-repo' }, title: 'Autopilot train: cost you can see', body: PLAN, createdAt: '2026-10-07T10:00:00Z', subIssues: { nodes: [563, 564, 559, 569].map((number) => ({ number, title: `car ${number}`, state: 'OPEN', repository: { nameWithOwner: 'example-owner/example-repo' } })) } } } } });
  const sleeps = [];
  const moves = [];
  const moveImpl = async (issue, status, opts) => moves.push([issue, status, opts.from ?? null]);
  const r = await trainBoard(565, { post: true, start: 569, gh, json, startImpl: async () => '2026-10-07', versionsImpl: async () => ['0.1.216', '0.1.220'], tokenImpl: () => 'token', sleep: (ms) => sleeps.push(ms), pace: 1500, moveImpl });
  assert.equal(r.ok, true, r.error);
  assert.equal(calls.filter((a) => a[1] === 'field-create').length, 1);
  assert.deepEqual(trainOpts, [{ id: 'o565', name: '🚅 · 2026-10-07 · cost you can see · v0.1.216–0.1.220 ·', color: 'GRAY', description: 'train #565' }]);
  assert.equal(calls.filter((a) => String(a.at(-1)).includes('updateProjectV2Field')).length, 1);
  const writes = calls.filter((a) => String(a.find((x) => String(x).startsWith('query=')) ?? '').startsWith('query=mutation {\n  t:'));
  assert.equal(writes.length, 5);
  const numbers = writes.map((a) => [Number(a.at(-1).match(/itemId: "item-(\d+)"/)[1]), Number(a.at(-1).match(/number: (\d+)/)[1])]);
  assert.deepEqual(numbers, [[565, 0], [563, 1], [564, 2], [569, 3], [559, 4]]);
  assert.deepEqual(writes.map((a) => a.at(-1).includes('"inprog"')), [false, false, false, false, false]);
  assert.deepEqual(moves, [[569, 'In Progress', null], [565, 'In Progress', ['Todo']]]);
  assert.deepEqual(sleeps, [1500, 1500, 1500, 1500, 1500]);
  const placed = new Map([[565, 0], [563, 1], [564, 2], [569, 3], [559, 4]]);
  const ghPlaced = (args) => {
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '');
    if (q.includes('projectItems')) {
      const n = Number(args.find((a) => String(a).startsWith('n=')).slice(2));
      const fieldValues = { nodes: [{ optionId: 'o565', field: { name: 'Train' } }, { number: placed.get(n), field: { name: 'Car #' } }, { optionId: n === 569 ? 'inprog' : 'todo', field: { name: 'Status' } }] };
      return JSON.stringify({ data: { repository: { issue: { url: `u/${n}`, projectItems: { nodes: [{ id: `item-${n}`, project: { number: 2 }, fieldValues }] } } } } });
    }
    return gh(args);
  };
  calls.length = 0;
  sleeps.length = 0;
  const again = await trainBoard(565, { post: true, start: 569, gh: ghPlaced, json, startImpl: async () => '2026-10-07', versionsImpl: async () => ['0.1.216', '0.1.220'], tokenImpl: () => 'token', sleep: (ms) => sleeps.push(ms), pace: 1500, moveImpl });
  assert.equal(again.ok, true, again.error);
  assert.equal(calls.filter((a) => String(a.at(-1)).startsWith('query=mutation')).length, 0);
  assert.deepEqual(sleeps, []);
  calls.length = 0;
  moves.length = 0;
  await trainBoard(565, { post: true, start: 559, gh: ghPlaced, json, startImpl: async () => '2026-10-07', versionsImpl: async () => ['0.1.216', '0.1.220'], tokenImpl: () => 'token', sleep() {}, moveImpl });
  assert.equal(calls.filter((a) => String(a.at(-1)).startsWith('query=mutation')).length, 0);
  assert.deepEqual(moves.map((m) => m[0]), [559, 565]);
  calls.length = 0;
  moves.length = 0;
  const dry = await trainBoard(565, { gh, json, moveImpl });
  assert.deepEqual(moves, [], 'a dry run moves nothing');
  assert.equal(dry.ok, true);
  assert.equal(calls.length, 0);
  let made = null;
  const late = () => ({ data: { repository: { issue: { repository: { nameWithOwner: 'example-owner/example-repo' }, title: 'Autopilot train: night', body: '', createdAt: '2026-10-07T22:30:00Z', subIssues: { nodes: [] } } } } });
  const fieldsAt = [...fields.filter((f) => f.name !== 'Train'), { id: 'T', name: 'Train', options: [] }];
  const ghLate = (args) => {
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '');
    if (q.startsWith('query=query { node(')) return JSON.stringify({ data: { node: { options: [] } } });
    if (q.includes('updateProjectV2Field')) {
      made = q.match(/name: "🚅 · (2026-10-0\d) · night ·", color: GRAY, description: "train #566"/)?.[1] ?? made;
      return JSON.stringify({ data: { updateProjectV2Field: { projectV2Field: { options: [{ id: 'o566', name: '🚅 · 2026-10-08 · night ·', description: 'train #566' }] } } } });
    }
    if (args[1] === 'field-list') return JSON.stringify({ fields: fieldsAt });
    return gh(args);
  };
  await trainBoard(566, { post: true, gh: ghLate, json: late, startImpl: async () => null, tokenImpl: () => 'token', sleep() {} });
  assert.equal(made, '2026-10-08');
  const failed = await trainBoard(565, { post: true, gh: () => { throw new Error('HTTP 502'); }, json, startImpl: async () => null, tokenImpl: () => null, sleep() {} });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /HTTP 502/);
});

// protects: the gate's output leaving out what became of the car's start
test('#2574 the start is said beside the label, whatever came of it', () => {
  assert.equal(startLine(565, 569, { ok: true, moved: true, to: 'In Progress' }), '== #565: the start of #569: In Progress');
  assert.equal(startLine(565, 569, { ok: false, moved: true, to: 'In Progress', error: 'its journal row was not written (HTTP 503)' }), '== #565: the start of #569: In Progress (its journal row was not written (HTTP 503))');
  assert.equal(startLine(565, 569, { ok: false, error: 'HTTP 502' }), '== #565: the start of #569: not moved (HTTP 502)');
});

test('gh retries a rate limit, and only a rate limit', () => {
  const failing = (n, message) => {
    let left = n;
    return () => {
      if (left-- > 0) throw Object.assign(new Error('Command failed'), { stderr: message });
      return ' ok \n';
    };
  };
  const sleeps = [];
  const sleep = (ms) => sleeps.push(ms);
  assert.equal(ghText(['api', 'x'], undefined, { run: failing(2, 'gh: You have exceeded a secondary rate limit.'), sleep, waits: [10, 20, 30] }), 'ok');
  assert.deepEqual(sleeps, [10, 20]);
  sleeps.length = 0;
  assert.throws(() => ghText(['api', 'x'], undefined, { run: failing(5, 'API rate limit already exceeded for user ID 1.'), sleep, waits: [10, 20] }), /Command failed/);
  assert.deepEqual(sleeps, [10, 20]);
  sleeps.length = 0;
  assert.throws(() => ghText(['api', 'x'], undefined, { run: failing(1, 'HTTP 404: Not Found'), sleep, waits: [10] }), /Command failed/);
  assert.deepEqual(sleeps, []);
  // `gh project` says a rate-limited owner lookup is an "unknown owner type".
  assert.equal(ghText(['project', 'view', '2'], undefined, { run: failing(1, 'unknown owner type'), sleep, waits: [10] }), 'ok');
  assert.deepEqual(sleeps, [10]);
  sleeps.length = 0;
  const echoing = () => {
    throw Object.assign(new Error('Command failed: gh api -f body=the rate limit fix'), { stderr: 'HTTP 404: Not Found', stdout: '{"body":"secondary rate limit"}' });
  };
  assert.throws(() => ghText(['api', '-f', 'body=the rate limit fix'], undefined, { run: echoing, sleep, waits: [10] }), /Command failed/);
  assert.deepEqual(sleeps, []);
});

test('only the latest refresh of a PR runs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acme-debounce-'));
  const tokens = [];
  const spawnImpl = (cmd, args) => (tokens.push(args.at(-1)), { on() {}, unref() {} });
  refreshTrainStatus(570, { env: {}, spawnImpl, dir });
  refreshTrainStatus(570, { env: {}, spawnImpl, dir });
  refreshTrainStatus(571, { env: {}, spawnImpl, dir });
  assert.equal(new Set(tokens).size, 3);
  assert.equal(isLatest(570, tokens[0], dir), false);
  assert.equal(isLatest(570, tokens[1], dir), true);
  assert.equal(isLatest(571, tokens[2], dir), true);
  assert.equal(fs.readFileSync(stampFile(570, dir), 'utf8'), tokens[1]);
  assert.equal(isLatest(572, 'anything', dir), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('#904 the date of a train with no start in the store', () => {
  const createdAt = '2026-10-09T08:00:00Z';
  // 22:30 UTC on the 13th is 00:30 on the 14th in Warsaw.
  const now = new Date('2026-10-13T22:30:00Z');
  const day = (body) => startFallback({ body, createdAt, now });
  for (const state of ['draft', 'ready', 'running']) assert.equal(day(`**Version:** 0.5.15.\n**State:** ${state}`), '2026-10-14', state);
  assert.equal(day('**State:** Ready. One word.'), '2026-10-14', 'the word as the signal reads it: any case, the first word');
  for (const state of ['arrived', 'closed']) assert.equal(day(`**State:** ${state}`), '2026-10-09', state);
  assert.equal(day('**Short name:** Old'), '2026-10-09', 'no State line: a train from before #705');
  assert.equal(day('<!--\n**State:** ready\n-->'), '2026-10-09', 'a State line in a comment is no line');
  assert.equal(day('**State:** paused'), '2026-10-09', 'a word that is no state: not known to be unfinished');
  assert.equal(startFallback({ body: '', createdAt: null, now }), '2026-10-14', 'no creation day to fall back on: today');
});

function boardOf904({ train, cars, body, createdAt = '2026-10-09T08:00:00Z' }) {
  const b = { options: [], items: new Map(), optionWrites: [], itemWrites: [] };
  const fields = () => [{ id: 'T', name: 'Train', options: b.options.map(({ id, name }) => ({ id, name })) }, { id: 'C', name: 'Car #' }];
  b.gh = (args) => {
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '').slice(6);
    if (q.startsWith('query { node(')) return JSON.stringify({ data: { node: { options: b.options } } });
    if (q.includes('updateProjectV2Field(')) {
      b.options = [...q.matchAll(/\{ (?:id: "([^"]+)", )?name: "([^"]+)", color: (\w+), description: "([^"]*)" \}/g)].map(([, id, name, color, description]) => ({ id: id ?? `o${description.match(/\d+/)[0]}`, name, color, description }));
      b.optionWrites.push(b.options.map((o) => o.name));
      return JSON.stringify({ data: { updateProjectV2Field: { projectV2Field: { options: b.options } } } });
    }
    if (args[0] === 'project' && args[1] === 'view') return 'P';
    if (args[0] === 'project' && args[1] === 'field-list') return JSON.stringify({ fields: fields() });
    if (q.includes('projectItems')) {
      const n = Number(args.find((a) => String(a).startsWith('n=')).slice(2));
      const held = b.items.get(n) ?? {};
      const nodes = [...(held.Train ? [{ optionId: held.Train, field: { name: 'Train' } }] : []), ...(held['Car #'] != null ? [{ number: held['Car #'], field: { name: 'Car #' } }] : [])];
      return JSON.stringify({ data: { repository: { issue: { url: `u/${n}`, projectItems: { nodes: [{ id: `item-${n}`, project: { number: 2 }, fieldValues: { nodes } }] } } } } });
    }
    if (q.startsWith('mutation {\n')) {
      const n = Number(q.match(/itemId: "item-(\d+)"/)[1]);
      const held = { ...(b.items.get(n) ?? {}) };
      const option = q.match(/singleSelectOptionId: "([^"]+)"/)?.[1];
      const number = q.match(/value: \{ number: (\d+) \}/)?.[1];
      if (option) held.Train = option;
      if (number != null) held['Car #'] = Number(number);
      b.items.set(n, held);
      b.itemWrites.push(n);
      return '{}';
    }
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 100)}`);
  };
  b.json = () => ({ data: { repository: { issue: { repository: { nameWithOwner: 'example-owner/example-repo' }, title: `Autopilot train: T${train}`, body: b.body ?? body, createdAt, subIssues: { nodes: cars.map((number) => ({ number, title: `car ${number}`, state: 'OPEN', repository: { nameWithOwner: 'example-owner/example-repo' } })) } } } } });
  b.post = (over = {}) => trainBoard(train, { post: true, gh: b.gh, json: b.json, tokenImpl: () => 'token', startImpl: async () => null, versionsImpl: async () => [], manualImpl: async () => ({ manual: null }), sleep() {}, ...over });
  return b;
}

test('#904 a queued train is dated the day it is posted, and keeps that name over midnight', async () => {
  const body = ['**Short name:** Night Queue', '**Version:** 0.5.20. The train branch is `train/0.5.20`.', '**State:** ready'].join('\n');
  const b = boardOf904({ train: 9700, cars: [9701, 9702], body });
  b.options = [
    { id: 'o849', name: '🛒 · 2026-10-13 · Loose Ends · v0.5.14 ·', description: 'train #849', color: 'GRAY' },
    { id: 'o848', name: '🛒 · 2026-10-12 · Third Reviewer · v0.5.13 ·', description: 'train #848', color: 'GRAY' },
    { id: 'o780', name: '🛒 · 2026-10-10 · Quiet Depot · v0.5.6 ·', description: 'train #780', color: 'GRAY' },
  ];
  const posted = await b.post({ now: new Date('2026-10-13T15:00:00Z') });
  assert.equal(posted.ok, true, posted.error);
  assert.deepEqual(b.options.map((o) => o.name), ['🚅 · 2026-10-13 · Night Queue · v0.5.20 ·', '🛒 · 2026-10-13 · Loose Ends · v0.5.14 ·', '🛒 · 2026-10-12 · Third Reviewer · v0.5.13 ·', '🛒 · 2026-10-10 · Quiet Depot · v0.5.6 ·']);
  assert.deepEqual(b.itemWrites, [9700, 9701, 9702]);
  assert.deepEqual([...b.items].map(([n, v]) => [n, v.Train, v['Car #']]), [[9700, 'o9700', 0], [9701, 'o9700', 1], [9702, 'o9700', 2]]);

  b.optionWrites.length = 0;
  b.itemWrites.length = 0;
  for (const now of ['2026-10-13T22:30:00Z', '2026-10-14T09:00:00Z', '2026-10-15T09:00:00Z']) assert.equal((await b.post({ now: new Date(now) })).ok, true);
  assert.deepEqual(b.optionWrites, [], 'no rename, and no second option, on a later day');
  assert.deepEqual(b.itemWrites, []);
  assert.equal(b.options.filter((o) => o.description === 'train #9700').length, 1);
  const noGcloud = () => {
    throw new Error('no gcloud');
  };
  assert.equal((await b.post({ now: new Date('2026-10-16T09:00:00Z'), tokenImpl: noGcloud })).ok, true);
  assert.deepEqual(b.optionWrites, []);

  b.body = body.replace('**State:** ready', '**State:** running');
  assert.equal((await b.post({ now: new Date('2026-10-16T12:00:00Z'), startImpl: async () => '2026-10-15' })).ok, true);
  assert.deepEqual(b.options.map((o) => [o.id, o.name]).at(0), ['o9700', '🚅 · 2026-10-15 · Night Queue · v0.5.20 ·']);
  assert.equal(b.optionWrites.length, 1);
  assert.deepEqual(b.itemWrites, [], 'the cars keep their value: the option kept its id');
  b.optionWrites.length = 0;
  assert.equal((await b.post({ now: new Date('2026-11-01T12:00:00Z'), startImpl: async () => '2026-10-15' })).ok, true);
  assert.deepEqual(b.optionWrites, []);
});

test("#904 a finished train with no store row keeps its issue's day; a queued one is today without the store", async () => {
  const now = new Date('2026-10-13T15:00:00Z');
  const old = boardOf904({ train: 9710, cars: [], body: '**Short name:** Long Gone\n**Version:** 0.5.4.\n**State:** arrived' });
  assert.equal((await old.post({ now })).ok, true);
  assert.deepEqual(old.options.map((o) => o.name), ['🚅 · 2026-10-09 · Long Gone · v0.5.4 ·']);
  const queued = boardOf904({ train: 9711, cars: [], body: '**Short name:** From Cron\n**Version:** 0.5.21.\n**State:** ready' });
  const noGcloud = () => {
    throw new Error('no gcloud');
  };
  assert.equal((await queued.post({ now, tokenImpl: noGcloud })).ok, true);
  assert.deepEqual(queued.options.map((o) => o.name), ['🚅 · 2026-10-13 · From Cron · v0.5.21 ·']);
});

test('#904 a store that fails is an unread store: the train is still posted, and no label flips', async () => {
  const now = new Date('2026-10-13T15:00:00Z');
  const down = async () => {
    throw new Error('query: 503 backendError\nsecond line');
  };
  const versionsRead = [];
  const versionsImpl = async () => (versionsRead.push(1), ['0.5.30']);
  const queued = boardOf904({ train: 9730, cars: [9731], body: '**Short name:** Store Down\n**Version:** 0.5.23.\n**State:** ready' });
  const posted = await queued.post({ now, startImpl: down, versionsImpl });
  assert.equal(posted.ok, true, posted.error);
  assert.deepEqual(queued.options.map((o) => o.name), ['🚅 · 2026-10-13 · Store Down · v0.5.23 ·']);
  assert.deepEqual(queued.itemWrites, [9730, 9731]);
  const started = boardOf904({ train: 9740, cars: [], body: '**Short name:** Under Way\n**Version:** 0.5.24.\n**State:** running' });
  assert.equal((await started.post({ now, startImpl: async () => '2026-10-11' })).ok, true);
  assert.deepEqual(started.options.map((o) => o.name), ['🚅 · 2026-10-11 · Under Way · v0.5.24 ·']);
  started.optionWrites.length = 0;
  assert.equal((await started.post({ now, startImpl: down, versionsImpl })).ok, true);
  assert.deepEqual(started.optionWrites, [], 'no rename to today while the store is down');
  assert.deepEqual(started.options.map((o) => o.name), ['🚅 · 2026-10-11 · Under Way · v0.5.24 ·']);
  assert.deepEqual(versionsRead, [], 'the versions are not read without a start from the store');
});

test('#904 trainLast writes the train issue after its cars', async () => {
  const body = '**Short name:** Last\n**Version:** 0.5.22.\n**State:** ready';
  const last = boardOf904({ train: 9720, cars: [9721, 9722], body });
  assert.equal((await last.post({ trainLast: true })).ok, true);
  assert.deepEqual(last.itemWrites, [9721, 9722, 9720]);
  assert.deepEqual([...last.items].map(([n, v]) => [n, v['Car #']]).sort((x, y) => x[0] - y[0]), [[9720, 0], [9721, 1], [9722, 2]]);
  const first = boardOf904({ train: 9720, cars: [9721, 9722], body });
  assert.equal((await first.post()).ok, true);
  assert.deepEqual(first.itemWrites, [9720, 9721, 9722]);
});

// protects: #417 an unlinked item on this train's option loses Train and Car #; cars, the train and other trains' items keep theirs
test('#417 a car unlinked from the train is cleared from its group', async () => {
  const fields = [{ id: 'S', name: 'Status', options: [] }, { id: 'PVTSSF_lAHODiDm884BjIEozhku5XA', name: 'Train (renamed)', options: [{ id: 'o565', name: 'x' }] }, { id: 'C', name: 'Car #' }];
  const board = [[565, 'o565'], [563, 'o565'], [88, 'o565'], [94, 'oOther'], [72, 'o565']];
  const option = [{ id: 'o565', name: 'x', description: 'train #565' }];
  const cleared = [];
  const gh = (args) => {
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '');
    if (q.startsWith('query=query { node(')) return JSON.stringify({ data: { node: { options: option } } });
    if (q.includes('updateProjectV2Field(')) return JSON.stringify({ data: { updateProjectV2Field: { projectV2Field: { options: option } } } });
    if (args[1] === 'view') return 'P';
    if (args[1] === 'field-list') return JSON.stringify({ fields });
    if (q.includes('projectItems')) {
      const n = Number(args.find((a) => String(a).startsWith('n=')).slice(2));
      return JSON.stringify({ data: { repository: { issue: { url: `u/${n}`, projectItems: { nodes: [{ id: `item-${n}`, project: { number: 2 } }] } } } } });
    }
    if (args[1] === 'users/example-owner') return 'User';
    if (args.includes('users/example-owner/projectsV2/2/items')) {
      assert.ok(args.includes('q=train-(renamed):"x"'));
      return board.filter(([, optionId]) => optionId === 'o565').map(([n]) => JSON.stringify({ id: `item-${n}`, number: n, repo: 'example-owner/example-repo' })).join('\n');
    }
    if (q.includes('fieldValueByName(name: "Train (renamed)")')) {
      const n = Number(args.find((a) => String(a).startsWith('id=item-')).slice(8));
      return JSON.stringify({ data: { node: { content: { repository: { nameWithOwner: 'example-owner/example-repo' } }, fieldValueByName: { optionId: new Map(board).get(n) } } } });
    }
    if (q.includes('clearProjectV2ItemFieldValue')) {
      assert.match(q, /fieldId: "PVTSSF_lAHODiDm884BjIEozhku5XA"[\s\S]*fieldId: "C"/);
      cleared.push(Number(q.match(/itemId: "item-(\d+)"/)[1]));
    }
    return '{}';
  };
  const json = () => ({ data: { repository: { issue: { repository: { nameWithOwner: 'example-owner/example-repo' }, title: 'Autopilot train: x', body: '', createdAt: '2026-10-07T10:00:00Z', subIssues: { nodes: [{ number: 563, title: 'car 563', state: 'OPEN', repository: { nameWithOwner: 'example-owner/example-repo' } }] } } } } });
  const opts = { post: true, json, startImpl: async () => null, tokenImpl: () => null, manualImpl: async () => ({ manual: null }), sleep() {} };
  const r = await trainBoard(565, { ...opts, gh });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(cleared, [88, 72]);
  const failing = (args) => {
    if (args.includes('users/example-owner/projectsV2/2/items')) throw new Error('HTTP 502');
    return gh(args);
  };
  assert.equal((await trainBoard(565, { ...opts, gh: failing })).ok, true, 'a failed cleanup never fails the post');
});
