// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fakeCi, fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { ghRun } from '../../lib/code-host/github/gh/run.mjs';
import { githubPorts } from '../../lib/code-host/github/ports.mjs';
import { chosenHost, portsOf, productRepo, sourceRepo, webOf } from '../../lib/code-host/hosts.mjs';
import { HOSTS, remoteOf, repoOf } from '../../lib/code-host/remotes.mjs';
import { config, loadConfig } from '../../lib/config.mjs';
import { CODE_HOSTS, ConfigError, loadSettings, parseRemote } from '../../lib/settings.mjs';
import { limitStop, standingStops } from '../../lib/stops.mjs';
import { credentialAnswer, laneEnv, pushRefusals } from '../../train/car-identity.mjs';
import { ownRepository } from '../../train/push-guard.mjs';

/** @typedef {import('../../lib/code-host/hosts.mjs').Adapter} Adapter */

const SOURCE = 'example-system/trains';
const NAMES = { RT_REPO_OWNER: 'o', RT_REPO_NAME: 'r' };
/** @template T @param {import('../../lib/code-host/port.mjs').Result<T>} r */
const value = (r) => (r.ok ? r.value : assert.fail(/** @type {import('../../lib/code-host/port.mjs').Refusal} */ (r).reason));

/** A gh that keeps each command, its answer by the command's group. @param {Record<string, string>} [answers] */
function recorded(answers = {}) {
  /** @type {string[][]} */
  const calls = [];
  return { calls, gh: (/** @type {string[]} */ args) => (calls.push(args), answers[args[0]] ?? '') };
}

/** A second host, its repository named as the system's source is. */
function second() {
  const tracker = fakeTracker({ issues: [{ number: 1, url: '', state: 'OPEN', body: '' }] });
  const ref = { host: 'code.example', owner: 'example-system', name: 'trains' };
  /** @type {Adapter} */
  const adapter = { ...HOSTS.github, host: ref.host, ports: () => ({ codeHost: fakeHost({ prs: [{ number: 7, head: 'a', state: 'OPEN', title: 'theirs', branch: 'b' }] }), ci: fakeCi({}), tracker }) };
  return { ref, tracker, hosts: /** @type {Adapter[]} */ ([{ ...HOSTS.github, ports: githubPorts }, adapter]) };
}

// protects: a host the system does not know taken for GitHub, or a default that moved (unit)
test('[2906-c96991] RT_CODE_HOST is github, set or not, and any other value is refused by name before the repository is', (t) => {
  assert.deepEqual([...CODE_HOSTS], Object.keys(HOSTS));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'port-host-2906-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = (/** @type {Record<string, string>} */ env) => loadConfig({ env: { ...NAMES, ...env }, root: null, settings: loadSettings({ env: { ...NAMES, ...env }, root: null, repoRoot: dir, localDir: null }) });
  for (const env of [{}, { RT_CODE_HOST: '' }, { RT_CODE_HOST: 'github' }]) {
    const cfg = at(/** @type {Record<string, string>} */ (env));
    assert.deepEqual([cfg.repo, cfg.repoUrl, productRepo(cfg)], ['o/r', 'https://github.com/o/r', { host: 'github.com', owner: 'o', name: 'r' }]);
  }
  const refused = (/** @type {import('../../lib/config.mjs').Config} */ cfg, /** @type {RegExp} */ from) => {
    for (const read of [() => cfg.repo, () => cfg.repoOwner, () => cfg.repoName, () => cfg.journalRepo, () => cfg.repoUrl, () => productRepo(cfg)]) {
      assert.throws(read, (error) => error instanceof ConfigError && /RT_CODE_HOST.*is not github.*forgejo/.test(error.message) && from.test(error.message));
    }
  };
  refused(at({ RT_CODE_HOST: 'forgejo' }), /in the environment/);
  for (const key of ['repoOwner', 'repoName']) assert.throws(() => loadSettings({ env: { ...NAMES, RT_CODE_HOST: 'forgejo' }, root: null, localDir: null }).get(key), /RT_CODE_HOST.*is not github/, `${key}, read with no config`);
  fs.writeFileSync(path.join(dir, 'rational-trains.product.conf'), 'RT_CODE_HOST=forgejo\n');
  refused(at({}), /rational-trains\.product\.conf/);
  assert.throws(() => portsOf({ host: 'code.example', owner: 'o', name: 'r' }), /no code host is known at code\.example, where o\/r is: this release knows github\.com$/);
  assert.throws(() => webOf({ host: 'code.example', owner: 'o', name: 'r' }), /no code host is known at code\.example/);
});

