// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { cyclesOf, filesNamed, freshMakeUp, lintMakeUp, makeUpComment, MARK, postMakeUp, reachOf, SIZE_ENFORCED, touchesShare, widest } from '../../train/plan-lint.mjs';
import { carLines } from '../../train/settings.mjs';
import { gitRepo, makeUpRefusal } from '../../train/plan-check.mjs';
import { makeUpOf, planOf } from '../../train/dispatch.mjs';
import { FIELDS, setState, STATES } from '../../train/signal.mjs';
import { touchCells } from '../../train/release-queue.mjs';
import { whatsNewOf } from '../../train/train-release.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { productLabel } from '../../lib/product.mjs';
import { NO_LINE, SYSTEM_LINE } from '../../train/versions.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';
import { COMMENTED, accountSaid, commentsSaid, issueGh, issueSaid } from '../../ci/test/fixtures/issue-gh.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const BEFORE = fs.readFileSync(path.join(here, 'fixtures/train-1420-before-inspection.md'), 'utf8');
const LINT = path.join(systemRoot(), 'train/plan-lint.mjs');
const PROD = productLabel();
const CHAINED = BEFORE.replace('| #1418 | `rational-trains/cloud-reviewer/car-report.mjs`', '| #1029 (`check-views.mjs`) | `rational-trains/cloud-reviewer/car-report.mjs`')
  .replace('| #1418 | `rational-trains/quality/views/review_runs_facts.sql`', '| #1007 (`check-views.mjs`) | `rational-trains/quality/views/review_runs_facts.sql`')
  .replace('| #1418 | `rational-trains/cloud-reviewer/lib/prompt.mjs`', '| #1380 | `rational-trains/cloud-reviewer/lib/prompt.mjs`')
  .replace('heartbeat file | — |', 'heartbeat file | #1419 |')
  .replace('version live · cars) | — |', 'version live · cars) | #1215 |');

const car = (title, over = {}) => ({ title, open: true, effort: 'medium', size: { lines: 90 }, refused: [], labels: ['P2', 'rational-trains'], milestone: 'Phase 5', onBoard: true, status: 'Todo', ...over });

