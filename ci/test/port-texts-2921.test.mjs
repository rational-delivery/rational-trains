import { NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { treeFiles } from '../../lib/boundary.mjs';
import { compared, listed, placesIn } from '../../lib/code-host/outside.mjs';
import { ENV_FILE, REPO_ROOT } from '../../lib/settings.mjs';
import { shippedReader, universe } from '../../lib/taboo.mjs';
import { ghRepos, hostArgs, hostRefusal } from '../../train/car-identity.mjs';
import { formRefusal, main } from '../../train/host.mjs';
import { copySystem } from './fixtures/product.mjs';

const GITHUB = 'github.com';
const ROUTE = 'repos/{owner}/{repo}/issues/7';
const CATEGORIES = 'query($o:String!,$r:String!){repository(owner:$o,name:$r){id discussionCategories(first:25){nodes{id name}}}}';
const CREATE = 'mutation($repo:ID!,$cat:ID!,$title:String!,$body:String!){createDiscussion(input:{repositoryId:$repo,categoryId:$cat,title:$title,body:$body}){discussion{id url}}}';

/** What gh printed of each form the texts use: its output, its messages, its exit. */
const RECORDED = [
  [['issue', 'view', '7'], 'title:\tA car\nstate:\tOPEN\n--\nthe body\n'],
  [['issue', 'view', '7', '--json', 'title,body,labels,milestone,state'], '{"body":"b\\r\\n","labels":[],"milestone":null,"state":"OPEN","title":"A car"}\n'],
  [['issue', 'view', '7', '--json', 'body', '--jq', '.body'], 'the body\n\n'],
  [['issue', 'view', '9999'], '', 'GraphQL: Could not resolve to an issue or pull request with the number of 9999. (repository.issue)\n', 1],
  [['issue', 'list', '--state', 'open', '--search', 'in:title "Autopilot"', '--limit', '50', '--json', 'number,title'], '[]\n'],
  [['issue', 'create', '--title', 'T', '--body-file', 'draft.md', '--label', 'P2'], 'https://tracker.example/issues/8\n'],
  [['issue', 'close', '7'], '', '✓ Closed issue o/r#7 (A car)\n'],
  [['pr', 'list', '--state', 'merged', '--search', 'merged:>=2026-12-29', '--json', 'number'], '[{"number":3}]\n'],
  [['pr', 'create', '--draft', '--base', 'main', '--title', 'T', '--body', 'see https://elsewhere.example/a'], 'https://tracker.example/pull/9\n', 'Warning: 1 uncommitted change\n'],
  [['pr', 'edit', '9', '--base', 'train/0.8.15'], 'https://tracker.example/pull/9\n'],
  [['pr', 'ready', '9'], '', '✓ Pull request o/r#9 is marked as "ready for review"\n'],
  [['pr', 'checks', '9'], 'test\tpending\t0\t\t\n', '', 8],
  [['pr', 'merge', '9', '--merge'], ''],
  [['project', 'item-add', '2', '--owner', 'o', '--url', `https://${GITHUB}/o/r/issues/8`], ''],
  [['api', ROUTE, '--jq', '.id'], '7393181442\n'],
  [['api', '-X', 'POST', `${ROUTE}/sub_issues`, '-F', 'sub_issue_id=7393181442'], '{"id":1}'],
  [['api', `${ROUTE}/none`], '{"message":"Not Found","status":"404"}', 'gh: Not Found (HTTP 404)\n', 1],
  [['api', 'graphql', '-f', `query=${CATEGORIES}`, '-f', 'o=o', '-f', 'r=r'], '{"data":{}}'],
  [['api', 'graphql', '-f', `query=${CREATE}`, '-f', 'repo=R', '-f', 'cat=C', '-f', 'title=T', '-F', 'body=@discussion.md'], '{"data":{"createDiscussion":{}}}'],
];

/** The command over a runner that answers what was recorded. */
function ran(args, { answer = ['', '', 0], ...io } = {}) {
  const calls = [];
  const said = { out: '', err: '' };
  const spawn = (cmd, argv, opts) => {
    calls.push({ cmd, argv, opts });
    const [stdout, stderr = '', status = 0] = answer;
    return { status, stdout, stderr };
  };
  const code = main(args, { repo: 'o/r', spawn, env: { ...process.env, GH_REPO: 'someone/else', GH_HOST: 'elsewhere.example' }, out: (t) => { said.out += t; }, err: (t) => { said.err += t; }, ...io });
  return { code, calls, ...said };
}

// protects: an agent that reads another answer than gh's, or another repository than the deployment's (unit)
test('[2921-8ab9b0] each form the texts use answers byte for byte as gh does, for the deployment\'s repository', () => {
  for (const [args, stdout, stderr = '', status = 0] of RECORDED) {
    const r = ran(args, { answer: [stdout, stderr, status] });
    const what = args.slice(0, 3).join(' ');
    assert.deepEqual([r.out, r.err, r.code], [stdout, stderr, status], what);
    assert.deepEqual(r.calls.map((c) => [c.cmd, c.argv]), [['gh', args]], what);
    assert.deepEqual([r.calls[0].opts.env.GH_REPO, r.calls[0].opts.env.GH_HOST], ['o/r', GITHUB], what);
  }
});

test("[2921-8ab9b0] stdin is gh's own, whatever form reads it, and a REST answer reads as gh's", () => {
  assert.deepEqual(ran(['api', ROUTE, '-iF=body=@-']).calls[0].opts.stdio, ['inherit', 'pipe', 'pipe']);
  const rest = ran(['issue', 'view', '7', '--json', 'title', '--jq', '.title'], { host: { host: GITHUB, runner: () => 'A car' } });
  assert.equal(rest.out, 'A car\n');
  const spawn = (_cmd, argv) => {
    const over = argv[1] === 'graphql' || argv[0] === 'issue' ? { status: 1, stdout: '', stderr: 'API rate limit exceeded' } : null;
    const comment = { id: 1, node_id: 'C', user: { login: 'me' }, author_association: 'OWNER', body: 'said', created_at: '', updated_at: '', html_url: `https://${GITHUB}/o/r/issues/7#issuecomment-1`, reactions: {}, minimized: null };
    const stdout = argv.includes('user') ? 'me\n' : argv.some((a) => a.includes('/comments')) ? JSON.stringify(comment) : JSON.stringify({ number: 7, comments: 1 });
    return over ?? { status: 0, stdout, stderr: '' };
  };
  const turned = ran(['issue', 'view', '7', '--json', 'comments'], { spawn });
  assert.equal(JSON.parse(turned.out || '{}').comments?.[0].viewerDidAuthor, true, turned.err);
  const missing = ran(['issue', 'view', '7'], { spawn: () => ({ status: null, error: new Error('spawnSync gh ENOENT') }) });
  assert.deepEqual([missing.code, missing.err], [1, 'host: spawnSync gh ENOENT\n']);
});

// protects: a form or a host the command does not have reaching the deployment's repository all the same (unit)
test('[2921-efc0f6] a form the host does not have is refused by name and nothing is sent', () => {
  for (const [args, name] of [
    [['repo', 'delete', 'o/r'], '"repo" is no form'], [['issue', 'transfer', '7', 'o/x'], '"issue transfer" is no form'], [['pr', '--body', 'x', 'merge'], '"pr --body" is no form'], [['issue'], '"issue" is no form'],
    [['api'], '"api" is no form'], [[], '"" is no form'], [['constructor', 'x'], '"constructor" is no form'],
    [['issue', 'view', '7', '-R', 'forge.example/o/r'], '"forge.example/o/r" is on another host'], [['pr', 'view', 'https://forge.example/o/r/pulls/7'], 'is on another host'],
    [['api', ROUTE, '--hostname', 'forge.example'], '"forge.example" is on another host'], [['api', 'https://forge.example/repos/o/r'], 'is on another host'],
  ]) {
    const r = ran(args);
    assert.deepEqual([r.code, r.calls, r.out], [64, [], ''], args.join(' '));
    assert.ok(r.err.startsWith('host: refused: ') && r.err.includes(name) && r.err.endsWith('nothing was sent\n'), r.err);
  }
  assert.equal(ran(['issue', 'view', '7', '-R', `${GITHUB}/a/b`]).code, 0, 'another repository of the same host, by its name');
});

// protects: a zip or an image that reaches an agent changed, with exit 0 (unit)
test('[2955-807b21] bytes that are no UTF-8 come out as they went in', () => {
  const bytes = Buffer.from('ff80fe00504b0a', 'hex');
  const out = [];
  const code = main(['api', 'repos/o/r/actions/artifacts/1/zip'], { repo: 'o/r', spawn: (_cmd, _argv, opts) => ({ status: 0, stdout: opts.encoding ? bytes.toString(opts.encoding) : bytes, stderr: Buffer.from('') }), out: (t) => out.push(Buffer.from(t)), err: () => {} });
  assert.deepEqual([code, Buffer.concat(out).toString('hex')], [0, bytes.toString('hex')]);
  const twin = { host: GITHUB, runner: (_args, _input, { run }) => run('cat', [], { encoding: 'utf8', input: '{"body":"é"}' }) };
  const sent = ran(['issue', 'comment', '7', '--body', 'é'], { host: twin, spawn: spawnSync });
  assert.deepEqual([sent.code, sent.out, sent.err], [0, '{"body":"é"}', ''], "a REST twin's body, by the real spawn");
});

// protects: a password or a token of an address kept in a log or a transcript by the line that refuses it (unit)
test('[2955-646df9] a refusal names an address without its user, its password and its query', () => {
  const SECRETS = /user|s3cret|t0ken/;
  for (const [args, shown] of [
    [['api', 'https://user:s3cret@forge.example/repos/a/b?access_token=t0ken#t0ken'], '"https://forge.example/repos/a/b"'],
    [['api', 'https:/user:s3cret@forge.example/repos/a/b'], '"https://forge.example/repos/a/b"'],
    [['issue', 'view', `https://user:${'s3cret'.repeat(20)}@forge.example/a/b/issues/7`], '"https://forge.example/a/b/issues/7"'],
    [['issue', 'view', '7', '-R', 'user:s3cret@forge.example/a/b'], '"forge.example/a/b"'],
    [['issue', 'view', '7', '-R=https://t0ken@forge.example/a/b'], '"https://forge.example/a/b"'],
    [['issue', 'view', 'https://user:s3cret@forge.example/a/b/issues/7?t0ken'], '"https://forge.example/a/b/issues/7"'],
  ]) {
    for (const said of [ran(args).err, hostRefusal(args, 'o/r') ?? 'passed']) {
      assert.ok(said.includes(shown), said);
      assert.doesNotMatch(said, SECRETS);
    }
  }
  for (const said of [ran(['issue', 'https://user:s3cret@forge.example/a?t0ken']).err, ran(['https://user:s3cret@forge.example/a']).err, hostRefusal(['api', 'https://user:s3/cret@forge.example/a'], 'o/r'), hostRefusal(['api', '-XPOST', `https://user:s3cret@api.${GITHUB}/repos/o/r/git/refs?t0ken`], 'o/r')]) assert.doesNotMatch(said ?? 'user', /user|s3|cret|t0ken/);
});

const TEXTS = /^(?:skills\/|\.claude\/skills\/|instructions\/|prompts\/|\.github\/ISSUE_TEMPLATE\/|public\/|README\.md$|AGENTS\.md$)/;

// protects: a text that sends an agent to one host whatever the deployment's is, or to a form that is refused (unit)
test('[2921-39e401] no text an agent reads names gh but the listed exceptions, and each form a text names is there', () => {
  const read = shippedReader(REPO_ROOT);
  const files = universe(treeFiles(REPO_ROOT)).filter(({ rel }) => TEXTS.test(rel));
  assert.ok(files.length > 30, `${files.length} texts`);
  assert.deepEqual(compared(placesIn(files, read), listed()).strays.map((p) => `${p.file}:${p.at} ${p.text}`), []);
  const named = files.flatMap(({ file, rel }) => [...read(file).matchAll(/train\/host\.mjs ([a-z]+)\s+([a-zA-Z/{-][^\s`]*)/g)].map((m) => [rel, m[1], m[2]]));
  assert.ok(named.length > 30, `${named.length} forms`);
  for (const [rel, noun, verb] of named) assert.equal(formRefusal([noun, verb], GITHUB), null, `${rel}: ${noun} ${verb}`);
});

const REFUSED = [
  [['issue', 'view', '7', '-R', 'a/b'], /names "a\/b", not o\/r/], [['pr', 'create', '--repo=a/b'], /"a\/b"/], [['api', 'repos/a/b/issues'], /"repos\/a\/b\/issues"/], [['api', `https://api.${GITHUB}/repos/a/b`], /not o\/r/],
  [['api', 'repos/{owner}/{repo}/../../a/b'], /not o\/r/], [['api', 'user'], /"user"/], [['issue', 'view', `https://${GITHUB}/a/b/issues/7`], /not o\/r/], [['issue', 'create', `--parent=https://${GITHUB}/a/b/issues/7`], /not o\/r/],
  [['issue', 'view', '7', '-R', 'forge.example/o/r'], /"forge\.example\/o\/r"/], [['api', ROUTE, '--hostname', 'forge.example'], /"forge\.example"/], [['pr', 'view', 'https://forge.example/o/r/pull/7'], /not o\/r/], [['api', 'https://['], /not o\/r/],
  [['pr', 'merge', '7'], /^host\.mjs pr merge: the merge is the conductor's/], [['-R', 'o/r', 'pr', 'merge', '7'], /an option before the command/], [['pr', '--body', 'x', 'merge', '7'], /an option before the command/], [['api', '-X', 'PUT', 'repos/{owner}/{repo}/pulls/7/merge'], /a ref or a merge/],
  [['api', 'repos/{owner}/{repo}/git/refs', '-f', 'ref=refs/heads/main'], /a ref or a merge/], [['api', '-XDELETE', ROUTE], /deletes nothing/],
  [['api', 'graphql', '-f', `query=${CREATE}`], /with a mutation/], [['api', 'graphql', '-f', 'query={viewer{login}}'], /can name any repository/],
  [['project', 'item-add', '2'], /project: not a car's/], [['release', 'create', 'v1'], /release: not a car's/], [['workflow', 'run', 'x'], /workflow: not a car's/],
];
const PASSED = [
  ['issue', 'view', '7'], ['issue', 'view', '7', '-R', 'O/R'], ['issue', 'view', `https://${GITHUB}/o/r/issues/7`], ['pr', 'create', '--title', 'T', '--body', `https://${GITHUB}/a/b`], ['issue', 'close', '7', '-c', 'https://forge.example/a/b'],
  ['api', ROUTE, '--jq', '.id'], ['api', 'repos/o/r/issues/7/comments', '-F', 'body=@b.md'], ['api', 'rate_limit'], ['pr', 'comment', '7', '--body-file', 'b.md'],
];

// protects: a car that reaches past its one repository, or does the conductor's work, through the command its brief names (unit)
test('[2921-46b7ca] with the car\'s identity on, what is not the car\'s is refused, and its own work passes', () => {
  for (const [args, why] of REFUSED) assert.match(hostRefusal(args, 'o/r') ?? 'passed', why, args.join(' '));
  for (const args of PASSED) assert.equal(hostRefusal(args, 'o/r'), null, args.join(' '));
  const at = (...command) => hostArgs(command, '/work');
  for (const command of [['node', 'rational-trains/train/host.mjs'], [process.execPath, '/any/train/host.mjs'], ['env', 'A=1', 'node', 'train/host.mjs'], ['./train/host.mjs'], ['node', 'train/lane-run.mjs', '--', 'node', 'train/host.mjs']]) assert.deepEqual(at(...command, 'pr', 'merge'), ['pr', 'merge'], command.join(' '));
  assert.deepEqual(hostArgs(['node', 'host.mjs', 'api'], '/work/train'), ['api']);
  assert.throws(() => at('node', '--no-warnings', 'train/host.mjs', 'pr', 'merge'), /node options before host\.mjs/);
  for (const command of [['git', 'add', 'train/host.mjs'], ['node', 'ci/x.mjs', 'train/host.mjs'], ['node', 'lib/host.mjs'], ['gh', 'pr', 'view']]) assert.equal(at(...command), null, command.join(' '));
});

// protects: another repository, or another host, reached by a car through a switch glued before -R (unit)
test('[2955-4618ab] a repository named in a bunch of short options is refused, and a text that holds an R is none', () => {
  for (const args of [['-cR', 'a/b'], ['-cRa/b'], ['-wcRa/b'], ['-cR', 'forge.example/o/r'], ['-cRforge.example/o/r'], ['-cR=a/b'], ['-R='], ['-cR']]) assert.match(hostRefusal(['issue', 'view', '7', ...args], 'o/r') ?? 'passed', /^host\.mjs names .* not o\/r/, args.join(' '));
  assert.match(ran(['issue', 'view', '7', '-cRforge.example/o/r']).err, /"forge\.example\/o\/r" is on another host/);
  for (const command of ['pr merge 7 -dmR', 'pr review 7 -aR', 'pr create -dfR', 'a-new-one x -zR']) assert.deepEqual(ghRepos([...command.split(' '), 'a/b']), ['a/b'], command);
  const TEXT = ['issue comment 7 -bRelease', 'issue close 7 -cRejected', 'issue close 7 -rRe', 'pr create -dtRelease', 'pr create -rRobert', 'pr list -dSRed', 'pr diff 7 -eREADME.md', 'api x -iXR', 'api x -fRed=1', 'issue view 7 -cqR', 'issue view 7 -cR o/r', 'issue view 7 -R=o/r'];
  for (const command of TEXT) assert.deepEqual(ghRepos(command.split(' ')).filter((r) => r !== 'o/r'), [], command);
  assert.deepEqual(ghRepos(['issue', 'comment', '7', '--body', '- Review done']), []);
});

/** A product's checkout that holds the system, a car's worktree, and a gh that keeps what it is called with. */
function box(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'texts-2921-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const checkout = path.join(dir, 'checkout');
  copySystem(path.join(checkout, 'rational-trains'));
  const [bin, home, token, log] = ['bin', 'home', 'token', 'gh.log'].map((name) => path.join(dir, name));
  for (const each of [bin, home]) fs.mkdirSync(each);
  fs.writeFileSync(token, 'x'.repeat(40), { mode: 0o600 });
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$GH_REPO $*" >> '${log}'\necho answered\n`, { mode: 0o755 });
  const names = Object.entries(NAMES_ENV).map(([k, v]) => `${k}="${v}"\n`).join('');
  spawnSync('git', ['init', '-q', checkout]);
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, TMPDIR: dir };
  const started = (identity, ...command) => {
    fs.writeFileSync(path.join(checkout, ENV_FILE), names + (identity ? `RT_CAR_TOKEN_FILE="${token}"\n` : ''));
    const r = spawnSync(process.execPath, ['rational-trains/train/car-identity.mjs', 'run', '--', ...command], { cwd: checkout, env, encoding: 'utf8' });
    const sent = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    fs.rmSync(log, { force: true });
    return { code: r.status, out: r.stdout, err: r.stderr, sent };
  };
  return { started, run: (identity, ...args) => started(identity, 'node', 'rational-trains/train/host.mjs', ...args) };
}

// protects: a refusal said only after the call was made, and a lane without the identity that is now refused (process)
test('[2921-46b7ca] through car-identity.mjs run a read and a pull request go out, a refused command never does, and off it changes nothing', (t) => {
  const { run, started } = box(t);
  assert.deepEqual(run(true, 'issue', 'view', '7'), { code: 0, out: 'answered\n', err: '', sent: `${REPO} issue view 7\n` });
  assert.deepEqual(run(true, 'pr', 'create', '--title', 'T', '--body', 'B'), { code: 0, out: 'answered\n', err: '', sent: `${REPO} pr create --title T --body B\n` });
  const merge = run(true, 'pr', 'merge', '7');
  assert.deepEqual([merge.code, merge.sent, merge.err], [1, '', "car identity: refused: host.mjs pr merge: the merge is the conductor's, through the queue\n"]);
  const named = started(true, 'gh', 'issue', 'view', '7', '-R', `https://s3cret@${GITHUB}/a/b`);
  assert.deepEqual([named.code, named.sent, named.err], [1, '', `car identity: refused: gh names "https://${GITHUB}/a/b", not ${REPO}, the one repository this car's identity serves\n`], '[2955-646df9]');
  assert.deepEqual(run(false, 'pr', 'merge', '7'), { code: 0, out: 'answered\n', err: '', sent: `${REPO} pr merge 7\n` });
});
