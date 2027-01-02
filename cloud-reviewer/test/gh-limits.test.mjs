import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadSettings } from '../../lib/settings.mjs';
import { ghRun, ghText } from '../../lib/code-host/github/gh/run.mjs';
import { restFallback } from '../../lib/code-host/github/gh/twins.mjs';
import { clearLimit, limitOf, limitRecords, limitWords, recordLimit, resourceOf } from '../../lib/code-host/github/gh/limit.mjs';
import { healthOf, journalUnread, machineReads } from '../../train/status/health-view.mjs';

const LIMIT = 'gh: You have exceeded a secondary rate limit. Please wait a few minutes before you try again.';
const limitedError = () => Object.assign(new Error('Command failed'), { stderr: LIMIT });

// A command no twin answers, and a twin of this file's own: the schedule's tests hold whatever the registry learns to answer.
const GRAPHQL = ['api', 'graphql', '-f', 'query=query { viewer { login } }'];
const twinOf = () => ({ args: ['api', 'repos/o/r/things/12'], answer: (text) => JSON.parse(text).title });
const THING = { 'repos/o/r/things/12': { title: 'over REST' } };

// GraphQL calls are rate limited, REST answers come from `rest` by endpoint; the clock moves by `callMs` per call and
// by every sleep.
function standIn({ rest = {}, restLimited = false, callMs = 0, graphqlLeft = Infinity } = {}) {
  const s = { calls: [], sleeps: [], t: 1_000_000 };
  s.now = () => s.t;
  s.sleep = (ms) => {
    s.sleeps.push(ms);
    s.t += ms;
  };
  s.run = (cmd, argv, opts) => {
    s.calls.push({ cmd, argv, opts });
    s.t += callMs;
    const endpoint = argv.find((a) => a.startsWith('repos/'));
    if (argv[0] !== 'api' || !endpoint) {
      if (graphqlLeft-- <= 0) return 'graphql answer\n';
      throw limitedError();
    }
    if (restLimited) throw limitedError();
    if (endpoint.endsWith('/comments')) return `https://github.com/o/r/pull/12#issuecomment-${s.calls.length}\n`;
    if (!(endpoint in rest)) throw Object.assign(new Error('Command failed'), { stderr: 'HTTP 404: Not Found' });
    return JSON.stringify(rest[endpoint]);
  };
  return s;
}

test('a rate-limited comment posts once over REST', () => {
  const s = standIn();
  const url = ghRun(['pr', 'comment', '12', '--body-file', '-'], { input: 'the **report**', run: s.run, sleep: s.sleep, now: s.now });
  assert.match(url, /^https:\/\/github\.com\/o\/r\/pull\/12#issuecomment-\d+$/);
  const posts = s.calls.filter((c) => c.argv[0] === 'api');
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].argv, ['api', '--method', 'POST', 'repos/{owner}/{repo}/issues/12/comments', '--input', '-', '--jq', '.html_url']);
  assert.deepEqual(JSON.parse(posts[0].opts.input), { body: 'the **report**' });
  assert.deepEqual(s.sleeps, []);

  const t = standIn();
  const run = (cmd, argv, opts) => {
    if (argv[0] !== 'api') return t.run(cmd, argv, opts);
    t.calls.push({ argv });
    throw Object.assign(new Error('spawnSync gh ETIMEDOUT'), { stderr: '' });
  };
  assert.throws(() => ghRun(['issue', 'comment', '12', '--body', 'b'], { run, sleep: t.sleep, now: t.now }), /ETIMEDOUT/);
  assert.equal(t.calls.filter((c) => c.argv[0] === 'api').length, 1);
  assert.deepEqual(t.sleeps, []);
});

