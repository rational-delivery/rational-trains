// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { FIELDS, FORMING, headOf, KIND_WORDS, kindRefusal, setState, signal, STATES, trainOf } from '../../train/signal.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const head = (kind, state = 'draft', version = '0.5.30') => [kind, '**Short name:** Typo Train', `**Version:** ${version}`, `**State:** ${state}`, '', '## Goal'].filter((l) => l != null).join('\n');

function standIn(body) {
  const edits = [];
  const gh = (args, input) => {
    const q = (args.find((a) => a.startsWith('query=')) ?? '').slice(6);
    if (q.includes('issue(number:')) return JSON.stringify({ data: { repository: { issue: { id: 'I_1100', number: 1100, title: 'Typo Train', state: 'OPEN', body, projectItems: { nodes: [] }, subIssues: { nodes: [] } } } } });
    if (args[0] === 'issue' && args[1] === 'view') return issueSaid(body, { number: 1100, title: 'Typo Train' });
    if (args[0] === 'issue' && args[1] === 'edit') return edits.push(input), (body = input), '';
    if (q.includes('addProjectV2ItemById')) return JSON.stringify({ data: { addProjectV2ItemById: { item: { id: 'item-1100' } } } });
    if (q.includes('fields(first: 100)')) return JSON.stringify({ data: { node: { fields: { nodes: [{ id: FIELDS['Train state'], name: 'Train state', options: STATES.map((n) => ({ id: `ts-${n}`, name: n })) }] } } } });
    if (q.includes('updateProjectV2ItemFieldValue')) return '{}';
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 100)}`);
  };
  const rows = [];
  const write = async (tables) => (rows.push(...tables.trains), { ok: true, written: { trains: 1 } });
  return { gh, write, edits, rows };
}

test('#1069: the Kind line a train may be formed with', () => {
  assert.deepEqual(KIND_WORDS, ['standard', 'ambulance', 'cart']);
  assert.deepEqual(FORMING, ['draft', 'ready']);
  for (const kind of [null, '**Kind:** standard', '**Kind:** cart', '**Kind:** ambulance', '**Kind**: Ambulance', '**Kind:** cart   ', '**Kind:** cart <!-- 🛒, a small train -->', '<!--\n**Kind:** train\n-->\n**Kind:** cart']) {
    assert.equal(kindRefusal(head(kind), 1100), null, String(kind));
  }
  const refused = {
    '**Kind:** train': '"train"',
    '**Kind:** ambulanc': '"ambulanc"',
    '**Kind:** cart (🛒, a small train of old fixes)': '"cart (🛒, a small train of old fixes)"',
    '**Kind:** 🛒 cart': '"🛒 cart"',
    '**Kind:** ambulance (🚑💉)': '"ambulance (🚑💉)"',
    '**Kind:** standard. One word (#705)': '"standard. One word (#705)"',
    '**Kind:** `cart`': '"`cart`"',
    '**Kind:** <one word>': '"<one word>"',
    '**Kind:**': 'nothing',
  };
  for (const [kind, said] of Object.entries(refused)) {
    const text = kindRefusal(head(kind), 1100);
    assert.ok(text, kind);
    assert.equal(text, `#1100's **Kind:** line says ${said}, which is not allowed: it takes standard, ambulance or cart, the word alone, or no line (a standard train). Fix the line; nothing forms on a default in its place (#1069)`, kind);
    assert.ok(!text.includes('\n'), 'one line: the CLI prints the first');
  }
  assert.match(kindRefusal(head(`**Kind:** 🚑💉 ambulance, the train that clears a red line (#661)`)), /says "🚑💉 ambulance, the train that clears a r…", which/);
  assert.match(kindRefusal(head('**Kind:** train\n**Kind:** cart')), /^its \*\*Kind:\*\* line says "train"/);
});

