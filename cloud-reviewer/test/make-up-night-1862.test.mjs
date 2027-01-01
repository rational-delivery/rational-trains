import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { INFRA, scan, TRAIN_LINES, withoutCode, withoutComments } from '../../train/night-hazards.mjs';
import { criticalPath, lintMakeUp } from '../../train/plan-lint.mjs';
import { makeUpOf, planOf } from '../../train/dispatch.mjs';
import { lanesWhy } from '../../train/head-lines.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';
import { issueGh } from '../../ci/test/fixtures/issue-gh.mjs';

const root = productRoot();
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// Built at run time, piece by piece, so no scanner sees a literal credential in this file.
const TOKEN = `${['gh', 'p_'].join('')}${'A1'.repeat(18)}`;
const levels = (hazards) => hazards.map((h) => h.level);
const car = (body, o = {}) => scan(body, { kind: 'car', collaborators: ['collab-one'], ...o });

// protects: a closing keyword in a car or the train is a ❌ naming its line, in every form GitHub closes on
test('#1862 a closing keyword', () => {
  for (const said of ['Closes #12', 'fixes #12', 'Resolved: #12', 'fixed owner/repo#12', 'closes https://github.com/o/r/issues/12']) {
    const found = scan(`Intro.\n\nThis ${said} for good.`, { kind: 'train' });
    assert.deepEqual(levels(found), ['error'], said);
    assert.match(found[0].text, /^line 3: a closing keyword, ".*#?12"/, said);
  }
  assert.deepEqual(car('Refs #12. Car of #1751. Prefixes #12, fixed in #12.'), []);
  assert.deepEqual(car('The rule: `closes #12` is refused.\n\n```\nfixes #12\n```'), []);
  assert.deepEqual(car('An example:\n\n    closes #12\n    **State:** ready\n\twith @who'), []);
  assert.deepEqual(levels(car('- a list\n    - fixes #12')), ['error']);
  assert.deepEqual(car('<!-- closes #12 -->'), []);
});

test('#1862 a secret, through the brief check', () => {
  for (const kind of ['car', 'train']) {
    const found = scan(`one\nthe key: ${TOKEN}\n<!-- ${TOKEN} -->`, { kind, collaborators: [] });
    assert.deepEqual(found.map((h) => h.text.slice(0, 31)), ['line 2: a secret (GitHub token)', 'line 3: a secret (GitHub token)'], kind);
    assert.ok(found.every((h) => h.level === 'error' && !h.text.includes(TOKEN.slice(4, 14))));
  }
  assert.match(read(`${systemPrefix()}train/night-hazards.mjs`), /import \{ findSecrets \} from '\.\/brief-check\.mjs';/);
});

test("#1862 a train's own line in a car", () => {
  for (const name of TRAIN_LINES) {
    const found = car(`Intro.\n**${name}:** x`);
    assert.deepEqual(levels(found), ['error'], name);
    assert.match(found[0].text, new RegExp(`^line 2: the train's own \\*\\*${name}:\\*\\* line, in a car`));
  }
  assert.deepEqual(levels(car('**Version**: 0.5.1')), ['error'], 'the colon outside the bold');
  assert.match(car('- [ ] **Lanes: 3**')[0].text, /^line 1: a go box/);
  const go = car("## Before the start: the owner's go\n\n- [x] **Authority** as below.\n- [ ] Models\n\n## Done when\n\n- [ ] **Bold** item");
  assert.deepEqual(go.map((h) => h.text.slice(0, 16)), ['line 3: a go box', 'line 4: a go box'], 'only the boxes under the go heading');
  assert.deepEqual(car('- [ ] The lanes section: a test.\n- [ ] the `**State:**` line'), [], 'an ordinary Done-when box');
  assert.deepEqual(car('- [ ] **Fixed list.** x\n- [ ] **Neutrality.** y\n- [ ] **No call to action.** z'), []);
  const blocks = car('**Blocks:** next train');
  assert.deepEqual([levels(blocks), blocks[0].text.slice(0, 22)], [['warn'], 'line 1: **Blocks:**, w']);
  assert.deepEqual(scan('**State:** running\n- [x] **Authority** as below.\n**Blocks:** next train', { kind: 'train' }), []);
  assert.deepEqual(car('```\n**State:** ready\n- [ ] **Go**\n```\n<!--\n**Version:** 1.\n-->'), []);
});

