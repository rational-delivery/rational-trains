// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { config } from '../../lib/config.mjs';
import { lay } from '../../lib/lay.mjs';
import { PIN_FILE } from '../../lib/pin.mjs';
import { PRODUCT_FILE } from '../../lib/settings.mjs';
import { COPY_FILE } from '../../lib/system-root.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { kindOf } from '../../quality/human.mjs';
import { PATH_CASES } from '../../quality/railgun-check.mjs';
import { SIZE_PATH_CASES } from '../../quality/pr-size-check.mjs';
import { VIEWS_DIR } from '../../quality/sqlite-views.mjs';
import { formatBaseline } from '../static/ratchet.mjs';
import { machine, pinned, put } from './fixtures/pinned-product.mjs';

// The adapter reads every file on the disk, as an analyser that knows no .gitignore does.
const ADAPTER = `import fs from 'node:fs';
import path from 'node:path';
export async function run(ctx) {
  const files = fs.readdirSync(ctx.root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
  return { version: '1', findings: files.filter((f) => /planted-\\w+\\.txt$/.test(f)).map((file) => ({ rule: 'x', file, line: 1 })) };
}
`;
const STAGE = `const r = await import('./rational-trains/ci/static/run.mjs');
const q = await import('./rational-trains/ci/static/ratchet.mjs');
const reportDir = process.argv[2];
const [result] = await r.runStage({ staticDir: 'adapters', reportDir, log: () => {} });
const v = q.verdict({ reportDir });
console.log(JSON.stringify({ total: result.total, places: result.rules.x?.places ?? [], reason: result.reason ?? null, verdict: v.verdict, tools: v.tools.map((t) => t.tool) }));
`;

// protects: [2761-4f4795] a finding in the laid release counted as a pinned product's own (process)
test("the static stage of a pinned product counts the same with and without a finding in the laid folder, in a checkout and with no .git", { timeout: 600_000 }, () => {
  const on = machine();
  const root = pinned(on.pin);
  lay(root, on.pin, { home: on.home });
  assert.ok(!fs.existsSync(path.join(root, COPY_FILE)), 'no legacy record');
  put(root, {
    [PRODUCT_FILE]: 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_TEST_COMMAND=none\nRT_STATIC_BASELINES=.rational/baseline\n',
    '.rational/baseline/standin.json': formatBaseline({ tool: 'standin', mode: 'enforce', note: null, rules: { x: 1 }, reportOnly: {} }),
    'adapters/standin.mjs': ADAPTER,
    'probe.mjs': STAGE,
    'src/planted-own.txt': 'x\n',
  });
  let runs = 0;
  const stage = () => {
    const r = spawnSync(process.execPath, ['probe.mjs', path.join(on.home, `report-${runs++}`)], { cwd: root, encoding: 'utf8', timeout: 300_000, env: { PATH: process.env.PATH, HOME: on.home, ...NAMES_ENV } });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const [inLaid, outside] = ['rational-trains/lib/planted-laid.txt', 'src/planted-second.txt'];
  for (const at of ['a checkout', 'no .git']) {
    if (at === 'no .git') fs.rmSync(path.join(root, '.git'), { recursive: true });
    const clean = stage();
    assert.deepEqual(clean, { total: 1, places: ['src/planted-own.txt:1'], reason: null, verdict: 'PASSED', tools: ['standin'] }, at);
    put(root, { [inLaid]: 'x\n' });
    const planted = stage();
    assert.match(planted.reason, /^1 finding in rational-trains\/, .*left out/, `${at}: the adapter saw it`);
    assert.deepEqual({ ...planted, reason: null }, clean, at);
    put(root, { [outside]: 'x\n' });
    assert.deepEqual([stage().total, stage().verdict], [2, 'FAILED'], `${at}: one of the product's own counts`);
    for (const f of [inLaid, outside]) fs.rmSync(path.join(root, f));
  }
});

// protects: [2761-88514a] an update whose diff is a pin counted as the product's own lines (integration)
test('railgun_lines and v_pr_size class the pin as the copy, their BigQuery files and their twins alike', () => {
  const [at, repo] = ['2026-12-26T10:00:00Z', config().repo];
  const row = { recorded_at: at, source: 'fixture', head: 'h', additions: 3, deletions: 3 };
  const db = fixtureJournal({
    rows: { car_diffs: [PIN_FILE, `src/${PIN_FILE}`].map((file, i) => ({ ...row, pr: i + 1, path: file, status: 'modified' })), car_commits: [1, 2].map((pr) => ({ ...row, pr, sha: `c${pr}`, path: null })) },
    asRows: { cars_latest: [1, 2].map((pr) => ({ pr, merged_at: at, repo })) },
  });
  assert.deepEqual(db.query('SELECT class FROM railgun_lines WHERE kind = \'diff\' ORDER BY pr').map((r) => r.class), ['copy', 'code']);
  assert.deepEqual(db.query('SELECT copy_lines, code_lines, total_lines FROM v_pr_size ORDER BY pr').map((r) => Object.values(r).map(Number)), [[6, 0, 0], [0, 6, 6]]);
  db.close();
  for (const view of ['railgun_lines', 'v_pr_size']) {
    const [, pattern] = /REGEXP_CONTAINS\(path, r'([^']+)'\) THEN 'copy'/.exec(fs.readFileSync(path.join(VIEWS_DIR, `${view}.sql`), 'utf8')) ?? [];
    assert.deepEqual([PIN_FILE, COPY_FILE, `src/${PIN_FILE}`].map((f) => new RegExp(pattern).test(f)), [true, true, false], view);
  }
  assert.deepEqual([PATH_CASES, SIZE_PATH_CASES].map((cases) => cases.find(([file]) => file === PIN_FILE)?.[1]), ['copy', 'copy'], "the live checks' cases");
  assert.equal(kindOf(PIN_FILE), 'skip', 'nor in the estimate of the hours');
});

// protects: the weekly report counting the pin's lines in an area of the product (unit)
test("the weekly report's lines leave the pin out", () => {
  const sql = fs.readFileSync(new URL('../../report/queries.sql', import.meta.url), 'utf8');
  const out = [...sql.matchAll(/NOT REGEXP_CONTAINS\(path, r'(pnpm-lock[^']+)'\)/g)].map((m) => new RegExp(m[1]));
  assert.deepEqual(out.map((re) => [re.test(PIN_FILE), re.test(`src/${PIN_FILE}`)]), [[true, false], [true, false]]);
});
