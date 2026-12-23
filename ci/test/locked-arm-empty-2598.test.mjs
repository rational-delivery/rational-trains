import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { lockedSection, NOT_MEASURED } from '../../quality/history.mjs';
import { ensureTables, tableSchema } from '../../quality/sqlite-schema.mjs';
import { checkTwins } from '../../quality/sqlite-views.mjs';
import { checkDeployment } from '../../train/deployment.mjs';
import { writeTest } from '../../train/locked-tests.mjs';

const ONE = 'node-tap node --test --test-reporter=tap --test-reporter-destination={report} {file}';
const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const at = (day) => `2026-12-${day}T12:00:00.000Z`;
const temporary = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-empty-arm-2598-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// Every repository and author here is a fixture. No account, journal, or remote is consulted.
function writer(t, command) {
  const root = temporary(t);
  const product = path.join(root, PRODUCT_FILE);
  fs.writeFileSync(product, `# The product's one-file test command\n${command == null ? '' : `RT_TEST_ONE=${command}\n`}`);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'add', PRODUCT_FILE);
  git(root, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture base');
  const base = git(root, 'rev-parse', 'HEAD');
  const env = { ...process.env, RT_APP_DIR: '.', RT_TEST_AUTHORS: 'codex,claude-other', RT_LOCAL_SETTINGS_DIR: root };
  delete env.RT_TEST_ONE;
  const settings = loadSettings({ env, repoRoot: root });
  assert.equal(settings.get('testOne'), command, 'the fixture reads only its own product command');
  const rows = [];
  const calls = [];
  const body = '**Bug fix:** yes\n**Developer effort:** high';
  const run = (authorRun) => writeTest({ car: 2598, train: 2604, base, model: 'claude-opus-5-5', worktree: root, command: 'fixture-author', env }, {
    issue: () => ({ title: 'The empty arm', body, text: body, labels: ['rational-trains'] }),
    run: async (who, _prompt, options) => {
      calls.push(who.author);
      return authorRun(who, options);
    },
    write: async (tables) => {
      rows.push(...(tables.locked_tests ?? []));
      return { ok: true, written: { locked_tests: tables.locked_tests?.length ?? 0 } };
    },
    author: () => {},
    revisions: async () => [],
    login: () => assert.fail('a fixture author needs no login'),
    sandbox: () => assert.fail('a fixture author needs no account probe'),
  });
  return { root, product, rows, calls, run };
}

const answer = (who, said) => ({
  answer: said, error: null, execution: `command:${who.author}`, model: who.model,
  seconds: 1, tokens: { input: 10, cached: 0, output: 5 }, cost: null, billing: 'none',
});

test('[2598-c4b178] an unset one-test command records an unset cause without starting an author', async (t) => {
  const c = writer(t, null);
  const result = await c.run(() => assert.fail('the arm has no command'));
  assert.equal(result.result.state, 'none');
  assert.equal(result.code, 3);
  assert.deepEqual(c.calls, []);
  assert.equal(c.rows.length, 1);
  assert.equal(c.rows[0].state, 'none');
  assert.equal(c.rows[0].none_cause, 'unset');
  assert.match(c.rows[0].reason, /RT_TEST_ONE is unset/);
});

test('[2598-c4b178] an explicit none records disabled and its product file and line', async (t) => {
  const c = writer(t, 'none');
  const result = await c.run(() => assert.fail('the arm is deliberately disabled'));
  assert.equal(result.result.state, 'none');
  assert.deepEqual(c.calls, []);
  assert.equal(c.rows.length, 1);
  const row = c.rows[0];
  assert.equal(row.none_cause, 'disabled');
  assert.ok(row.reason.includes(`${c.product}:2`), row.reason);
  assert.match(row.reason, /RT_TEST_ONE=none|RT_TEST_ONE is (?:none|disabled)/);
  assert.doesNotMatch(row.reason, /RT_TEST_ONE is unset/);
});

