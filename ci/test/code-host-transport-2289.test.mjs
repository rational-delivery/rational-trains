import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeHost } from '../../lib/code-host/fake.mjs';
import { loadSettings, TRANSPORTS } from '../../lib/settings.mjs';
import { ghRun } from '../../lib/code-host/github/gh/run.mjs';

const ISSUE = { number: 12, title: 'A car', body: 'b', state: 'open', labels: [], html_url: 'https://github.com/o/r/issues/12' };
const VIEW = ['issue', 'view', '12', '--repo', 'o/r', '--json', 'title', '--jq', '.title'];
const COMMENT = ['issue', 'comment', '12', '--repo', 'o/r', '--body', 'b'];
const GRAPHQL_ONLY = ['project', 'item-list', '4', '--owner', 'o', '--format', 'json'];
const LIMIT = 'GraphQL: API rate limit already exceeded for user ID 1.';
const FAILS = Object.freeze({
  limit: () => Object.assign(new Error('Command failed'), { stderr: LIMIT }),
  timeout: () => Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT', signal: 'SIGTERM', stderr: '' }),
  server: () => Object.assign(new Error('Command failed'), { stderr: 'HTTP 502: 502 Bad Gateway (https://api.github.com/graphql)' }),
  wentWrong: () => Object.assign(new Error('Command failed'), { stderr: 'GraphQL: Something went wrong while executing your query. This may be the result of a timeout.' }),
});

/**
 * GitHub whose GraphQL commands fail by `graphql` (a FAILS key, or none), and land first where `lands`; REST answers the issue
 * and its comments, failing by `rest` where given. Every call, every comment that landed, every sleep and stderr line kept.
 */
function github({ graphql = /** @type {keyof typeof FAILS | null} */ ('limit'), lands = false, rest = /** @type {(() => Error) | null} */ (null), transport = 'graphql-then-rest', restLands = false } = {}) {
  const s = { calls: /** @type {string[][]} */ ([]), comments: 0, sleeps: /** @type {number[]} */ ([]), said: '' };
  const run = (_, argv) => {
    s.calls.push(argv);
    if (argv[0] !== 'api') {
      if (lands && argv[1] === 'comment') s.comments += 1;
      if (graphql) throw FAILS[graphql]();
      return argv[1] === 'comment' ? 'https://github.com/o/r/issues/12#issuecomment-1\n' : 'over GraphQL\n';
    }
    const posts = argv.includes('POST');
    if (posts && restLands) s.comments += 1;
    if (rest) throw rest();
    if (posts) s.comments += 1;
    return posts ? 'https://github.com/o/r/issues/12#issuecomment-2\n' : JSON.stringify(ISSUE);
  };
  const ask = (args, opts = {}) => {
    const write = process.stderr.write;
    process.stderr.write = (text) => ((s.said += String(text)), true);
    try {
      return ghRun(args, { run, sleep: (ms) => s.sleeps.push(ms), onLimit: () => null, env: { ...process.env, RT_CODE_HOST_TRANSPORT: transport }, ...opts });
    } finally {
      process.stderr.write = write;
    }
  };
  return Object.assign(s, { ask, graphqlCalls: () => s.calls.filter((a) => a[0] !== 'api').length });
}

test('the transport is a registered setting, GitHub reaching GraphQL first by default', () => {
  const at = (env) => loadSettings({ env, root: null, localDir: null });
  assert.deepEqual([...TRANSPORTS], ['graphql-then-rest', 'rest', 'graphql']);
  assert.equal(at({}).get('codeHostTransport'), 'graphql-then-rest');
  assert.equal(at({ RT_CODE_HOST_TRANSPORT: 'rest' }).get('codeHostTransport'), 'rest');
  assert.throws(() => at({ RT_CODE_HOST_TRANSPORT: 'soap' }).get('codeHostTransport'), /RT_CODE_HOST_TRANSPORT.*graphql-then-rest, rest or graphql/);
});

// protects: [2289-74a3a3] a deployment that chose REST still spending GraphQL, its own limit included, on a call REST answers
test('[2289-74a3a3] under rest a call with a twin goes to it first and never to GraphQL, even when REST is limited', () => {
  const g = github({ graphql: null, transport: 'rest' });
  assert.equal(g.ask(VIEW), 'A car');
  assert.equal(g.ask(COMMENT), 'https://github.com/o/r/issues/12#issuecomment-2');
  assert.deepEqual([g.graphqlCalls(), g.comments, g.said], [0, 1, '']);

  let left = 1;
  const limited = github({ graphql: null, transport: 'rest' });
  const run = (_, argv) => {
    limited.calls.push(argv);
    if (argv[0] !== 'api') throw new Error('GraphQL was asked');
    if (left-- > 0) throw FAILS.limit();
    return JSON.stringify(ISSUE);
  };
  assert.equal(limited.ask(VIEW, { run, waits: [10] }), 'A car');
  assert.deepEqual([limited.graphqlCalls(), limited.calls.length, limited.sleeps], [0, 2, [10]], "REST's own limit is waited out, REST asked again");
});

