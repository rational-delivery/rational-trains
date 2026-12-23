import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigError, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { recordLate } from '../../quality/record.mjs';
import { armRead } from '../../train/one-test-run.mjs';
import { lintMakeUp } from '../../train/plan-lint.mjs';
import { leftIn } from '../../train/setup/rehearsal-repos.mjs';
import { end } from '../../train/update-run.mjs';

const ONE = 'node-tap node --test --test-reporter-destination={report} {file}';
const read = (/** @type {string} */ file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

/** A product whose second line is RT_TEST_ONE, none without it. @param {import('node:test').TestContext} t @param {string | null} command */
function product(t, command) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locked-arm-2598-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, PRODUCT_FILE), `RT_AUTOPILOT=full\n${command == null ? '' : `RT_TEST_ONE=${command}\n`}`);
  return root;
}
const armOfProduct = (/** @type {string} */ root) => armRead(() => loadSettings({ env: {}, root: null, localDir: null, repoRoot: root }));

const FIX = '**Developer effort:** high\n**Bug fix:** yes\n';
const FACTS = {
  train: 2604,
  head: { state: 'draft', stateWord: 'draft', kind: 'cart', kindRefusal: null, version: '1.0.1', shortName: 'x', manual: 'none' },
  plan: { order: [2598, 2600, 2602, 2603, 2606], depends: {}, touches: {} },
  cars: { 2598: { body: FIX, open: true }, 2600: { body: FIX.replace('yes', 'no'), open: true }, 2602: { body: `${FIX}**Locked test:** none: a wording alone\n`, open: true }, 2603: { body: FIX, open: true }, 2606: { body: FIX, open: false } },
};
const shaped = Object.fromEntries(Object.entries(FACTS.cars).map(([n, c]) => [n, { labels: [], refused: [], ...c }]));

// protects: a train started with nobody told its bug fix gets no locked test, or a warning on a car no author would write for
test('[2598-59c682] the make-up lint names each open bug fix of the locked arm and the source of RT_TEST_ONE where no test can be run, and is silent on a command', (t) => {
  const lint = (/** @type {unknown} */ lockedArm) => lintMakeUp({ ...FACTS, cars: shaped, ...(lockedArm === undefined ? {} : { lockedArm }) }, { board: false });
  const items = (/** @type {ReturnType<typeof lint>} */ r) => r.sections.find((s) => s.name === 'Locked tests')?.items;
  const none = product(t, 'none');
  const said = (/** @type {string} */ why) => [{ level: 'warn', text: `no locked test would be run for #2598 (**Bug fix:** yes, an even number): ${why}` }];
  assert.deepEqual(items(lint(armOfProduct(product(t, null)))), said(`RT_TEST_ONE is unset: neither ${PRODUCT_FILE} nor the environment sets it`));
  assert.deepEqual(items(lint(armOfProduct(none))), said(`RT_TEST_ONE=none in ${PRODUCT_FILE}:2`));
  assert.deepEqual(items(lint(armOfProduct(product(t, ONE)))), []);
  assert.deepEqual(items(lint(undefined)), [], 'a stand-in that read no setting says nothing of it');
  const refused = lint(armRead(() => { throw new ConfigError('line 3: not a NAME=value line'); }));
  assert.deepEqual(items(refused), [{ level: 'warn', text: 'whether a locked test would be run for #2598 could not be read (line 3: not a NAME=value line)' }]);
  assert.equal(lint(armOfProduct(none)).errors, lint(undefined).errors, 'a warning, never a hold');

  const file = path.join(none, 'facts.json');
  fs.writeFileSync(file, JSON.stringify({ ...FACTS, cars: shaped }));
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('../../train/plan-lint.mjs', import.meta.url)), '--stand-in', file, '--json'], { env: { ...process.env, RT_TEST_ONE: 'none' }, encoding: 'utf8', timeout: 60_000 });
  assert.deepEqual(items(JSON.parse(run.stdout)), said('RT_TEST_ONE=none in the environment'), run.stderr);
});