test('a call with no fallback waits on the schedule, up to GH_LIMIT_WAIT_MIN', () => {
  assert.equal(loadSettings({ env: {}, root: null, localDir: null }).get('ghLimitWaitMinutes'), '35', 'the system default');
  const s = standIn();
  const at35 = { ...process.env, GH_LIMIT_WAIT_MIN: '35' };
  assert.throws(() => ghRun(GRAPHQL, { env: at35, run: s.run, sleep: s.sleep, now: s.now }), /Command failed/);
  assert.deepEqual(s.sleeps, [30, 60, 120, 240, 480, 960, 210].map((x) => x * 1000), '35 minutes in all');
  assert.equal(s.calls.length, 8);

  const t = standIn({ callMs: 10_000 });
  const env = { ...process.env, GH_LIMIT_WAIT_MIN: '5' };
  assert.throws(() => ghRun(GRAPHQL, { env, run: t.run, sleep: t.sleep, now: t.now }), /Command failed/);
  assert.deepEqual(t.sleeps, [30_000, 60_000, 120_000, 50_000], 'the calls count against the 5 minutes');

  const u = standIn({ graphqlLeft: 2 });
  assert.equal(ghRun(GRAPHQL, { run: u.run, sleep: u.sleep, now: u.now }), 'graphql answer');
  assert.deepEqual(u.sleeps, [30_000, 60_000]);
});

test('the fallback is tried once, and a REST answer it cannot map is not used', () => {
  const s = standIn({ restLimited: true, graphqlLeft: 2 });
  assert.equal(ghRun(GRAPHQL, { twinOf, run: s.run, sleep: s.sleep, now: s.now }), 'graphql answer');
  assert.deepEqual(s.calls.map((c) => c.argv[1]), ['graphql', 'repos/o/r/things/12', 'graphql', 'graphql']);
  assert.deepEqual(s.sleeps, [30_000, 60_000]);

  const t = standIn({ rest: THING });
  const unmapped = () => ({ ...twinOf(), answer: () => null });
  assert.throws(() => ghRun(GRAPHQL, { twinOf: unmapped, waits: [10], run: t.run, sleep: t.sleep, now: t.now }), /Command failed/);
  assert.deepEqual(t.calls.map((c) => c.argv[1]), ['graphql', 'repos/o/r/things/12', 'graphql']);
  assert.deepEqual(t.sleeps, [10]);
});

test('a real error throws at once, and waits: [] never waits, but still turns a refused call to its twin', () => {
  const s = standIn();
  const notFound = () => {
    throw Object.assign(new Error('Command failed'), { stderr: 'GraphQL: Could not resolve to an issue (repository.issue)' });
  };
  assert.throws(() => ghRun(GRAPHQL, { twinOf, run: notFound, sleep: s.sleep, now: s.now }), /Command failed/);
  assert.deepEqual(s.sleeps, []);
  assert.throws(() => ghText(GRAPHQL, undefined, { twinOf: () => null, waits: [], run: s.run, sleep: s.sleep, now: s.now }), /Command failed/);
  assert.equal(s.calls.length, 1);
  const t = standIn({ rest: THING });
  assert.equal(ghText(GRAPHQL, undefined, { twinOf, waits: [], run: t.run, sleep: t.sleep, now: t.now }), 'over REST');
  assert.deepEqual([...s.sleeps, ...t.sleeps], []);
});

test('ghRun passes its timeout, kill signal and environment through', () => {
  const ran = (opts) => {
    const s = standIn({ rest: THING });
    assert.equal(ghRun(GRAPHQL, { twinOf, run: s.run, sleep: s.sleep, now: s.now, ...opts }), 'over REST');
    assert.equal(s.calls.length, 2);
    return s.calls.map((c) => c.opts);
  };
  assert.deepEqual(ran({ timeout: 7_000 }).map((o) => o.timeout), [7_000, 7_000]);
  assert.deepEqual(ran({ killSignal: 'SIGKILL' }).map((o) => o.killSignal), ['SIGKILL', 'SIGKILL']);
  const env = { PATH: process.env.PATH, GH_CONFIG_DIR: '/tmp/car-identity' };
  assert.ok(ran({ env }).every((o) => o.env === env));
  assert.ok(ran({}).every((o) => o.timeout === 60_000 && !('killSignal' in o) && !('env' in o)));
});

