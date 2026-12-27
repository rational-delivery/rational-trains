// @ts-check
// v_pr_size's SQL on fixture rows in BigQuery, against PR_SIZE_WANT worked out by hand; its classes must match sizeClass.
import { sizeClass, sizeClassesOf } from './pr-size.mjs';
import { NO_KINDS, NO_MOVES } from './railgun.mjs';
import { rowsOf } from './check-views/fixture.mjs';
import { loadReleaseFiles, releaseAlternation, releaseFiles, releaseNames, releasePaths, shortName } from '../train/release-files.mjs';

/** @typedef {import('../train/release-files.mjs').ReleaseFiles} ReleaseFiles */

const Q = '{{project}}.{{dataset}}';
/** Filled here from the declaration the fixtures are derived from, as renderTemplate fills it from the deployment's. */
const RELEASE_FILES = '{{release_files}}';
// A copy of check-views.mjs's body, so the two modules do not import each other.
const viewBody = (/** @type {string} */ sql) => String(sql).replace(/^[\s\S]*?CREATE OR REPLACE VIEW `[^`]+` AS\s*/, '');

/** Paths no release declares, each with its class; one whose last part a declaration names is left out, the copy's kept. @type {ReadonlyArray<readonly [string, string]>} */
const SIZE_NEUTRAL = Object.freeze([
  ['pnpm-lock.yaml', 'generated'],
  ['services/api/package-lock.json', 'generated'],
  ['yarn.lock', 'generated'],
  ['npm-shrinkwrap.json', 'generated'],
  ['web/src/metrics/formulas.generated.json', 'generated'],
  ['web/src/utils/docDates.generated.json', 'generated'],
  ['packages/emails/dist/invite.html', 'generated'],
  ['docs/designs/quality-metrics.md', 'docs'],
  ['.github/ISSUE_TEMPLATE/bug.md', 'docs'],
  ['.claude/skills/train-groom/SKILL.md', 'docs'],
  ['skills/train-groom/SKILL.md', 'docs'],
  ['README.md', 'docs'],
  ['cloud-reviewer/test/pr-size-1254.test.mjs', 'tests'],
  ['web/src/test/utils/sourceBlock.mjs', 'tests'],
  ['web/src/components/Foo.test.jsx', 'tests'],
  ['e2e/login.spec.ts', 'tests'],
  ['quality/pr-size.mjs', 'code'],
  ['quality/views/v_pr_size.sql', 'code'],
  ['apps/rational-trains/a.js', 'code'],
  ['rational-trains/quality/pr-size.mjs', 'copy'],
  ['rational-trains/cloud-reviewer/test/pr-size-1254.test.mjs', 'copy'],
  ['rational-trains/skills/train-groom/SKILL.md', 'copy'],
  ['rational-trains/CHANGELOG.md', 'copy'],
  ['rational-trains/package-lock.json', 'copy'],
  ['rational-trains.copy', 'copy'],
  ['rational-trains.pin', 'copy'],
  ['supabase/migrations/20261020000000_x.sql', 'code'],
  ['web/typecheck-allowlist.json', 'code'],
  ['VERSION.txt', 'code'],
  ['src/distance.js', 'code'],
  ['src/generated.js', 'code'],
]);

/**
 * The classifier's cases for one release declaration: its files and a fragment, then the neutral paths (#1973).
 * @param {Readonly<ReleaseFiles>} [files]  the product's by default
 * @returns {ReadonlyArray<readonly [string, string]>}
 */
export const sizePathCases = (files = releaseFiles()) => {
  const names = releaseNames(files);
  return Object.freeze([...releasePaths(files).map((p) => /** @type {const} */ ([p, 'release'])), ['changelog.d/1254.md', 'release'], ...SIZE_NEUTRAL.filter(([p, cls]) => cls === 'copy' || !names.includes(shortName(p)))]);
};

/** The unset declaration: the old release files, which the cases held before #1973. */
const UNSET_RELEASE = loadReleaseFiles({ fact: () => null });
export const SIZE_PATH_CASES = sizePathCases(UNSET_RELEASE);

const T = (/** @type {string} */ hm) => `2026-10-20T${hm}:00Z`;

const CAR_TYPES = { pr: 'INT64', car_issue: 'INT64', train_issue: 'INT64', branch: 'STRING', opened_at: 'TIMESTAMP', merged_at: 'TIMESTAMP', set_max_code_lines: 'INT64' };
const COUNTS = [...Object.keys(NO_KINDS), ...Object.keys(NO_MOVES)];
const DIFF_TYPES = { pr: 'INT64', path: 'STRING', status: 'STRING', additions: 'INT64', deletions: 'INT64', ...Object.fromEntries(COUNTS.map((k) => [k, 'INT64'])) };
const COMMIT_TYPES = { pr: 'INT64', sha: 'STRING', path: 'STRING' };

const car = (/** @type {number} */ pr, /** @type {number | null} */ train, /** @type {Record<string, any>} */ o = {}) => ({ pr, car_issue: pr - 100, train_issue: train, branch: `feat/${pr - 100}-car`, opened_at: T('09:00'), merged_at: T('10:00'), set_max_code_lines: 250, ...o });
/** No stamp: the cap comes from the legacy window, by the day it merged. @param {number} pr @param {string} day */
const unstamped = (pr, day) => car(pr, 9800, { set_max_code_lines: null, merged_at: `${day}T10:00:00Z` });
/** @param {Array<number | null>} counts @returns {import('./railgun.mjs').LineKinds & import('./railgun.mjs').Moves} */
const kinds = (...counts) => {
  const [comment_additions = 0, comment_deletions = 0, blank_additions = 0, blank_deletions = 0, type_comment_additions = 0, moved_additions = 0, moved_deletions = 0] = counts;
  return { comment_additions, comment_deletions, blank_additions, blank_deletions, type_comment_additions, moved_additions, moved_deletions };
};
const file = (/** @type {number} */ pr, /** @type {string} */ path, /** @type {number} */ add, /** @type {number} */ del, status = 'modified', counts = { ...NO_KINDS, ...NO_MOVES }) => ({ pr, path, status, additions: add, deletions: del, ...counts });
const commit = (/** @type {number} */ pr) => ({ pr, sha: `c${pr}`, path: null });

/** @param {Readonly<ReleaseFiles>} files the declaration whose changelog the release PR writes */
export const prSizeCase = (files) => ({
  cars: [
    car(9801, 9800),
    car(9802, 9800),
    car(9803, 9800),
    car(9804, 9800),
    car(9805, 9800),
    car(9806, null, { branch: 'train/0.5.99' }),
    car(9807, 9800, { merged_at: null }),
    car(9808, 9800),
    car(9809, 9800),
    car(9810, 9800),
    car(9811, 9800),
    car(9812, 9800, { set_max_code_lines: 500 }),
    unstamped(9813, '2026-11-02'),
    unstamped(9814, '2026-10-28'),
    unstamped(9815, '2026-11-10'),
  ],
  diffs: [
    // 9801: every class. Code 120 + 30 (a renamed file with changes) = 150; a pure rename counts 0.
    // Bare: 150 less 23 comments and 11 blanks = 116; a binary of 0 lines with no counts is not partial.
    file(9801, 'src/a.js', 100, 20, 'modified', kinds(15, 5, 10, 0, 4)),
    file(9801, 'src/moved.js', 20, 10, 'renamed', kinds(2, 1, 1, 0, 0)),
    file(9801, 'src/same.js', 0, 0, 'renamed'),
    file(9801, 'img/logo.png', 0, 0, 'added'),
    file(9801, 'src/a.test.js', 80, 0, 'added'),
    file(9801, 'docs/designs/x.md', 30, 5),
    file(9801, 'changelog.d/9701.md', 3, 0, 'added'),
    file(9801, 'pnpm-lock.yaml', 200, 50),
    file(9801, 'web/src/metrics/formulas.generated.json', 40, 40),
    // 9802: 300 code lines, 40 comments and 10 blanks: exactly 250 bare, not large.
    file(9802, 'src/b.js', 200, 100, 'modified', kinds(30, 10, 5, 5, 3)),
    // 9803: 251 code lines with no counts (no patch): partial, all 251 bare, large.
    file(9803, 'src/c.js', 251, 0, 'added'),
    // 9804: diff rows and no commit row (a write cut between batches): not recorded.
    file(9804, 'src/d.js', 9, 0, 'added', kinds(1, 0, 1, 0, 0)),
    // 9806: a train's release PR.
    file(9806, files.changelog, 10, 0, 'modified', kinds(0, 0, 1, 0, 0)),
    file(9806, 'src/a.js', 100, 20, 'modified', kinds(10, 0, 5, 0, 2)),
    // 9808: 130 code lines less 12 comments, 8 blanks and the 50 moved ones deleted: 60 bare, the move counted once.
    file(9808, 'src/big.js', 0, 60, 'modified', kinds(0, 6, 0, 4, 0, 0, 50)),
    file(9808, 'src/part.js', 70, 0, 'added', kinds(6, 0, 4, 0, 2, 50, 0)),
    // 9809: comment counts and no moved counts: partial, its comments and blanks still taken out.
    file(9809, 'src/e.js', 10, 0, 'added', kinds(1, 0, 1, 0, 0, null, null)),
    // 9810: a refresh of the copy: 79 copy lines, no code, nothing in all, and not partial with no counts.
    file(9810, 'rational-trains/quality/pr-size.mjs', 40, 10),
    file(9810, 'rational-trains/CHANGELOG.md', 20, 0),
    file(9810, 'rational-trains/docs/a.md', 5, 0, 'added'),
    file(9810, 'rational-trains.copy', 2, 2),
    // 9811-9815: 300 bare code lines each, under the cap 250, 500, the legacy 250, and no cap before and after it.
    ...[9811, 9812, 9813, 9814, 9815].map((pr) => file(pr, 'src/f.js', 300, 0, 'added', kinds())),
  ],
  // 9805 has a commit and no diff row: an empty diff, recorded, 0 lines.
  commits: [commit(9801), commit(9802), commit(9803), commit(9805), commit(9806), commit(9808), commit(9809), commit(9810), ...[9811, 9812, 9813, 9814, 9815].map(commit)],
});
export const PR_SIZE_CASE = prSizeCase(UNSET_RELEASE);

export const PR_SIZE_COLUMNS = ['pr', 'train_issue', 'release_pr', 'recorded', 'files', 'pure_renames', 'bare_code_lines', 'bare_partial', 'moved_code_lines', 'code_comment_lines', 'code_comment_additions', 'code_type_comment_lines', 'code_blank_lines', 'code_lines', 'tests_lines', 'docs_lines', 'release_lines', 'generated_lines', 'copy_lines', 'total_lines', 'max_code_lines', 'large'];
const N = null;
export const PR_SIZE_WANT = [
  [9801, 9800, false, true, 9, 1, 116, false, 0, 23, 17, 4, 11, 150, 80, 35, 3, 330, 0, 598, 250, false],
  [9802, 9800, false, true, 1, 0, 250, false, 0, 40, 30, 3, 10, 300, 0, 0, 0, 0, 0, 300, 250, false],
  [9803, 9800, false, true, 1, 0, 251, true, 0, 0, 0, 0, 0, 251, 0, 0, 0, 0, 0, 251, 250, true],
  [9804, 9800, false, false, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, 250, N],
  [9805, 9800, false, true, 0, 0, 0, false, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 250, false],
  [9806, N, true, true, 2, 0, 105, false, 0, 10, 10, 2, 5, 120, 0, 0, 10, 0, 0, 130, 250, false],
  [9808, 9800, false, true, 2, 0, 60, false, 50, 12, 6, 2, 8, 130, 0, 0, 0, 0, 0, 130, 250, false],
  [9809, 9800, false, true, 1, 0, 8, true, 0, 1, 1, 0, 1, 10, 0, 0, 0, 0, 0, 10, 250, false],
  [9810, 9800, false, true, 4, 0, 0, false, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 79, 0, 250, false],
  [9811, 9800, false, true, 1, 0, 300, false, 0, 0, 0, 0, 0, 300, 0, 0, 0, 0, 0, 300, 250, true],
  [9812, 9800, false, true, 1, 0, 300, false, 0, 0, 0, 0, 0, 300, 0, 0, 0, 0, 0, 300, 500, false],
  [9813, 9800, false, true, 1, 0, 300, false, 0, 0, 0, 0, 0, 300, 0, 0, 0, 0, 0, 300, 250, true],
  [9814, 9800, false, true, 1, 0, 300, false, 0, 0, 0, 0, 0, 300, 0, 0, 0, 0, 0, 300, N, N],
  [9815, 9800, false, true, 1, 0, 300, false, 0, 0, 0, 0, 0, 300, 0, 0, 0, 0, 0, 300, N, N],
];

/** @param {string} sql the view file's text @param {'v_pr_size' | 'paths'} what @param {Readonly<ReleaseFiles>} [files] the declaration the view is rendered with */
export function prSizeSql(sql, what, files = releaseFiles(), c = prSizeCase(files)) {
  const paths = what === 'paths';
  const diffs = paths ? sizePathCases(files).map(([path], i) => file(i + 1, path, 1, 0)) : c.diffs;
  const view = viewBody(sql.replaceAll(RELEASE_FILES, releaseAlternation(files)))
    .replaceAll(`\`${Q}.cars_latest\``, 'fx_cars')
    .replaceAll(`\`${Q}.car_diffs_latest\``, 'fx_diffs')
    .replaceAll(`\`${Q}.car_commits_latest\``, 'fx_commits');
  const cars = paths ? diffs.map((d) => car(d.pr, null)) : c.cars;
  const commits = paths ? diffs.map((d) => commit(d.pr)) : c.commits;
  return [
    `WITH fx_cars AS (${rowsOf(cars, CAR_TYPES)}),`,
    `fx_diffs AS (${rowsOf(diffs, DIFF_TYPES)}),`,
    `fx_commits AS (${rowsOf(commits, COMMIT_TYPES)})`,
    // One PR per path: the class is the only class of its PR's lines.
    paths
      ? `SELECT pr, CASE WHEN code_lines > 0 THEN 'code' WHEN tests_lines > 0 THEN 'tests' WHEN docs_lines > 0 THEN 'docs' WHEN release_lines > 0 THEN 'release' WHEN generated_lines > 0 THEN 'generated' WHEN copy_lines > 0 THEN 'copy' END AS class FROM (${view}) ORDER BY pr`
      : `SELECT ${PR_SIZE_COLUMNS.join(', ')} FROM (${view}) ORDER BY pr`,
  ].join('\n');
}

