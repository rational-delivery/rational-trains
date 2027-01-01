import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeApprovals, fakeCi, fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { githubTracker } from '../../lib/code-host/github/issues.mjs';
import { githubHost } from '../../lib/code-host/github/pr.mjs';
import { compared, entriesOf, listed, main, placesIn } from '../../lib/code-host/outside.mjs';
import { CI_OPS, completed, OPS, TRACKER_OPS, WRITES } from '../../lib/code-host/port.mjs';

const kindsIn = (rel, text) => placesIn([{ file: rel, rel }], () => text).map((p) => `${p.at} ${p.kind}`);

const PLACES = [
  ['train/a.mjs', "execFileSync('gh', args);", '1 command'],
  ['train/a.mjs', "json(gh, ['issue', 'list', '--repo', repo]);", '1 command'],
  ['train/a.mjs', "ghText(\n  ['api', `repos/${repo}`]);", '2 command'],
  ['train/a.mjs', "gh('pr', verb, String(pr));", '1 command'],
  ['train/a.mjs', 'say(`run gh pr view ${pr}`);', '1 command'],
  ['train/a.sh', 'gh "$@"', '1 command'],
  ['bin/a', '#!/bin/sh\ncommand -v gh >/dev/null', '2 command'],
  ['skills/a/SKILL.md', 'Run `gh issue view 7`.', '1 command'],
  ['train/a.mjs', "import { ghText } from '../lib/code-host/github/gh/run.mjs';", '1 import'],
  ['train/a.mjs', "const { githubHost } = await import('../lib/code-host/github/pr.mjs');", '1 import'],
  ['lib/code-host/hosts.mjs', "import { githubHost } from './github/pr.mjs';", '1 import'],
  ['train/a.mjs', "/** @typedef {import('../lib/code-host/github/ci.mjs').Seen} Seen */", '1 import'],
  ['cloud-reviewer/Dockerfile', 'COPY lib/code-host/github/gh/run.mjs /opt/', '1 import'],
  ['train/ops/index.html', '<a href="https://github.com/${REPO}/pull/1">', '1 address'],
  ['quality/views/v_a.sql', "SELECT CONCAT('https://github.com/', repo) AS url", '1 address'],
  ['lib/a.mjs', 'const REMOTE = /^git@github\\.com:/;', '1 address'],
  ['train/a.sh', 'curl https://raw.githubusercontent.com/$repo/main/VERSION', '1 address'],
  ['ci/a.json', '{ "clone": "git@gitlab.com:owner/name.git" }', '1 address'],
];

const WRAPPERS = [
  'const gh = (args) => ghText(args);',
  'const gh = (args, input) => ghRetry(args, input);',
  'const gh = (...args) => ghText(args);',
  'const live = { sh: (cmd, args) => (cmd === tool ? ghText(args) : exec(cmd, args)) };',
  'function read(files, gh = (/** @type {string[]} */ args) => ghText(args)) {',
  'const textOf = (gh) => (args) => {\n  const r = gh(args);\n  return r.stdout;\n};',
  'function orNull(cmd, run, args, input) {\n  try {\n    return ghVia(cmd, run)(args, input);\n  } catch {}\n}',
];

const NO_PLACES = [
  ['train/a.mjs', '// gh pr view reads https://github.com/, as github/gh/run.mjs does'],
  ['quality/schema/a.json', '{ "description": "asked of gh pr view at github.com" }'],
  ['quality/a.mjs', "const COLUMNS = ['pr', 'head']; const KEYS = [['api', 'API price (USD)']];"],
  ['train/a.mjs', "const PROGRAMS = ['git', 'gh', 'node']; ghosts('api');"],
  ['README.md', 'You need `gh`, signed in.'],
  ['train/a.mjs', 'const gh = (args, input, opts) => ghText(args, input, opts); const run = (args, opts) => ghRun(args, opts);'],
  ['train/a.mjs', 'const gh = (args) => ghText(args, undefined, { timeout: 30_000 });'],
  ['train/a.mjs', '// once (args) => ghText(args)'],
  ['lib/code-host/github/a.mjs', "import { ghText } from './gh/run.mjs';\nghText(['api', 'https://api.github.com']);"],
];

