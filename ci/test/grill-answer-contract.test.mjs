import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { applyRun, GRILL_HEADING, grillResult, readGrill, subjectOf, subjectStore } from '../../train/grill.mjs';
import { writeVerify } from '../../train/grill-brief.mjs';
import { lintMakeUp } from '../../train/plan-lint.mjs';
import { planOf } from '../../train/dispatch.mjs';
import { COMMENTED, accountSaid } from './fixtures/issue-gh.mjs';

const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

const ANSWER = '## Findings\n### G1 [P1] #601: old rows\nEvidence: x\n### G2 [P2] #602: no reader\nEvidence: y\n\n## Known issues\n- None.\n\n## Verdict\nGO WITH CHANGES — two edits.\n';
const BODIES = { 500: 'The train.', 601: 'The plan of #601.', 602: 'The plan of #602. Again: The plan of #602.' };
const editOn = (on, anchor = `The plan of #${on}.`) => ({ on, anchor, mode: 'after', text: 'It reads the old rows too.' });
const G1 = { id: 'G1', title: 'old rows', verdict: 'CONFIRMED', severity: 'P1', edit: editOn(601), change: 'the reader added' };
const G2 = { id: 'G2', title: 'no reader', verdict: 'REJECTED', severity: 'P3', edit: null, change: null };

function runFolder(verified, answer = ANSWER) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'grill-2615-'));
  made.push(folder);
  fs.mkdirSync(path.join(folder, 'brief'));
  for (const c of [601, 602]) fs.writeFileSync(path.join(folder, 'brief', `car-${c}.md`), 'x');
  fs.writeFileSync(path.join(folder, 'answer.md'), answer);
  fs.writeFileSync(path.join(folder, 'verified.md'), typeof verified === 'string' ? verified : JSON.stringify(verified));
  return folder;
}

/** Every write a real run would make goes through this gh: an issue's edit, a comment's post. */
function apply(folder, unread = []) {
  const wrote = [];
  const gh = (args, input) => {
    if (args[0] === 'issue' && args[1] === 'edit') wrote.push([Number(args[2]), input]);
    else if (args[1] === 'comment' || args.includes('PATCH')) wrote.push(['comment']);
    return args[1] === 'user' ? accountSaid('me') : args[1] === 'comment' ? COMMENTED : '';
  };
  const subject = subjectOf('500');
  const store = subjectStore(subject, gh);
  store.read = (n) => (unread.includes(n) ? assert.fail('HTTP 502') : BODIES[n]);
  const go = () => applyRun({ folder, subject, runner: 'Codex, high', date: '2026-12-25', store });
  return { go, wrote };
}

function refusal(verified, answer) {
  const { go, wrote } = apply(runFolder(verified, answer));
  let said = '';
  assert.throws(go, (error) => Boolean((said = error.message)));
  assert.deepEqual(wrote, [], 'nothing is written on a refused answer');
  return said;
}