test('#1069: --set-state refuses at the forming and nowhere after it', async () => {
  for (const state of FORMING) {
    for (const force of [false, true]) {
      const s = standIn(head('**Kind:** ambulanc', 'draft'));
      assert.throws(() => setState(1100, state, { gh: s.gh, write: s.write, force }), /#1100's \*\*Kind:\*\* line says "ambulanc", which is not allowed: it takes standard, ambulance or cart, the word alone/, `${state}${force ? ' --force' : ''}`);
      assert.deepEqual([s.edits.length, s.rows.length], [0, 0], 'nothing written');
    }
  }
  for (const [kind, want] of [[null, 'standard'], ['**Kind:** cart', 'cart'], ['**Kind:** Ambulance', 'ambulance'], ['**Kind:** standard', 'standard']]) {
    const s = standIn(head(kind, 'draft'));
    await setState(1100, 'ready', { gh: s.gh, write: s.write }).journal;
    assert.deepEqual([s.edits.length, s.rows[0].state, s.rows[0].kind], [1, 'ready', want], String(kind));
  }
  {
    const s = standIn(['**Kind:** train', '**Short name:** Typo Train', '**Version:** 0.5.30', '', '## Goal'].join('\n'));
    assert.throws(() => setState(1100, 'draft', { gh: s.gh, write: s.write }), /says "train", which is not allowed/);
    assert.equal(s.edits.length, 0);
  }
  {
    const s = standIn(head('**Kind:** ambulance (🚑)', 'redy'));
    assert.throws(() => setState(1100, 'ready', { gh: s.gh, write: s.write }), /says "ambulance \(🚑\)", which is not allowed/);
    assert.equal(s.edits.length, 0);
  }
  for (const [from, to, force] of [['ready', 'running', false], ['running', 'arrived', false], ['arrived', 'closed', false], ['running', 'ready', true], ['arrived', 'draft', true]]) {
    const s = standIn(head('**Kind:** train', from));
    await setState(1100, to, { gh: s.gh, write: s.write, force }).journal;
    assert.deepEqual([s.edits.length, s.rows[0].state, s.rows[0].kind], [1, to, 'standard'], `${from} -> ${to}`);
  }
});

test('#1069: a tick stays lenient and still notes the word', () => {
  const issue = (n, body, fields = {}) => ({ number: n, title: '', state: 'OPEN', body, projectItems: { nodes: [] }, subIssues: { nodes: [{ number: 2000 + n, state: 'OPEN' }] }, ...fields });
  const go = "## Before the start: the owner's go\n- [x] go";
  const trains = [issue(1099, head('**Kind:** standard', 'arrived', '0.5.29')), issue(1100, `${head('**Kind:** train', 'ready')}\n\n${go}`)].map(trainOf);
  assert.equal(trains[1].kind, 'standard');
  const r = signal({ trains, gate: () => ({ go: true, text: 'GO' }) });
  assert.equal(r.outcome, "green", JSON.stringify(r.conditions));
  assert.equal(r.train, 1100);
  assert.ok(r.notes.some((n) => n === '#1100 (Typo Train 0.5.30): **Kind:** "train" is no kind the signal knows; read as a standard train'), r.notes.join('\n'));
  assert.equal(headOf(head('**Kind:** cart (🛒)')).kind, 'cart');
});

test('#1069: both templates carry a Kind line the forming takes', () => {
  for (const [file, kind] of [['.github/ISSUE_TEMPLATE/autopilot-train.md', 'standard'], ['.github/ISSUE_TEMPLATE/ambulance-train.md', 'ambulance']]) {
    const text = read(file);
    assert.equal(kindRefusal(text), null, file);
    assert.match(text, new RegExp(`^\\*\\*Kind:\\*\\* ${kind}$`, 'm'), file);
    assert.equal(headOf(text).kind, kind, file);
    assert.match(text, /guard A2/, file);
    assert.match(text, /creates `train\/<Version>` from the commit the dispatcher's start comment names/, file);
  }
});
