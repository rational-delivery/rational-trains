// @ts-check
// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { addToBoard, commentBody, FIELDS, hiddenNote, readAll, sawLine, SEARCH_SIZE, setState, signal, STATES, summaryOf, tick, TITLE_WORD, trainOf, withState } from '../../train/signal.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';
import { carsAsked, carsSaid, issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
/** @param {string} file */
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const GO = "## Before the start: the owner's go\n\n- [x] **Authority** as below.\n- [x] **The cars:** linked.";
/**
 * A vehicle's body, with the head lines the templates write.
 * @param {{ kind?: string, name: string, version: string, state: string }} o
 */
const body = ({ kind, name, version, state }) => [kind && `**Kind:** ${kind}`, `**Short name:** ${name}`, `**Version:** ${version}`, `**State:** ${state}`, '', GO].filter(Boolean).join('\n');

/**
 * An issue as GitHub returns it; `board`: 'set', 'unset' (on the board, the field never set) or 'off'.
 * @param {number} number
 * @param {string} title
 * @param {string} text
 * @param {{ board?: 'set' | 'unset' | 'off', state?: string, cars?: number[] }} [o]
 */
const issue = (number, title, text, { board = 'set', state = 'OPEN', cars = [number + 1] } = {}) => {
  const word = text.match(/\*\*State:\*\* (\w+)/)?.[1];
  const version = text.match(/\*\*Version:\*\* ([\d.]+\d)/)?.[1];
  const values = board === 'set' ? [{ name: word, field: { id: FIELDS['Train state'], name: 'Train state' } }, { text: version, field: { id: FIELDS.Version, name: 'Version' } }] : [];
  return {
    id: `I_${number}`,
    number,
    title,
    state,
    body: text,
    projectItems: { nodes: board === 'off' ? [] : [{ id: `item-${number}`, project: { number: 2 }, fieldValues: { nodes: values } }] },
    subIssues: { nodes: cars.map((n) => ({ number: n, state: 'OPEN' })) },
  };
};

const T940 = issue(940, 'Autopilot train: 🛒 One Journal 0.5.18', body({ kind: 'cart', name: 'One Journal', version: '0.5.18', state: 'arrived' }), { state: 'CLOSED' });
const T970 = issue(970, 'Autopilot train (draft): Ambulance #1, the uncoupled cars', body({ name: 'Uncoupled Cars', version: '0.5.19', state: 'ready' }));
/** @param {string} title @param {'set' | 'unset' | 'off'} [board] */
const T1043 = (title = 'Autopilot cart: 🛒 Polish Rails 0.5.18.1 (#1036–#1041: polish stops waiting for a vehicle)', board = 'unset') => issue(1043, title, body({ kind: 'cart', name: 'Polish Rails', version: '0.5.18.1', state: 'ready' }), { board });
const NOT_A_VEHICLE = issue(408, 'Autopilot: an ⓘ on every card', 'What it shows, how it is worked out.', { board: 'off' });

/**
 * A stand-in GitHub for readAll (#2216, #2311): searches answer by title as `in:title` does, their words in `asked()`.
 * @param {any[]} issues
 * @param {{ issueCount?: number }} [o]
 */
function world(issues, { issueCount } = {}) {
  /** @type {string[]} */
  const urls = [];
  /** @param {any} i */
  const keyed = (i) => i.projectItems.nodes.some((/** @type {any} */ n) => n.fieldValues.nodes.some((/** @type {any} */ v) => v.field.name === 'Train state'));
  /** @param {any} i */
  const titled = (i) => i.title.toLowerCase().includes(TITLE_WORD.toLowerCase());
  const rest = restTrains({ board: issues.filter(keyed), items: issues.filter((i) => i.projectItems.nodes.length), open: issues.filter((i) => i.state === 'OPEN' && titled(i)), closed: issues.filter((i) => i.state === 'CLOSED' && titled(i)), issues, count: { open: issueCount }, asked: urls });
  /** @type {string[]} */
  const searches = [];
  /** @param {string[]} args */
  const gh = (args) => {
    const q = /search\(query: ("(?:[^"\\]|\\.)*")/.exec(String(args.find((a) => a.startsWith('query=')) ?? ''))?.[1];
    if (q) searches.push(JSON.parse(q));
    const answer = rest(args);
    if (answer != null) return answer;
    if (carsAsked(String(args.find((a) => a.startsWith('query=')) ?? ''))) return carsSaid([]);
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 120)}`);
  };
  const asked = () => searches;
  return { gh, asked };
}

const readers = { comments: () => [], tails: () => [], issues: () => ({}), gate: () => ({ go: true, text: 'GO' }) };

test('#1071: a ready cart titled "Autopilot cart" is a candidate, and the lowest version is chosen', () => {
  const w = world([T940, T970, T1043(), NOT_A_VEHICLE]);
  const { trains } = readAll({ gh: w.gh });
  assert.deepEqual(w.asked(), [`repo:example-owner/example-repo is:issue is:open in:title "${TITLE_WORD}"`, `repo:example-owner/example-repo is:issue is:closed in:title "${TITLE_WORD}" sort:updated-desc`]);
  assert.deepEqual(trains.map((t) => [t.number, t.state, t.foundBy]).sort((a, b) => Number(a[0]) - Number(b[0])), [[940, 'arrived', 'board'], [970, 'ready', 'board'], [1043, 'ready', 'title']]);

  const green = signal({ trains, ...readers });
  assert.equal(green.outcome, 'green', green.line);
  assert.equal(green.train, 1043, 'the cart, 0.5.18.1, before #970, 0.5.19');
  assert.equal(green.saw, 'ready, lowest version first: #1043 (Polish Rails 0.5.18.1) [by its title alone], #970 (Uncoupled Cars 0.5.19); the signal is for #1043');

  const running = issue(1000, 'Autopilot train: Running', body({ name: 'Running', version: '0.5.17', state: 'running' }));
  const red = signal({ trains: readAll({ gh: world([T940, T970, T1043(), running]).gh }).trains, ...readers });
  assert.equal(red.outcome, 'red');
  assert.equal(red.train, 1043);
  assert.match(red.line, /^#1043 🔴 red: 1\. #1000 \(Running 0\.5\.17\) is running/);
});

test('#1071: a cart titled "Autopilot train" reads the same, and the key finds a vehicle with no note', () => {
  for (const title of ['Autopilot train: 🛒 Polish Rails 0.5.18.1', 'Autopilot cart: 🛒 Polish Rails 0.5.18.1', 'Autopilot session 2026-10-15: Polish Rails']) {
    const r = signal({ trains: readAll({ gh: world([T940, T970, T1043(title)]).gh }).trains, ...readers });
    assert.equal(r.train, 1043, title);
    assert.ok(r.notes.some((n) => n.startsWith('!! #1043 (Polish Rails 0.5.18.1) is ready')), title);
  }
  const keyed = readAll({ gh: world([T940, T970, T1043('Autopilot cart: 🛒 Polish Rails 0.5.18.1', 'set')]).gh }).trains;
  assert.equal(keyed.find((t) => t.number === 1043)?.foundBy, 'board');
  const r = signal({ trains: keyed, ...readers });
  assert.equal(r.train, 1043);
  assert.deepEqual(r.notes.filter((n) => n.startsWith('!!')), []);
  assert.equal(r.saw, 'ready, lowest version first: #1043 (Polish Rails 0.5.18.1), #970 (Uncoupled Cars 0.5.19); the signal is for #1043');
  const untitled = readAll({ gh: world([T940, T970, T1043('Polish Rails', 'set')]).gh }).trains;
  assert.deepEqual(untitled.map((t) => t.number).sort(), [1043, 940, 970]);
});

test('#1071: a ready vehicle missing from the board is said loudly, by name', () => {
  for (const [board, why] of /** @type {const} */ ([['unset', 'its board "Train state" is unset'], ['off', 'it is not on the board']])) {
    const r = signal({ trains: readAll({ gh: world([T940, T970, T1043(undefined, board)]).gh }).trains, ...readers });
    const loud = r.notes.filter((n) => n.startsWith('!!'));
    assert.deepEqual(loud, [`!! #1043 (Polish Rails 0.5.18.1) is ready, and the board's "Train state", the key the dispatcher finds a vehicle by, did not find it: ${why}. Only its title, "Autopilot cart: 🛒 Polish Rails 0.5.18.1 (#1036–#1041: polis…", did, and a title that does not start with "Autopilot" would have hidden it. Set the key: \`signal.mjs --set-state 1043 ready\` (#1071)`], board);
  }
  const t = { ...trainOf(T1043(`Autopilot cart: ${'🛒'.repeat(80)}`, 'off')), foundBy: 'title' };
  assert.ok(hiddenNote(t).includes(`"Autopilot cart: ${'🛒'.repeat(43)}…"`));
  const draft = issue(1066, 'Autopilot train (draft): One Reviewer Shape', body({ name: 'One Reviewer Shape', version: '0.5.21', state: 'draft' }), { board: 'off' });
  const r = signal({ trains: readAll({ gh: world([T940, T970, draft]).gh }).trains, ...readers });
  assert.equal(r.train, 970);
  assert.deepEqual(r.notes.filter((n) => n.startsWith('!!')), []);
});

