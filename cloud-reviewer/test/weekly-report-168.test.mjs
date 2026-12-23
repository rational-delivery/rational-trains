import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { rateOf } from '../../quality/rates/index.mjs';
import { price } from '../../quality/sessions.mjs';
import { DORA_WANT } from '../../quality/check-views/dora.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { staticAnalysers } from '../../train/status/quality-view.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const read = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
const queries = read('report/queries.sql');
const query = (n) => {
  const part = queries.split(/\n(?=-- \d+\. )/).find((p) => p.startsWith(`-- ${n}. `));
  assert.ok(part, `query ${n} exists`);
  return part;
};

test('#168 claude-haiku-5-5 is priced, and a prompt over 100K tokens at its long card', () => {
  assert.equal(rateOf('claude-haiku-5-5').rate?.card.input, 0.1);
  const short = price({ input_tokens: 50_000, cache_read_input_tokens: 50_000, output_tokens: 1_000 }, 'claude-haiku-5-5').costUsd;
  assert.equal(Math.round(short * 1e6), Math.round(50_000 * 0.1 + 50_000 * 0.01 + 1_000 * 0.5));
  const long = price({ input_tokens: 50_000, cache_read_input_tokens: 50_001, output_tokens: 1_000 }, 'claude-haiku-5-5').costUsd;
  assert.equal(Math.round(long * 1e6), Math.round(50_000 * 0.5 + 50_001 * 0.05 + 1_000 * 2.5));
  assert.equal(price({ input_tokens: 200_000 }, 'claude-opus-5-5').costUsd, 0.8, 'a model with no long card keeps its one card');
});

test('#168 a planned direct release after a train is no hotfix: only a fix/ or hotfix/ branch fails the train', () => {
  const view = read('quality/views/v_dora_change_failure.sql');
  assert.ok(view.includes("d.kind = 'hotfix' AND IFNULL(REGEXP_CONTAINS(d.branch, r'^(fix|hotfix)/'), TRUE) AND n.pr IS NULL AS remediation"));
  assert.match(view, /FIRST_VALUE\(IF\(remediation, merged_at, NULL\) IGNORE NULLS\) OVER later AS hotfix_at/);
  assert.match(view, /FIRST_VALUE\(IF\(kind != 'hotfix', merged_at, NULL\) IGNORE NULLS\) OVER later AS next_vehicle_at/);
  const rows = Object.fromEntries(DORA_WANT.v_dora_change_failure.map((r) => [r[0], r]));
  assert.deepEqual([rows[9161][3], rows[9161][4]], [false, null], 'the train before the feat/ release did not fail');
  assert.deepEqual([rows[9101][3], rows[9101][4]], [true, 9121], 'the train before the fix/ hotfix did');
  assert.ok(read('quality/check-views/dora.mjs').includes("'feat/9170-planned'"));
});