function factsOf(body, { cars = {}, subIssues = null, vehicles = [], prs = [], outside = {}, stale = [], unplaced = [], train = 1420, head = {} } = {}) {
  const plan = planOf(body, train);
  return {
    train,
    title: 'Autopilot train: Honest Numbers 0.5.27',
    head: { state: 'draft', stateWord: 'draft', kind: 'standard', kindWord: 'standard', version: '0.5.27', kindRefusal: null, shortName: 'Honest Numbers. It is the label', manual: 'none for Owner.', ...head },
    whatsNew: { found: /^## What's new$/m.test(body), text: null },
    lanes: 2,
    milestone: 'Phase 5',
    plan,
    subIssues: subIssues ?? plan.order.map((number) => ({ number, open: true })),
    cars: Object.fromEntries(plan.order.map((c) => [c, car(`car ${c}`, cars[c])])),
    outside,
    vehicles,
    prs,
    check: { head: '50eb554e00000000', stale, unplaced, version: { main: '0.5.26.0' } },
    files: [],
  };
}

const errorsOf = (r) => r.sections.flatMap((s) => s.items).filter((i) => i.level === 'error').map((i) => i.text);
const levelsOf = (r, name) => r.sections.find((s) => s.name === name).items.map((i) => i.level);

test('#1422 #1420 before the inspection: three effort lines and three shared files', () => {
  const r = lintMakeUp(factsOf(BEFORE, { cars: { 1029: { effort: null }, 1007: { effort: null }, 935: { effort: null } } }));
  assert.equal(r.ready, false);
  const errors = errorsOf(r);
  for (const c of [1029, 1007, 935]) assert.ok(errors.some((e) => e.startsWith(`#${c} (car ${c}): no **Developer effort:** line`)), `#${c}: ${errors.join('\n')}`);
  const shared = errors.filter((e) => e.includes('no `depends on` chain'));
  assert.deepEqual(shared.map((e) => e.match(/^(.*?): #(\d+) and #(\d+)/).slice(1).join(' ')).sort(), [
    '`check-views.mjs` 1007 935',
    '`check-views.mjs` 1029 1007',
    '`check-views.mjs` 1029 935',
    '`docs/designs/cloud-reviewer.md` 1380 1159',
    '`docs/designs/train-dispatcher.md` 1215 1421',
  ]);
  assert.equal(errors.length, 3 + 5, errors.join('\n'));
  assert.match(r.line, /^#1420 make-up: not ready: 8 items: #1029 \(car 1029\): no Developer effort: line/);

  const ok = lintMakeUp(factsOf(CHAINED));
  assert.deepEqual(errorsOf(ok), []);
  assert.equal(ok.ready, true);
  assert.match(ok.sections.find((s) => s.name === 'Conflicts').items[0].text, /^no two open cars that could run at once share a path \(5 pairs sharing one are chained by `depends on`\)$/);
  const placeholders = lintMakeUp(factsOf(BEFORE.replace(/\| `rational-trains\/[^|]*\|/g, '| the conductor fills it before car 1 |').replace(/\| `\.claude[^|]*\|/g, '| the conductor fills it before car 1 |')));
  const empty = errorsOf(placeholders).filter((e) => e.includes('its touches cell names no path ("the conductor fills it before car 1")'));
  assert.equal(empty.length, 10, errorsOf(placeholders).join('\n'));
});

test('#1422 the train: head lines and the version as a queue', () => {
  const ok = factsOf(CHAINED);
  assert.deepEqual(levelsOf(lintMakeUp(ok), 'The train'), ['ok', 'ok', 'ok', 'ok', 'ok', 'warn']);
  const bad = (head, extra = {}) => errorsOf(lintMakeUp({ ...ok, head: { ...ok.head, ...head }, ...extra })).join('\n');
  assert.match(bad({ kindRefusal: "#1420's **Kind:** line says \"train\", which is not allowed" }), /line says "train"/);
  assert.match(bad({ shortName: null }), /no \*\*Short name:\*\* line/);
  assert.match(bad({ shortName: '<about 20 characters>' }), /no \*\*Short name:\*\* line/);
  const stateOf = (head) => lintMakeUp({ ...ok, head: { ...ok.head, ...head } }).sections[0].items[3];
  assert.deepEqual([stateOf({ stateWord: null, state: null }).level, stateOf({ stateWord: null, state: null }).text.slice(0, 26)], ['warn', 'no **State:** line yet: th']);
  assert.match(stateOf({ stateWord: 'redy', state: null }).text, /\*\*State:\*\* "redy" is no state/);
  assert.equal(stateOf({ stateWord: 'redy', state: null }).level, 'warn');
  assert.match(bad({ refused: [{ key: 'developerModel', line: 'Developer model', said: 'sonnt', takes: 'a model name' }] }), /its \*\*Developer model:\*\* line says "sonnt", which is not allowed \(it takes a model name\)/);
  assert.match(bad({ manual: '<what Owner does by hand>' }), /no \*\*Manual:\*\* line/);
  assert.match(bad({}, { whatsNew: { found: false, text: null } }), /no `## What's new` section/);
  assert.equal(lintMakeUp({ ...ok, whatsNew: { found: true, text: 'A sentence.' } }).sections[0].items[5].level, 'ok');
  assert.match(bad({ version: null }), /no readable \*\*Version:\*\* line/);
  assert.match(bad({ version: '0.5.27.1' }), /a standard train takes a train number, no fourth digit/);
  assert.match(bad({ kind: 'cart', version: '0.5.27' }), /a cart takes a fourth digit/);
  assert.match(bad({ version: '0.5.26' }), /is not past main's 0\.5\.26: that number is released already/);
  assert.match(bad({}, { vehicles: [{ number: 1351, state: 'ready', kind: 'standard', version: '0.5.27' }] }), /\*\*Version:\*\* 0\.5\.27 is #1351's too \(ready\)/);
  assert.equal(bad({}, { vehicles: [{ number: 1351, state: 'arrived', kind: 'standard', version: '0.5.27' }] }), '');
  const behind = { ...ok, head: { ...ok.head, version: '0.5.28' }, vehicles: [{ number: 1420, state: 'running', kind: 'standard', version: '0.5.27' }] };
  assert.match(lintMakeUp(behind).sections[0].items[2].text, /^\*\*Version:\*\* 0\.5\.28, the next free train number after main's 0\.5\.26 and the 1 vehicle formed ahead$/);
  const gap = lintMakeUp({ ...ok, head: { ...ok.head, version: '0.5.29' } }).sections[0].items[2];
  assert.equal(gap.level, 'warn');
  assert.match(gap.text, /but the next free train number after main's 0\.5\.26 and the vehicles formed is 0\.5\.27/);
  const cart = { ...ok, head: { ...ok.head, kind: 'cart', version: '0.5.26.2' }, vehicles: [{ number: 1349, state: 'draft', kind: 'cart', version: '0.5.26.1' }] };
  assert.equal(lintMakeUp(cart).sections[0].items[2].level, 'ok');
  assert.equal(lintMakeUp({ ...ok, head: { ...ok.head, state: 'running', stateWord: 'running', version: '0.5.26' } }).sections[0].items[2].level, 'ok');
});

// protects: [2548-3653a8] a cart formed behind a train refused for its number, or a gap in the fourth digit passed
test('in the system\'s own repository a cart takes the fourth digit after main, or after a train formed ahead', () => {
  const ok = factsOf(CHAINED);
  const train = { number: 2298, state: 'draft', kind: 'standard', version: '0.8.8' };
  const item = (version, { kind = 'cart', line = SYSTEM_LINE, vehicles = [train] } = {}) => lintMakeUp({ ...ok, line, head: { ...ok.head, kind, version }, check: { ...ok.check, version: { main: '0.8.7' } }, vehicles }).sections[0].items[2];
  assert.match(item('0.8.8.1').text, /^\*\*Version:\*\* 0\.8\.8\.1, the next free fourth digit after main's 0\.8\.7 and the 1 vehicle formed ahead$/);
  assert.deepEqual(['0.8.8.1', '0.8.7.1', '0.8.9', '0.8.8.2', '0.8.7.2'].map((v) => item(v).level), ['ok', 'ok', 'ok', 'warn', 'warn']);
  assert.match(item('0.8.8.2').text, /but the next free fourth digit .* is 0\.8\.8\.1: a higher number waits/);
  assert.equal(item('0.8.8.2', { vehicles: [train, { number: 2426, state: 'ready', kind: 'cart', version: '0.8.8.1' }] }).level, 'ok');
  assert.equal(item('0.8.8.1', { vehicles: [] }).level, 'warn', 'no train formed on 0.8.8');
  assert.equal(item('0.8.8.1', { kind: 'standard' }).level, 'error');
  assert.equal(item('0.8.8.1', { line: NO_LINE }).level, 'warn', 'a product with no line has no fourth digit');
});

test('#1422 the cars: every point named, per car', () => {
  const base = factsOf(CHAINED);
  const one = (c, over, extra = {}) => errorsOf(lintMakeUp({ ...base, cars: { ...base.cars, [c]: { ...base.cars[c], ...over } }, ...extra })).join('\n');
  assert.match(one(1418, { refused: [{ key: 'developerEffort', said: 'High', takes: 'low, medium, high, xhigh or max' }] }), /#1418 \(car 1418\): its \*\*Developer effort:\*\* line says "High", which is not allowed \(it takes low, medium/);
  assert.ok(!one(1418, { effort: null, refused: [{ key: 'developerEffort', line: 'Developer effort', said: 'High', takes: 'x' }] }).includes('no **Developer effort:** line'), 'a refused line is not also a missing one');
  assert.match(one(1418, { refused: [{ key: 'reviewers', line: 'Reviewers', said: 'gemini', takes: 'a list naming sonnet' }] }), /#1418 \(car 1418\): its \*\*Reviewers:\*\* line says "gemini", which is not allowed \(it takes a list naming sonnet\)/);
  assert.match(one(1418, { effort: null, refused: [{ key: 'reviewers', line: 'Reviewers', said: 'gemini', takes: 'x' }] }), /no \*\*Developer effort:\*\* line/);
  assert.match(one(1418, { labels: ['P2'] }), /#1418 \(car 1418\): no side label/);
  assert.match(one(1418, { labels: ['P2', PROD, 'rational-trains'] }), new RegExp(`both side labels \\(${PROD}, rational-trains\\)`));
  assert.match(one(1418, { labels: ['rational-trains'] }), /no priority label/);
  assert.match(one(1418, { labels: ['P1', 'P2', 'rational-trains'] }), /two priority labels \(P1, P2\)/);
  assert.match(one(1418, { milestone: null }), /no milestone/);
  assert.match(one(1418, { milestone: 'Phase 4' }), /milestone "Phase 4", the train's is "Phase 5"/);
  assert.match(one(1418, { onBoard: false }), /not on the Roadmap board/);
  assert.match(one(1418, { status: null }), /no board Status/);
  const side = lintMakeUp({ ...base, cars: { ...base.cars, 1418: { ...base.cars[1418], labels: ['P2', PROD] } } });
  assert.equal(side.ready, true);
  assert.ok(side.sections[2].items.some((i) => i.level === 'warn' && i.text.includes(`#1418: labelled \`${PROD}\`, and its touches land on the \`rational-trains\` side`)));
  const many = errorsOf(lintMakeUp({ ...base, cars: { ...base.cars, 1418: { ...base.cars[1418], effort: null, milestone: null } } }));
  assert.deepEqual(many.filter((e) => e.startsWith('#1418')).map((e) => e.slice(0, 22)), ['#1418 (car 1418): no *', '#1418: no milestone']);
  assert.match(errorsOf(lintMakeUp({ ...base, check: { ...base.check, stale: [{ car: 1418, touch: 'tools/x.mjs', kind: 'moved', to: ['rational-trains/x.mjs'] }, { car: 1029, touch: 'gone.mjs', kind: 'deleted', to: [] }] } })).join('\n'), /#1418 \(car 1418\): `tools\/x\.mjs` moved to `rational-trains\/x\.mjs`[\s\S]*#1029 \(car 1029\): `gone\.mjs` was deleted from main/);
  const cell = (text) => lintMakeUp(factsOf(CHAINED.replace('| `rational-trains/ci/static/run.mjs`, `semgrep.mjs`, `docs/designs/static-analysis*` |', `| ${text} |`)));
  assert.equal(cell('—').ready, true);
  assert.match(cell('—').sections[2].items[0].text, /touches no file$/);
  assert.match(errorsOf(cell('<paths, from the root>')).join('\n'), /#1418 \(car 1418\): its touches cell names no path \("<paths, from the root>"\)/);
  assert.deepEqual(touchCells(BEFORE)[1418], '`rational-trains/ci/static/run.mjs`, `semgrep.mjs`, `docs/designs/static-analysis*`');
  const short = lintMakeUp(factsOf(`${CHAINED}\n\n| # | car |\n|---|---|\n| 11 | #1999: a car |\n`, { subIssues: null }));
  assert.match(errorsOf(short).join('\n'), /#1999 \(car 1999\): its row has no touches cell/);
  const dep = CHAINED.replace('| 1 | #1418: Semgrep times out in ~14% of cloud runs: its rules go unheld | — |', '| 1 | #1418: Semgrep times out in ~14% of cloud runs: its rules go unheld | #900 |');
  assert.match(errorsOf(lintMakeUp(factsOf(dep, { outside: { 900: { open: true, status: 'In Progress' } } }))).join('\n'), /#1418 \(car 1418\): it waits on #900, outside the train and still open/);
  assert.equal(lintMakeUp(factsOf(dep, { outside: { 900: { open: false, status: 'Done' } } })).ready, true);
  assert.match(errorsOf(lintMakeUp(factsOf(dep))).join('\n'), /it depends on #900, outside the train, which could not be read/);
  assert.equal(lintMakeUp(factsOf(dep.replace('| #900 |', '| #1420 |'))).ready, true);
  const subs = base.subIssues.filter((s) => s.number !== 1029).concat([{ number: 2001, open: true }, { number: 2002, open: false }]);
  const table = lintMakeUp({ ...base, subIssues: subs });
  assert.deepEqual(errorsOf(table), ['#1029 has a row in the plan table but is not a sub-issue: no tool of the train sees it (train-groom, step 5.1)', '#2001 is an open sub-issue with no row in the plan table: give it a row, or move it off the train']);
  assert.ok(table.sections[1].items.some((i) => i.level === 'info' && i.text.startsWith('#2002 is a closed sub-issue')));
  const prs = lintMakeUp({ ...base, prs: [{ number: 1160, title: 'Reviewers: silent failures only', headRefName: 'feat/1159-silent-known-issues', isDraft: true }] });
  assert.equal(prs.ready, true);
  assert.ok(prs.sections[2].items.some((i) => i.level === 'info' && i.text === '#1159: PR #1160 (draft) open already: it rides as this car'));
});

test('#1422 conflicts: a shared path with and without a chain, and a cycle', () => {
  const table = (rows) => `| # | car | depends on | touches | developer effort | status |\n|---|---|---|---|---|---|\n${rows.map(([n, c, dep, t]) => `| ${n} | #${c}: car | ${dep} | ${t} | | ⏳ |`).join('\n')}\n\n## What's new\n\n<placeholder>\n`;
  const lint = (rows, extra = {}) => lintMakeUp(factsOf(table(rows), extra));
  const two = lint([[1, 11, '—', '`rational-trains/train/signal.mjs`'], [2, 12, '—', '`signal.mjs`, `docs/x.md`']]);
  assert.deepEqual(errorsOf(two), ['`rational-trains/train/signal.mjs` ~ `signal.mjs`: #11 and #12 both name it, with no `depends on` chain between them: two lanes could build them at once and meet. Chain them in the table']);
  assert.equal(lint([[1, 11, '—', '`a/x.mjs`'], [2, 12, '#11', '`a/x.mjs`']]).ready, true);
  assert.equal(lint([[1, 11, '—', '`a/x.mjs`'], [2, 13, '#11', '`b/y.mjs`'], [3, 12, '#13', '`a/`']]).ready, true);
  assert.equal(lint([[1, 11, '—', '`a/x.mjs`'], [2, 12, '—', '`a/x.mjs`']], { cars: { 11: { open: false } } }).ready, true);
  assert.equal(lint([[1, 11, '—', '`changelog.d/11.md`, `VERSION`, `changelog.d/`'], [2, 12, '—', '`changelog.d/12.md`, `CHANGELOG.md`']]).ready, true);
  const files = ['rational-trains/quality/check-views.mjs', 'docs/designs/static-analysis.md', 'docs/designs/static-analysis/osv.md', 'docs/designs/cloud-reviewer.md', 'rational-trains/report/old.mjs'];
  const memo = (t) => (filesNamed(t, files) ? new Set(filesNamed(t, files)) : null);
  const share = (t, u) => touchesShare(t, u, memo);
  assert.deepEqual(filesNamed('check-views.mjs', files), ['rational-trains/quality/check-views.mjs']);
  assert.deepEqual(filesNamed('docs/designs/static-analysis*', files), ['docs/designs/static-analysis.md', 'docs/designs/static-analysis/osv.md']);
  assert.equal(filesNamed('rational-trains/report/new.mjs', files), null);
  const app = ['apps/web/src/pages/property/a.js', 'apps/web/src/pages/property/deep/b.js', 'apps/web/src/pages/propertyX/c.js', 'rational-trains/quality/views/v_costs.sql', 'rational-trains/quality/views/v_cars.sql', 'rational-trains/quality/views/readme.md'];
  assert.deepEqual(filesNamed('pages/property/**', app), ['apps/web/src/pages/property/a.js', 'apps/web/src/pages/property/deep/b.js']);
  assert.deepEqual(filesNamed('views/*.sql', app), ['rational-trains/quality/views/v_costs.sql', 'rational-trains/quality/views/v_cars.sql']);
  assert.deepEqual(filesNamed('views/v_ca?s.sql', app), ['rational-trains/quality/views/v_cars.sql']);
  assert.deepEqual(filesNamed('**/deep/*', app), ['apps/web/src/pages/property/deep/b.js']);
  assert.equal(filesNamed('views/*.ts', app), null);
  const appNamed = (t) => (filesNamed(t, app) ? new Set(filesNamed(t, app)) : null);
  assert.equal(touchesShare('pages/property/**', 'apps/web/src/pages/property/new.js', appNamed), true);
  assert.equal(touchesShare('apps/web/src/pages/property/new.js', 'pages/property/**', appNamed), true);
  assert.equal(touchesShare('views/*.sql', 'rational-trains/quality/views/v_new.sql', appNamed), true);
  assert.equal(touchesShare('views/*.sql', 'rational-trains/quality/views/new.md', appNamed), false);
  assert.equal(share('check-views.mjs', 'docs/check-views.mjs'), false);
  assert.equal(share('docs/check-views.mjs', 'check-views.mjs'), false);
  assert.equal(share('check-views.mjs', 'rational-trains/quality/check-views.mjs'), true);
  assert.equal(share('check-views.mjs', '.claude/skills/train-weekly-report/'), false, 'a bare name on main and a new folder');
  assert.equal(share('check-views.mjs', 'rational-trains/report/'), false, 'a bare name on main and a folder on main without it');
  assert.equal(share('docs/designs/static-analysis*', 'docs/designs/static-analysis/osv.md'), true);
  assert.equal(share('docs/designs/static-analysis*', 'docs/designs/cloud-reviewer.md'), false, 'a glob is never cut to its folder');
  assert.equal(share('rational-trains/report/', 'rational-trains/report/new.mjs'), true, 'a new file under a folder on main');
  assert.equal(share('.claude/skills/x/', '.claude/skills/x/SKILL.md'), true, 'two new paths, one under the other');
  assert.equal(share('new-a.mjs', 'new-a.mjs'), true);
  assert.equal(share('new-a.mjs', 'rational-trains/report/'), false, 'a bare new name: only its own name');
  const cyc = lint([[1, 11, '#13', '`a/x.mjs`'], [2, 12, '#11', '`b/x.mjs`'], [3, 13, '#12', '`c/x.mjs`']]);
  assert.deepEqual(errorsOf(cyc), ['a `depends on` cycle: #11 → #13 → #12 → #11: none of them can start']);
  assert.equal(cyc.lanes.width, null);
  assert.deepEqual(cyclesOf([1, 2], { 1: [1] }), [[1]]);
});

test('#1451 conflicts: new paths under a new glob', () => {
  const none = () => null;
  const share = (t, u) => [touchesShare(t, u, none), touchesShare(u, t, none)];
  assert.deepEqual(share('apps/web/src/pages/new-feature/**', 'apps/web/src/pages/new-feature/new.js'), [true, true]);
  assert.deepEqual(share('apps/web/src/pages/new-feature/**', 'apps/web/src/pages/new-feature/'), [true, true], 'the new folder itself');
  assert.deepEqual(share('apps/web/src/pages/new-feature/**', 'apps/web/src/pages/'), [true, true], 'a new folder above it');
  assert.deepEqual(share('apps/web/src/pages/new-feature/*.js', 'apps/web/src/pages/new-feature/a.js'), [true, true]);
  assert.deepEqual(share('apps/web/src/pages/new-feature/**', 'apps/web/src/pages/new-feature/sub/*.js'), [true, true], 'two globs, one naming the other');
  assert.deepEqual(share('src/feature/*.js', 'src/feature/'), [true, true]);
  assert.deepEqual(share('src/feature/*.js', 'src/feature'), [true, true]);
  assert.deepEqual(share('src/*/x.js', 'src/feature/'), [true, true]);
  assert.deepEqual(share('src/feature/*.js', 'src/other/'), [false, false]);
  assert.deepEqual(share('src/feature/*.js', 'lib/feature/'), [false, false]);
  assert.deepEqual(share('apps/web/src/pages/new-feature/*.js', 'apps/web/src/pages/new-feature/a.css'), [false, false]);
  assert.deepEqual(share('apps/web/src/pages/new-feature/**', 'apps/web/src/pages/other/new.js'), [false, false]);
  assert.deepEqual(share('apps/web/src/pages/new-feature/*.js', 'apps/web/src/pages/new-feature/*.css'), [false, false]);
  const table = `| # | car | depends on | touches | developer effort | status |\n|---|---|---|---|---|---|\n| 1 | #11: car | — | \`apps/web/src/pages/new-feature/**\` | | ⏳ |\n| 2 | #12: car | — | \`apps/web/src/pages/new-feature/new.js\` | | ⏳ |\n\n## What's new\n\n<placeholder>\n`;
  const r = lintMakeUp(factsOf(table));
  assert.equal(r.ready, false);
  assert.deepEqual(errorsOf(r), ['`apps/web/src/pages/new-feature/**` ~ `apps/web/src/pages/new-feature/new.js`: #11 and #12 both name it, with no `depends on` chain between them: two lanes could build them at once and meet. Chain them in the table']);
});

test('#1422 lanes: the widest set the graph lets run at once', () => {
  // A diamond with a tail: 1 -> {2, 3} -> 4, and 5 alone. The widest set is three: 2, 3 and 5.
  const deps = { 2: [1], 3: [1], 4: [2, 3], 5: [] };
  const cars = [1, 2, 3, 4, 5];
  const w = widest(cars, reachOf(cars, deps));
  assert.equal(w.width, 3);
  assert.deepEqual([...w.cars].sort(), [2, 3, 5]);
  assert.equal(widest([1, 2, 3], reachOf([1, 2, 3], { 2: [1], 3: [2] })).width, 1);
  assert.equal(widest([1, 2, 3], reachOf([1, 2, 3], {})).width, 3);
  // A case where the greedy roots count is wrong: 1 and 2 are roots, 3 waits on both, 4 on 1 only; width 2.
  assert.equal(widest([1, 2, 3, 4], reachOf([1, 2, 3, 4], { 3: [1, 2], 4: [1] })).width, 2);
  const facts = factsOf(CHAINED);
  const r = lintMakeUp({ ...facts, lanes: 12 });
  assert.equal(r.ready, true, errorsOf(r).join('\n'));
  const lane = r.sections.find((s) => s.name === 'Lanes').items[0];
  assert.equal(lane.level, 'warn');
  assert.match(lane.text, new RegExp(`^\\*\\*Lanes: 12\\*\\*, but the graph lets at most ${r.lanes.width} run at once \\(.*\\): ${12 - r.lanes.width} lanes would stand idle$`));
  assert.equal(lintMakeUp({ ...facts, lanes: 2 }).sections.find((s) => s.name === 'Lanes').items[0].level, 'ok');
  assert.equal(lintMakeUp({ ...facts, lanes: null }).sections.find((s) => s.name === 'Lanes').items[0].level, 'warn');
  assert.equal(lintMakeUp({ ...facts, head: { ...facts.head, state: 'running' } }).sections.find((s) => s.name === 'Lanes').items[0].level, 'info');
});

test('#1422 the comment on a stand-in issue: posted, unchanged, edited', () => {
  const red = lintMakeUp(factsOf(BEFORE, { cars: { 1029: { effort: null } } }));
  const text = makeUpComment(red, { now: new Date('2026-10-22T17:00:00Z') });
  assert.ok(text.startsWith(`${MARK}\n### 🧾 Make-up: not ready: 6 items\n`), text.slice(0, 120));
  assert.match(text, /^- ❌ #1029 \(car 1029\): no \*\*Developer effort:\*\* line/m);
  assert.match(text, /^- ✅ #1418 \(car 1418\): effort medium · about 90 code lines · rational-trains · P2 · Phase 5 · Todo · 3 paths$/m);
  assert.match(text, /^\*\*Conflicts\*\*$/m);
  assert.match(text, new RegExp(String.raw`\n<sub>\`${systemPrefix()}train\/plan-lint\.mjs\` \(#1422\), 2026-10-22 17:00 UTC;`));
  const comments = [];
  const calls = [];
  const gh = (args, input) => {
    calls.push(args.join(' ').slice(0, 60));
    if (args[0] === 'api' && args[1] === 'user') return accountSaid('claude-agent');
    if (args[0] === 'api' && args[1] === '--paginate') return commentsSaid(comments);
    if (args[0] === 'issue' && args[1] === 'comment') return comments.push({ id: comments.length + 1, body: input, login: 'claude-agent' }), COMMENTED;
    if (args[0] === 'api' && args[1] === '-X') return (comments[0].body = JSON.parse(input).body), '';
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  assert.equal(postMakeUp(red, { gh, now: new Date('2026-10-22T17:00:00Z') }), 'posted');
  assert.equal(postMakeUp(red, { gh, now: new Date('2026-10-22T17:20:00Z') }), 'unchanged', 'only the time moved');
  const green = lintMakeUp(factsOf(CHAINED));
  assert.equal(postMakeUp(green, { gh }), 'edited');
  assert.equal(comments.length, 1);
  assert.ok(comments[0].body.startsWith(`${MARK}\n### 🧾 Make-up: ready for the go\n`));
  assert.ok(calls.every((c) => !c.includes('1421') && !c.includes('1422')), 'only the train issue is written');
});

function standIn(state) {
  const body = ['**Kind:** standard', '**Short name:** Gate', '**Version:** 0.5.30', `**State:** ${state}`, '', '## Goal'].join('\n');
  const edits = [];
  const gh = (args, input) => {
    const q = (args.find((a) => a.startsWith('query=')) ?? '').slice(6);
    if (q.includes('issue(number:')) return JSON.stringify({ data: { repository: { issue: { id: 'I_1500', number: 1500, title: 'Gate', state: 'OPEN', body, projectItems: { nodes: [] }, subIssues: { nodes: [] } } } } });
    if (args[0] === 'issue' && args[1] === 'view') return issueSaid(body, { number: 1500, title: 'Gate' });
    if (args[0] === 'issue' && args[1] === 'edit') return edits.push(input), '';
    if (q.includes('addProjectV2ItemById')) return JSON.stringify({ data: { addProjectV2ItemById: { item: { id: 'item-1500' } } } });
    if (q.includes('fields(first: 100)')) return JSON.stringify({ data: { node: { fields: { nodes: [{ id: FIELDS['Train state'], name: 'Train state', options: STATES.map((n) => ({ id: `ts-${n}`, name: n })) }] } } } });
    if (q.includes('updateProjectV2ItemFieldValue')) return '{}';
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 100)}`);
  };
  const rows = [];
  const write = async (tables) => (rows.push(...tables.trains), { ok: true });
  return { gh, write, edits, rows };
}

test('#1422 --set-state ready refuses a red make-up, and --force passes it', async () => {
  const asked = [];
  const lint = (n) => (asked.push(n), `#1500 make-up: not ready: 1 item: #1501 (car): no Developer effort: line. Fix it and run \`node ${systemPrefix()}train/plan-lint.mjs --train 1500 --post\` again; --force passes it, for a person who has read why (#1422)`);
  const s = standIn('draft');
  assert.throws(() => setState(1500, 'ready', { gh: s.gh, write: s.write, lint }), /^Error: #1500 make-up: not ready: 1 item: #1501 \(car\): no Developer effort: line\. Fix it/);
  assert.deepEqual([s.edits.length, s.rows.length, asked], [0, 0, [1500]], 'nothing written, the train asked once');
  const forced = standIn('draft');
  await setState(1500, 'ready', { gh: forced.gh, write: forced.write, lint, force: true }).journal;
  assert.deepEqual([forced.edits.length, forced.rows[0].state], [1, 'ready']);
  const green = standIn('draft');
  await setState(1500, 'ready', { gh: green.gh, write: green.write, lint: () => null }).journal;
  assert.equal(green.rows[0].state, 'ready');
  asked.length = 0;
  for (const [from, to, force] of [['draft', 'draft', false], ['ready', 'running', false], ['running', 'ready', true], ['ready', 'ready', false]]) {
    const t = standIn(from);
    await setState(1500, to, { gh: t.gh, write: t.write, lint, force }).journal;
    assert.equal(t.rows[0].state, to, `${from} -> ${to}`);
  }
  assert.deepEqual(asked, [], 'no other move asks the lint, nor a ready train re-asserted (Sonnet S2 on #1438)');
  assert.match(read(`${systemPrefix()}train/signal.mjs`), /setState\(Number\(a\['set-state'\]\), state, \{ [^}]*force: a\.force, lint: \(n\) => makeUpRefusal\(n\) \}\)/);
});

function liveStandIn(body) {
  const s = { body, edits: [], rows: [] };
  const inner = standIn('draft');
  s.gh = (args, input) => {
    const q = (args.find((a) => a.startsWith('query=')) ?? '').slice(6);
    if (q.includes('issue(number:')) return JSON.stringify({ data: { repository: { issue: { id: 'I_1500', number: 1500, title: 'Gate', state: 'OPEN', body: s.body, projectItems: { nodes: [] }, subIssues: { nodes: [] } } } } });
    if (args[0] === 'issue' && args[1] === 'view') return issueSaid(s.body, { number: 1500, title: 'Gate' });
    if (args[0] === 'issue' && args[1] === 'edit') return s.edits.push(input), (s.body = input), '';
    return inner.gh(args, input);
  };
  s.write = async (tables) => (s.rows.push(...tables.trains), { ok: true });
  return s;
}

test('#1451 --set-state ready writes the body the lint accepted', async () => {
  const draft = ['**Kind:** standard', '**Short name:** Gate', '**Version:** 0.5.30', '**State:** draft', '', '| # | Touches |', '|---|---|', '| #1501 | `<paths>` |'].join('\n');
  const fixed = draft.replace('`<paths>`', '`rational-trains/train/arrival.mjs`');
  const s = liveStandIn(draft);
  const checked = [];
  const lint = () => {
    if (s.body === draft) s.body = fixed;
    checked.push(s.body);
    return null;
  };
  await setState(1500, 'ready', { gh: s.gh, write: s.write, lint }).journal;
  assert.equal(s.edits.length, 1);
  assert.match(s.edits[0], /\*\*State:\*\* ready/);
  assert.ok(s.edits[0].includes('`rational-trains/train/arrival.mjs`') && !s.edits[0].includes('<paths>'), `the correction is kept:\n${s.edits[0]}`);
  assert.deepEqual(checked, [fixed, fixed], 'checked again on the body that changed');
  assert.equal(s.rows[0].state, 'ready');

  const busy = liveStandIn(draft);
  let n = 0;
  assert.throws(() => setState(1500, 'ready', { gh: busy.gh, write: busy.write, lint: () => ((busy.body = `${draft}\nedit ${(n += 1)}`), null) }), /^Error: #1500's issue changed while its make-up was checked, 3 times running: nothing written/);
  assert.deepEqual([busy.edits.length, busy.rows.length, n], [0, 0, 3]);
});

test('#1451 a make-up is read only against a freshly fetched main', () => {
  const asked = [];
  const reader = (n, { repo }) => (asked.push([n, repo.fetched]), { train: n });
  const failing = gitRepo({ git: (args) => (args[0] === 'fetch' ? { status: 128, stdout: '', stderr: 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.' } : { status: 0, stdout: 'abc\n', stderr: '' }), fetch: true });
  assert.throws(() => freshMakeUp(1500, { repo: failing, read: reader }), /^Error: main was not freshly fetched \(the fetch failed \(git@github\.com: Permission denied \(publickey\)\.\), so the local origin\/main\), and a make-up is accepted only against it$/);
  assert.throws(() => freshMakeUp(1500, { repo: gitRepo({ git: () => ({ status: 0, stdout: '', stderr: '' }) }), read: reader }), /no fetch was made/, 'a repo that never fetched');
  assert.deepEqual(asked, [], 'nothing read past a stale main');
  const fresh = gitRepo({ git: () => ({ status: 0, stdout: '', stderr: '' }), fetch: true });
  assert.deepEqual(freshMakeUp('1500', { repo: fresh, read: reader }), { train: 1500 });
  assert.deepEqual(asked, [[1500, 'yes']]);
  assert.match(read(`${systemPrefix()}train/plan-lint.mjs`), /: freshMakeUp\(Number\(a\.train\), \{ repo: gitRepo\(\{ git, fetch: true \}\) \}\);/);
  const spawn = () => ({ status: 2, stdout: `${JSON.stringify({ train: 1500, ready: false, unreadable: true, line: 'make-up unreadable: main was not freshly fetched (the fetch failed (x), so the local origin/main), and a make-up is accepted only against it' })}\n` });
  assert.match(makeUpRefusal(1500, { spawn }), /^#1500's make-up could not be checked: make-up unreadable: main was not freshly fetched/);
});

test('#1422 makeUpRefusal reads the lint as the signal must', () => {
  const spawn = (out) => (cmd, args) => (assert.deepEqual(args.slice(1), ['--train', '1500', '--json']), out);
  assert.equal(makeUpRefusal(1500, { spawn: spawn({ status: 0, stdout: '{"ready":true,"line":"#1500 make-up: ready for the go"}\n' }) }), null);
  assert.equal(makeUpRefusal(1500, { spawn: spawn({ status: 1, stdout: '{"ready":false,"line":"#1500 make-up: not ready: 2 items: a; b"}' }) }), `#1500 make-up: not ready: 2 items: a; b. Fix it and run \`node ${systemPrefix()}train/plan-lint.mjs --train 1500 --post\` again; --force passes it, for a person who has read why (#1422)`);
  assert.match(makeUpRefusal(1500, { spawn: spawn({ status: 2, stdout: '{"ready":false,"unreadable":true,"line":"make-up unreadable: no issue #1500"}' }) }), /^#1500's make-up could not be checked: make-up unreadable: no issue #1500\. Fix it/);
  assert.match(makeUpRefusal(1500, { spawn: spawn({ status: 1, stdout: '', stderr: 'TypeError: boom\n  at x' }) }), /^#1500's make-up could not be checked: plan-lint\.mjs gave no answer \(exit 1: TypeError: boom\)/);
  assert.match(makeUpRefusal(1500, { spawn: spawn({ status: 0, stdout: 'not json' }) }), /could not be checked/);
});

test('#1422 the command line over a stand-in', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'make-up-'));
  const file = (name, facts) => (fs.writeFileSync(path.join(tmp, name), JSON.stringify(facts)), path.join(tmp, name));
  const red = file('red.json', { ...factsOf(BEFORE), checksOff: [] });
  const green = file('green.json', { ...factsOf(CHAINED), checksOff: [] });
  const run = (...args) => spawnSync(process.execPath, [LINT, ...args], { encoding: 'utf8' });
  const r = run('--stand-in', red, '--json');
  assert.equal(r.status, 1);
  const said = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.deepEqual([said.ready, said.errors], [false, 5]);
  const g = run('--stand-in', green);
  assert.equal(g.status, 0, g.stdout);
  assert.match(g.stdout, /\n#1420 make-up: ready for the go \(1 warning\)\n$/);
  assert.ok(!g.stdout.includes(MARK), 'the plain print has no mark');
  assert.ok(run('--stand-in', green, '--comment').stdout.startsWith(MARK));
  assert.equal(run('--stand-in', path.join(tmp, 'missing.json')).status, 2);
  for (const bad of [['--stand-in', green, '--post'], ['--stand-in', green, '--json', '--comment'], [], ['--train', 'x'], ['--train', '1', '--stand-in', green]]) assert.equal(run(...bad).status, 64, bad.join(' '));
});

// protects: [2141-fa9f59] a car over the cap told to split while it is within RT_CAR_SPLIT_CODE_LINES, or one over the threshold told only to say large
test('#1728 #801 [2141-fa9f59] the size line: ❌ with none or over the cap (250) from 2026-11-05, ⚠️ before, ✅ at 120 and for large; a configured cap and split threshold honoured', () => {
  assert.equal(SIZE_ENFORCED, '2026-11-05');
  const base = factsOf(CHAINED);
  const [none, over, fine, large, edge, shape] = base.plan.order;
  const lines = { [none]: 'No size.', [over]: '**Size:** about 300 code lines', [fine]: '**Size:** about 120 code lines', [large]: '**Size:** large\n\nThe reason: one move of 40 files.', [edge]: '**Size:** about 250 code lines (SQL)', [shape]: '**Size:** small' };
  const cars = Object.fromEntries(Object.entries(base.cars).map(([c, car]) => {
    if (!(c in lines)) return [c, car];
    const read = carLines(lines[c], Number(c));
    return [c, { ...car, size: read.set.size ?? null, refused: read.refused }];
  }));
  const after = lintMakeUp({ ...base, cars }, { now: new Date('2026-11-05T00:00:00Z'), cap: 250, split: 450 });
  const text = (r, level) => r.sections[2].items.filter((i) => i.level === level).map((i) => i.text);
  assert.deepEqual(errorsOf(after), [
    `#${none} (car ${none}): no **Size:** line: \`about N code lines\` without comments and blank lines, or \`large\` with its reason (train-groom, step 1)`,
    `#${over} (car ${over}): **Size:** about 300 code lines, over 250 and at most the split threshold 450 (\`RT_CAR_SPLIT_CODE_LINES\`): keep it whole and say \`large\` with the reason; do not split it`,
    `#${shape} (car ${shape}): its **Size:** line says "small", which is not allowed (it takes ${carLines(lines[shape], 1).refused[0].takes})`,
  ]);
  assert.ok(text(after, 'ok').some((t) => t.startsWith(`#${fine} `) && t.includes(' · about 120 code lines · ')));
  assert.ok(text(after, 'ok').some((t) => t.startsWith(`#${large} `) && t.includes(' · large: "one move of 40 files." · ')));
  assert.ok(text(after, 'ok').some((t) => t.startsWith(`#${edge} `) && t.includes(' · about 250 code lines · ')));
  const comment = makeUpComment(after);
  for (const c of [none, over, shape]) assert.match(comment, new RegExp(`^- ❌ #${c} \\(car ${c}\\): .*Size`, 'm'));
  for (const c of [fine, large]) assert.match(comment, new RegExp(`^- ✅ #${c} \\(car ${c}\\): .*(about 120 code lines|large: "one move)`, 'm'));

  const roomier = lintMakeUp({ ...base, cars }, { now: new Date('2026-11-05T00:00:00Z'), cap: 500 });
  assert.ok(text(roomier, 'ok').some((t) => t.startsWith(`#${over} `) && t.includes(' · about 300 code lines · ')), '#801: a cap of 500 takes 300');
  const tighter = lintMakeUp({ ...base, cars }, { now: new Date('2026-11-05T00:00:00Z'), cap: 100, split: 200 });
  assert.ok(errorsOf(tighter).includes(`#${fine} (car ${fine}): **Size:** about 120 code lines, over 100 and at most the split threshold 200 (\`RT_CAR_SPLIT_CODE_LINES\`): keep it whole and say \`large\` with the reason; do not split it`), '#801: the message names the cap');
  assert.ok(errorsOf(tighter).includes(`#${over} (car ${over}): **Size:** about 300 code lines, over the split threshold 200 (\`RT_CAR_SPLIT_CODE_LINES\`): split it into cars that each stand alone, or say \`large\` with the reason on the owner's word`), '#2141: over the threshold, a split');
  assert.ok(errorsOf(tighter).some((t) => t.startsWith(`#${edge} `) && t.includes('over the split threshold 200')), '#2141: 250 is over a threshold of 200 too');
  const belowCap = lintMakeUp({ ...base, cars }, { now: new Date('2026-11-05T00:00:00Z'), cap: 280, split: 200 });
  assert.ok(errorsOf(belowCap).some((t) => t.startsWith(`#${over} `) && t.includes('over the split threshold 280')), '#2141: a threshold under the cap reads as the cap');
  assert.ok(text(lintMakeUp({ ...base, cars }, { now: new Date('2026-11-05T00:00:00Z'), cap: 250, split: 300 }), 'error').some((t) => t.startsWith(`#${over} `) && t.includes('at most the split threshold 300')), '#2141: at the threshold, still whole');

  const before = lintMakeUp({ ...base, cars }, { now: new Date('2026-11-04T23:59:59Z'), cap: 250, split: 450 });
  assert.deepEqual(errorsOf(before), []);
  assert.equal(before.ready, true);
  const warned = text(before, 'warn');
  assert.equal(warned.length, 3, warned.join('\n'));
  for (const c of [none, over, shape]) assert.ok(warned.some((t) => t.startsWith(`#${c}: `) && t.endsWith('; refuses from 2026-11-05')), `#${c}`);
  assert.match(makeUpComment(before), new RegExp(`^- ⚠️ #${over}: \\*\\*Size:\\*\\* about 300 code lines, over 250 and at most .*; refuses from 2026-11-05$`, 'm'));
});

test('#1422 makeUpOf: the facts, read once', () => {
  const body = CHAINED;
  const carNode = (n, effort) => ({ number: n, title: `car ${n}`, state: 'OPEN', body: effort ? `**Developer effort:** ${effort}\n**Size:** about 80 code lines\n\nThe reason: a test.` : '**Size:** large\n\nThe reason: one move.', milestone: { title: 'Phase 5' }, labels: { nodes: [{ name: 'P2' }, { name: 'rational-trains' }] }, projectItems: { nodes: [{ id: `item-${n}`, project: { number: 2 }, fieldValues: { nodes: [{ name: 'Todo', field: { id: 'x', name: 'Status' } }] } }] } });
  const order = planOf(body).order;
  const cars = order.map((n) => carNode(n, n === 1029 ? null : 'medium'));
  const train = { number: 1420, title: 'Autopilot train: Honest Numbers 0.5.27', body, milestone: { title: 'Phase 5' }, subIssues: { nodes: cars } };
  const gh = (args) => {
    if (args[0] === 'pr') return JSON.stringify([{ number: 1160, title: 'x', headRefName: 'feat/1159-x', isDraft: true }]);
    // #2216: readAll over REST.
    const rest = restTrains({ board: [{ number: 1420, title: 'Autopilot train: x', state: 'OPEN', body, projectItems: { nodes: [] }, subIssues: { nodes: [] } }, { number: 1351, title: 'Autopilot train: y', state: 'OPEN', body: '**Version:** 0.5.26.\n**State:** arrived', projectItems: { nodes: [] }, subIssues: { nodes: [] } }], items: cars })(args) ?? issueGh(args, (n) => (n === 1420 ? train : cars.find((c) => c.number === n) ?? null));
    if (rest != null) return rest;
    throw new Error(`unexpected gh ${args.join(' ').slice(0, 120)}`);
  };
  const repo = { head: () => 'f'.repeat(40), files: () => ['rational-trains/ci/static/run.mjs', 'VERSION'], resolve: () => 'e'.repeat(40), behind: () => 0, dateOf: () => null, changes: () => [], recent: () => [], version: () => '0.5.26.0' };
  const f = makeUpOf(1420, { gh, repo });
  assert.deepEqual([f.train, f.milestone, f.head.version, f.head.state, f.head.shortName.slice(0, 14), f.lanes, f.whatsNew.found, f.whatsNew.text], [1420, 'Phase 5', '0.5.27', 'draft', 'Honest Numbers', 2, true, null]);
  assert.deepEqual(f.plan.order, order);
  assert.deepEqual([f.cars[1029].effort, f.cars[1418].effort, f.cars[1418].status, f.cars[1418].onBoard, f.cars[1418].labels], [null, 'medium', 'Todo', true, ['P2', 'rational-trains']]);
  assert.deepEqual([f.cars[1418].size, f.cars[1029].size], [{ lines: 80 }, { large: true, reason: 'one move.' }], "each car's **Size:** line, through settings.mjs (#1728)");
  assert.deepEqual(f.vehicles, [{ number: 1351, state: 'arrived', kind: 'standard', version: '0.5.26' }]);
  assert.deepEqual([f.check.version.main, f.files.length, f.prs[0].number], ['0.5.26.0', 2, 1160]);
  const r = lintMakeUp(f);
  assert.deepEqual(errorsOf(r), ['#1029 (car 1029): no **Developer effort:** line: it would run at the default (`(default)` in the table)']);
  // A plan row that names a pull request is left out, and the board, which has none, is never asked for it.
  cars.splice(cars.findIndex((c) => c.number === 1029), 1);
  const refusing = (args) => (args.some((a) => /\bissue\(number: 1029\) \{ projectItems/.test(a)) ? assert.fail('Could not resolve to an Issue with the number of 1029') : gh(args));
  const pr = makeUpOf(1420, { gh: refusing, repo });
  assert.deepEqual([pr.plan.order, 1029 in pr.cars, pr.cars[1418]], [order, false, f.cars[1418]]);
  assert.equal(whatsNewOf(body), null);
  assert.equal(whatsNewOf(`${body}`.replace(/<Written for the client[^>]*>/, 'Numbers you can trust.')), 'Numbers you can trust.');
});

test('#1422 the skill and the pages', () => {
  const skill = read(`${systemPrefix()}skills/train-groom/SKILL.md`);
  const description = skill.match(/^description: (.*)$/m)[1];
  for (const t of ['осмотр состава', 'финальный осмотр', 'проверь поезд', 'готов ли поезд', 'комплектность', 'конфликты вагонов', 'приёмка поезда', 'перед го', 'can we go', 'is the train ready', 'check the make-up']) assert.ok(description.includes(t), t);
  const headings = [...skill.matchAll(/^## (.*)$/gm)].map((m) => m[1]);
  assert.match(headings.at(-1), /^8\. Acceptance/);
  assert.match(skill, /node rational-trains\/train\/plan-lint\.mjs --train <train> --post/);
  const dispatcher = read('docs/designs/train-dispatcher.md');
  assert.match(dispatcher, /^### Accepting a train's make-up \(#1422\)$/m);
  assert.match(dispatcher, /plan-lint\.mjs/);
  assert.match(read('docs/designs/rational-trains-boundary.md'), /plan-lint\.mjs/);
});