// protects: a bare `@login` that is not a collaborator is a ❌, once per login
test('#1862 a bare @login', () => {
  const found = car('Ask @someone-else, and @someone-else again; @Collab-One knows.');
  assert.deepEqual([levels(found), found[0].text], [['error'], 'line 1: a bare `@someone-else`, not a collaborator: GitHub notifies whoever owns the name (put it in backticks, or drop the @)']);
  assert.match(car('pnpm --filter @acme/app dev')[0].text, /`@acme`/);
  assert.deepEqual(car('Mail dev@example.com; `pnpm --filter @acme/app`; https://x.com/@who; <!-- @who -->'), []);
  assert.deepEqual(levels(car('Ask @who.', { collaborators: null })), ['warn']);
  assert.match(car('Ask @who.', { collaborators: null })[0].text, /not checked: the collaborators could not be read$/);
});

test('#1862 an infrastructure command with no prohibition', () => {
  const samples = {
    '`deploy.sh`': 'run `deploy.sh` once',
    '`setup.sh`': 'then `rational-trains/quality/setup.sh --tables`',
    'a `gcloud` write': 'gcloud run services update x',
    'a `bq` write': 'bq --project_id=p mk dataset',
    'an IAM grant': 'grant roles/bigquery.dataEditor to the account',
    'a migration apply': 'supabase db push to dev',
    'a deploy': 'supabase functions deploy probe',
  };
  assert.deepEqual(Object.keys(samples), INFRA.map(([name]) => name));
  for (const [name, text] of Object.entries(samples)) {
    const found = car(`## What\n\n${text}.`);
    assert.deepEqual(levels(found), ['warn'], name);
    assert.ok(found[0].text.startsWith(`it names ${name} and says nowhere`), found[0].text);
  }
  assert.deepEqual(car('Then `setup.sh --tables`.\n\n**Never run** `setup.sh`: the tail is manual.'), []);
  assert.deepEqual(car('Then `deploy.sh`. Do not run it.'), []);
  assert.deepEqual(car('bq query "SELECT 1"; gcloud builds submit; gcloud run services describe x'), [], 'reads only');
  assert.deepEqual(levels(car('bq query "insert into d.t values (1)"')), ['warn'], 'SQL is any case (Kimi K1 on #1985)');
  assert.deepEqual(scan('the release runs `deploy.sh`', { kind: 'train', collaborators: [] }), []);
  assert.match(car('`deploy.sh` and `setup.sh`')[0].text, /^it names `deploy\.sh`, `setup\.sh` and says/);
});

test('#1862 a tool line inside a comment is no hazard', () => {
  const template = ['<!-- Optional:', '**Weekly window:** ignored', 'run `deploy.sh` with @stranger, closes #9', '- [ ] **Go**', '-->', 'Fixes #9'].join('\n');
  assert.deepEqual(car(template).map((h) => h.text.slice(0, 26)), ['line 6: a closing keyword,']);
  assert.deepEqual(car('text <!-- **State:** x\n`deploy.sh` closes #9'), [], 'an unclosed comment hides the rest');
  assert.equal(withoutComments('a <!-- b\nc --> d').split('\n').length, 2);
  assert.equal(withoutCode('a `b` c\n```\nd\n```\ne'), 'a     c\n   \n \n   \ne');
});

const after = (code) => car(`${code}\n\nFixes #12 after it.`).map((h) => h.text.slice(0, 26));

test("#1993 a list item's fence closes at its indent", () => {
  assert.deepEqual(after('10. ```sh\n    fixes #1\n    ```'), ['line 5: a closing keyword,']);
  assert.deepEqual(after('```\n    ```\nfixes #1\n```'), ['line 6: a closing keyword,'], 'a deeper fence inside a bare one does not close it');
  assert.deepEqual(levels(car('```\r\nfixes #1\r\n```\r\n\r\nFixes #12\r\n')), ['error'], 'a body saved with CRLF line ends (Sonnet S1 on #1994)');
});