test('the comment twin covers exactly the shapes it can answer', () => {
  for (const args of [
    ['issue', 'comment', '12', '--body-file', 'notes.md'],
    ['issue', 'comment', '12', '--body', 'a', '--body-file', '-'],
    ['issue', 'comment', '12', '--body'],
    ['issue', 'comment', '12', '--body', 'a', '--repo', 'not a repo'],
    ['issue', 'comment', '12', '--body', 'a', '--json', 'body'],
    ['api', 'repos/{owner}/{repo}/issues/12'],
  ]) {
    assert.equal(restFallback(args, 'stdin'), null, args.join(' '));
  }
  assert.equal(restFallback(['pr', 'comment', '12', '--body-file', '-'], undefined), null, 'no stdin to post');
  assert.equal(restFallback(['issue', 'comment', '12', '--repo=o/r', '--body', 'b'])?.input, '{"body":"b"}');
});

const BUDGET = Object.freeze({ limit: 5000, remaining: 3348, reset: 0 });
const T0 = Date.parse('2026-12-09T15:29:00.000Z');
const RESET = Date.parse('2026-12-09T16:44:00.000Z');

/**
 * A GitHub whose every call takes a second: `limited` says which resources it refuses now, `budgets` what rate_limit says.
 * @param {{ limited?: string[], budgets?: Record<string, object> | null, stderr?: string, stdout?: string }} o
 */
function github({ limited = ['graphql'], budgets = { graphql: BUDGET, core: BUDGET }, stderr = 'GraphQL: API rate limit already exceeded for user ID 1.', stdout = '' } = {}) {
  const s = { t: T0, limited, budgets, sleeps: [], calls: [], during: () => {} };
  const run = (_, argv) => {
    s.t += 1000;
    s.calls.push(argv.slice(0, 2).join(' '));
    if (argv[1] === 'rate_limit') {
      if (!s.budgets) throw new Error('HTTP 404');
      return JSON.stringify({ resources: s.budgets });
    }
    if (s.limited.includes(String(resourceOf(argv)))) throw Object.assign(new Error('Command failed'), { stderr, stdout });
    return '{"title":"answered"}\n';
  };
  const sleep = (ms) => {
    s.sleeps.push(ms);
    s.during();
    s.t += ms;
  };
  return Object.assign(s, { opts: { run, sleep, now: () => s.t, probe: true, onLimit: () => null, env: { ...process.env, GH_LIMIT_WAIT_MIN: '35' } } });
}

/** What ghRun says on stderr while `act` runs. @param {() => void} act */
function saidBy(act) {
  const write = process.stderr.write;
  const lines = [];
  process.stderr.write = (text) => (lines.push(String(text)), true);
  try {
    act();
  } finally {
    process.stderr.write = write;
  }
  return lines.join('');
}

// protects: [2288-75b261] a secondary limit and a spent budget read alike, so nobody knew which one a tool waited out
test('[2288-75b261] a refusal with the budget left is the secondary limit, one with none left the hourly budget with its reset', () => {
  const s = github();
  const left = saidBy(() => assert.throws(() => ghRun(GRAPHQL, { ...s.opts, waits: [10] }), /Command failed/));
  assert.equal(left, "== gh: GitHub's secondary limit (the hourly budget has 3348 of 5000 left): waiting 0 s\n");
  assert.deepEqual(s.calls, ['api graphql', 'api rate_limit', 'api graphql', 'api rate_limit'], 'one read a refusal');

  const spent = { graphql: { limit: 5000, remaining: 0, reset: RESET / 1000 }, core: BUDGET };
  const limit = limitOf(['issue', 'view', '1'], limitedError(), spent);
  assert.deepEqual([limit.kind, limit.resource, limit.until], ['budget', 'graphql', '2026-12-09T16:44:00.000Z'], "the count wins over the refusal's words");
  assert.equal(limitWords(limit), 'the hourly GraphQL budget is spent until 16:44 UTC');
  assert.equal(limitOf(['run', 'list'], limitedError(), spent).kind, 'secondary', "another resource's spent budget is not this call's");

  const blind = (stderr) => limitOf(GRAPHQL, { stderr }, null).kind;
  assert.deepEqual([blind(LIMIT), blind('GraphQL: API rate limit already exceeded')], ['secondary', null], 'with no count, only what GitHub says');

  const twice = github({ limited: ['graphql', 'core'] });
  assert.throws(() => ghRun(GRAPHQL, { ...twice.opts, twinOf, waits: [10] }));
  assert.deepEqual(twice.calls, ['api graphql', 'api rate_limit', 'api repos/o/r/things/12', 'api graphql', 'api rate_limit'], "the twin's refusal shares the command's read");
});

