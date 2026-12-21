// REST_WALK_STATE=<state.json> REST_WALK_LOG=<file> [REST_WALK_HISTORY=1] [REST_WALK_LOSE="<METHOD> <path>"] node github.mjs <gh's arguments>
// GitHub with GraphQL refused by the secondary limit, the approval history excepted under REST_WALK_HISTORY=1; REST
// answered from the state file, which keeps its writes; REST_WALK_LOSE lands that write and loses its answer.
import fs from 'node:fs';

const args = process.argv.slice(2);
const file = String(process.env.REST_WALK_STATE);
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const input = args.includes('-') ? fs.readFileSync(0, 'utf8') : null;
const LIMIT = 'GraphQL: was submitted too quickly. You have exceeded a secondary rate limit.';
const VALUED = new Set(['-X', '--method', '--input', '-f', '-F', '--field', '--raw-field', '--jq', '-q', '-H', '--header']);
const graphql = args[0] !== 'api' || args[1] === 'graphql';
const query = String(args.find((a) => a.startsWith('query=')) ?? '').slice('query='.length);
const history = graphql && process.env.REST_WALK_HISTORY === '1' && query.includes('userContentEdits');
const REPO = `repos/${s.repo}`;
const OWNER = s.repo.split('/')[0];
const BOARD = `users/${OWNER}/projectsV2/${s.board.number}`;

/** @param {Record<string, unknown>} o */
const logged = (o) => fs.appendFileSync(String(process.env.REST_WALK_LOG), `${JSON.stringify({ args, input, graphql, ...o })}\n`);
/** @param {number} code @param {string} out @param {string} [err] @returns {never} */
function done(code, out, err) {
  process.stdout.write(out);
  if (err) process.stderr.write(`${err}\n`);
  process.exit(code);
}

const issue = (/** @type {string | number} */ n) => s.issues[String(n)];
const restIssue = (/** @type {string | number} */ n) => {
  const i = issue(n);
  const parent = i.parent ? { parent_issue_url: `https://api.github.com/${REPO}/issues/${i.parent}` } : {};
  return { number: Number(n), id: 90000 + Number(n), node_id: `I_${n}`, title: i.title, state: i.closed ? 'closed' : 'open', body: i.body, created_at: i.created_at, updated_at: i.edits[0]?.at ?? i.created_at, closed_at: null, labels: [], html_url: `https://github.com/${s.repo}/issues/${n}`, repository_url: `https://api.github.com/${REPO}`, sub_issues_summary: { total: i.subs.length }, ...parent };
};
const edit = (/** @type {any} */ e) => ({ id: e.id, editedAt: e.at, updatedAt: e.at, editor: { login: e.by }, diff: e.body });

