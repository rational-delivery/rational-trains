// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { LARGE_CODE_LINES, postSizeStatus, prSize, readPrSize, SIZE_CLASSES, SIZE_CONTEXT, sizeClass, sizeClasses, sizeClassesOf, sizeLine, sizeStatusText } from '../../quality/pr-size.mjs';
import { lineKinds, movedBlocks, PATH_CLASSES, releaseNames } from '../../quality/railgun.mjs';
import { humanHours, kindOf } from '../../quality/human.mjs';
import { releaseThrough, unsetRelease } from './release-facts.mjs';
import { OLD_RELEASE_FILES, releaseFiles } from '../../train/release-files.mjs';
import { PR_SIZE_CASE, PR_SIZE_COLUMNS, PR_SIZE_WANT, prSizeSql, SIZE_PATH_CASES } from '../../quality/pr-size-check.mjs';
import { renderCar } from '../car-report.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { FACT_PLACEHOLDERS } from '../../lib/config.mjs';

const root = productRoot();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const VIEW = read(`${systemPrefix()}quality/views/v_pr_size.sql`);

const sqlClasses = (sql) => [...sql.matchAll(/WHEN REGEXP_CONTAINS\(path, r'([^']+)'\) THEN '(\w+)'/g)].map((m) => [m[2], m[1]]);

test('#1254 the size classes: the SQL and the module agree, pattern for pattern and path for path', () => {
  const sql = sqlClasses(VIEW.replaceAll('{{release_files}}', FACT_PLACEHOLDERS.release_files(() => null)));
  assert.deepEqual(sql.map(([name]) => name), SIZE_CLASSES.map(([name]) => name));
  assert.deepEqual(sql.map(([, source]) => source), SIZE_CLASSES.map(([, re]) => re.source.replaceAll('\\/', '/')));
  assert.match(VIEW, /ELSE 'code'\s+END AS class/);
  const railgun = Object.fromEntries(PATH_CLASSES);
  assert.equal(Object.fromEntries(SIZE_CLASSES).docs, railgun.docs);
  assert.equal(Object.fromEntries(SIZE_CLASSES).tests, railgun.tests);
  const bySql = (p) => sql.find(([, source]) => new RegExp(source).test(p))?.[0] ?? 'code';
  for (const [p, want] of SIZE_PATH_CASES) {
    assert.equal(sizeClass(p, SIZE_CLASSES), want, `pr-size.mjs: ${p}`);
    assert.equal(bySql(p), want, `v_pr_size.sql: ${p}`);
  }
  assert.deepEqual([...new Set(SIZE_PATH_CASES.map(([, c]) => c))].sort(), ['code', 'copy', 'docs', 'generated', 'release', 'tests']);
});

test('#1728 prSize(): the classes, renames counting 0, and large over 250 bare code lines', () => {
  assert.equal(LARGE_CODE_LINES, 250);
  const size = prSize([
    { filename: 'src/a.js', status: 'modified', additions: 100, deletions: 20 },
    { filename: 'src/moved.js', status: 'renamed', additions: 20, deletions: 10 },
    { filename: 'src/same.js', status: 'renamed', additions: 0, deletions: 0 },
    { filename: 'src/a.test.js', status: 'added', additions: 80, deletions: 0 },
    { filename: 'docs/x.md', additions: 30, deletions: 5 },
    { filename: 'changelog.d/1.md', additions: 3, deletions: 0 },
    { filename: 'pnpm-lock.yaml', additions: 200, deletions: 50 },
    { path: 'apps/web/src/metrics/formulas.generated.json', additions: 40, deletions: 40 },
    { filename: '', additions: 9, deletions: 9 },
  ]);
  assert.deepEqual(size, { files: 8, pureRenames: 1, bare: 150, barePartial: true, moved: 0, comments: 0, typeComments: 0, blanks: 0, code: 150, tests: 80, docs: 35, release: 3, generated: 330, copy: 0, total: 598, cap: 250, large: false });
  assert.equal(prSize([{ filename: 'src/b.js', additions: 200, deletions: 50 }]).large, false);
  assert.equal(prSize([{ filename: 'src/b.js', additions: 251, deletions: 0 }]).large, true);
  const counted = (blank) => prSize([{ path: 'src/b.js', additions: 300, deletions: 0, comment_additions: 49, comment_deletions: 0, blank_additions: blank, blank_deletions: 0, type_comment_additions: 0, moved_additions: 0, moved_deletions: 0 }]);
  assert.deepEqual([counted(1).bare, counted(1).large], [250, false], '300 code lines with 50 comments and blanks: 250 bare');
  assert.deepEqual([counted(0).bare, counted(0).large], [251, true]);
  assert.deepEqual(prSize([]), { files: 0, pureRenames: 0, bare: 0, barePartial: false, moved: 0, comments: 0, typeComments: 0, blanks: 0, code: 0, tests: 0, docs: 0, release: 0, generated: 0, copy: 0, total: 0, cap: 250, large: false });
  assert.match(VIEW, /IFNULL\(d\.bare_code_lines, 0\) > p\.max_code_lines\) AS large$/m);
  const scorecard = read(`${systemPrefix()}quality/views/v_train_scorecard.sql`);
  assert.match(scorecard, /COUNTIF\(large\) AS large_prs/);
  assert.doesNotMatch(scorecard.replace(/^\s*--.*$/gm, ''), /\b(400|250)\b/);
});

