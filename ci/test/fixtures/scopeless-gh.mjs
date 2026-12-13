// SMOKE_GITHUB=<issues.json> SMOKE_GH_LOG=<file> node scopeless-gh.mjs <gh's arguments>
// A default `gh auth login` token has no read:project: GitHub refuses a whole query that names the board.
import fs from 'node:fs';

import { restTrains } from './rest-trains.mjs';

const args = process.argv.slice(2);
const file = String(process.env.SMOKE_GITHUB);
/** @type {{ issues: Record<string, any> }} */
const github = JSON.parse(fs.readFileSync(file, 'utf8'));
fs.appendFileSync(String(process.env.SMOKE_GH_LOG), `${JSON.stringify(args)}\n`);

const SCOPES = "Your token has not been granted the required scopes to execute this query. The 'projectItems' field requires one of the following scopes: ['read:project'], but your token has only been granted the: ['gist', 'read:org', 'repo'] scopes.";
/** @returns {never} */
const refuse = () => {
  process.stdout.write(`${JSON.stringify({ errors: [{ type: 'INSUFFICIENT_SCOPES', message: SCOPES }] })}\n`);
  process.stderr.write(`gh: ${SCOPES} (INSUFFICIENT_SCOPES)\n`);
  process.exit(1);
};
/** @param {unknown} value @returns {never} */
const answer = (value) => {
  process.stdout.write(typeof value === 'string' ? value : `${JSON.stringify(value)}\n`);
  process.exit(0);
};

const issue = (/** @type {number} */ n) => github.issues[String(n)] ?? null;
const node = (/** @type {any} */ i) =>
  i && {
    id: `I_${i.number}`,
    number: i.number,
    title: i.title,
    state: i.state ?? 'OPEN',
    body: i.body,
    createdAt: '2026-11-01T08:00:00Z',
    closedAt: null,
    url: `https://github.com/${process.env.RT_REPO_OWNER}/${process.env.RT_REPO_NAME}/issues/${i.number}`,
    repository: { nameWithOwner: `${process.env.RT_REPO_OWNER}/${process.env.RT_REPO_NAME}` },
    milestone: { title: 'Phase 5' },
    labels: { nodes: (i.labels ?? []).map((/** @type {string} */ name) => ({ name })) },
    subIssues: { totalCount: (i.cars ?? []).length, pageInfo: { hasNextPage: false, endCursor: null }, nodes: (i.cars ?? []).map((/** @type {number} */ c) => ({ number: c, title: issue(c)?.title, state: issue(c)?.state ?? 'OPEN', body: issue(c)?.body ?? '' })) },
  };

const line = args.join(' ');
if (args[0] === 'project' || /projectItems|projectv2/i.test(line)) refuse();

if (args[0] === 'api' && args[1] === 'graphql') {
  const q = String(args.find((a) => a.startsWith('query=')) ?? '').slice('query='.length);
  /** @type {Record<string, any>} */
  const data = {};
  const repos = [...q.matchAll(/(?:(\w+):\s*)?repository\(/g)].map((m) => ({ at: m.index ?? 0, key: m[1] ?? 'repository' }));
  for (const r of repos) data[r.key] ??= {};
  for (const m of q.matchAll(/(?:(\w+):\s*)?(issue|issueOrPullRequest)\(number:\s*(\d+)\)/g)) {
    const repo = repos.filter((r) => r.at < (m.index ?? 0)).at(-1);
    if (repo) data[repo.key][m[1] ?? m[2]] = node(issue(Number(m[3])));
  }
  if (Object.keys(data).length) answer({ data });
}

// #2216: readAll's REST reads with no board: the title searches, the blockers, a train by its number, its sub-issues.
const graphSearch = /search\(query: ("(?:[^"\\]|\\.)*")/.exec(String(args.find((a) => String(a).startsWith('query=')) ?? ''))?.[1];
const searched = graphSearch ? JSON.parse(graphSearch) : (new URLSearchParams(String(args.find((a) => String(a).startsWith('search/issues?')) ?? '').split('?')[1] ?? '').get('q') ?? '');
const byTitle = (/** @type {string} */ state) => Object.values(github.issues).filter((i) => (i.state ?? 'OPEN') === state && searched && i.title.includes(/in:title "([^"]+)"/.exec(searched)?.[1] ?? '')).map(node);
const restAnswer = restTrains({ open: byTitle('OPEN'), closed: byTitle('CLOSED'), issues: Object.values(github.issues).map(node) })(args);
if (restAnswer != null) answer(restAnswer);

const flag = args.findIndex((a) => a === '--jq' || a === '-q');
const jq = flag < 0 ? null : args[flag + 1];
const rest = args[0] === 'api' ? String(args.find((a, i) => i > 0 && !a.startsWith('-'))) : '';
const of = /^repos\/[^/]+\/[^/]+\/(issues\/(\d+)(\/[a-z_]+)?|collaborators)/.exec(rest);
if (of?.[1] === 'collaborators') answer('smoke\n');
if (of?.[3] === '/sub_issues' && jq === '[.[].number]') answer(`${JSON.stringify(issue(Number(of[2]))?.cars ?? [])}\n`);
if (of?.[3] === '/comments') answer('');
if (args[0] === 'issue' && args[1] === 'edit' && args.includes('--body-file')) {
  github.issues[args[2]].body = fs.readFileSync(0, 'utf8');
  fs.writeFileSync(file, JSON.stringify(github));
  answer('');
}
if (args[0] === 'issue' && args[1] === 'view' && jq === '[.labels[].name]') answer(`${JSON.stringify(issue(Number(args[2]))?.labels ?? [])}\n`);
if (args[0] === 'pr' && args[1] === 'list') answer(jq ? '' : '[]\n');
if (args[0] === 'issue' && args[1] === 'list' && !jq) answer('[]\n');
if (args[0] === 'pr' && args[1] === 'view') {
  process.stderr.write(`no pull requests found for branch "${args[2]}"\n`);
  process.exit(1);
}
fs.appendFileSync(String(process.env.SMOKE_GH_LOG), `${JSON.stringify({ unanswered: args })}\n`);
process.stderr.write(`gh: the smoke's stand-in has no answer for: ${line.slice(0, 300)}\n`);
process.exit(1);
