// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fetchCar, runSync, syncLine, withinBudget } from '../../quality/sync.mjs';
import { firstLive, syncRows } from '../../quality/reviews.mjs';
import { firstLive as prodFirstLive } from '../../quality/prod-verify.mjs';
import { configuredRoles, ROLES } from '../../train/settings.mjs';
import { configuredRoles as dispatchConfiguredRoles, ROLES as DISPATCH_ROLES } from '../../train/dispatch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SYNC = path.resolve(HERE, '../../quality/sync.mjs');
const SETTINGS = path.resolve(HERE, '../../train/settings.mjs');
const MERGE = 'a'.repeat(40);

const RELEASE = {
  number: 1,
  title: 'v0.5.1.0 release: train #504, Watchlist',
  state: 'MERGED',
  url: 'https://github.com/example-owner/example-repo/pull/1',
  createdAt: '2026-10-09T12:44:48Z',
  mergedAt: '2026-10-09T12:55:54Z',
  headRefName: 'train/0.5.1',
  headRefOid: 'b'.repeat(40),
  baseRefName: 'main',
  mergeCommit: { oid: MERGE },
  closingIssuesReferences: { nodes: [] },
  commits: { nodes: [] },
};
const cf = (project, at, conclusion = 'success') => ({ app: { slug: 'cloudflare-workers-and-pages' }, name: `Cloudflare Pages: ${project}`, status: 'completed', conclusion, completed_at: at, details_url: `https://dash.cloudflare.com/${project}/${at}` });
// As GitHub lists them with filter=all, newest first: the next train branch's preview of the same commit, then
// production. Without filter=all GitHub answers the first two alone.
const RUNS = [cf('acme-app', '2026-10-09T14:30:00Z'), cf('acme-software-github-io', '2026-10-09T14:29:00Z'), cf('acme-app', '2026-10-09T12:58:00Z'), cf('acme-software-github-io', '2026-10-09T12:57:00Z'), cf('acme-app', '2026-10-09T12:56:30Z', 'failure')];

test('sync.mjs as a command finishes: one PR synced, one refused, exit 1', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-1068-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const asked = path.join(dir, 'asked.log');
  fs.writeFileSync(
    path.join(dir, 'gh'),
    `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(asked)}, JSON.stringify(args) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o));
if (args[0] === 'repo') out({ owner: { login: 'example-owner' }, name: 'example-repo' });
else if (args[0] === 'api' && args[1] === 'graphql') {
  if (args.includes('pr=2')) { process.stderr.write('GraphQL: Could not resolve to a PullRequest with the number of 2.\\n'); process.exit(1); }
  out({ data: { repository: { pullRequest: ${JSON.stringify(RELEASE)} } } });
} else if (args[0] === 'api' && /check-runs/.test(args[1])) out({ check_runs: ${JSON.stringify(RUNS)} });
else { process.stderr.write('unexpected: ' + args.join(' ') + '\\n'); process.exit(1); }
`,
    { mode: 0o755 },
  );
  const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, HOME: dir, RT_QUALITY_OFF: '1' };
  delete env.CLAUDE_CODE_SESSION_ID;
  for (const name of Object.keys(env)) if (name.startsWith('DISPATCH_')) delete env[name];
  const run = spawnSync(process.execPath, [SYNC, '--pr', '1', '--pr', '2'], { env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(run.signal, null, `sync.mjs did not finish: ${run.stderr}`);
  assert.doesNotMatch(run.stderr, /unsettled top-level await/);
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.deepEqual(run.stdout.trim().split('\n'), [
    '== PR #1: car row and 4 events read, nothing written (RT_QUALITY_OFF=1)',
    '!! PR #2: not synced (GraphQL: Could not resolve to a PullRequest with the number of 2.)',
    'sync.mjs: 1 of 2 PRs not synced (exit 1)',
  ]);
  assert.ok(fs.readFileSync(asked, 'utf8').includes(`repos/example-owner/example-repo/commits/${MERGE}/check-runs?per_page=100&filter=all`));
});