test('#1993 a comment opener in code hides nothing', () => {
  assert.deepEqual(after('Write `<!--` to open one.'), ['line 3: a closing keyword,'], 'in a code span');
  assert.deepEqual(after('```html\n<!--\n```'), ['line 5: a closing keyword,'], 'in a fence');
  assert.deepEqual(after('Intro.\n\n    <!-- example'), ['line 5: a closing keyword,'], 'on an indented line');
  assert.deepEqual(after('<!--\n```\n-->'), ['line 5: a closing keyword,'], 'a fence inside a comment opens nothing');
  assert.deepEqual(after('<!-- a --> `b` <!-- c\nd -->'), ['line 4: a closing keyword,']);
  assert.equal(withoutComments('x <!-- a --> `<!--` y'), 'x            `<!--` y');
});

function factsOf(rows, extra = {}) {
  const body = `| # | car | depends on | touches | developer effort | status |\n|---|---|---|---|---|---|\n${rows.map(([n, c, dep, t]) => `| ${n} | #${c}: car | ${dep} | ${t} | | ⏳ |`).join('\n')}\n\n## What's new\n\n<placeholder>\n`;
  const plan = planOf(body, 1900);
  return {
    train: 1900,
    head: { state: 'draft', stateWord: 'draft', kind: 'standard', version: '0.5.50', kindRefusal: null, shortName: 'Night', manual: 'none.' },
    whatsNew: { found: true, text: 'Words.' },
    lanes: 3,
    milestone: 'Phase 5',
    plan,
    subIssues: plan.order.map((number) => ({ number, open: true })),
    cars: Object.fromEntries(plan.order.map((c) => [c, { title: `car ${c}`, open: true, effort: 'high', size: { lines: 90 }, refused: [], labels: ['P2', 'rational-trains'], milestone: 'Phase 5', onBoard: true, status: 'Todo' }])),
    vehicles: [],
    prs: [],
    check: { head: 'abc', stale: [], unplaced: [], version: { main: '0.5.49.0' } },
    files: ['rational-trains/train/a.mjs', 'rational-trains/cloud-reviewer/test/render-947.test.mjs'],
    ...extra,
  };
}
const section = (r, name) => r.sections.find((s) => s.name === name)?.items ?? null;
const withBodies = (f, bodies, extra = {}) => ({ ...f, body: bodies.train ?? '', collaborators: ['collab-one'], ...extra, cars: Object.fromEntries(Object.entries(f.cars).map(([c, v]) => [c, { ...v, body: bodies[c] ?? '' }])) });

