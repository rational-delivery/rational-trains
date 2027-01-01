// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { asJson } from '../../quality/migration-ledger.mjs';
import { FIELD_IDS } from '../../lib/board-names.mjs';
import { trainBoard } from '../../quality/train-board.mjs';
import { ambulanceAfterAmbulance, blocksNextTrain, commentBody, dependsOn, EXIT, FIELDS, goBoxes, headOf, idleNotice, isRetrospective, MARK, nextSaved, POST_BUDGET_MS, pendingMigrations, postUnposted, readLedger, run, runGate, sameComment, setState, signal, stateFile, summaryOf, tick, trainOf, unposted, withState } from '../../train/signal.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';
import { COMMENTED, accountSaid, carsAsked, carsSaid, commentsSaid, issueGh } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const GATE = path.join(systemRoot(), 'train/gate.sh');

const board = (values) => Object.entries(values).map(([key, value]) => (key === 'Version' ? { text: value, field: { id: FIELDS[key], name: key } } : { name: value, field: { id: FIELDS[key], name: key } }));
const issue = (number, body, { title = '', state = 'OPEN', fields = {}, cars = [] } = {}) => ({
  number,
  title,
  state,
  body,
  projectItems: { nodes: [{ id: `item-${number}`, project: { number: 2 }, fieldValues: { nodes: board(fields) } }] },
  subIssues: { nodes: cars.map((c) => (typeof c === 'number' ? { number: c, state: 'OPEN' } : c)) },
});

const BODY_707 = ['**Baseline** (2026-10-09; re-read at the start, unchanged): `origin/main` = `99f6f893`, **v0.5.1.0**.', '', '**Short name:** Train Ops', '**Version:** 0.5.2. The train branch is `train/0.5.2`, released once as `0.5.2.0`.', "**Manual:** after the release, Owner installs the dispatcher's cron (`rational-trains/train/dispatch.sh --install`, in manual mode).", '**State:** running', '', '## Goal'].join('\n');
const TABLE_708 = [
  '| # | car | depends on | touches (checked at the start) | lane | status |',
  '|---|---|---|---|---|---|',
  '| 1 | #458: PropertyContext: an older load answering last overwrites a newer one | — | `context/PropertyContext.js`, its tests | A | ⏳ |',
  '| 2 | #457: years held: an anniversary counts as a full year, app-wide | — | `src/metrics` (one `yearsBetween`) | B | ⏳ |',
  '| 3 | #443: name what a figure left out for want of a rate | #457 if both touch `src/metrics` | the Ratio Radar | A, after #458 | ⏳ |',
  "| 4 | #715: Train Guard marks a train that needs the owner's hand (`· 🫵⛏️ ·`) | — | `rational-trains/quality/project-fields.mjs` | B, after #457 | ⏳ |",
  '| 4 | #713: Human equivalent (h): a train\'s release PR counts its cars again | — | `rational-trains/quality/human.mjs` | B, after #457 | ⏳ |',
].join('\n');
const GO_708 = ["## Before the start: the owner's go", '', '- [x] **Authority** as below.', '- [x] **Resources this train creates:** none.', '- [x] **Lanes: 2.**', '- [x] **The cars:** #458, #457, #443, and **#715**, added by the owner on 2026-10-09 with the go unchanged.', '- [x] **The short name:** Cart.'].join('\n');
const BODY_708 = ['> [!IMPORTANT]', '> **FORMED AND READY (2026-10-09). Owner\'s go: "го на 708".**', '', '**Kind:** cart (🛒)', '**Short name:** Cart', '**Version:** 0.5.3. The train branch is `train/0.5.3`, released once as `0.5.3.0`.', '**State:** ready', '**Manual:** none', '', GO_708, '', '## Authority (the owner, 2026-10-09)', '', '- **Full rights to `/ship`**', '', '## The train, in order', '', TABLE_708].join('\n');
const GO = (...ticks) => ["## Before the start: the owner's go", ...(ticks.length ? ticks : [true, true]).map((t, i) => `- [${t ? 'x' : ' '}] **Box ${i + 1}**`)].join('\n');
const BODY_702 = ['> **It starts on the dispatcher\'s green signal** once the trains before it have arrived.', '', '**State:** draft', '**Short name:** Ambulance #1', '**Kind:** ambulance (🚑💉)', '**Version:** 0.5.8', '**Manual:** decided at step 0, from Owner\'s decisions.'].join('\n');
const train = (n, { state, version, kind = '', name = `T${n}`, extra = '', go = GO() }) => [kind && `**Kind:** ${kind}`, `**Short name:** ${name}`, version && `**Version:** ${version}`, state && `**State:** ${state}`, '', go, '', extra].filter(Boolean).join('\n');

function world({ s707 = 'running', status707 = 'Done', closed707 = false, ready708 = 'ready', extra = [] } = {}) {
  return [
    issue(504, '**Short name:** Watchlist (the owner, 2026-10-09).\n**Version:** 0.5.1. This is the first train under #605\'s scheme.', { state: 'CLOSED', fields: { 'Train state': 'closed', Status: 'Done', Version: '0.5.1' } }),
    issue(616, '**Short name:** New Release Process. This is the group label on Train Guard (#605).', { state: 'CLOSED', fields: { 'Train state': 'closed', Status: 'Done', Version: '0.5.0' } }),
    issue(707, BODY_707.replace('**State:** running', `**State:** ${s707}`), { state: closed707 ? 'CLOSED' : 'OPEN', fields: { 'Train state': s707, Status: status707, Version: '0.5.2' }, cars: [704, 705, 706] }),
    issue(708, BODY_708.replace('**State:** ready', `**State:** ${ready708}`), { fields: { 'Train state': ready708, Status: 'Todo', Version: '0.5.3' }, cars: [458, 457, 443, 715, 713] }),
    issue(698, train(698, { state: 'ready', version: '0.5.4. The train branch is `train/0.5.4`.', name: 'Quality Guard' }), { fields: { 'Train state': 'ready', Version: '0.5.4' }, cars: [668, 686, 667] }),
    issue(699, train(699, { state: 'draft', version: '0.5.5', name: 'Atlas' }), { fields: { 'Train state': 'draft' } }),
    issue(702, BODY_702, { fields: { 'Train state': 'draft' } }),
    ...extra,
  ].map(trainOf);
}
const RETRO = '## Retrospective: train #707 (Train Ops, 0.5.2.0)\n\n### Went well\n- …';
const readers = (over = {}) => ({ comments: (n) => (n === 707 ? ['A car landed.', RETRO] : []), tails: () => [], issues: () => ({}), gate: () => ({ go: true, text: 'GO' }), ...over });
const failing = (r) => r.conditions.filter((c) => !c.ok).map((c) => c.id);

test('the head lines: State, Kind and Version, as the train issues write them', () => {
  assert.deepEqual(headOf(BODY_707), { state: 'running', stateWord: 'running', kind: 'standard', kindWord: null, version: '0.5.2' });
  assert.deepEqual(headOf(BODY_708), { state: 'ready', stateWord: 'ready', kind: 'cart', kindWord: 'cart', version: '0.5.3' });
  assert.deepEqual(headOf(BODY_702), { state: 'draft', stateWord: 'draft', kind: 'ambulance', kindWord: 'ambulance', version: '0.5.8' });
  assert.equal(headOf('**State**: Arrived').state, 'arrived', 'the colon outside the bold, and any case');
  assert.equal(headOf('**State:** shipping').state, null, 'a word that is no state');
  assert.equal(headOf('<!--\n**State:** ready\n-->\n> **State:** ready').state, null, 'a comment and a blockquote are no head lines');

  const template = read('.github/ISSUE_TEMPLATE/autopilot-train.md');
  assert.deepEqual(headOf(template), { state: 'draft', stateWord: 'draft', kind: 'standard', kindWord: 'standard', version: null });
  const lines = template.split('\n');
  const at = (name) => lines.findIndex((l) => l.startsWith(`**${name}:**`));
  assert.ok(at('Kind') >= 0 && at('Kind') < at('Short name'), 'Kind stands above Short name');
  assert.ok(at('State') > at('Version') && at('State') - at('Version') <= 2, 'State stands right under Version');
  assert.match(lines[at('State')], /`draft`.*`ready`.*`running`.*`arrived`.*`closed`/);
});

test('a state change edits the State word and nothing else', () => {
  const moved = withState(BODY_707, 'arrived');
  assert.equal(moved, BODY_707.replace('**State:** running', '**State:** arrived'));
  assert.match(moved, /^\*\*Manual:\*\* after the release/m);
  assert.equal(withState('**State:** draft. One word, which the tools keep (#705).', 'ready'), '**State:** ready. One word, which the tools keep (#705).');
  assert.equal(withState('**Version:** 0.5.9\r\n**State:** ready\r\n', 'running'), '**Version:** 0.5.9\r\n**State:** running\r\n');
  assert.equal(withState('**Short name:** X\n\n**Version:** 0.5.9\n\n## Goal', 'ready'), '**Short name:** X\n\n**Version:** 0.5.9\n**State:** ready\n\n## Goal');
  assert.equal(withState('<!--\n**State:** draft\n-->\n**State:** ready', 'running'), '<!--\n**State:** draft\n-->\n**State:** running');
  assert.equal(withState('**State:** <draft | ready>', 'ready'), '**State:** ready');
  assert.equal(headOf('**State:** ready <!-- since 14:35 -->').state, 'ready');
  assert.equal(withState('**State:** ready <!-- since 14:35 -->\r', 'running'), '**State:** running <!-- since 14:35 -->\r');
  assert.throws(() => withState('**State:** <!-- x --> ready', 'running'), /move the state by hand/);
  assert.throws(() => withState(BODY_707, 'shipped'), /not a train state/);
  assert.throws(() => withState('## Goal', 'ready'), /no \*\*Version:\*\*/);
});