// protects: a call for the system's source reaching the product's host, or the checkout's repository (unit)
test('[2906-a3c0cc] the product and the source answer from two hosts, each call from its own', () => {
  const { ref, hosts } = second();
  const { calls, gh } = recorded({ pr: 'ours\n' });
  const [product, source] = [portsOf(ref, { gh }, hosts), portsOf(sourceRepo('example-system/trains'), { gh }, hosts)];
  assert.equal(value(product.codeHost.field(7, 'title')), 'theirs');
  assert.deepEqual(calls, [], 'the same owner and name on another host is another repository');
  assert.equal(value(source.codeHost.field(7, 'title')), 'ours');
  assert.deepEqual(calls[0].slice(3, 5), ['--repo', 'example-system/trains']);
});

// protects: a GitHub call that names no repository asking the product's for the source's, or the product's own call changed (unit)
test("[2906-a3c0cc] on one host, the product's calls are today's and the source's name their repository", () => {
  const answers = { pr: '{}', api: '[]', release: '[]', issue: 'https://github.com/x/y/issues/5' };
  const asked = (/** @type {import('../../lib/code-host/port.mjs').RepoRef} */ ref) => {
    const { calls, gh } = recorded(answers);
    const { codeHost, ci, tracker } = portsOf(ref, { gh });
    value(codeHost.view(7));
    value(codeHost.files(7));
    value(codeHost.setTitle(7, 'repos/{owner}/{repo}/x'));
    value(codeHost.releases('a/b'));
    ci.checks('abc');
    assert.equal(value(tracker.createIssue({ title: 'T', body: 'B' })).number, 5);
    return calls;
  };
  const mine = asked(productRepo());
  assert.deepEqual([mine[0], mine[1][2], mine[2]], [['pr', 'view', '7', '--json', 'headRefName,headRefOid,title'], 'repos/{owner}/{repo}/pulls/7/files?per_page=100', ['pr', 'edit', '7', '--title', 'repos/{owner}/{repo}/x']]);
  const theirs = asked(sourceRepo(SOURCE));
  assert.deepEqual([theirs[0].slice(3, 5), theirs[1][2], theirs[2].slice(3)], [['--repo', SOURCE], `repos/${SOURCE}/pulls/7/files?per_page=100`, ['--repo', SOURCE, '--title', 'repos/{owner}/{repo}/x']]);
  assert.ok(theirs.filter((c) => c[0] === 'api').every((c) => c.some((a) => a.startsWith(`repos/${SOURCE}/`))), 'the CI is that repository\'s too');
  assert.deepEqual([mine[3], theirs[3]].map((c) => c.slice(0, 4)), Array(2).fill(['release', 'list', '--repo', 'a/b']), 'a command that names one keeps it');
  assert.equal(theirs.at(-1)?.[3], SOURCE);

  /** @type {string[][]} */
  const seen = [];
  value(portsOf(productRepo(), { gh: () => assert.fail('the queue has a runner of its own'), sh: (cmd, args) => (seen.push([cmd, ...args]), '') }).codeHost.setTitle(7, 'T'));
  assert.deepEqual(seen, [['gh', 'pr', 'edit', '7', '--title', 'T']]);
  const failing = portsOf(productRepo(), { gh: () => { throw Object.assign(new Error('Command failed'), { stderr: 'HTTP 404\nmore' }); } }).codeHost.releases('a/b');
  assert.match(failing.ok ? '' : /** @type {import('../../lib/code-host/port.mjs').Refusal} */ (failing).reason, /HTTP 404$/);
});