test('[2905-78a086] the scan finds a gh command, an import of the adapter, a host address and a wrapper that drops its options', () => {
  for (const [file, text, found] of PLACES) assert.deepEqual(kindsIn(file, text), [found], `${file}: ${text}`);
  for (const text of WRAPPERS) assert.ok(kindsIn('train/a.mjs', text).includes('1 wrapper'), text);
  for (const [file, text] of NO_PLACES) assert.deepEqual(kindsIn(file, text), [], `${file}: ${text}`);
});

test("[2905-78a086] today's code passes with today's list, and what stays on purpose says why", () => {
  const said = [];
  assert.equal(main([], { say: (line) => said.push(line) }), 0, said.join('\n'));
  const groups = fs.readFileSync(new URL('../../lib/code-host/outside/on-purpose.txt', import.meta.url), 'utf8').trim().split('\n\n').slice(1);
  assert.ok(groups.length > 0);
  for (const group of groups) assert.match(group, /^# \S.{20,}\n[^#]/, 'a group opens with its reason');
});

/** The places of one script, and a folder with the lists given. */
function tree(t, text, lists) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-2905-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, body] of Object.entries(lists)) fs.writeFileSync(path.join(dir, name), body);
  const said = [];
  const run = (...argv) => ({ code: main(argv, { places: placesIn([{ file: 'train/a.mjs', rel: 'train/a.mjs' }], () => text), dir, say: (line) => said.push(line) }), said: said.splice(0) });
  return { dir, run, read: (name) => fs.readFileSync(path.join(dir, name), 'utf8') };
}
const keyOf = (text) => placesIn([{ file: 'train/a.mjs', rel: 'train/a.mjs' }], () => text)[0].key;
const VIEW = "gh(['pr', 'view', '7']);";
const LIST = "gh(['pr', 'list', '--json', 'number']);";
const entry = (text, times = '') => `train/a.mjs command ${keyOf(text)}${times}`;

test('[2905-6522f8] a place no list holds fails, and so does a listed one that is gone', (t) => {
  const kept = tree(t, `${VIEW}\n${LIST}`, { 'one.txt': `# #1\n${entry(VIEW)}\n`, 'two.txt': `${entry(LIST)}\n` }).run();
  assert.deepEqual(kept, { code: 0, said: ['outside: 2 places outside the ports, 0 problems'] });
  const added = tree(t, `${VIEW}\n${LIST}`, { 'one.txt': `${entry(VIEW)}\n` }).run();
  assert.equal(added.code, 1);
  assert.match(added.said[0], /^train\/a\.mjs:2: a place outside the ports \(command\) that no list holds: /);
  const twice = tree(t, `${VIEW}\n${VIEW}`, { 'one.txt': `${entry(VIEW)}\n` }).run();
  assert.match(twice.said[0], /^train\/a\.mjs:2: /, 'a second line like a listed one is a new place');
  const gone = tree(t, VIEW, { 'one.txt': `${entry(VIEW, ' 2')}\n${entry(LIST)}\n` }).run();
  assert.deepEqual([gone.code, gone.said.slice(0, 2).map((l) => l.split(': take')[0])], [1, [`lib/code-host/outside/one.txt: 1 listed place gone: ${entry(VIEW)}`, `lib/code-host/outside/one.txt: 1 listed place gone: ${entry(LIST)}`]]);
  assert.equal(tree(t, VIEW.replace('7', '8'), { 'one.txt': `${entry(VIEW)}\n` }).run().said.length, 3, 'a line that changed is one new place and one gone');
});

test('[2905-6522f8] a whole folder or kind is held by its star, and gone with its last place', () => {
  const places = placesIn([{ file: 'move/a.mjs', rel: 'move/a.mjs' }], () => `${VIEW}\n// a comment\nconst url = 'https://github.com/';`);
  const against = (text) => { const { strays, gone } = compared(places, entriesOf(text, 'x.txt')); return [strays.map((p) => p.kind), gone.length]; };
  assert.deepEqual(against('move/ * *'), [[], 0]);
  assert.deepEqual(against('move/a.mjs address *'), [['command'], 0]);
  assert.deepEqual(against('move/ * *\ntrain/ * *'), [[], 1]);
});

