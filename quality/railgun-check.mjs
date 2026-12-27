// @ts-check
// Railgun's views' SQL on fixture rows in BigQuery against *_WANT worked out by hand; BASELINE against the live views.
import { pathClass, pathClassesOf } from './railgun.mjs';
import { rowsOf, wall } from './check-views/fixture.mjs';
import { expects } from './check-views/provenance.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { BASELINE, BASELINE_FROM } from './railgun-baseline.mjs';
import { loadReleaseFiles, releaseAlternation, releaseFiles, releaseNames, releasePaths, shortName } from '../train/release-files.mjs';

/** @typedef {import('../train/release-files.mjs').ReleaseFiles} ReleaseFiles */

const baselineRepo = () => loadSettings().get('railgunBaselineRepo') ?? null;

const Q = '{{project}}.{{dataset}}';
/** Filled here from the declaration the fixtures are derived from, as renderTemplate fills it from the deployment's. */
const RELEASE_FILES = '{{release_files}}';
// A copy of check-views.mjs's body, so the two modules do not import each other.
const viewBody = (/** @type {string} */ sql) => String(sql).replace(/^[\s\S]*?CREATE OR REPLACE VIEW `[^`]+` AS\s*/, '');

/** Paths no release declares, each with its class; one whose last part a declaration names is left out, the copy's kept. @type {ReadonlyArray<readonly [string, string]>} */
const NEUTRAL = Object.freeze([
  ['pnpm-lock.yaml', 'release'],
  ['services/api/package-lock.json', 'release'],
  ['yarn.lock', 'release'],
  ['docs/designs/quality-metrics.md', 'docs'],
  ['docs/img/ride.png', 'docs'],
  ['.github/ISSUE_TEMPLATE/bug.md', 'docs'],
  ['.github/workflows/ci.yml', 'docs'],
  ['README.md', 'docs'],
  ['web/src/test/utils/sourceBlock.mjs', 'tests'],
  ['cloud-reviewer/test/railgun-1084.test.mjs', 'tests'],
  ['services/api/test/tasks.test.mjs', 'tests'],
  ['src/__tests__/a.js', 'tests'],
  ['web/src/components/Foo.test.jsx', 'tests'],
  ['e2e/login.spec.ts', 'tests'],
  ['quality/railgun.mjs', 'code'],
  ['web/functions/api/docs/[[path]].js', 'code'],
  ['train/host-clock.mjs', 'code'],
  ['supabase/migrations/20261016000000_x.sql', 'code'],
  ['quality/schema/car_diffs.json', 'code'],
  ['apps/rational-trains/a.js', 'code'],
  ['VERSION.txt', 'code'],
  ['src/testing/a.js', 'code'],
  ['contest/a.js', 'code'],
  // Generated files and build output are code, as the per-car hand baseline counted them (docs/designs/quality-metrics.md).
  ['web/src/metrics/formulas.generated.json', 'code'],
  ['packages/emails/dist/invite.html', 'code'],
  ['rational-trains/README.md', 'copy'],
  ['rational-trains/CHANGELOG.md', 'copy'],
  ['rational-trains/docs/designs/railgun.md', 'copy'],
  ['rational-trains/cloud-reviewer/test/railgun-1084.test.mjs', 'copy'],
  ['rational-trains/quality/railgun.mjs', 'copy'],
  ['rational-trains.copy', 'copy'],
  ['rational-trains.pin', 'copy'],
]);

/**
 * The classifier's cases for one release declaration: its files and a fragment, then the neutral paths (#1973).
 * @param {Readonly<ReleaseFiles>} [files]  the product's by default
 * @returns {ReadonlyArray<readonly [string, string]>}
 */
export const pathCases = (files = releaseFiles()) => {
  const names = releaseNames(files);
  return Object.freeze([...releasePaths(files).map((p) => /** @type {const} */ ([p, 'release'])), ['changelog.d/1084.md', 'release'], ...NEUTRAL.filter(([p, cls]) => cls === 'copy' || !names.includes(shortName(p)))]);
};

/** The unset declaration: the old release files, which the cases held before #1973. */
const UNSET_RELEASE = loadReleaseFiles({ fact: () => null });
export const PATH_CASES = pathCases(UNSET_RELEASE);

const T = (/** @type {string} */ hm) => `2026-10-20T${hm}:00Z`;
const quoted = (/** @type {unknown} */ v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

const CAR_TYPES = { pr: 'INT64', car_issue: 'INT64', train_issue: 'INT64', branch: 'STRING', opened_at: 'TIMESTAMP', merged_at: 'TIMESTAMP', developer_model: 'STRING', developer_effort: 'STRING' };
const TURN_TYPES = { car_issue: 'INT64', train_issue: 'INT64', execution: 'STRING', turn: 'INT64', executor: 'STRING', model: 'STRING', effort: 'STRING', pr: 'INT64', outcome: 'STRING' };
const EVENT_TYPES = { event_id: 'STRING', pr: 'INT64', stage: 'STRING', ts: 'TIMESTAMP', detail: 'STRING' };
const DIFF_TYPES = { pr: 'INT64', head: 'STRING', path: 'STRING', status: 'STRING', additions: 'INT64', deletions: 'INT64' };
const MAIN_TYPES = { sha: 'STRING', committed_at: 'TIMESTAMP', parents: 'INT64', subject: 'STRING', path: 'STRING', previous_path: 'STRING', additions: 'INT64', deletions: 'INT64' };
const COMMIT_TYPES = { pr: 'INT64', head: 'STRING', sha: 'STRING', committed_at: 'TIMESTAMP', parents: 'INT64', path: 'STRING', status: 'STRING', additions: 'INT64', deletions: 'INT64' };

const car = (/** @type {number} */ pr, /** @type {number | null} */ carIssue, /** @type {number | null} */ train, /** @type {Record<string, any>} */ o) => ({ pr, car_issue: carIssue, train_issue: train, branch: `feat/${carIssue ?? pr}-car`, opened_at: null, merged_at: null, developer_model: null, developer_effort: null, ...o });
const turn = (/** @type {number} */ issue, /** @type {number} */ n, /** @type {Record<string, any>} */ o = {}) => ({ car_issue: issue, train_issue: 9053, execution: `codex:${issue}`, turn: n, executor: 'codex', model: 'gpt-6.3-astra', effort: 'high', pr: null, outcome: 'done', ...o });
const status = (/** @type {number} */ issue, /** @type {string} */ stage, /** @type {string} */ hm) => ({ event_id: `#${issue}:${stage}:${hm}`, pr: null, stage, ts: T(hm), detail: `#${issue}` });
const file = (/** @type {number} */ pr, /** @type {string} */ path, /** @type {number} */ add, /** @type {number} */ del, st = 'modified') => ({ pr, head: `h${pr}`, path, status: st, additions: add, deletions: del });
const commit = (/** @type {number} */ pr, /** @type {string} */ sha, /** @type {string} */ hm, /** @type {Array<[string, number, number]>} */ files, parents = 1) => [
  { pr, head: `h${pr}`, sha, committed_at: T(hm), parents, path: null, status: null, additions: parents > 1 ? null : files.reduce((n, f) => n + f[1], 0), deletions: parents > 1 ? null : files.reduce((n, f) => n + f[2], 0) },
  ...(parents > 1 ? [] : files.map(([path, add, del]) => ({ pr, head: `h${pr}`, sha, committed_at: T(hm), parents, path, status: 'modified', additions: add, deletions: del }))),
];