// protects: a comment written empty, or a batch asking the product's pull requests, since the chooser dropped what a call hands its runner (unit)
test('[2906-a3c0cc] what a call hands its runner reaches it, and a batch asks its own repository', () => {
  /** @type {{ args: string[], input?: string, twin: boolean }[]} */
  const seen = [];
  const answer = (/** @type {string[]} */ args, /** @type {{ input?: string, twinOf?: () => any }} */ opts = {}) => {
    seen.push({ args, input: opts.input, twin: Boolean(opts.twinOf) });
    return args[0] === 'pr' ? `https://github.com/${SOURCE}/pull/7#issuecomment-5` : JSON.stringify({ data: { repository: { pr7: { title: 'T' } } } });
  };
  for (const runners of [{ gh: (/** @type {string[]} */ args, /** @type {string | undefined} */ input, /** @type {object | undefined} */ opts) => answer(args, { ...opts, input }) }, { sh: (/** @type {string} */ _, /** @type {string[]} */ args, /** @type {object | undefined} */ opts) => answer(args, opts) }]) {
    seen.length = 0;
    const { codeHost } = portsOf(sourceRepo(SOURCE), runners);
    value(codeHost.comment(7, 'the text'));
    assert.deepEqual(value(codeHost.prsOf([7], ['title'])).map(value), [{ title: 'T' }]);
    assert.equal(seen[0].input, 'the text');
    assert.ok(seen[1].args.some((a) => a.includes('repository(owner: "example-system", name: "trains")')), seen[1].args.join(' '));
    assert.ok(seen[1].twin, 'the REST form goes with it');
  }
});

// protects: the source's issues read of the product, a comment's text lost on its way, or the source given the product's board (unit)
test("[2906-a3c0cc] the chooser's tracker reads and writes the reference's own issues", () => {
  /** @type {{ args: string[], input?: string, twin: boolean }[]} */
  const seen = [];
  const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input, /** @type {{ twinOf?: () => any } | undefined} */ opts) => {
    seen.push({ args, input, twin: Boolean(opts?.twinOf) });
    if (args[0] === 'issue') return `https://github.com/${SOURCE}/issues/7#issuecomment-5`;
    return args[1] === 'graphql' ? JSON.stringify({ data: { repository: { i7: { title: 'T' } } } }) : '';
  };
  const env = { RT_BOARD_NUMBER: '4' };
  const { tracker } = portsOf(sourceRepo(SOURCE), { gh, env });
  assert.equal(value(tracker.comment(7, 'the text')).id, '5');
  assert.deepEqual(value(tracker.issuesOf([7], ['title'])).map(value), [{ title: 'T' }]);
  assert.deepEqual(value(tracker.comments(7)), []);
  assert.deepEqual([seen[0].args.slice(3, 5), seen[0].input], [['--repo', SOURCE], 'the text']);
  assert.ok(seen[1].twin && seen[1].args.some((a) => a.includes('repository(owner: "example-system", name: "trains")')), seen[1].args.join(' '));
  assert.ok(seen[2].args.some((a) => a.startsWith(`repos/${SOURCE}/issues/7/comments`)), seen[2].args.join(' '));
  const product = (/** @type {string} */ number) => portsOf(productRepo(), { gh, env: { RT_BOARD_NUMBER: number } }).tracker.board;
  assert.deepEqual([tracker.board === null, product('4') === null, product('none') === null], [true, false, true]);
});

// protects: the source's checks read as all registered from the product's workflow files, or no checks at all (unit)
test("[2906-a3c0cc] whether a pull request's checks have registered is read of its own repository, its workflow files too", () => {
  const sha = 'a'.repeat(40);
  /** @type {string[][]} */
  const calls = [];
  const files = { data: { repository: { object: { entries: [{ name: 'ci.yml', path: '.github/workflows/ci.yml', type: 'blob', object: { text: 'on: pull_request\n' } }] } } } };
  const gh = (/** @type {string[]} */ args) => {
    calls.push(args);
    if (args[0] === 'pr') return JSON.stringify({ headRefOid: sha, headRefName: 'b', baseRefName: 'main' });
    if (args[1] === 'graphql') return JSON.stringify(args.includes('owner=example-system') && args.includes('name=trains') ? files : { data: { repository: { object: null } } });
    return args.includes('--jq') ? 'a.txt' : '[]';
  };
  assert.equal(value(portsOf(sourceRepo(SOURCE), { gh }).ci.registration(7, sha)).state, 'incomplete');
  assert.deepEqual(calls.filter((c) => c.some((a) => a.includes('{owner}') || a.includes('{repo}'))), []);
});