// protects: a copy update or a build-machine fix read as a failed change, or the two views judging followers apart
test('#873 a follower whose recorded diff changes nothing of the product fails nothing; a product, mixed or unrecorded one does', () => {
  const rule = (file) => read(file).match(/non_product AS \(([\s\S]*?)\n\),/)?.[1].replace(/\br'/g, "'").replace(/`\{\{project\}\}\.\{\{dataset\}\}\.(\w+)`/g, '$1').toLowerCase();
  const dora = rule('quality/views/v_dora_change_failure.sql');
  assert.ok(dora?.includes("d.class = 'copy'") && dora.includes('^scripts/primary-busy\\.sh$') && dora.includes('c.head = d.head'));
  for (const view of ['v_car_size_effect', 'v_locked_tests']) for (const dir of ['views', 'views-sqlite']) assert.equal(rule(`quality/${dir}/${view}.sql`), dora, `${dir}/${view}`);
  const rows = Object.fromEntries(DORA_WANT.v_dora_change_failure.map((r) => [r[0], r]));
  assert.deepEqual([9201, 9221, 9241, 9261].map((pr) => rows[pr][4]), [null, null, 9251, 9271], 'the copy update and the build-machine fix fail nothing; the mixed and the unrecorded fixes do');
  assert.equal(rows[9101][4], 9121, 'a product fix still fails its train');
});

test('#168 the weekly report has a numbered query for each measurement added since W43', () => {
  const want = {
    16: ["SELECT wk, COUNT(*) pairs, COUNTIF(jaccard >= 0.8) tight, COUNTIF(cross_domain) cross_domain"],
    17: ['comment_share_pct', 'comment_share_p90_file', 'files_over_40pct_comments', 'type_comment_share_pct', 'complexity-p90', 'cognitive-max', 'functions-measured', "STRUCT('first' AS reading"],
    18: ['outdated-major', 'outdated-minor', 'outdated-patch', 'dependabot-critical', 'dependabot-unrated', "STRUCT('last' AS reading"],
    19: ["o.rule = 'critical'", 'vulnerabilities-in-lockfile', 'vulnerabilities-drift'],
    20: ['coverage_changed_lines_pct', 'coverage_changed_branches_pct', 'ORDER BY started_at DESC LIMIT 1'],
    21: ['v_availability', "grain = 'week'", 'v_incidents'],
    22: ['v_dora_deploys', 'v_dora_lead_time', 'v_dora_change_failure', 'failed_versions'],
    23: ['v_review_latency', 'week_median_wait_min'],
    24: ['v_cost_per_car', 'unknown_parts'],
    25: ['v_rt_versions'],
  };
  for (const [n, parts] of Object.entries(want)) for (const part of parts) assert.ok(query(n).includes(part), `query ${n} reads ${part}`);
  const skill = read('skills/train-weekly-report/SKILL.md');
  for (let n = 17; n <= 25; n++) assert.match(skill, new RegExp(`\\(query ${n}[,)]`), `the skill names query ${n}`);
});

// protects: [2655-18593d] a survey's run from main read as the week's analysis, or as the Factory Center's newest run
test("[2655-18593d] query 29 and the Factory Center's class table keep the nightly's reading over a later survey, and a week with a survey alone is not measured", async (t) => {
  const run = (run_id, started_at, survey = null) => ({ run_id, started_at, branch: 'main', repo: REPO, recorded_at: started_at, source: 'build', verdict: 'PASSED', from_summary: true, dirty: false, coverage_build: true, survey });
  const lint = (run_id, started_at, status) => ({ run_id, started_at, recorded_at: started_at, branch: 'main', repo: REPO, tool: 'lint', kind: 'class', rule: '(class)', status, source: 'build' });
  const [nightly, survey, alone] = [['nightly', '2026-12-15T02:00:00Z'], ['survey', '2026-12-16T10:00:00Z'], ['alone', '2026-12-08T10:00:00Z']];
  const db = fixtureJournal({
    rows: {
      test_runs: [run(...nightly), run(...survey, true), run(...alone, true)],
      static_findings: [lint(...nightly, 'measured'), lint(...survey, 'unmapped'), lint(...alone, 'unmapped')],
    },
  });
  t.after(() => db.close());
  // SQLite's own week: BigQuery's FORMAT_DATE has no twin here.
  const sql = query(29).replace("FORMAT_DATE('%G-W%V', DATE(started_at, '{{time_zone}}'))", "strftime('%G-W%V', started_at, 'unixepoch')").replaceAll('{{journal_repo}}', REPO).replace(/;\s*$/, '');
  assert.deepEqual(db.query(sql).map((r) => [r.wk, r.run_id, r.reading, r.unmapped]), [['2026-W50', null, 'not measured', null], ['2026-W51', 'nightly', 'measured', null]]);
  const { rows } = await staticAnalysers(async (view, text) => ({ journal: { read: view }, rows: db.query(text) }), { branch: 'main' });
  assert.deepEqual(rows.map((r) => [r.run_id, r.tool, r.status]), [['nightly', 'lint', 'measured']]);
});

test('#174 query 22 counts a car shipped in two releases of one week once', () => {
  const lead = query(22).match(/lead AS \(([\s\S]*?)\n\),/)[1];
  assert.ok(lead.includes("COUNT(DISTINCT IFNULL(FORMAT('i%d', car_issue), FORMAT('p%d', prs[SAFE_OFFSET(0)]))) cars"));
  assert.doesNotMatch(lead, /COUNT\(\*\)/);
  assert.match(read('quality/views/v_dora_lead_time.sql'), /GROUP BY m\.repo, m\.car_issue, IF\(m\.car_issue IS NULL, m\.pr, NULL\), m\.release_pr/);
  assert.match(read('quality/views/v_dora_lead_time.sql'), /ARRAY_AGG\(DISTINCT m\.pr ORDER BY m\.pr\) AS prs/);
});

test('#168 the skill gets cloc without a download, runs it with no timeout, and says what W43 is', () => {
  const skill = read('skills/train-weekly-report/SKILL.md');
  assert.ok(skill.includes('cloc --timeout=0 --by-file'));
  assert.ok(skill.includes('~/.cache/rational-trains/cloc-2.11.0/package/lib/cloc'));
  assert.match(skill, /The session never fetches it/);
  assert.doesNotMatch(skill, /`npm pack cloc@2` into a scratch folder/);
  assert.doesNotMatch(skill, /2026-W43\/` is an interim edition/);
  assert.match(skill, /2026-W43\/` is W43's full edition/);
});