/** @param {Readonly<ReleaseFiles>} files the declaration whose changelog the cars write */
export const railgunCase = (files) => ({
  cars: [
    car(9601, 9501, 9050, { opened_at: T('10:30'), merged_at: T('12:00'), developer_model: 'claude-opus-5-5', developer_effort: 'high' }),
    car(9602, 9502, 9050, { opened_at: T('10:12'), merged_at: T('10:40'), developer_model: 'claude-opus-5-5' }),
    car(9603, 9502, 9050, { opened_at: T('10:45'), merged_at: T('11:10'), developer_model: 'claude-opus-5-5' }),
    car(9604, 9503, 9051, { opened_at: T('11:20'), merged_at: T('11:50') }),
    car(9605, null, null, { opened_at: T('09:00'), merged_at: T('09:30') }),
    car(9606, 9050, null, { branch: 'train/0.5.99', opened_at: T('12:10'), merged_at: T('12:20') }),
    car(9607, 9507, 9050, { opened_at: T('12:30') }),
    car(9608, 9508, 9050, { opened_at: T('11:00'), merged_at: T('13:00') }),
    car(9609, 9509, null, { opened_at: T('09:10'), merged_at: T('09:40') }),
    car(9610, 9510, null, { opened_at: T('09:20'), merged_at: T('09:50') }),
    car(9611, 9511, 9052, { opened_at: T('13:20'), merged_at: T('14:00') }),
    car(9612, 9512, 9052, { opened_at: T('13:40'), merged_at: T('14:30') }),
    car(9613, 9513, null, { opened_at: T('15:00'), merged_at: T('15:30') }),
    car(9614, 9514, 9053, { opened_at: T('16:00') }),
  ],
  // 9514, a Codex car: its first turn has no PR; another train's turn and the stand-in's are no evidence of it. 9510: one outside a train.
  turns: [turn(9510, 1, { train_issue: null, effort: 'xhigh' }), turn(9514, 1), turn(9514, 2, { pr: 9614 }), turn(9514, 3, { train_issue: 9052, effort: 'low' }), turn(9514, 1, { execution: 'command:9514', executor: 'command', model: null, effort: 'low' })],
  events: [
    status(9501, 'status_in_progress', '09:00'),
    status(9501, 'status_in_progress', '10:00'),
    status(9501, 'status_ready', '11:00'),
    status(9501, 'status_ready', '11:30'),
    status(9502, 'status_in_progress', '10:10'),
    status(9502, 'status_ready', '10:50'),
    status(9503, 'status_in_progress', '11:00'),
    status(9050, 'status_in_progress', '08:00'),
    status(9507, 'status_in_progress', '12:15'),
    status(9511, 'status_in_progress', '13:00'),
    status(9511, 'status_ready', '13:30'),
    status(9512, 'status_in_progress', '13:10'),
    status(9512, 'status_ready', '14:10'),
  ],
  diffs: [
    file(9601, 'src/a.js', 300, 20),
    file(9601, 'src/a.test.js', 100, 0, 'added'),
    file(9601, 'docs/x.md', 50, 0),
    file(9601, files.changelog, 5, 0),
    file(9601, 'changelog.d/9501.md', 3, 0, 'added'),
    file(9601, 'pnpm-lock.yaml', 40, 10),
    file(9601, 'src/new.js', 0, 0, 'renamed'),
    file(9602, 'lib/b.mjs', 40, 100),
    file(9603, 'test/b.test.mjs', 60, 0, 'added'),
    file(9605, 'src/d.js', 10, 0),
    file(9606, files.changelog, 10, 0),
    file(9608, 'src/z.js', 999, 0),
    file(9610, 'src/p.js', 5, 0),
    // 9511, a reformat car: its format-only commit f1 and a 5-line config commit.
    file(9611, 'src/q.js', 500, 480),
    file(9611, 'src/q.test.js', 200, 190),
    file(9611, 'docs/q.md', 10, 10),
    file(9611, '.prettierrc', 5, 0, 'added'),
    // 9512, a mixed car: a reformat (g1) and real code (g2) in the same file.
    file(9612, 'src/r.js', 400, 100),
    file(9612, 'src/r.test.js', 50, 0, 'added'),
    // A file 9512 wrote (g2) and its reformat then touched (g1): no base line of it was rewritten, so it keeps its 50.
    file(9612, 'src/s.js', 50, 0, 'added'),
    // 9513, a refresh of the copy: no line of it counts.
    file(9613, 'rational-trains/quality/railgun.mjs', 30, 5),
    file(9613, 'rational-trains.copy', 2, 2),
  ],
  commits: [
    ...commit(9601, 'c1', '10:20', [['src/a.js', 250, 0], ['src/a.test.js', 100, 0]]),
    ...commit(9601, 'c2', '10:45', [['src/a.js', 50, 20]]),
    ...commit(9601, 'm1', '11:30', [], 2),
    ...commit(9601, 'c3', '11:40', [[files.changelog, 5, 0], ['changelog.d/9501.md', 3, 0]]),
    ...commit(9602, 'b1', '10:11', [['lib/b.mjs', 40, 100]]),
    ...commit(9603, 'b2', '10:44', [['test/b.test.mjs', 60, 0]]),
    ...commit(9605, 'd1', '08:50', [['src/d.js', 10, 0]]),
    ...commit(9606, 'r1', '12:05', [[files.changelog, 10, 0]]),
    ...commit(9608, 'z1', '10:50', [['src/z.js', 999, 0]]),
    ...commit(9609, 'e1', '09:05', []),
    ...commit(9611, 'f1', '13:05', [['src/q.js', 500, 480], ['src/q.test.js', 200, 190], ['docs/q.md', 10, 10]]),
    ...commit(9611, 'k1', '13:10', [['.prettierrc', 5, 0]]),
    // g2 before its PR opened, the reformat g1 after it: a reformat is no rework.
    ...commit(9612, 'g2', '13:30', [['src/r.js', 300, 0], ['src/r.test.js', 50, 0], ['src/s.js', 50, 0]]),
    ...commit(9612, 'g1', '13:45', [['src/r.js', 100, 100], ['src/s.js', 50, 50]]),
    ...commit(9613, 'h1', '14:50', [['rational-trains/quality/railgun.mjs', 20, 5], ['rational-trains.copy', 2, 2]]),
    ...commit(9613, 'h2', '15:10', [['rational-trains/quality/railgun.mjs', 10, 0]]),
  ],
});
export const RAILGUN_CASE = railgunCase(UNSET_RELEASE);