// protects: another repository's read left with GraphQL alone where it is limited, or its REST form asking the checkout's (unit)
test("[2906-a3c0cc] another repository's calls keep their REST forms, which name it too", () => {
  const sha = 'a'.repeat(40);
  /** @type {string[][]} */
  const rest = [];
  const run = /** @type {any} */ ((/** @type {string} */ _, /** @type {string[]} */ args) => {
    if (args[0] !== 'api' || args[1] === 'graphql') throw Object.assign(new Error('Command failed'), { stderr: 'API rate limit exceeded' });
    rest.push(args);
    if (args[1].includes('/git/trees/')) return JSON.stringify({ truncated: false, tree: [] });
    if (/\/pulls\/7$/.test(args[1])) return JSON.stringify({ number: 7, state: 'open', title: 'T', merged: false, merged_at: null, head: { sha, ref: 'b' }, base: { ref: 'main', sha }, draft: false });
    return '[]';
  });
  const gh = (/** @type {string[]} */ args, /** @type {string | undefined} */ input, /** @type {object | undefined} */ opts) => ghRun(args, { ...opts, input, run, waits: [], onLimit: () => null, probe: false, limitDir: null, env: { ...process.env, RT_CODE_HOST_TRANSPORT: 'graphql-then-rest' } });
  assert.equal(value(portsOf(sourceRepo(SOURCE), { gh }).ci.registration(7, sha)).state, 'none');
  assert.ok(rest.some((a) => a[1] === `repos/${SOURCE}/git/trees/${sha}`), rest.join('\n'));
  assert.ok(rest.every((a) => a.some((x) => x.startsWith(`repos/${SOURCE}/`))), rest.join('\n'));
});

// protects: a repository taken for the checkout's where no product is configured, so its calls ask whatever folder they run in (unit)
test('[2906-a3c0cc] with no product configured, a call names its repository', () => {
  const { calls, gh } = recorded({ pr: 't' });
  const none = () => { throw new ConfigError('no product'); };
  value(githubPorts(sourceRepo(SOURCE), { gh }, none).codeHost.field(7, 'title'));
  assert.deepEqual(calls[0].slice(3, 5), ['--repo', SOURCE]);
});

// protects: a link written by the builder that is not the one a page, a push or the journal holds today (unit)
test("[2906-d5acff] each address is byte for byte today's", () => {
  const web = webOf(productRepo());
  const at = `https://github.com/${config().repo}`;
  assert.deepEqual(
    { ...web, issue: web.issue(12), pr: web.pr('7'), commit: web.commit('abc'), file: web.file('docs/a.md', 'main'), wiki: web.wiki('Home'), comment: web.comment(12, '34'), postComment: web.postComment(7) },
    { repository: at, clone: `${at}.git`, issue: `${at}/issues/12`, pr: `${at}/pull/7`, commit: `${at}/commit/abc`, file: `${at}/blob/main/docs/a.md`, wiki: `${at}/wiki/Home`, comment: `${at}/issues/12#issuecomment-34`, postComment: `https://api.github.com/repos/${config().repo}/issues/7/comments` },
  );
  assert.equal(config().repoUrl, at);
  assert.equal(webOf(sourceRepo(SOURCE)).clone, `https://github.com/${SOURCE}.git`);
});

// protects: a remote on another host read as GitHub's, or one repository written two ways read as two (unit)
test('[2906-d5acff] a remote is read into its host, owner and name, and parseRemote answers for GitHub alone', () => {
  const FORMS = ['https://HOST/o/r.git', 'https://HOST/o/r/', 'http://u:p@HOST/o/r', 'git@HOST:o/r.git', 'ssh://git@HOST/o/r'];
  for (const host of ['github.com', 'code.example']) for (const form of FORMS) {
    const address = form.replace('HOST', host);
    assert.deepEqual(remoteOf(` ${address}\n`), { host, owner: 'o', name: 'r' }, address);
    assert.deepEqual(parseRemote(address), host === 'github.com' ? { owner: 'o', name: 'r' } : null, address);
  }
  assert.deepEqual(remoteOf('http://localhost:3000/o/r')?.host, 'localhost:3000');
  for (const none of ['', null, undefined, '/srv/o/r.git', 'https://github.com/o', 'https://github.com/o/r/pull/1', 'git@github.com:/srv/r']) assert.deepEqual([remoteOf(none), parseRemote(none)], [null, null], String(none));
  for (const other of ['https://github.com.evil.example/o/r', 'https://github.com@evil.example/o/r', 'https://GITHUB.com/o/r', 'https://github.com:443/o/r', 'ssh://git@github.com:22/o/r']) assert.equal(parseRemote(other), null, other);
  assert.equal(ownRepository('git@code.example:O/r.git', ['https://code.example/o/r']), true);
  assert.equal(ownRepository('https://github.com/o/r', ['https://code.example/o/r']), false);
});

