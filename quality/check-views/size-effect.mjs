// v_car_size_effect's fixture (#802): the same raw rows run through BigQuery's file here and through the SQLite twin in
// car-size-effect.test.mjs, so the two stores are held to one answer.
import { fixtureSql } from './unchanged.mjs';

const T = (/** @type {string} */ at) => `2026-${at}:00Z`;
const opened = (pr, issue, train, at, cap) => ({ pr, recorded_at: T(at), source: 'fixture', car_issue: issue, train_issue: train, state: 'OPEN', branch: `feat/${issue}-car`, opened_at: T(at), set_max_code_lines: cap });
const car = (pr, issue, train, at, o = {}) => ({ pr, recorded_at: T(at), source: 'fixture', car_issue: issue, train_issue: train, state: 'MERGED', branch: `feat/${issue}-car`, opened_at: T(o.opened ?? at), merged_at: T(o.merged ?? at) });
const release = (pr, issue, version, branch, at) => ({ pr, recorded_at: T(at), source: 'fixture', car_issue: issue, version, state: 'MERGED', branch, opened_at: T(at), merged_at: T(at) });
const diff = (pr, lines, at, path = `src/c${pr}.js`) => ({ pr, head: `h${pr}`, path, status: 'added', additions: lines, deletions: 0, comment_additions: 0, comment_deletions: 0, blank_additions: 0, blank_deletions: 0, type_comment_additions: 0, moved_additions: 0, moved_deletions: 0, recorded_at: T(at), source: 'fixture' });
/** @param {number} pr @param {string} at @param {[string, number][]} files */
const diffs = (pr, at, files) => files.map(([path, lines]) => diff(pr, lines, at, path));
const commit = (pr, at) => ({ pr, head: `h${pr}`, sha: `c${pr}`, path: null, committed_at: T(at), recorded_at: T(at), source: 'fixture' });
const event = (id, stage, at, o = {}) => ({ event_id: id, recorded_at: T(at), source: 'fixture', ts: T(at), stage, ...o });
const costs = (pr, at, tokens, api) => ({
  pr, recorded_at: T(at), source: 'fixture', api_price_usd: api,
  ...(tokens ? { session_input_tokens: tokens[0], session_cache_write_tokens: tokens[1], session_cache_read_tokens: tokens[2], session_output_tokens: tokens[3] } : {}),
});
const review = (pr, head, round, [input, output], [read, files], real, o = {}) => ({ pr, head, reviewer: 'sonnet', recorded_at: T('11-08T00:00'), source: 'fixture', round, tokens_input: input, tokens_output: output, changed_read: read, changed_files: files, verified_real: real, ...o });
const revert = (sha, pr, branch, at) => ({ sha, recorded_at: T(at), source: 'fixture', committed_at: T(at), subject: `Revert "Merge pull request #${pr} from o/${branch}"`, path: null });

/**
 * #2607: a release of a deployment with no production, published 11-02 at 12:00, with one car of 10 lines at `cap`, and what followed it, in a
 * repository of its own.
 * @param {number} cap @param {[branch: string, merged: string, published: string | null][]} followers
 */
function publication(cap, followers) {
  const released = [['train/1.0.1', '11-02T10:00', '11-02T12:00'], ...followers].map(([branch, merged, published], i) => ({ pr: cap * 10 + i, issue: cap * 100 + i, branch, merged, published }));
  const [pr, issue] = [cap * 10 + 9, cap * 100 + 9];
  const rows = {
    cars: [
      opened(pr, issue, cap * 100, '11-01T09:00', cap),
      car(pr, issue, cap * 100, '11-01T10:00', { opened: '11-01T09:00' }),
      ...released.flatMap((r) => [opened(r.pr, r.issue, null, '11-01T09:00', cap), release(r.pr, r.issue, `1.0.${r.pr}`, r.branch, r.merged)]),
    ],
    car_diffs: [diff(pr, 10, '11-01T10:00')],
    car_commits: [commit(pr, '11-01T09:00')],
    car_events: released.flatMap((r) => [
      event(`${r.pr}:verified`, 'production_verified', r.merged, { pr: r.pr, detail: `1.0.${r.pr}: no production` }),
      ...(r.published ? [event(`${r.pr}:published:1.0.${r.pr}`, 'published', r.published, { pr: r.pr, detail: `1.0.${r.pr}: published on fx-owner/public` })] : []),
    ]),
  };
  return Object.fromEntries(Object.entries(rows).map(([table, list]) => [table, list.map((/** @type {object} */ r) => ({ ...r, repo: `fx-owner/publication-${cap}` }))]));
}
const PUBLICATIONS = [
  publication(610, [['train/1.0.2', '11-03T10:00', '11-03T12:00']]),
  publication(620, [['fix/62001-late', '11-02T13:00', null], ['train/1.0.2', '11-03T10:00', null]]),
  publication(630, [['fix/63001-early', '11-02T11:00', '11-02T11:30']]),
  publication(640, [['train/1.0.2', '11-02T13:00', '11-04T10:00'], ['fix/64002-hot', '11-03T10:00', '11-03T12:00']]),
  publication(650, [['feat/65001-planned', '11-03T10:00', '11-03T12:00']]),
];
/** @param {string} table */
const publicationRows = (table) => PUBLICATIONS.flatMap((p) => p[table]);

