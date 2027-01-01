// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { pathCases } from '../../quality/railgun-check.mjs';
import { pathClass } from '../../quality/railgun.mjs';
import { speedLine } from '../../quality/summary.mjs';
import { readCar } from '../../quality/car-summary.mjs';
import { briefLines, codexOf, trainReviewPart, trainReviewsLine } from '../../train/watch/train-status-brief.mjs';
import { stepStates } from '../../train/watch/train-closeout.mjs';
import { FILES_PER_READ, prFields } from '../../lib/code-host/github/batch.mjs';
import { carFigure, carMoments, diffOf, formatCount, iso, momentsFresh, momentsSql, MOMENTS_TTL_MS, trainLine } from '../../train/watch/train-railgun.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const WATCH = fs.readFileSync(path.join(systemRoot(), 'train/watch/train-watch'), 'utf8');
const BRIEF = fs.readFileSync(path.join(systemRoot(), 'train/watch/train-status-brief.mjs'), 'utf8');
const RAILGUN = fs.readFileSync(path.join(systemRoot(), 'train/watch/train-railgun.mjs'), 'utf8');

const node = (n, files, { merged = null, created = '2026-10-16T10:30:00Z', total = files.length } = {}) => ({ number: n, state: merged ? 'MERGED' : 'OPEN', createdAt: created, mergedAt: merged, files: { totalCount: total, nodes: files } });
const ev = (stage, issue, ts) => ({ stage, detail: `#${issue}`, ts });

test('#1086 the live figure: the same classifier, moments and formula as v_railgun', () => {
  assert.match(RAILGUN, /import \{ formatCommits, linesByClass, rate \} from '\.\.\/\.\.\/quality\/railgun\.mjs'/);
  assert.doesNotMatch(RAILGUN, /changelog\\\.d|__tests__/, 'a copy of the path classifier');
  const diff = diffOf(node(1200, [
    { path: 'train/x.mjs', additions: 300, deletions: 10 },
    { path: 'train/x.test.mjs', additions: 500, deletions: 0 },
    { path: 'docs/x.md', additions: 90, deletions: 0 },
    { path: 'changelog.d/1086.md', additions: 4, deletions: 0 },
    { path: 'rational-trains/x.mjs', additions: 60, deletions: 0 },
  ]));
  assert.deepEqual(diff.byClass, { code: { add: 300, del: 10 }, tests: { add: 500, del: 0 }, docs: { add: 90, del: 0 }, release: { add: 4, del: 0 }, copy: { add: 60, del: 0 } });
  assert.equal(diff.partial, false);
  for (const [p, want] of pathCases()) assert.equal(diffOf(node(1, [{ path: p, additions: 1, deletions: 0 }])).byClass[want].add, 1, `${p} → ${pathClass(p)}`);
  const rows = [ev('status_in_progress', 1086, '1.7921412E9'), ev('status_in_progress', 1086, '2026-10-16T10:00:00Z'), ev('status_in_progress', 1086, '2026-10-16T11:00:00Z'), ev('status_ready', 1086, '2026-10-16T09:59:00Z'), ev('status_ready', 1086, '2026-10-16T11:00:00Z'), ev('status_ready', 1086, '2026-10-16T11:30:00Z'), ev('status_in_progress', 1085, '2026-10-16T10:20:00Z')];
  assert.deepEqual(carMoments(rows, 1086, '2026-10-16T10:30:00.000Z'), { go: '2026-10-16T10:00:00.000Z', ready: '2026-10-16T11:00:00.000Z' });
  assert.equal(carMoments(rows, 1086, null).go, '2026-10-16T11:00:00.000Z');
  assert.deepEqual(carMoments(rows, 999, null), { go: null, ready: null });
  // Running: now stands in for ready. 300 lines of code over 30 minutes.
  const m = { go: '2026-10-16T10:00:00.000Z', ready: null };
  assert.deepEqual(carFigure({ diff, moments: m, now: '2026-10-16T10:30:00.000Z' }), { cell: 'RG 600 l/h', net: 600 });
  assert.equal(carFigure({ diff, moments: { ...m, ready: '2026-10-16T11:00:00.000Z' }, now: '2026-10-16T18:00:00.000Z' }).cell, 'RG 300 l/h');
  assert.equal(carFigure({ diff, moments: m, now: '2026-10-16T10:04:59.000Z' }).cell, '<5 min');
  // BigQuery's epoch seconds are read as the view reads them.
  assert.equal(iso('1.792163183E9'), '2026-10-16T15:06:23.000Z');
  assert.equal(iso('garbage'), null);
});