// protects: the car's token handed to another repository or another host (unit)
test("[2906-b2e26f] the car's identity serves its repository on its host alone", () => {
  const ask = (/** @type {string} */ host, /** @type {string} */ at, protocol = 'https') => credentialAnswer({ input: `protocol=${protocol}\nhost=${host}\npath=${at}\n`, repo: 'o/r', token: () => 'TOKEN' }).stdout;
  assert.match(ask('github.com', 'o/r.git'), /^password=TOKEN$/m);
  for (const [host, at, protocol] of [['code.example', 'o/r.git'], ['github.com', 'o/other.git'], ['github.com', 'o/r.git', 'http'], ['github.com:8443', 'o/r.git'], ['github.com', 'code.example/o/r']]) assert.equal(ask(host, at, protocol), 'quit=1\n', `${host}/${at}`);
  for (const url of ['https://code.example/o/r.git', 'git@code.example:o/r.git', 'https://github.com/o/other.git']) assert.match(pushRefusals({ url, lines: [], repo: 'o/r' })[0], /is not o\/r, the one repository/, url);
  assert.deepEqual(pushRefusals({ url: 'git@github.com:O/r.git', lines: [], repo: 'o/r' }), []);
  assert.deepEqual(['github.com/O/R', 'o/r.git', 'code.example/o/r', 'github.com/o'].map((text) => repoOf(text)), ['o/r', 'o/r', null, null]);
  const env = laneEnv({ base: {}, identity: { file: '/t', repo: 'o/r' }, token: 'TOKEN', home: '/h' });
  const pairs = Object.keys(env).filter((k) => k.startsWith('GIT_CONFIG_KEY_')).map((k) => [env[k], env[k.replace('KEY', 'VALUE')]]);
  assert.deepEqual(pairs.filter(([k]) => k.startsWith('url.')), [['url.https://github.com/.insteadOf', 'git@github.com:'], ['url.https://github.com/.insteadOf', 'ssh://git@github.com/']]);
  assert.equal(env.GH_HOST, 'github.com');

  const theirs = /** @type {Adapter} */ ({ ...chosenHost(), host: 'code.example', origin: 'https://code.example/', ssh: ['git@code.example:'], car: { ...chosenHost().car, user: 'their-user', env: ({ token }) => ({ CE_TOKEN: token }) } });
  const askThem = (/** @type {string} */ host, /** @type {string} */ at) => credentialAnswer({ input: `protocol=https\nhost=${host}\npath=${at}\n`, repo: 'o/r', host: theirs, token: () => 'TOKEN' }).stdout;
  assert.equal(askThem('code.example', 'o/r.git'), 'username=their-user\npassword=TOKEN\n');
  for (const [host, at] of [['github.com', 'o/r.git'], ['code.example', 'o/other.git']]) assert.equal(askThem(host, at), 'quit=1\n', `${host}/${at}`);
  assert.deepEqual(['https://code.example/o/r.git', 'https://github.com/o/r.git'].map((url) => pushRefusals({ url, lines: [], repo: 'o/r', host: 'code.example' }).length), [0, 1]);
  const lane = laneEnv({ base: {}, identity: { file: '/t', repo: 'o/r', host: theirs }, token: 'TOKEN', home: '/h' });
  assert.deepEqual([lane.CE_TOKEN, lane.GH_TOKEN, Object.values(lane).includes('url.https://code.example/.insteadOf')], ['TOKEN', undefined, true]);
});

// protects: the trial's wrong host, chosen by a text a comment only quotes (unit)
test("[2906-4f3998] a comment on the product's issue that names the source and its addresses stays on the product's host", () => {
  const { ref, tracker, hosts } = second();
  const body = `See ${webOf(sourceRepo(SOURCE)).issue(1968)}, ${SOURCE}#1968, --repo ${SOURCE} and git@github.com:${SOURCE}.git`;
  value(portsOf(ref, { gh: () => assert.fail('GitHub was asked') }, hosts).tracker.comment(1, body));
  assert.deepEqual(value(tracker.comments(1)).map((c) => c.body), [body]);
});

// protects: a tool stopped by its host's limit that shows no stop, where its caller says no words of the host's (integration)
test('a limit with no words of its host still stands as a stop', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'port-host-2906-stop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stop = limitStop({}, { dir, tool: 'signal.mjs' });
  assert.equal(standingStops(dir)[0].what, "the code host's limit holds signal.mjs");
  stop?.clear();
  assert.deepEqual(standingStops(dir), []);
});
