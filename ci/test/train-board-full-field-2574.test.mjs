import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { trainBoard } from '../../quality/train-board.mjs';
import { ensureTrainOptionNamed } from '../../quality/train-options.mjs';
import { FIELDS, projectFields } from '../../quality/project-fields.mjs';
import { moveStatus } from '../../quality/statuses.mjs';

const TRAIN = 700;
const CAR = 701;
const PR = 702;
const NOW = new Date('2026-12-20T10:00:00Z');
const LABEL = '🚅 · 2026-12-20 · Full Field · v0.8.8 ·';
const BODY = '**Short name:** Full Field\n**Version:** 0.8.8.\n**State:** running\n\n## Cars\n\n| # | Issue | What |\n|---|---|---|\n| 1 | #701 | Start |';

// Every external operation is injected. Unexpected calls are kept outside the production catch blocks,
// so a bad fixture cannot masquerade as the full-field regression.
function board({ count = 100, optionError = null, ownOption = false } = {}) {
  let options = Array.from({ length: count }, (_, i) => ({ id: `old${i}`, name: `Released ${i}`, description: `train #${1000 + i}`, color: 'GRAY' }));
  if (ownOption) options[0] = { id: 'mine', name: LABEL, description: `train #${TRAIN}`, color: 'GRAY' };
  const fields = [
    ...Object.keys(FIELDS).map((name, i) => ({ id: name === 'Train' ? 'T' : `M${i}`, name })),
    { id: 'C', name: 'Car #' },
    { id: 'S', name: 'Status', options: [{ id: 'todo', name: 'Todo' }, { id: 'ip', name: 'In Progress' }, { id: 'ready', name: 'Ready for Deployment' }] },
  ];
  const items = new Map([TRAIN, CAR].map((n) => [n, { Status: 'todo', Train: null, 'Car #': null }]));
  const state = { items, optionWrites: [], valueWrites: [], rows: [], unexpected: [] };
  const fieldList = () => fields.map((f) => f.name === 'Train' ? { ...f, options } : f);
  const issue = () => ({ data: { repository: { issue: { repository: { nameWithOwner: 'example-owner/example-repo' }, title: 'Autopilot train: Full Field', body: BODY, createdAt: '2026-12-20T08:00:00Z', subIssues: { nodes: [{ number: CAR, title: 'Start', state: 'OPEN', repository: { nameWithOwner: 'example-owner/example-repo' } }] } } } } });
  const gh = (args) => {
    const arg = (key) => args.find((a) => a.startsWith(`${key}=`))?.slice(key.length + 1) ?? '';
    const q = arg('query');
    if (args[0] === 'project' && args[1] === 'view') return 'P';
    if (args[0] === 'project' && args[1] === 'field-list') return JSON.stringify({ fields: fieldList() });
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ files: [], headRefName: 'fix/701-start', mergeCommit: null });
    if (q.includes('subIssues')) return JSON.stringify(issue());
    if (q.startsWith('query { node(')) return JSON.stringify({ data: { node: { options } } });
    if (q.includes('updateProjectV2Field(')) {
      state.optionWrites.push(q);
      if (optionError) throw new Error(optionError);
      const next = [...q.matchAll(/\{ (?:id: "([^"]+)", )?name: "([^"]+)", color: (\w+), description: "([^"]*)" \}/g)]
        .map(([, id, name, color, description]) => ({ id: id ?? 'new', name, color, description }));
      if (next.length > 100) throw new Error('Settings options cannot contain more than 100 entries');
      assert.ok(next.length > 0, 'the fake board must read the option mutation');
      options = next;
      return JSON.stringify({ data: { updateProjectV2Field: { projectV2Field: { options } } } });
    }
    if (/\b(?:update|clear)ProjectV2ItemFieldValue\(/.test(q)) {
      for (const [, op, input] of q.matchAll(/\b(update|clear)ProjectV2ItemFieldValue\(input: \{ (.*?) \}\)/gs)) {
        const n = Number(/itemId: "I(\d+)"/.exec(input)?.[1]);
        const fieldId = /fieldId: "([^"]+)"/.exec(input)?.[1];
        const field = fields.find((f) => f.id === fieldId);
        assert.ok(items.has(n) && field, 'the fake board must know the item and field');
        const value = op === 'clear' ? null : JSON.parse(/value: \{ \w+: (.*?) \}/s.exec(input)[1]);
        state.valueWrites.push({ n, field: field.name, value });
        items.get(n)[field.name] = value;
      }
      return '{}';
    }
    if (q.includes('projectItems')) {
      const n = Number(arg('n'));
      const values = items.get(n);
      assert.ok(values, `the fake board must know #${n}`);
      const status = fields.find((f) => f.name === 'Status').options.find((o) => o.id === values.Status);
      const node = {
        id: `I${n}`, project: { number: 2 },
        fieldValueByName: { name: status.name, optionId: status.id, updatedAt: '2026-12-20T09:00:00Z' },
        fieldValues: { nodes: fields.map((f) => ({ field: { id: f.id, name: f.name }, [f.name === 'Train' || f.name === 'Status' ? 'optionId' : FIELDS[f.name] === 'text' ? 'text' : 'number']: values[f.name] ?? null })) },
      };
      return JSON.stringify({ data: { repository: { issue: { url: `https://github.com/example-owner/example-repo/issues/${n}`, projectItems: { nodes: [node] } } } } });
    }
    if (args[1] === 'users/example-owner') return 'User';
    if (args.includes('users/example-owner/projectsV2/2/items')) {
      return [...items].filter(([, v]) => v.Train === 'mine').map(([n]) => JSON.stringify({ id: `I${n}`, number: n, repo: 'example-owner/example-repo' })).join('\n');
    }
    state.unexpected.push(args);
    throw new Error(`unexpected fake gh call: ${args.join(' ')}`);
  };
  const recordImpl = async (rows) => { state.rows.push(rows); return { ok: true }; };
  const moveImpl = (n, status, opts) => moveStatus(n, status, { ...opts, on: true, recordImpl, now: NOW });
  const post = () => trainBoard(TRAIN, {
    post: true, start: CAR, gh, json: issue, moveImpl, now: NOW,
    tokenImpl: () => null, manualImpl: async () => ({ manual: null }), sleep() {},
  });
  return { ...state, gh, post, recordImpl, fields: fieldList, options: () => options };
}