// protects: [2289-2c6c46] a tool sleeping out GraphQL's limit, timeout or outage while REST answers; a turn nobody can count
test('[2289-2c6c46] under the default a GraphQL limit, timeout or server error turns to the twin before any wait, said and counted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-turns-2289-'));
  try {
    const words = { limit: "GitHub's rate limit", timeout: 'GraphQL did not answer in time', server: "GitHub's GraphQL failed", wentWrong: "GitHub's GraphQL failed" };
    for (const graphql of /** @type {(keyof typeof FAILS)[]} */ (Object.keys(FAILS))) {
      const g = github({ graphql });
      assert.equal(g.ask(VIEW, { limitDir: dir, probe: false }), 'A car', graphql);
      assert.deepEqual([g.calls.map((a) => a[0]), g.sleeps], [['issue', 'api'], []], graphql);
      assert.equal(g.said, `== gh: ${words[graphql]}: answered over REST\n`, graphql);
    }
    const [file, ...more] = fs.readdirSync(path.join(dir, 'gh-limit')).filter((f) => f.startsWith('rest-turns-'));
    assert.match(file, /^rest-turns-\d{4}-\d\d-\d\d\.jsonl$/);
    assert.deepEqual(more, []);
    const turns = fs.readFileSync(path.join(dir, 'gh-limit', file), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(turns.map((t) => [t.host, t.over, t.why, t.command]), ['limit', 'timeout', 'server', 'server'].map((why) => ['github.com', 'rest', why, 'issue view']));

    const old = path.join(dir, 'gh-limit', 'rest-turns-2000-01-01.jsonl');
    fs.writeFileSync(old, '{}\n');
    github({ graphql: 'limit' }).ask(VIEW, { limitDir: dir, probe: false, now: () => Date.parse('2099-01-01T00:00:00Z') });
    assert.ok(!fs.existsSync(old) && fs.existsSync(path.join(dir, 'gh-limit', 'rest-turns-2099-01-01.jsonl')), 'a new day removes the turns older than 30 days');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const bounded = github({ graphql: 'timeout' });
  assert.throws(() => bounded.ask(VIEW, { waits: [] }), /ETIMEDOUT/, 'waits: [] leaves no time for a second timeout');
  assert.equal(bounded.calls.length, 1);
  const refused = github({ graphql: 'limit' });
  assert.equal(refused.ask(COMMENT, { waits: [] }), 'https://github.com/o/r/issues/12#issuecomment-2', 'waits: [] still turns a write GitHub refused');
  assert.equal(refused.comments, 1);
  const pinned = github({ graphql: 'limit', transport: 'graphql' });
  assert.throws(() => pinned.ask(VIEW, { waits: [] }), /Command failed/, 'graphql never turns');
  assert.equal(pinned.calls.length, 1);
});

// protects: [2289-2c6c46] a comment or a merge whose answer was lost made again over REST, landing twice
test('[2289-2c6c46] a write that lands before its answer is lost is never made again: it is indeterminate', () => {
  for (const graphql of /** @type {const} */ (['timeout', 'server', 'wentWrong'])) {
    const g = github({ graphql, lands: true });
    assert.throws(
      () => g.ask(COMMENT),
      (e) => /** @type {any} */ (e).indeterminate === true,
      graphql,
    );
    assert.deepEqual([g.comments, g.calls.length, g.sleeps], [1, 1, []], `${graphql}: landed once, no REST, no wait`);
    assert.equal(g.said, '== gh: issue comment may have landed, whole or in part: read its state before writing again\n');
  }
  const viaRest = github({ graphql: null, transport: 'rest', restLands: true, rest: FAILS.timeout });
  assert.throws(() => viaRest.ask(COMMENT), (e) => /** @type {any} */ (e).indeterminate === true);
  assert.deepEqual([viaRest.comments, viaRest.graphqlCalls()], [1, 0], 'its twin lost the same way is not made again over GraphQL');
  const readLost = github({ graphql: 'timeout', rest: FAILS.timeout });
  assert.throws(() => readLost.ask(VIEW), (e) => !(/** @type {any} */ (e).indeterminate));
  assert.equal(readLost.said, '', 'a read is never indeterminate');
});

