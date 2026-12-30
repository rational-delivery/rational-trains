import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checkLatestRepair, LATEST_REPAIR_CASE, repairRows } from '../../quality/check-views/repo.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { readings } from '../../quality/effort-check.mjs';
import { costRow } from '../../quality/project-fields.mjs';
import { developerRan, sessionUsage, transcriptRoots } from '../../quality/sessions.mjs';
import { runSync, syncPr } from '../../quality/sync.mjs';

const ORIGINAL = '2e3a4657-4f78-4da8-900e-11162bb9ec28';
const REPAIRING = '9e7f9f77-c854-45ec-a415-a2ef19074ff8';
const CAR = 901;
const PROJECT = '-p-repo';

const turn = (/** @type {string} */ id) => JSON.stringify({ type: 'assistant', cwd: '/p/repo/.claude/worktrees/agent-a1', requestId: id, perTurnEffort: 'xhigh', message: { id, model: 'claude-opus-5-5', content: [], usage: { input_tokens: 100, output_tokens: 10 } } });

/** @param {import('node:test').TestContext} t */
function machine(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'accounts-2863-'));
  const kept = { HOME: process.env.HOME, RT_CLAUDE_ACCOUNTS: process.env.RT_CLAUDE_ACCOUNTS };
  t.after(() => {
    for (const [k, v] of Object.entries(kept)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    fs.rmSync(home, { recursive: true, force: true });
  });
  process.env.HOME = home;
  process.env.RT_CLAUDE_ACCOUNTS = 'main=~/.claude,second=~/.claude-second';
  const projects = (/** @type {string} */ account) => path.join(home, account, 'projects');
  const lane = (/** @type {string} */ account) => {
    const dir = path.join(projects(account), PROJECT, ORIGINAL, 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'agent-a1.jsonl'), `${turn('r1')}\n${turn('r2')}\n`);
    fs.writeFileSync(path.join(dir, 'agent-a1.meta.json'), JSON.stringify({ description: `Car #${CAR} developer` }));
    return path.join(dir, 'agent-a1.jsonl');
  };
  fs.mkdirSync(projects('.claude'), { recursive: true });
  const env = (/** @type {string} */ session = ORIGINAL) => ({ ...process.env, CLAUDE_CODE_SESSION_ID: session });
  return { home, projects, lane, env };
}

const gh = (/** @type {{ mergedAt?: string | null }} */ { mergedAt = null } = {}) => (/** @type {string[]} */ args) => {
  if (args[0] === 'repo') return { owner: { login: 'example-owner' }, name: 'example-repo' };
  if (args[1] !== 'graphql') return { check_runs: [] };
  const issue = { number: CAR, url: null, createdAt: '2026-12-28T01:00:00Z', body: '', parent: { number: 900, body: '' } };
  return { data: { repository: { pullRequest: { number: 9901, title: 'a car', state: mergedAt ? 'MERGED' : 'OPEN', url: null, createdAt: '2026-12-28T02:00:00Z', mergedAt, headRefName: `fix/${CAR}-car`, headRefOid: null, mergeCommit: null, closingIssuesReferences: { nodes: [issue] }, commits: { nodes: [] } } } } };
};

/** @param {Record<string, any>} [o] */
async function sync({ mergedAt = null, ...o } = {}) {
  const rows = /** @type {Record<string, any>[]} */ ([]);
  const warned = /** @type {string[]} */ ([]);
  const recordImpl = async (/** @type {any} */ tables) => (rows.push(...(tables.cars ?? [])), { ok: true });
  const result = await syncPr(9901, { gh: /** @type {any} */ (gh({ mergedAt })), recordImpl: /** @type {any} */ (recordImpl), defaultsImpl: /** @type {any} */ (async () => null), railgunImpl: /** @type {any} */ (async () => ({ ok: true })), warn: (/** @type {string} */ l) => warned.push(l), ...o });
  return { result, rows, warned };
}

// protects: [2863-ab480e] a train on the second account journalled with no cost, model or effort (integration)
test('[2863-ab480e] a car whose session ran on the second account has its cost, model and effort', async (t) => {
  const m = machine(t);
  m.lane('.claude-second');
  const { rows, warned } = await sync({ env: m.env() });
  assert.deepEqual([rows[0].developer_model, rows[0].developer_effort, rows[0].developer_effort_turns, warned], ['claude-opus-5-5', 'xhigh', 'xhigh 2', []]);
  const costs = costRow({ pr: 9901, car: rows[0], session: /** @type {any} */ ((await sessionUsage()).get(CAR)) });
  assert.deepEqual([costs.session_requests, costs.session_cost_usd], [2, '0.001']);
});