test('[2905-6522f8] --write takes out what is gone and never adds; a line it cannot read is refused', (t) => {
  const s = tree(t, `${VIEW}\n${LIST}`, { 'one.txt': `# #1: the queue.\n${entry(VIEW, ' 3')}\ntrain/b.mjs * *\n`, 'two.txt': '# #2\ntrain/c.mjs * *\n' });
  const { code, said } = s.run('--write', '--list');
  assert.deepEqual([code, said.filter((l) => /no list holds/.test(l)).length, said.filter((l) => l.includes('\t')).length], [1, 1, 2], 'the new place still fails');
  assert.equal(s.read('one.txt'), `# #1: the queue.\n${entry(VIEW)}\n`);
  assert.deepEqual(fs.readdirSync(s.dir), ['one.txt'], 'a list with no place left goes');
  for (const bad of ['train/a.mjs', 'train/a.mjs import', 'train/a.mjs call *', 'train/a.mjs import xyz', 'train/a.mjs import * 0', 'train/a.mjs import * 1 why']) assert.throws(() => entriesOf(`# fine\n\n${bad}`, 'one.txt'), /^Error: one\.txt:3: not "/, bad);
  assert.ok(listed().every((e) => e.file && e.list.endsWith('.txt')));
});

const SHA = 'a'.repeat(40);
const LINK = 'https://tracker.example/issues/1#comment-1';
const BODY = 'the train';

const hostWorld = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'port-2905-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'notes');
  return {
    dir,
    world: {
      prs: [
        { number: 7, head: SHA, state: 'OPEN', title: 'Seven', branch: 'feat/70-seven', base: 'main', draft: true, files: [{ path: 'b.mjs', previous: 'a.mjs' }, { path: 'c.mjs', change: 'added', additions: 3 }] },
        { number: 8, head: SHA, state: 'MERGED', title: 'Eight', branch: 'by-hand', base: 'main', closes: [80] },
      ],
      checks: { [SHA]: [{ name: 'test', state: 'pending', conclusion: 'queued', labels: ['big'], job: 1 }] },
      runners: { complete: true, list: [] },
      annotations: { test: [{ level: 'failure', title: 'red', message: 'why' }] },
      trees: { main: { 'lib/a.mjs': 'a', 'lib/deep/b.mjs': 'b', VERSION: '1' } },
      releases: [{ tag: 'v1', draft: true, assets: { 'a.txt': 'A', 'b.txt': 'B' } }],
      tags: ['v1', 'v2', 'x1'],
      ahead: { 'main...feat': 2 },
    },
  };
};
const hostCalls = (dir) => ({
  field: [7, 'title'], view: [7], files: [7], releases: ['owner/name'], pr: [7, ['title']], prs: [{ state: 'all' }, ['number']], prsOf: [[7, 9], ['number']],
  carOf: [7], carPr: [7], carPrs: ['main'], pathsOf: [[7]], prsSaying: ['said', 5], changes: [7], commits: [7], comments: [7], commit: [SHA], commitChanges: [SHA], ahead: ['main', 'feat'], fileAt: ['VERSION', 'main'], namesAt: ['lib', 'main'], pushes: ['main'], statuses: [SHA],
  tags: ['v'], release: ['v1'], download: ['v1', dir], setTitle: [7, 'New'], merge: [7, SHA], setBase: [7, 'next'], endDraft: [7], openPr: [{ title: 'Nine', body: '', branch: 'feat/90-nine', base: 'main' }],
  comment: [7, 'said'], editComment: ['comment-1', 'edited'], setStatus: [SHA, { context: 'size', state: 'success', description: '' }], createRelease: [{ tag: 'v2', title: '2', notes: '', latest: true, files: [path.join(dir, 'notes.txt')] }], editRelease: ['v1', { draft: false }],
});
const CHECK = { name: 'test', sha: SHA, state: 'failed', conclusion: 'failure', url: '' };
const ciCalls = { checks: [SHA], appRuns: [SHA], registration: [7, SHA], annotations: [CHECK] };
const trackerWorld = () => ({
  issues: [
    { number: 1, url: 'https://tracker.example/issues/1', title: 'A train', state: 'OPEN', body: BODY, labels: ['train'] },
    { number: 2, url: 'https://tracker.example/issues/2', title: 'A car', state: 'OPEN', body: 'the car' },
    { number: 3, url: 'https://tracker.example/issues/3', title: 'Another train', state: 'CLOSED', body: 'marked', author: 'someone' },
  ],
  cars: { 3: [2] },
  categories: ['Reports'],
  approvals: { [LINK]: { author: 'owner', repoOwner: true, text: 'yes' } },
  advisories: [],
});
const trackerCalls = {
  openIssueWith: ['train'], issue: [1, ['title']], issues: [{ state: 'open' }, ['number']], issuesOf: [[1, 9], ['number']], carsOf: [1, ['number']], withCars: [1, ['title'], ['number']], trainOf: [2], carIssue: [2], comments: [1], approval: [LINK], revisions: [1], bodiesAt: [[1], '2026-06-01T00:00:00Z'], identity: ['@Owner'],
  createIssue: [{ title: 'New', body: '', labels: ['a'], milestone: 'Phase 1' }], editIssue: [1, { title: 'Renamed' }], closeIssue: [1, 'completed', 'done'], pinIssue: [1], comment: [1, 'said'], editComment: ['comment-1', 'edited'], deleteComment: ['comment-1'], createLabel: [{ name: 'a', color: 'fff', description: '' }], link: [1, 2],
  createDiscussion: [{ title: 'D', body: 'd', category: 'Reports' }], discussion: [1], discussionComments: [1], editDiscussion: [1, 'e'], commentDiscussion: [1, 'said'],
};
/** What an operation needs to be there first. */
const BEFORE = { editComment: 'comment', deleteComment: 'comment', discussionComments: 'createDiscussion', editDiscussion: 'createDiscussion', commentDiscussion: 'createDiscussion' };