async function said(run) {
  const write = process.stderr.write;
  let text = '';
  process.stderr.write = (chunk) => { text += chunk; return true; };
  try { return { result: await run(), text }; } finally { process.stderr.write = write; }
}

function assertStarted(b) {
  assert.deepEqual(b.unexpected, [], 'all board calls must be understood by the fixture');
  assert.equal(b.items.get(CAR).Status, 'ip', 'the car must start even when its Train label cannot be written');
  assert.equal(b.items.get(TRAIN).Status, 'ip', 'the train must leave Todo');
  const rows = b.rows.flatMap((r) => r.car_events ?? []);
  for (const n of [CAR, TRAIN]) {
    const made = rows.filter((r) => r.detail === `#${n}` && r.stage === 'status_in_progress' && !r.event_id.includes(':observed:'));
    assert.equal(made.length, 1, `#${n}'s start must reach the journal exactly once`);
    assert.equal(made[0].source, 'train-board');
  }
}

function assertFullField(text) {
  const lines = text.trim().split('\n');
  assert.equal(lines.length, 1, 'a full field needs one actionable line');
  assert.ok(lines[0].includes(`the Train field is full (100 options): #${TRAIN}'s label is not written; free options on the board, the oldest released trains' first`), text);
}

test('[2574-82f52a] a full Train field leaves start Status moves and their journal rows independent of the label', async () => {
  const b = board();
  const before = structuredClone(b.options());
  const { result, text } = await said(b.post);
  assertStarted(b);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(b.optionWrites, [], 'a full field must not be written or pruned');
  assert.deepEqual(b.options(), before, 'all historical option ids and descriptions must survive');
  assert.equal(b.valueWrites.some((w) => w.field === 'Train'), false, 'no Train value is written or cleared');
  assert.equal(b.items.get(CAR)['Car #'], 1, 'the other board fields still get written');
  assertFullField(text);
});

test('[2574-82f52a] the option helper returns no option and explains capacity without sending a write', async () => {
  const b = board();
  let option;
  let error;
  const { text } = await said(async () => {
    try { option = ensureTrainOptionNamed({ projectId: 'P', fields: b.fields(), train: TRAIN, label: LABEL, gh: b.gh }); }
    catch (e) { error = e; }
  });
  assert.deepEqual(b.unexpected, []);
  assert.equal(error, undefined, '100 existing options must be detected before GitHub rejects the 101st');
  assert.equal(option?.id == null, true, 'there is no option for this train');
  assert.deepEqual(b.optionWrites, []);
  assertFullField(text);
});

