import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isTestPath } from '../../lib/paths-of-tests.mjs';
import { checkDoneIds, doneIdsRefusal, journalRows } from '../../train/queue-done-ids.mjs';
import { carVerdict } from '../../train/done-ids.mjs';
import { trainInputsSql } from '../../quality/journal.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const CAR = 4242;
const ON = { RT_QUALITY_OFF: '' };
const NO_TEST = 'no test: a docs line no test reads';
const EDITED = '2026-11-23T10:00:00Z';
/** The car issue's `updatedAt` as GitHub answers it, the time its rows were ingested at. */
const edited = () => `${EDITED}\n`;
const noGit = () => assert.fail('no repository read');

/** @param {Record<string, string>} files */
function repoWith(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-done-ids-'));
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  sh('git', ['init', '-q']);
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  sh('git', ['add', '-A']);
  sh('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'tests']);
  return { dir, sh, head: sh('git', ['rev-parse', 'HEAD']).trim() };
}

/** @param {Record<string, string>} own the car's inputs, `car:<n>:` cut off */
const rowsOf = (own) => async () => [
  ...Object.entries(own).map(([input, value]) => ({ train_issue: '7', input: `car:${CAR}:${input}`, value })),
  { train_issue: '7', input: 'car:4243:done:4243-a3f9c2', value: 'test' },
  { train_issue: '7', input: 'car:4243:done_ids', value: '1' },
];

const HELD = {
  'test/queue.test.mjs': `test('[${CAR}-a3f9c2] the queue holds it', () => {});\n`,
  'tests/check.py': `def test_check():  # protects: [${CAR}-b4e0d3]\n    pass\n`,
  'src/thing_test.py': `# protects: [${CAR}-c0ffee]\n`,
  'web/app.spec.ts': `it('[${CAR}-e1e2e3] shows it', () => {});\n`,
  'docs/x.md': `The docs name [${CAR}-d00d1e] and [${CAR}-f00f0a].\n`,
};
const DECLARED = { done_ids: '5', 'done:4242-a3f9c2': 'test', 'done:4242-b4e0d3': 'test', 'done:4242-c0ffee': 'test', 'done:4242-e1e2e3': 'test', 'done:4242-d00d1e': NO_TEST, 'done:4242-0ld0ab': 'none', done_revision: EDITED };

/** @param {Record<string, string>} files @param {Record<string, string>} own */
async function verdict(files, own) {
  const r = repoWith(files);
  const lines = [];
  try {
    const why = await doneIdsRefusal({ car: CAR, train: 7, head: r.head, sh: r.sh, rows: rowsOf(own), edited, env: ON, log: (l) => lines.push(l) });
    return { why, lines };
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
}

// protects: a test named by its folder or its file name, in any language; prose never a test
test('#1510 a test is a path in a test folder or a test file name, never markdown', () => {
  for (const f of ['test/a.mjs', 'pkg/tests/b.py', 'spec/c.rb', 'src/__tests__/d.tsx', 'apps/web/e2e/flow.ts', 'src/x.test.js', 'src/x.spec.ts', 'pkg/x_test.go', 'test_x.py', 'app/src/test/kotlin/XTest.kt']) assert.ok(isTestPath(f), f);
  for (const f of ['docs/x.md', 'test/README.md', 'src/x.js', 'contest/a.js', 'latest.json', 'src/test.js', 'docs/e2e.mdx']) assert.ok(!isTestPath(f), f);
});

// protects: a car merging when each declared ID is held, by a test in any language or by its "no test:", with its count said
test('#1510 every test ID cited by a test: it passes and says the count; a removed ID and another car are not counted', async () => {
  const { why, lines } = await verdict(HELD, DECLARED);
  assert.equal(why, null);
  assert.deepEqual(lines, ['== done-when IDs: 5 of 5 held (4 by tests, 1 no test)']);
});

// protects: a false pass on an uncited ID, a docs-only or fixture-only citation, a cited "no test:", an undeclared or malformed citation
test('#1510 each problem is refused, all named at once, with the fix', async () => {
  const files = { ...HELD, 'test/more.test.mjs': `// protects: [${CAR}-d00d1e] [${CAR}-0bad11] [${CAR}-a3f9c2, ${CAR}-b4e0d3]\n`, 'test/fixture.test.mjs': `const issue = '- [${CAR}-abcdef] the total';\n` };
  const { why, lines } = await verdict(files, { ...DECLARED, done_ids: '7', 'done:4242-abcdef': 'test', 'done:4242-f00f0a': 'test' });
  assert.deepEqual(lines, []);
  assert.match(String(why), /^#4242's Done-when IDs are not held: /);
  for (const said of [
    '[4242-abcdef] is marked test and no test cites it',
    '[4242-f00f0a] is marked test and no test cites it',
    '[4242-d00d1e] says "no test:" and a test cites it (test/more.test.mjs:1): drop its "no test:"',
    '[4242-0bad11] is cited by a test and the car declares no such ID (test/more.test.mjs:1)',
    '[4242-a3f9c2, 4242-b4e0d3] is cited by a test and the car declares no such ID',
    'cite each ID in the test that holds its item, or add "· no test: <reason>" to an item no test holds, then let a tick ingest the list',
  ]) assert.ok(String(why).includes(said), said);
});

// protects: a refused list never passing, and a car filed before the IDs never held
test('#1510 a refused list is refused with its text; none, no section, a revision alone or a station before #1509 passes with its line', async () => {
  const never = () => assert.fail('no repository read');
  const refused = await doneIdsRefusal({ car: CAR, train: 7, head: 'h', sh: never, rows: rowsOf({ done_ids: 'refused: [4242-a3f9c2] is on two items', done_revision: EDITED }), edited, env: ON, log: never });
  assert.equal(refused, "#4242's Done-when list is refused ([4242-a3f9c2] is on two items): fix the list on the issue and let a tick ingest it");
  for (const [own, count] of [[{ done_ids: 'none', done_revision: EDITED }, 'none'], [{ done_ids: 'no section', done_revision: EDITED }, 'no section'], [{ done_revision: EDITED }, 'none']]) {
    const lines = [];
    assert.equal(await doneIdsRefusal({ car: CAR, train: 7, head: 'h', sh: never, rows: rowsOf(own), edited, env: ON, log: (l) => lines.push(l) }), null);
    assert.deepEqual(lines, [`== done-when IDs: #4242 has none (${count}): a car filed before the IDs is not held`]);
  }
  const lines = [];
  assert.equal(await doneIdsRefusal({ car: CAR, train: 7, head: 'h', sh: never, rows: rowsOf({ developer_effort: 'high', size: 'about 120 code lines' }), env: ON, log: (l) => lines.push(l) }), null);
  assert.deepEqual(lines, ['== done-when IDs: #4242 has no Done-when row (the station that read it predates #1509): not held']);
});

// protects: a silent pass when the journal or the repository cannot be read, or the car was never ingested
test('#1510 an unreadable journal, no row for the car or an unsearchable head holds it, nothing released', async () => {
  const never = () => assert.fail('nothing is said on a hold');
  const held = (/** @type {any} */ o) => doneIdsRefusal({ car: CAR, train: 7, head: 'h', sh: noGit, edited, env: ON, log: never, ...o });
  assert.equal(await held({ rows: async () => Promise.reject(new Error('Not found: Table train_inputs\nmore')) }), "the car's Done-when IDs could not be read (Not found: Table train_inputs): nothing was released; run the queue again");
  assert.match(String(await held({ rows: rowsOf({}) })), /^the car's Done-when IDs could not be read \(train #7's journal holds no row for #4242 yet; .*\): nothing was released; run the queue again$/);
  assert.match(String(await held({ rows: rowsOf({ 'done:4242-a3f9c2': 'test' }) })), /could not be read \(its Done-when rows have no car:4242:done_ids beside them\)/);
  assert.match(String(await held({ rows: rowsOf({ done_ids: 'garbled', done_revision: EDITED }) })), /could not be read \(car:4242:done_ids is "garbled"\)/);
  const r = repoWith(HELD);
  try {
    assert.match(String(await held({ head: 'f'.repeat(40), sh: r.sh, rows: rowsOf(DECLARED) })), /^the car's tests at fffffff could not be searched \(.*\): nothing was released; run the queue again$/);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
  await assert.rejects(checkDoneIds({ car: CAR, train: 7, head: 'h', sh: never, rows: rowsOf({}), ingest: () => {}, env: ON, log: () => {} }), (e) => e.step === 'start' && /nothing was released/.test(e.message));
  const asked = [];
  assert.deepEqual(await journalRows(7, { queryImpl: async (...a) => (asked.push(a), []), token: () => assert.fail('no token') }), []);
  assert.deepEqual(asked, [[trainInputsSql([7]), { token: undefined, from: 'write' }]]);
  await assert.rejects(journalRows(7, { queryImpl: async () => /** @type {any} */ (null), token: () => 't' }), /the journal gave no rows/);
});

// protects: [1838-b90cdb] an item added to the issue after the last tick, with no row of its own, passing the queue unread
test("#1838 rows read before the issue's last edit hold the car, its list ingested or not; an unread last edit holds it too", async () => {
  const later = '2026-11-23T11:00:00Z';
  const asked = [];
  const held = (/** @type {Record<string, string>} */ own, read = () => `${later}\n`) => doneIdsRefusal({ car: CAR, train: 7, head: 'h', sh: noGit, rows: rowsOf(own), edited: (car) => (asked.push(car), read()), env: ON, log: () => assert.fail('nothing is said on a hold') });
  const stale = (/** @type {string} */ rows) => `#4242's Done-when list is not ingested since its last edit (${later}; the journal's rows are of ${rows}): the station's next tick reads it; nothing was released; run the queue again`;
  assert.equal(await held(DECLARED), stale(EDITED));
  assert.deepEqual(asked, [CAR], "the car's own issue read, its tests never searched");
  for (const own of [{ done_ids: 'none', done_revision: EDITED }, { done_revision: EDITED }, { done_ids: 'no section', done_revision: EDITED }, { done_ids: 'refused: an item with no ID: "x"', done_revision: EDITED }]) assert.equal(await held(own), stale(EDITED), JSON.stringify(own));
  assert.equal(await held({ done_ids: '1', 'done:4242-a3f9c2': 'test' }), stale('no revision'));
  assert.equal(await held(DECLARED, () => ''), `#4242's Done-when list is not ingested since its last edit (none read; the journal's rows are of ${EDITED}): the station's next tick reads it; nothing was released; run the queue again`);
  const offline = () => {
    throw new Error('gh: could not connect\nmore');
  };
  assert.equal(await held(DECLARED, offline), "#4242's last edit could not be read (gh: could not connect): nothing was released; run the queue again");
});

// protects: [1838-0606cc] a fixture string on a line whose comment opens with protects:, or a fixture line of a string over several lines, counted as a citation
test('#1838 only what follows a comment that opens with protects: is read loosely; a string before it, protects: inside one, or a line of a string that spans lines holds nothing', async () => {
  const id = (/** @type {string} */ key) => `[${CAR}-${key}]`;
  const tick = '`';
  const lines = [
    `const issue = '- ${id('a3f9c2')} the total'; // protects: ${id('b4e0d3')} the queue`,
    `const plain = 'protects: ${id('c0ffee')}';`,
    `const card = "// protects: ${id('e1e2e3')}";`,
    `test('${id('d00d1e')} opens the name', () => {}); // protects: the shape`,
    `const source = ${tick}`,
    `// protects: ${id('0a0b0c')}`,
    `${tick};`,
    `// a lone ${tick} in a comment opens no string, so the next line is still read`,
    `// protects: ${id('0d0e0f')}`,
  ];
  const python = ['SAMPLE = """', `# protects: ${id('1a2b3c')}`, '"""', `def test_x():  x = "it's"  # protects: ${id('f00f0a')}`];
  const files = { 'test/fixtures.test.mjs': `${lines.join('\n')}\n`, 'tests/check.py': `${python.join('\n')}\n` };
  const keys = ['a3f9c2', 'b4e0d3', 'c0ffee', 'e1e2e3', 'd00d1e', 'f00f0a', '0a0b0c', '0d0e0f', '1a2b3c'];
  const own = { done_ids: String(keys.length), done_revision: EDITED, ...Object.fromEntries(keys.map((k) => [`done:${CAR}-${k}`, 'test'])) };
  const { why } = await verdict(files, own);
  assert.equal(why, `#4242's Done-when IDs are not held: ${['a3f9c2', 'c0ffee', 'e1e2e3', '0a0b0c', '1a2b3c'].map((k) => `${id(k)} is marked test and no test cites it`).join('; ')}: cite each ID in the test that holds its item, or add "· no test: <reason>" to an item no test holds, then let a tick ingest the list`);
});

// protects: the lane's own check giving the queue's verdict, its exit, and the off switch with no journal
test('#1510 done-ids.mjs --car prints the same verdict and exits 1 on a refusal; recording off, 0 with no journal read', async () => {
  const r = repoWith(HELD);
  try {
    const out = [];
    assert.equal(await carVerdict({ car: CAR, train: 7, sh: r.sh, rows: rowsOf(DECLARED), edited, env: ON, out: (l) => out.push(l) }), 0);
    assert.deepEqual(out, ['== done-when IDs: 5 of 5 held (4 by tests, 1 no test)']);
    out.length = 0;
    assert.equal(await carVerdict({ car: CAR, train: 7, sh: r.sh, rows: rowsOf({ ...DECLARED, 'done:4242-abcdef': 'test' }), edited, env: ON, out: (l) => out.push(l) }), 1);
    assert.deepEqual(out, [`done-ids: #4242's Done-when IDs are not held: [4242-abcdef] is marked test and no test cites it: ${'cite each ID in the test that holds its item, or add "· no test: <reason>" to an item no test holds, then let a tick ingest the list'}`]);

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'done-ids-1510-'));
    const run = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ env) => spawnSync(process.execPath, [path.join(systemRoot(), 'train/done-ids.mjs'), ...args], { cwd: r.dir, encoding: 'utf8', env: { ...process.env, HOME: home, RT_GCP_PROJECT: 'none', ...env } });
    try {
      const off = run(['--car', String(CAR), '--train', '7'], { RT_QUALITY_OFF: '1' });
      assert.deepEqual([off.status, off.stdout], [0, '== the Done-when IDs check is off: RT_QUALITY_OFF=1 writes no row, so none is read (#1510)\n']);
      const unread = run(['--car', String(CAR), '--train', '7'], ON);
      assert.equal(unread.status, 1, unread.stderr);
      assert.match(unread.stdout, /^done-ids: the car's Done-when IDs could not be read \(.*\): nothing was released; run the queue again\n$/);
      for (const args of [['--car', 'x', '--train', '7'], ['--car', '1'], ['--train', '7'], ['--car', '1', '--train', '7', '--new', '1']]) assert.equal(run(args, {}).status, 2, args.join(' '));
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

// protects: the lane's rule and the queue's hold unsaid where a lane and a reader look
test('#1510 the lane brief, the train rules and the lanes page say it', () => {
  const read = (/** @type {string} */ f) => fs.readFileSync(path.join(systemRoot(), f), 'utf8').replace(/\s+/g, ' ');
  assert.match(read('prompts/lane/brief.txt'), /cite each ID of the car's Done-when list in the test that holds its item.* node \{\{rt\}\}train\/done-ids\.mjs --car \{\{car\}\} --train <the train's issue>/);
  assert.match(read('instructions/trains.md'), /A car's Done-when IDs are held by its tests\*\* \(#1510\).*train\/done-ids\.mjs --car <car> --train <train>.*The release queue holds/);
  assert.match(read('docs/designs/train-lanes.md'), /\| the Done-when IDs check \| `rational-trains\/train\/queue-done-ids\.mjs` \(`doneIdsRefusal`, `checkDoneIds`/);
});