test('#1254 v_pr_size fixture: the module gives every recorded row, and only fixture rows are read', () => {
  for (const what of ['v_pr_size', 'paths']) {
    const sql = prSizeSql(VIEW, what);
    assert.ok(!sql.includes('{{project}}.{{dataset}}'), `${what}: a production view is still read`);
    assert.ok(!/CREATE OR REPLACE VIEW/.test(sql));
  }
  const col = (row, name) => row[PR_SIZE_COLUMNS.indexOf(name)];
  for (const row of PR_SIZE_WANT.filter((r) => col(r, 'recorded'))) {
    const pr = col(row, 'pr');
    const cap = col(row, 'max_code_lines');
    const s = prSize(PR_SIZE_CASE.diffs.filter((d) => d.pr === pr), undefined, cap ?? LARGE_CODE_LINES);
    assert.deepEqual(
      [s.files, s.pureRenames, s.bare, s.barePartial, s.moved, s.comments, s.typeComments, s.blanks, s.code, s.tests, s.docs, s.release, s.generated, s.copy, s.total, cap == null ? null : s.large],
      ['files', 'pure_renames', 'bare_code_lines', 'bare_partial', 'moved_code_lines', 'code_comment_lines', 'code_type_comment_lines', 'code_blank_lines', 'code_lines', 'tests_lines', 'docs_lines', 'release_lines', 'generated_lines', 'copy_lines', 'total_lines', 'large'].map((n) => col(row, n)),
      `PR ${pr}`,
    );
  }
  assert.deepEqual(PR_SIZE_WANT.find((r) => col(r, 'pr') === 9804).slice(4).filter((v, i) => PR_SIZE_COLUMNS[i + 4] !== 'max_code_lines'), Array(PR_SIZE_COLUMNS.length - 5).fill(null));
  assert.ok(!PR_SIZE_WANT.some((r) => col(r, 'pr') === 9807));
});

// protects: a refresh of a product's copy of the system counted as code or as hours, or the system's own files at its root as the copy
test('#407 the copy: its lines in no count and said as not counted; the system at the root counts as before', () => {
  const refresh = prSize(PR_SIZE_CASE.diffs.filter((d) => d.pr === 9810));
  assert.deepEqual([refresh.bare, refresh.code, refresh.docs, refresh.release, refresh.copy, refresh.total, refresh.files], [0, 0, 0, 0, 79, 0, 4]);
  assert.match(sizeLine(refresh), / · generated 0 · copy 79, not counted · 0 in all, 4 files$/);
  assert.doesNotMatch(sizeLine(prSize([{ filename: 'quality/pr-size.mjs', additions: 5, deletions: 0 }])), /copy/);
  assert.deepEqual(['quality/pr-size.mjs', 'cloud-reviewer/test/a.test.mjs', 'docs/a.md'].map((p) => sizeClass(p)), ['code', 'tests', 'docs']);
  assert.deepEqual(['rational-trains/a.js', 'rational-trains.copy', 'quality/a.js'].map(kindOf), ['skip', 'skip', 'code'], 'the human estimate skips the copy too');
  assert.equal(humanHours({ files: PR_SIZE_CASE.diffs.filter((d) => d.pr === 9810) }), 1, 'a refresh of the copy is its PR alone');
});