test('[2574-f1d3a9] a label write rejected below capacity still starts both the car and the Todo train', async () => {
  const b = board({ count: 99, optionError: 'label write forbidden' });
  const { text } = await said(b.post);
  assert.equal(b.optionWrites.length, 1, 'exercise a real label write failure, not the capacity skip');
  assertStarted(b);
  assert.match(text, /label write forbidden/, 'the label failure must remain visible beside the start');
});

function report(b) {
  return projectFields(PR, {
    post: true, gh: b.gh, token: 'fake-token',
    readCarImpl: async () => ({
      car: { pr: PR, car_issue: CAR, train_issue: TRAIN, version: '0.8.8', branch: 'fix/701-start', opened_at: '2026-12-20T10:00:00Z' },
      events: [], reviews: [{ round: '1', source: 'car-report', cost_usd: '1' }], tests: [{ verdict: 'PASSED', cost_usd: '0.5' }],
    }),
    queryImpl: async () => [], sessionsImpl: async () => new Map(), recordImpl: b.recordImpl,
    diffImpl: () => [], startImpl: async () => null, manualImpl: async () => ({ manual: null }),
  });
}

test('[2574-b75b05] car-report board metrics are written and an existing Train value is kept when the field is full', async () => {
  const b = board();
  b.items.get(CAR).Train = 'old0';
  const { result, text } = await said(() => report(b));
  assert.deepEqual(b.unexpected, []);
  assert.ok(b.rows.some((r) => r.car_costs?.length), 'the report must reach its normal board-writing path');
  assert.equal(result.ok, true, result.error);
  assert.equal(b.items.get(CAR).Version, '0.8.8');
  assert.equal(b.items.get(CAR).Rounds, 1);
  assert.equal(b.items.get(CAR)['Test runs'], 1);
  assert.equal(b.items.get(CAR).Train, 'old0', 'skipping Train must not clear its previous value');
  assert.equal(b.valueWrites.some((w) => w.field === 'Train'), false);
  assert.deepEqual(b.optionWrites, []);
  assertFullField(text);
});

test('[2574-95f322] a rejected journal row is reported in the Status answer and one line without undoing the board move', async () => {
  const b = board();
  const rows = [];
  const { result, text } = await said(() => moveStatus(CAR, 'In Progress', {
    gh: b.gh, on: true, now: NOW, source: 'train-board',
    recordImpl: async (r) => { rows.push(...r.car_events); return { ok: false, error: 'journal unavailable\nprivate diagnostic' }; },
  }));
  assert.deepEqual(b.unexpected, []);
  assert.equal(b.items.get(CAR).Status, 'ip', 'the board move must remain in place');
  assert.equal(b.valueWrites.filter((w) => w.field === 'Status').length, 1, 'no undo mutation');
  assert.equal(rows.some((r) => r.stage === 'status_in_progress'), true, 'the rejected row was attempted');
  assert.equal(result.ok, false, 'the answer must not silently report a successful journal write');
  assert.match(result.error, /journal row was not written.*journal unavailable/);
  assert.equal(text.trim().split('\n').length, 1, 'the lost row is said on one line');
  assert.match(text, /#701.*journal row was not written.*journal unavailable/);
  assert.doesNotMatch(text, /private diagnostic/);
});

// The same fake board can perform the normal start at capacity when this train already has an option.
test('[2574-82f52a] capacity does not prevent reuse of this train\'s existing option', async () => {
  const b = board({ ownOption: true });
  const { result, text } = await said(b.post);
  assert.deepEqual(b.unexpected, []);
  assert.equal(result.ok, true, result.error);
  assertStarted(b);
  assert.equal(b.items.get(CAR).Train, 'mine');
  assert.equal(b.items.get(CAR)['Car #'], 1);
  assert.equal(text, '');
  assert.deepEqual(b.optionWrites, []);
});

test('[2574-b75b05] car-report control writes metrics when this train already has an option at capacity', async () => {
  const b = board({ ownOption: true });
  const { result, text } = await said(() => report(b));
  assert.deepEqual(b.unexpected, []);
  assert.equal(result.ok, true, result.error);
  assert.equal(b.items.get(CAR).Version, '0.8.8');
  assert.equal(b.items.get(CAR).Rounds, 1);
  assert.equal(b.items.get(CAR)['Test runs'], 1);
  assert.equal(b.items.get(CAR).Train, 'mine');
  assert.equal(text, '');
});
