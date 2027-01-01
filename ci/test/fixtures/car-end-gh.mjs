// SMOKE_GITHUB=<github.json> SMOKE_GH_LOG=<file> node car-end-gh.mjs <gh's arguments>
// One repository's issues, PRs and comments, kept in the JSON file so a later call reads what an earlier one wrote.
import fs from 'node:fs';

const args = process.argv.slice(2);
const file = String(process.env.SMOKE_GITHUB);
/** @type {{ issues: Record<string, any>, prs: Record<string, any>, comments: { id: number, issue: number, body: string }[] }} */
const github = JSON.parse(fs.readFileSync(file, 'utf8'));
const input = args.includes('-') ? fs.readFileSync(0, 'utf8') : null;
fs.appendFileSync(String(process.env.SMOKE_GH_LOG), `${JSON.stringify({ args, input })}\n`);

const REPO = `${process.env.RT_REPO_OWNER}/${process.env.RT_REPO_NAME}`;
const URL = `https://github.com/${REPO}`;
const repository = { nameWithOwner: REPO };
/** @param {unknown} value @returns {never} */
const answer = (value) => {
  process.stdout.write(typeof value === 'string' ? value : `${JSON.stringify(value)}\n`);
  process.exit(0);
};
/** @returns {never} */
const saved = (/** @type {unknown} */ value) => {
  fs.writeFileSync(file, JSON.stringify(github, null, 2));
  answer(value);
};
const option = (/** @type {string} */ name) => {
  const at = args.indexOf(name);
  return at < 0 ? null : args[at + 1];
};
/** @type {Record<string, string>} */
const vars = {};
args.forEach((a, i) => {
  if ((a === '-F' || a === '-f') && /^\w+=/.test(args[i + 1] ?? '')) vars[args[i + 1].split('=')[0]] = args[i + 1].slice(args[i + 1].indexOf('=') + 1);
});

const issue = (/** @type {number} */ n) => github.issues[String(n)] ?? null;
const issueNode = (/** @type {any} */ i) =>
  i && {
    number: i.number,
    repository,
    title: i.title,
    state: i.state ?? 'OPEN',
    url: `${URL}/issues/${i.number}`,
    createdAt: '2026-11-04T08:00:00Z',
    body: i.body ?? '',
    parent: i.parent ? { number: i.parent, repository, body: issue(i.parent)?.body ?? '' } : null,
    subIssues: { totalCount: (i.cars ?? []).length, pageInfo: { hasNextPage: false, endCursor: null }, nodes: (i.cars ?? []).map((/** @type {number} */ c) => ({ number: c, repository, title: issue(c)?.title, state: issue(c)?.state ?? 'OPEN' })) },
  };
const prNode = (/** @type {any} */ p) =>
  p && {
    ...p,
    url: `${URL}/pull/${p.number}`,
    closingIssuesReferences: { nodes: (p.closes ?? []).map((/** @type {number} */ n) => issueNode(issue(n))) },
    commits: { nodes: [{ commit: { oid: p.headRefOid, committedDate: p.createdAt } }] },
  };
const comment = (/** @type {number} */ n, /** @type {string} */ body) => {
  const id = 1000 + github.comments.length;
  github.comments.push({ id, issue: n, body });
  saved(`${URL}/issues/${n}#issuecomment-${id}\n`);
};

