// Imported first: the made-up names, before the code it tests.
// A file of its own (#2916): the two filing tools on the fakes together, which no one module's test holds.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fileItems, issueAsList, issueTitle } from '../../cloud-reviewer/known-issue.mjs';
import { fakeTracker } from '../../lib/code-host/fake.mjs';
import { productRepo, webOf } from '../../lib/code-host/hosts.mjs';
import { listed, placesIn } from '../../lib/code-host/outside.mjs';
import { productLabel } from '../../lib/product.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { filingTracker } from '../../quality/host.mjs';
import { apply, collect, MARK, parseList } from '../../train/ambulance.mjs';

// No board: a board is an extra of one host.
process.env.RT_BOARD_NUMBER = 'none';

const NOW = new Date('2026-12-31T09:00:00.000Z');
const [LAST, RIDDEN, TRAIN, LIST, DRY, RED, KEPT, OFF, CAR] = [900, 910, 960, 901, 902, 950, 951, 952, 953];
const COPY = ['rational-trains/train/gate.sh', 'apps/web/src/a.jsx', 'rational-trains.copy'];
const noGh = (args) => assert.fail(`gh was asked ${args.join(' ')}`);
const at = webOf(productRepo()).issue;
const issue = (number, title, body, more = {}) => ({ number, title, body, url: at(number), state: 'OPEN', ...more });
const said = (n, id, body) => ({ id, author: 'owner', standing: 'owner', body, url: `${at(n)}#${id}`, createdAt: '2026-12-30T09:00:00Z', edited: false });
const retro = (carried) => `## Retrospective: train #${RIDDEN} (Night, 0.5.2.0)\n\n### Carry over\n- ${carried}\n`;
const trainBody = (kind, version, state) => `**Kind:** ${kind}\n**Version:** ${version}\n**State:** ${state}\n`;
const blocker = (n, title) => issue(n, title, 'It stops the line.', { labels: ['blocks-trains', 'P1'] });

/** An Ambulance to decide, the one before it, and what each source left open. */
const ISSUES = [
  issue(TRAIN, 'Autopilot train: Ambulance 0.5.3', trainBody('ambulance', '0.5.3', 'draft'), { milestone: 'Phase 5' }),
  issue(LAST, 'Autopilot train: Ambulance 0.5.1', trainBody('ambulance', '0.5.1', 'closed'), { state: 'CLOSED', comments: [said(LAST, 'note-1', `${MARK}\n[cnote-2]: ${at(RIDDEN)}#note-2`)] }),
  issue(RIDDEN, 'Autopilot train: Night 0.5.2', trainBody('standard', '0.5.2', 'closed'), { state: 'CLOSED', comments: [said(RIDDEN, 'note-2', retro('collected by the last one')), said(RIDDEN, 'note-3', retro('a flag left behind'))] }),
  issue(LIST, issueTitle(RIDDEN), '- [ ] the cap rounds down\n- [ ] left for later\n', { comments: [said(LIST, 'note-4', '- [ ] `rational-trains/train/gate.sh` reads twice\n- [ ] `rational-trains/train/gate.sh` leaks')] }),
  issue(DRY, issueTitle(LAST), '- [ ] not worth a car\n'),
  ...[[RED, 'red'], [KEPT, 'kept'], [OFF, 'off'], [CAR, 'its own car']].map(([n, title]) => blocker(n, title)),
];
const row = (n, kind, version, state) => ({ train_issue: String(n), kind, version, state, state_at: NOW.toISOString(), short_name: null });
const JOURNAL = [row(TRAIN, 'ambulance', '0.5.3', 'draft'), row(LAST, 'ambulance', '0.5.1', 'closed'), row(RIDDEN, 'standard', '0.5.2', 'closed')];
const read = (sql) => (sql.includes('.trains_latest`') ? JOURNAL : []);