const PORTS = [
  ['code host', OPS, (t, faults) => { const { dir, world } = hostWorld(t); return { port: fakeHost({ ...world, ...faults }), args: hostCalls(dir) }; }],
  ['CI', CI_OPS, (t, faults) => ({ port: fakeCi({ ...hostWorld(t).world, ...faults }), args: ciCalls })],
  ['tracker', TRACKER_OPS, (_t, faults) => ({ port: fakeTracker({ ...trackerWorld(), ...faults }), args: trackerCalls })],
];

test('[2905-a4ce68] each operation of the three ports has its fake, and one the host lacks refuses with unsupported', (t) => {
  for (const [name, ops, made] of PORTS) for (const op of ops) {
    const { port, args } = made(t, {});
    const before = BEFORE[op];
    if (before) assert.equal(port[before](...args[before]).ok, true, `${name}: ${before}`);
    const answered = port[op](...(args[op] ?? []));
    assert.equal(answered.ok, true, `${name}: ${op}: ${answered.reason}`);
    const poor = made(t, { lacks: [op] });
    const { cause, ...refusal } = poor.port[op](...(poor.args[op] ?? []));
    assert.deepEqual(refusal, { ok: false, op, reason: 'unsupported', timedOut: false, indeterminate: false }, `${name}: ${op}`);
    assert.match(cause.message, new RegExp(op), 'a caller that throws the cause names the operation');
  }
});

test('[2905-a4ce68] an adapter answers unsupported for what it does not give yet, and sends nothing', async () => {
  const nothing = () => assert.fail('nothing is sent');
  const [host, tracker] = [githubHost({ sh: nothing, gh: nothing }), githubTracker({ gh: nothing, repo: 'owner/name' })];
  for (const [port, ops] of [[host, OPS], [tracker, TRACKER_OPS]]) for (const op of ops) assert.equal(typeof port[op], 'function', op);
  assert.deepEqual([completed(TRACKER_OPS, {}).revisions(1).reason, tracker.board], ['unsupported', null]);
  const sent = [];
  const made = githubTracker({ gh: (args) => (sent.push(args), 'https://tracker.example/issues/12\n'), repo: 'owner/name' }).createIssue({ title: 'T', body: 'B', labels: ['a', 'b'], milestone: 'Phase 1' });
  assert.deepEqual([made.value, sent[0].slice(6)], [{ number: 12, url: 'https://tracker.example/issues/12' }, ['--label', 'a', '--label', 'b', '--milestone', 'Phase 1', '--body-file', '-']]);
});

const value = (r) => (assert.equal(r.ok, true, r.reason), r.value);