const [noun, verb] = args;
const rest = noun === 'api' ? String(args.find((a, i) => i > 0 && !a.startsWith('-') && !/^\w+=/.test(a) && !['-X', '-f', '-F', '--jq'].includes(args[i - 1]))) : '';
if (noun === 'repo' && verb === 'view') answer({ owner: { login: process.env.RT_REPO_OWNER }, name: process.env.RT_REPO_NAME, url: URL });
if (noun === 'api' && rest === 'user') answer(option('--jq') ? 'smoke\n' : { id: 1, login: 'smoke' });
if (noun === 'api' && rest === 'graphql') {
  const q = vars.query ?? '';
  if (/pullRequest\(number: \$pr\)/.test(q)) answer({ data: { repository: { pullRequest: prNode(github.prs[vars.pr]) } } });
  const inline = /issue\(number: (\d+)\)/.exec(q)?.[1];
  if (inline || /issue\(number: \$(issue|n)\)/.test(q)) answer({ data: { repository: { issue: issueNode(issue(Number(inline ?? vars.issue ?? vars.n))) } } });
}
const of = /^repos\/[^/]+\/[^/]+\/(?:issues\/(\d+)\/comments|issues\/comments\/(\d+)|(?:commits\/\w+\/)?(check-runs|statuses)|pulls\/\d+\/(files|commits)|commits\/(\w{40})\?)/.exec(rest);
if (of?.[1]) answer(github.comments.filter((c) => c.issue === Number(of[1])).map((c) => `${JSON.stringify({ id: c.id, body: c.body, login: 'smoke', url: `${URL}/issues/${c.issue}#issuecomment-${c.id}`, created: null, updated: null, association: 'OWNER' })}\n`).join(''));
if (of?.[2] && option('-X') === 'PATCH') {
  const c = github.comments.find((x) => x.id === Number(of[2]));
  if (c) c.body = input == null ? String(vars.body) : JSON.parse(input).body;
  saved('{}\n');
}
if (of?.[3] === 'check-runs') answer({ check_runs: [] });
if (of?.[3] === 'statuses') answer(option('-X') === 'POST' ? {} : []);
const FILE = { filename: 'lib/end.mjs', status: 'modified', additions: 12, deletions: 2, changes: 14 };
if (of?.[4] === 'files') answer([[FILE]]);
const pull = Object.values(github.prs)[0];
if (of?.[4] === 'commits') answer([[{ sha: pull.headRefOid, parents: [{ sha: 'c'.repeat(40) }], commit: { message: pull.title, author: { date: pull.createdAt }, committer: { date: pull.createdAt } } }]]);
if (of?.[5]) answer({ sha: of[5], stats: { additions: 12, deletions: 2, total: 14 }, files: [FILE] });
if ((noun === 'pr' || noun === 'issue') && verb === 'comment' && input != null) comment(Number(args[2]), input);
if (noun === 'pr' && verb === 'view') {
  const p = github.prs[args[2]];
  const view = { ...p, commits: [{ oid: p.headRefOid, committedDate: p.createdAt, authoredDate: p.createdAt }], closingIssuesReferences: (p.closes ?? []).map((/** @type {number} */ number) => ({ number })) };
  answer(Object.fromEntries(String(option('--json')).split(',').map((k) => [k, view[k] ?? null])));
}
if (noun === 'issue' && verb === 'view') {
  const i = issue(Number(args[2]));
  if (option('--jq') === '.title') answer(`${i.title}\n`);
  answer(Object.fromEntries(String(option('--json')).split(',').map((k) => [k, i[k] ?? null])));
}
if (noun === 'issue' && verb === 'list') {
  const labelled = Object.values(github.issues).filter((i) => (i.labels ?? []).includes(option('--label')));
  if (option('--jq')) answer(labelled[0] ? `${URL}/issues/${labelled[0].number}\n` : '');
  answer(labelled.map((i) => ({ number: i.number, body: i.body ?? '', url: `${URL}/issues/${i.number}` })));
}
if (noun === 'issue' && verb === 'create' && input != null) {
  const number = 9000 + Object.keys(github.issues).length;
  github.issues[number] = { number, title: option('--title'), body: input, labels: args.filter((_, i) => args[i - 1] === '--label') };
  saved(`${URL}/issues/${number}\n`);
}
if (noun === 'issue' && verb === 'edit' && input != null) {
  github.issues[args[2]].body = input;
  saved('');
}
if ((noun === 'label' && verb === 'create') || (noun === 'issue' && verb === 'pin')) answer('');
fs.appendFileSync(String(process.env.SMOKE_GH_LOG), `${JSON.stringify({ unanswered: args })}\n`);
process.stderr.write(`gh: the stand-in has no answer for: ${args.join(' ').slice(0, 300)}\n`);
process.exit(1);