export const FORMAT_CASE = Object.freeze(['f1', 'g1']);
// Must match railgun_lines.sql's list of format-only commits as written.
export const FORMAT_LIST = /UNNEST\(ARRAY<STRING>\[[^\]]*\]\)/;

export const RAILGUN_COLUMNS = ['first_pr', 'car_issue', 'train_issue', 'release_pr', 'horizon', 'rg_pr_window', 'effort', 'slice', 'effort_from', 'code_add', 'code_del', 'tests_add', 'docs_add', 'rg_pure', 'rg_net', 'rg_gross', 'churn', 'commits', 'commits_after_open', 'rework_lines', 'commit_lines', 'rework', 'refactor_heavy', 'format_add', 'format_del', 'format_only'];
const N = null;
export const RAILGUN_WANT = [
  // 9501: GO 10:00 (the last before its PR opened), ready 11:00, merged 12:00; release files out, the rename 0;
  // m1 a merge (in neither side), c3 release files only: rework 70 of 420.
  [9601, 9501, 9050, false, 'H1', 266.6667, 'high', 'claude-opus-5-5 · high', 'transcript', 300, 20, 100, 50, 600, 300, 200, 235, 4, 2, 70, 420, 0.1667, false, 0, 0, false],
  // 9502: first PR 2 minutes after GO: no RG pure; code 40/100: refactor-heavy; commits before the PRs: no rework.
  [9602, 9502, 9050, false, 'H1', 103.4483, 'no effort data', 'claude-opus-5-5', N, 40, 100, 60, 0, N, 60, 100, 200, 2, 0, 0, 200, 0, true, 0, 0, false],
  // 9503: merged, no diff recorded: every line and figure NULL, never 0.
  [9604, 9503, 9051, false, 'H1', N, 'no effort data', 'no model data', N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N],
  [9605, N, N, false, 'H2', 20, 'no effort data', 'no model data', N, 10, 0, 0, 0, N, N, N, N, 1, 0, 0, 10, 0, false, 0, 0, false],
  // Train 9050's release PR: flagged, its GO the train issue's; release files only: 0, no net, no rework.
  [9606, 9050, N, true, 'H1', 0, 'no effort data', 'no model data', N, 0, 0, 0, 0, 0, N, 0, 0, 1, 0, 0, 0, N, false, 0, 0, false],
  [9607, 9507, 9050, false, 'H1', N, 'no effort data', 'no model data', N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N],
  // 9508: merged with no GO: its lines, no figure, and not in its train's.
  [9608, 9508, 9050, false, 'H2', 499.5, 'no effort data', 'no model data', N, 999, 0, 0, 0, N, N, N, N, 1, 0, 0, 999, 0, false, 0, 0, false],
  // 9509: an empty diff, recorded by its commits: 0 lines, never NULL.
  [9609, 9509, N, false, 'H2', 0, 'no effort data', 'no model data', N, 0, 0, 0, 0, N, N, N, N, 1, 0, 0, 0, N, false, 0, 0, false],
  // 9510: diff rows and no commit (a write cut between batches): nothing recorded, never part; its turn's effort, with no train.
  [9610, 9510, N, false, 'H2', N, 'xhigh', 'gpt-6.3-astra · xhigh', 'driver', N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N],
  // 9511: f1's lines are out of every class and of rework, shown apart (710 / 680), and outnumber the 5 left:
  // format_only; net 5 over 30 minutes.
  [9611, 9511, 9052, false, 'H1', 7.5, 'no effort data', 'no model data', N, 5, 0, 0, 0, 15, 10, 5, 5, 2, 0, 0, 5, 0, false, 710, 680, true],
  // 9512: g1 comes out of the diff and, made after the PR opened, is no rework; src/s.js keeps its 50, since a reformat
  // takes out only as many lines as the diff deletes of that file. Not format_only: 300 format lines against 400.
  [9612, 9512, 9052, false, 'H1', 480, 'no effort data', 'no model data', N, 350, 0, 50, 0, 700, 350, 300, 300, 2, 1, 0, 400, 0, false, 150, 150, false],
  // 9513: h2 after the PR opened touches only the copy: 0 commit lines, 0 rework lines, no rework.
  [9613, 9513, N, false, 'H2', 0, 'no effort data', 'no model data', N, 0, 0, 0, 0, N, N, N, N, 2, 1, 0, 0, N, false, 0, 0, false],
  // 9514: the effort and the model its two turns ran at, from the driver; open, with no GO.
  [9614, 9514, 9053, false, 'H2', N, 'high', 'gpt-6.3-astra · high', 'driver', N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N, N],
];

