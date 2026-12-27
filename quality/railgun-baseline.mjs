// @ts-check
// #1085's hand baseline and its provenance, with no import a settings migration would not need. #923

// Measured by hand before the backfill. Weeks pin no code: the weekly hand reading left generated files
// and build output out of code.
// 1074's one copy line (rational-trains/ci/static/baseline/knip.json) left the hand's 829 at rt#407.
export const BASELINE = Object.freeze({
  cars: [
    { first_pr: 818, horizon: 'H1', code_add: 1008, tests_add: 0, go_to_ready_min: 32, rg_net: 1884, rg_gross: 1451 },
    { first_pr: 639, horizon: 'H1', code_add: 721, tests_add: 399, go_to_ready_min: 23, rg_net: 1878, rg_gross: 458 },
    { first_pr: 655, horizon: 'H1', code_add: 1252, tests_add: 1145, go_to_ready_min: 77, rg_net: 977, rg_gross: 1481 },
    { first_pr: 1074, horizon: 'H1', code_add: 828, tests_add: 549, go_to_ready_min: 89, rg_net: 556, rg_gross: 820 },
    { first_pr: 459, horizon: 'H2', code_add: 1196, tests_add: 1502, go_to_ready_min: null, rg_net: null, rg_gross: null },
    { first_pr: 460, horizon: 'H2', code_add: 1778, tests_add: 2783, go_to_ready_min: null, rg_net: null, rg_gross: null },
  ],
  trains: [
    { train_issue: 827, lines: 211, speed: 206 },
    { train_issue: 702, lines: 3444, speed: 322 },
    { train_issue: 700, lines: 9682, speed: 1898 },
    { train_issue: 616, lines: 11824, speed: 1453 },
  ],
  weeks: [
    { week: '2026-09-21', commits: 100, tests_add: 23281, docs_add: 8477 },
    { week: '2026-09-28', commits: 52, tests_add: 25740, docs_add: 4121 },
    { week: '2026-10-05', commits: 89, tests_add: 50275, docs_add: 11234 },
  ],
});

/** The first week the hand measured. */
export const BASELINE_FROM = BASELINE.weeks.map((w) => w.week).sort()[0];