// protects: a week's trial read as running, or as a clean 0, where its locked arm got no test
test('[2598-36e8c0] the weekly query counts the locked arm by outcome, and a week with no bug-fix car of it is not measured', () => {
  const text = read('report/queries.sql').split(/\n(?=-- \d+\. )/).find((q) => q.startsWith('-- 30. ')) ?? '';
  // SQLite's own week: BigQuery's FORMAT_DATE has no twin here.
  const sql = text.replace(/FORMAT_DATE\('%G-W%V', DATE\(((?:l\.)?opened_at), '\{\{time_zone\}\}'\)\)/g, "strftime('%G-W%V', $1, 'unixepoch')").replaceAll('{{journal_repo}}', 'a/b').replace(/;\s*$/, '');
  assert.equal(sql.split("strftime('%G-W%V'").length, 3);
  const stamp = { repo: 'a/b', recorded_at: '2026-12-20T00:00:00Z', source: 'fixture' };
  const car = (/** @type {number} */ n, /** @type {string} */ day, more = {}) => ({ ...stamp, pr: n + 10_000, car_issue: n, train_issue: 2604, branch: `fix/${n}-x`, opened_at: `${day}T08:00:00Z`, set_bug_fix: true, set_locked_test: 'locked', ...more });
  const answer = (/** @type {number} */ n, /** @type {Record<string, unknown>} */ more) => ({ ...stamp, car_issue: n, revision: 1, state: 'none', path: null, billing: 'none', ...more });
  const db = fixtureJournal({
    rows: {
      cars: [
        ...[9600, 9602, 9604, 9606, 9608, 9610, 9612].map((n) => car(n, '2026-12-15')),
        car(9601, '2026-12-15', { set_locked_test: 'control' }),
        car(9620, '2026-12-08', { set_bug_fix: false, set_locked_test: null }),
        car(9622, '2026-12-01', { repo: 'c/d' }),
      ],
      locked_tests: [
        answer(9600, { state: 'locked', path: 'a.test.mjs', commit: 'c1' }), answer(9600, { state: 'locked', path: 'b.test.mjs', commit: 'c1' }),
        answer(9602, { none_cause: 'not_reproduced' }), answer(9604, { none_cause: 'author_none' }),
        answer(9606, { none_cause: 'unset' }), answer(9608, { none_cause: 'disabled' }),
        answer(9610, { reason: 'codex: none: a wording alone' }),
        answer(9622, { repo: 'c/d', none_cause: 'unset' }),
      ],
    },
  });
  try {
    const none = { locked: null, not_reproduced: null, answered_none: null, off: null, unknown: null };
    assert.deepEqual(db.query(sql).map((r) => ({ ...r })), [
      { wk: '2026-W50', reading: 'not measured', cars: null, ...none },
      { wk: '2026-W51', reading: 'measured', cars: '7', locked: '1', not_reproduced: '1', answered_none: '1', off: '2', unknown: '2' },
    ]);
  } finally {
    db.close();
  }
  assert.match(read('skills/train-weekly-report/SKILL.md'), /the locked arm \(query 30, #2598\)[^\n]*`off`[^\n]*"not measured"/);
});

// protects: an updated deployment never told its locked arm is empty, and a rehearsal failed by a line only an owner can answer
test('an update leaves an unset RT_TEST_ONE for its owner, and says nothing of a command or a none', (t) => {
  const left = (/** @type {string | null} */ command) => {
    /** @type {string[]} */
    const said = [];
    const s = { from: '0.8.8', to: '0.8.9', actions: [], changed: [], did: [], left: [], teammates: [] };
    end(/** @type {any} */ ({ s, env: {}, base: product(t, command), atRoot: false, refresh: '', stepped: null, log: (/** @type {string} */ l) => said.push(l) }), 0);
    return { lines: said.slice(said.indexOf('What is left for you:') + 1).filter((l) => l.startsWith("  the locked tests' A/B: ")), text: said.join('\n') };
  };
  const unset = left(null);
  assert.deepEqual(unset.lines, ["  the locked tests' A/B: every bug-fix car of the locked arm gets no locked test: set RT_TEST_ONE to the product's one-test command, or to none to say the arm is off on purpose"]);
  assert.deepEqual(leftIn(unset.text), []);
  for (const command of ['none', ONE]) assert.deepEqual(left(command).lines, []);
});

// protects: a lock or a none refused whole by a BigQuery table that has no none_cause yet, which would stop every bug-fix car
test('a locked_tests table without none_cause takes the row without it', async () => {
  const row = { car_issue: 2598, revision: 1, state: 'none', none_cause: 'unset', reason: 'RT_TEST_ONE is unset: no locked test can be run' };
  /** @type {unknown[]} */
  const sent = [];
  const recordImpl = async (/** @type {Record<string, Record<string, unknown>[]>} */ tables) => {
    sent.push(tables.locked_tests);
    return tables.locked_tests.some((r) => 'none_cause' in r) ? { ok: false, error: 'no such field: none_cause.', written: {} } : { ok: true, written: { locked_tests: 1 } };
  };
  const done = await recordLate({ locked_tests: [row] }, { recordImpl, warn: () => {} });
  const { none_cause: _late, ...without } = row;
  assert.deepEqual([done.ok, sent], [true, [[row], [without]]]);
});