export const RAILGUN_TRAIN_COLUMNS = ['train_issue', 'cars', 'cars_with_go', 'cars_with_lines', 'hours', 'lines', 'speed', 'peak_cars', 'format_cars', 'format_add'];
// Train 9050: (400 + 100) lines over 10:00 → 12:00; 9508, merged with no GO, is in `cars` alone, not in lines or clock.
export const RAILGUN_TRAIN_WANT = [
  [9050, 3, 2, 2, 2, 500, 250, 2, 0, 0],
  [9051, 1, 1, 0, 0.8333, N, N, 1, 0, N],
  // Train 9052: 9511's 5 lines and 9512's 400 over 13:00 → 14:30; the reformats' 860 added lines beside it.
  [9052, 2, 2, 2, 1.5, 405, 270, 2, 1, 860],
];

const mainCommit = (/** @type {string} */ sha, /** @type {string} */ at, /** @type {number} */ parents, /** @type {string} */ subject, /** @type {Array<[string, number, number]>} */ files) => [
  ...files.map(([path, add, del]) => ({ sha, committed_at: at, parents, subject: null, path, previous_path: null, additions: add, deletions: del })),
  { sha, committed_at: at, parents, subject, path: null, previous_path: null, additions: files.reduce((n, f) => n + f[1], 0), deletions: files.reduce((n, f) => n + f[2], 0) },
];