test('#1727 bare code lines: the module on patches and on rows, partial said, the view the same rule', () => {
  assert.match(VIEW, /SUM\(IF\(class = 'code', changed - IFNULL\(comments \+ blanks, 0\) - IFNULL\(moved_deletions, 0\), 0\)\) AS bare_code_lines/);
  assert.match(VIEW, /LOGICAL_OR\(class = 'code' AND changed > 0 AND \(comments IS NULL OR moved_deletions IS NULL\)\) AS bare_partial/);
  const github = [
    { filename: 'src/a.mjs', status: 'modified', additions: 4, deletions: 1, patch: '@@ -1,3 +1,6 @@\n x();\n-// gone\n+/** @param {number} n */\n+\n+y(n);\n+  // why\n z();' },
    { filename: 'src/a.test.mjs', status: 'added', additions: 2, deletions: 0, patch: '@@ -0,0 +1,2 @@\n+// a test comment\n+t();' },
    { filename: 'img/b.png', status: 'added', additions: 0, deletions: 0 },
  ];
  const fromPatch = prSize(github);
  assert.deepEqual([fromPatch.bare, fromPatch.code, fromPatch.comments, fromPatch.typeComments, fromPatch.blanks, fromPatch.barePartial, fromPatch.tests], [1, 5, 3, 1, 1, false, 2]);
  const moves = movedBlocks(github);
  const rows = github.map(({ filename, patch, ...f }) => ({ path: filename, ...f, ...lineKinds(filename, patch, f), ...moves.get(filename) }));
  assert.deepEqual(prSize(rows), fromPatch, 'car_diffs rows give what the patches gave');
  const cut = prSize([...github, { filename: 'src/c.js', additions: 9, deletions: 0, patch: '@@ -0,0 +1,9 @@\n+// one' }]);
  assert.deepEqual([cut.bare, cut.barePartial, cut.comments], [10, true, 3], 'an unreadable patch: its 9 lines whole, and said');
  const col = (row, name) => row[PR_SIZE_COLUMNS.indexOf(name)];
  const want = PR_SIZE_WANT.find((r) => col(r, 'pr') === 9801);
  assert.match(sizeLine(prSize(PR_SIZE_CASE.diffs.filter((d) => d.pr === 9801))), new RegExp(`^\\*\\*Size:\\*\\* \\*\\*${col(want, 'bare_code_lines')} code lines\\*\\* without comments and blanks · ${col(want, 'code_lines')} with them \\(${col(want, 'code_comment_lines')} comments, of them ${col(want, 'code_type_comment_lines')} type annotations; ${col(want, 'code_blank_lines')} blank\\) · `));
});

