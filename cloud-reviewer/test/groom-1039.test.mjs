import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { carSide, HOSTED, SHARED, SIDE_LABELS, sideOf, SYSTEM_DOCS, treeFiles } from '../../lib/boundary.mjs';
import { EXIT, sidesReport } from '../../train/touches.mjs';
import { plannedTouches, rowsWithoutTouches } from '../../train/release-queue.mjs';
import { gapLines, linkGaps, trainBoard } from '../../quality/train-board.mjs';
import { productRoot, SYSTEM_FOLDER, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { inApp, OLD_PRODUCT_LABEL } from '../../lib/product.mjs';
import { notHeld } from '../../ci/test/fixtures/product.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const files = treeFiles(root);

test('#1039 the side of a planned touch', { skip: notHeld('pnpm-lock.yaml', inApp('src/pages')) }, () => {
  const side = (t) => sideOf(t, files).side;
  assert.equal(side('rational-trains/train/'), 'system');
  assert.equal(side('rational-trains/train/a-file-a-car-will-make.mjs'), 'system', 'a path from the root is placed whether or not it exists yet');
  assert.equal(side(inApp('src/pages/holdings/Holdings.js')), 'product');
  assert.equal(side('supabase/migrations/'), 'product');
  assert.equal(side('tools/qa/'), 'product');
  assert.equal(side('.github/ISSUE_TEMPLATE/autopilot-train.md'), 'system');
  assert.equal(side('.github/ISSUE_TEMPLATE/holdings.md'), 'product');
  assert.equal(side('.github/ISSUE_TEMPLATE/'), null, "a host's folder with both sides' files in it");
  assert.equal(side('.claude/skills/train-groom/'), 'system', 'a skill folder, by the file HOSTED lists under it');
  assert.equal(side('.claude/skills/train-depot/SKILL.md'), 'system', "a skill's copy, by its source (#1423)");
  assert.equal(side('rational-trains/skills/train-groom/'), 'system', "a skill's one source (#1423)");
  assert.equal(side('.claude/skills/train-not-yet/'), 'system', 'the copy of a skill a car will make (#1423)');
  assert.equal(side('.claude/settings.json'), null, "a host's file that is no skill is still placed by hand");
  assert.equal(side('docs/designs/train-lanes.md'), 'system');
  assert.equal(side('docs/designs/release-process.md'), 'shared');
  assert.equal(side('docs/README.md'), 'shared');
  assert.equal(side('docs/designs/'), 'shared', "a folder of docs/ holds both sides' pages");
  for (const t of ['AGENTS.md', 'CLAUDE.md', 'changelog.d/', 'CHANGELOG.md', 'VERSION']) assert.equal(side(t), 'shared', t);
  assert.equal(side('autopilot-train.md'), 'system');
  assert.equal(side('train-lanes.md'), 'system');
  assert.equal(side('context/UserContext.js'), 'product');
  assert.equal(side('pages/property/**'), 'product');
  assert.equal(side('cloud-reviewer/lib/ladder.mjs'), 'system');
  assert.equal(side('no-such-file-anywhere.mjs'), null);
  assert.match(sideOf('no-such-file-anywhere.mjs', files).why, /write it from the root/);
  assert.equal(side('**'), null);
  assert.equal(sideOf('x.mjs', ['rational-trains/train/x.mjs', 'apps/web/scripts/x.mjs']).side, null);
  assert.equal(sideOf('x.mjs', ['rational-trains/train/x.mjs', 'rational-trains/quality/x.mjs']).side, 'system');

  assert.equal(carSide(['rational-trains/train/signal.mjs', 'docs/README.md', 'AGENTS.md'], files).side, 'system', 'a tool with its docs line');
  assert.equal(carSide(['apps/web/src/x.js', 'docs/designs/dashboard.md'], files).side, 'product');
  assert.equal(carSide(['rational-trains/train/signal.mjs', 'apps/web/src/x.js'], files).side, 'both');
  assert.equal(carSide(['docs/designs/release-process.md', 'AGENTS.md'], files).side, 'none', 'only shared touches decide nothing');
  assert.equal(carSide([], files).side, 'none');
  assert.deepEqual(SIDE_LABELS, { system: 'rational-trains', product: OLD_PRODUCT_LABEL });
});

test('#1039 the lists the side check reads agree with the pages', () => {
  const readme = read(`${systemPrefix()}README.md`);
  const boundary = read('docs/designs/rational-trains-boundary.md');
  for (const page of SYSTEM_DOCS) {
    assert.ok(fs.existsSync(path.join(root, page)), page);
    assert.ok(readme.includes(`](${page}`), `README.md links ${page} from the root`);
    assert.ok(boundary.includes(`(${path.posix.relative('docs/designs', page)})`) || page.endsWith('rational-trains-boundary.md'), `the boundary page names ${page}`);
  }
  for (const entry of Object.keys(SHARED)) assert.ok(boundary.includes(`\`${entry}\``), `the boundary page names the shared ${entry}`);
  assert.equal(HOSTED['.claude/skills/train-groom/SKILL.md']?.side, 'system');
});

const PLAN = [
  '| # | car | depends on | touches | developer effort | status |',
  '|---|---|---|---|---|---|',
  '| 1 | #901: a tool | — | `rational-trains/train/signal.mjs`, `docs/README.md` | high (issue) | ⏳ |',
  '| 2 | #902: a page | #901 | `apps/web/src/pages/x.js` | high (default) | ⏳ |',
  '| 3 | #903: both | — | `rational-trains/train/gate.sh`, `apps/web/src/y.js` | high (default) | ⏳ |',
  '| 4 | #904: a rule | — | `docs/designs/release-process.md` | high (default) | ⏳ |',
].join('\n');
const PRODUCT_TREE = ['rational-trains/lib/boundary.mjs', 'rational-trains/train/signal.mjs', 'apps/web/src/x.js', 'docs/README.md'];

test('#1039 the side check over a plan', () => {
  const labels = { 901: ['rational-trains', 'P2', 'ops'], 902: [OLD_PRODUCT_LABEL, 'P2'], 903: ['rational-trains'], 904: ['rational-trains'] };
  const held = sidesReport({ plan: PLAN, files: PRODUCT_TREE, labelsOf: (car) => labels[car] });
  assert.equal(held.code, EXIT.held, held.lines.join('\n'));
  assert.ok(held.lines.some((l) => /^!! #903: its touches land on both sides \(system: rational-trains\/train\/gate\.sh; product: apps\/web\/src\/y\.js\): a car that wants splitting/.test(l)), held.lines.join('\n'));
  assert.ok(held.lines.at(-1).startsWith('sides: HOLD: #903 is not on one side'), held.lines.at(-1));
  assert.ok(held.lines.includes('sides: #904 none: docs/designs/release-process.md (shared); label rational-trains'));

  const fixed = sidesReport({ plan: PLAN.replace(', `apps/web/src/y.js`', ''), files: PRODUCT_TREE, labelsOf: (car) => labels[car] });
  assert.equal(fixed.code, EXIT.clear, fixed.lines.join('\n'));
  assert.match(fixed.lines.at(-1), /^sides: clear: 4 cars, each on one side with one side label that agrees; one car is on no side its touches decide/);

  const plan = PLAN.replace(', `apps/web/src/y.js`', '');
  const none = sidesReport({ plan, files: PRODUCT_TREE, labelsOf: (car) => (car === 902 ? ['P2'] : labels[car]) });
  assert.equal(none.code, EXIT.held);
  assert.ok(none.lines.includes(`!! #902: no side label: it takes exactly one, ${OLD_PRODUCT_LABEL} or rational-trains (its touches say ${OLD_PRODUCT_LABEL})`), none.lines.join('\n'));
  const two = sidesReport({ plan, files: PRODUCT_TREE, labelsOf: (car) => (car === 904 ? [OLD_PRODUCT_LABEL, 'rational-trains'] : labels[car]) });
  assert.equal(two.code, EXIT.held);
  assert.ok(two.lines.includes('!! #904: both side labels: it takes exactly one'), two.lines.join('\n'));
  const wrong = sidesReport({ plan, files: PRODUCT_TREE, labelsOf: (car) => (car === 901 ? [OLD_PRODUCT_LABEL] : labels[car]) });
  assert.equal(wrong.code, EXIT.held);
  assert.ok(wrong.lines.includes(`!! #901: labelled ${OLD_PRODUCT_LABEL}, and its touches land on the system's side: rational-trains, or its touches are wrong`), wrong.lines.join('\n'));

  assert.equal(sidesReport({ plan: PLAN, files: PRODUCT_TREE }).code, EXIT.held);
  assert.match(sidesReport({ plan, files: PRODUCT_TREE }).lines.at(-1), /\(labels not read: --labels reads them\)/);
  assert.equal(sidesReport({ plan: 'no table here', files: PRODUCT_TREE }).code, EXIT.unreadable);
  const failing = sidesReport({ plan, files: PRODUCT_TREE, labelsOf: () => { throw new Error('HTTP 502'); } });
  assert.equal(failing.code, EXIT.unreadable);
  assert.match(failing.lines.at(-1), /^sides: unreadable: #901's labels could not be read \(HTTP 502\)/);
});

test('#1127 a plan row with no touches cell is unreadable, never skipped', () => {
  const head = PLAN.split('\n').slice(0, 3).join('\n');
  const short = `${head}\n| 2 | #902: a page |`;
  const labels = { 901: ['rational-trains'], 902: ['P2'] };
  const r = sidesReport({ plan: short, files: PRODUCT_TREE, labelsOf: (car) => labels[car] });
  assert.equal(r.code, EXIT.unreadable, r.lines.join('\n'));
  assert.match(r.lines.at(-1), /^sides: unreadable: #902 has a plan row with no touches cell to read/);
  assert.equal(sidesReport({ plan: short, files: PRODUCT_TREE }).code, EXIT.unreadable, 'without --labels too');
  const elsewhere = sidesReport({ plan: `${PLAN}\n\n| # | car |\n|---|---|\n| 5 | #905: later |`, files: PRODUCT_TREE, labelsOf: () => ['rational-trains'] });
  assert.equal(elsewhere.code, EXIT.unreadable);
  assert.match(elsewhere.lines.at(-1), /^sides: unreadable: #905 has a plan row/);
  for (const cell of ['', '—']) {
    const empty = sidesReport({ plan: `${head}\n| 2 | #902: a page | — | ${cell} | high | ⏳ |`, files: PRODUCT_TREE, labelsOf: (car) => labels[car] });
    assert.equal(empty.code, EXIT.held, empty.lines.join('\n'));
    assert.match(empty.lines.at(-1), /^sides: HOLD: #902 is not on one side/);
    assert.ok(empty.lines.includes('sides: #902 none: names no touches; label none'), empty.lines.join('\n'));
    assert.ok(empty.lines.includes(`!! #902: no side label: it takes exactly one, ${OLD_PRODUCT_LABEL} or rational-trains`), empty.lines.join('\n'));
  }
  const worded = `${head}\n| 2 | #902: a page | — | touches nothing, \`apps/web/src/pages/x.js\` | high | ⏳ |`;
  assert.deepEqual(plannedTouches(worded)[902], ['apps/web/src/pages/x.js']);
  assert.ok(sidesReport({ plan: worded, files: PRODUCT_TREE, labelsOf: (car) => labels[car] }).lines.some((l) => l.startsWith('sides: #902 product')));
  assert.deepEqual(plannedTouches(PLAN.replace('| touches |', '| **touches** |'))[902], ['apps/web/src/pages/x.js']);
  assert.deepEqual(rowsWithoutTouches(PLAN.replace('| touches |', '| **touches** |')), []);
  assert.deepEqual(plannedTouches(`${PLAN}\n| 5 | #905: short |`)[905], undefined);
  assert.deepEqual(rowsWithoutTouches(PLAN), []);
  assert.deepEqual(rowsWithoutTouches(`${PLAN}\n| 5 | #905: short |`), [905]);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'groom-1127-'));
  try {
    const plan = path.join(dir, 'plan.md');
    const stand = path.join(dir, 'stand-in.json');
    fs.writeFileSync(plan, short);
    fs.writeFileSync(stand, JSON.stringify({ labels }));
    const cli = spawnSync(process.execPath, [path.join(systemRoot(), 'train/touches.mjs'), '--sides', '--plan', plan, '--labels', '--stand-in', stand], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(cli.status, EXIT.unreadable, cli.stdout + cli.stderr);
    assert.doesNotMatch(cli.stdout, /sides: clear/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1039 touches.mjs --sides, as the skill runs it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'groom-1039-'));
  try {
    const plan = path.join(dir, 'plan.md');
    const stand = path.join(dir, 'stand-in.json');
    fs.writeFileSync(plan, PLAN);
    fs.writeFileSync(stand, JSON.stringify({ labels: { 901: ['rational-trains'], 902: [OLD_PRODUCT_LABEL], 903: ['rational-trains'], 904: ['rational-trains'] } }));
    const run = (...args) => spawnSync(process.execPath, [path.join(systemRoot(), 'train/touches.mjs'), ...args], { encoding: 'utf8', timeout: 60_000 });
    const held = run('--sides', '--plan', plan, '--labels', '--stand-in', stand);
    assert.equal(held.status, EXIT.held, held.stdout + held.stderr);
    assert.match(held.stdout, /^sides: HOLD: (#902, )?#903 /m);
    fs.writeFileSync(plan, PLAN.replace(', `apps/web/src/y.js`', '').replace(/^\| 2 \| #902.*\n/m, ''));
    const clear = run('--sides', '--plan', plan, '--labels', '--stand-in', stand);
    assert.equal(clear.status, EXIT.clear, clear.stdout + clear.stderr);
    assert.match(clear.stdout.trim().split('\n').at(-1), /^sides: clear: 3 cars/);
    assert.equal(run('--sides', '--plan', path.join(dir, 'missing.md')).status, EXIT.unreadable);
    assert.equal(run('--sides').status, EXIT.usage);
    assert.equal(run('--sides', '--plan', plan, '--train', '1', '--car', '2').status, EXIT.usage);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1039 a formed train as Train Guard reads it', async () => {
  assert.deepEqual(linkGaps([1, 2, 3], [3, 1, 9]), { unlinked: [2], unplanned: [9] });
  assert.deepEqual(linkGaps([], []), { unlinked: [], unplanned: [] });
  const lines = gapLines(700, { unlinked: [702], unplanned: [799] });
  assert.match(lines[0], /^!! #700: #702 has a row in the plan table but is not a sub-issue, so no tool of the train sees it: link it \(gh api -X POST repos\/\{owner\}\/\{repo\}\/issues\/700\/sub_issues/);
  assert.match(lines[1], /^== #700: #799 is a sub-issue with no row in the plan table/);
  assert.deepEqual(gapLines(700, undefined), []);

  const body = ['**Kind:** cart', '', '**Short name:** Groomed', '', '**Version:** 0.5.21.1. The next free number.', '', '**State:** draft.', '', PLAN].join('\n');
  const json = () => ({ data: { repository: { issue: { repository: { nameWithOwner: 'example-owner/example-repo' }, title: 'Autopilot train: 🛒 Groomed 0.5.21.1', body, createdAt: '2026-10-16T08:00:00Z', subIssues: { nodes: [901, 903, 904, 950].map((number) => ({ number, title: `car ${number}`, state: 'OPEN', repository: { nameWithOwner: 'example-owner/example-repo' } })) } } } } });
  const calls = [];
  const r = await trainBoard(1100, { gh: (args) => calls.push(args), json, now: new Date('2026-10-16T12:00:00Z') });
  assert.equal(r.ok, true, r.error);
  assert.equal(calls.length, 0, 'a dry run writes and reads no board');
  assert.equal(r.label, '🛒 · 2026-10-16 · Groomed · v0.5.21.1 ·');
  assert.deepEqual(r.gaps, { unlinked: [902], unplanned: [950] });
  assert.deepEqual([...r.numbers], [[901, 1], [903, 2], [904, 3], [950, 4]]);
});

test('#1039 the train-groom skill cites what exists', () => {
  const skill = read(`${systemPrefix()}skills/train-groom/SKILL.md`);
  assert.match(skill, /^---\nname: train-groom\ndescription: /);
  for (const command of [
    'node rational-trains/train/touches.mjs --sides --plan',
    'node rational-trains/quality/train-board.mjs --train',
    'node rational-trains/train/settings.mjs --train',
    'node rational-trains/train/signal.mjs --set-state',
    'node rational-trains/train/versions.mjs next --train',
    'node rational-trains/train/versions.mjs next --manual',
    'node rational-trains/train/manual-step.mjs --train',
    'node rational-trains/train/ambulance.mjs collect --train',
    '/sub_issues',
  ]) assert.ok(skill.includes(command), command);
  for (const file of ['train/touches.mjs', 'quality/train-board.mjs', 'train/settings.mjs', 'train/signal.mjs', 'train/versions.mjs', 'train/manual-step.mjs', 'train/ambulance.mjs']) assert.ok(fs.existsSync(path.join(systemRoot(), file)), file);
  // From its copy, three folders deep in either layout; at the root a link through rational-trains/ is the move's to rewrite.
  const links = [...skill.matchAll(/\]\((\.\.\/[^)#]+)(?:#[^)]*)?\)/g)].map((m) => m[1]).filter((link) => systemPrefix() || !link.includes(`${SYSTEM_FOLDER}/`));
  for (const link of links) assert.ok(fs.existsSync(path.resolve(root, '.claude/skills/train-groom', link)), `the skill links ${link}`);
  assert.match(skill, /never ticks? (?:a|any|the) go box on its own/i);
  assert.match(skill, /\*\*Blocks:\*\* next train/);
  assert.ok(read(`${systemPrefix()}skills/train-polish/SKILL.md`).includes('train-groom'), 'the sibling skill points at it');
});

// protects: [2142-d0a10b] a forming default dropped from the groom skill, so the forming session goes back to keeping it in its own memory
test('[2142-d0a10b] the four forming defaults are in the groom skill, each in the step that reads it', () => {
  const skill = read(`${systemPrefix()}skills/train-groom/SKILL.md`);
  const step1 = skill.slice(skill.indexOf('## 1. The cars'), skill.indexOf('## 2. The version'));
  assert.match(step1, /about \*\*10 cars\*\*[\s\S]*\*\*15–20 cars\*\*[\s\S]*never trimmed to fit the usage window/);
  assert.match(step1, /\*\*A car that adds a metric adds its weekly-report line\*\*[\s\S]*report\/queries\.sql[\s\S]*not measured/);
  assert.match(step1, /\*\*No "N runs under load" in a Done-when\*\*[\s\S]*deterministic test/);
  assert.match(step1, /\*\*One new feature flag per train, two at most\*\*[\s\S]*settings\.mjs --car/);
  assert.match(skill.slice(skill.indexOf('## 7. Show the owner')), /the\s+train's size against step 1's default, and a second feature flag/);
});

// protects: [2141-2fd204] the two skills disagreeing on who ticks a go box, or the groom skill reporting a changed plan ready ungrilled
test('[2141-2fd204] who ticks the go boxes, and a grill after every change to a plan, the same in both skills and trains.md', () => {
  const groom = read(`${systemPrefix()}skills/train-groom/SKILL.md`);
  const grill = read(`${systemPrefix()}skills/train-grill/SKILL.md`);
  const trains = read(`${systemPrefix()}instructions/trains.md`);
  for (const [name, text] of [['train-groom', groom], ['train-grill', grill], ['trains.md', trains]]) {
    assert.ok(/on the owner's\s+direct\s+instruction/.test(text), name);
    assert.ok(!/Not on their word in\s+chat either|go asked for, never ticked/.test(text), name);
  }
  for (const said of ['never ticks over a ❌', "records the owner's words, quoted, and the date in the Authority section"]) assert.ok(groom.includes(said), said);
  assert.ok(/^\*\*Who ticks the go boxes\*\* \(#2141/m.test(trains));
  assert.ok(/^\*\*A changed plan is grilled again\*\* \(#2141/m.test(trains));
  for (const [name, text] of [['train-groom', groom], ['train-grill', grill]]) {
    assert.ok(/\*\*Every later change to a plan/.test(text), name);
    assert.ok(text.includes('Scope of this grill:'), name);
    assert.ok(/A changed plan is\s+grilled again/.test(text), name);
  }
});
