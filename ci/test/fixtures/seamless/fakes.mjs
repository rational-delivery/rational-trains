//   node fakes.mjs <gh|claude|gcloud|systemctl|crontab|curl> <its arguments>        (bin/<tool> runs it)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { catalog } from '../../../../lib/plugin-settings.mjs';
import { commitAnswer } from '../gh-answers.mjs';

const hub = String(process.env.SEAMLESS_HUB);
const [tool, ...a] = process.argv.slice(2);
fs.appendFileSync(path.join(hub, 'calls.log'), `${tool} ${a.join(' ')}\n`);
const opt = (/** @type {string} */ n) => a[a.indexOf(n) + 1];
const done = (out = '') => {
  process.stdout.write(out);
  process.exit(0);
};
const fail = (/** @type {string} */ why) => {
  process.stderr.write(`${why}\n`);
  process.exit(1);
};
const bare = (/** @type {string} */ repo) => path.join(hub, `${repo}.git`);
const git = (/** @type {string} */ repo, /** @type {string[]} */ ...args) => execFileSync('git', ['--git-dir', bare(repo), ...args], { encoding: 'utf8' });
const json = (/** @type {string} */ file, /** @type {any} */ fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);
const write = (/** @type {string} */ file, /** @type {any} */ value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

/** The object, or the one value `--jq .<path>` names. @param {Record<string, any>} value */
const answer = (value) => done(a.includes('--jq') ? `${opt('--jq').slice(1).split('.').reduce((v, k) => v?.[k], value) ?? ''}\n` : JSON.stringify(value));

const API = /** @type {const} */ ([
  [/^repos\/(.+?)\/git\/matching-refs\/tags\/v$/, (/** @type {string[]} */ m) => git(m[1], 'for-each-ref', '--format=%(refname)', 'refs/tags/v*')],
  [/^repos\/(.+?)\/contents\/CHANGELOG\.md\?ref=(.+)$/, (/** @type {string[]} */ m) => git(m[1], 'show', `${m[2]}:CHANGELOG.md`)],
  [/^repos\/(.+?)\/commits\/refs\/tags\/(.+)$/, (/** @type {string[]} */ m) => { const sha = git(m[1], 'rev-parse', `${m[2]}^{commit}`); return opt('--jq') === '.sha' ? sha : commitAnswer(sha); }],
  [/^repos\/.+?\/milestones\?/, () => (a.includes('length') ? '0\n' : '')],
  [/^repos\/([^/]+)\/([^/]+)$/, (/** @type {string[]} */ [, login, name]) => (a.includes('.full_name') ? `${login}/${name}\n` : JSON.stringify({ name, html_url: `https://github.com/${login}/${name}`, visibility: 'private', owner: { login, type: 'User' } }))],
]);
/** #1046: the signal reads an empty board, so the health check's dry run reads it; over REST (#2216). @param {string} url */
const board = (url) => (url.startsWith('search/issues?') ? JSON.stringify(a.includes('--slurp') ? [{ total_count: 0, incomplete_results: false, items: [] }] : { total_count: 0, incomplete_results: false, items: [] }) : /^users\/[^/]+$/.test(url) ? JSON.stringify({ type: 'User' }) : /projectsV2\/\d+\/(fields|items)\?|labels=blocks-trains|\/sub_issues\?/.test(url) ? (a.includes('--jq') ? '[]' : '[[]]') : null);

/** #2311: the title searches, the board's items and a train's cars, metadata alone, empty. */
const EMPTY = [
  ['search(query:', '{"data":{"search":{"issueCount":0,"pageInfo":{"hasNextPage":false},"nodes":[]}}}'],
  ['on ProjectV2 { items(', '{"data":{"node":{"items":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}'],
  ['subIssues(first:', '{"data":{"repository":{"issue":{"repository":{"nameWithOwner":"o/r"},"subIssues":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}}'],
];
const metadata = () => EMPTY.find(([q]) => a.some((x) => x.includes(q)))?.[1] ?? null;

function release() {
  const all = path.join(hub, `${opt('--repo')}.releases`);
  const releases = path.join(all, String(a[2]));
  if (a[1] === 'list') done(JSON.stringify(fs.existsSync(all) ? fs.readdirSync(all).map((tagName) => ({ tagName })) : []));
  if (a[1] === 'edit') done();
  if (a[1] === 'create') {
    git(opt('--repo'), 'rev-parse', '--verify', '-q', `refs/tags/${a[2]}`);
    fs.mkdirSync(releases, { recursive: true });
    for (const file of a.filter((x) => path.isAbsolute(x))) fs.copyFileSync(file, path.join(releases, path.basename(file)));
    done();
  }
  if (!fs.existsSync(releases)) fail('release not found');
  if (a[1] === 'view') done(JSON.stringify({ isDraft: false, isImmutable: true, assets: fs.readdirSync(releases).map((name) => ({ name })) }));
  const wanted = a.filter((_, i) => a[i - 1] === '--pattern');
  for (const name of fs.readdirSync(releases).filter((f) => !wanted.length || wanted.includes(f))) fs.copyFileSync(path.join(releases, name), path.join(opt('--dir'), name));
  done();
}

/** @param {{ repo: string, head: string, base: string, title: string, state: string, merge?: string }} pr @param {number} number */
const shown = (pr, number) => ({ number, title: pr.title, state: pr.state, url: `https://github.com/${pr.repo}/pull/${number}`, headRefName: pr.head, baseRefName: pr.base, headRefOid: git(pr.repo, 'rev-parse', pr.head).trim(), mergeCommit: pr.merge ? { oid: pr.merge } : null, closingIssuesReferences: [] });

/** @param {Parameters<typeof shown>[0]} pr @param {number} number @param {() => void} save */
function pull(pr, number, save) {
  if (a[1] === 'view') answer(shown(pr, number));
  if (a[1] !== 'merge') return;
  if (a.includes('--match-head-commit') && opt('--match-head-commit') !== shown(pr, number).headRefOid) fail('Head branch was modified. Review and try the merge again.');
  const at = fs.mkdtempSync(path.join(hub, 'merge-'));
  execFileSync('git', ['clone', '-q', '-b', pr.base, bare(pr.repo), at]);
  execFileSync('git', ['-C', at, 'merge', '-q', '--no-ff', '-m', `Merge ${pr.head}`, `origin/${pr.head}`]);
  execFileSync('git', ['-C', at, 'push', '-q', 'origin', pr.base]);
  fs.rmSync(at, { recursive: true, force: true });
  Object.assign(pr, { state: 'MERGED', merge: git(pr.repo, 'rev-parse', pr.base).trim() });
  save();
  done();
}

/** As gh's own: the pull requests of the repository named, by number or by branch. */
function pullRequest() {
  const pulls = path.join(hub, 'pulls.json');
  const list = json(pulls, []);
  const named = ['-R', '--repo'].find((n) => a.includes(n));
  const repo = named && opt(named);
  if (a[1] === 'create') {
    list.push({ repo, head: opt('--head'), base: a.includes('--base') ? opt('--base') : 'main', title: opt('--title'), state: 'OPEN' });
    write(pulls, list);
    done(`https://github.com/${repo}/pull/${list.length}\n`);
  }
  const at = list.findIndex((p, i) => (!repo || p.repo === repo) && (String(i + 1) === a[2] || p.head === a[2]));
  if (at >= 0) pull(list[at], at + 1, () => write(pulls, list));
  if (a[1] === 'view') fail(`no pull requests found for branch "${a[2]}"`);
}

/** The hub's issues.json: each number's body, or its fields. */
function issue() {
  const kept = json(path.join(hub, 'issues.json'), {})[String(a[2])];
  if (a[1] === 'comment') done();
  if (a[1] !== 'view' || kept == null) return;
  const fields = { url: `https://github.com/example-owner/example-repo/issues/${a[2]}`, labels: [], ...(typeof kept === 'string' ? { body: kept } : kept) };
  opt('--json').split(',').some((name) => name in fields) ? answer(fields) : done();
}

function gh() {
  const route = a[0] === 'api' ? (a.find((x) => x.startsWith('repos/')) ?? '') : '';
  for (const [pattern, answer] of API) {
    const m = pattern.exec(route);
    if (m) done(answer(m));
  }
  const empty = a[0] === 'api' ? (board(a.find((x, i) => i > 0 && !x.startsWith('-')) ?? '') ?? metadata()) : null;
  if (empty != null) done(empty);
  if (a[0] === 'release') release();
  if (a[0] === 'label' && a[1] === 'list') done('[]\n');
  if (a[0] === 'pr') pullRequest();
  if (a[0] === 'issue') issue();
  fail(`the fake gh has no ${a.join(' ')}`);
}

function claude() {
  const cat = catalog();
  const account = process.env.CLAUDE_CONFIG_DIR || path.join(String(process.env.HOME), '.claude');
  const [known, installed] = ['known_marketplaces.json', 'installed.json'].map((f) => path.join(account, 'plugins', f));
  const said = a.slice(0, 3).join(' ');
  if (said === 'plugin list --json') done(JSON.stringify(fs.existsSync(installed) ? [{ id: cat.key, scope: 'user', enabled: true, ...json(installed, {}) }] : []));
  if (said === 'plugin marketplace remove') done(write(known, {}));
  if (said === 'plugin marketplace add') {
    const [repo, ref] = String(a[3]).split('@');
    done(write(known, { [cat.marketplace]: { source: { source: 'github', repo, ref } } }));
  }
  if (a[0] === 'plugin' && a[1] === 'install') done(write(installed, { version: String(json(known, {})[cat.marketplace]?.source?.ref).slice(1) }));
  fail('Not logged in');
}

if (tool === 'gh') gh();
if (tool === 'claude') claude();
if (tool === 'gcloud') fail('the fake gcloud: no account here');
if (tool === 'curl') done(void fs.appendFileSync(path.join(hub, 'pushes.log'), `${fs.readFileSync(0, 'utf8')}\n`));
if (tool === 'crontab' && a[0] === '-l') done(fs.readFileSync(path.join(String(process.env.HOME), 'crontab'), 'utf8'));
done();