test('[2905-a4ce68] the fake code host keeps what it is told', (t) => {
  const { dir, world } = hostWorld(t);
  const host = fakeHost(world);
  assert.deepEqual([value(host.carOf(7)), value(host.carOf(8)), value(host.pr(9, ['title']))], [70, 80, null], 'the branch first, then what it closes; no pull request is null');
  assert.deepEqual(value(host.changes(7)).map((c) => [c.path, c.previous, c.change, c.additions]), [['b.mjs', 'a.mjs', 'renamed', 0], ['c.mjs', null, 'added', 3]]);
  assert.deepEqual([value(host.prs({ state: 'open', base: 'main', limit: 5 }, ['number'])), value(host.prs({ state: 'all', branch: 'by-hand' }, ['number'])), value(host.prs({ state: 'all', limit: 1 }, ['number']))], [[{ number: 7 }], [{ number: 8 }], [{ number: 8 }]]);
  assert.deepEqual([value(host.namesAt('lib', 'main')), value(host.namesAt('none', 'main')), value(host.fileAt('lib/a.mjs', 'main')), value(host.fileAt('none', 'main'))], [['a.mjs', 'deep'], null, 'a', null]);
  assert.equal(host.merge(7, 'b'.repeat(40)).ok, false, 'only at the head it was given');
  value(host.endDraft(7));
  value(host.merge(7, SHA));
  assert.equal(host.merge(7, SHA).ok, false, 'merged once');
  const { state, draft, mergeCommit } = value(host.pr(7, ['state', 'draft', 'mergeCommit']));
  assert.deepEqual([state, draft, mergeCommit.length], ['MERGED', false, 40]);
  const said = value(host.comment(7, 'one'));
  value(host.editComment(said.id, 'two'));
  assert.deepEqual(value(host.comments(7)).map((c) => [c.id, c.body, c.edited]), [[said.id, 'two', true]]);
  assert.equal(host.editComment('comment-9', 'x').ok, false);
  value(host.setStatus(SHA, { context: 'size', state: 'pending', description: '' }));
  value(host.setStatus(SHA, { context: 'size', state: 'success', description: '' }));
  assert.deepEqual(value(host.statuses(SHA)).map((s) => s.state), ['success']);
  value(host.createRelease({ tag: 'v2', title: '2', notes: '', latest: true, files: [path.join(dir, 'notes.txt')] }));
  assert.deepEqual(['v2', 'v3'].map((tag) => host.createRelease({ tag, title: '', notes: '', latest: false, files: [] }).ok), [false, false], 'one release a tag, and a tag first');
  value(host.editRelease('v1', { draft: false }));
  assert.deepEqual([value(host.release('v2')).assets, value(host.release('v1')).draft, value(host.release('v9')), host.download('v9', dir).ok], [['notes.txt'], false, null, false]);
  value(host.download('v1', dir, ['b.txt']));
  assert.deepEqual([fs.readdirSync(dir).sort(), host.download('v1', dir, ['none']).ok], [['b.txt', 'notes.txt'], false]);
  value(host.star());
  assert.equal(value(host.starred()), true);
});

test("[2905-a4ce68] a body's revision moves with the body alone, and one that is not to be had is null", () => {
  const tracker = fakeTracker({ ...trackerWorld(), account: { id: '2', login: 'agent', email: '' } });
  const read = () => value(tracker.issue(1, ['bodyRevision', 'updatedAt', 'body']));
  const opened = read();
  value(tracker.comment(1, 'a mention'));
  const mentioned = read();
  assert.notEqual(mentioned.updatedAt, opened.updatedAt);
  assert.equal(mentioned.bodyRevision, opened.bodyRevision, 'activity is no edit');
  value(tracker.editIssue(1, { body: 'edited', addLabels: ['b'], removeLabels: ['train'] }));
  assert.notEqual(read().bodyRevision, opened.bodyRevision);
  assert.equal(value(tracker.issuesOf([1, 9], ['bodyRevision']))[0].value.bodyRevision, read().bodyRevision);
  value(tracker.link(3, 1));
  assert.equal(value(tracker.carsOf(3, ['bodyRevision'])).at(-1).bodyRevision, read().bodyRevision, 'every read of a body carries the same one');
  assert.equal(value(fakeTracker({ issues: [{ number: 1, url: '', state: 'OPEN', body: '', bodyRevision: null }] }).issue(1, ['bodyRevision'])).bodyRevision, null);
  const { revisions, next } = value(tracker.revisions(1, { first: 1 }));
  assert.deepEqual([revisions.map((r) => [r.author, r.body]), value(tracker.revisions(1, { after: next })).revisions.map((r) => r.body)], [[['agent', 'edited']], [BODY]]);
  assert.deepEqual(['2025-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2027-01-01T00:00:00Z'].map((at) => value(tracker.bodiesAt([1], at))[0].value), [null, BODY, 'edited']);
  const blind = fakeTracker({ issues: [{ number: 1, url: '', state: 'OPEN', body: 'now', history: [{ id: 'r', at: '2026-01-02T00:00:00Z', writtenAt: '2026-01-02T00:00:00Z', author: null, body: null }] }] });
  assert.deepEqual(value(blind.bodiesAt([1, 2], '2026-06-01T00:00:00Z')).map((r) => r.ok), [false, false], 'a body the host does not give is refused, never the body of now');
  const late = fakeTracker({ issues: [{ number: 1, url: '', state: 'OPEN', body: 'now', history: [{ id: 'r', at: '2026-02-01T00:00:00Z', writtenAt: '2026-02-01T00:00:00Z', author: null, body: 'now' }] }] });
  assert.deepEqual(['2026-01-15T00:00:00Z', '2026-02-01T00:00:00Z'].map((at) => value(late.bodiesAt([1], at))[0].ok), [false, true], 'a moment before the oldest edit kept is refused too');
});