// protects: [2289-90a105] rest breaking the calls REST cannot make yet, or hiding that they still spend GraphQL
test('[2289-90a105] under rest a call with no twin runs as today and says once that it has none', () => {
  let left = 1;
  const g = github({ graphql: null, transport: 'rest' });
  const run = (_, argv) => {
    g.calls.push(argv);
    if (left-- > 0) throw FAILS.limit();
    return '{"items":[]}\n';
  };
  assert.equal(g.ask(GRAPHQL_ONLY, { run, waits: [10] }), '{"items":[]}');
  assert.deepEqual([g.calls.length, g.sleeps, g.said], [2, [10], "== gh: no REST twin for project item-list\n== gh: GitHub's rate limit: waiting 0 s\n"]);

  const declined = github({ graphql: null, transport: 'rest' });
  assert.equal(declined.ask([...VIEW.slice(0, 6), 'title,reactionGroups']), 'over GraphQL');
  assert.equal(declined.said, '== gh: no REST twin for issue view\n');
  const asPr = github({ graphql: null, transport: 'rest' });
  const pr = (_, argv) => (asPr.calls.push(argv), argv[0] === 'api' ? JSON.stringify({ ...ISSUE, pull_request: {} }) : 'over GraphQL\n');
  assert.equal(asPr.ask(VIEW, { run: pr }), 'over GraphQL', 'a twin that declines at its answer leaves the call to gh');
  assert.deepEqual([asPr.calls.map((a) => a[0]), asPr.said], [['api', 'issue'], '== gh: no REST twin for issue view\n']);

  const plain = github({ graphql: null, transport: 'rest' });
  plain.ask(['api', 'repos/o/r/issues/12']);
  assert.equal(plain.said, '', 'a REST call has nothing to say');
});

// protects: the fake host answering every operation alike whatever the transport, so a caller's fallback is never tested
test('the fake host honours the transport: a refused write turns to REST, a lost one lands once and is indeterminate', () => {
  const world = (over) => ({ prs: [{ number: 7, head: 'a'.repeat(40), state: 'OPEN', title: 'A car', branch: 'feat/7-a' }], ...over });
  const refused = fakeHost(world({ graphql: 'refused' }));
  assert.equal(refused.merge(7, 'a'.repeat(40)).ok, true);
  assert.deepEqual(refused.sent, [['merge', 'graphql'], ['merge', 'rest']]);

  const lost = fakeHost(world({ graphql: 'lost' }));
  const merge = lost.merge(7, 'a'.repeat(40));
  assert.deepEqual([merge.ok, !merge.ok && merge.indeterminate, !merge.ok && merge.timedOut, lost.world.prs?.[0].state], [false, true, true, 'MERGED']);
  assert.deepEqual(lost.sent, [['merge', 'graphql']], 'never made again over REST');
  assert.deepEqual([lost.view(7).ok, lost.sent.at(-1)], [true, ['view', 'rest']], 'a read whose answer was lost turns');

  const rest = fakeHost(world({ transport: 'rest', graphql: 'refused' }));
  assert.equal(rest.field(7, 'title').ok, true);
  assert.deepEqual(rest.sent, [['field', 'rest']]);
  const pinned = fakeHost(world({ transport: 'graphql', graphql: 'refused' }));
  assert.equal(pinned.view(7).ok, false);
  assert.deepEqual(pinned.sent, [['view', 'graphql']]);
});

// protects: a closing comment said twice, when GitHub refused gh's close after its comment had landed
test("a refused issue close whose comment landed closes over REST without saying it again", () => {
  for (const [there, posts] of /** @type {const} */ ([[[{ body: 'Done.' }], 0], [[{ body: 'Other.' }], 1]])) {
    const writes = /** @type {string[]} */ ([]);
    const run = (_, argv) => {
      if (argv[0] !== 'api') throw FAILS.limit();
      const method = argv[argv.indexOf('--method') + 1];
      if (argv.includes('--method')) return (writes.push(`${method} ${argv[3]}`), JSON.stringify(ISSUE));
      return JSON.stringify(argv[1].includes('/comments?since=') ? there : ISSUE);
    };
    assert.equal(github().ask(['issue', 'close', '12', '--repo', 'o/r', '--comment', 'Done.'], { run }), '');
    assert.deepEqual(writes, [...(posts ? ['POST repos/o/r/issues/12/comments'] : []), 'PATCH repos/o/r/issues/12']);
  }
});