// Train 9800's release 9801 is live, then a fix/ hotfix (9841) before the next vehicle, then reverted whole: its cars A
// (9812, 50 lines), B (9822, 150, reverted on its own after production) and C (9832 + 9833, 350) sit in three bins.
// Train 9850's release 9851 is live with nothing after it: D (9862, 450 at a cap of 500) and E (9872, its diff not
// recorded, reverted before production) are open windows: the copy update 9961 (no branch) and fix/9970's build-machine
// files 9971 after it remedy nothing (#873). At cap 300, carts 9900 and 9930 are each failed, by 9921's mixed product
// and build fix and by 9951's unrecorded diff.
export const SIZE_EFFECT_CASE = Object.freeze({
  cars: [
    opened(9812, 9811, 9800, '11-01T09:00', 250),
    car(9812, 9811, 9800, '11-01T10:00', { opened: '11-01T09:00' }),
    car(9822, 9821, 9800, '11-01T11:00', { opened: '11-01T10:30' }),
    car(9832, 9831, 9800, '11-01T09:00', { opened: '10-31T09:00' }),
    car(9833, 9831, 9800, '11-01T12:00', { opened: '11-01T09:30' }),
    opened(9862, 9861, 9850, '11-08T12:00', 500),
    car(9862, 9861, 9850, '11-09T10:00', { opened: '11-08T12:00' }),
    opened(9872, 9871, 9850, '11-09T08:00', 500),
    car(9872, 9871, 9850, '11-09T11:00', { opened: '11-09T08:00' }),
    release(9801, 9800, '0.9.8.0', 'train/0.9.8', '11-02T10:00'),
    release(9841, 9840, '0.9.8.1', 'fix/9840-hot', '11-02T15:00'),
    release(9851, 9850, '0.9.9.0', 'train/0.9.9', '11-10T10:00'),
    opened(9912, 9911, 9900, '11-04T09:00', 300),
    car(9912, 9911, 9900, '11-05T08:00', { opened: '11-04T09:00' }),
    release(9901, 9900, '0.9.8.2', 'train/0.9.8.2', '11-05T10:00'),
    opened(9921, 9920, null, '11-05T13:00', 300),
    release(9921, 9920, '0.9.8.3', 'fix/9920-mixed', '11-05T15:00'),
    opened(9942, 9941, 9930, '11-06T09:00', 300),
    car(9942, 9941, 9930, '11-07T08:00', { opened: '11-06T09:00' }),
    release(9931, 9930, '0.9.8.4', 'train/0.9.8.4', '11-07T10:00'),
    opened(9951, 9950, null, '11-07T13:00', 300),
    release(9951, 9950, '0.9.8.5', 'fix/9950-unrecorded', '11-07T15:00'),
    opened(9961, 9960, null, '11-11T08:00', 300),
    release(9961, 9960, '0.9.9.1', null, '11-11T10:00'),
    opened(9971, 9970, null, '11-12T08:00', 300),
    release(9971, 9970, '0.9.9.2', 'fix/9970-primary-follows-main', '11-12T10:00'),
    ...publicationRows('cars'),
  ],
  trains: [9800, 9850, 9900, 9930].map((n) => ({ event_id: `t${n}`, train_issue: n, recorded_at: T('10-30T00:00'), source: 'fixture', state: 'arrived', kind: 'standard' })),
  car_diffs: [
    diff(9812, 50, '11-01T10:00'), diff(9822, 150, '11-01T11:00'), diff(9832, 200, '11-01T09:00'), diff(9833, 150, '11-01T12:00'), diff(9841, 20, '11-02T15:00'), diff(9862, 450, '11-09T10:00'),
    diff(9912, 10, '11-05T08:00'), diff(9942, 20, '11-07T08:00'),
    ...diffs(9921, '11-05T15:00', [['rational-trains.product.conf', 2], ['src/main.js', 3], ['CHANGELOG.md', 4]]),
    ...diffs(9951, '11-07T15:00', [['rational-trains.copy', 1], ['CHANGELOG.md', 2]]),
    ...diffs(9961, '11-11T10:00', [['rational-trains/train/update.mjs', 40], ['rational-trains.copy', 1], ['.github/ISSUE_TEMPLATE/train-close-out.md', 5], ['CHANGELOG.md', 3], ['VERSION', 1]]),
    ...diffs(9971, '11-12T10:00', [['rational-trains.product.conf', 2], ['scripts/primary-busy.sh', 8], ['docs/designs/working-in-the-repo.md', 6], ['CHANGELOG.md', 3], ['VERSION', 1]]),
    ...publicationRows('car_diffs'),
  ],
  car_commits: [
    commit(9812, '11-01T09:00'), commit(9822, '11-01T10:00'), commit(9832, '10-31T10:00'), commit(9833, '11-01T10:00'), commit(9841, '11-02T14:00'), commit(9862, '11-08T13:00'),
    commit(9912, '11-04T10:00'), commit(9921, '11-05T14:00'), commit(9942, '11-06T10:00'), commit(9961, '11-11T09:00'), commit(9971, '11-12T09:00'),
    ...publicationRows('car_commits'),
  ],
  car_events: [
    event('9811:go', 'status_in_progress', '11-01T08:00', { detail: '#9811' }),
    event('9821:go', 'status_in_progress', '11-01T08:30', { detail: '#9821' }),
    event('9861:go', 'status_in_progress', '11-08T10:00', { detail: '#9861' }),
    event('9801:live:site', 'live', '11-02T09:00', { pr: 9801, detail: 'marketing-site' }),
    event('9801:verified', 'production_verified', '11-02T10:05', { pr: 9801, detail: '0.9.8.0' }),
    event('9841:live', 'live', '11-02T15:10', { pr: 9841, detail: 'app (production)' }),
    event('9851:verified', 'production_verified', '11-10T10:05', { pr: 9851, detail: '0.9.9.0' }),
    ...[[9901, '11-05T10:05'], [9921, '11-05T15:05'], [9931, '11-07T10:05'], [9951, '11-07T15:05'], [9961, '11-11T10:05'], [9971, '11-12T10:05']].map(([pr, at]) => event(`${pr}:verified`, 'production_verified', at, { pr, detail: `${pr}` })),
    ...publicationRows('car_events'),
  ],
  car_costs: [
    costs(9812, '11-01T12:00', [100, 1000, 10000, 900], '6.000'),
    costs(9822, '11-01T12:00', [200, 2000, 20000, 1800], '12.000'),
    costs(9832, '11-01T12:00', [0, 0, 0, 0], '1.000'),
    costs(9833, '11-01T12:00', [300, 3000, 30000, 2700], '18.000'),
    costs(9841, '11-02T16:00', null, null),
    costs(9862, '11-09T12:00', [500, 5000, 40000, 4500], '25.000'),
  ],
  review_runs: [
    review(9812, 'h1', 1, [10000, 1000], [2, 4], 1),
    review(9822, 'h1', 1, [20000, 2000], [3, 3], 2),
    review(9822, 'h2', 2, [5000, 500], [1, 3], 0),
    review(9832, 'h1', 1, [8000, 800], [2, 2], 1),
    review(9833, 'h1', 1, [null, 900], [1, 2], 0),
    review(9862, 'h1', 1, [30000, 3000], [5, 10], 3),
    review(9862, 'm1', null, [90000, 9000], [9, 9], 9, { reviewer: 'codex', train_issue: 9850, train_run_at: T('11-10T09:00') }),
  ],
  main_commits: [revert('r1', 9822, 'feat/9821-car', '11-03T09:00'), revert('r2', 9801, 'train/0.9.8', '11-04T09:00'), revert('r3', 9872, 'feat/9871-car', '11-09T12:00')],
});