/** @param {Record<string, any>} r */
export function prSizeRow(r) {
  return PR_SIZE_COLUMNS.map((name) => {
    const v = r[name];
    if (v == null) return null;
    if (v === 'true' || v === 'false' || typeof v === 'boolean') return v === true || v === 'true';
    return Number(v);
  });
}

/**
 * @param {{ sql: Record<string, string>, query: (sql: string, o: { token: string }) => Promise<Record<string, any>[]>, token: string, say: (ok: boolean, line: string) => void, files?: Readonly<ReleaseFiles> }} o
 */
export async function checkPrSize({ sql, query, token, say, files = releaseFiles() }) {
  try {
    const [cases, classes] = [sizePathCases(files), sizeClassesOf(releaseNames(files))];
    const got = (await query(prSizeSql(sql.v_pr_size, 'paths', files), { token })).map((r) => [Number(r.pr), String(r.class)]);
    const want = cases.map(([, cls], i) => [i + 1, cls]);
    const js = cases.filter(([path, cls]) => sizeClass(path, classes) !== cls);
    const ok = JSON.stringify(got) === JSON.stringify(want) && js.length === 0;
    say(ok, `v_pr_size's classes on ${cases.length} paths: ${ok ? `the SQL and pr-size.mjs (${classes.length} patterns) agree on every one` : `SQL ${JSON.stringify(got.filter((g, i) => g[1] !== want[i][1]))}, JS ${JSON.stringify(js)}`}`);
  } catch (error) {
    say(false, `v_pr_size's classes: ${/** @type {Error} */ (error).message}`);
  }
  try {
    const got = (await query(prSizeSql(sql.v_pr_size, 'v_pr_size', files), { token })).map(prSizeRow);
    const ok = JSON.stringify(got) === JSON.stringify(PR_SIZE_WANT);
    say(ok, `v_pr_size on fixtures: ${ok ? 'code apart from tests, docs, release and generated lines; a pure rename counts 0; 250 bare code lines is not large and 251 is; an empty recorded diff is 0 and an unrecorded one NULL; a refresh of the copy has copy lines alone, none in all; a release PR flagged; bare code less comments, blanks and the deleted side of a moved block, a code file with lines and no counts partial; a 300-line car large under its recorded cap 250, not under 500, large under the legacy 250 inside its window and unknown outside it' : `got ${JSON.stringify(got)}, want ${JSON.stringify(PR_SIZE_WANT)}`}`);
  } catch (error) {
    say(false, `v_pr_size on fixtures: ${/** @type {Error} */ (error).message}`);
  }
}