/** The Ambulance's two trackers, its list collected and ticked as the owner does: `ticks` by a text of the item. */
function decided(ticks) {
  const [tracker, systemTracker] = [fakeTracker({ issues: ISSUES }), fakeTracker()];
  const on = { gh: noGh, tracker, read, now: NOW };
  assert.deepEqual(collect(TRAIN, { ...on, post: true }).written, ['part 1 posted']);
  const { world } = tracker;
  const of = (n) => world.issues.find((i) => i.number === n);
  const list = () => of(TRAIN).comments.find((c) => c.body.startsWith(MARK));
  for (const [text, box, words] of ticks) {
    const from = list().body.indexOf(`  - [ ] ${box}`, list().body.indexOf(text));
    assert.ok(list().body.includes(text) && from > 0, text);
    list().body = `${list().body.slice(0, from)}  - [x] ${box}: ${words}${list().body.slice(list().body.indexOf('\n', from))}`;
  }
  const run = (o = {}) => apply(TRAIN, { ...on, systemTracker, pace: 0, sleep: () => {}, files: COPY, systemRepo: 'example-owner/rt-system', ...o });
  return { tracker, systemTracker, of, list, run };
}
const KEEP = [RED, KEPT, OFF, CAR].map((n) => [`\`B${n}\``, 'keep red', 'waits']);