test('resourceOf names the budget a command spends, and none where it proves nothing', () => {
  const cases = { graphql: ['api graphql', 'issue view 1', 'pr comment 1', 'project item-list 4', 'repo view', 'label list', 'release list'], core: ['api repos/o/r/issues', 'api --method GET user', 'run list', 'release view v1', 'label create a'], search: ['api search/issues', 'api -X GET /search/issues', 'search prs'], code_search: ['search code x', 'api search/code'], null: ['api rate_limit', 'auth status', 'version'] };
  for (const [resource, commands] of Object.entries(cases)) for (const c of commands) assert.equal(String(resourceOf(c.split(' '))), resource, c);
  const url = { stderr: 'HTTP 403: API rate limit exceeded (https://api.github.com/repos/o/r/pulls/9)' };
  assert.equal(limitOf(['pr', 'diff', '9'], url, null).resource, 'core', 'the URL gh names wins');
});

// protects: [2288-d501b9] a tool trying again every few minutes against a budget that comes back at a known time, or past its cap
test('[2288-d501b9] the wait for the hourly budget runs to its reset, capped by GH_LIMIT_WAIT_MIN', () => {
  const budgets = (ms) => ({ graphql: { limit: 5000, remaining: 0, reset: ms / 1000 } });
  const s = github({ budgets: budgets(T0 + 600_000) });
  s.during = () => (s.limited = []);
  const said = saidBy(() => ghRun(GRAPHQL, s.opts));
  assert.deepEqual(s.sleeps, [598_000], 'one wait, to the reset');
  assert.equal(said, '== gh: the hourly GraphQL budget is spent until 15:39 UTC: waiting 598 s, up to 35 min\n');

  const far = github({ budgets: budgets(RESET) });
  assert.throws(() => ghRun(GRAPHQL, far.opts), /Command failed/);
  assert.deepEqual(far.sleeps, [35 * 60_000 - 2000], 'a reset past the cap waits to the cap, then fails');

  const asked = github({ stdout: 'HTTP/2.0 403 Forbidden\r\nRetry-After: 90\r\n\r\nRetry-After: 5' });
  asked.during = () => (asked.limited = []);
  ghRun(GRAPHQL, asked.opts);
  assert.deepEqual(asked.sleeps, [90_000], "the secondary limit's retry-after, where gh passes it");
});

const OFF = { from: 'x', why: 'off' };