test("the retrospective matcher matches the close-out skeleton's heading", () => {
  const text = read('.github/ISSUE_TEMPLATE/train-close-out.md');
  const block = text.match(/^( *)```markdown\n([\s\S]*?)\n\1```$/m);
  assert.ok(block, 'the close-out template carries a ```markdown skeleton');
  const skeleton = block[2]
    .split('\n')
    .map((l) => l.slice(block[1].length))
    .join('\n')
    .replace('#<train issue>', '#707')
    .replace('<short name>', 'Train Ops')
    .replace('0.5.<x>.0', '0.5.2.0');
  assert.ok(isRetrospective(skeleton));
  assert.ok(isRetrospective(RETRO));
  assert.ok(!isRetrospective(`Posted below.\n${RETRO}`), 'the first line only');
  assert.ok(!isRetrospective('### Retrospective'));
  assert.ok(!isRetrospective('## Retro: train #707'));
});

test("the plan table's depends-on column", () => {
  const t707 = ['| # | car | depends on | touches | lane | status |', '|---|---|---|---|---|---|', '| 4 | #705: Dispatcher 1/2 | — (was #704 for `rational-trains/train/`; the files are disjoint, so dropped) | `rational-trains/train/signal.mjs` | B | ⏳ |', '| 5 | #706: Dispatcher 2/2 | #705 | `rational-trains/train/dispatch.sh` | B | ⏳ |', '| 8 | #687: Ambulance and Cart tooling | #662 (the `## Retrospective` heading); #711 (`project-fields.mjs`) | `a \\| b` | A | ⏳ |'].join('\n');
  assert.deepEqual([...dependsOn(t707)], [[705, []], [706, [705]], [687, [662, 711]]]);
  assert.deepEqual(dependsOn(TABLE_708).get(443), [457]);
  assert.equal(dependsOn('| 1 | #9: no header | #8 |').size, 0, 'no depends-on column, nothing read');
});