test('#1254 the car report shows the size line, with the files each reviewer read', () => {
  const size = prSize([
    { filename: 'src/a.js', additions: 380, deletions: 40 },
    { filename: 'src/a.test.js', additions: 200, deletions: 0 },
    { filename: 'src/old.js', status: 'renamed', additions: 0, deletions: 0 },
  ]);
  assert.equal(
    sizeLine(size, [{ name: 'Sonnet', read: 3, of: 3 }, { name: 'Gemini', read: 1, of: 3 }]),
    '**Size:** **420 code lines** without comments and blanks (at most: a code file had no readable patch, its lines counted whole) · 420 with them (0 comments, of them 0 type annotations; 0 blank) · tests 200 · docs 0 · release 0 · generated 0 · 620 in all, 3 files, 1 of them pure rename (0 lines) · changed files read: Sonnet 3/3, Gemini 1/3 · **large**: over 250 code lines without comments and blanks (a car is split at planning; nothing blocks on it)',
  );
  assert.equal(sizeLine(prSize([{ filename: 'a.js', additions: 2, deletions: 0, patch: '@@ -0,0 +1,2 @@\n+// one\n+x();' }])), '**Size:** **1 code line** without comments and blanks · 2 with them (1 comment, of them 0 type annotations; 0 blank) · tests 0 · docs 0 · release 0 · generated 0 · 2 in all, 1 file');
  assert.equal(sizeLine(null), "**Size:** not read (GitHub's file list of the PR could not be read).");
  const HEAD = 'abc1234def5678abc1234def5678abc1234def56';
  const sonnet = { head: HEAD, gate: 'PASS', kept: [], dropped: [], stray: [], changedRead: 2, diffFiles: 3 };
  const body = renderCar({ pr: 9, head: HEAD, tests: null, sonnet, rows: [], version: null, size });
  const lines = body.split('\n');
  const at = lines.findIndex((l) => l.startsWith('**Size:**'));
  assert.ok(at > 0 && at < lines.findIndex((l) => l.startsWith('**Reviews**')), 'the size line is above the reviews');
  assert.match(lines[at], /^\*\*Size:\*\* \*\*420 code lines\*\* .* changed files read: Sonnet 2\/3 · \*\*large\*\*/);
  assert.deepEqual(JSON.parse(body.match(/<!-- car-report-data (.*) -->/)[1]).size, size);
  assert.ok(!renderCar({ pr: 9, head: HEAD, tests: null, sonnet, rows: [], version: null }).includes('**Size:**'));
  assert.match(renderCar({ pr: 9, head: HEAD, tests: null, sonnet, rows: [], version: null, size: null }), /^\*\*Size:\*\* not read/m);
  const asked = [];
  const pages = [[{ filename: 'src/a.js', status: 'added', additions: 1, deletions: 0 }], [{ filename: 'docs/a.md', status: 'added', additions: 2, deletions: 0 }]];
  assert.deepEqual(readPrSize(9, { repo: 'o/r', gh: (args) => (asked.push(args.join(' ')), pages) }).total, 3);
  assert.deepEqual(asked, ['api --paginate --slurp repos/o/r/pulls/9/files?per_page=100']);
  assert.throws(() => readPrSize(9, { repo: 'o/r', gh: () => ({ message: 'Not Found' }) }), /not a list/);
});