export const SIZE_EFFECT_COLUMNS = Object.freeze([
  'max_code_lines', 'size_bin', 'cars', 'code_lines', 'cars_with_dev_tokens', 'dev_tokens_per_car', 'dev_tokens_per_line', 'cars_with_review_tokens', 'review_tokens_per_car', 'review_tokens_per_line',
  'cars_priced', 'usd_per_line', 'read_share', 'real_per_100_lines', 'rounds_per_car', 'cars_with_go', 'go_to_merge_min', 'in_production', 'settled', 'open_windows', 'car_reverts', 'release_reverted_cars', 'release_hotfix_cars',
]);

const N = null;
/** @param {number} cap @param {string} bin @param {number | null} lines @param {number[]} windows in_production, settled, open_windows, release_hotfix_cars */
const publicationWant = (cap, bin, lines, [live, settled, open, hotfixes]) => [cap, bin, 1, lines, 0, N, N, 0, N, N, 0, N, N, N, N, 0, N, live, settled, open, 0, 0, hotfixes];
/** The rows of the deployment's own repository, all that a reader of one repository gets. */
export const SIZE_EFFECT_OWN = Object.freeze([
  [250, '0-100', 2, 70, 1, 12000, 240, 1, 11000, 220, 1, 0.12, 0.5, 2, 1, 1, 120, 2, 2, 0, 0, 1, 1],
  [250, '101-200', 1, 150, 1, 24000, 160, 1, 27500, 183.3333, 1, 0.08, 0.6667, 1.3333, 2, 1, 150, 1, 1, 0, 1, 1, 1],
  [250, '301-400', 1, 350, 1, 36000, 102.8571, 0, N, N, 1, 0.0543, 0.75, 0.2857, 2, 0, N, 1, 1, 0, 0, 1, 1],
  [300, '0-100', 5, 45, 0, N, N, 0, N, N, 0, N, N, N, N, 0, N, 5, 3, 2, 0, 0, 2],
  [300, 'unknown', 1, N, 0, N, N, 0, N, N, 0, N, N, N, N, 0, N, 1, 1, 0, 0, 0, 0],
  [500, '401+', 1, 450, 1, 50000, 111.1111, 1, 33000, 73.3333, 1, 0.0556, 0.5, 0.6667, 1, 1, 1440, 1, 0, 1, 0, 0, 0],
  [500, 'unknown', 1, N, 0, N, N, 0, N, N, 0, N, N, N, N, 0, N, 1, 0, 1, 0, 0, 0],
]);
export const SIZE_EFFECT_WANT = Object.freeze([
  ...SIZE_EFFECT_OWN,
  // The next release published settles the car; merged alone, or a hotfix merged alone, it does not.
  publicationWant(610, '0-100', 10, [1, 1, 0, 0]),
  publicationWant(620, '0-100', 10, [1, 0, 1, 0]),
  publicationWant(620, 'unknown', N, [0, 0, 0, 0]),
  // A hotfix published before the release it was merged after is no escape; one published before the next vehicle is.
  publicationWant(630, '0-100', 10, [1, 0, 1, 0]),
  publicationWant(630, 'unknown', N, [1, 0, 1, 0]),
  publicationWant(640, '0-100', 10, [1, 1, 0, 1]),
  publicationWant(640, 'unknown', N, [1, 0, 1, 0]),
  // A planned direct release closes the window and is no escape.
  publicationWant(650, '0-100', 10, [1, 1, 0, 0]),
  publicationWant(650, 'unknown', N, [1, 0, 1, 0]),
]);

