import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseEnvFile } from '../../lib/config.mjs';
import { inTouch, isRootFile, plannedTouches, startCheck, touchesMeet } from '../../train/release-queue.mjs';
import { report, standIn } from '../../train/touches.mjs';

const PROPERTY = 'apps/web/src/pages/property/PriceSuggestionsDialog.js';
const TRAIN_970 = {
  body: [
    '**Version:** 0.5.19',
    '',
    '| # | car | depends on | touches | developer effort | status |',
    '|---|---|---|---|---|---|',
    '| 1 | #859: Property | — | `apps/web/src/pages/property/**`, `context/PropertyContext.js` | high (issue) | ⏳ |',
    '| 5 | #878: Watchlist | #872 | `pages/holdings/watchlistApi.js`, `watchlist/**` and its hook, `AccountTabs.js` | high (issue) | ⏳ |',
    '| 9 | #866: App tests | every car above | `apps/web/src/test/**` | high (issue) | ⏳ |',
    '| 15 | #1090: one share card | — | `apps/web/index.html`, `apps/web/public/*` icons | high (default) | ⏳ |',
    '| 19 | #1108: Suggest cache | — | `pages/property/PriceSuggestionsDialog.js`, their tests | high (issue) | ⏳ |',
    '| 22 | #1200: icons | — | `apps/web/public/icons/icon-192.png` | low (issue) | ⏳ |',
  ].join('\n'),
  cars: [859, 878, 866, 1090, 1108, 1200],
  statuses: { 859: 'Todo', 878: 'Todo', 866: 'Todo', 1090: 'Todo', 1108: 'Ready for Deployment', 1200: 'In Progress' },
  prs: [{ number: 1130, title: 'fix: the Suggest cache (#1108)', headRefName: 'fix/1108-suggest-cache' }],
  prFiles: { 1130: [PROPERTY, 'apps/web/src/test/property/suggest.test.jsx'] },
  branches: ['main', 'train/0.5.19'],
  diffs: {},
};

test('#1158: a glob touch holds #859 beside #1108 in pages/property/', () => {
  const t = standIn(TRAIN_970);
  const r = startCheck({ train: 970, car: 859, ...t });
  assert.deepEqual(r.held.map((m) => [m.car, m.shared]), [[1108, [PROPERTY]]]);
  const tests = startCheck({ train: 970, car: 866, ...t });
  assert.deepEqual(tests.held.map((m) => [m.car, m.shared]), [[1108, ['apps/web/src/test/property/suggest.test.jsx']]]);
  const icons = startCheck({ train: 970, car: 1090, ...t });
  assert.deepEqual(icons.held.map((m) => [m.car, m.source, m.shared]), [[1200, 'its planned touches', ['apps/web/public/* ~ apps/web/public/icons/icon-192.png']]]);
});

test('#1158: inTouch reads `**`, `*` and `?` as a shell globstar does, from the root', () => {
  const yes = [
    ['apps/web/src/pages/property/PropertyCard.js', 'apps/web/src/pages/property/**'],
    ['apps/web/src/pages/property/cards/Card.js', 'apps/web/src/pages/property/**'],
    ['apps/web/src/metrics/benchmark.js', 'apps/web/src/metrics/*'],
    ['apps/web/src/metrics/reference/holdings.js', 'apps/web/src/metrics/*'],
    ['apps/web/src/test/a/b/c.test.js', 'apps/web/src/**/*.test.js'],
    ['apps/web/src/c.test.js', 'apps/web/src/**/*.test.js'],
    ['supabase/migrations/20261022_x.sql', '*.sql'],
    ['docs/designs/static-analysis-plan.md', 'docs/designs/static-analysis*'],
    ['a/b1.js', 'a/b?.js'],
  ];
  const no = [
    ['apps/web/src/pages/propertyX/Card.js', 'apps/web/src/pages/property/**'],
    ['apps/web/src/metricsX/benchmark.js', 'apps/web/src/metrics/*'],
    ['apps/web/src/c.js', 'apps/web/src/**/*.test.js'],
    ['docs/designs/static.md', 'docs/designs/static-analysis*'],
    ['a/b12.js', 'a/b?.js'],
    ['x/apps/web/src/metrics/benchmark.js', 'apps/web/src/metrics/*'],
  ];
  for (const [f, g] of yes) assert.ok(inTouch(f, g), `${g} names ${f}`);
  for (const [f, g] of no) assert.ok(!inTouch(f, g), `${g} does not name ${f}`);
  assert.ok(inTouch('apps/web/src/pages/x.js', 'apps/web/src/pages/'));
  assert.ok(inTouch('apps/web/src/pages/x.js', 'apps/web/src/pages'));
  assert.ok(inTouch('apps/web/src/pages/x.js', 'x.js'));
  assert.ok(!inTouch('apps/web/src/pagesX/x.js', 'apps/web/src/pages'));
});