// Two weeks of 2020 (each has its 7 days) and one ahead of today; s2, at 00:30 on Monday, is next week's.
/** @param {Readonly<ReleaseFiles>} files */
export const weeksCase = (files) => [
  ...mainCommit('s1', wall('2020-01-06T11:00'), 2, 'Merge pull request #32 from o/feat/react-app-scaffold', [['src/a.js', 1000, 0], ['src/a.test.js', 10, 0], ['docs/x.md', 5, 0]]),
  ...mainCommit('s2', wall('2020-01-13T00:30'), 1, 'Fix the x', [['src/b.js', 20, 5], [files.changelog, 3, 0], ['packages/e/dist/a.html', 100, 0]]),
  ...mainCommit('s3', wall('2020-01-14T10:00'), 2, 'Merge pull request #900 from o/train/0.9.1', [['src/c.js', 30, 10], ['test/c.test.mjs', 30, 0]]),
  // A commit dated ahead of today (a skewed clock): its week has 1 day, never 0 or fewer.
  ...mainCommit('s4', wall('2099-01-05T11:00'), 1, 'Skewed', [['src/d.js', 7, 0]]),
];
export const WEEKS_CASE = weeksCase(UNSET_RELEASE);
export const WEEKS_COLUMNS = ['week', 'commits', 'merges', 'train_merges', 'scaffold', 'scaffold_add', 'code_add', 'code_del', 'tests_add', 'tests_del', 'docs_add', 'days', 'per_day', 'tests_share'];
export const WEEKS_WANT = [
  ['2020-01-06', 1, 1, 0, true, 1010, 1000, 0, 10, 0, 5, 7, 144.2857, 0.0099],
  ['2020-01-13', 2, 1, 1, false, 0, 150, 15, 30, 0, 0, 7, 25.7143, 0.1667],
  ['2099-01-05', 1, 0, 0, false, 0, 7, 0, 0, 0, 0, 1, 7, 0],
];

