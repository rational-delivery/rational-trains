import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as facade from '../../quality/gh.mjs';
import * as pages from '../../quality/gh/pages.mjs';
import * as run from '../../quality/gh/run.mjs';
import { flagsOf } from '../../quality/gh/twin-parts.mjs';
import { restFallback } from '../../quality/gh/twins.mjs';
import { comment } from '../../quality/gh/twins/comment.mjs';
import { issueView } from '../../quality/gh/twins/issue-view.mjs';
import { pr } from '../../quality/gh/twins/pr.mjs';

// protects: [2301-7939b5] an importer of quality/gh.mjs left without an export, or with another function under its name
test('[2301-7939b5] the facade exports what quality/gh.mjs did, each the one function of its module', () => {
  const { ghRun, ghText, ghJson, sleepSync, limited } = run;
  assert.deepEqual({ ...facade }, { ghRun, ghText, ghJson, sleepSync, limited, restFallback, subIssuePage: pages.subIssuePage, allPages: pages.allPages });
});

// protects: [2301-30622c] a command taken by another twin, or by none, after the split
test('[2301-30622c] each command reaches its twin through the registry, and a declined one is declined', () => {
  const VIEW = ['--json', 'title,state', '--jq', '.title'];
  const REST = JSON.stringify({ title: 'A title', state: 'open', merged_at: null });
  for (const [twin, args, input, endpoint] of /** @type {[typeof comment, any[], string | undefined, string][]} */ ([
    [issueView, ['issue', 'view', 12, ...VIEW], undefined, 'repos/{owner}/{repo}/issues/12'],
    [pr, ['pr', 'view', '12', '-R', 'o/r', ...VIEW], undefined, 'repos/o/r/pulls/12'],
    [comment, ['issue', 'comment', '12', '--body', 'b'], undefined, 'repos/{owner}/{repo}/issues/12/comments'],
    [comment, ['pr', 'comment', '12', '--body-file', '-'], 'from stdin', 'repos/{owner}/{repo}/issues/12/comments'],
  ])) {
    const said = args.join(' ');
    const rest = facade.restFallback(args, input);
    const own = twin(args.map(String), input);
    assert.ok(rest?.args.includes(endpoint), said);
    assert.deepEqual([rest.args, rest.input, rest.answer(REST)], [own.args, own.input, own.answer(REST)], said);
    for (const other of [issueView, pr, comment]) if (other !== twin) assert.equal(other(args.map(String), input), null, said);
  }
  for (const args of [['api', 'graphql'], ['project', 'item-list', '4'], ['issue'], [], ['issue', 'comment', '0', '--body', 'b']]) assert.equal(facade.restFallback(args, 'in'), null, args.join(' '));
});

const ASKED = ['issue', 'create', '--title', 'a'];
const limit = () => Object.assign(new Error('Command failed'), { stderr: 'gh: You have exceeded a secondary rate limit.' });

/** Runs ASKED, rate limited until `asked` answers it, with a `compound` twin whose requests `rest` answers in turn. */
function compound(twin, rest, opts = {}) {
  const calls = /** @type {{ argv: string[], opts: any }[]} */ ([]);
  const sleeps = /** @type {number[]} */ ([]);
  let left = 1;
  const exec = (_, argv, o) => {
    calls.push({ argv, opts: o });
    const answer = argv === ASKED ? (left-- > 0 ? limit() : 'gh made it again') : rest.shift();
    if (answer instanceof Error) throw answer;
    return `${answer}\n`;
  };
  const ask = () => facade.ghRun(ASKED, { run: exec, sleep: (ms) => sleeps.push(ms), waits: [10], onLimit: () => null, twinOf: () => ({ compound: twin }), ...opts });
  return { ask, calls, sleeps };
}

const numbered = (call) => {
  const number = JSON.parse(call(['api', 'repos/o/r/milestones']))[0].number;
  return call(['api', '--method', 'POST', 'repos/o/r/issues', '--input', '-'], JSON.stringify({ milestone: number }));
};
const twoWrites = (call) => {
  const url = call(['api', 'repos/o/r/issues', '-f', 'title=a']);
  return `${url} ${call(['api', '--method=PATCH', `${url}/labels`, '--input', '-'], '{}')}`;
};

test('a compound twin makes one request from the answer of another, each as the command would be made', () => {
  const env = { PATH: process.env.PATH };
  const c = compound(numbered, ['[{"number":7}]', 'https://x/8'], { timeout: 7_000, killSignal: 'SIGKILL', env });
  assert.equal(c.ask(), 'https://x/8');
  assert.deepEqual(c.calls.map((x) => x.opts.input), [undefined, undefined, '{"milestone":7}']);
  assert.deepEqual(c.calls.map((x) => x.opts.stdio[0]), ['ignore', 'ignore', 'pipe']);
  assert.ok(c.calls.every((x) => x.opts.timeout === 7_000 && x.opts.killSignal === 'SIGKILL' && x.opts.env === env));
  assert.deepEqual(c.sleeps, []);
});

// protects: an issue created twice, when the request after its creation failed and the command was made again
test('a compound twin that has written never has its command made again', () => {
  const broken = Object.assign(new Error('HTTP 502'), { stderr: 'HTTP 502' });
  for (const error of [broken, limit()]) {
    const c = compound(twoWrites, ['https://x/8', error]);
    assert.throws(c.ask, (e) => e === error, error.message);
    assert.equal(c.calls.length, 3);
    assert.deepEqual(c.sleeps, []);
  }
  const unanswered = compound((call) => (twoWrites(call), null), ['https://x/8', '']);
  assert.throws(unanswered.ask, /wrote and has no answer/);
  assert.equal(unanswered.calls.length, 3);
});

test('a compound twin limited before it wrote waits and asks gh again; any other failure throws', () => {
  for (const rest of [[limit()], ['[{"number":7}]', limit()]]) {
    const c = compound(numbered, rest);
    assert.equal(c.ask(), 'gh made it again');
    assert.deepEqual(c.sleeps, [10]);
  }
  const reads = compound((call) => (call(['api', '-X', 'GET', 'search/issues', '-f', 'q=a']), null), ['[]']);
  assert.equal(reads.ask(), 'gh made it again', 'a GET with fields writes nothing');
  const c = compound(numbered, [new Error('HTTP 404')]);
  assert.throws(c.ask, /HTTP 404/);
  assert.deepEqual(c.sleeps, []);
});

test("flagsOf keeps to the twin's own schema", () => {
  const schema = { '--label': { name: 'labels', many: true }, '-l': { name: 'labels', many: true }, '--title': { name: 'title' }, '--merge': { name: 'merge', bare: true } };
  assert.deepEqual(flagsOf(['--label', 'a', '--merge', '-l', 'b', '--title=x=y'], schema), { labels: ['a', 'b'], merge: true, title: 'x=y' });
  for (const argv of [['--title', 'a', '--title', 'b'], ['--title'], ['--merge=yes'], ['--merge', '--merge'], ['--body', 'a'], ['constructor', 'a']]) assert.equal(flagsOf(argv, schema), null, argv.join(' '));
});