/** @param {Record<string, any>} r */
export const sizeEffectRow = (r) =>
  SIZE_EFFECT_COLUMNS.map((k) => {
    const v = r[k];
    if (v == null) return null;
    if (k === 'size_bin') return String(v);
    return Math.round(Number(v) * 1e4) / 1e4;
  });

export const SIZE_EFFECT_ORDER = 'max_code_lines, bin_order';

/** @param {Record<string, string>} sql  view name -> BigQuery file text */
export const sizeEffectSql = (sql) => `${fixtureSql('v_car_size_effect', sql, SIZE_EFFECT_CASE)}\nSELECT ${SIZE_EFFECT_COLUMNS.join(', ')} FROM fresh ORDER BY ${SIZE_EFFECT_ORDER}`;

/** @param {{ sql: Record<string, string>, run: (q: string) => Promise<Record<string, any>[]>, say: (ok: boolean, line: string) => void }} o */
export async function checkSizeEffect({ sql, run, say }) {
  const what = 'v_car_size_effect on fixtures';
  try {
    const got = (await run(sizeEffectSql(sql))).map(sizeEffectRow);
    const ok = JSON.stringify(got) === JSON.stringify(SIZE_EFFECT_WANT);
    say(ok, `${what}: ${ok ? "a production release with cars in three bins, its hotfix and its whole revert the release's, never a car's; a car's own revert after production its escape, one before none; a car of two PRs summed; an unknown part left out, never 0; open windows counted; a release with no production dated by its publication, its followers by theirs" : `got ${JSON.stringify(got)}, want ${JSON.stringify(SIZE_EFFECT_WANT)}`}`);
  } catch (error) {
    say(false, `${what}: ${/** @type {Error} */ (error).message}`);
  }
}