// protects: [2288-a95795] health calling a GraphQL limit over because REST, or the count itself, answered
test('[2288-a95795] health keeps a GraphQL limit through REST answers and clears it on a GraphQL answer or at its reset', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-limit-2288-'));
  try {
    const s = github();
    const opts = { ...s.opts, limitDir: dir, waits: [10] };
    const health = () => {
      const { limits } = machineReads({ stateDir: () => dir, beatDir: () => dir, log: () => path.join(dir, 'none.log'), home: dir, ownDir: () => dir, settings: () => ({ get: () => null }) });
      const h = healthOf({ ...journalUnread('off'), now: new Date(s.t), clock: null, health: OFF, versions: OFF, lastTick: null, beats: OFF, log: OFF, paused: OFF, journal: OFF, pull: OFF, lastGood: null, limits });
      return { ok: h.checked.find((c) => c.signal === 'github_limit')?.ok, found: h.findings.filter((f) => f.signal === 'github_limit') };
    };
    assert.deepEqual(health(), { ok: true, found: [] });

    assert.equal(ghRun(GRAPHQL, { ...opts, twinOf }), 'answered', 'over REST');
    const [first] = health().found;
    assert.deepEqual([first.severity, first.since], ['amber', '2026-12-09T15:29:02.000Z']);
    assert.match(first.what, /^github\.com limits graphql: GitHub's secondary limit, met by /);

    ghRun(['api', 'repos/o/r/issues'], opts);
    ghRun(['api', 'rate_limit'], opts);
    assert.deepEqual(health().found, [first], 'REST answers and a read of the count clear nothing');
    s.t += 48 * 3600_000;
    assert.throws(() => ghRun(GRAPHQL, { ...opts, waits: [] }));
    s.budgets = null;
    assert.throws(() => ghRun(GRAPHQL, { ...opts, waits: [] }));
    assert.deepEqual(health().found, [first], 'unknown recovery stands; refused again, it is one incident');

    s.limited = [];
    ghRun([...GRAPHQL, '--hostname', 'ghe.example.com'], opts);
    assert.equal(health().ok, false, "another host's answer clears nothing");
    ghRun(GRAPHQL, { ...opts, now: () => T0 });
    assert.equal(health().ok, false, 'nor one begun before the refusal');
    ghRun(GRAPHQL, opts);
    assert.deepEqual(health(), { ok: true, found: [] });

    s.limited = ['graphql', 'core'];
    s.budgets = { graphql: { limit: 5000, remaining: 0, reset: s.t / 1000 + 600 }, core: BUDGET };
    assert.throws(() => ghRun(GRAPHQL, { ...opts, twinOf }));
    assert.deepEqual(health().found.map((f) => f.id.split(':')[2]).sort(), ['core', 'graphql'], 'one record a resource');
    s.t += 600_000;
    assert.deepEqual(health().found.map((f) => f.id.split(':')[2]), ['core'], 'the spent budget ends at its reset');
    fs.writeFileSync(path.join(dir, 'gh-limit', 'github.com-core.json'), '{');
    assert.equal(health().ok, null, 'a record that cannot be read is never a pass');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a REST limit met by `gh pr diff` standing for ever, an enterprise host's filed as github.com's, or a refusal deleted by another call's clearing
test('a limit clears by the resource and host the refusal named, and never over a newer refusal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-limit-2288-'));
  const rename = fs.renameSync;
  try {
    const s = github({ stderr: 'HTTP 403: secondary rate limit (https://api.github.com/repos/o/r/pulls/9)' });
    s.during = () => {
      assert.deepEqual(limitRecords(dir).map((r) => r.resource), ['core']);
      s.limited = [];
    };
    ghRun(['pr', 'diff', '9'], { ...s.opts, limitDir: dir, waits: [10] });
    assert.deepEqual(limitRecords(dir), [], "the command's own answer clears what its refusal named");

    const away = ['api', 'https://ghe.example.com/api/v3/repos/o/r/issues'];
    const hosts = [];
    const ghe = github({ limited: ['core'] });
    const run = (cmd, argv) => (argv[1] === 'rate_limit' && hosts.push(argv.slice(2)), ghe.opts.run(cmd, argv));
    assert.throws(() => ghRun(away, { ...ghe.opts, run, limitDir: dir, waits: [] }));
    assert.deepEqual([hosts, limitRecords(dir).map((r) => r.host)], [[['--hostname', 'ghe.example.com']], ['ghe.example.com']]);
    assert.equal(limitOf(['api', 'https://api.github.com/user'], { stderr: LIMIT }, null).host, 'github.com');
    clearLimit(dir, away, 'core', { began: ghe.t + 1 });
    assert.deepEqual(limitRecords(dir), []);

    const limit = limitOf(GRAPHQL, { stderr: LIMIT }, null);
    recordLimit(dir, limit, { now: 1000 });
    let raced = false;
    fs.renameSync = (from, to) => {
      if (!raced && String(to).endsWith('.cleared')) {
        raced = true;
        recordLimit(dir, limit, { now: 9000 });
      }
      rename(from, to);
    };
    clearLimit(dir, GRAPHQL, 'graphql', { began: 5000 });
    assert.deepEqual([raced, limitRecords(dir).map((r) => Date.parse(r.seen))], [true, [9000]], 'the newer refusal stands');
    clearLimit(dir, GRAPHQL, 'graphql', { began: 9001 });
    assert.deepEqual(fs.readdirSync(path.join(dir, 'gh-limit')), []);
  } finally {
    fs.renameSync = rename;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a state folder that cannot be written never fails a gh call', () => {
  const s = github();
  s.during = () => (s.limited = []);
  assert.match(ghRun(GRAPHQL, { ...s.opts, limitDir: '/dev/null/none' }), /answered/);
});