// protects: an Ambulance on a tracker with no gh losing an item, a mark or a link, or doing one twice (integration)
test('[2916-e50ed3] an Ambulance is collected, applied and closed on the fake tracker, each item once', () => {
  const { tracker, systemTracker, of, list, run } = decided([
    [`\`B${RED}\``, 'backlog', ''],
    [`\`B${KEPT}\``, 'keep red', 'Monday'],
    [`\`B${OFF}\``, 'drop', 'gone'],
    [`\`B${CAR}\``, 'fix', ''],
    ['the cap rounds down', 'fix', 'Money'],
    ['a flag left behind', 'fix', 'money'],
    ['reads twice', 'backlog', ''],
    ['not worth a car', 'drop', 'moot'],
  ]);
  assert.doesNotMatch(list().body, /collected by the last one/, "what the last Ambulance's list links is left out");
  const r = run();
  assert.deepEqual([r.refused, r.failed, r.closed], [[], [], [DRY]]);

  const made = of(CAR + 8);
  assert.deepEqual([made.title, made.labels, made.milestone], ['Money (Ambulance #960)', ['P3', productLabel()], 'Phase 5']);
  assert.ok(/the cap rounds down\n- `R910-\w+` · \[retrospective\]\((\S+)\): a flag left behind/.exec(made.body)?.[1] === `${at(RIDDEN)}#note-3`, made.body);
  assert.deepEqual(tracker.world.cars[TRAIN], [CAR, made.number]);
  const [away, ...none] = systemTracker.world.issues;
  assert.deepEqual([none.length, away.labels, away.milestone], [0, ['P3', 'rational-trains'], null]);
  assert.match(away.body, new RegExp(`Ambulance train ${REPO}#${TRAIN} `));

  assert.deepEqual([of(RED).labels, of(OFF).state, of(OFF).labels.length], [['P3'], 'CLOSED', 2]);
  assert.match(of(KEPT).comments[0].body, /^Kept red by the owner .*: Monday$/);
  assert.equal(of(LIST).body, `- [x] the cap rounds down → car #${made.number} (Ambulance #960)\n- [ ] left for later\n`);
  assert.match(of(LIST).comments[0].body, /^- \[x\] .* → backlog example-owner\/rt-system#1 \(Ambulance #960\)\n- \[ \] .* leaks$/);
  assert.deepEqual([of(DRY).state, of(LIST).state], ['CLOSED', 'OPEN']);

  const before = structuredClone([tracker.world, systemTracker.world]);
  assert.deepEqual(run().failed, []);
  assert.deepEqual([tracker.world.issues.map((i) => [i.number, i.state, i.comments?.length]), systemTracker.world.issues.length], [before[0].issues.map((i) => [i.number, i.state, i.comments?.length]), 1]);
});

/** `tracker` whose first `op` lands and has its answer lost. */
function losing(tracker, op) {
  let lost = false;
  const once = (...args) => {
    const r = tracker[op](...args);
    if (lost) return r;
    lost = true;
    return { ok: false, op, reason: 'timed out', timedOut: true, indeterminate: true, cause: new Error('timed out') };
  };
  return { ...tracker, [op]: once };
}

// protects: a second car or backlog issue made because the answer to the first was lost (integration)
test('[2916-e50ed3] an issue whose answer was lost is found by the next run, here and in the system, never made again', () => {
  const { tracker, systemTracker, of, run } = decided([...KEEP, ['the cap rounds down', 'fix', ''], ['reads twice', 'backlog', '']]);
  const first = run({ tracker: losing(tracker, 'createIssue'), systemTracker: losing(systemTracker, 'createIssue') });
  assert.deepEqual(first.failed.map((f) => /: timed out$/.test(f)), [true, true]);
  assert.match(of(LIST).body, /^- \[ \] the cap/, 'a line stays open until the list says where it went');
  assert.deepEqual(run().failed, []);
  assert.deepEqual([tracker, systemTracker].map((t) => t.calls.filter(([op]) => op === 'createIssue').length), [1, 1]);
  const { number } = tracker.world.issues.at(-1);
  assert.deepEqual([tracker.world.cars[TRAIN], [...parseList(of(TRAIN).comments[0].body).values()].filter((e) => /^car|^backlog/.test(e.applied ?? '')).map((e) => e.applied)], [[number], [`car #${number}`, 'backlog example-owner/rt-system#1']]);
});

// protects: a second backlog issue in the system, made after the read of what is there failed (integration)
test('while the system cannot be read nothing is filed there, a second item included', () => {
  const { systemTracker, run } = decided([...KEEP, ['reads twice', 'backlog', ''], ['leaks', 'backlog', '']]);
  systemTracker.world.fail = { issues: 'error' };
  assert.deepEqual([run().failed.length, systemTracker.world.issues], [2, []]);
});

const known = (id, where) => ({ id, model: 'Sonnet', kind: 'known', severity: 'P3', title: `${id} is silent`, where, verdict: 'real', note: 'read there' });

// protects: a known issue lost, filed twice or on the wrong side on a tracker with no gh, a lost answer included (unit)
test('[2916-e50ed3] a known issue is filed on the fake tracker, once, on its own side', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'port-ambulance-2916-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [tracker, systemTracker] = [fakeTracker({ issues: ISSUES.slice(0, 1) }), fakeTracker()];
  const rounds = [{ head: 'a'.repeat(40), sonnet: { ran: true, gate: 'PASS' }, findings: [], known: [known('SK1', 'apps/web/src/a.jsx:3'), known('SK2', 'apps/web/src/a.jsx:9'), known('SK3', COPY[0])] }];
  const file = (ids, o = {}) => fileItems({ train: TRAIN, pr: 7, ids, rounds, dir, files: COPY, systemRepo: 'example-owner/rt-system', gh: noGh, tracker, systemTracker, ...o });

  assert.throws(() => file(['SK1'], { tracker: losing(tracker, 'createIssue') }), /timed out/);
  const again = file(['SK1', 'SK3']);
  assert.deepEqual([again.issue, again.created, again.added, again.system.issue, again.system.created], [TRAIN + 1, undefined, [], 1, true]);
  assert.deepEqual([file(['SK2', 'SK3']).added.length, file(['SK2']).added.length], [1, 0]);
  const list = tracker.world.issues.at(-1);
  assert.deepEqual([tracker.world.issues.length, list.title, list.labels, list.milestone], [2, issueTitle(TRAIN), ['P3', productLabel()], 'Phase 5']);
  assert.deepEqual(list.body.match(/Sonnet SK\d/g), ['Sonnet SK1', 'Sonnet SK2']);
  assert.deepEqual([systemTracker.world.issues.map((i) => i.title), systemTracker.world.issues[0].body.match(/SK\d at/g)], [[`Known issues reported from ${REPO}`], ['SK3 at']]);
});

// protects: a filing cut short by a rate limit it used to wait out, or one of the system's sent to the product (unit)
test('a filing waits out a rate limit as before, and a number that is no issue is said', () => {
  const calls = [];
  const gh = (args, input, opts) => (calls.push([args[3], opts.waits]), 'https://tracker.example/issues/5\n');
  for (const repo of [null, 'o/system']) assert.equal(filingTracker(gh, repo).createIssue({ title: 'T', body: '' }).value.number, 5);
  assert.deepEqual(calls, [[REPO, undefined], ['o/system', undefined]]);
  assert.throws(() => issueAsList(9, () => ({ state: 'OPEN', body: '', title: '', url: 'https://tracker.example/o/r/pull/9' })), /no issue #9/);
});

test("[2916-fb6dde] none of this car's files reaches the host past the ports, and its list is gone", () => {
  const files = ['train/ambulance.mjs', 'cloud-reviewer/known-issue.mjs'].map((rel) => ({ rel, file: path.join(systemRoot(), rel) }));
  assert.deepEqual(placesIn(files, (file) => fs.readFileSync(file, 'utf8')).map((p) => `${p.file}:${p.at} ${p.text}`), []);
  assert.deepEqual(listed().filter((e) => e.list === 'ambulance.txt'), []);
});