test('[2598-7c484d] authors whose tests pass at the base record not_reproduced and keep the tried list', async (t) => {
  const c = writer(t, ONE);
  const result = await c.run((who, options) => {
    fs.mkdirSync(path.join(options.worktree, 'test'), { recursive: true });
    fs.writeFileSync(path.join(options.worktree, 'test', 'already-passes.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('already passes at the base', () => assert.equal(1, 1));\n");
    return answer(who, { answer: 'locked', why: null });
  });
  assert.equal(result.result.state, 'none');
  assert.deepEqual(c.calls, ['codex', 'claude-other']);
  assert.equal(c.rows.length, 1);
  assert.equal(c.rows[0].none_cause, 'not_reproduced');
  for (const who of c.calls) assert.ok(c.rows[0].reason.includes(`${who}:`), c.rows[0].reason);
  assert.match(c.rows[0].reason, /passes on the car's base/);
});

test('[2598-7c484d] an author answering none records author_none with the author reason', async (t) => {
  const c = writer(t, ONE);
  const result = await c.run((who) => answer(who, { answer: 'none', why: 'Only a wording change can show this' }));
  assert.equal(result.result.state, 'none');
  assert.deepEqual(c.calls, ['codex', 'claude-other']);
  assert.equal(c.rows.length, 1);
  assert.equal(c.rows[0].none_cause, 'author_none');
  assert.match(c.rows[0].reason, /Only a wording change can show this/);
});

const carRow = (issue, overrides = {}) => ({
  pr: issue + 10000, car_issue: issue, train_issue: 2604, branch: `fix/${issue}-fixture`,
  opened_at: at(20), recorded_at: at(22), source: 'fixture', set_bug_fix: true,
  set_locked_test: 'locked', ...overrides,
});
const noneRow = (issue, overrides = {}) => ({
  car_issue: issue, revision: 1, path: null, recorded_at: at(20), source: 'locked-test',
  state: 'none', billing: 'none', ...overrides,
});
const truth = (value) => value === true || value === 1 || value === 'true' || value === '1';

test('[2598-b14c35] a legacy unset reason is an off arm, never an author answer', () => {
  const db = fixtureJournal({ rows: {
    cars: [carRow(2598)],
    locked_tests: [noneRow(2598, { reason: 'RT_TEST_ONE is unset: no locked test can be run' })],
  } });
  try {
    const [row] = db.query('SELECT * FROM v_locked_tests WHERE car_issue = 2598');
    assert.ok(row, 'the bug-fix car is represented');
    assert.equal(truth(row.author_none), false, 'no author ran: the old reason must not become an author answer');
    assert.equal(truth(row.arm_off), true);
  } finally {
    db.close();
  }
});

test('[2598-b14c35] the view separates off causes from author outcomes and a later lock restores the arm', () => {
  assert.ok(tableSchema('locked_tests').some((f) => f.name === 'none_cause'), 'the journal must retain the cause for the view to read');
  const causes = ['unset', 'disabled', 'not_reproduced', 'author_none'];
  const issues = causes.map((_, i) => 9600 + 2 * i);
  const db = fixtureJournal({ rows: {
    cars: [...issues.map((n) => carRow(n)), carRow(9610)],
    locked_tests: [
      ...issues.map((n, i) => noneRow(n, { none_cause: causes[i], reason: `fixture ${causes[i]}` })),
      noneRow(9610, { none_cause: 'unset', reason: 'RT_TEST_ONE is unset: no locked test can be run' }),
      noneRow(9610, { path: 'test/reproduced.test.mjs', state: 'locked', none_cause: null, recorded_at: at(21), commit: 'a'.repeat(40) }),
    ],
  } });
  try {
    const rows = db.query('SELECT * FROM v_locked_tests ORDER BY car_issue');
    assert.deepEqual(rows.map((r) => [Number(r.car_issue), truth(r.arm_off), truth(r.author_none)]), [
      [9600, true, false], [9602, true, false], [9604, false, true], [9606, false, true], [9610, false, false],
    ]);
    const checked = [];
    const parity = checkTwins({ log: (line) => checked.push(line) });
    assert.equal(parity, 0, checked.join('\n'));
  } finally {
    db.close();
  }
});

test('[2598-c4b178] SQLite adds the nullable cause to an existing journal and keeps the old row', (t) => {
  const root = temporary(t);
  const db = openDatabase(':memory:');
  try {
    const schema = tableSchema('locked_tests');
    fs.writeFileSync(path.join(root, 'locked_tests.json'), JSON.stringify(schema.filter((f) => f.name !== 'none_cause')));
    ensureTables(db, { dir: root });
    db.prepare('INSERT INTO locked_tests (car_issue, revision, recorded_at, source, state, reason) VALUES (?, ?, ?, ?, ?, ?)')
      .run(2598, 1, Date.parse(at(20)) / 1000, 'locked-test', 'none', 'RT_TEST_ONE is unset: no locked test can be run');
    ensureTables(db);
    assert.ok(db.prepare('PRAGMA table_info(locked_tests)').all().some((c) => c.name === 'none_cause' && c.notnull === 0));
    const row = db.prepare('SELECT * FROM locked_tests WHERE car_issue = 2598').get();
    assert.equal(row.none_cause, null);
    assert.equal(row.reason, 'RT_TEST_ONE is unset: no locked test can be run');
  } finally {
    db.close();
  }
});

test('[2598-947e49] history leads with three consecutive empty locked cars and excludes them from both arms', () => {
  const row = (issue, day, extra = {}) => ({ car_issue: issue, arm: 'locked', opened_at: at(day), settled: false, blocked: false, author_none: false, arm_off: false, ...extra });
  const off = { arm_off: true, none_cause: 'unset', reason: 'RT_TEST_ONE is unset: no locked test can be run' };
  // Deliberately unordered, with a control car between the newest locked cars.
  const rows = [row(9606, 19, off), row(9600, 17), row(9610, 22, off), row(9603, 21, { arm: 'control' }), row(9604, 18, { author_none: true }), row(9608, 20, off)];
  const section = lockedSection(rows, { now: at(22) });
  const warning = '**The locked arm is empty: 3 cars in a row**';
  assert.ok(section.includes(warning), section);
  assert.ok(section.indexOf(warning) < section.indexOf('Out of the comparison'), 'the empty-arm warning leads the section');
  assert.match(section, /since 2026-12-19[^\n]*RT_TEST_ONE is unset/);
  assert.match(section, /3 with the locked arm off: RT_TEST_ONE unset or none/);
  assert.match(section, /1 `locked` with no test \(the author's `none`\)/);
  assert.ok(section.includes('| bug-fix cars | 1 | 1 |'), section);
  assert.ok(section.includes(`| review rounds a car | ${NOT_MEASURED} | ${NOT_MEASURED} |`), section);
  assert.doesNotMatch(lockedSection([row(9612, 22), ...rows], { now: at(22) }), /The locked arm is empty/, 'a newest locked car with a test ends the streak');
  assert.equal(lockedSection([]), '', 'no history remains no data');
});

for (const command of [null, 'none', ONE]) {
  test(`[2598-12f101] deployment reports the locked A/B when RT_TEST_ONE is ${command ?? 'unset'}`, async (t) => {
    const root = temporary(t);
    const home = path.join(root, 'home');
    fs.mkdirSync(home);
    fs.mkdirSync(path.join(root, '.git'));
    const product = path.join(root, PRODUCT_FILE);
    fs.writeFileSync(product, `# Product test command\n${command == null ? '' : `RT_TEST_ONE=${command}\n`}`);
    const env = { HOME: home, RT_GCP_PROJECT: 'none', RT_LOCAL_SETTINGS_DIR: root, RT_TEST_AUTHORS: 'codex' };
    const checked = await checkDeployment({
      root, home, codeRoot: root, env,
      probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null },
      logins: { gh: () => null, gcloud: () => null },
      gh: () => { throw new Error('no fixture GitHub resource'); },
      run: () => null, query: async () => [], secret: () => { throw new Error('no fixture secret'); },
      httpStatus: async () => 404, token: () => 'fixture', permissions: async () => [],
      has: () => false, exists: () => false, listPlugins: () => [],
      codexSandbox: () => ({ state: 'ok', line: 'fixture' }),
    });
    const line = checked.lines.find((l) => l.includes("the locked tests' A/B (RT_TEST_ONE)"));
    assert.ok(line, 'setup and the update must display the locked-arm item');
    if (command == null) {
      assert.match(line, /⚠️/);
      assert.match(line, /every bug-fix car of the locked arm gets no locked test/);
      assert.match(line, /set RT_TEST_ONE/);
    } else {
      assert.match(line, /✅/);
      if (command === 'none') {
        assert.match(line, /off by RT_TEST_ONE=none in/);
        assert.ok(line.includes(`${product}:2`), line);
      }
    }
  });
}