/**
 * @param {Record<string, string>} sql the view files' text by name
 * @param {'v_railgun' | 'v_railgun_trains' | 'v_railgun_weeks' | 'paths'} what
 * @param {Readonly<ReleaseFiles>} [files] the declaration the views are rendered with
 */
export function railgunSql(sql, what, files = releaseFiles(), c = railgunCase(files)) {
  const paths = what === 'paths';
  const weeks = what === 'v_railgun_weeks';
  const diffs = paths ? pathCases(files).map(([path], i) => ({ pr: i + 1, head: 'h', path, status: 'modified', additions: 1, deletions: 0 })) : weeks ? [] : c.diffs;
  const lines = viewBody(sql.railgun_lines.replaceAll(RELEASE_FILES, releaseAlternation(files)))
    .replaceAll(`\`${Q}.car_diffs_latest\``, 'fx_diffs')
    .replaceAll(`\`${Q}.car_commits_latest\``, 'fx_commits')
    .replaceAll(`\`${Q}.main_commits_latest\``, 'fx_main')
    .replace(FORMAT_LIST, 'UNNEST(ARRAY<STRING>[' + FORMAT_CASE.map(quoted).join(', ') + '])');
  if (weeks) {
    const body = viewBody(sql.v_railgun_weeks).replaceAll(`\`${Q}.main_commits_latest\``, 'fx_main').replaceAll(`\`${Q}.railgun_lines\``, 'fx_lines');
    return [
      `WITH fx_diffs AS (${rowsOf([], DIFF_TYPES)}),`,
      `fx_commits AS (${rowsOf([], COMMIT_TYPES)}),`,
      `fx_main AS (${rowsOf(weeksCase(files), MAIN_TYPES)}),`,
      `fx_lines AS (${lines})`,
      `SELECT ${WEEKS_COLUMNS.join(', ')} FROM (${body}) ORDER BY week`,
    ].join('\n');
  }
  const railgun = viewBody(sql.v_railgun)
    .replaceAll(`\`${Q}.cars_latest\``, 'fx_cars')
    .replaceAll(`\`${Q}.car_events_latest\``, 'fx_events')
    .replaceAll(`\`${Q}.railgun_lines\``, 'fx_lines')
    .replaceAll(`\`${Q}.car_commits_latest\``, 'fx_commits')
    .replaceAll(`\`${Q}.turn_usage_latest\``, 'fx_turns');
  const select = paths
    ? 'SELECT path, class FROM fx_lines ORDER BY pr'
    : what === 'v_railgun'
      ? `SELECT ${RAILGUN_COLUMNS.join(', ')} FROM (${railgun}) ORDER BY first_pr`
      : `SELECT ${RAILGUN_TRAIN_COLUMNS.join(', ')} FROM (${viewBody(sql.v_railgun_trains).replaceAll(`\`${Q}.v_railgun\``, `(${railgun})`)}) ORDER BY train_issue`;
  return [
    `WITH fx_cars AS (${rowsOf(paths ? [] : c.cars, CAR_TYPES)}),`,
    `fx_events AS (${rowsOf(paths ? [] : c.events, EVENT_TYPES)}),`,
    `fx_turns AS (${rowsOf(paths ? [] : c.turns, TURN_TYPES)}),`,
    `fx_diffs AS (${rowsOf(diffs, DIFF_TYPES)}),`,
    `fx_commits AS (${rowsOf(paths ? [] : c.commits, COMMIT_TYPES)}),`,
    `fx_main AS (${rowsOf([], MAIN_TYPES)}),`,
    `fx_lines AS (${lines})`,
    select,
  ].join('\n');
}

/** @param {Record<string, any>} r @param {string[]} columns */
export function railgunRow(r, columns) {
  return columns.map((name) => {
    const v = r[name];
    if (v == null) return null;
    if (v === 'true' || v === 'false' || typeof v === 'boolean') return v === true || v === 'true';
    const n = Number(v);
    return ['effort', 'slice', 'effort_from', 'horizon', 'week'].includes(name) || !Number.isFinite(n) ? String(v) : Math.round(n * 1e4) / 1e4;
  });
}

/**
 * @param {{ sql: Record<string, string>, query: (sql: string, o: { token: string }) => Promise<Record<string, any>[]>, token: string, say: (ok: boolean | null, line: string) => void, collected?: string | null, files?: Readonly<ReleaseFiles> }} o
 */
export async function checkRailgun({ sql, query, token, say, collected = null, files = releaseFiles() }) {
  try {
    const [cases, classes] = [pathCases(files), pathClassesOf(releaseNames(files))];
    const got = (await query(railgunSql(sql, 'paths', files), { token })).map((r) => [String(r.path), String(r.class)]);
    const want = cases.map(([path, cls]) => [path, cls]);
    const js = cases.filter(([path, cls]) => pathClass(path, classes) !== cls);
    const ok = JSON.stringify(got) === JSON.stringify(want) && js.length === 0;
    say(ok, `railgun_lines' classifier on ${cases.length} paths: ${ok ? `the SQL and railgun.mjs (${classes.length} patterns) agree on every one` : `SQL ${JSON.stringify(got.filter((g, i) => g[1] !== want[i][1]))}, JS ${JSON.stringify(js)}`}`);
  } catch (error) {
    say(false, `railgun_lines' classifier: ${/** @type {Error} */ (error).message}`);
  }
  for (const [view, columns, want, line] of /** @type {const} */ ([
    ['v_railgun', RAILGUN_COLUMNS, RAILGUN_WANT, "every moment and figure as the rules give them; release files, the copy, merge commits and renames count nothing; under 5 minutes no figure; no lines recorded is NULL, never 0; no effort reads `no effort data` and slices by model alone; a Codex car's effort is its turns', one before its PR included; a reformat's commits are out of every figure and shown apart, a mixed car keeps its own code"],
    ['v_railgun_trains', RAILGUN_TRAIN_COLUMNS, RAILGUN_TRAIN_WANT, "a train's figure is its cars' lines over its wall clock, with the peak of overlapping cars; one car without lines leaves no figure; a reformat's lines beside it, never in it"],
    ['v_railgun_weeks', WEEKS_COLUMNS, WEEKS_WANT, "main's weeks in the deployment's zone, the scaffold flagged and a train's merge counted apart, release files out"],
  ])) {
    try {
      const got = (await query(railgunSql(sql, view, files), { token })).map((r) => railgunRow(r, [...columns]));
      const ok = JSON.stringify(got) === JSON.stringify(want);
      say(ok, `${view} on fixtures: ${ok ? line : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
    } catch (error) {
      say(false, `${view} on fixtures: ${/** @type {Error} */ (error).message}`);
    }
  }
  await checkBaseline({ query, token, say, collected });
}

export { BASELINE, BASELINE_FROM };

const ROUNDED = new Set(['go_to_ready_min', 'rg_net', 'rg_gross', 'speed']);

/**
 * @param {{ cars?: Array<Record<string, any>>, trains?: Array<Record<string, any>>, weeks?: Array<Record<string, any>> }} live
 */
export function baselineMisses(live, repo = null) {
  const out = [];
  for (const [kind, key] of /** @type {const} */ ([['cars', 'first_pr'], ['trains', 'train_issue'], ['weeks', 'week']])) {
    for (const want of BASELINE[kind]) {
      const got = (live[kind] ?? []).find((r) => String(r[key]) === String(want[key]) && (repo == null || r.repo === undefined || r.repo === repo));
      if (!got) {
        out.push(`${kind} ${want[key]}: no row`);
        continue;
      }
      for (const [name, value] of Object.entries(want)) {
        if (name === key) continue;
        const v = got[name];
        const ok =
          value == null ? v == null : typeof value === 'string' ? String(v) === value : v != null && Math.abs(Number(v) - value) <= (ROUNDED.has(name) ? 1 : 0);
        if (!ok) out.push(`${kind} ${want[key]}: ${name} ${v ?? 'null'}, by hand ${value ?? 'null'}`);
      }
    }
  }
  return out;
}

/**
 * @param {{ query: (sql: string, o: { token: string }) => Promise<Record<string, any>[]>, token: string, say: (ok: boolean | null, line: string) => void, collected?: string | null, repo?: string | null }} o
 *   collected: the day this installation began collecting (check-views/provenance.mjs), null for a journal held to its history
 */
export async function checkBaseline({ query, token, say, collected = null, repo: given = undefined }) {
  let repo;
  try {
    repo = given === undefined ? baselineRepo() : given;
  } catch (error) {
    say(false, `#1085's hand baseline in the live views: ${/** @type {Error} */ (error).message}`);
    return;
  }
  if (!repo) {
    say(null, "#1085's hand baseline in the live views: not applicable, RT_RAILGUN_BASELINE_REPO names no repository it was measured on");
    return;
  }
  if (!expects(collected, BASELINE_FROM)) {
    say(null, `#1085's hand baseline in the live views: no history, measured by hand on the first deployment's journal, and this installation began collecting on ${collected}`);
    return;
  }
  try {
    const list = (/** @type {Array<Record<string, any>>} */ rows, /** @type {string} */ key) => rows.map((r) => (typeof r[key] === 'string' ? `DATE '${r[key]}'` : r[key])).join(', ');
    const mine = `repo = '${repo}'`;
    const [cars, trains, weeks] = await Promise.all([
      query(`SELECT repo, first_pr, horizon, code_add, tests_add, go_to_ready_min, rg_net, rg_gross FROM \`${Q}.v_railgun\` WHERE ${mine} AND first_pr IN (${list(BASELINE.cars, 'first_pr')})`, { token }),
      query(`SELECT repo, train_issue, lines, speed FROM \`${Q}.v_railgun_trains\` WHERE ${mine} AND train_issue IN (${list(BASELINE.trains, 'train_issue')})`, { token }),
      query(`SELECT repo, CAST(week AS STRING) AS week, commits, tests_add, docs_add FROM \`${Q}.v_railgun_weeks\` WHERE ${mine} AND week IN (${list(BASELINE.weeks, 'week')})`, { token }),
    ]);
    const misses = baselineMisses({ cars, trains, weeks }, repo);
    say(
      !misses.length,
      `#1085's hand baseline in the live views: ${misses.length ? misses.join('; ') : `${BASELINE.cars.length} cars, ${BASELINE.trains.length} trains and ${BASELINE.weeks.length} weeks as measured by hand`}`,
    );
  } catch (error) {
    say(false, `#1085's hand baseline in the live views: ${/** @type {Error} */ (error).message}`);
  }
}
