import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { TEST_REAL_HOME } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const ROOT = systemRoot();
const HEAD = 'a'.repeat(40);
const NOW = '2026-11-29T12:00:00.000Z';
const REPO = 'https://github.com/example-owner/example-repo';
const CAR = { pr: 91, head: HEAD, tests: { verdict: 'PASSED', seconds: 60, costUsd: 0.45 } };

const PREPARE = `
import fs from 'node:fs';
import path from 'node:path';
import * as journal from './quality/journal.mjs';
import { openDatabase } from './lib/sqlite.mjs';
import { ensureTables, journalFile, pulledTables } from './quality/sqlite-schema.mjs';
if (process.env.RT_GCP_PROJECT !== 'none') {
  fs.mkdirSync(path.dirname(journalFile()), { recursive: true });
  const db = openDatabase(journalFile());
  ensureTables(db);
  for (const table of pulledTables()) db.prepare('INSERT INTO _synced (tbl, source, bootstrapped_at, synced_at, rows) VALUES (?, ?, ?, ?, 0)').run(table, journal.pullSource(), new Date().toISOString(), new Date().toISOString());
  db.close();
}
const stores = [journal.writeStore(), journal.readStore()];
`;

const STATUS = `
import { updateTrainStatus } from './quality/train-status.mjs';
import { carsSaid } from './ci/test/fixtures/issue-gh.mjs';
const gh = () => carsSaid([{ number: 81, title: 'Local wording', state: 'OPEN' }]);
const queryImpl = async (sql) => {
  if (sql.includes('.cars_latest')) return [{ pr: 91, car_issue: 81, state: 'OPEN', branch: 'fix/81-words' }];
  if (sql.includes('.test_runs_latest')) return JSON.parse(process.env.RUNS);
  return [];
};
const result = await updateTrainStatus(80, { gh, ghRaw: () => '', queryImpl, token: 'stand-in', configured: [], beat: null, now: ${JSON.stringify(NOW)}, dir: null });
console.log(JSON.stringify({ stores, ...result }));
`;