test('#1862 the Night hazards section of the make-up', () => {
  const f = factsOf([[1, 11, '—', '`rational-trains/train/a.mjs`'], [2, 12, '#11', '`a/b.mjs`'], [3, 13, '#12', '`c/d.mjs`']]);
  assert.equal(section(lintMakeUp(f), 'Night hazards').length, 0, 'no bodies, no section items');
  const clean = lintMakeUp(withBodies(f, { train: 'A train.', 11: 'A car.' }));
  assert.deepEqual(section(clean, 'Night hazards').map((i) => i.level), ['ok']);
  assert.match(section(clean, 'Night hazards')[0].text, /its 3 open cars:/);
  const red = lintMakeUp(withBodies(f, { train: 'Closes #5', 11: '**State:** ready', 12: 'run `deploy.sh`', 13: `${TOKEN}` }, {}));
  assert.equal(red.ready, false);
  const said = section(red, 'Night hazards').map((i) => `${i.level} ${i.text}`);
  const want = [/^error the train: line 1: a closing keyword/, /^error #11: line 1: the train's own \*\*State:\*\* line/, /^warn #12: it names `deploy\.sh`/, /^error #13: line 1: a secret \(GitHub token\)/];
  assert.equal(said.length, want.length, said.join('\n'));
  want.forEach((re, i) => assert.match(said[i], re));
  const warned = lintMakeUp(withBodies(f, { 12: 'run `deploy.sh`' }));
  assert.equal(warned.ready, true);
  const closed = withBodies(f, { 11: '**State:** ready' });
  closed.cars[11].open = false;
  assert.equal(lintMakeUp(closed).ready, true, 'a closed car has merged');
  const stranger = withBodies(f, { 11: 'Ask @who.' }, { collaborators: null });
  assert.deepEqual(section(lintMakeUp(stranger), 'Night hazards').map((i) => i.level), ['warn']);
});

// protects: the longest `depends on` chain, printed beside the width, for a running train too
test('#1862 the critical path', () => {
  assert.deepEqual(criticalPath([1, 2, 3, 4, 5], { 2: [1], 3: [1], 4: [3], 5: [] }), [1, 3, 4]);
  assert.deepEqual(criticalPath([1, 2], {}), [1]);
  assert.deepEqual(criticalPath([2, 3], { 2: [1], 3: [2] }), [2, 3], 'a car outside the set is no link');
  const f = factsOf([[1, 11, '—', '`a/x.mjs`'], [2, 12, '#11', '`b/y.mjs`'], [3, 13, '—', '`c/z.mjs`']]);
  const lanes = section(lintMakeUp(f), 'Lanes');
  assert.deepEqual(lanes.map((i) => i.level), ['warn', 'info']);
  assert.equal(lanes[1].text, 'the critical path: 2 cars (#11 → #12)');
  assert.deepEqual(lintMakeUp(f).lanes.critical, [11, 12]);
  const running = section(lintMakeUp({ ...f, head: { ...f.head, state: 'running' } }), 'Lanes');
  assert.deepEqual(running.map((i) => i.level), ['info', 'info']);
});

test('#1862 Lanes below 3 with no reason', () => {
  const f = factsOf([[1, 11, '—', '`a/x.mjs`'], [2, 12, '—', '`b/y.mjs`'], [3, 13, '—', '`c/z.mjs`']]);
  const warn = (extra) => section(lintMakeUp({ ...f, ...extra }), 'Lanes').filter((i) => i.level === 'warn').map((i) => i.text);
  assert.deepEqual(warn({ lanes: 2, lanesWhy: null }), ['**Lanes: 2** with no reason in the box: 3 is the default (#1775); say why fewer, on a `Why:` line under it (train-groom, step 3)']);
  assert.equal(lintMakeUp({ ...f, lanes: 1, lanesWhy: null }).ready, true);
  assert.deepEqual(warn({ lanes: 2, lanesWhy: 'the cars share the views' }), []);
  assert.deepEqual(warn({ lanes: 3, lanesWhy: null }), []);
  assert.deepEqual(warn({ lanes: 2 }), []);
  assert.deepEqual(warn({ lanes: 2, lanesWhy: null, head: { ...f.head, state: 'running' } }), []);
});

test('#1862 lanesWhy reads the Lanes box', () => {
  const box = '- [ ] **Lanes: 2** (#615, #971, #1775), how many cars may be developed at the same time.';
  assert.equal(lanesWhy(box), null);
  assert.equal(lanesWhy(`${box}\n- [ ] **Closing a finished conductor** (#779)`), null);
  assert.equal(lanesWhy(`${box}\n  Why: the cars share the views.`), 'the cars share the views.');
  assert.equal(lanesWhy(`${box}\n  **Why:** one test file.`), 'one test file.');
  assert.equal(lanesWhy('- [x] **Lanes: 1, the gate itself** (#615)'), 'the gate itself');
  assert.equal(lanesWhy(`${box} Why: money.`), 'money.');
  assert.equal(lanesWhy(`${box}\n<!-- Why: a note -->`), null);
  assert.equal(lanesWhy('no box'), null);
});

test('#1862 a chain held only by a shared test file', () => {
  const lint = (rows) => section(lintMakeUp(factsOf(rows)), 'Lanes').filter((i) => i.level === 'warn' && i.text.includes(' waits on ')).map((i) => i.text);
  assert.deepEqual(lint([[1, 11, '—', '`render-947.test.mjs`, `x/a.mjs`'], [2, 12, '#11', '`rational-trains/cloud-reviewer/test/render-947.test.mjs`, `y/b.mjs`'], [3, 13, '—', '`z/c.mjs`']]), [
    '#12 waits on #11, and the two share only test files (`rational-trains/cloud-reviewer/test/render-947.test.mjs`, `render-947.test.mjs`): if that is the chain\'s only reason, another order may shorten the critical path',
  ]);
  assert.deepEqual(lint([[1, 11, '—', '`test/a.test.mjs`, `rational-trains/train/a.mjs`'], [2, 12, '#11', '`test/a.test.mjs`, `rational-trains/train/a.mjs`'], [3, 13, '—', '`z/c.mjs`']]), [], 'a source file shared too');
  assert.deepEqual(lint([[1, 11, '—', '`x/a.mjs`'], [2, 12, '#11', '`y/b.mjs`'], [3, 13, '—', '`z/c.mjs`']]), [], 'a chain for another reason');
});

test('#1862 makeUpOf: bodies, the Lanes reason and the collaborators', () => {
  const body = `**Kind:** standard\n**Version:** 0.5.50.\n**State:** draft\n\n- [ ] **Lanes: 2**\n  Why: one file.\n\n| # | car | depends on | touches | developer effort | status |\n|---|---|---|---|---|---|\n| 1 | #11: car | — | \`a/x.mjs\` | | ⏳ |\n`;
  const node = { number: 11, title: 'car 11', state: 'OPEN', body: 'Car body.', milestone: { title: 'Phase 5' }, labels: { nodes: [] }, projectItems: { nodes: [] } };
  const stub = (collaborators) => (args) => {
    if (args[0] === 'pr') return '[]';
    if (args[0] === 'api' && String(args[1]).endsWith('/collaborators')) return collaborators();
    // #2216: readAll over REST, an empty board.
    const rest = restTrains({ items: [node] })(args) ?? issueGh(args, (n) => (n === 1900 ? { number: 1900, title: 'Autopilot train: Night 0.5.50', body, milestone: { title: 'Phase 5' }, subIssues: { nodes: [node] } } : null));
    if (rest != null) return rest;
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 120)}`);
  };
  const repo = { head: () => 'f'.repeat(40), files: () => ['a/x.mjs'], resolve: () => 'e'.repeat(40), behind: () => 0, dateOf: () => null, changes: () => [], recent: () => [], version: () => '0.5.49.0' };
  const f = makeUpOf(1900, { gh: stub(() => 'collab-one\nsomeone\n'), repo });
  assert.deepEqual([f.body, f.cars[11].body, f.lanes, f.lanesWhy, f.collaborators], [body, 'Car body.', 2, 'one file.', ['collab-one', 'someone']]);
  const failed = makeUpOf(1900, { gh: stub(() => { throw new Error('HTTP 403'); }), repo });
  assert.equal(failed.collaborators, null);
});

test('#1862 the skill and the page', () => {
  for (const file of [`${systemPrefix()}skills/train-groom/SKILL.md`, '.claude/skills/train-groom/SKILL.md']) {
    const skill = read(file);
    assert.match(skill.replace(/\s+/g, ' '), /second path writing a journal table says which path is the one writer during the switch/, file);
    assert.match(skill, /\| \*\*3\*\* \|[^\n]*\n {0,4}\| \*\*2\*\* \|[^\n]*\n {0,4}\| \*\*1\*\* \|/, file);
    assert.match(skill, /Night hazards/, file);
  }
  assert.equal(read(`${systemPrefix()}skills/train-groom/SKILL.md`), read('.claude/skills/train-groom/SKILL.md'));
  const page = read('docs/designs/train-dispatcher.md');
  assert.match(page, /^- \*\*Night hazards\*\* \(#1862\)/m);
  assert.match(page, /critical path/);
});