test('#1158: touchesMeet with globs on either side', () => {
  const meet = [
    ['apps/web/src/pages/property/**', 'apps/web/src/pages/property/X.js'],
    ['apps/web/src/pages/**', 'apps/web/src/pages/property/*'],
    ['apps/web/src/pages/property/**', 'apps/web/src/pages/'],
    ['apps/*/src/x.js', 'apps/web/'],
    ['*.sql', 'supabase/migrations/1.sql'],
    ['IncomeHistory.js', 'apps/**'],
    ['watchlist/**', 'watchlist/AddTickerDialog.js'],
    ['docs/', 'docs/*.md'],
    ['apps/', 'apps/*/x.js'],
    ['docs/', '*.md'],
    ['**/*.js', 'apps/web/src/x.js'],
    ['**/*.js', 'rational-trains/instructions'],
    ['apps/web/src/**/*.test.js', 'apps/web/src/test/'],
  ];
  const apart = [
    ['apps/web/src/metrics/*', 'apps/web/src/pages/*'],
    ['apps/*/src/x.js', 'docs/'],
    ['docs/designs/static-analysis*', 'docs/designs/foo/'],
    ['IncomeHistory.js', 'apps/web/*.css'],
    ['docs/', 'apps/*.md'],
    ['**/*.js', 'assets/logo.png'],
    ['apps/web/src/**/*.test.js', 'apps/web/src/pages/Page.js'],
  ];
  for (const [a, b] of meet) assert.ok(touchesMeet(a, b) && touchesMeet(b, a), `${a} meets ${b}`);
  for (const [a, b] of apart) assert.ok(!touchesMeet(a, b) && !touchesMeet(b, a), `${a} and ${b} are apart`);
});