test('#1071: two ready vehicles in version order, and every tick says what it saw', () => {
  const T09 = issue(1109, 'Autopilot train: Nine', body({ name: 'Nine', version: '0.5.9', state: 'ready' }));
  const T10 = issue(1010, 'Autopilot train: Ten', body({ name: 'Ten', version: '0.5.10', state: 'ready' }));
  const T08 = issue(1008, 'Autopilot train: Eight', body({ name: 'Eight', version: '0.5.8', state: 'arrived' }), { state: 'CLOSED' });
  const r = signal({ trains: readAll({ gh: world([T10, T08, T09]).gh }).trains, ...readers });
  assert.equal(r.train, 1109);
  assert.equal(r.saw, 'ready, lowest version first: #1109 (Nine 0.5.9), #1010 (Ten 0.5.10); the signal is for #1109');

  const amb = issue(1200, 'Autopilot train: 🚑💉 Ambulance #9', body({ kind: 'ambulance', name: 'Ambulance #9', version: '0.5.11', state: 'ready' }));
  const passed = signal({ trains: readAll({ gh: world([T10, T08, T09, amb]).gh }).trains, ...readers, issues: () => ({}), tails: () => [{ number: 1, open: true, body: '**Blocks:** next train' }] });
  assert.equal(passed.outcome, 'ambulance', passed.line);
  assert.equal(passed.saw, 'ready, lowest version first: #1109 (Nine 0.5.9), #1010 (Ten 0.5.10), #1200 (Ambulance #9 0.5.11); the signal is for #1200, an Ambulance past #1109');

  const idle = signal({ trains: readAll({ gh: world([T08]).gh }).trains, ...readers });
  assert.equal(idle.outcome, 'idle');
  assert.equal(idle.saw, 'ready: none');
  assert.equal(sawLine([], null), 'ready: none');

  assert.equal(summaryOf({ ...r, warnings: [] }).saw, r.saw);
  const comment = commentBody(r, { trains: readAll({ gh: world([T10, T08, T09]).gh }).trains, now: new Date('2026-10-16T00:00:00Z') });
  assert.ok(comment.includes(`\nSeen: ${r.saw}.\n`), comment);
});

