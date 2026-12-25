import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { REPO } from '../../lib/test-names.mjs';
import { setState, tick } from '../../train/signal.mjs';
import { restTrains } from '../../ci/test/fixtures/rest-trains.mjs';

process.env.RT_BOARD_NUMBER = 'none';

const TRAIN = 92616;
const body = (state) => [
  '**Short name:** Window', '**Version:** 0.5.1', `**State:** ${state}`,
  '', "## Before the start: the owner's go", '', '- [x] **Lanes: 1.**',
].join('\n');

function fixture(t, state = 'draft') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-ready-window-2616-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const issue = {
    number: TRAIN, title: 'Autopilot train: Window 0.5.1', state: 'OPEN',
    body: body(state), repository: { nameWithOwner: REPO },
    subIssues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
  };
  let row = {
    train_issue: String(TRAIN), state: 'draft', state_at: '2026-12-21T23:22:00Z',
    kind: 'standard', short_name: 'Window', version: '0.5.1',
  };
  let pending;
  let finish;
  let entered;
  const writing = new Promise((resolve) => { entered = resolve; });
  const posted = [];
  const seen = { index: [], bodies: [] };
  const release = () => {
    if (!pending) return;
    row = { ...row, state: pending.state };
    pending = null;
    finish({ ok: true });
  };
  t.after(release);
  const write = ({ trains }) => new Promise((resolve) => {
    assert.equal(trains.length, 1);
    pending = trains[0];
    finish = resolve;
    entered();
  });
  let releaseOnRetry = false;
  const read = (sql) => {
    if (sql.includes('.trains_latest`')) {
      if (releaseOnRetry && seen.index.length) release();
      seen.index.push(row.state);
      return [{ ...row }];
    }
    if (sql.includes('.car_events_latest`')) return [];
    throw new Error(`unexpected SQL: ${sql}`);
  };
  const gh = (args, input) => {
    if (args[0] === 'issue' && args[1] === 'edit') {
      issue.body = input;
      return '';
    }
    if (args[0] === 'issue' && args[1] === 'comment') {
      posted.push(input);
      return 'https://github.test/comment';
    }
    if (args[0] === 'api' && args[1] === 'user') return 'test-author';
    if (args[0] === 'api' && args.some((a) => a.includes('/comments?'))) return '';
    const q = args.find((a) => a.startsWith('query=')) ?? '';
    if (q.includes(`issue(number: ${TRAIN})`) && q.includes('subIssues')) {
      return JSON.stringify({ data: { repository: { issue } } });
    }
    if (args[1] === `repos/${REPO}/issues/${TRAIN}`) seen.bodies.push(issue.body);
    const answer = restTrains({ open: [issue], issues: [issue] })(args);
    if (answer != null) return answer;
    throw new Error(`unexpected gh: ${args.join(' ')}`);
  };
  return {
    gh, read, write, writing, posted, seen, release,
    retryReleasesWrite: () => { releaseOnRetry = true; },
    tick: () => tick({
      post: true, gh, read, dir, now: new Date('2026-12-21T23:22:45Z'),
      gate: () => ({ go: true, text: 'GO' }), account: () => null,
      ledger: () => ({ ok: true, off: true }), notify: () => true,
      conductor: () => ({ alive: false }), owners: null,
    }),
  };
}

// protects: a tick posting condition J during a held State-line-to-journal write (integration)
test('[2616-9e497a] a tick in the ready write window re-reads both sources before posting a light', { timeout: 60_000 }, async (t) => {
  const w = fixture(t);
  const move = setState(TRAIN, 'ready', { gh: w.gh, read: w.read, write: w.write });
  await w.writing;
  w.retryReleasesWrite();
  const result = await w.tick();
  await result.journal;
  assert.equal(w.seen.index[0], 'draft', 'the first index read precedes the held journal write');
  assert.match(w.seen.bodies[0], /\*\*State:\*\* ready/, 'the State line has already moved');
  assert.deepEqual(result.conditions.filter((c) => c.id === 'J' && !c.ok), [], result.line);
  assert.equal(result.outcome, 'green', result.line);
  assert.ok(w.seen.index.length >= 2, 'the journal index was read again');
  assert.ok(w.seen.bodies.length >= 2, 'the train body was read again');
  assert.equal((await move.journal).ok, true);
  assert.equal(w.posted.length, 1, 'a signal comment was actually posted');
  assert.match(w.posted[0], /🟢/);
  assert.doesNotMatch(w.posted.join('\n'), /🔴|the body and the journal's row disagree/);
});

test('[2616-cd1630] a lasting disagreement still posts condition J with its existing explanation', { timeout: 60_000 }, async (t) => {
  const w = fixture(t, 'ready');
  const result = await w.tick();
  await result.journal;
  const expected = `#${TRAIN} (Window 0.5.1): its State line says ready, the journal draft: the body and the journal's row disagree, so the train behind it may not be the one the journal knows; \`signal.mjs --set-state <N> <state>\` records the line (\`--force\` to move the journal back)`;
  assert.equal(result.outcome, 'red');
  assert.deepEqual(result.conditions.filter((c) => !c.ok).map((c) => [c.id, c.text]), [['J', expected]]);
  assert.equal(w.posted.length, 1);
  assert.ok(w.posted[0].includes(expected));
});