test('#1158: a planned touch naming no file is warned about at the start, and holds nothing', () => {
  const t = standIn(TRAIN_970);
  const files = ['apps/web/src/pages/holdings/watchlistApi.js', 'apps/web/src/pages/holdings/watchlist/useWatchlist.js', 'apps/web/src/pages/holdings/AccountTabs.js'];
  const r = startCheck({ train: 970, car: 878, ...t, files });
  assert.deepEqual(plannedTouches(TRAIN_970.body)[878], ['pages/holdings/watchlistApi.js', 'watchlist/**', 'AccountTabs.js']);
  assert.deepEqual(r.unmatched, ['pages/holdings/watchlistApi.js', 'watchlist/**']);
  assert.deepEqual(r.held, []);
  const out = report({ train: 970, car: 878, ...t, files, hot: [] });
  assert.equal(out.code, 0);
  assert.match(out.lines[0], /^touches: warning: car #878's planned touch pages\/holdings\/watchlistApi\.js names no file in the repository/);
  assert.match(out.lines.at(-1), /^touches: clear/);
  assert.deepEqual(startCheck({ train: 970, car: 878, ...t }).unmatched, []);
});

test('#1158: parseEnvFile reads `NAME=   # note` as empty, as bash does', () => {
  assert.deepEqual(parseEnvFile('RT_SYSTEM_NAME=   # optional\nRT_B=\t# a tab\nRT_C=#not-a-note\nRT_D=  value  # note\nRT_E= "q" # note\nRT_F=\n'), {
    RT_SYSTEM_NAME: '',
    RT_B: '',
    RT_C: '#not-a-note',
    RT_D: 'value',
    RT_E: 'q',
    RT_F: '',
  });
});

test('#1492 C1: a ticked glob touch starting with `*` or carrying `?` reaches the start check', () => {
  const train = {
    body: [
      '**Version:** 0.5.28',
      '',
      '| # | car | depends on | touches | developer effort | status |',
      '|---|---|---|---|---|---|',
      '| 1 | #901: schema | — | `*.sql`, `**/*.test.js`, `apps/a?.js` | high (issue) | ⏳ |',
      '| 2 | #902: a migration | — | `supabase/migrations/x.sql` | high (issue) | ⏳ |',
    ].join('\n'),
    cars: [901, 902],
    statuses: { 901: 'Todo', 902: 'In Progress' },
    prs: [{ number: 950, title: 'feat: a migration (#902)', headRefName: 'feat/902-migration' }],
    prFiles: { 950: ['supabase/migrations/x.sql'] },
    branches: ['main', 'train/0.5.28'],
  };
  assert.deepEqual(plannedTouches(train.body)[901], ['*.sql', '**/*.test.js', 'apps/a?.js']);
  const t = standIn(train);
  const r = startCheck({ train: 1447, car: 901, ...t });
  assert.deepEqual(r.held.map((m) => [m.car, m.shared]), [[902, ['supabase/migrations/x.sql']]]);
});

test('#1492 C2: a bare file name meets a glob that can be a folder', () => {
  const g = 'apps/web/src/pages/property*';
  assert.ok(inTouch('apps/web/src/pages/property/X.js', g) && inTouch('apps/web/src/pages/property/X.js', 'X.js'));
  for (const [a, b] of [['X.js', g], ['X.js', 'apps/*/src'], ['*.sql', 'supabase/migr*']]) assert.ok(touchesMeet(a, b) && touchesMeet(b, a), `${a} meets ${b}`);
  for (const [a, b] of [['X.js', 'apps/*.sql'], ['X.js', 'apps/web/src/pages/property*.md']]) assert.ok(!touchesMeet(a, b) && !touchesMeet(b, a), `${a} and ${b} are apart`);
});

// protects: a bare touch naming a root file (`README.md`) no longer holds a car that touches a folder (#94, item 9).
test('#94: a bare touch that is a root file is that file, beside a folder or a glob', () => {
  const root = (t) => t === 'README.md';
  for (const [a, b] of [['README.md', 'skills/'], ['README.md', 'skills/**'], ['README.md', 'docs/*.md']]) assert.ok(!touchesMeet(a, b, root) && !touchesMeet(b, a, root), `${a} and ${b} are apart`);
  for (const [a, b] of [['README.md', '**/README.md'], ['README.md', '*.md'], ['README.md', 'README.md'], ['HoldingDetail.js', 'skills/']]) assert.ok(touchesMeet(a, b, root) && touchesMeet(b, a, root), `${a} meets ${b}`);
  assert.ok(isRootFile('package.json') && !isRootFile('train') && !isRootFile('no-such-file.md') && !isRootFile('*.json'));
  const train = {
    body: [
      '**Version:** 0.7.17',
      '',
      '| # | car | depends on | touches | developer effort | status |',
      '|---|---|---|---|---|---|',
      '| 1 | #81: docs | — | `README.md`, `docs/README.md` | medium (issue) | ⏳ |',
      '| 2 | #83: skills | — | `skills/` | medium (issue) | ⏳ |',
    ].join('\n'),
    cars: [81, 83],
    statuses: { 81: 'Todo', 83: 'In Progress' },
    prs: [],
    branches: ['main', 'train/0.7.17'],
  };
  const t = standIn(train);
  const check = (files) => startCheck({ train: 89, car: 81, ...t, files }).held.map((m) => [m.car, m.shared]);
  assert.deepEqual(check(['README.md', 'docs/README.md', 'skills/train-review/SKILL.md']), []);
  assert.deepEqual(check(['docs/README.md']), [[83, ['README.md ~ skills/']]]);
});