test('#1071: a tick names what it saw, the vehicle the key missed, and a search cut short', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-1071-'));
  try {
    const r = tick({ gh: world([T940, T970, T1043()]).gh, gate: () => ({ go: true, text: 'GO' }), dir, now: new Date('2026-10-16T00:00:00Z') });
    assert.equal(r.outcome, 'green', r.line);
    assert.equal(r.train, 1043);
    assert.match(r.saw, /^ready, lowest version first: #1043 \(Polish Rails 0\.5\.18\.1\) \[by its title alone\], #970/);
    assert.ok(r.warnings.some((w) => w.startsWith('!! #1043 (Polish Rails 0.5.18.1) is ready, and the board')), r.warnings.join('\n'));
    // #2216: the pages read every result, so a search cut short is unreadable, never a train past it.
    assert.throws(() => tick({ gh: world([T940, T970, T1043()], { issueCount: SEARCH_SIZE + 7 }).gh, gate: () => ({ go: true, text: 'GO' }), dir, now: new Date('2026-10-16T00:00:00Z') }), new RegExp(`read only in part \\(2 of ${SEARCH_SIZE + 7}\\)`));
    const quiet = tick({ gh: world([T940, T970, T1043('Autopilot cart: Polish Rails', 'set')]).gh, gate: () => ({ go: true, text: 'GO' }), dir, now: new Date('2026-10-16T00:00:00Z') });
    assert.deepEqual(quiet.warnings.filter((w) => w.startsWith('!!')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A stand-in GitHub for setState: one issue, its calls kept in order; `failAdd` makes the board refuse it.
 * @param {any} it
 * @param {{ failAdd?: boolean }} [o]
 */
function standIn(it, { failAdd = false } = {}) {
  /** @type {string[]} */
  const calls = [];
  let text = it.body;
  /** @param {string[]} args @param {string} [input] */
  const gh = (args, input) => {
    const q = String(args.find((a) => a.startsWith('query=')) ?? '').slice(6);
    if (q.includes('issue(number:')) return JSON.stringify({ data: { repository: { issue: { ...it, body: text } } } });
    if (args[0] === 'issue' && args[1] === 'view') return issueSaid(text, it);
    if (args[0] === 'issue' && args[1] === 'edit') return calls.push('edit'), (text = String(input)), '';
    if (q.includes('addProjectV2ItemById')) {
      calls.push(`add ${q.match(/contentId: "([^"]+)"/)?.[1]}`);
      if (failAdd) throw new Error('GraphQL is rate-limited');
      return JSON.stringify({ data: { addProjectV2ItemById: { item: { id: 'item-new' } } } });
    }
    if (q.includes('fields(first: 100)')) return JSON.stringify({ data: { node: { fields: { nodes: [{ id: FIELDS['Train state'], name: 'Train state', options: STATES.map((n) => ({ id: `ts-${n}`, name: n })) }] } } } });
    if (q.includes('updateProjectV2ItemFieldValue')) return calls.push(`set ${q.match(/itemId: "([^"]+)"/)?.[1]} ${q.match(/singleSelectOptionId: "([^"]+)"/)?.[1]}`), '{}';
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 120)}`);
  };
  return { gh, calls, text: () => text };
}

const noJournal = async () => ({ ok: true });

test('#1071: --set-state sets the line and the key for an issue discovery never found', async () => {
  const draft = (/** @type {'set' | 'unset' | 'off'} */ board) => issue(1043, 'Polish Rails', body({ kind: 'cart', name: 'Polish Rails', version: '0.5.18.1', state: 'draft' }), { board });

  const off = standIn(draft('off'));
  const r = setState(1043, 'ready', { gh: off.gh, write: noJournal });
  await r.journal;
  assert.deepEqual(off.calls, ['edit', 'add I_1043', 'set item-new ts-ready']);
  assert.equal(r.board, 'put on the board');
  assert.match(off.text(), /^\*\*State:\*\* ready$/m);

  const unset = standIn(draft('unset'));
  const u = setState(1043, 'ready', { gh: unset.gh, write: noJournal });
  assert.deepEqual(unset.calls, ['edit', 'set item-1043 ts-ready']);
  assert.equal(u.board, 'the board');

  const same = standIn(issue(1043, 'x', body({ kind: 'cart', name: 'Polish Rails', version: '0.5.18.1', state: 'ready' })));
  setState(1043, 'ready', { gh: same.gh, write: noJournal });
  assert.deepEqual(same.calls, []);

  const refused = standIn(draft('off'), { failAdd: true });
  /** @type {any} */
  let thrown = null;
  try {
    setState(1043, 'ready', { gh: refused.gh, write: noJournal });
  } catch (error) {
    thrown = error;
  }
  assert.match(String(thrown?.message), /rate-limited/);
  assert.ok(thrown.journal instanceof Promise);
  assert.deepEqual(refused.calls, ['edit', 'add I_1043']);

  assert.throws(() => addToBoard({ number: 7 }, { gh: () => '{}' }), /#7 is not on the board, and its node id was not read to put it there/);
  assert.throws(() => addToBoard({ id: 'I_7', number: 7 }, { gh: () => '{}' }), /#7 was not put on the board/);
});

test('#1109: a quoted State example is no vehicle and no state', () => {
  const quoted = ['A reproduction of a dispatcher fault.', '', '```markdown', '**State:** running', '```', '', '    **State:** running', '', '- ```', '  **State:** running', '  ```'].join('\n');
  for (const state of ['OPEN', 'CLOSED']) {
    const report = issue(1110, 'Autopilot: dispatcher reproduction', quoted, { board: 'off', state });
    const { trains } = readAll({ gh: world([T940, T970, report]).gh });
    assert.deepEqual(trains.map((t) => t.number).sort(), [940, 970], `${state}: the report is no vehicle`);
    const r = signal({ trains, ...readers });
    assert.equal(r.outcome, 'green', r.line);
    assert.equal(r.train, 970);
  }
  const own = ['**Short name:** Polish Rails', '**Version:** 0.5.18.1', '', 'How a running train reads:', '```', '**State:** running', '```', '', '**State:** ready', '', GO].join('\n');
  const cart = issue(1043, 'Autopilot cart: 🛒 Polish Rails 0.5.18.1', own, { board: 'off' });
  const t = readAll({ gh: world([T940, T970, cart]).gh }).trains.find((x) => x.number === 1043);
  assert.deepEqual([t?.state, t?.stateWord, t?.foundBy], ['ready', 'ready', 'title']);
  assert.equal(trainOf(cart).state, 'ready');
  const moved = withState(own, 'running');
  assert.match(moved, /```\n\*\*State:\*\* running\n```\n\n\*\*State:\*\* running\n/, 'the own line moved, the example kept');
  const report = `**Version:** 0.5.30\n${quoted}`;
  assert.equal(withState(report, 'draft'), `**Version:** 0.5.30\n**State:** draft\n${quoted}`);
  const fencedVersion = '```\n**Version:** 0.1.0\n```\n\n**Version:** 0.5.30';
  assert.equal(withState(fencedVersion, 'draft'), `${fencedVersion}\n**State:** draft`);
});

test('#1071: the pages and both templates say what makes a vehicle visible', () => {
  const dispatcher = read('docs/designs/train-dispatcher.md');
  for (const word of ['### What makes an issue a vehicle (#1071)', '`has:train-state`', '`TITLE_WORD`', '`hiddenNote`', '`sawLine`', '[by its title alone]', '`addToBoard`']) assert.ok(dispatcher.includes(word), `train-dispatcher.md: ${word}`);
  for (const [file, title] of [['.github/ISSUE_TEMPLATE/autopilot-train.md', 'title: "Autopilot train: <short name> <version> (<cars>)"'], ['.github/ISSUE_TEMPLATE/ambulance-train.md', 'title: "Autopilot train: 🚑💉 Ambulance #<n> 0.5.<x> (<cars>)"']]) {
    const text = read(file);
    assert.ok(text.includes(title), `${file}: its title`);
    assert.ok(text.includes('**What makes this issue a vehicle the dispatcher can see**: its board "Train state"'), `${file}: the convention`);
    assert.ok(text.includes('`signal.mjs --set-state <this issue> draft`'), `${file}: the forming sets the key`);
  }
});