test('#1086 the column degrades honestly: a dash, or one word that says why', () => {
  const now = '2026-10-16T11:00:00.000Z';
  const go = { go: '2026-10-16T10:00:00.000Z', ready: null };
  const diff = diffOf(node(1200, [{ path: 'a.mjs', additions: 10, deletions: 0 }]));
  assert.equal(carFigure({ diff: null, moments: go, now }).cell, '—', 'no PR, or its diff not read');
  assert.equal(carFigure({ diff, moments: null, now }).cell, 'unread', 'the journal could not be read');
  assert.equal(carFigure({ diff, moments: { go: null, ready: null }, now }).cell, 'no GO');
  const big = diffOf(node(1200, Array.from({ length: FILES_PER_READ }, (_, i) => ({ path: `f${i}.mjs`, additions: 1, deletions: 0 })), { total: 140 }));
  assert.equal(big.partial, true);
  assert.equal(carFigure({ diff: big, moments: go, now }).cell, 'partial');
  const merged = diffOf(node(1200, [{ path: 'a.mjs', additions: 10, deletions: 0 }], { merged: '2026-10-16T10:50:00Z' }));
  assert.equal(carFigure({ diff: merged, moments: go, now }).cell, 'no ready', 'merged with no ready: the view has no net either');
  assert.equal(carFigure({ diff: diffOf(node(1200, [{ path: 'docs/a.md', additions: 40, deletions: 0 }])), moments: go, now }).cell, 'RG 0 l/h');
  assert.equal(diffOf(null), null);
  const STATUS = ['<!-- train-status -->', '**Now:** car 1, #1085, in review.', '', '| # | car | PR | state | Sonnet k/r/f | rounds |', '|---|---|---|---|---|---|', '| 1 | [#1085](x) A | [#1136](y) | 🚃 open | 1 / 1 / 0 | 1 |', '| 2 | [#1086](x) B | – | ⏳ | – | – |'].join('\n');
  const diffs = new Map([[1136, diffOf(node(1136, [{ path: 'a.mjs', additions: 250, deletions: 0 }], { created: '2026-10-16T10:40:00Z' }))]]);
  const moments = { rows: [ev('status_in_progress', 1085, '2026-10-16T10:00:00Z')] };
  const subs = [{ number: 1085, title: 'A', state: 'OPEN' }, { number: 1086, title: 'B', state: 'OPEN' }];
  const lines = briefLines({ status: STATUS, subs, readAt: now, diffs, moments, cols: 200 });
  const row = (n) => lines.find((l) => l.startsWith('CAR\t') && l.includes(`#${n}`));
  assert.match(lines.find((l) => l.startsWith('HEADER\t')), /│ rounds │ railgun +│ title$/);
  assert.match(row(1085), /│ RG 250 l\/h │ A$/);
  assert.match(row(1086), /│ — {10}│ B$/);
  const bars = (l) => [...l.split('\t').slice(-1)[0]].map((c, i) => (c === '│' ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(bars(row(1085)), bars(row(1086)));
  const unread = briefLines({ status: STATUS, subs, readAt: now, diffs, moments: null, cols: 200 });
  assert.match(unread.find((l) => l.startsWith('CAR\t') && l.includes('#1085')), /│ unread +│ A$/);
  assert.equal(unread.find((l) => l.startsWith('RAILGUN\t')), 'RAILGUN\ttrain: Railgun Speed — (the journal could not be read: no GO is known)');
});

test('#1086 the train line: its wall clock, cars with a GO, the peak beside it', () => {
  const d = (n, add, tests, merged) => diffOf(node(n, [{ path: `${n}.mjs`, additions: add, deletions: 0 }, { path: `${n}.test.mjs`, additions: tests, deletions: 0 }], { merged }));
  const cars = [
    { issue: 1, closed: true, diff: d(11, 100, 50, '2026-10-16T11:00:00.000Z'), moments: { go: '2026-10-16T10:00:00.000Z', ready: null } },
    { issue: 2, closed: true, diff: d(12, 200, 0, '2026-10-16T12:00:00.000Z'), moments: { go: '2026-10-16T10:30:00.000Z', ready: null } },
    { issue: 3, closed: true, diff: d(13, 9999, 0, '2026-10-16T13:00:00.000Z'), moments: { go: null, ready: null } },
  ];
  // Every car merged: first GO 10:00 → last merge 12:00, 350 lines, two cars at once at 10:30.
  assert.equal(trainLine(cars, { now: '2026-10-16T20:00:00.000Z', momentsRead: true }), 'train: Railgun Speed: 175 l/h · 350 lines of code and tests in 2.0 h, first GO → last merge · 2 cars with a GO, peak 2 at once');
  const running = [...cars, { issue: 4, closed: false, diff: null, moments: { go: '2026-10-16T12:30:00.000Z', ready: null } }];
  assert.equal(trainLine(running, { now: '2026-10-16T13:00:00.000Z', momentsRead: true }), "train: Railgun Speed so far: 117 l/h · 350 lines of code and tests in 3.0 h, first GO → now · 3 cars with a GO, peak 2 at once · 1 car's lines not visible yet");
  assert.equal(trainLine([{ issue: 1, closed: false, diff: null, moments: { go: null, ready: null } }], { now: '2026-10-16T13:00:00.000Z', momentsRead: true }), 'train: Railgun Speed — (no car has a GO yet)');
});

test('#1086 the cost: no call of its own, the journal read once in a while', () => {
  assert.doesNotMatch(BRIEF, /'api'|quality\/gh\.mjs/, "#1280: the diffs are the station's, in the snapshot");
  assert.equal(prFields([1136, 1136, 0, NaN]), 'pr1136: pullRequest(number: 1136) { number state createdAt mergedAt files(first: 100) { totalCount nodes { path additions deletions } } commits(first: 100) { totalCount nodes { commit { oid } } } }');
  assert.equal(prFields([]), '');
  assert.match(momentsSql([1086, 1085, 1086]), /car_events_latest` WHERE stage IN \('status_in_progress', 'status_ready'\) AND detail IN \('#1086', '#1085'\) AND repo = '\{\{repo\}\}'$/);
  assert.equal(momentsSql([]), null);
  const at = '2026-10-16T10:00:00.000Z';
  const later = (ms) => new Date(Date.parse(at) + ms).toISOString();
  assert.equal(momentsFresh({ at, issues: [1, 2], rows: [] }, [1, 2], later(MOMENTS_TTL_MS - 1)), true);
  assert.equal(momentsFresh({ at, issues: [1, 2], rows: [] }, [1, 2], later(MOMENTS_TTL_MS)), false);
  assert.equal(momentsFresh({ at, issues: [1], rows: [] }, [1, 2], later(1)), false);
  assert.equal(momentsFresh(null, [1], at), false);
  assert.match(WATCH, /train-status-brief\.mjs" "\$N" --cols \$\(\(COLS - 1\)\) --snapshot "\$SNAPSHOT"/);
  assert.match(WATCH, /RAILGUN\) RGLINE=\$REST/);
  assert.match(WATCH, /CODEX\|RAILGUN\) echo " \$REST"/);
});

test('#1086 the whole-train reviews: Codex and DeepSeek as equals, each in its own state', () => {
  const before = 'Codex over the whole train: – (it reads the train once, at the close-out) · DeepSeek over the whole train: – (it reads the train once, at the close-out)';
  const two = ['codex', 'deepseek'];
  assert.equal(trainReviewsLine({}, { on: two }), before);
  assert.equal(trainReviewsLine({}, { step: 'open', on: two }), before);
  const review = (who, kept, gates, cost = '~$0.40') => `### ${who} train review: ${gates.length} PRs, abc1234\n\nKept findings: ${kept} (critical: 0) · dropped by the quote gate: 0 · 9s · tokens 0 in (0 cached), 0 out · ${cost}\n\n| PR | gate | kept | dropped |\n|---|---|---|---|\n${gates.map(([pr, gate, k]) => `| #${pr} | \`${gate}\` | ${k} | 0 |`).join('\n')}\n`;
  const codex = codexOf(review('Codex', 2, [[1131, 'PASS', 1], [1133, 'FAIL (1 critical finding)', 1]]), 1140);
  assert.deepEqual([codex.briefs, codex.unread, codex.byPr.get(1133)], [2, [], '1']);
  const failed = codexOf(review('DeepSeek', 0, [[1131, 'FAIL (exit 1, empty answer)', 0], [1133, 'FAIL (empty answer)', 0]], 'cost unknown'), 1140);
  assert.equal(trainReviewPart(failed), 'failed, no usage returned');
  assert.equal(trainReviewsLine({ codex, deepseek: failed }, { on: two }),'Codex over the whole train: kept 2, of them critical 0 · $0.40 · DeepSeek over the whole train: failed, no usage returned · triage on #1140');
  const partly = codexOf(review('DeepSeek', 1, [[1131, 'PASS', 1], [1133, 'FAIL (empty answer)', 0]]), 1140);
  assert.equal(trainReviewPart(partly), 'kept 1, of them critical 0 · $0.40 · incomplete: 1 of 2 briefs read; unread: #1133');
  assert.equal(trainReviewsLine({ codex }, { step: 'done', on: two }),"Codex over the whole train: kept 2, of them critical 0 · $0.40 · DeepSeek over the whole train: not run (the close-out's step 1 is ticked and no review was posted) · triage on #1140");
  assert.equal(trainReviewPart(null, 'skipped'), 'not run (the close-out says step 1 is not needed)');
  const closeOutBody = fs.readFileSync(path.join(root, '.github/ISSUE_TEMPLATE/train-close-out.md'), 'utf8').replace(/^- \[ \] \*\*1\. /m, '- [x] **1. ');
  assert.match(briefLines({ status: '', codex, closeOutSteps: stepStates(closeOutBody) }).find((l) => l.startsWith('CODEX\t')), /DeepSeek over the whole train: not run \(the close-out's step 1 is ticked/);
});

test("#1086 the car's summary carries the same figure, from v_railgun", async () => {
  const row = { go_at: '1.792163183E9', ready_at: '1.792166444173E9', prs_merged: '1', prs_with_lines: '1', code_add: '907', tests_add: '321', go_to_ready_min: '54.3', go_to_merged_min: '60.2', rg_net: '1001.28', rg_gross: '1219.4', refactor_heavy: 'false' };
  assert.match(speedLine(row), /^\*\*Speed\*\* \(Railgun: lines an hour of verified work, to compare our own runs; not comparable to a human figure\): net 1001 \(907 lines of code, GO → ready .+\) · gross 1219 \(1228 of code and tests, GO → merged .+\)$/);
  assert.match(speedLine({ ...row, refactor_heavy: true }), /refactor-heavy \(flagged, never corrected\)$/);
  assert.match(speedLine(null), /not measured: no row in `v_railgun` for this car yet$/);
  assert.match(speedLine({ ...row, go_at: null }), /not measured: no gate GO recorded/);
  assert.match(speedLine({ ...row, code_add: null, prs_with_lines: '0' }), /not measured: lines recorded for 0 of its 1 merged PRs$/);
  assert.match(speedLine({ ...row, rg_net: null, ready_at: null }), /net not measured \(no ready recorded\)/);
  const sent = [];
  const text = (sql) => sql.bigquery ?? sql;
  const ok = await readCar(1133, { token: 't', queryImpl: async (sql) => (sent.push(text(sql)), /cars_latest/.test(text(sql)) ? [{ pr: 1133, car_issue: 1084, branch: 'feat/1084-x' }] : /v_railgun/.test(text(sql)) ? [{ ...row, prs: [{ v: '1133' }] }] : []) });
  assert.deepEqual(ok.railgun, row);
  assert.match(sent.find((s) => /v_railgun/.test(s)), /WHERE car_issue = 1084 AND repo = '\{\{repo\}\}'$/);
  const failed = await readCar(1133, { token: 't', queryImpl: async (sql) => { if (/v_railgun/.test(text(sql))) throw new Error('no view'); return /cars_latest/.test(text(sql)) ? [{ pr: 1133, car_issue: null, branch: 'feat/x' }] : []; } });
  assert.equal(failed.railgun, null);
});

test('#1086 review fixes: a cut car, a 0 from nothing, moments without the car, comments unread', () => {
  const merged = diffOf(node(11, [{ path: 'a.mjs', additions: 120, deletions: 0 }], { merged: '2026-10-16T11:00:00.000Z' }));
  const cut = diffOf(node(12, [{ path: 'b.mjs', additions: 9000, deletions: 0 }]));
  const cars = [
    { issue: 1, closed: true, diff: merged, moments: { go: '2026-10-16T10:00:00.000Z', ready: null } },
    { issue: 2, closed: true, diff: cut, moments: { go: '2026-10-16T09:00:00.000Z', ready: null } },
  ];
  assert.equal(trainLine(cars, { now: '2026-10-16T20:00:00.000Z', momentsRead: true }), 'train: Railgun Speed: 120 l/h · 120 lines of code and tests in 1.0 h, first GO → last merge · 1 car with a GO, peak 1 at once');
  assert.equal(trainLine([{ issue: 2, closed: true, diff: cut, moments: { go: '2026-10-16T09:00:00.000Z', ready: null } }], { now: '2026-10-16T20:00:00.000Z', momentsRead: true }), 'train: Railgun Speed — (no car has a GO yet)');
  assert.equal(trainLine([{ issue: 3, closed: false, diff: null, moments: { go: '2026-10-16T09:00:00.000Z', ready: null } }], { now: '2026-10-16T10:00:00.000Z', momentsRead: true }), "train: Railgun Speed — (no car's lines are visible yet: 1 car with a GO, none with a readable diff)");
  const STATUS = ['<!-- train-status -->', '**Now:** x', '', '| # | car | PR | state | rounds |', '|---|---|---|---|---|', '| 1 | [#1085](x) A | [#11](y) | 🚃 open | 1 |', '| 2 | [#1086](x) B | [#12](y) | 🚃 open | 1 |'].join('\n');
  const lines = briefLines({ status: STATUS, readAt: '2026-10-16T12:00:00.000Z', diffs: new Map([[11, merged], [12, cut]]), moments: { at: '2026-10-16T09:00:00.000Z', issues: [1085], rows: [ev('status_in_progress', 1085, '2026-10-16T10:00:00Z'), ev('status_ready', 1085, '2026-10-16T10:40:00Z')] }, cols: 200 });
  assert.match(lines.find((l) => l.startsWith('CAR\t') && l.includes('#1086')), /│ unread +│/);
  assert.match(lines.find((l) => l.startsWith('CAR\t') && l.includes('#1085')), /│ RG 180 l\/h │/);
  assert.equal(trainReviewsLine({}, { step: 'done', read: false, on: ['codex', 'deepseek'] }),"Codex over the whole train: unread (the close-out issue's comments could not be read) · DeepSeek over the whole train: unread (the close-out issue's comments could not be read)");
  const closeOutBody = fs.readFileSync(path.join(root, '.github/ISSUE_TEMPLATE/train-close-out.md'), 'utf8').replace(/^- \[ \] \*\*1\. /m, '- [x] **1. ');
  assert.match(briefLines({ status: '', closeOutSteps: stepStates(closeOutBody), reviewsRead: false }).find((l) => l.startsWith('CODEX\t')), /Codex over the whole train: unread/);
});

test('#1140 a merged car with no diff this tick: no figure, with the note, not a smaller one', () => {
  const read = diffOf(node(11, [{ path: 'a.mjs', additions: 120, deletions: 0 }], { merged: '2026-10-16T11:00:00.000Z' }));
  const cars = [
    { issue: 1, closed: true, merged: true, diff: read, moments: { go: '2026-10-16T10:00:00.000Z', ready: null } },
    { issue: 2, closed: true, merged: true, diff: null, moments: { go: '2026-10-16T09:00:00.000Z', ready: null } },
  ];
  assert.equal(trainLine(cars, { now: '2026-10-16T20:00:00.000Z', momentsRead: true }), "train: Railgun Speed: — · 120 lines of code and tests in ? h, first GO → last merge · 2 cars with a GO, peak ? at once · 1 car's lines not visible yet");
  assert.equal(trainLine([cars[0], { ...cars[1], merged: false }], { now: '2026-10-16T20:00:00.000Z', momentsRead: true }), 'train: Railgun Speed: 120 l/h · 120 lines of code and tests in 1.0 h, first GO → last merge · 1 car with a GO, peak 1 at once');
  const early = diffOf(node(13, [{ path: 'c.mjs', additions: 500, deletions: 0 }]));
  assert.equal(trainLine([cars[0], { ...cars[1], diff: early }], { now: '2026-10-16T20:00:00.000Z', momentsRead: true }), "train: Railgun Speed: — · 620 lines of code and tests in ? h, first GO → last merge · 2 cars with a GO, peak ? at once · 1 merged car's merge time not read yet");
  const STATUS = ['<!-- train-status -->', '**Now:** x', '', '| # | car | PR | state | rounds |', '|---|---|---|---|---|', '| 1 | [#1085](x) A | [#11](y) | ✅ merged | 1 |', '| 2 | [#1086](x) B | [#12](y) | ✅ merged | 1 |'].join('\n');
  const lines = briefLines({ status: STATUS, readAt: '2026-10-16T12:00:00.000Z', diffs: new Map([[11, read]]), moments: { at: '2026-10-16T11:30:00.000Z', issues: [1085, 1086], rows: [ev('status_in_progress', 1085, '2026-10-16T10:00:00Z'), ev('status_in_progress', 1086, '2026-10-16T09:00:00Z')] } });
  assert.match(lines.find((l) => l.startsWith('RAILGUN\t')), /Railgun Speed: — · .* in \? h,.* 2 cars with a GO, peak \? at once · 1 car's lines not visible yet/);
});

test('#1566 live: a format-only commit shows `format`, its lines apart from the train line', () => {
  const FMT = 'f'.repeat(40);
  const withCommits = (n, files, oids, o = {}) => ({ ...node(n, files, o), commits: { totalCount: o.commits ?? oids.length, nodes: oids.map((oid) => ({ commit: { oid } })) } });
  assert.equal(formatCount(withCommits(1, [], ['a'.repeat(40), FMT.toUpperCase()]), [FMT]), 1);
  assert.equal(formatCount(withCommits(1, [], ['a'.repeat(40)]), [FMT]), 0);
  assert.equal(formatCount(node(1, []), [FMT]), null, 'no commit list: unknown, never 0');
  assert.equal(formatCount(withCommits(1, [], ['a'.repeat(40)], { commits: 140 }), [FMT]), null, 'cut short with none found: unknown');
  assert.equal(formatCount(withCommits(1, [], [FMT], { commits: 140 }), [FMT]), 1);
  const go = { go: '2026-10-16T10:00:00.000Z', ready: null };
  const now = '2026-10-16T11:00:00.000Z';
  const reformat = diffOf(withCommits(1540, Array.from({ length: FILES_PER_READ }, (_, i) => ({ path: `f${i}.mjs`, additions: 150, deletions: 140 })), [FMT, 'a'.repeat(40)], { total: 800, merged: '2026-10-16T10:50:00.000Z' }), [FMT]);
  assert.equal(reformat.format, 1);
  assert.deepEqual(carFigure({ diff: reformat, moments: { ...go, ready: '2026-10-16T10:40:00.000Z' }, now }), { cell: 'format', net: null });
  const plain = diffOf(withCommits(1541, [{ path: 'a.mjs', additions: 120, deletions: 0 }], ['b'.repeat(40)], { merged: '2026-10-16T11:00:00.000Z' }), [FMT]);
  assert.equal(plain.format, 0);
  assert.equal(carFigure({ diff: plain, moments: { ...go, ready: '2026-10-16T10:30:00.000Z' }, now }).cell, 'RG 240 l/h');
  assert.equal(diffOf(withCommits(1540, [{ path: 'a.mjs', additions: 1, deletions: 0 }], [FMT]), []).format, 0);
  const cars = [
    { issue: 1, closed: true, merged: true, diff: reformat, moments: { go: '2026-10-16T09:00:00.000Z', ready: null } },
    { issue: 2, closed: true, merged: true, diff: plain, moments: go },
  ];
  assert.equal(trainLine(cars, { now: '2026-10-16T20:00:00.000Z', momentsRead: true }), 'train: Railgun Speed: 60 l/h · 120 lines of code and tests in 2.0 h, first GO → last merge · 2 cars with a GO, peak 2 at once · 1 car with a reformat commit, its lines apart');
  assert.equal(trainLine([cars[0]], { now: '2026-10-16T20:00:00.000Z', momentsRead: true }), "train: Railgun Speed — (no car's own lines are visible here: 1 car with a reformat commit, its lines apart)");
  const { format, ...old } = plain;
  assert.equal(format, 0);
  assert.equal(carFigure({ diff: old, moments: { ...go, ready: '2026-10-16T10:30:00.000Z' }, now }).cell, 'RG 240 l/h');
});