// protects: CLAUDE_CONFIG_DIR's folder unread where RT_CLAUDE_ACCOUNTS does not list it (unit)
test("CLAUDE_CONFIG_DIR's transcripts are read beside the listed accounts'", (t) => {
  const m = machine(t);
  const own = { ...process.env, CLAUDE_CONFIG_DIR: '~/.claude-own' };
  assert.deepEqual(transcriptRoots(own), ['.claude', '.claude-second', '.claude-own'].map(m.projects));
  assert.deepEqual(transcriptRoots({ ...own, CLAUDE_CONFIG_DIR: `${m.home}/.claude-second` }), ['.claude', '.claude-second'].map(m.projects));
});

// protects: [2863-decfa4] a transcript two accounts reach doubling a car's turns and lanes (integration)
test('[2863-decfa4] a transcript reachable through two accounts is counted once', async (t) => {
  const ways = {
    'a folder named twice': (/** @type {ReturnType<typeof machine>} */ m) => void (process.env.RT_CLAUDE_ACCOUNTS = `main=~/.claude,second=${m.home}/.claude`),
    'a linked projects folder': (/** @type {ReturnType<typeof machine>} */ m) => {
      fs.mkdirSync(path.join(m.home, '.claude-second'));
      fs.symlinkSync(m.projects('.claude'), m.projects('.claude-second'));
    },
    'a symbolic link to the file': (/** @type {ReturnType<typeof machine>} */ m, /** @type {string} */ file) => {
      const twin = m.lane('.claude-second');
      fs.rmSync(twin);
      fs.symlinkSync(file, twin);
    },
    "a link in ~/.claude, the lane's own words beside the file alone": (/** @type {ReturnType<typeof machine>} */ m, /** @type {string} */ file) => {
      const twin = m.lane('.claude-second');
      fs.rmSync(file);
      fs.rmSync(file.replace('.jsonl', '.meta.json'));
      fs.symlinkSync(twin, file);
    },
    'a hard link to the file': (/** @type {ReturnType<typeof machine>} */ m, /** @type {string} */ file) => {
      const twin = m.lane('.claude-second');
      fs.rmSync(twin);
      fs.linkSync(file, twin);
    },
  };
  for (const [way, link] of Object.entries(ways)) {
    await t.test(way, async (t2) => {
      const m = machine(t2);
      link(m, m.lane('.claude'));
      assert.equal(developerRan({ env: m.env(), car: CAR })?.effortTurns, 'xhigh 2');
      const used = (await sessionUsage()).get(CAR);
      assert.deepEqual([used.requests, used.agents], [2, 1]);
    });
  }
});

// protects: one account's share of a car's cost served as the whole where the other's folder cannot be read (integration)
test('an account whose transcripts cannot be read makes the cost unknown, never a part of it', async (t) => {
  const m = machine(t);
  m.lane('.claude');
  m.lane('.claude-second');
  const denied = m.projects('.claude-second');
  const real = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (/** @type {any} */ dir, /** @type {any} */ o) => {
    if (dir === denied) throw Object.assign(new Error(`EACCES: permission denied, scandir '${dir}'`), { code: 'EACCES' });
    return real(dir, o);
  });
  await assert.rejects(async () => sessionUsage(), /EACCES/);
  const { result, rows, warned } = await sync({ env: m.env() });
  assert.deepEqual([result.ok, rows[0].developer_model, warned.length], [true, null, 1]);
  assert.match(warned[0], /model and effort not read \(EACCES/);
});