function run(mode, script, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-wording-1638-'));
  try {
    const comment = { id: 1, author: 'example-owner', body: `<!-- car-report -->\n<!-- car-report-data ${JSON.stringify(CAR)} -->` };
    const env = { ...process.env, HOME: dir, [TEST_REAL_HOME]: dir, RT_GCP_PROJECT: mode === 'local' ? 'none' : 'example-project', RT_PRODUCT_ROOT: ROOT, RT_TEST_REAL_TOOLS: '', RT_TIME_ZONE: 'Europe/Berlin', RT_HISTORY_ISSUE: 'off', COMMENT: JSON.stringify(comment), PR_VIEW: JSON.stringify({ headRefOid: HEAD, headRefName: 'fix/81-words', title: 'Local wording', baseRefName: 'main' }), ...extra };
    const out = fs.openSync(path.join(dir, 'stdout'), 'w');
    const err = fs.openSync(path.join(dir, 'stderr'), 'w');
    let child;
    try {
      child = spawnSync(process.execPath, ['--input-type=module', '-e', PREPARE + script], { cwd: ROOT, env, stdio: ['ignore', out, err], timeout: 30_000 });
    } finally {
      fs.closeSync(out);
      fs.closeSync(err);
    }
    assert.ifError(child.error);
    assert.equal(child.status, 0, fs.readFileSync(path.join(dir, 'stderr'), 'utf8'));
    const result = JSON.parse(fs.readFileSync(path.join(dir, 'stdout'), 'utf8').trim());
    assert.deepEqual(result.stores, [mode === 'local' ? 'sqlite' : 'bigquery', 'sqlite']);
    return result;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

for (const mode of ['local', 'cloud']) {
  test(`[1638-24f97f] car-report --train uses ${mode} deployment wording, including a cloud deployment reading SQLite`, () => {
    const got = run(mode, `
import childProcess from 'node:child_process';
const preload = path.join(process.env.HOME, 'gh-stand-in.mjs');
fs.writeFileSync(preload, \`
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
childProcess.execFileSync = (command, a) => {
  if (command !== 'gh') throw new Error('unexpected command: ' + command);
  if (a[0] === 'api' && a[1] === 'user') return JSON.stringify({ id: 1, login: 'example-owner' });
  if (a[0] === 'api' && a[1] === '--paginate') return process.env.COMMENT;
  if (a[0] === 'pr' && a[1] === 'view') return process.env.PR_VIEW;
  throw new Error('unexpected gh call: ' + a.join(' '));
};
syncBuiltinESMExports();
\`);
const output = path.join(process.env.HOME, 'report');
const fd = fs.openSync(output, 'w');
const child = childProcess.spawnSync(process.execPath, ['--import', preload, 'cloud-reviewer/car-report.mjs', '--train', '--prs', '91'], { stdio: ['ignore', fd, 2] });
fs.closeSync(fd);
if (child.error) throw child.error;
if (child.status !== 0) throw new Error('car-report exited ' + child.status);
const body = fs.readFileSync(output, 'utf8');
console.log(JSON.stringify({ stores, body }));
`);
    const line = got.body.split('\n').find((l) => l.startsWith('**Tests'));
    if (mode === 'local') {
      assert.match(line, /^\*\*Tests(?: on this machine)?:\*\* 1 of 1 cars' last runs passed · 1 min 0 s of tests in all · \$0\.45$/);
      assert.doesNotMatch(got.body, /Tests in the cloud/);
    } else {
      assert.equal(line, "**Tests in the cloud:** 1 of 1 cars' last runs passed · 1 min 0 s of tests in all · $0.45");
    }
  });
}

// protects: [2083-753a8d] a test whose ID and assertions stay as they were while its zone takes the neutral name
for (const mode of ['local', 'cloud']) {
  for (const costs of [[0.45], [0.2, null], [null], []]) {
    test(`[1638-24f97f] the complete ${mode} train status preserves test costs ${JSON.stringify(costs)} with deployment-appropriate attribution`, () => {
      const runs = costs.map((cost_usd, i) => ({ run_id: `r${i}`, pr: 91, verdict: i === 0 ? 'PASSED' : 'FAILED', cost_usd }));
      const got = run(mode, STATUS, { RUNS: JSON.stringify(runs) });
      assert.equal(got.ok, true, got.error);
      const amount = `$${costs.reduce((sum, n) => sum + (n ?? 0), 0).toFixed(2)}${costs.includes(null) ? ` + ${costs.filter((n) => n == null).length} unknown` : ''}`;
      if (mode === 'local') {
        assert.doesNotMatch(got.body, /cloud|Cloud Build|billed minutes|catalogue rate|billing export/);
        assert.match(got.body, new RegExp(`\\*\\*Tests(?: on this machine)?:\\*\\* ${runs.length} runs?`));
        const summary = got.body.split('\n').find((l) => l.startsWith('**Tests'));
        const cost = got.body.split('\n').find((l) => l.startsWith('**Cost so far:**'));
        assert.ok(summary.endsWith(amount), summary);
        assert.ok(cost.endsWith(amount), cost);
      } else {
        assert.ok(got.body.includes(`· Cloud Build ${amount} (each run's billed minutes at the catalogue rate; the billing export has no per-build line)`));
        assert.ok(got.body.includes(`**Cost so far:** Cloud Build ${amount}`));
      }
      const heading = mode === 'cloud' ? '**Tests in the cloud:**' : /^\*\*Tests(?: on this machine)?:\*\*/m.exec(got.body)?.[0];
      const costLabel = mode === 'cloud' ? 'Cloud Build' : /^\*\*Cost so far:\*\* (.+?) \$/m.exec(got.body)?.[1];
      if (mode === 'local') assert.match(costLabel, /^tests?(?: (?:cost|runs|on this machine))?$/i);
      const billing = mode === 'cloud' ? " (each run's billed minutes at the catalogue rate; the billing export has no per-build line)" : '';
      const expected = [
        '<!-- train-status -->',
        '### Train status: #80 · 0 of 1 cars merged',
        '',
        '_Updated 2026-11-29 13:00:00 Berlin, from the SQLite journal (`quality/train-status.mjs`). Edited in place as the train moves: every test run, review, report and release refreshes it._',
        '',
        '**Now:** car 1, #81, PR #91: last, nothing recorded yet.',
        '',
        `${heading} ${runs.length} run${runs.length === 1 ? '' : 's'}, ${runs.length ? 1 : 0} passed${runs.length ? ` (${Math.round(100 / runs.length)}%)` : ''} · ${costLabel} ${amount}${billing}`,
        '',
        '**Reviews (kept / real / false, all rounds):** none yet',
        '',
        `**Cost so far:** ${costLabel} ${amount}`,
        '',
        '| # | car | PR | version | state | last tests | rounds | PR → live |',
        '|---|---|---|---|---|---|---|---|',
        `| 1 | [#81](${REPO}/issues/81) Local wording | [#91](${REPO}/pull/91) | – | 🚃 open | ${runs.length ? 'PASSED' : '–'} | – | – |`,
        '',
        '_No ride yet: no car has events._',
      ].join('\n');
      assert.equal(got.body, expected);
    });
  }
}
