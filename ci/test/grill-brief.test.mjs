import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { applyEdit, applyFindings, applyRun, GRILL_HEADING, grillComment, grillOf, subjectOf, subjectStore, verdictWord } from '../../train/grill.mjs';
import { briefFiles, codexSignedIn, refusedRow, runnerOf, writeBrief } from '../../train/grill-brief.mjs';
import { lintMakeUp } from '../../train/plan-lint.mjs';
import { planOf } from '../../train/dispatch.mjs';
import { runRow } from '../../cloud-reviewer/codex-run.mjs';
import { rowsWithoutTouches, touchCells } from '../../train/release-queue.mjs';
import { carLines } from '../../train/settings.mjs';
import { promptText } from '../../lib/prompts.mjs';
import { COMMENTED, accountSaid, commentsSaid } from './fixtures/issue-gh.mjs';
import { fakeTracker } from '../../lib/code-host/fake.mjs';

const made = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grill-328-'));
  made.push(dir);
  return dir;
};
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

const table = (rows) => ['| # | car | depends on | touches | developer effort | status |', '|---|---|---|---|---|---|', ...rows.map(([car, touches], i) => `| ${i + 1} | #${car}: car | — | ${touches.map((t) => `\`${t}\``).join(', ')} | | ⏳ |`)].join('\n');
const train = (number, version, state, rows) => ({ number, title: `Autopilot train ${version}`, state, version, body: `**Version:** ${version}. A train.\n\n${table(rows)}\n` });
const TRAINS = [train(490, '0.7.15', 'running', [[491, ['lib/a.mjs']]]), train(510, '0.7.17', 'draft', [[511, ['lib/b.mjs']]]), train(520, '0.7.14', 'arrived', [[521, ['lib/x.mjs']]]), train(600, '0.7.18', 'draft', [[601, ['lib/x.mjs', 'docs/y.md']], [602, ['lib/x.mjs']], [603, ['lib/z.mjs']]])];
const ISSUES = {
  500: { number: 500, title: 'Autopilot train 0.7.16', body: `**Version:** 0.7.16. Refs Discussion #323.\n\n${table([[501, ['lib/c.mjs']], [502, ['lib/d.mjs']]])}\n` },
  ...Object.fromEntries([491, 501, 502, 511, 521, 601, 602, 603].map((n) => [n, { number: n, title: `car ${n}`, body: `The plan of #${n}.` }])),
  700: { number: 700, title: 'a car before it rides', body: 'Its plan.\n\n## Touches\n\n`lib/z.mjs`, `docs/new.md`\n\n## Done when\n\n`lib/never.mjs`' },
};
const reads = {
  issue: (n) => ISSUES[n] ?? assert.fail(`#${n} read`),
  discussion: (n) => ({ number: n, title: `Discussion ${n}`, body: n === 323 ? 'The direction: epics #11 and #12.' : 'A record.' }),
  trains: () => TRAINS,
  epics: () => [11, 12].map((n) => ({ number: n, title: `epic ${n}`, body: 'An epic.' })),
  file: (f) => fs.readFileSync(f, 'utf8'),
};