// protects: [2141-fa9f59] a skill that splits a car over the cap and within the split threshold, or names the threshold as a bare number
test('#1728 #801 [2141-fa9f59] the grooming rule: every car says its size, is whole, large over the cap, split only above RT_CAR_SPLIT_CODE_LINES and only into wholes', () => {
  for (const file of [`${systemPrefix()}skills/train-groom/SKILL.md`, '.claude/skills/train-groom/SKILL.md', `${systemPrefix()}skills/train-grill/SKILL.md`, '.claude/skills/train-grill/SKILL.md']) {
    const skill = read(file);
    assert.ok(/`RT_CAR_MAX_CODE_LINES`[^.]{0,20}250 by default[\s\S]{0,160}?(?:says|makes it) `large`/.test(skill), file);
    assert.ok(/split threshold,\s+`RT_CAR_SPLIT_CODE_LINES` \(450 by default/.test(skill), file);
    assert.ok(!/code lines without comments is\s+split|\b450 code lines/.test(skill), file);
  }
  for (const file of [`${systemPrefix()}skills/train-groom/SKILL.md`, '.claude/skills/train-groom/SKILL.md']) {
    const skill = read(file);
    assert.match(skill, /\*\*Size:\*\* large\n\n {2}The reason: kept whole on purpose, one connected and finished change\./, file);
    assert.match(skill, /\*\*Size:\*\* about 120 code lines/, file);
    assert.match(skill, /\*\*A car is whole, connected and\s+finished\*\*/, file);
    assert.match(skill, /\*\*A split that would leave two halves that cannot stand\s+alone is\s+wrong\*\*/, file);
    assert.match(skill, /\*\*Every car carries the estimate\*\*/, file);
    assert.doesNotMatch(skill, /~?400 code lines/, file);
    assert.match(skill, /\*\*A split\s+or a move estimates its moved lines once\*\*[\s\S]*?with the reason `a move`/, file);
  }
});

test("#1597 the size classes' release is the product's release files; unset or off, today's", () => {
  const sources = (classes) => classes.map(([name, re]) => [name, re.source]);
  const old = sources(SIZE_CLASSES);
  assert.deepEqual(sources(sizeClassesOf(releaseNames(unsetRelease()))), old, "unset: today's classes");
  assert.deepEqual(sources(sizeClassesOf(releaseNames(releaseThrough('RT_PRODUCT_FACTS=off\n')))), old, "off: today's, whatever the product's file says");
  assert.deepEqual(sources(sizeClasses()), sources(sizeClassesOf(releaseNames(releaseFiles()))), "the product's own values: its own release files");

  const theirs = sizeClassesOf(releaseNames(releaseThrough()));
  for (const p of ['meta/REL', 'HISTORY.md', 'site/notes.json', 'changelog.d/1597.md']) assert.equal(sizeClass(p, theirs), 'release', p);
  assert.equal(sizeClass('pnpm-lock.yaml', theirs), 'generated');
  assert.equal(sizeClass('VERSION', theirs), 'code', "the first product's version file is another product's code");
  assert.equal(sizeClass(OLD_RELEASE_FILES.notesGenerated, theirs), 'generated', 'a generated file all the same, not a release file');
  assert.equal(sizeClass(OLD_RELEASE_FILES.notesClient, theirs), 'docs');
  const files = [
    { filename: 'meta/REL', additions: 1, deletions: 1 },
    { filename: 'HISTORY.md', additions: 5, deletions: 0 },
    { filename: 'src/x.js', additions: 3, deletions: 0 },
  ];
  assert.deepEqual([prSize(files, theirs).release, prSize(files, theirs).code], [7, 3]);
  assert.deepEqual([prSize(files, SIZE_CLASSES).release, prSize(files, SIZE_CLASSES).code, prSize(files, SIZE_CLASSES).docs], [0, 5, 5], "the first product's classes: another product's files are not its release");
});

const sized = (bare) => prSize([{ filename: 'src/a.js', additions: bare, deletions: 0, patch: `@@ -0,0 +1,${bare} @@\n${Array.from({ length: bare }, () => '+x();').join('\n')}` }]);

test('#1729 the size line says the estimate beside the actual', () => {
  const size = sized(168);
  const line = (est) => sizeLine(size, [], est);
  assert.match(line({ issue: 1729, size: { lines: 120 } }), /^\*\*Size:\*\* \*\*168 code lines\*\* without comments and blanks · estimate about 120 · actual 168 \(1\.4×\) · 168 with them /);
  assert.match(line({ issue: 1729, size: { large: true, reason: 'one move of a file, nothing else' } }), / blanks · declared large: one move of a file, nothing else · 168 with them /);
  assert.match(line({ issue: 1729, size: null }), / blanks · no estimate on #1729 · 168 with them /);
  assert.match(line({ issue: 1729, error: 'HTTP 404' }), / blanks · the estimate on #1729 was not read \(HTTP 404\) · /);
  assert.match(line({ issue: null }), / blanks · no estimate \(no car issue in the branch or the title\) · /);
  assert.match(line({ issue: 1729, size: { lines: 0 } }), / blanks · estimate about 0 · actual 168 · 168 with them /);
  assert.equal(line(undefined), sizeLine(size));

  const HEAD = 'abc1234def5678abc1234def5678abc1234def56';
  const sonnet = { head: HEAD, gate: 'PASS', kept: [], dropped: [], stray: [], changedRead: 1, diffFiles: 1 };
  const data = (estimate) => JSON.parse(renderCar({ pr: 9, head: HEAD, tests: null, sonnet, rows: [], version: null, size, estimate }).match(/<!-- car-report-data (.*) -->/)[1]).size;
  assert.deepEqual(data({ issue: 1729, size: { lines: 120 } }), { ...size, estimate: 120, declaredLarge: false, ratio: 1.4 });
  assert.deepEqual(data({ issue: 1729, size: { large: true, reason: 'r' } }), { ...size, estimate: null, declaredLarge: true, ratio: null });
  assert.deepEqual(data(undefined), size);
});

test('#1729 the size status: success always, under 140 characters, a failed write only warns', () => {
  assert.equal(SIZE_CONTEXT, 'rational-trains/size');
  assert.equal(sizeStatusText(sized(168), { issue: 1729, size: { lines: 120 } }), '168 bare code lines, estimate 120 (1.4×)');
  assert.equal(sizeStatusText(sized(312), { issue: 1729, size: null }), `large: 312 bare code lines, over ${LARGE_CODE_LINES}, no estimate on #1729`);
  assert.equal(sizeStatusText(sized(312), { issue: 1729, size: { large: true, reason: 'r' } }), 'large: 312 bare code lines, over 250, declared large');
  assert.equal(sizeStatusText(prSize([{ filename: 'src/a.js', additions: 9, deletions: 0 }]), { issue: 1729, error: 'x' }), 'at most 9 bare code lines, estimate not read');
  const huge = { ...sized(1), bare: 123_456_789_012, barePartial: true, large: true };
  for (const est of [undefined, { issue: null }, { issue: 999_999, size: null }, { issue: 1, size: { lines: 1 } }]) assert.ok(sizeStatusText(huge, est).length <= 140);

  const stand = (seen = [], fail = null) => {
    const calls = [];
    const gh = (args) => {
      calls.push(args);
      if (fail && args.includes(fail)) throw new Error('HTTP 403: Resource not accessible\n(details)');
      return args.includes('POST') ? {} : seen;
    };
    return { calls, gh };
  };
  for (const [bare, est] of [[168, { issue: 1729, size: { lines: 120 } }], [312, { issue: 1729, size: null }]]) {
    const s = stand([{ context: 'other', state: 'success', description: sizeStatusText(sized(bare), est) }]);
    assert.equal(postSizeStatus('h'.repeat(40), sized(bare), est, { gh: s.gh, repo: 'o/r' }), 'set');
    assert.deepEqual(s.calls.at(-1), ['api', '-X', 'POST', `repos/o/r/statuses/${'h'.repeat(40)}`, '-f', 'state=success', '-f', 'context=rational-trains/size', '-f', `description=${sizeStatusText(sized(bare), est)}`]);
  }
  const est = { issue: 1729, size: { lines: 120 } };
  const same = stand([{ context: SIZE_CONTEXT, state: 'success', description: sizeStatusText(sized(168), est) }]);
  assert.equal(postSizeStatus('h', sized(168), est, { gh: same.gh, repo: 'o/r' }), 'kept');
  assert.deepEqual(same.calls, [['api', 'repos/o/r/commits/h/statuses?per_page=100']]);
  for (const fail of ['POST', 'repos/o/r/commits/h/statuses?per_page=100']) {
    const warned = [];
    assert.equal(postSizeStatus('h', sized(168), est, { gh: stand([], fail).gh, repo: 'o/r', warn: (l) => warned.push(l) }), 'failed');
    assert.deepEqual(warned, ['== the size status was not set on h: HTTP 403: Resource not accessible']);
  }
});

test('#1730 a moved block counts once: the size, the line, the ratio and the status', () => {
  const block = Array.from({ length: 40 }, (_, i) => `x${i}();`);
  const fresh = Array.from({ length: 20 }, (_, i) => `y${i}();`);
  const files = [
    { filename: 'src/big.js', status: 'modified', additions: 0, deletions: 40, patch: `@@ -1,40 +0,0 @@\n${block.map((l) => `-${l}`).join('\n')}` },
    { filename: 'src/part.js', status: 'added', additions: 60, deletions: 0, patch: `@@ -0,0 +1,60 @@\n${[...block, ...fresh].map((l) => `+  ${l}`).join('\n')}` },
  ];
  const size = prSize(files);
  assert.deepEqual([size.code, size.moved, size.bare, size.barePartial], [100, 40, 60, false]);
  const moves = movedBlocks(files);
  assert.deepEqual(prSize(files.map(({ filename, patch, ...f }) => ({ path: filename, ...f, ...lineKinds(filename, patch, f), ...moves.get(filename) }))), size);
  const est = { issue: 1730, size: { lines: 50 } };
  assert.match(sizeLine(size, [], est), /^\*\*Size:\*\* \*\*60 code lines\*\* without comments and blanks · of them 40 moved \(counted once\) · estimate about 50 · actual 60 \(1\.2×\) · 100 with them /);
  assert.equal(sizeStatusText(size, est), '60 bare code lines, estimate 50 (1.2×)');
  assert.ok(!sizeLine(prSize([])).includes('moved'));

  const col = (row, name) => row[PR_SIZE_COLUMNS.indexOf(name)];
  const want = PR_SIZE_WANT.find((r) => col(r, 'pr') === 9808);
  assert.deepEqual([col(want, 'moved_code_lines'), col(want, 'bare_code_lines'), col(want, 'code_lines')], [50, 60, 130]);
  assert.match(VIEW, /IFNULL\(d\.moved_code_lines, 0\)\) AS moved_code_lines/);
});