function revisions() {
  const batch = [...query.matchAll(/(\w+): issue\(number: (\d+)\)/g)];
  if (batch.length) return { data: { repository: Object.fromEntries(batch.map(([, alias, n]) => [alias, { createdAt: issue(n).created_at, lastEditedAt: issue(n).edits[0]?.at ?? null, body: issue(n).body, userContentEdits: { nodes: issue(n).edits.map(edit) } }])) } };
  const i = issue(/issue\(number: (\d+)\)/.exec(query)?.[1] ?? '');
  const [first, from] = [Number(/userContentEdits\(first: (\d+)/.exec(query)?.[1]), Number(/after: "(\d+)"/.exec(query)?.[1] ?? 0)];
  const more = from + first < i.edits.length;
  return { data: { repository: { issue: { createdAt: i.created_at, author: { login: 'owner' }, body: i.body, userContentEdits: { pageInfo: { hasNextPage: more, endCursor: more ? String(from + first) : null }, nodes: i.edits.slice(from, from + first).map(edit) } } } } };
}

if (graphql) {
  logged({ refused: !history });
  if (history) done(0, JSON.stringify(revisions()));
  done(1, '', LIMIT);
}

const at = String(args.slice(1).find((a, i) => !a.startsWith('-') && !VALUED.has(args[i])) ?? '')
  .replace(/^https:\/\/api\.github\.com\//, '')
  .replace('{owner}/{repo}', s.repo);
const [path, search = ''] = at.split('?');
const q = new URLSearchParams(search);
const flag = args.findIndex((a) => a === '-X' || a === '--method');
const method = flag >= 0 ? args[flag + 1].toUpperCase() : input != null ? 'POST' : 'GET';
const body = input ? JSON.parse(input) : null;
const pull = (/** @type {string} */ n) => s.pulls.find((/** @type {any} */ p) => p.number === Number(n));
const item = (/** @type {any} */ i) => ({ ...i, content: restIssue(i.number) });
const tree = (/** @type {string} */ sha) => ({ sha, truncated: false, tree: s.trees[sha] });

/** @type {[string, RegExp, (m: RegExpMatchArray) => unknown][]} */
const ROUTES = [
  ['GET', /^search\/issues$/, () => {
    const open = /\bis:open\b/.test(q.get('q') ?? '');
    const items = Object.keys(s.issues).filter((n) => /^Autopilot/.test(issue(n).title) && open === !issue(n).closed).map(restIssue);
    return { total_count: items.length, incomplete_results: false, items };
  }],
  ['GET', new RegExp(`^${REPO}/issues$`), () => []],
  ['GET', new RegExp(`^${REPO}/issues/(\\d+)$`), (m) => issue(m[1]) && restIssue(m[1])],
  ['GET', new RegExp(`^${REPO}/issues/(\\d+)/sub_issues$`), (m) => issue(m[1])?.subs.map(restIssue)],
  ['GET', new RegExp(`^users/${OWNER}$`), () => ({ login: OWNER, type: 'User' })],
  ['GET', new RegExp(`^${BOARD}$`), () => ({ id: Number(s.board.number), node_id: s.board.node_id })],
  ['GET', new RegExp(`^${BOARD}/fields$`), () => s.board.fields],
  ['GET', new RegExp(`^${BOARD}/items$`), () => s.board.items.map(item)],
  ['POST', new RegExp(`^${BOARD}/items$`), () => item(s.board.items.find((/** @type {any} */ i) => restIssue(i.number).id === body.id))],
  ['PATCH', new RegExp(`^${BOARD}/items/(\\d+)$`), (m) => {
    const i = s.board.items.find((/** @type {any} */ x) => x.id === Number(m[1]));
    i.fields = body.fields;
    return item(i);
  }],
  ['GET', new RegExp(`^${REPO}/pulls$`), () => s.pulls.filter((/** @type {any} */ p) => p.base.ref === q.get('base'))],
  ['GET', new RegExp(`^${REPO}/pulls/(\\d+)$`), (m) => pull(m[1])],
  ['GET', new RegExp(`^${REPO}/pulls/(\\d+)/files$`), () => [{ filename: 'train/a.mjs', status: 'modified', additions: 1, deletions: 0 }]],
  ['PUT', new RegExp(`^${REPO}/pulls/(\\d+)/merge$`), (m) => {
    Object.assign(pull(m[1]), { state: 'closed', merged_at: '2026-12-09T10:00:00Z', closed_at: '2026-12-09T10:00:00Z' });
    return { sha: pull(m[1]).merge_commit_sha, merged: true, message: 'Pull Request successfully merged' };
  }],
  ['GET', new RegExp(`^${REPO}/commits/\\w+/check-runs$`), () => ({ check_runs: s.checks })],
  ['GET', new RegExp(`^${REPO}/git/trees/(\\w+)$`), (m) => s.trees[m[1]] && tree(m[1])],
  ['GET', new RegExp(`^${REPO}/git/blobs/(\\w+)$`), (m) => s.blobs[m[1]]],
  ['GET', new RegExp(`^${REPO}/actions/workflows$`), () => ({ total_count: 1, workflows: [{ name: 'ci', path: '.github/workflows/ci.yml', state: 'active' }] })],
  ['GET', new RegExp(`^${REPO}/actions/runs$`), () => ({ total_count: s.runs.length, workflow_runs: s.runs })],
];
const route = ROUTES.find(([m, re]) => m === method && re.test(path));
const value = route ? route[2](/** @type {RegExpMatchArray} */ (path.match(route[1]))) : undefined;
logged({ method, path, answered: value !== undefined });
if (value === undefined) done(1, '', `gh: Not Found (HTTP 404) ${method} ${path}`);
if (method !== 'GET') fs.writeFileSync(file, JSON.stringify(s));
const lose = process.env.REST_WALK_LOSE === `${method} ${path}`;
if (lose) done(1, '', `gh: HTTP 502 (https://api.github.com/${path})`);
const jq = args[args.indexOf('--jq') + 1];
if (args.includes('--jq') && path.endsWith('/files')) done(0, /** @type {any[]} */ (value).map((f) => f.filename).join('\n'));
if (args.includes('--jq')) done(1, '', `the fake does not run jq: ${jq}`);
if (args.includes('--slurp')) done(0, JSON.stringify([value]));
if (args.includes('--include')) done(0, `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(value)}`);
done(0, JSON.stringify(value));
