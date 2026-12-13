// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendItems, fileItems, findIssue, findItem, issueTitle, itemLine, newIssueBody, refusal } from '../known-issue.mjs';
import { productLabel } from '../../lib/product.mjs';

const H1 = 'a'.repeat(40);
const H2 = 'b'.repeat(40);
const rounds = [
  {
    head: H1,
    sonnet: { ran: true, gate: 'PASS' },
    findings: [{ id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P2', title: 'fixed in the car', where: 'a.js:1', verdict: 'real', note: 'fixed in 1234567' }],
    known: [{ id: 'SK1', model: 'Sonnet', kind: 'known', severity: 'P3', title: 'the caption wraps', where: 'b.js:7', verdict: 'real', note: 'read b.js:7' }],
  },
  { head: 'c'.repeat(40), sonnet: { ran: true, gate: 'PASS' }, findings: [], known: [] },
  {
    head: H2,
    sonnet: { ran: true, gate: 'PASS' },
    findings: [{ id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P2', title: 'a round-3 P2', where: 'c.js:3', verdict: 'real', p2Kind: 'other', note: 'read c.js:3' }],
    known: [{ id: 'SK1', model: 'Sonnet', kind: 'known', severity: 'P3', title: 'a hallucinated helper', where: '(no place named)', verdict: 'false', note: 'no such helper' }],
  },
];
const store = { R1G1: { verdict: 'real', note: 'checked', title: 'late gemini', where: 'd.js:4', head: H1, severity: 'P3' } };

test('an id finds its round: R1 in front for round 1, bare for the last', () => {
  assert.equal(findItem('SK1', { rounds, store }).title, 'a hallucinated helper');
  assert.equal(findItem('R1SK1', { rounds, store }).title, 'the caption wraps');
  assert.equal(findItem('R1SK1', { rounds, store }).round, 1);
  assert.equal(findItem('S1', { rounds, store }).head, H2);
  assert.deepEqual([findItem('R1G1', { rounds, store }).model, findItem('R1G1', { rounds, store }).where], ['Gemini', 'd.js:4']);
  assert.equal(findItem('S9', { rounds, store }), null);
});

test('only a verified real item may be filed', () => {
  assert.equal(refusal('R1SK1', findItem('R1SK1', { rounds, store })), null);
  assert.match(refusal('SK1', findItem('SK1', { rounds, store })), /verdict is "false", not "real"/);
  assert.match(refusal('S9', null), /no such item/);
  assert.match(refusal('GK1', { verdict: 'pending' }), /--verdict GK1=real/);
  const kept = (severity, round) => ({ kind: 'kept', severity, round, verdict: 'real', p2Kind: 'other' });
  assert.match(refusal('S1', kept('P1', 3)), /a P1 is fixed/);
  assert.match(refusal('S1', kept('?', 2)), /no severity/);
  assert.match(refusal('S1', kept('P2', 1)), /a P2 in round 1 is fixed/);
  assert.match(refusal('R1G1', kept('P2', null)), /late review/);
  assert.equal(refusal('S1', kept('P2', 3)), null, "round 3's P2 is a known issue");
  assert.equal(refusal('SK1', { kind: 'known', severity: 'P3', round: 1, verdict: 'real' }), null);
  assert.equal(refusal('S1', findItem('S1', { rounds, store })), null, 'the fixture: a real round-3 P2');
});

test('filing twice files once', () => {
  const line = itemLine(625, findItem('R1SK1', { rounds, store }));
  assert.match(line, /^- \[ \] \*\*PR #625 · Sonnet SK1 at aaaaaaaaaaaa\*\* · round 1 \/ 3 · a "Known issues" line · ` b\.js:7 `: ` the caption wraps ` · verified: ` read b\.js:7 `$/);
  const first = appendItems(newIssueBody(616), [line]);
  assert.equal(first.added.length, 1);
  const ticked = first.body.replace('- [ ]', '- [x]');
  assert.equal(appendItems(ticked, [line]).added.length, 0);
  assert.equal(issueTitle(616), 'Known issues from train #616 (P3)');
});

test('the first filing creates the issue, the next appends, a refusal files nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'known-issue-'));
  try {
    fs.writeFileSync(path.join(dir, 'rounds-625.json'), JSON.stringify(rounds));
    fs.writeFileSync(path.join(dir, 'verdicts-625.json'), JSON.stringify(store));
    const calls = [];
    let issues = [];
    const gh = (args, input) => {
      calls.push([args, input]);
      if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify(issues);
      if (args[0] === 'issue' && args[1] === 'view') return JSON.stringify({ milestone: { title: 'Phase 5' } });
      if (args[0] === 'issue' && args[1] === 'create') {
        issues = [{ number: 700, title: args[args.indexOf('--title') + 1], body: input }];
        return 'https://github.com/example-owner/example-repo/issues/700\n';
      }
      if (args[0] === 'issue' && args[1] === 'edit') {
        issues[0].body = input;
        return '';
      }
      throw new Error('the board is not reachable in a test');
    };
    assert.throws(() => fileItems({ train: 616, pr: 625, ids: ['R1SK1', 'SK1'], gh, dir }), /nothing filed:[\s\S]*SK1: its verdict is "false"/);
    assert.equal(calls.length, 0, 'a refusal touches nothing');
    const dry = fileItems({ train: 616, pr: 625, ids: ['R1SK1'], dryRun: true, gh, dir });
    assert.deepEqual([dry.dryRun, dry.issue, dry.added.length, calls.length], [true, null, 1, 0], 'a dry run touches nothing');

    const made = fileItems({ train: 616, pr: 625, ids: ['R1SK1'], gh, dir });
    assert.deepEqual([made.issue, made.created], [700, true]);
    const create = calls.find(([a]) => a[1] === 'create')[0];
    assert.deepEqual([create[create.indexOf('--label') + 1], create[create.indexOf('--milestone') + 1]], ['P3', 'Phase 5']);
    assert.match(issues[0].body, /<!-- known-issues train=616 -->[\s\S]*Sonnet SK1 at aaaaaaaaaaaa/);

    const next = fileItems({ train: 616, pr: 625, ids: ['R1SK1', 'S1', 'R1G1'], gh, dir });
    assert.deepEqual([next.issue, next.added.length], [700, 2]);
    assert.equal(calls.filter(([a]) => a[1] === 'create').length, 1);
    assert.match(issues[0].body, /PR #625 · Sonnet S1 at bbbbbbbbbbbb\*\* · round 3 \/ 3 · a kept P2 finding · ` c\.js:3 `: ` a round-3 P2 `/);
    const edits = calls.filter(([a]) => a[1] === 'edit').length;
    const again = fileItems({ train: 616, pr: 625, ids: ['S1', 'R1G1'], gh, dir });
    assert.deepEqual([again.issue, again.added.length], [700, 0]);
    assert.equal(calls.filter(([a]) => a[1] === 'edit').length, edits, 'nothing new: the issue is not edited');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#122 with RT_SYSTEM_REPO set, a system item goes to the system's one list, references in full; unset, nothing leaves", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'known-issue-'));
  const known = (id, where) => ({ id, model: 'Sonnet', kind: 'known', severity: 'P3', title: 'it reads twice', where, verdict: 'real', note: 'read there' });
  try {
    fs.writeFileSync(path.join(dir, 'rounds-625.json'), JSON.stringify([{ head: H1, sonnet: { ran: true, gate: 'PASS' }, findings: [], known: [known('SK1', 'rational-trains/train/gate.sh:12'), known('SK2', 'apps/web/src/a.jsx:3')] }]));
    const files = ['rational-trains/train/gate.sh', 'apps/web/src/a.jsx', 'rational-trains.copy'];
    const lists = { 'example-owner/example-repo': [], 'example-owner/rt-system': [] };
    const created = [];
    const gh = (args, input) => {
      const repo = args.includes('--repo') ? args[args.indexOf('--repo') + 1] : 'example-owner/example-repo';
      if (args[1] === 'list') return JSON.stringify(lists[repo]);
      if (args[1] === 'view') return JSON.stringify({ milestone: null });
      if (args[1] === 'create') {
        lists[repo].push({ number: 800 + created.length, title: args[args.indexOf('--title') + 1], body: input });
        created.push([repo, args.filter((_, i) => args[i - 1] === '--label')]);
        return `https://github.com/${repo}/issues/${799 + created.length}\n`;
      }
      if (args[1] === 'edit') return (lists[repo].find((i) => i.number === Number(args[2])).body = input), '';
      throw new Error('the board is not reachable in a test');
    };
    const unset = fileItems({ train: 616, pr: 625, ids: ['SK1', 'SK2'], gh, dir, files, systemRepo: null, dryRun: true });
    assert.deepEqual([unset.added.length, unset.system], [2, null]);

    const r = fileItems({ train: 616, pr: 625, ids: ['SK1', 'SK2'], gh, dir, files, systemRepo: 'example-owner/rt-system' });
    assert.deepEqual(created, [['example-owner/rt-system', ['P3', 'rational-trains']], ['example-owner/example-repo', ['P3', productLabel()]]]);
    const [sys] = lists['example-owner/rt-system'];
    assert.equal(sys.title, 'Known issues reported from example-owner/example-repo');
    assert.match(sys.body, /^- \[ \] \*\*PR example-owner\/example-repo#625 · Sonnet SK1 at a{12}\*\*/m);
    assert.doesNotMatch(sys.body, /SK2/);
    assert.doesNotMatch(lists['example-owner/example-repo'][0].body, /SK1/);
    assert.deepEqual([r.system.issue, r.issue], [800, 801]);
    const again = fileItems({ train: 616, pr: 625, ids: ['SK1'], gh, dir, files, systemRepo: 'example-owner/rt-system' });
    assert.deepEqual([again.system.issue, again.system.added.length, created.length], [800, 0, 2], 'filed once, in the open list');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the train's issue is found by its own number, its marker preferred", () => {
  const other = { number: 534, title: 'Known issues from train #520 (P3)', body: '<!-- known-issues train=520 -->' };
  const longer = { number: 640, title: 'Known issues from train #6160 (P3)', body: '<!-- known-issues train=6160 -->' };
  const byHand = { number: 641, title: 'Known issues from train #616 (P3)', body: 'opened by hand' };
  const marked = { number: 642, title: 'Known issues from train #616 (P3)', body: '<!-- known-issues train=616 -->\n## Items' };
  const listing = (list) => (args) => {
    assert.deepEqual(args.slice(0, 2), ['issue', 'list']);
    return JSON.stringify(list);
  };
  assert.equal(findIssue(616, { gh: listing([other, longer, byHand, marked]) }).number, 642);
  assert.equal(findIssue(616, { gh: listing([other, longer, byHand]) }).number, 641);
  assert.equal(findIssue(616, { gh: listing([other, longer]) }), null);
});

test('model text is code in the issue, and an item is keyed by what it is', () => {
  const evil = { model: 'Sonnet', id: 'SK1', bare: 'SK1', round: 1, head: H1, kind: 'known', severity: 'P3', title: 'see [x](https://evil.example) @team fixes #1 ![i](https://evil.example/p.png)', where: 'a.js:1', note: 'closes #2' };
  const line = itemLine(625, evil);
  const outside = line.replace(/(`+) [\s\S]*? \1/g, '');
  assert.doesNotMatch(outside, /\[x\]|@team|fixes #1|closes #2|!\[i\]/);
  const asLast = findItem('SK1', { rounds: rounds.slice(0, 1), store });
  const asEarlier = findItem('R1SK1', { rounds, store });
  const first = appendItems(newIssueBody(616), [itemLine(625, asLast)]);
  assert.equal(appendItems(first.body, [itemLine(625, asEarlier)]).added.length, 0);
  const quoting = itemLine(625, { ...evil, id: 'SK2', bare: 'SK2', title: `**PR #625 · Sonnet SK1 at ${H2.slice(0, 12)}**` });
  const withQuote = appendItems(newIssueBody(616), [quoting]).body;
  assert.equal(appendItems(withQuote, [itemLine(625, { ...asLast, head: H2 })]).added.length, 1);
});

test("a refusal's hint names the item by its round", () => {
  const pending = [{ ...rounds[0], known: [{ ...rounds[0].known[0], verdict: 'pending' }] }];
  assert.match(refusal('SK1', findItem('SK1', { rounds: pending, store })), /--verdict R1SK1=real/);
  assert.match(refusal('R1SK1', findItem('R1SK1', { rounds: pending, store })), /--verdict R1SK1=real/);
});

test('a late Gemini finding keeps its severity when filed', () => {
  const late = { R1G2: { verdict: 'real', note: 'checked', title: 'late P2', where: 'e.js:5', head: H1, severity: 'P2' } };
  assert.match(itemLine(625, findItem('R1G2', { rounds, store: late })), /a kept P2 finding/);
});

test('a filed item names its ladder round, not its slot', () => {
  const withFailed = [{ head: 'f'.repeat(40), sonnet: { ran: true, gate: 'FAIL (read none of the 4 changed files)' }, findings: [], known: [] }, ...rounds];
  const item = findItem('R4SK1', { rounds: withFailed, store });
  assert.deepEqual([item.slot, item.round], [4, 3]);
  assert.match(itemLine(625, item), /· round 3 \/ 3 ·/);
  assert.match(refusal('R4SK1', item), /--verdict R4SK1=real/);
});
