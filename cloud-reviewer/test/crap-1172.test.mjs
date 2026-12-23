import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { accessToken } from '../lib/direct.mjs';
import { ghMaybe, ghPages, main as planMain } from '../../move/issues-plan.mjs';
import { conductorsDir, deploymentOf } from '../../lib/files.mjs';
import { projectOf } from '../../train/watch/train-cost.mjs';

const RT = fileURLToPath(new URL('../..', import.meta.url));
const tmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const TOKEN = 'ya29.a-stand-in-token-of-length';

/** A `gh` first on PATH for this process: a 404, a 500, or one page of `[{"n":1}]`, by the path it is asked for. */
function withGh() {
  const bin = tmp('crap-1172-gh-');
  fs.writeFileSync(
    path.join(bin, 'gh'),
    '#!/bin/sh\ncase "$*" in\n  *missing*) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;\n  *broken*) echo "gh: Server Error (HTTP 500)" >&2; exit 1 ;;\n  "issue comment"*) cat > /dev/null; echo posted ;;\n  *) echo \'[[{"n":1}],[{"n":2}]]\' ;;\nesac\n',
    { mode: 0o755 },
  );
  const was = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${was}`;
  return () => {
    process.env.PATH = was;
    fs.rmSync(bin, { recursive: true, force: true });
  };
}

// protects: ghMaybe answers null on a 404 alone and lets every other failure through
test('#1172 ghPages and ghMaybe over gh', () => {
  const restore = withGh();
  try {
    assert.deepEqual(ghPages('repos/o/r/issues'), { pages: [[{ n: 1 }], [{ n: 2 }]], calls: 2 });
    assert.deepEqual(ghMaybe('repos/o/r/labels'), { pages: [[{ n: 1 }], [{ n: 2 }]], calls: 2 });
    assert.equal(ghMaybe('repos/o/missing'), null);
    assert.throws(() => ghMaybe('repos/o/broken'), /HTTP 500|Command failed/);
  } finally {
    restore();
  }
});

const issue = (n) => ({ number: n, title: `t${n}`, state: 'open', labels: [], milestone: null, created_at: '2026-10-20T00:00:00Z', body: '', sub_issues_summary: { total: 0 }, issue_dependencies_summary: { total_blocked_by: 0 } });
const planGh = (issues) => ({
  pages: (p) => ({ pages: p.includes('/issues?') ? [issues] : [[]], calls: 1 }),
  maybe: () => null,
  log: () => {},
});

/** stdout and stderr of `fn`, and what it returned. */
function captured(fn) {
  const out = [];
  const err = [];
  const [w1, w2] = [process.stdout.write, process.stderr.write];
  process.stdout.write = (s) => (out.push(String(s)), true);
  process.stderr.write = (s) => (err.push(String(s)), true);
  try {
    return { code: fn(), out: out.join(''), err: err.join('') };
  } finally {
    [process.stdout.write, process.stderr.write] = [w1, w2];
  }
}

// protects: the plan's exits: 2 on a wrong argument or a failed read, 0 with the map printed, written and posted
test('#1172 issues-plan main', () => {
  const bad = captured(() => planMain(['--post', 'abc'], planGh([issue(1)]), () => undefined));
  assert.equal(bad.code, 2);
  assert.match(bad.err, /^issues-plan: --post takes an issue number/);

  const empty = captured(() => planMain(['--no-board'], planGh([]), () => undefined));
  assert.equal(empty.code, 2);
  assert.match(empty.err, /listed no issues/);

  const dir = tmp('crap-1172-plan-');
  const json = path.join(dir, 'map.json');
  const restore = withGh();
  try {
    const ok = captured(() => planMain(['--no-board', '--json', json, '--post', '12'], planGh([issue(1), issue(2)]), () => undefined));
    assert.equal(ok.code, 0, ok.err);
    assert.ok(ok.out.trim().length > 0);
    assert.match(ok.err, /== posted on #12/);
    const map = JSON.parse(fs.readFileSync(json, 'utf8'));
    assert.equal(map.reads, 3);
  } finally {
    restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: the Vertex token: the metadata server on Cloud Run, gcloud elsewhere, and a refusal of anything not a token
test('#1172 accessToken', async () => {
  const meta = (status, body) => async (url, init) => {
    assert.match(url, /metadata\.google\.internal/);
    assert.equal(init.headers['Metadata-Flavor'], 'Google');
    return { ok: status === 200, status, json: async () => body };
  };
  const job = { CLOUD_RUN_JOB: 'reviewer' };
  assert.equal(await accessToken({ env: job, fetchImpl: meta(200, { access_token: TOKEN }) }), TOKEN);
  assert.equal(await accessToken({ env: { K_SERVICE: 'svc' }, fetchImpl: meta(200, { access_token: TOKEN }) }), TOKEN);
  await assert.rejects(accessToken({ env: job, fetchImpl: meta(403, {}) }), /no token \(HTTP 403\)/);
  await assert.rejects(accessToken({ env: job, fetchImpl: meta(200, { access_token: '' }) }), /the metadata server gave no token$/);
  await assert.rejects(accessToken({ env: job, fetchImpl: meta(200, null) }), /the metadata server gave no token$/);

  const env = { ...process.env, RT_GCP_PROJECT: 'example-project' };
  assert.equal(await accessToken({ env, exec: () => `${TOKEN}\n` }), TOKEN);
  await assert.rejects(accessToken({ env, exec: () => 'short' }), /none of a token's shape/);
  await assert.rejects(
    accessToken({
      env,
      exec: () => {
        throw new Error('gcloud: not signed in');
      },
    }),
    /^Error: no Vertex token: gcloud gave no access token/,
  );
  await assert.rejects(accessToken({ env: { ...process.env, RT_GCP_PROJECT: 'none' }, exec: () => TOKEN }), /no Vertex token: Google Cloud is off/);
});

const BACKFILL = path.join(RT, 'quality/backfill-train-reviews.mjs');
const BACKFILL_HOME = tmp('crap-1172-backfill-');
const ISOLATED = { HOME: BACKFILL_HOME, RT_TEST_REAL_HOME: BACKFILL_HOME, XDG_CACHE_HOME: path.join(BACKFILL_HOME, '.cache'), RT_QUALITY_OFF: '1', RT_GCP_PROJECT: 'none' };
const backfill = (args, env = {}) => spawnSync(process.execPath, [BACKFILL, ...args], { encoding: 'utf8', env: { ...process.env, ...ISOLATED, ...env } });

// protects: the backfill's runs: a dry run names every train, a train with no Codex run writes nothing, a failed write exits 1, and each writes under its own HOME alone (#1217)
test('#1172 backfill-train-reviews main', (t) => {
  t.after(() => fs.rmSync(BACKFILL_HOME, { recursive: true, force: true }));
  const dry = backfill(['--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /^#806: no Codex run at its close-out/m);
  assert.match(dry.stdout, /^DRY {3}#702: 1 run, /m);

  const one = backfill(['--trains', '702']);
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /^OK {4}#702: 1 run, .*; merged into .*train-702\.json$/m);
  assert.ok(one.stdout.includes(`merged into ${path.join(BACKFILL_HOME, '.cache')}${path.sep}`), one.stdout);
  assert.doesNotMatch(one.stdout, /#972/);

  const again = backfill(['--trains', '504, 702']);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^OK {4}#504: 2 runs, /m);

  const failed = backfill(['--trains', '972'], { RT_QUALITY_OFF: '0', RT_GCP_PROJECT: 'example-project' });
  assert.equal(failed.status, 1, failed.stdout);
  assert.match(failed.stdout, /^FAIL {2}#972: .* \(.+\)/m);

  const refused = backfill(['--nope']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^backfill-train-reviews: /);
});

const COST = path.join(RT, 'train/watch/train-cost.mjs');

/** A Claude transcript line. */
const line = (o) => JSON.stringify(o);
const usage = (id, u, model = 'claude-opus-4-1', extra = {}) => line({ type: 'assistant', requestId: id, message: { id, model, usage: u }, ...extra });

/** A HOME whose projects hold train 77's conductor (one car under it) and two other sessions. */
function world() {
  const home = tmp('crap-1172-home-');
  const projects = path.join(home, '.claude', 'projects');
  const dir = path.join(projects, projectOf(path.join(conductorsDir(home, deploymentOf({ ...process.env, HOME: home })), '77')));
  fs.mkdirSync(path.join(dir, 's1', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(projects, 'not-a-folder'), '');
  fs.mkdirSync(path.join(projects, 'other'));
  fs.writeFileSync(path.join(projects, 'other', 'x.jsonl'), `${line({ type: 'user', message: { content: [{ text: 'стартуй #7' }] } })}\n`);
  fs.writeFileSync(path.join(projects, 'other', 'notes.txt'), '');
  fs.writeFileSync(path.join(projects, 'other', 'y.jsonl'), `not json "user"\n${line({ type: 'summary', note: '"user"' })}\n${line({ type: 'user', message: { content: '   ' } })}\n${line({ type: 'user', message: { content: 'hello' } })}\n`);
  fs.writeFileSync(
    path.join(dir, 's1.jsonl'),
    [
      line({ type: 'user', message: { content: [{ text: 'стартуй #77 now' }, {}] } }),
      line({ perTurnEffort: 'high' }),
      usage('r1', { input_tokens: 1200, cache_read_input_tokens: 3_000_000, output_tokens: 2000, output_tokens_details: { thinking_tokens: 500 }, cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 20 } }),
      usage('r1', { input_tokens: 1200 }),
      usage('r2', { input_tokens: 0, output_tokens: 0 }),
      usage('r3', { input_tokens: 5, cache_creation_input_tokens: 7 }, 'claude-unknown-model'),
      line({ type: 'assistant', message: { id: 'r4', usage: { input_tokens: 2_000_000_000 } } }),
      line({ type: 'user', usage: 1 }),
      '{"usage": broken',
      'partial',
    ].join('\n'),
  );
  fs.writeFileSync(path.join(dir, 's1', 'subagents', 'car.jsonl'), `${line({ perTurnEffort: 'medium' })}\n${usage('c1', { input_tokens: 3, output_tokens: 4 }, 'claude-sonnet-4-5')}\n`);
  fs.writeFileSync(path.join(dir, 's1', 'subagents', 'notes.md'), '');
  const state = path.join(home, 'state');
  fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, 'snapshot.json'), JSON.stringify({ status: { trains: [{ train: 78, roles: { conductor: { model: 'claude-opus-5', effort: 'max' }, developers: { model: 'claude-sonnet-5' } } }] } }));
  const exit = path.join(home, 'exit-on-term.mjs');
  fs.writeFileSync(exit, "process.on('SIGTERM', () => process.exit(0));\n");
  return { home, state, exit };
}

/** train-cost.mjs for `train` until its file matches `want`, then ended by SIGTERM, which the preload turns into an exit. */
async function costLine(w, train, want) {
  const out = path.join(w.home, `cost-${train}.txt`);
  const child = spawn(process.execPath, ['--import', w.exit, COST, String(train), out], { env: { ...process.env, HOME: w.home, TRAIN_WATCH_STATE_DIR: w.state }, stdio: 'ignore' });
  const ended = new Promise((resolve) => child.on('exit', resolve));
  let text = '';
  for (let i = 0; i < 400 && !want.test(text); i += 1) {
    await sleep(50);
    text = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
  }
  child.kill('SIGTERM');
  await ended;
  return text.trim();
}

// protects: the live cost line: each request counted once by its id, per role, priced or marked unpriced, and the asked-for roles before a session
test('#1172 train-cost.mjs, live', async () => {
  const w = world();
  try {
    const usageErr = spawnSync(process.execPath, [COST], { encoding: 'utf8' });
    assert.equal(usageErr.status, 64);
    assert.match(usageErr.stderr, /^usage: train-cost\.mjs/);

    const live = await costLine(w, 77, /requests/);
    assert.match(live, /^4 requests · in 2\.0G · cache write 37 · cache read 3\.0M · out 2k \(thinking 25%\) · /);
    assert.match(live, /\(\+\d+ unpriced\)|at API list prices/);
    assert.match(live, /conductor: opus-4-1, unknown-model, unknown \(high\) · car: sonnet-4-5 \(medium\)$/);

    const codex = { conductor: { model: 'claude-opus-4-1', effort: 'high' }, developers: { model: 'gpt-6.3-astra', effort: 'high' }, executor: 'codex', helpers: 'claude-sonnet-4-5' };
    const file = path.join(w.state, 'snapshot.json');
    const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ status: { trains: [...snap.status.trains, { train: 77, roles: codex }] } }));
    assert.match(await costLine(w, 77, /helpers/), / · car asked for: codex gpt-6\.3-astra \(high\) · helpers: sonnet-4-5 \(medium\)$/, 'both roles read from transcripts, the executor still the snapshot\'s (#2600)');

    const waiting = await costLine(w, 78, /looking/);
    assert.equal(waiting, "looking for train #78's session… · conductor asked for: opus-5 (max) · car asked for: sonnet-5");
  } finally {
    fs.rmSync(w.home, { recursive: true, force: true });
  }
});