test('the runner: one line per PR, exit 1 when any was not synced, 2 with none named', async () => {
  const lines = [];
  const out = (s) => lines.push(s);
  const said = { 5: { ok: true, pr: 5, events: 6, lines: { ok: true, written: { car_diffs: 3 } } }, 6: { ok: false, pr: 6, error: 'not written (car_events: 503\nunavailable)' }, 7: { ok: true, pr: 7, events: 2, lines: { ok: false, error: 'no head commit' } } };
  const syncImpl = async (pr) => said[pr];

  assert.equal(await runSync(['--pr', '5'], { syncImpl, out }), 0);
  assert.deepEqual(lines.splice(0), ['== PR #5: car row and 6 events written, and its lines\n', 'sync.mjs: 1 of 1 PRs synced\n']);

  assert.equal(await runSync(['--prs', '5,6'], { syncImpl, out }), 1, 'one synced, one refused');
  assert.deepEqual(lines.splice(0), ['== PR #5: car row and 6 events written, and its lines\n', '!! PR #6: not synced (not written (car_events: 503 unavailable))\n', 'sync.mjs: 1 of 2 PRs not synced (exit 1)\n']);

  assert.equal(await runSync(['--pr', '6', '--pr', '7'], { syncImpl, out }), 1, 'every PR refused');
  assert.deepEqual(lines.splice(0), ['!! PR #6: not synced (not written (car_events: 503 unavailable))\n', '!! PR #7: car row and 2 events written, its lines not (no head commit)\n', 'sync.mjs: 2 of 2 PRs not synced (exit 1)\n']);

  const errs = [];
  assert.equal(await runSync([], { syncImpl, out, err: (s) => errs.push(s) }), 2);
  assert.match(errs.join(''), /^usage: sync\.mjs/);
  errs.length = 0;
  assert.equal(await runSync(['--pr', '5', '--pr', '54x', '--prs', '5,,0'], { syncImpl: () => assert.fail('nothing runs'), out, err: (s) => errs.push(s) }), 2);
  assert.match(errs.join(''), /^sync\.mjs: not a PR number: 54x, 0\nusage:/);
  assert.deepEqual(lines, []);
  assert.deepEqual(syncLine({ ok: true, skipped: true, pr: 8, events: 1 }), { ok: true, line: '== PR #8: car row and 1 events read, nothing written (RT_QUALITY_OFF=1)' });
});

test('a PR that never finishes is a stated failure, and the next PR still runs', async () => {
  const lines = [];
  const syncImpl = (pr) => (pr === 9 ? new Promise(() => {}) : Promise.resolve({ ok: true, pr, events: 3, lines: { ok: true, skipped: 'seen' } }));
  assert.equal(await runSync(['--prs', '9,10'], { syncImpl, budgetMs: 20, out: (s) => lines.push(s) }), 1);
  assert.deepEqual(lines, ['!! PR #9: not synced (did not finish within 0 s)\n', '== PR #10: car row and 3 events written\n', 'sync.mjs: 1 of 2 PRs not synced (exit 1)\n']);
  assert.deepEqual(await withinBudget(Promise.resolve({ ok: true }), 60_000, 1), { ok: true });
});

test('live is the first run per project, read from all of them', () => {
  const { events } = syncRows(RELEASE, RUNS);
  assert.deepEqual(events.filter((e) => e.stage === 'live').map((e) => [e.event_id, e.ts, e.head]), [
    [`1:live:acme-app`, '2026-10-09T12:58:00.000Z', MERGE],
    [`1:live:acme-software-github-io`, '2026-10-09T12:57:00.000Z', MERGE],
  ]);
  assert.equal(prodFirstLive, firstLive, 'one firstLive, not a copy');
  const asked = [];
  const gh = (args) => {
    asked.push(args.join(' '));
    if (args[0] === 'repo') return { owner: { login: 'o' }, name: 'r' };
    if (args[1] === 'graphql') return { data: { repository: { pullRequest: { ...RELEASE } } } };
    return { check_runs: RUNS };
  };
  assert.equal(fetchCar(1, { gh }).checkRuns.length, RUNS.length);
  assert.ok(asked.includes(`api repos/example-owner/example-repo/commits/${MERGE}/check-runs?per_page=100&filter=all`), asked.join('\n'));
});

// protects: #755 a one-project product's release (`--train-cars`) stamped with no live, its run named plain `Cloudflare Pages`
test('#755 a one-project run is live under the project its link names', () => {
  const one = RUNS.slice(2, 3).map((r) => ({ ...r, name: 'Cloudflare Pages', details_url: 'https://dash.cloudflare.com/?to=/0123/pages/view/rational-delivery/1062a30e' }));
  assert.deepEqual(syncRows(RELEASE, one).events.filter((e) => e.stage === 'live').map((e) => e.event_id), ['1:live:rational-delivery']);
});

test("the roles are read without loading the dispatcher", () => {
  const roles = configuredRoles({ env: {}, localDir: null });
  assert.equal(roles instanceof Promise, false);
  assert.deepEqual(roles, { ...ROLES, levels: { conductorModel: 'system', conductorEffort: 'system', subagentModel: 'system', developerEffort: 'system' } });
  assert.equal(DISPATCH_ROLES, ROLES);
  assert.equal(dispatchConfiguredRoles, configuredRoles);
  assert.doesNotMatch(fs.readFileSync(SETTINGS, 'utf8'), /import\(['"]\.\/dispatch\.mjs['"]\)/);
});