test('#708 (the Cart) turns green when #707 arrives', () => {
  const r = signal({ trains: world(), blockers: [], ...readers() });
  assert.equal(r.outcome, 'green');
  assert.equal(r.train, 708);
  assert.equal(r.line, "#708 🟢 green: Cart 0.5.3 may start (the owner's go and all six conditions hold)");
  assert.deepEqual(r.arrivals, [707]);
  assert.match(r.notes[0], /#707 \(Train Ops 0\.5\.2\) arrives.*dry run/);

  const noRetro = signal({ trains: world(), ...readers({ comments: () => ['A car landed.', `> ${RETRO}`] }) });
  assert.equal(noRetro.outcome, 'red');
  assert.deepEqual(failing(noRetro), ['1', '2']);
  assert.match(noRetro.line, /^#708 🔴 red: 1\. #707 \(Train Ops 0\.5\.2\) is running \(released, but no comment opens with `## Retrospective` yet/);

  const notReleased = signal({ trains: world({ status707: 'Ready for Deployment' }), ...readers() });
  assert.match(notReleased.line, /its board Status is Ready for Deployment, not Done/);

  const closedArrived = signal({ trains: world({ s707: 'arrived', closed707: true }), ...readers({ comments: () => assert.fail('an arrived train needs no comments read') }) });
  assert.equal(closedArrived.outcome, 'green');
  const closedRunning = signal({ trains: world({ status707: 'In Progress', closed707: true }), ...readers() });
  assert.equal(closedRunning.outcome, 'red', 'a closed issue whose line says running is running');

  const unwritten = signal({ trains: world(), ...readers(), arrive: () => ({ ok: false, error: 'HTTP 502' }) });
  assert.equal(unwritten.outcome, 'red');
  assert.match(unwritten.line, /its arrival could not be written \(HTTP 502\)/);
});

test('each condition alone turns the signal red', () => {
  const arrived = () => world({ s707: 'arrived' });
  const run = (over = {}, trains = arrived()) => signal({ trains, blockers: [], ...readers(), ...over });
  assert.equal(run().outcome, 'green');

  const one = run({}, [...arrived(), trainOf(issue(720, train(720, { state: 'running', version: '0.5.9' })))]);
  assert.deepEqual(failing(one), ['1']);
  assert.match(one.line, /^#708 🔴 red: 1\. #720 \(T720 0\.5\.9\) is running \(not released yet/);

  const handStarted = run({}, arrived().map((t) => (t.number === 698 ? { ...t, status: 'In Progress' } : t)));
  assert.deepEqual(failing(handStarted), ['1'], 'a ready train the board shows started is running: never started twice');
  assert.match(handStarted.line, /#698 \(Quality Guard 0\.5\.4\) says ready, but its board Status is In Progress: it has started/);
  assert.equal(run({}, arrived().map((t) => (t.number === 708 ? { ...t, status: null } : t))).outcome, 'green', 'no Status is Todo');

  const two = run({}, [...arrived().filter((t) => t.number === 708), trainOf(issue(721, train(721, { state: 'arrived', version: '0.5.9' })))]);
  assert.deepEqual(failing(two), ['2']);
  assert.match(two.line, /2\. no earlier train was found, so its arrival cannot be checked$/);

  const three = run({ blockers: [{ number: 730 }, { number: 731 }] });
  assert.deepEqual(failing(three), ['3']);
  assert.match(three.line, /3\. open `blocks-trains`: #730, #731/);

  const dependent = arrived().map((t) => (t.number === 708 ? { ...t, body: `${t.body}\n| 5 | #716: a car | #711 (\`project-fields.mjs\`); #457 | x | A | ⏳ |` } : t));
  const four = run({ issues: (ns) => (assert.deepEqual(ns, [711]), { 711: { open: true, status: 'In Progress' } }) }, dependent);
  assert.deepEqual(failing(four), ['4']);
  assert.match(four.line, /4\. its cars depend on #711 \(In Progress\), not finished/);
  assert.equal(run({ issues: () => ({ 711: { open: true, status: 'Done' } }) }, dependent).outcome, 'green', 'Done on the board is finished');
  assert.equal(run({ issues: () => ({ 711: { open: false, status: null } }) }, dependent).outcome, 'green', 'closed is finished');
  assert.deepEqual(failing(run({ issues: () => ({}) }, dependent)), ['4'], 'unreadable is not finished');
  assert.deepEqual(failing(run({ issues: () => { throw new Error('HTTP 502'); } }, dependent)), ['4']);

  const tail = (open, body) => ({ tails: (n) => (assert.equal(n, 707), [{ number: 740, open, body }]) });
  const five = run(tail(true, 'Install the cron.\n\n**Blocks:** next train'));
  assert.deepEqual(failing(five), ['5']);
  assert.match(five.line, /5\. #740, a manual tail of #707 \(Train Ops 0\.5\.2\), is marked \*\*Blocks:\*\* next train/);
  assert.equal(run(tail(false, '**Blocks:** next train')).outcome, 'green', 'a closed tail holds nothing');
  assert.equal(run(tail(true, 'Install the cron. It blocks: next train? No.')).outcome, 'green', 'only the marker line');

  const six = run({ gate: () => ({ go: false, text: 'WAIT (<10% of the weekly window left, resets 2026-10-12T21:59:00Z)' }) });
  assert.deepEqual(failing(six), ['6']);
  assert.match(six.line, /6\. the gate says WAIT \(<10% of the weekly window left/);
  assert.deepEqual(failing(run({ gate: () => { throw new Error('bash: not found'); } })), ['6']);
});

test('#1873 a first train: condition 2 passes with no earlier train, and only then', () => {
  const t708 = () => world({ s707: 'arrived' }).find((t) => t.number === 708);
  const two = (r) => r.conditions.find((x) => x.id === '2');
  const run = (trains, over = {}) => signal({ trains, blockers: [], ...readers(), ...over });
  const cond = (ok, text) => ({ id: '2', name: 'the previous train arrived', ok, text });
  const firstLine = cond(true, 'no earlier train: the first train of this deployment');

  const alone = run([t708()]);
  assert.equal(alone.outcome, 'green');
  assert.equal(alone.line, "#708 🟢 green: Cart 0.5.3 may start (the owner's go and all six conditions hold)");
  assert.deepEqual(two(alone), firstLine);
  assert.equal(alone.conditions.find((x) => x.id === '5').text, 'no previous train, so no manual tail, and every migration file has a ledger row on dev and production');
  const FILE = '20261031000000_first';
  const held = run([t708()], { ledger: () => ({ ok: false, envs: { dev: { missing: [] }, prod: { missing: [FILE] } } }) });
  assert.equal(held.outcome, 'red');
  assert.deepEqual(held.conditions.find((x) => x.id === '5'), { id: '5', name: 'no tail blocks it', ok: false, text: `migration files with no ledger row (production: ${FILE}): apply them by hand (CLAUDE.md: dev first, then production) and record each with \`supabase migration repair --status applied <version>\`` });
  assert.equal(failing(run([t708()], { ledger: () => { throw new Error('no token'); } })).join(), '5');
  const forming = [t708(), trainOf(issue(690, train(690, { state: 'draft', version: '0.5.1' }))), trainOf(issue(698, train(698, { state: 'ready', version: '0.5.4' }), { fields: { 'Train state': 'ready' } }))];
  assert.deepEqual(two(run(forming)), firstLine);
  assert.deepEqual(failing(run([{ ...t708(), body: t708().body.replace('- [x] **Lanes: 2.**', '- [ ] **Lanes: 2.**') }])), ['G']);

  const waiting = run(world({ s707: 'running', status707: 'In Progress' }));
  assert.equal(two(waiting).ok, false);
  assert.match(two(waiting).text, /^the previous train, #707 \(Train Ops 0\.5\.2\), has not arrived: it is running \(/);
  const before = 'no earlier train was found, so its arrival cannot be checked';
  for (const [state, n] of [['arrived', 721], ['closed', 722], ['running', 723]]) {
    const other = trainOf(issue(n, train(n, { state, version: '0.5.9' })));
    assert.deepEqual(two(run([t708(), other])), cond(false, before), `a ${state} train above it`);
  }
  const unreadable = trainOf(issue(724, train(724, { state: 'paused', version: '0.5.9' })));
  assert.deepEqual(two(run([t708(), unreadable])), cond(false, before));
  const cut = run([t708()], { cut: { count: 60, returned: 50 } });
  assert.equal(two(cut).ok, false);
  assert.equal(two(cut).text, `${before}; the search for open trains returned 50 of 60, so an earlier one may be past it`);
  assert.equal(two(run([t708()], { whole: false })).text, `${before}; the closed trains or the board were read only in part, so an earlier one may be past them`);

  const lone = issue(708, BODY_708, { fields: { 'Train state': 'ready', Status: 'Todo', Version: '0.5.3' }, cars: [458] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-'));
  try {
    const at = { gate: () => ({ go: true, text: 'GO' }), dir, now: new Date('2026-10-29T12:00:00Z') };
    assert.equal(tick({ gh: fakeGh({ issues: () => [lone] }, []), ...at }).outcome, 'green');
    assert.throws(() => tick({ gh: () => JSON.stringify({ data: {} }), ...at }), /the board's items were not answered/);
    // #2216: every page is read, so a search short of its count is unreadable, never a train past it.
    const base = fakeGh({ issues: () => [lone] }, []);
    const searched = (o) => (args, input) => restTrains({ board: [lone], ...o })(args) ?? base(args, input);
    assert.throws(() => tick({ gh: searched({ count: { open: 60 } }), ...at }), /is:open in:title "Autopilot" was read only in part \(0 of 60\)/);
    // The closed search is its newest 50 alone, as before: a full page is read in part.
    const closed = Array.from({ length: 50 }, (_, i) => ({ number: 5000 + i, title: 'Autopilot train: an old one', state: 'CLOSED', body: 'no State line' }));
    assert.match(tick({ gh: searched({ closed }), ...at }).line, /2\. no earlier train was found.*; the closed trains or the board were read only in part/);
    assert.equal(tick({ gh: searched({ closed: closed.slice(1) }), ...at }).outcome, 'green', 'a closed page with room is whole');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('condition 5: an unapplied migration holds the next train (#1037)', () => {
  const arrived = () => world({ s707: 'arrived' });
  const run = (over = {}) => signal({ trains: arrived(), blockers: [], ...readers(), ...over });
  const answer = (dev, prod) => () => ({ ok: !dev.length && !prod.length, envs: { dev: { missing: dev }, prod: { missing: prod } } });
  const FILE = '20261014000000_trains_journal';

  const clean = run({ ledger: answer([], []) });
  assert.equal(clean.outcome, 'green');
  assert.match(clean.conditions.find((c) => c.id === '5').text, /no open manual tail of #707 \(Train Ops 0\.5\.2\) is marked \*\*Blocks:\*\* next train, and every migration file has a ledger row on dev and production/);

  const unmarked = run({ ledger: answer([], [FILE]) });
  assert.deepEqual(failing(unmarked), ['5'], 'applied on dev, not on production: held, with no tail marked');
  assert.match(unmarked.line, new RegExp(`5\\. migration files with no ledger row \\(production: ${FILE}\\), and no open manual tail of #707 \\(Train Ops 0\\.5\\.2\\) carries \\*\\*Blocks:\\*\\* next train: a migration tail holds the next train \\(#1037\\)`));
  assert.match(unmarked.line, /supabase migration repair --status applied <version>/);
  assert.match(run({ ledger: answer([FILE], [FILE, '20261015000000_more']) }).line, new RegExp(`production: ${FILE}, 20261015000000_more; dev: ${FILE}`), 'production first, then dev');

  const tails = (open) => ({ tails: () => [{ number: 740, open, body: 'Apply the journal migration.\n\n**Blocks:** next train' }] });
  const marked = run({ ...tails(true), ledger: answer([], [FILE]) });
  assert.deepEqual(failing(marked), ['5']);
  assert.match(marked.line, /5\. #740, a manual tail of #707 \(Train Ops 0\.5\.2\), is marked \*\*Blocks:\*\* next train; migration files with no ledger row \(production: 20261014000000_trains_journal\): apply them by hand/, 'the marked tail and the file, both said');
  assert.deepEqual(failing(run({ ...tails(false), ledger: answer([], [FILE]) })), ['5'], 'the tail closed while the file waits: still held');
  assert.equal(run({ ...tails(false), ledger: answer([], []) }).outcome, 'green', 'applied, recorded and the tail closed: the line goes');

  for (const broken of [() => { throw new Error('migration-ledger.mjs gave no answer (exit 1)'); }, () => ({ envs: { dev: { missing: [] }, prod: { error: 'HTTP 503' } } }), () => ({ envs: { dev: { missing: [] } } }), () => ({}), () => null]) {
    const r = run({ ledger: broken });
    assert.deepEqual(failing(r), ['5'], 'an unreadable ledger is red, never clean');
    assert.match(r.line, /5\. the migration ledger could not be read \(/);
  }
  assert.match(run({ ledger: () => ({ envs: { dev: { missing: [] }, prod: { error: 'HTTP 503' } } }) }).line, /\(prod: HTTP 503\)/);
  const both = run({ tails: () => { throw new Error('HTTP 502'); }, ledger: answer([], [FILE]) });
  assert.match(both.line, /5\. the manual tails of #707 \(Train Ops 0\.5\.2\) could not be read \(HTTP 502\); migration files with no ledger row/, 'both read, both said');
  assert.doesNotMatch(both.line, /no open manual tail/, 'tails it could not read are never claimed unmarked');

  const off = run({ ledger: () => ({ off: true }) });
  assert.equal(off.outcome, 'green');
  assert.match(off.conditions.find((c) => c.id === '5').text, /the migration ledger is not read here \(RT_LEDGER_OFF=1\)/);
  let asked = 0;
  run({ ledger: () => (asked++, { off: true }) });
  assert.equal(asked, 1, 'read once a tick');

  const past = signal({ trains: [...arrived(), ambulance(760)], blockers: [], ...readers({ ledger: answer([], [FILE]) }) });
  assert.deepEqual([past.outcome, past.train, past.passed], ['ambulance', 760, 708]);

  const calls = [];
  const spawn = (out) => (cmd, args, o) => (calls.push([cmd, args, o.timeout]), out);
  assert.deepEqual(readLedger({ env: { RT_LEDGER_OFF: '1' }, spawn: spawn({}) }), { off: true });
  assert.equal(calls.length, 0, 'off: no child, no Supabase');
  const said = { ok: false, envs: { dev: { missing: [] }, prod: { missing: [FILE] } } };
  assert.deepEqual(readLedger({ env: {}, spawn: spawn({ status: 0, stdout: `warning\n${JSON.stringify(said)}\n` }) }), said);
  assert.deepEqual(calls[0].slice(1), [[path.join(systemRoot(), 'quality/migration-ledger.mjs'), '--json'], 90_000]);
  assert.throws(() => readLedger({ env: {}, spawn: spawn({ status: 1, stdout: '', stderr: 'Error: boom\n  at x' }) }), /gave no answer \(exit 1: Error: boom\)/);
  assert.throws(() => readLedger({ env: {}, spawn: spawn({ status: null, signal: 'SIGTERM', stdout: '{"ok":' }) }), /exit SIGTERM/);
  assert.throws(() => pendingMigrations({ envs: { dev: { missing: 'x' }, prod: { missing: [] } } }), /dev: no list of files/);

  assert.deepEqual(asJson({ ok: false, envs: { dev: { missing: [{ version: '20261014000000', name: 'trains_journal' }] }, prod: { error: 'HTTP 503' } } }), { ok: false, envs: { dev: { missing: [FILE] }, prod: { error: 'HTTP 503' } } });
  assert.deepEqual(asJson({ ok: true, envs: { dev: { missing: [] } } }).envs.prod, { error: 'not checked' }, 'a lost environment is unreadable, not clean');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-'));
  try {
    const a707 = issue(707, BODY_707.replace('**State:** running', '**State:** arrived'), { fields: { 'Train state': 'arrived', Status: 'Done', Version: '0.5.2' } });
    const r708 = issue(708, BODY_708, { fields: { 'Train state': 'ready', Version: '0.5.3' }, cars: [458] });
    const r = tick({ gh: fakeGh({ issues: () => [a707, r708] }, []), gate: () => ({ go: true, text: 'GO' }), ledger: answer([], [FILE]), dir, now: new Date('2026-10-16T12:00:00Z') });
    assert.deepEqual(failing(r), ['5']);
    assert.equal(tick({ gh: fakeGh({ issues: () => [a707, r708] }, []), gate: () => ({ go: true, text: 'GO' }), dir, now: new Date('2026-10-16T12:00:00Z') }).outcome, 'green', 'the test lanes run with the ledger off');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the order by version, and a draft never chosen', () => {
  const base = world({ s707: 'arrived' }).filter((t) => [504, 616, 707].includes(t.number));
  const later = [trainOf(issue(731, train(731, { state: 'ready', version: '0.5.10' }))), trainOf(issue(730, '**State:** ready', { fields: { Version: '0.5.9' } })), trainOf(issue(732, train(732, { state: 'draft', version: '0.5.3' })))];
  const r = signal({ trains: [...base, ...later], ...readers() });
  assert.equal(r.train, 730, '0.5.9 before 0.5.10; the draft 0.5.3 is skipped');
  assert.match(r.conditions.find((c) => c.id === '2').text, /#707 \(Train Ops 0\.5\.2\), has arrived/, 'the draft is not the previous train');

  const drafts = signal({ trains: [...base, trainOf(issue(702, BODY_702))], ...readers() });
  assert.equal(drafts.outcome, 'idle', 'only drafts: nothing to start, an Ambulance draft neither');
  assert.equal(drafts.line, 'idle: no ready train (the last train, #707 (Train Ops 0.5.2), has arrived)');
});

test("the owner's go: every box ticked, or red", () => {
  const NAMES_708 = ['Authority', 'Resources this train creates', 'Lanes: 2', 'The cars', 'The short name'];
  assert.deepEqual(goBoxes(BODY_708), NAMES_708.map((name) => ({ name, ticked: true })), "#708's five boxes by their bold lead, up to the next ## section");
  assert.equal(goBoxes('**State:** ready'), null);
  const base = world({ s707: 'arrived' }).filter((t) => t.number !== 698);
  const with708 = (body) => base.map((t) => (t.number === 708 ? { ...t, body } : t));
  const unticked = signal({ trains: with708(BODY_708.replace('- [x] **Lanes: 2.**', '- [ ] **Lanes: 2.**')), ...readers() });
  assert.deepEqual(failing(unticked), ['G']);
  assert.match(unticked.line, /G\. the owner's go is not complete: box 3 of 5 unticked/);
  const none = signal({ trains: with708(BODY_708.replace(GO_708, '')), ...readers() });
  assert.deepEqual(failing(none), ['G']);
  assert.match(none.line, /has no "## Before the start: the owner's go" section/);
  const renamed = signal({ trains: with708(BODY_708.replace("## Before the start: the owner's go", "## Before the start: Owner's go")), ...readers() });
  assert.deepEqual([failing(renamed), renamed.outcome], [[], 'green'], "today's heading and the templates' new one read the same");
  assert.doesNotMatch(renamed.line, /Owner/);

  assert.deepEqual(goBoxes(BODY_708.replace(/\n/g, '\r\n')), goBoxes(BODY_708), 'CRLF');
  assert.deepEqual(goBoxes(GO(true, false).replace(/\n/g, '\r\n')), [{ name: 'Box 1', ticked: true }, { name: 'Box 2', ticked: false }]);
  const noted = BODY_708.replace('- [x] **Lanes: 2.**', '- [ ] **Lanes: 2.** <!-- #615 -->');
  assert.deepEqual(failing(signal({ trains: with708(noted), ...readers() })), ['G'], 'an unticked box with a note is still unticked');
  assert.deepEqual(goBoxes(`${GO(true)}\n<!-- not yet:\n- [ ] **Box 2**\n-->\n- [x] **Box 3** <!-- a --> text <!-- b`), [{ name: 'Box 1', ticked: true }, { name: 'Box 3', ticked: true }]);
  const odd = `${GO(true)}\n- [ ] **#1260 is \`**Size:** large\`**: a move\n- [x] no bold lead.\n- [ ] **Box 1**\n- [ ] \n- **[x]** **Bold box**`;
  assert.deepEqual(goBoxes(odd).map((b) => b.name), ['Box 1', '#1260 is `Size: large`', 'no bold lead', 'Box 1 (2)', 'box 5', 'Bold box'], '#1263: a bold inside code, no lead, a name twice, an empty box, a bold box');

  const amb = (go) => [...base.filter((t) => t.number !== 708), ambulance(763, { version: '0.5.3', go })];
  assert.equal(signal({ trains: amb(GO(true, false)), ...readers() }).line.split(':')[0], '#763 🔴 red', "an Ambulance needs the owner's go too");
  assert.equal(signal({ trains: amb(`${GO(true, true)}\n- [ ] **Ambulance after Ambulance: yes**`), ...readers() }).outcome, 'ambulance', 'that box unticked is no missing go');
});

const ambulance = (n, { version = "0.5.9", cars = [801], extra = "", go = GO() } = {}) => trainOf(issue(n, train(n, { state: "ready", version, kind: "ambulance (🚑💉)", name: `Ambulance ${n}`, extra, go }), { cars }));

test('the Ambulance passes a red, on no train running and the gate', () => {
  const trains = [...world({ s707: 'arrived' }), ambulance(760)];
  const r = signal({ trains, blockers: [{ number: 730 }], ...readers() });
  assert.equal(r.outcome, 'ambulance');
  assert.equal(r.train, 760);
  assert.equal(r.passed, 708);
  assert.equal(r.line, "#760 🚑 ambulance: Ambulance 760 0.5.9 may start past #708 (Cart 0.5.3)'s red (the owner's go, no train running, the gate says GO); its step 0 decides the open `blocks-trains` first: #730");
  const body = commentBody(r, { trains, now: new Date('2026-10-09T18:00:00Z') });
  assert.match(body, /goes past the red of #708 \(Cart 0\.5\.3\) \(3\. open `blocks-trains`: #730\)/);
  assert.match(body, /decides the open `blocks-trains` first: #730/);
  assert.match(body, /It releases before #708 .*must be the next train release when it starts/);

  const waiting = signal({ trains, blockers: [{ number: 730 }], ...readers({ gate: () => ({ go: false, text: 'WAIT (<10% of the 5-hour window left)' }) }) });
  assert.equal(waiting.outcome, 'red');
  assert.equal(waiting.train, 708);
  assert.match(waiting.line, /; the Ambulance #760 \(Ambulance 760 0\.5\.9\) is red too: 6\. the gate says WAIT/);

  const busy = signal({ trains: [...world(), ambulance(760)], ...readers({ comments: () => [] }) });
  assert.equal(busy.outcome, 'red', 'a running train holds the Ambulance too');
  assert.match(busy.line, /red too: 1\. #707/);

  const first = signal({ trains: [...world({ s707: 'arrived' }).filter((t) => t.number !== 708 && t.number !== 698), ambulance(760, { version: '0.5.3' })], ...readers() });
  assert.equal(first.outcome, 'ambulance', 'the lowest ready train an Ambulance: 🚑 by its own rules');
});

test('no Ambulance after an Ambulance without the box', () => {
  const ranOne = trainOf(issue(702, BODY_702.replace('**State:** draft', '**State:** arrived')));
  const trains = (extra) => [...world({ s707: 'arrived' }).filter((t) => t.number !== 702), ranOne, ambulance(761, { extra })];
  const red = signal({ trains: trains(''), blockers: [{ number: 730 }], ...readers() });
  assert.equal(red.outcome, 'red');
  assert.match(red.line, /the Ambulance #761 .* is red too: A2\. the last train to run, #702 \(Ambulance #1 0\.5\.8\), was an Ambulance: tick "Ambulance after Ambulance: yes" on #761/);
  assert.equal(signal({ trains: trains('- [ ] **Ambulance after Ambulance: yes**'), blockers: [{ number: 730 }], ...readers() }).outcome, 'red', 'an unticked box');
  const ticked = signal({ trains: trains('- [x] **Ambulance after Ambulance: yes** (the owner, 2026-10-20)'), blockers: [{ number: 730 }], ...readers() });
  assert.equal(ticked.outcome, 'ambulance');
  assert.ok(ambulanceAfterAmbulance('* [X] Ambulance after Ambulance: yes'));
  assert.ok(!ambulanceAfterAmbulance('Ambulance after Ambulance: yes'), 'a box, not a sentence');
});

test('an empty decision list never starts', () => {
  const base = world({ s707: 'arrived' });
  for (const cars of [[], [{ number: 801, state: 'CLOSED' }]]) {
    const r = signal({ trains: [...base, ambulance(762, { cars })], blockers: [{ number: 730 }], ...readers() });
    assert.equal(r.outcome, 'red');
    assert.match(r.line, /A3\. an empty decision list: #762 .* has no open car/);
  }
});

test('one idle notice, not one per tick (the rules)', () => {
  const idle = (running = []) => ({ outcome: 'idle', line: 'idle: no ready train', idleKey: `idle:${running.join(',') || 'none'}` });
  let saved = null;
  const step = (result, delivered = true) => {
    const notice = idleNotice(saved, result);
    saved = nextSaved(saved, result, { notice, delivered, now: new Date('2026-10-09T18:00:00Z') });
    return notice;
  };
  assert.ok(step(idle([708])), 'first idle tick: a notice');
  assert.equal(step(idle([708])), null, 'the same idle: none');
  assert.ok(step(idle()), 'the running train arrived: the line stopped, a new notice');
  assert.equal(step(idle()), null);
  assert.equal(step({ outcome: 'red', idleKey: undefined }), null);
  assert.ok(step(idle(), false), 'idle again after a red: a notice, which reached no channel');
  assert.ok(step(idle()), 'not delivered: tried again on the next tick');
  assert.equal(step(idle()), null);
});

function fakeGh(state, log) {
  const fields = [
    { id: FIELDS['Train state'], name: 'Train state', options: ['draft', 'ready', 'running', 'arrived', 'closed'].map((n) => ({ id: `ts-${n}`, name: n })) },
    { id: FIELDS.Signal, name: 'Signal', options: ['🟢', '🔴', '🚑'].map((n) => ({ id: `sig-${n}`, name: n })) },
    { id: FIELDS.Status, name: 'Status', options: [{ id: 'st-done', name: 'Done' }] },
  ];
  return (args, input) => {
    const q = (args.find((a) => a.startsWith('query=')) ?? '').slice(6);
    // #2216: readAll over REST.
    const rest = restTrains({ board: state.issues() })(args);
    if (rest != null) return rest;
    if (q.includes('fields(first: 100)')) return JSON.stringify({ data: { node: { fields: { nodes: fields } } } });
    if (q.startsWith('mutation')) return log.push(['mutation', q]), '{}';
    const said = issueGh(args, (n) => state.issues().find((i) => i.number === n) ?? null);
    if (said != null) return said;
    if (q.includes('issue(number:')) return JSON.stringify({ data: { repository: { issue: state.issues().find((i) => i.number === Number(q.match(/issue\(number: (\d+)\)/)[1])) } } });
    if (args[0] === 'api' && args[1] === 'user') return accountSaid('example-owner');
    if (args[0] === 'api' && args[1] === '--paginate') return commentsSaid(state.comments ?? []);
    if (args[0] === 'issue' && args[1] === 'comment') return log.push(['comment', Number(args[2]), input]), COMMENTED;
    if (args[0] === 'issue' && args[1] === 'edit') return log.push(['edit', Number(args[2]), input]), '';
    if (args[0] === 'api' && args.includes('PATCH')) return log.push(['patch', args[3]]), '';
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 120)}`);
  };
}

test('one idle notice, not one per tick (the tick, with --post)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-'));
  try {
    const arrived = issue(707, BODY_707.replace('**State:** running', '**State:** arrived'), { fields: { 'Train state': 'arrived', Status: 'Done', Version: '0.5.2' } });
    const ready = issue(708, BODY_708, { fields: { 'Train state': 'ready', Version: '0.5.3' }, cars: [458] });
    const state = { issues: () => [arrived], comments: [] };
    const log = [];
    const pushes = [];
    const run = (post = true) => tick({ post, gh: fakeGh(state, log), gate: () => ({ go: false, text: 'WAIT (<10% of the weekly window left)' }), dir, notify: (m) => (pushes.push(m), true), now: new Date('2026-10-09T18:00:00Z') });

    assert.equal(run(false).outcome, 'idle');
    assert.deepEqual([log.length, pushes.length], [0, 0], 'a dry run writes nothing and tells nobody');
    assert.ok(!fs.existsSync(stateFile(dir)));

    assert.equal(run().line, 'idle: no ready train (the last train, #707 (Train Ops 0.5.2), has arrived)');
    assert.equal(run().outcome, 'idle');
    assert.equal(pushes.length, 1, 'one push for two idle ticks');
    assert.deepEqual(log.map((l) => l.slice(0, 2)), [['comment', 707]], 'one idle comment, on the last train');
    assert.match(log[0][2], /^<!-- train-signal:idle -->/);

    state.issues = () => [arrived, ready];
    log.length = 0;
    const red = run();
    assert.equal(red.outcome, 'red');
    assert.equal(log.filter((l) => l[0] === 'mutation' && l[1].includes('sig-🔴')).length, 1, 'the Signal set to 🔴');
    assert.deepEqual(log.filter((l) => l[0] === 'comment').map((l) => l[1]), [708]);
    const posted = log.find((l) => l[0] === 'comment')[2];
    assert.ok(posted.startsWith(MARK));

    state.issues = () => [arrived, issue(708, BODY_708, { fields: { 'Train state': 'ready', Version: '0.5.3', Signal: '🔴' }, cars: [458] })];
    state.comments = [{ id: 1, login: 'example-owner', body: posted.replace(/Changed .*\./, 'Changed 2026-10-09 17:40 UTC.') }];
    log.length = 0;
    run();
    assert.deepEqual(log, [], 'unchanged: no field write, no comment edit');

    state.issues = () => [arrived];
    state.comments = [];
    run();
    assert.equal(pushes.length, 2, 'idle again after the red: noticed again, once');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('set-state moves the line and the board, forward only', () => {
  const log = [];
  const state = { issues: () => [issue(708, BODY_708, { fields: { 'Train state': 'ready' } })] };
  const r = setState(708, 'running', { gh: fakeGh(state, log) });
  assert.deepEqual([r.from, r.to, r.line, r.board], ['ready', 'running', true, 'the board']);
  const edit = log.find((l) => l[0] === 'edit');
  assert.equal(edit[2], BODY_708.replace('**State:** ready', '**State:** running'));
  assert.match(edit[2], /^\*\*Manual:\*\* none$/m);
  assert.ok(log.some((l) => l[0] === 'mutation' && l[1].includes('"ts-running"')));
  assert.throws(() => setState(708, 'draft', { gh: fakeGh(state, []) }), /moving it back to draft needs --force/);
  assert.throws(() => setState(708, 'draft', { gh: fakeGh(state, []), force: true }), /#708's \*\*Kind:\*\* line says "cart \(🛒\)", which is not allowed/);
  const bare = { issues: () => [issue(708, BODY_708.replace('**Kind:** cart (🛒)', '**Kind:** cart'), { fields: { 'Train state': 'ready' } })] };
  assert.equal(setState(708, 'draft', { gh: fakeGh(bare, []), force: true }).to, 'draft');
});

test('the signal comment, and the exit codes for the dispatcher', () => {
  const r = signal({ trains: world(), ...readers() });
  const body = commentBody(r, { trains: world(), now: new Date('2026-10-09T18:00:00Z') });
  assert.equal(body.split('\n')[0], MARK);
  assert.equal(body.match(/^- ✅ \*\*\d\.\*\* /gm).length, 6);
  assert.ok(sameComment(body, body.replace('18:00', '18:20')));
  assert.ok(!sameComment(body, body.replace('✅ **6.**', '❌ **6.**')));
  assert.deepEqual(EXIT, { green: 0, error: 1, ambulance: 3, red: 4, idle: 5, usage: 64 });
  assert.ok(blocksNextTrain('**Blocks**: Next train'));
});

const gate = (args, env = {}) => spawnSync('bash', [GATE, ...args], { env: { ...process.env, GATE_NO_BOARD: '1', GATE_LOADAVG: '0.10 0.10 0.10', ...env }, encoding: 'utf8' });

// protects: the gate WAITs under the weekly reserve and keeps its 5-hour line; --check needs no train or car
test("the gate's weekly window", () => {
  const go = gate(['--check'], { GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '10' });
  assert.equal(go.status, 0);
  assert.match(go.stdout, /^load .*; 5h window left: 50% \(resets test\)\nweekly window left: 10% \(resets test\)\nGATE: GO\n$/m);
  const wait = gate(['--train', '707', '--car', '705'], { GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '9.95' });
  assert.equal(wait.status, 2, 'unrounded: 9.95% is under 10%');
  assert.match(wait.stdout, /GATE: WAIT \(<10% of the weekly window left, resets test\)/);
  assert.equal(gate(['--check'], { GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '19', GATE_WEEKLY_RESERVE_PCT: '20' }).status, 2);
  const off = gate(['--check'], { GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '1', GATE_WEEKLY_RESERVE_PCT: '0' });
  assert.equal(off.status, 0);
  assert.doesNotMatch(off.stdout, /weekly/, '0 turns the weekly check off');
  assert.equal(gate(['--check'], { GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: 'x' }).status, 2, 'unreadable weekly: WAIT');
  assert.equal(gate(['--check'], { GATE_LEFT_PCT: '5', GATE_WEEKLY_LEFT_PCT: '90' }).stdout.trim().split('\n').at(-1), 'GATE: WAIT (<10% of the 5-hour window left)', 'the 5-hour reason first');
  assert.doesNotMatch(gate(['--check'], { GATE_LEFT_PCT: '50' }).stdout, /weekly/, 'a 5-hour stand-in alone: the weekly window is not checked');
  assert.equal(gate(['--train', '707'], { GATE_LEFT_PCT: '50' }).status, 64, 'without --check, a car is needed');
  assert.equal(gate(['--check', '--lanes-running', 'x'], { GATE_LEFT_PCT: '50' }).status, 64);
});

test('the check kills nothing, and the signal reads its verdict', () => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-bin-'));
  try {
    for (const [name, body] of [['nproc', 'echo 0'], ['pgrep', 'exit 1'], ['sleep', 'exit 0']]) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH}`, GATE_LEFT_PCT: '50', GATE_WEEKLY_LEFT_PCT: '50' };
    const checked = gate(['--check'], env);
    assert.equal(checked.status, 0);
    assert.doesNotMatch(checked.stdout, /killing Chromium/);
    assert.match(gate(['--train', '707', '--car', '705'], env).stdout, /load high .*killing Chromium/, 'the car gate still does');
  } finally {
    fs.rmSync(bin, { recursive: true, force: true });
  }
  const spawn = (status, stdout) => () => ({ status, stdout });
  assert.deepEqual(runGate({ spawn: spawn(0, 'load 1 / 8\nGATE: GO\n') }).go, true);
  assert.equal(runGate({ spawn: spawn(2, 'load 1\nGATE: WAIT (<10% of the weekly window left, resets x)\n') }).text, 'WAIT (<10% of the weekly window left, resets x)');
  assert.equal(runGate({ spawn: spawn(0, 'garbage') }).go, false);
  let opts = null;
  assert.equal(runGate({ spawn: (_cmd, _args, o) => ((opts = o), { status: null, signal: 'SIGTERM', stdout: 'GATE: GO\n' }) }).go, true);
  assert.ok(opts.timeout >= 150_000, `the budget: ${opts.timeout}`);
  assert.equal(runGate({ spawn: () => ({ status: null, signal: 'SIGTERM', stdout: 'load 1\n' }) }).text, 'nothing readable (exit SIGTERM)');
  assert.equal(runGate({ spawn: spawn(2, 'GATE: WAIT (load high)\n') }).go, false, 'a WAIT is a WAIT');
});

test('#904 a tick names the next ready train and a ready Ambulance, and only with no Train on the board', () => {
  const posted = '🛒 · 2026-10-09 · Cart · v0.5.3 ·';
  const cart = (fields = {}, body = BODY_708) => trainOf(issue(708, body, { fields: { 'Train state': 'ready', Status: 'Todo', Version: '0.5.3', ...fields }, cars: [458] }));
  const rest = world({ s707: 'arrived' }).filter((t) => t.number !== 708);
  const names = (trains) => unposted(trains).map((t) => t.number);
  assert.equal(cart().boardTrain, null);
  assert.equal(cart({ Train: posted }).boardTrain, posted, 'read with the train, by the field id');
  assert.deepEqual(names([...rest, cart()]), [708], 'the next ready train; never the one behind it, never a draft');
  assert.deepEqual(names([...rest, cart({ Train: posted })]), [], 'it has its Train: nothing is named, though #698 behind it has none');
  assert.deepEqual(names([...rest, cart({ Train: posted, Status: 'In Progress' }, BODY_708.replace('**State:** ready', '**State:** running'))]), [698], 'once it runs, the next ready train is the one behind it');
  assert.deepEqual(names(world()), [708], 'a running train is never named: the gate posts it at each car');
  assert.deepEqual(names([...rest, cart(), ambulance(761)]), [708, 761]);
  assert.deepEqual(names([...rest, cart({ Train: posted }), ambulance(761)]), [761]);
  const amb = trainOf(issue(761, train(761, { state: 'ready', version: '0.5.9', kind: 'ambulance (🚑💉)', name: 'Ambulance 761' }), { fields: { 'Train state': 'ready', Train: '🚑💉 · 2026-10-09 · Ambulance 761 · v0.5.9 ·' }, cars: [801] }));
  assert.deepEqual(names([...rest, cart(), amb]), [708]);
  assert.deepEqual(names([...rest, ambulance(761, { version: '0.5.2.1' })]).slice(0, 1), [761], 'an Ambulance that is the next ready train is named once');
  assert.equal(names([...rest, ambulance(761, { version: '0.5.2.1' })]).filter((n) => n === 761).length, 1);
  const off = trainOf({ ...issue(708, BODY_708), projectItems: { nodes: [] } });
  assert.deepEqual([off.itemId, off.boardTrain], [null, null]);
  assert.deepEqual(names([...rest, off]), [708]);
  assert.deepEqual(names(rest.filter((t) => t.state !== 'ready')), [], 'no ready train: nothing to post');
});

test('#904 the posting step says what it did, never throws, and stays inside its time', async () => {
  const t708 = trainOf(issue(708, BODY_708));
  const t761 = ambulance(761);
  const lead = (t) => `#${t.number} (${t.shortName} ${t.version}): it had no Train on the board, so Train Guard did not show it`;
  const calls = [];
  const fine = async (n, o) => (calls.push([n, o.post, o.trainLast]), { ok: true, numbers: new Map([[458, 1], [457, 2]]), warning: n === 761 ? '#761: its Version line gives no version, the label has none' : null });
  assert.deepEqual(await postUnposted([t708, t761], { board: fine, gh: () => '{}' }), [
    `${lead(t708)}; this tick put it there, with its 2 cars (\`train-board.mjs --train 708 --post\`, #904)`,
    `${lead(t761)}; this tick put it there, with its 2 cars (\`train-board.mjs --train 761 --post\`, #904)`,
    '#761: its Version line gives no version, the label has none',
  ]);
  assert.deepEqual(calls, [[708, true, true], [761, true, true]], 'posted for real, the train issue last');
  assert.deepEqual(await postUnposted([], { board: fine }), []);

  const again = (t, why) => [`${lead(t)}, and this tick could not put it there (${why}); the next tick tries again`];
  assert.deepEqual(await postUnposted([t708], { board: async () => ({ ok: false, error: 'HTTP 502' }), gh: () => '{}' }), again(t708, 'HTTP 502'));
  assert.deepEqual(await postUnposted([t708], { board: () => Promise.reject(new Error('boom\nsecond line')), gh: () => '{}' }), again(t708, 'boom'));
  const thrower = () => {
    throw new Error('thrown at once');
  };
  assert.deepEqual(await postUnposted([t708], { board: thrower, gh: () => '{}' }), again(t708, 'thrown at once'));
  assert.deepEqual(await postUnposted([t708], { board: async () => undefined, gh: () => '{}' }), again(t708, 'no answer'));

  assert.equal(POST_BUDGET_MS, 180_000);
  const spent = "this tick's 180 s for the board ran out";
  let at = 1000;
  const seen = [];
  const begun = [];
  const slow = async (n, o) => {
    begun.push(n);
    assert.deepEqual(o.json(['api', 'first']), { read: 'first' }, 'json goes through the same gh');
    at += 200_000;
    try {
      o.gh(['api', 'second']);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    return { ok: true, numbers: new Map() };
  };
  const gh = (args) => (seen.push(args[1]), JSON.stringify({ read: args[1] }));
  assert.deepEqual(await postUnposted([t708, t761], { board: slow, gh, clock: () => at }), [...again(t708, spent), ...again(t761, spent)]);
  assert.deepEqual(seen, ['first'], 'the call after the budget was never made');
  assert.deepEqual(begun, [708], 'the second train was not begun');

  // The timer is stood in and fires at once, with the time that was left.
  const waits = [];
  const cleared = [];
  const hung = await postUnposted([t708], { board: () => new Promise(() => {}), gh: () => '{}', clock: () => 0, timer: (fn, ms) => (waits.push(ms), fn(), 'alarm'), clear: (id) => cleared.push(id) });
  assert.deepEqual(hung, again(t708, spent));
  assert.deepEqual([waits, cleared], [[180_000], ['alarm']]);
});

function guardWorld(trains) {
  const w = { options: [], items: new Map(), comments: new Map(), log: [] };
  const signalFields = [
    { id: FIELDS['Train state'], name: 'Train state', options: ['draft', 'ready', 'running', 'arrived', 'closed'].map((n) => ({ id: `ts-${n}`, name: n })) },
    { id: FIELDS.Signal, name: 'Signal', options: ['🟢', '🔴', '🚑'].map((n) => ({ id: `sig-${n}`, name: n })) },
  ];
  const signalValues = (v) =>
    Object.entries(v).flatMap(([key, value]) => {
      if (key === 'Car #') return [];
      if (key === 'Version') return [{ text: value, field: { id: FIELDS.Version, name: key } }];
      if (key === 'Train') return [{ name: w.options.find((o) => o.id === value)?.name, field: { id: FIELDS.Train, name: 'Train' } }];
      return [{ name: value, field: { id: FIELDS[key], name: key } }];
    });
  const itemValues = (v) => [...(v.Train ? [{ optionId: v.Train, field: { id: FIELD_IDS.Train, name: 'Train' } }] : []), ...(v['Car #'] != null ? [{ number: v['Car #'], field: { id: FIELD_IDS['Car #'], name: 'Car #' } }] : [])];
  const node = (t) => ({
    number: t.number,
    title: t.title,
    state: 'OPEN',
    body: t.body,
    projectItems: { nodes: w.items.has(t.number) ? [{ id: `item-${t.number}`, project: { number: 2 }, fieldValues: { nodes: signalValues(w.items.get(t.number)) } }] : [] },
    subIssues: { nodes: t.cars.map((number) => ({ number, state: 'OPEN' })) },
  });
  const onBoard = (t) => Boolean(w.items.get(t.number)?.['Train state']);
  const set = (n, values) => w.items.set(n, { ...(w.items.get(n) ?? {}), ...values });
  w.gh = (args, input) => {
    const q = String(args.find((a) => String(a).startsWith('query=')) ?? '').slice(6);
    // #2216: readAll over REST; a train its title alone finds keeps its board item.
    const rest = restTrains({ board: trains.filter(onBoard).map(node), items: trains.filter((t) => w.items.has(t.number)).map(node), open: trains.filter((t) => !onBoard(t)).map(node) })(args);
    if (rest != null) return rest;
    if (q.includes('fields(first: 100)')) return JSON.stringify({ data: { node: { fields: { nodes: signalFields } } } });
    if (q.startsWith('query { node(')) return JSON.stringify({ data: { node: { options: w.options } } });
    if (q.includes('updateProjectV2Field(')) {
      w.options = [...q.matchAll(/\{ (?:id: "([^"]+)", )?name: "([^"]+)", color: (\w+), description: "([^"]*)" \}/g)].map(([, id, name, color, description]) => ({ id: id ?? `o${description.match(/\d+/)[0]}`, name, color, description }));
      w.log.push(['options', w.options.map((o) => o.name)]);
      return JSON.stringify({ data: { updateProjectV2Field: { projectV2Field: { options: w.options } } } });
    }
    if (args[0] === 'project' && args[1] === 'view') return 'P';
    if (args[0] === 'project' && args[1] === 'field-list') return JSON.stringify({ fields: [{ id: FIELD_IDS.Train, name: 'Train', options: w.options.map(({ id, name }) => ({ id, name })) }, { id: FIELD_IDS['Car #'], name: 'Car #' }] });
    if (args[0] === 'project' && args[1] === 'item-add') {
      const n = Number(args[args.indexOf('--url') + 1].match(/(\d+)$/)[1]);
      set(n, {});
      w.log.push(['item-add', n]);
      return `item-${n}`;
    }
    if (q.includes('projectItems(first: 20)')) {
      const n = Number(args.find((a) => String(a).startsWith('n=')).slice(2));
      return JSON.stringify({ data: { repository: { issue: { url: `https://github.test/issues/${n}`, projectItems: { nodes: w.items.has(n) ? [{ id: `item-${n}`, project: { number: 2 }, fieldValues: { nodes: itemValues(w.items.get(n)) } }] : [] } } } } });
    }
    if (carsAsked(q)) return carsSaid([]);
    const read = q.match(/issue\(number: (\d+)\) \{ title body createdAt/);
    if (read) {
      const [t, repository] = [trains.find((x) => x.number === Number(read[1])), { nameWithOwner: 'example-owner/example-repo' }];
      return JSON.stringify({ data: { repository: { issue: { title: t.title, body: t.body, createdAt: t.createdAt, repository, subIssues: { nodes: t.cars.map((number) => ({ number, title: `car ${number}`, state: 'OPEN', repository })) } } } } });
    }
    if (q.startsWith('mutation {\n')) {
      const n = Number(q.match(/itemId: "item-(\d+)"/)[1]);
      const option = q.match(/\bt: [^\n]*singleSelectOptionId: "([^"]+)"/)?.[1];
      const number = q.match(/\bc: [^\n]*value: \{ number: (\d+) \}/)?.[1];
      set(n, { ...(option ? { Train: option } : {}), ...(number != null ? { 'Car #': Number(number) } : {}) });
      w.log.push(['item', n, option ?? null, number == null ? null : Number(number)]);
      return '{}';
    }
    if (q.startsWith('mutation { updateProjectV2ItemFieldValue')) {
      const n = Number(q.match(/itemId: "item-(\d+)"/)[1]);
      const option = q.match(/singleSelectOptionId: "([^"]+)"/)[1];
      set(n, option.startsWith('sig-') ? { Signal: option.slice(4) } : { 'Train state': option.slice(3) });
      w.log.push(['field', n, option]);
      return '{}';
    }
    if (args[0] === 'api' && args[1] === 'user') return accountSaid('example-owner');
    if (args[0] === 'api' && args[1] === '--paginate') return commentsSaid(w.comments.get(Number(args[2].match(/issues\/(\d+)\/comments/)[1])) ?? []);
    if (args[0] === 'issue' && args[1] === 'comment') {
      w.comments.set(Number(args[2]), [{ id: 1, login: 'example-owner', body: input }]);
      w.log.push(['comment', Number(args[2])]);
      return COMMENTED;
    }
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 120)}`);
  };
  return w;
}

test('#904 a tick posts a train nobody posted, once, and its verdict is the same', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-904-'));
  try {
    const createdAt = '2026-10-09T08:00:00Z';
    const trains = [
      { number: 9707, title: 'Autopilot train: Before', body: train(9707, { state: 'arrived', version: '0.5.19.', name: 'Before' }), createdAt, cars: [] },
      { number: 9800, title: 'Autopilot train: Night Queue', body: train(9800, { state: 'ready', version: '0.5.20. The train branch is `train/0.5.20`.', name: 'Night Queue' }), createdAt, cars: [9801, 9802] },
      { number: 9900, title: 'Autopilot train: Ambulance 9900', body: train(9900, { state: 'ready', version: '0.5.21.', kind: 'ambulance (🚑💉)', name: 'Ambulance 9900' }), createdAt, cars: [9901] },
    ];
    const w = guardWorld(trains);
    w.options = [{ id: 'o9707', name: '🚅 · 2026-10-13 · Before · v0.5.19 ·', description: 'train #9707', color: 'GRAY' }];
    w.items.set(9707, { 'Train state': 'arrived', Status: 'Done', Version: '0.5.19', Train: 'o9707', 'Car #': 0 });
    w.items.set(9800, { 'Train state': 'ready', Status: 'Todo', Version: '0.5.20' });
    w.items.set(9801, {});
    const noGcloud = () => {
      throw new Error('no gcloud');
    };
    const at = (now, over = {}) =>
      run({
        post: true,
        gh: w.gh,
        gate: () => ({ go: true, text: 'GO' }),
        dir,
        notify: () => true,
        now: new Date(now),
        postImpl: (missing) => postUnposted(missing, { gh: w.gh, board: (n, o) => trainBoard(n, { ...o, tokenImpl: noGcloud, sleep() {}, now: new Date(now) }) }),
        ...over,
      });

    const stepRuns = [];
    const never = (missing) => (stepRuns.push(missing.map((t) => t.number)), []);
    const dry = await run({ gh: w.gh, gate: () => ({ go: true, text: 'GO' }), dir, postImpl: never });
    assert.equal(dry.line, "#9800 🟢 green: Night Queue 0.5.20 may start (the owner's go and all six conditions hold)");
    assert.deepEqual(stepRuns, [], 'a dry run posts nothing');
    assert.deepEqual(w.log, []);
    assert.deepEqual(dry.warnings.filter((x) => /no Train on the board/.test(x)), [
      '#9800 (Night Queue 0.5.20): it has no Train on the board, so Train Guard does not show it (--post puts it there, as `train-board.mjs --train 9800 --post` does)',
      '#9900 (Ambulance 9900 0.5.21): it has no Train on the board, so Train Guard does not show it (--post puts it there, as `train-board.mjs --train 9900 --post` does)',
    ]);

    // 22:30 UTC on the 13th is 00:30 on the 14th in Warsaw: the day both go on the board.
    const first = await at('2026-10-13T22:30:00Z');
    assert.deepEqual([first.outcome, first.train, first.line, first.conditions], [dry.outcome, dry.train, dry.line, dry.conditions], 'the verdict is the tick\'s alone');
    assert.equal(EXIT[first.outcome], 0);
    assert.deepEqual(w.options.map((o) => [o.id, o.name]), [
      ['o9900', '🚑💉 · 2026-10-14 · Ambulance 9900 · v0.5.21 ·'],
      ['o9800', '🚅 · 2026-10-14 · Night Queue · v0.5.20 ·'],
      ['o9707', '🚅 · 2026-10-13 · Before · v0.5.19 ·'],
    ]);
    assert.deepEqual(w.log, [
      ['field', 9800, 'sig-🟢'],
      ['comment', 9800],
      ['options', ['🚅 · 2026-10-14 · Night Queue · v0.5.20 ·', '🚅 · 2026-10-13 · Before · v0.5.19 ·']],
      ['item', 9801, 'o9800', 1],
      ['item-add', 9802],
      ['item', 9802, 'o9800', 2],
      ['item', 9800, 'o9800', 0],
      ['options', ['🚑💉 · 2026-10-14 · Ambulance 9900 · v0.5.21 ·', '🚅 · 2026-10-14 · Night Queue · v0.5.20 ·', '🚅 · 2026-10-13 · Before · v0.5.19 ·']],
      ['item-add', 9901],
      ['item', 9901, 'o9900', 1],
      ['item-add', 9900],
      ['item', 9900, 'o9900', 0],
    ]);
    assert.deepEqual(first.warnings.filter((x) => /this tick put it there/.test(x)), [
      '#9800 (Night Queue 0.5.20): it had no Train on the board, so Train Guard did not show it; this tick put it there, with its 2 cars (`train-board.mjs --train 9800 --post`, #904)',
      '#9900 (Ambulance 9900 0.5.21): it had no Train on the board, so Train Guard did not show it; this tick put it there, with its 1 car (`train-board.mjs --train 9900 --post`, #904)',
    ]);
    assert.ok(summaryOf(first).warnings.some((x) => /this tick put it there/.test(x)), '--json carries it');

    w.log.length = 0;
    const second = await at('2026-10-13T22:40:00Z', { postImpl: never });
    assert.deepEqual(second.unposted, []);
    assert.deepEqual(w.log, [['field', 9900, 'ts-ready']]);
    assert.equal(second.line, dry.line);
    w.log.length = 0;
    for (const now of ['2026-10-14T09:00:00Z', '2026-10-15T23:30:00Z', '2026-10-17T09:00:00Z']) assert.deepEqual((await at(now, { postImpl: never })).unposted, []);
    assert.deepEqual(w.log, []);
    assert.equal(w.options.length, 3);
    assert.deepEqual(stepRuns, [], 'a train that has its Train is never posted again: the step was not run at all');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#904 a posting step that fails changes nothing the signal says, and the next tick finishes it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-904-'));
  try {
    const trains = [
      { number: 9707, title: 'Autopilot train: Before', body: train(9707, { state: 'arrived', version: '0.5.19.', name: 'Before' }), createdAt: '2026-10-09T08:00:00Z', cars: [] },
      { number: 9800, title: 'Autopilot train: Night Queue', body: train(9800, { state: 'ready', version: '0.5.20.', name: 'Night Queue' }), createdAt: '2026-10-09T08:00:00Z', cars: [9801, 9802] },
    ];
    const w = guardWorld(trains);
    w.items.set(9707, { 'Train state': 'arrived', Status: 'Done', Version: '0.5.19' });
    w.items.set(9800, { 'Train state': 'ready', Status: 'Todo', Version: '0.5.20' });
    for (const n of [9801, 9802]) w.items.set(n, {});
    const noGcloud = () => {
      throw new Error('no gcloud');
    };
    const now = new Date('2026-10-13T15:00:00Z');
    const tickWith = (postImpl) => run({ post: true, gh: w.gh, gate: () => ({ go: true, text: 'GO' }), dir, notify: () => true, now, postImpl });
    const through = (gh) => (missing) => postUnposted(missing, { gh, board: (n, o) => trainBoard(n, { ...o, tokenImpl: noGcloud, sleep() {}, now }) });
    const verdict = (r) => [r.outcome, r.train, r.line, r.conditions, EXIT[r.outcome]];
    const dry = await run({ gh: w.gh, gate: () => ({ go: true, text: 'GO' }), dir });

    const refusing = (args, input) => {
      if (String(args.at(-1)).includes('itemId: "item-9802"')) throw new Error('HTTP 502: Bad Gateway');
      return w.gh(args, input);
    };
    const half = await tickWith(through(refusing));
    assert.deepEqual(verdict(half), verdict(dry));
    assert.deepEqual(half.warnings.filter((x) => /Train on the board/.test(x)), ['#9800 (Night Queue 0.5.20): it had no Train on the board, so Train Guard did not show it, and this tick could not put it there (HTTP 502: Bad Gateway); the next tick tries again']);
    assert.deepEqual(w.log.filter((l) => l[0] === 'field' || l[0] === 'comment'), [['field', 9800, 'sig-🟢'], ['comment', 9800]], 'its Signal and its comment were written all the same');
    assert.deepEqual(w.log.filter((l) => l[0] === 'item' || l[0] === 'options'), [['options', ['🚅 · 2026-10-13 · Night Queue · v0.5.20 ·']], ['item', 9801, 'o9800', 1]]);

    w.log.length = 0;
    const finished = await tickWith(through(w.gh));
    assert.deepEqual(finished.unposted.map((t) => t.number), [9800]);
    assert.deepEqual(w.log, [['item', 9802, 'o9800', 2], ['item', 9800, 'o9800', 0]]);
    w.log.length = 0;
    const stepRuns = [];
    assert.deepEqual((await tickWith((missing) => (stepRuns.push(missing), []))).unposted, []);
    assert.deepEqual([w.log, stepRuns], [[], []], 'it has its Train: the step is not run');

    const w2 = guardWorld(trains);
    w2.items.set(9707, { 'Train state': 'arrived', Status: 'Done', Version: '0.5.19' });
    w2.items.set(9800, { 'Train state': 'ready', Status: 'Todo', Version: '0.5.20' });
    const tick2 = (postImpl) => run({ post: true, gh: w2.gh, gate: () => ({ go: true, text: 'GO' }), dir, notify: () => true, now, postImpl });
    const down = () => {
      throw new Error('HTTP 502: Bad Gateway');
    };
    const failed = await tick2((missing) => postUnposted(missing, { gh: down, board: (n, o) => trainBoard(n, { ...o, tokenImpl: noGcloud, sleep() {}, now }) }));
    assert.deepEqual(verdict(failed), verdict(dry));
    assert.ok(failed.warnings.some((x) => /could not put it there \(HTTP 502: Bad Gateway\); the next tick tries again$/.test(x)));
    assert.deepEqual(w2.log.filter((l) => l[0] === 'item' || l[0] === 'options'), []);
    w2.log.length = 0;
    const retried = await tick2((missing) => postUnposted(missing, { gh: w2.gh, board: (n, o) => trainBoard(n, { ...o, tokenImpl: noGcloud, sleep() {}, now }) }));
    assert.deepEqual(retried.unposted.map((t) => t.number), [9800]);
    assert.deepEqual(w2.log.filter((l) => l[0] === 'item').map((l) => l[1]), [9801, 9802, 9800], 'the cars, then the train itself');

    const w3 = guardWorld(trains);
    w3.items.set(9707, { 'Train state': 'arrived', Status: 'Done', Version: '0.5.19' });
    w3.items.set(9800, { 'Train state': 'ready', Status: 'Todo', Version: '0.5.20' });
    const thrown = await run({ post: true, gh: w3.gh, gate: () => ({ go: true, text: 'GO' }), dir, notify: () => true, now, postImpl: down });
    assert.deepEqual(verdict(thrown), verdict(dry));
    assert.equal(thrown.warnings.at(-1), "Train Guard's posting step failed (HTTP 502: Bad Gateway); the next tick tries again");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a tick saying it put a train on the board whose full Train field took no option
test('#2574 a train the full Train field left out is said as not put there', async () => {
  const said = await postUnposted([{ number: 9800, shortName: 'Night Queue', version: '0.5.20' }], { gh: () => '', board: async () => ({ ok: true, numbers: new Map([[9801, 1]]), warning: null, full: true }) });
  assert.equal(said.length, 1);
  assert.match(said[0], /could not put it there \(the Train field is full\); the next tick tries again$/);
});

test('#904 the pages say what the tick does', () => {
  const dispatcher = read('docs/designs/train-dispatcher.md');
  for (const word of ["**Train Guard's posting step (#904).**", '`unposted`', '`postUnposted`', '`POST_BUDGET_MS`', '`trainLast`', '**A train that\n  has its `Train` is never touched**']) assert.ok(dispatcher.includes(word), `train-dispatcher.md: ${word}`);
  const metrics = read('docs/designs/quality-metrics.md');
  for (const word of ['### The date in the label (#904)', '`startFallback`', '**Over midnight the label does not move.**', '`signal.mjs --post`', '`relabel: false`']) assert.ok(metrics.includes(word), `quality-metrics.md: ${word}`);
  assert.ok(dispatcher.includes('(quality-metrics.md#the-date-in-the-label-904)'), 'the dispatcher page links the date');
  assert.ok(metrics.includes('(train-dispatcher.md#6-running-it)') && /^## 6\. Running it$/m.test(dispatcher), 'Train Guard links the step');
  for (const file of ['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md']) assert.ok(read(file).includes('run `node rational-trains/quality/train-board.mjs --train <this issue> --post`'), `${file}: the command`);
  const closeOut = read('.github/ISSUE_TEMPLATE/train-close-out.md');
  assert.match(closeOut, /link it as\s+a sub-issue of the \*\*train\*\* issue/);
  assert.ok(closeOut.includes('`node rational-trains/quality/train-board.mjs --train <train issue> --post`'));
  assert.ok(closeOut.includes('-F sub_issue_id=<id>'));
});