// protects: [2615-29382e] a finding the verification left out, posted as if the grill had found nothing (integration)
test('[2615-29382e] a finding with no row in the verification is refused by its id, and nothing is written', () => {
  assert.match(refusal([]), /^- G1: the grill's finding has no row\n- G2: the grill's finding has no row$/m);
  assert.match(refusal([G1]), /^- G2: the grill's finding has no row$/m);
  assert.match(refusal([G1, G2, { ...G2, id: 'G7' }]), /^- "G7" is no finding of the grill; its ids: G1, G2$/m);
  assert.match(refusal([G1, G2, { ...G1, verdict: 'REJECTED' }]), /^- G1: a second row; each finding has one$/m);
  for (const bad of ['', 'Both hold.', '{"id": "G1"}']) assert.match(refusal(bad), /^- it is no JSON list of findings/m, bad);
  assert.match(refusal([null, G1, G2]), /^- "" is no finding of the grill/m);
});

// protects: findings in a shape the reader misses, taken for "none" (unit)
test('findings the answer neither lists nor denies are refused; each shape a grill lists them in is read', () => {
  const answer = (findings) => `## Findings\n${findings}\n\n## Known issues\n- G9 [P3] of the last grill\n\n## Verdict\nGO\n`;
  assert.deepEqual(readGrill(answer('### G1 #601: a\n**G2 [P2]** b\n- G3. [P1] c\n#### **G4** d\nG1 again')).ids, ['G1', 'G2', 'G3', 'G4']);
  const odd = [' ### G2 [P2] #602: b', '   #### **G2** c', '> ### G2 d', '### [P2] G2: e', '| G2 | P2 | f |', '- **G2** (P2) g', '  1. G2 #602: h'];
  for (const line of odd) assert.deepEqual(readGrill(answer(`### G1 [P1] #601: a\nG4 of the last grill said so.\n${line}`)).ids, ['G1', 'G2'], line);
  assert.throws(() => readGrill(answer('### G1 [P1] #601: a\n ### [P2] #602: no id')), /^- a finding with no id: "### \[P2\] #602: no id"$/m);
  for (const none of ['None.', '\nNone', '**None.** The plan holds.', 'No P1 or P2 findings.', 'No findings']) assert.deepEqual(readGrill(answer(none)).ids, [], none);
  for (const lost of ['The reader of #601 drops rows.', 'None of the cars waits for #5, which it needs.', '']) assert.throws(() => readGrill(answer(lost)), /"## Findings" neither lists a finding/, lost);
  assert.throws(() => readGrill('## Verdict\nGO\n'), /neither lists a finding/);
});

// protects: [2742-3348d5] a fence quoted inside a fence, or in a list item, ending it too early and showing its text as findings (unit)
test('[2742-3348d5] a fence is closed by its own mark at its own depth, and an inline one opens nothing', () => {
  const answer = (...lines) => ['## Findings', '### G1 [P1] #601: a', ...lines, '### G2 [P2] #602: b', '', '## Verdict', 'GO', ''].join('\r\n');
  const quoted = ['### G99 [P1] #601: quoted', '## Verdict', 'NO GO'];
  for (const lines of [
    ['````markdown', '```', ...quoted, '```', '````'],
    ['```markdown', '> ```', ...quoted, '> ```', '```'],
    ['```markdown', '- an item', '      ```', ...quoted, '      ```', '```'],
    ['- ```markdown', ...quoted, '  ```'],
    ['> ~~~', ...quoted.map((l) => `> ${l}`), '> ~~~'],
    ['~~~', '```', ...quoted, '~~~'],
    ['```one line``` is no fence'],
  ]) assert.deepEqual(readGrill(answer(...lines)), { ids: ['G1', 'G2'], word: 'GO' }, lines.join('\n'));
  assert.throws(() => readGrill(answer('```', ...quoted)), /gives none of the allowed words/, 'a fence never closed hides the verdict, which is refused');
});

// protects: [2615-ac1466] "CONFIRMED." read as no verified edit (integration)
test('[2615-ac1466] a verdict, a severity or a mode outside the allowed words is refused, and the allowed ones are listed', () => {
  const said = refusal([{ ...G1, verdict: 'CONFIRMED.' }, { ...G2, severity: null }]);
  assert.match(said, /^- G1: its verdict is "CONFIRMED\."; allowed: CONFIRMED, PARTLY, REJECTED$/m);
  assert.match(said, /^- G2: its severity is ""; allowed: P1, P2, P3$/m);
  assert.match(refusal([{ ...G1, severity: 'P0' }, G2]), /^- G1: its severity is "P0"; allowed: P1, P2, P3$/m);
  assert.match(refusal([{ ...G1, edit: { ...G1.edit, mode: 'before' } }, G2]), /^- G1: its edit's mode is "before"; allowed: after, replace$/m);
});

// protects: [2615-785a1f] a confirmed P1 or P2 with nothing to apply, said in one table cell (integration)
test('[2615-785a1f] a CONFIRMED or PARTLY P1 or P2 with no edit is refused; a P3 or a rejected finding needs none', () => {
  for (const f of [{ edit: null }, { edit: undefined, verdict: 'PARTLY', severity: 'P2' }, { edit: 'add a line' }, { edit: { ...G1.edit, anchor: '' } }, { edit: { ...G1.edit, text: ' ' } }]) {
    assert.match(refusal([{ ...G1, ...f }, G2]), /^- G1: (CONFIRMED at P1|PARTLY at P2) with no edit: it needs an "edit" with an "anchor" and a "text"$/m, JSON.stringify(f));
  }
  const { go, wrote } = apply(runFolder([{ ...G1, severity: 'P3', edit: null }, G2]));
  assert.match(go().comment, /GO WITH CHANGES: 0 verified P1\/P2 applied, 1 rejected/);
  assert.deepEqual(wrote, [['comment']]);
});

// protects: [2615-39e2f5] a grill whose verdict nobody read, posted as NO VERDICT after its edits were made (integration)
test('[2615-39e2f5] a grill with no readable verdict is refused; its word is read on the heading line and under it', () => {
  const withVerdict = (v) => ANSWER.replace(/## Verdict[\s\S]*$/, v);
  for (const bad of ['', '## Verdict\n', '## Verdict\nThe plan holds.\n', '## Verdict\n<One line: GO, GO WITH CHANGES or NO GO>\n']) {
    const said = refusal([G1, G2], withVerdict(bad));
    assert.match(said, /^- its "## Verdict" gives none of the allowed words: GO, GO WITH CHANGES, NO GO$/m, bad);
    assert.ok(!said.includes('NO VERDICT'));
  }
  for (const [v, word] of [['## Verdict: NO GO', 'NO GO'], ['## Verdict\n\n**GO WITH CHANGES**: two', 'GO WITH CHANGES'], ['## Verdict\ngo', 'GO']]) assert.equal(readGrill(withVerdict(v)).word, word, v);
});

function grillItems(body, { kind = 'standard', state = 'draft' } = {}) {
  const table = '| # | car | depends on | touches | developer effort | status |\n|---|---|---|---|---|---|\n| 1 | #11: car | — | `a/0.mjs` | | ⏳ |';
  const cars = { 11: { title: 'car', body: 'A car.', open: true, effort: 'medium', size: { lines: 40 }, refused: [], labels: ['P2', 'rational-trains'], milestone: 'P', onBoard: true, status: 'Todo' } };
  const head = { state, stateWord: state, kind, version: kind === 'standard' ? '0.5.50' : '0.5.49.1', kindRefusal: null, shortName: 'G', manual: 'none' };
  const facts = { train: 1900, head, whatsNew: { found: true, text: 'x' }, lanes: 2, lanesWhy: null, body: table, plan: planOf(table, 1900), collaborators: [], milestone: 'P', subIssues: [], cars, outside: {}, vehicles: [], prs: [], check: { head: 'f'.repeat(16), stale: [], unplaced: [], version: { main: '0.5.49.0' } }, files: [] };
  const r = lintMakeUp({ ...facts, grill: body && { body } });
  return r.sections.find((s) => s.name === 'Before the go').items.map((i) => `${i.level} ${i.text}`);
}

// protects: [2615-4b1bdf] a confirmed P1 or P2 left out of the plan, said in one table cell alone (integration)
test('[2615-4b1bdf] each confirmed P1 or P2 that was not applied is named in the verdict line, whatever the reason, and the lint is red on it', () => {
  const cases = [
    [editOn(601, 'Not there.'), 'its anchor is not in the text'],
    [editOn(602), 'its anchor occurs more than once'],
    [editOn(999), '#999 is neither the subject nor a car of its brief'],
    [editOn(500, 'The train.'), '#500 could not be read'],
  ];
  for (const [edit, why] of cases) {
    const { go } = apply(runFolder([G1, { ...G2, verdict: 'PARTLY', severity: 'P2', edit }]), [500]);
    const { comment } = go();
    assert.match(comment, /^\*\*Verdict:\*\* GO WITH CHANGES: 1 verified P1\/P2 applied, 1 not applied \(G2\), 0 rejected \(Codex, high\)\.$/m, why);
    assert.ok(comment.includes(`| PARTLY, P2 | not applied: ${why} |`), why);
    assert.match(grillItems(comment)[0], /^error grilled 2026-12-25: .*\(G2: confirmed at P1 or P2 and not applied\)/);
  }
});

const posted = (verdict, ...rows) => `${GRILL_HEADING}, 2026-12-10\n\n${verdict}\n\n| finding | verdict | change |\n|---|---|---|\n${rows.join('\n')}`;
const OK = '| G1 #11: a \\| b | CONFIRMED, P1 | #11: the reader added |';

// protects: [2615-bba6b5] a NO GO read as ✅, and no grill read at all on a cart or an Ambulance (unit)
test('[2615-bba6b5] the lint is red on NO GO, on a finding not applied and on an unreadable verdict, on every kind; a train that has run is not judged', () => {
  const red = [
    [posted('**Verdict:** NO GO: 1 verified P1/P2 applied, 0 rejected (Codex, high).', OK), 'the plan must be redone'],
    [posted('**Verdict:** NO VERDICT: 0 verified P1/P2 applied, 0 rejected (Codex, high).', OK), 'its verdict is none of GO, GO WITH CHANGES and NO GO'],
    [posted('It went well.', OK), 'its verdict is none of GO, GO WITH CHANGES and NO GO'],
    [posted('**Verdict:** GO: 0 verified P1/P2 applied, 0 rejected (Codex, high).', OK, '| G5 b | CONFIRMED, P2 | not applied: its anchor is not in the text |'), 'G5: confirmed at P1 or P2 and not applied'],
  ];
  for (const kind of ['standard', 'cart', 'ambulance']) {
    for (const [body, why] of red) {
      const [item, ...rest] = grillItems(body, { kind });
      assert.ok(item.startsWith('error grilled 2026-12-10: ') && item.includes(`(${why})`), `${kind}: ${item}`);
      assert.deepEqual(rest, []);
      assert.deepEqual(grillItems(body, { kind, state: 'running' }), []);
    }
  }
  assert.deepEqual(grillItems(null, { kind: 'cart' }), []);
});

// protects: [2615-09179f] a grill that was fine before, refused or read ❌ by the new contract (integration)
test('[2615-09179f] a well-formed grill gives the same edits, comment and ✅; an older comment is red only for what it says went wrong', () => {
  const lower = [{ ...G1, verdict: 'confirmed', severity: 'p1' }, G2];
  for (const verified of [[G1, G2], lower, `\`\`\`json\n${JSON.stringify([G1, G2])}\n\`\`\`\n`]) {
    const { go, wrote } = apply(runFolder(verified));
    const { comment } = go();
    assert.deepEqual(wrote, [[601, 'The plan of #601.\n\nIt reads the old rows too. <!-- the grill of 2026-12-25, verified -->'], ['comment']]);
    assert.equal(comment, `${GRILL_HEADING}, 2026-12-25\n\n**Verdict:** GO WITH CHANGES: 1 verified P1/P2 applied, 1 rejected (Codex, high).\n\n| finding | verdict | change |\n|---|---|---|\n| G1 old rows | CONFIRMED, P1 | #601: the reader added |\n| G2 no reader | REJECTED | none: rejected |`);
    assert.deepEqual(grillItems(comment), ['ok grilled 2026-12-25: GO WITH CHANGES: 1 verified P1/P2 applied, 1 rejected (Codex, high).']);
  }
  const none = apply(runFolder([], '## Findings\nNone.\n\n## Verdict\nGO — it holds.\n')).go().comment;
  assert.deepEqual(grillItems(none, { kind: 'cart' }), ['ok grilled 2026-12-25: GO: 0 verified P1/P2 applied, 0 rejected (Codex, high).']);
  const older = [
    '| G2 b | PARTLY, P3 (the grill\'s P1) | not applied: a known issue |',
    '| G3 c | REJECTED | none: not applied elsewhere either |',
    '| G4 d | confirmed (P2) | no edit: the branch has it already |',
    '| G5 not applied before | CONFIRMED by experiment, **P1** | #11: restated |',
    '| — | — | — |',
  ];
  assert.deepEqual(grillResult(posted('**Verdict:** GO WITH CHANGES. 2 applied, 2 not applied (P3 and rejected).', OK, ...older)), { said: 'GO WITH CHANGES. 2 applied, 2 not applied (P3 and rejected).', word: 'GO WITH CHANGES', missed: [] });
  assert.deepEqual(grillResult(posted('**Verdict:** GO', '| #1995 G1: x | CONFIRMED, P1 | none: no verified edit |', '| a long one | partly (P2) | not applied: gone |')).missed, ['G1', 'a long one']);
});

// protects: a refused verification run again on the same prompt, or fed the faults of an earlier grill's answer (integration)
test('the verification that runs again is told what the refused answer broke; an answer nobody can verify stops before it', () => {
  const folder = runFolder([G1, { ...G2, verdict: 'NO' }]);
  const { prompt } = writeVerify(folder);
  const paths = `${path.join(folder, 'brief')}\n${path.join(folder, 'answer.md')}\n`;
  assert.ok(fs.readFileSync(prompt, 'utf8').endsWith(`refused whole:\n- G2: its verdict is "NO"; allowed: CONFIRMED, PARTLY, REJECTED\nGive the whole list again, with that corrected.\n${paths}`));
  fs.utimesSync(path.join(folder, 'verified.md'), new Date(0), new Date(0));
  assert.ok(!fs.readFileSync(writeVerify(folder).prompt, 'utf8').includes('refused whole:\n'), "an earlier grill's verification");
  fs.writeFileSync(path.join(folder, 'answer.md'), '## Findings\nNone.\n');
  assert.throws(() => writeVerify(folder), /answer\.md\) does not hold[\s\S]*Run the grill again/);
  fs.rmSync(path.join(folder, 'answer.md'));
  assert.throws(() => writeVerify(folder), /^Error: no grill answer at .*: run the grill first$/);
});
