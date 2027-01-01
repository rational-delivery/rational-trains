import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { KNOWN_TITLES, knownIssuesOf, knownIssuesTrain } from '../../lib/issue-refs.mjs';
import { closeCarried } from '../../quality/prod-verify.mjs';
import * as ambulance from '../../train/ambulance.mjs';
import { issueTitle, newIssueBody } from '../known-issue.mjs';

const TITLES = [
  issueTitle(1425),
  'Known issues from train #1425',
  'Train #1425 known issues (P3): minor findings collected during the train',
  'Mobile sweep for train #1425 (iPhone 15, Galaxy Z Fold 7): P3 findings',
  'Shrink candidates for train #1425 (P3)',
];
const SYSTEM_LIST = 'Known issues reported from example-owner/example-app';
const ORDINARY = { title: 'The queue loses a merge race', body: 'Seen beside `<!-- known-issues train=1425 -->`, in prose.' };

/** Car #1460 of train #1600 carries every one of `issues`. @param {{ title: string, body: string, state?: string }[]} issues */
function release(issues, post = true) {
  const numbers = issues.map((_, i) => 2001 + i);
  const plan = `| 1 | #1460: a car (with ${numbers.map((n) => `#${n}`).join(', ')}) | — | \`a\` | high | ✅ |`;
  const asked = [];
  const lines = [];
  const gh = (args) => {
    asked.push(args);
    return { state: 'OPEN', ...issues[numbers.indexOf(Number(args[2]))] };
  };
  const closeImpl = (args) => assert.deepEqual(args.slice(0, 2), ['issue', 'close']);
  const closed = closeCarried({ train: 1600, pr: 1700, cars: [1460], skip: new Set(), post, gh, readTrainImpl: () => ({ body: plan }), closeImpl, log: (l) => lines.push(l) });
  return { closed, lines, asked };
}

// protects: a known-issues list, known by its marker or by each title alone, taken for an ordinary issue (unit)
test('[2333-f5675a] knownIssuesOf reads the marker, then each title, and is null for any other issue', () => {
  assert.equal(knownIssuesOf(newIssueBody(707), 'Renamed by hand'), 707);
  assert.equal(knownIssuesOf('An intro\r\n<!-- known-issues train=708 -->\r\nItems', issueTitle(1)), 708, 'on its own line, the marker wins');
  for (const title of TITLES) assert.equal(knownIssuesOf('## Items', title), 1425, title);
  for (const [body, title] of [[ORDINARY.body, ORDINARY.title], ['', SYSTEM_LIST], ['', 'Known issues from train #1425 stop the queue'], [null, undefined]]) assert.equal(knownIssuesOf(body, title), null, String(title));
});

// protects: an importer of the Ambulance's own reader left with another copy of the titles (unit)
test('the Ambulance hands on the one reader of the titles', () => {
  assert.equal(ambulance.KNOWN_TITLES, KNOWN_TITLES);
  assert.equal(ambulance.knownIssuesTrain, knownIssuesTrain);
});

// protects: #1457: a release closing a list whose lines are all open, because one car touched it (unit)
test('[2333-7d8f19] closeCarried leaves a known-issues list open, by marker or by title alone, and closes the plain issue of the same row', () => {
  const byTitle = TITLES.map((title) => ({ title, body: '- [ ] a line still open' }));
  const { closed, lines, asked } = release([{ title: 'Renamed by hand', body: newIssueBody(1425) }, ...byTitle, ORDINARY]);
  const plain = 2001 + byTitle.length + 1;
  assert.deepEqual(closed, [plain]);
  assert.deepEqual(lines, [
    ...Array.from({ length: byTitle.length + 1 }, (_, i) => `== #${2001 + i} left open: a known-issues list (train #1425) closes when its lines are decided, never as carried by car #1460`),
    `== closed #${plain}: carried by car #1460, whose train #1600 is released`,
  ]);
  assert.deepEqual(asked.map((a) => a.at(-1)), asked.map(() => 'state,body,title,url'), 'one read an issue');
  assert.equal(asked.length, byTitle.length + 2);
});

// protects: the system's own list, which names no train, closed as an ordinary issue; a dry run that says it would close one (unit)
test("the system's own list stays open too, in a dry run as in a release; a closed list is passed over in silence", () => {
  const list = { title: SYSTEM_LIST, body: '## Items' };
  const said = '== #2001 left open: a known-issues list closes when its lines are decided, never as carried by car #1460';
  for (const post of [true, false]) {
    const { closed, lines } = release([list, { ...list, state: 'CLOSED' }], post);
    assert.deepEqual([closed, lines], [[], [said]]);
  }
});