test('the brief of a train: its cars, the trains formed ahead of it and the decision it cites, read by the plan prompt', () => {
  const out = tmp();
  const { brief, files } = writeBrief(subjectOf('500'), out, reads);
  assert.deepEqual(files, ['ahead-490.md', 'car-501.md', 'car-502.md', 'decision-323.md', 'train.md']);
  assert.match(fs.readFileSync(path.join(brief, 'ahead-490.md'), 'utf8'), /^# #490: Autopilot train 0\.7\.15/);
  assert.equal(fs.readFileSync(path.join(out, 'prompt.txt'), 'utf8'), `${promptText('grill/plan')}\n${brief}\n`);
  fs.writeFileSync(path.join(brief, 'car-999.md'), 'left from another run');
  assert.ok(!writeBrief(subjectOf('500'), out, reads).files.includes('car-999.md'));
});

test("the brief of a car: its train and the formed trains' cars that share a file with it, by plan row or by its own Touches", () => {
  const files = briefFiles(subjectOf('car:601'), reads);
  assert.deepEqual(Object.keys(files).sort(), ['car-602.md', 'subject.md', 'train.md']);
  assert.match(files['car-602.md'], /^Shares with #601: lib\/x\.mjs \(train #600\)\n\n# #602: car 602/);
  assert.match(files['train.md'], /^# #600: /);
  assert.match(files['subject.md'], /^# Car #601: car 601/);
  const loose = briefFiles(subjectOf('car:700'), reads);
  assert.deepEqual(Object.keys(loose).sort(), ['car-603.md', 'subject.md'], 'its Touches section only; an arrived train is no neighbour');
});

test('the brief of a Discussion: the open epics and the formed trains; a plan file and any issue are their own subject', () => {
  const out = tmp();
  const { brief, files } = writeBrief(subjectOf('discussion:323'), out, reads);
  assert.deepEqual(files, ['epic-11.md', 'epic-12.md', 'subject.md', 'train-490.md', 'train-510.md', 'train-600.md']);
  assert.equal(fs.readFileSync(path.join(out, 'prompt.txt'), 'utf8'), `${promptText('grill/subject')}\n${brief}\n`);
  const plan = path.join(out, 'plan.md');
  fs.writeFileSync(plan, 'Do it. See Discussion #9.');
  assert.deepEqual(Object.keys(briefFiles(subjectOf(`plan:${plan}`), reads)).sort(), ['decision-9.md', 'subject.md']);
  assert.deepEqual(Object.keys(briefFiles(subjectOf('issue:603'), reads)), ['subject.md']);
  for (const bad of ['next', 'car:', 'car:0', 'epic:3']) assert.throws(() => subjectOf(bad), /--grill takes/, bad);
});

test('the prompts ask whether an existing tool already does it, and the summary shows such a finding as one', () => {
  for (const name of ['grill/plan', 'grill/subject']) assert.match(promptText(name), /Is there an existing tool or library that already does[^\n]*\[existing tool\]/, name);
  const rows = [{ id: 'G1', title: '#601: TypeSpec does this', tool: true, verdict: 'CONFIRMED', severity: 'P2', applied: true, change: '#601: TypeSpec | named' }];
  const comment = grillComment({ date: '2026-11-04', word: 'GO WITH CHANGES', runner: 'Codex, high', rows });
  assert.match(comment, /^\| G1 🧰 existing tool: #601: TypeSpec does this \| CONFIRMED, P2 \| #601: TypeSpec \\\| named \|$/m);
});

const EDIT = { anchor: 'The plan of #601.', text: 'It reads the old rows too.' };
test('a verified edit is applied once with its marker; a twice-found anchor refuses and says so; a rejected finding changes nothing', () => {
  const once = applyEdit('The plan of #601.\nMore.', EDIT, '2026-11-04');
  assert.equal(once.text, 'The plan of #601.\n\nIt reads the old rows too. <!-- the grill of 2026-11-04, verified -->\nMore.');
  for (const day of ['2026-11-04', '2026-11-05']) assert.deepEqual(applyEdit(once.text, EDIT, day), { text: once.text, done: 'already there' }, day);
  assert.equal(applyEdit('x The plan of #601. y', { ...EDIT, mode: 'replace' }, 'd').text, 'x It reads the old rows too. y <!-- the grill of d, verified -->');
  const findings = [
    { id: 'G1', title: 'old rows', verdict: 'confirmed', severity: 'p1', edit: { ...EDIT, on: '601' }, change: 'the reader added' },
    { id: 'G2', title: 'twice', verdict: 'PARTLY', severity: 'P2', edit: { on: 602, anchor: 'b', text: 'c' } },
    { id: 'G3', title: 'wrong', verdict: 'REJECTED', severity: 'P1', edit: { on: 603, anchor: 'The plan', text: 'never' } },
    { id: 'G4', title: 'small', verdict: 'CONFIRMED', severity: 'P3', edit: { on: 603, anchor: 'The plan', text: 'never' } },
  ];
  const texts = { 601: 'The plan of #601.', 602: 'b and b', 603: 'The plan of #603.' };
  const r = applyFindings(findings, texts, { subject: subjectOf('500'), date: '2026-11-04', allowed: new Set([500, 601, 602, 603]) });
  assert.deepEqual(r.rows.map((x) => [x.id, x.applied, x.change]), [['G1', true, '#601: the reader added'], ['G2', false, 'not applied: its anchor occurs more than once'], ['G3', false, 'none: rejected'], ['G4', false, 'none: P3, a known issue at most']]);
  assert.deepEqual([r.texts[602], r.texts[603]], [texts[602], texts[603]]);
});

// protects: a marked edit leaves every head line and plan row readable (#507)
test("the marker stays out of a head line's value and out of a plan table", () => {
  const head = '**Developer effort:** medium\r\n**Size:** large\r\nThe reason: two readers.\r\n\r\nThe plan.';
  const effort = applyEdit(head, { anchor: '**Developer effort:** medium', text: '**Developer effort:** high', mode: 'replace' }, 'd').text;
  assert.deepEqual(carLines(effort, 507), { set: { developerEffort: 'high', size: { large: true, reason: 'two readers.' } }, refused: [] });
  const size = applyEdit(head, { anchor: '**Size:** large', text: '**Size:** about 60 code lines', mode: 'replace' }, 'd').text;
  assert.deepEqual(carLines(size, 507).set.size, { lines: 60 });

  const plan = `${table([[601, ['lib/x.mjs']], [602, ['lib/y.mjs']], [603, ['lib/z.mjs']]])}\n\nAfter it.`;
  const row = '| 2 | #604: car | — | `lib/w.mjs` | | ⏳ |';
  const added = applyEdit(plan, { anchor: '| #601: car | — | `lib/x.mjs` | | ⏳ |', text: row }, 'd').text;
  assert.deepEqual(touchCells(added), { 601: '`lib/x.mjs`', 602: '`lib/y.mjs`', 603: '`lib/z.mjs`', 604: '`lib/w.mjs`' });
  assert.match(added, /\| #603: car [^\n]*\n<!-- the grill of d, verified -->\n\nAfter it\.$/);
  assert.deepEqual(applyEdit(added, { anchor: '| #601: car | — | `lib/x.mjs` | | ⏳ |', text: row }, 'e'), { text: added, done: 'already there' });
  const noted = applyEdit(plan, { anchor: '`lib/x.mjs` | | ⏳ |', text: '#601 reads the old rows.' }, 'd').text;
  assert.deepEqual(rowsWithoutTouches(noted), []);
  assert.match(noted, /\| #603: car [^\n]*\n\n#601 reads the old rows\. <!-- the grill of d, verified -->\n\nAfter it\.$/);

  const second = { ...EDIT, text: 'It reads the new rows too.' };
  const both = applyEdit(applyEdit('The plan of #601.', EDIT, 'd').text, second, 'd').text;
  for (const edit of [EDIT, second]) assert.equal(applyEdit(both, edit, 'e').done, 'already there', edit.text);
  const rows = applyEdit(added, { anchor: '| #601: car | — | `lib/x.mjs` | | ⏳ |', text: '| 3 | #605: car | — | `lib/v.mjs` | | ⏳ |' }, 'd').text;
  assert.equal(applyEdit(rows, { anchor: '| #601: car | — | `lib/x.mjs` | | ⏳ |', text: row }, 'e').done, 'already there');
  const spaced = applyEdit(plan.replace('⏳ |\n| 2', '⏳ |  \n| 2'), { anchor: '| #601: car | — | `lib/x.mjs` | | ⏳ |', text: row }, 'd').text;
  assert.equal(Object.keys(touchCells(spaced)).length, 4);
});

// protects: [1819-b9ce38] an edit with no text reported as applied, or written as a bare marker (#429)
test('[1819-b9ce38] an edit whose text is empty or missing is refused and leaves the text as it was', () => {
  const once = applyEdit('The plan of #601.\nMore.', EDIT, 'd').text;
  for (const edit of [{ anchor: 'More.', text: '', mode: 'replace' }, { anchor: 'More.', text: '  ' }, { anchor: 'More.' }, { anchor: 'More.', text: null, mode: 'replace' }]) {
    assert.deepEqual(applyEdit(once, edit, 'e'), { text: once, refused: 'its text is empty' }, JSON.stringify(edit));
  }
  const r = applyFindings([{ id: 'G1', title: 'empty', verdict: 'CONFIRMED', severity: 'P1', edit: { on: 601, anchor: 'More.' } }], { 601: once }, { subject: subjectOf('500'), date: 'e', allowed: new Set([500, 601]) });
  assert.deepEqual([r.rows[0].applied, r.rows[0].change, r.texts[601]], [false, 'not applied: its text is empty', once]);
});

const GO = { train: 1900, head: { state: 'draft', stateWord: 'draft', kind: 'standard', version: '0.5.50', kindRefusal: null, shortName: 'G', manual: 'none' }, whatsNew: { found: true, text: 'x' }, lanes: 2, lanesWhy: null, collaborators: [], milestone: 'P', subIssues: [], outside: {}, vehicles: [], prs: [], check: { head: 'f'.repeat(16), stale: [], unplaced: [], version: { main: '0.5.49.0' } }, files: [] };
test("a train's run folder: edits on its cars, one comment whose Verdict plan-lint reads", () => {
  const folder = tmp();
  fs.writeFileSync(path.join(folder, 'answer.md'), '## Findings\n### G1 [P1] #601: old rows\n### G2 [P2] #601: no\n### G3 [P1] #999: elsewhere\n\n## Verdict\nGO WITH CHANGES, because.\n');
  fs.mkdirSync(path.join(folder, 'brief'));
  fs.writeFileSync(path.join(folder, 'brief', 'car-601.md'), 'x');
  const stray = { id: 'G3', title: 'elsewhere', verdict: 'CONFIRMED', severity: 'P1', edit: { ...EDIT, on: 999 } };
  fs.writeFileSync(path.join(folder, 'verified.md'), `\`\`\`json\n${JSON.stringify([{ id: 'G1', title: 'old rows', verdict: 'CONFIRMED', severity: 'P1', edit: { ...EDIT, on: 601 }, change: 'the reader added' }, { id: 'G2', title: 'no', verdict: 'REJECTED', severity: 'P2', edit: null }, stray])}\n\`\`\`\n`);
  const wrote = [];
  const store = { read: (n) => ISSUES[n].body, write: (n, t) => wrote.push([n, t]), comment: () => 'posted' };
  const done = applyRun({ folder, subject: subjectOf('500'), runner: 'Codex, high', date: '2026-11-04', store });
  assert.deepEqual(wrote.map(([n]) => n), [601]);
  assert.equal(done.rows[2].change, 'not applied: #999 is neither the subject nor a car of its brief');
  const again = applyRun({ folder, subject: subjectOf('500'), runner: 'Codex, high', date: '2026-11-04', store: { ...store, read: () => wrote[0][1] } });
  assert.equal(again.comment.split('\n')[2], done.comment.split('\n')[2], 'a second apply reports the same');
  assert.match(done.comment, /^\*\*Verdict:\*\* GO WITH CHANGES: 1 verified P1\/P2 applied, 1 not applied \(G3\), 1 rejected \(Codex, high\)\.$/m);
  assert.equal(grillOf(fakeTracker({ issues: [{ number: 500, comments: [{ id: '1', body: done.comment }] }] }), 500).body, done.comment);
  const body = table([[11, ['a/0.mjs']]]);
  const plan = planOf(body, 1900);
  const cars = { 11: { title: 'car', body: 'A car.', open: true, effort: 'medium', size: { lines: 40 }, refused: [], labels: ['P2', 'rational-trains'], milestone: 'P', onBoard: true, status: 'Todo' } };
  const items = lintMakeUp({ ...GO, body, plan, cars, grill: { body: done.comment } }).sections.find((s) => s.name === 'Before the go').items;
  assert.deepEqual(items.map((i) => `${i.level} ${i.text}`), ['error grilled 2026-11-04: GO WITH CHANGES: 1 verified P1/P2 applied, 1 not applied (G3), 1 rejected (Code… (G3: confirmed at P1 or P2 and not applied): grill the plan again once it is corrected, train-groom step 9']);
  assert.equal(verdictWord('## Verdict\n\n**NO GO**: redo it'), 'NO GO');
});

test('a Discussion is edited and commented on through GraphQL, never as an issue', () => {
  const asked = [];
  const gh = (args) => {
    asked.push(args.join(' '));
    const wrote = /(updateDiscussion|addDiscussionComment)\(/.exec(args.join(' '))?.[1];
    if (wrote) return JSON.stringify({ data: { [wrote]: { discussion: { number: 323 }, comment: { id: 'DC_1', url: 'u' } } } });
    return args.join(' ').includes('discussion(number') ? JSON.stringify({ data: { repository: { discussion: { id: 'D_1', number: 323, title: 't', body: 'The plan of #601.' } } } }) : '{}';
  };
  const store = subjectStore(subjectOf('discussion:323'), gh);
  assert.equal(store.read(323), 'The plan of #601.');
  store.write(323, 'new');
  assert.equal(store.comment(`${GRILL_HEADING}, d`), 'posted');
  assert.deepEqual(asked.filter((a) => a.includes('mutation')).map((a) => a.match(/(updateDiscussion|addDiscussionComment)/)[1]), ['updateDiscussion', 'addDiscussionComment']);
  assert.ok(!asked.some((a) => a.startsWith('issue ')));
});

test('without Codex the grill runs on a fresh, unpersisted session of the given model; with it, through the journal wrapper', () => {
  const subject = subjectOf('car:601');
  const fresh = runnerOf({ subject, folder: '/run', cwd: '/wt', model: 'claude-opus-5-5', codex: false }).argv;
  assert.deepEqual(fresh.slice(0, 4), ['claude', '-p', '--model', 'claude-opus-5-5']);
  for (const flag of ['--no-session-persistence', '--restricted', '--safe-mode']) assert.ok(fresh.includes(flag), flag);
  assert.ok(!fresh.some((f) => /^--(resume|continue|fork-session)$|^-c$|^-r$/.test(f)), 'never the calling session');
  assert.throws(() => runnerOf({ subject, folder: '/run', cwd: '/wt', codex: false }), /--model/);
  assert.deepEqual(runnerOf({ subject, folder: '/run', cwd: '/wt', codex: true }).argv.slice(1), [path.resolve(import.meta.dirname, '../../cloud-reviewer/codex-run.mjs'), '--grill', 'car:601', '--cwd', '/wt']);
  assert.deepEqual([codexSignedIn(() => null), codexSignedIn(() => 'Logged in using ChatGPT')], [false, true]);
});

// protects: [2099-5862c4] a signed-in Codex with a refused sandbox still handed the grill, or its handing-off unrecorded
test("[2099-5862c4] Codex signed in and its sandbox refused: the grill runs on a fresh Claude session at high, says why, and Codex's row reads not run", () => {
  const subject = subjectOf('car:601');
  const line = "Codex's sandbox is refused (bwrap: loopback: Failed RTM_NEWADDR); give /usr/bin/bwrap an AppArmor userns profile (doctor.mjs prints it), then sudo apparmor_parser -r /etc/apparmor.d/bwrap";
  const sandbox = { state: 'refused', refusal: 'bwrap: loopback: Failed RTM_NEWADDR', line };
  const run = runnerOf({ subject, folder: '/run', cwd: '/wt', model: 'claude-opus-5-5', codex: true, sandbox });
  assert.equal(run.who, `claude-opus-5-5, high, a fresh session (${line})`);
  assert.deepEqual(run.argv.slice(0, 6), ['claude', '-p', '--model', 'claude-opus-5-5', '--effort', 'high']);
  assert.throws(() => runnerOf({ subject, folder: '/run', cwd: '/wt', codex: true, sandbox }), /^Error: Codex's sandbox is refused here, so the grill runs on a fresh session of your own model: name it with --model$/);
  assert.equal(runnerOf({ subject, folder: '/run', cwd: '/wt', codex: true, sandbox: { state: 'unknown' } }).who, 'Codex, high', 'only a refusal hands the grill over');
  const row = refusedRow({ subject, head: 'a'.repeat(40), model: 'claude-opus-5-5', runAt: '2026-12-05T10:00:00Z' });
  assert.deepEqual([row.reviewer, row.source, row.pr, row.round, row.gate], ['codex', 'grill', null, null, "not run (Codex's sandbox is refused; the grill ran on claude-opus-5-5, high) on car #601"]);
});

test("a car's or a Discussion's grill row names its subject, never as a train's number", () => {
  const row = (grill, gate = null) => runRow({ source: 'grill', subject: subjectOf(grill), head: 'a'.repeat(40), runAt: '2026-11-04T10:00:00Z', gate });
  assert.deepEqual([row('231').train_issue, row('231').gate], [231, null]);
  assert.deepEqual([row('car:328').train_issue, row('car:328').gate], [null, 'on car #328']);
  assert.deepEqual([row('discussion:323', 'FAIL (empty answer)').train_issue, row('discussion:323', 'FAIL (empty answer)').gate], [null, 'FAIL (empty answer) on discussion #323']);
  assert.equal(runRow({ source: 'grill', train: 231, head: 'a'.repeat(40), runAt: 'x' }).train_issue, 231);
});

test("a plan file's edits stay in the file, whatever issue the verifier names; an issue's comment is keyed by its date", () => {
  const folder = tmp();
  const file = path.join(folder, 'plan.md');
  fs.writeFileSync(file, 'The plan of #601.');
  fs.writeFileSync(path.join(folder, 'answer.md'), '## Findings\n### G1 [P2] t\n\n## Verdict\nGO WITH CHANGES\n');
  fs.writeFileSync(path.join(folder, 'verified.md'), JSON.stringify([{ id: 'G1', title: 't', verdict: 'CONFIRMED', severity: 'P2', edit: { ...EDIT, on: 123 } }]));
  const subject = subjectOf(`plan:${file}`);
  applyRun({ folder, subject, runner: 'r', date: 'd', store: subjectStore(subject, () => assert.fail('no issue is touched')) });
  assert.equal(fs.readFileSync(file, 'utf8'), 'The plan of #601.\n\nIt reads the old rows too. <!-- the grill of d, verified -->');
  const posted = (older) => {
    const asked = [];
    const gh = (args) => (asked.push(args.join(' ')), args[1] === 'user' ? accountSaid('me') : args[0] === 'api' && args.includes('--paginate') ? commentsSaid([{ id: 7, body: `${GRILL_HEADING}, ${older}\n\nold`, login: 'me' }]) : args[1] === 'comment' ? COMMENTED : '');
    return [subjectStore(subjectOf('car:601'), gh).comment(`${GRILL_HEADING}, 2026-11-04\n\nnew`), asked.some((a) => a.includes('PATCH'))];
  };
  assert.deepEqual(posted('2026-11-03'), ['posted', false]);
  assert.deepEqual(posted('2026-11-04'), ['edited', true]);
});