// protects: [2863-13f901] a car with no session, or accounts that cannot be read, synced without a word (integration)
test('[2863-13f901] a synced car with a session under no account says so in one line, and the sync goes on', async (t) => {
  const m = machine(t);
  const none = await sync({ env: m.env() });
  assert.deepEqual([none.result.ok, none.rows.length], [true, 1]);
  assert.deepEqual(none.warned, [`#${CAR}'s session is under no Claude account of this machine: no session cost, model or effort`]);

  m.lane('.claude-second');
  const other = await sync({ env: m.env(REPAIRING) });
  assert.deepEqual([other.rows[0].developer_model, other.warned], [null, []], "another conductor's car: its session is there, and not this one's to attribute");

  process.env.RT_CLAUDE_ACCOUNTS = 'not a list';
  const unread = await sync({ env: m.env() });
  assert.deepEqual([unread.result.ok, unread.rows.length, unread.rows[0].developer_model, unread.warned.length], [true, 1, null, 1]);
  assert.match(unread.warned[0], /model and effort not read \(RT_CLAUDE_ACCOUNTS could not be read/);
  await assert.rejects(async () => sessionUsage(), /RT_CLAUDE_ACCOUNTS/, 'never taken for one account');
});

// protects: [2863-1367e6] a repair after the merge unseen by the reports, or an ordinary sync after it taken for the developer's (integration)
test("[2863-1367e6] a merged car's repaired model and effort reach the reports in both stores; an ordinary sync's after the merge do not", async (t) => {
  const m = machine(t);
  m.lane('.claude-second');
  const mergedAt = '2026-12-28T10:30:00Z';
  const refused = await sync({ mergedAt, env: m.env(REPAIRING), repair: true });
  assert.deepEqual([refused.result.ok, refused.rows.length], [false, 0], 'the repairing conductor is not the original one');
  assert.match(String(refused.result.error), new RegExp(`no transcript of #${CAR} under session ${REPAIRING}`));

  const at = (/** @type {Record<string, any>[]} */ rows, /** @type {string} */ hm) => ({ ...rows[0], recorded_at: `2026-12-28T${hm}:00Z` });
  const open = at((await sync({ env: m.env(REPAIRING) })).rows, '10:00');
  const after = at((await sync({ mergedAt, env: m.env() })).rows, '11:00');
  const repaired = at((await sync({ mergedAt, env: m.env(), repair: true })).rows, '12:00');
  const again = at((await sync({ mergedAt, env: m.env(REPAIRING) })).rows, '13:00');
  assert.deepEqual([after.source, after.developer_model, repaired.source], ['sync', 'claude-opus-5-5', 'transcript-repair']);
  const reported = (/** @type {Record<string, any>[]} */ cars) => {
    const db = fixtureJournal({ rows: { cars } });
    try {
      assert.equal(readings(cars)[0]?.served ?? null, db.query('SELECT developer_effort FROM cars_latest')[0].developer_effort, 'effort-check reads what the view serves');
      return repairRows(db.query('SELECT pr, developer_effort, developer_model, developer_effort_turns, merged_at FROM v_cars'))[0].slice(1, 5);
    } finally {
      db.close();
    }
  };
  assert.deepEqual(reported([open, after]), [null, null, null, mergedAt]);
  assert.deepEqual(reported([open, after, repaired, again]), ['xhigh', 'claude-opus-5-5', 'xhigh 2', mergedAt]);

  const later = await sync({ mergedAt, env: m.env(), repair: true, defaultsImpl: async () => assert.fail("today's defaults are not what the car's settings said") });
  assert.equal(later.result.ok, true);
  const settled = fixtureJournal({ rows: { cars: [{ ...after, set_developer_effort: 'high' }, { ...repaired, set_developer_effort: 'low' }] } });
  assert.deepEqual(settled.query('SELECT set_developer_effort, developer_effort FROM cars_latest').map((r) => [r.set_developer_effort, r.developer_effort]), [['high', 'xhigh']]);
  settled.close();

  const twin = fixtureJournal({ rows: { cars: LATEST_REPAIR_CASE.rows } });
  assert.deepEqual(repairRows(twin.query('SELECT * FROM cars_latest ORDER BY pr')), LATEST_REPAIR_CASE.want, "check-views.mjs's own BigQuery case, on the twin");
  twin.close();
  const said = /** @type {any[]} */ ([]);
  const view = fs.readFileSync(new URL('../../quality/views/cars_latest.sql', import.meta.url), 'utf8');
  await checkLatestRepair({ sql: { cars_latest: view }, token: 'x', say: (ok, line) => said.push([ok, line]), query: async (sql) => {
    for (const col of ['developer_effort', 'developer_model']) assert.ok(sql.includes(`LAST_VALUE(IF(merged_at IS NULL OR source = 'transcript-repair', ${col}, NULL) IGNORE NULLS)`), col);
    assert.ok(sql.includes("IF((merged_at IS NULL OR source = 'transcript-repair') AND developer_effort_turns IS NOT NULL,"));
    return LATEST_REPAIR_CASE.want.map(([pr, developer_effort, developer_model, developer_effort_turns, merged_at, state, merge_commit, set_developer_effort]) => ({ pr: String(pr), developer_effort, developer_model, developer_effort_turns, state, merge_commit, set_developer_effort, merged_at: String(Date.parse(String(merged_at)) / 1000) }));
  } });
  assert.deepEqual(said.map(([ok]) => ok), [true], said[0]?.[1]);
});

// protects: --repair read by the command and lost before the sync (unit)
test('--repair reaches each PR of the command', async () => {
  const asked = /** @type {any[]} */ ([]);
  const syncImpl = /** @type {any} */ (async (/** @type {number} */ pr, /** @type {any} */ o) => (asked.push([pr, o.repair]), { ok: true, pr, events: 0 }));
  assert.equal(await runSync(['--prs', '1,2', '--repair'], { syncImpl, out: () => {} }), 0);
  assert.equal(await runSync(['--pr', '3'], { syncImpl, out: () => {} }), 0);
  assert.deepEqual(asked, [[1, true], [2, true], [3, false]]);
});