test('[2905-a4ce68] the fake tracker keeps a car with one train, and finds, closes and comments as it is told', () => {
  const tracker = fakeTracker(trackerWorld());
  assert.deepEqual([value(tracker.trainOf(2)), value(tracker.trainOf(1))], [3, null]);
  value(tracker.link(1, 2));
  assert.deepEqual([value(tracker.trainOf(2)), value(tracker.carsOf(3, ['number'])), value(tracker.carsOf(1, ['number', 'title']))], [1, [], [{ number: 2, title: 'A car' }]]);
  assert.equal(tracker.carsOf(9, ['number']).ok, false, 'an issue that is not there is no empty list');
  assert.deepEqual([{ state: 'open', labels: ['train'] }, { state: 'closed', author: 'someone' }, { state: 'all', title: 'train' }, { state: 'all', text: 'marked' }].map((f) => value(tracker.issues(f, ['number'])).map((i) => i.number)), [[1], [3], [3, 1], [3]]);
  const made = value(tracker.createIssue({ title: 'Red', body: '', kind: 'bug', priority: 'P1', side: 'product', labels: ['x'], milestone: 'Phase 1' }));
  assert.deepEqual(value(tracker.issue(made.number, ['labels', 'milestone', 'state'])), { labels: ['bug', 'P1', 'product', 'x'], milestone: 'Phase 1', state: 'OPEN' });
  value(tracker.closeIssue(made.number, 'not planned', 'why'));
  assert.deepEqual([value(tracker.issue(made.number, ['state'])).state, value(tracker.comments(made.number)).map((c) => [c.body, c.standing])], ['CLOSED', [['why', 'owner']]]);
  value(tracker.deleteComment(value(tracker.comments(made.number))[0].id));
  assert.deepEqual(value(tracker.comments(made.number)), []);
  const old = { id: 'comment-1', author: 'a', standing: null, body: 'old', url: '', createdAt: '', edited: false };
  const seeded = fakeTracker({ issues: [{ number: 1, url: '', state: 'OPEN', body: '' }, { number: 2, url: '', state: 'OPEN', body: '', comments: [old] }] });
  value(seeded.editComment(value(seeded.comment(1, 'new')).id, 'newer'));
  assert.deepEqual([1, 2].map((n) => value(seeded.comments(n)).map((c) => [c.id, c.body])), [[['comment-2', 'newer']], [['comment-1', 'old']]], "a new comment takes no other's id");
  assert.deepEqual([value(tracker.identity('@Owner')), value(tracker.identity('no login'))], ['owner', null]);
  assert.deepEqual([tracker.createDiscussion({ title: '', body: '', category: 'None' }).ok, value(tracker.discussion(4))], [false, null]);
  assert.deepEqual([value(fakeApprovals({ comments: { [LINK]: { author: 'a', repoOwner: false, text: 'x' } } }).approval(LINK)).author, tracker.approval('elsewhere').ok], ['a', false]);
});

test('[2905-a4ce68] every write is one whose answer may be lost', () => {
  const lost = Object.fromEntries(WRITES.map((op) => [op, 'timeout']));
  const host = fakeHost({ fail: lost });
  for (const op of WRITES) {
    const { ok, timedOut, indeterminate } = host[op](7, SHA);
    assert.deepEqual([ok, timedOut, indeterminate], [false, true, true], op);
  }
  assert.equal(fakeHost({ fail: { tags: 'timeout' } }).tags('v').indeterminate, false, 'a read changes nothing');
});
