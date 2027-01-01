// @ts-check
// #2216: a stand-in GitHub for readAll's REST reads (train/signal.mjs), answered from issues in the shape the tests
// wrote for the old GraphQL query: { number, title, state: 'OPEN', body, projectItems, subIssues, repository }.
import { config } from '../../../lib/config.mjs';
import { FIELDS } from '../../../train/signal-board.mjs';

const KEYS = Object.keys(FIELDS);
/** A field's REST id: a number of its own, as GitHub's are. @param {string} key */
const restFieldId = (key) => 9100 + KEYS.indexOf(key);
/** The board's fields as REST lists them: each FIELDS key under its node id. */
const restFields = () => KEYS.map((name) => ({ id: restFieldId(name), node_id: FIELDS[name], name, data_type: name === 'Version' ? 'text' : 'single_select' }));

/** @param {any} n */
const homeOf = (n) => n.repository?.nameWithOwner ?? config().repo;

/** An issue as REST answers it. @param {any} n */
const restOf = (n) => ({
  number: n.number,
  title: n.title ?? '',
  state: String(n.state ?? 'OPEN').toLowerCase(),
  body: n.body ?? '',
  node_id: n.id ?? `I_${n.number}`,
  html_url: `https://github.com/${homeOf(n)}/issues/${n.number}`,
  repository_url: `https://api.github.com/repos/${homeOf(n)}`,
});

/** The REST item of an issue: its item on `board` (or one naming no project), the values keyed by REST field id. @param {any} n @param {string | null} board */
function itemOf(n, board = null) {
  const item = (n.projectItems?.nodes ?? []).find((/** @type {any} */ i) => !board || !i.project?.id || i.project.id === board) ?? {};
  const values = item.fieldValues?.nodes ?? [];
  const fields = values.map((/** @type {any} */ v) => {
    const key = KEYS.find((k) => FIELDS[k] && FIELDS[k] === v.field?.id) ?? v.field?.name;
    return { id: restFieldId(key), name: key, value: { name: { raw: v.name ?? v.text } } };
  });
  const updated = values.find((/** @type {any} */ v) => v.field?.name === 'Status' && v.updatedAt)?.updatedAt ?? values.find((/** @type {any} */ v) => v.updatedAt)?.updatedAt ?? null;
  return { node_id: item.id ?? null, content_type: 'Issue', updated_at: updated, content: restOf(n), fields };
}

/**
 * readAll's reads answered, every other call null: `board` the items that carry a Train state, `items` every issue on
 * the board, `open` and `closed` the title searches (#2311: GraphQL, no body), `issues` the sub-issues' and a number's
 * read, `count` / `incomplete` a search's page as GitHub may answer it; each URL asked kept in `asked`.
 * @param {{ board?: any[], items?: any[], open?: any[], closed?: any[], blockers?: any[], issues?: any[], boardNode?: string | null,
 *   type?: string, fields?: any[], count?: { open?: number, closed?: number }, incomplete?: { open?: boolean, closed?: boolean }, asked?: string[] }} w
 * @returns {(args: string[]) => string | null}
 */
export function restTrains(w) {
  const { board = [], open = [], closed = [], blockers = [], boardNode = null, type = 'User', count = {}, incomplete = {}, asked = [] } = w;
  const items = w.items ?? board;
  const issues = w.issues ?? [...board, ...items, ...open, ...closed];
  // This repository's issue of the number, as GitHub answers a read by number; another repository's only if none.
  const ours = (/** @type {any} */ i) => !i.repository?.nameWithOwner || String(i.repository.nameWithOwner).toLowerCase() === config().repo.toLowerCase();
  const byNumber = (/** @type {string} */ n) => issues.find((i) => i.number === Number(n) && ours(i)) ?? issues.find((i) => i.number === Number(n));
  /** @param {URLSearchParams} p @param {string[]} args */
  const search = (p, args) => {
    const which = /\bis:open\b/.test(p.get('q') ?? '') ? 'open' : 'closed';
    // The list newest first; a read with no --slurp is one page of per_page, as GitHub answers it.
    const list = which === 'open' ? open : closed;
    const page = { total_count: count[which] ?? list.length, incomplete_results: incomplete[which] ?? false, items: list.map(restOf) };
    return args.includes('--slurp') ? [page] : { ...page, items: page.items.slice(0, Number(p.get('per_page') ?? 30)) };
  };
  /** @param {URLSearchParams} p */
  const boardItems = (p) => {
    const q = (p.get('q') ?? '').toLowerCase();
    const list = q.startsWith('has:') ? board : items.filter((i) => String(i.title).toLowerCase().includes(q));
    return [list.map((i) => itemOf(i, boardNode))];
  };
  /** @type {[RegExp, (m: RegExpMatchArray, p: URLSearchParams, args: string[]) => unknown][]} */
  const routes = [
    [/^users\/([^/]+)$/, (m) => ({ login: m[1], type })],
    [/^(users|orgs)\/[^/]+\/projectsV2\/\d+\/fields$/, () => [w.fields ?? restFields()]],
    [/^(users|orgs)\/[^/]+\/projectsV2\/\d+\/items$/, (_, p) => boardItems(p)],
    [/^search\/issues$/, (_, p, args) => search(p, args)],
    [/^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/sub_issues$/, (m) => [(byNumber(m[1])?.subIssues?.nodes ?? []).map((/** @type {any} */ s) => ({ ...restOf(s), parent_issue_url: `https://api.github.com/repos/${config().repo}/issues/${m[1]}` }))]],
    [/^repos\/[^/]+\/[^/]+\/issues$/, (_, p) => (p.get('labels') === 'blocks-trains' ? [blockers] : null)],
    [/^repos\/[^/]+\/[^/]+\/issues\/(\d+)$/, (m, _, args) => (args.some((a) => /^(--method|-X)$/.test(String(a))) || !byNumber(m[1]) ? null : restOf(byNumber(m[1])))],
  ];
  /** #2311: the board's items with no body; the title searches' numbers and titles; a batch's board items by number. @param {string} q */
  const graphql = (q) => {
    const searched = /search\(query: ("(?:[^"\\]|\\.)*"), type: ISSUE, first: (\d+)/.exec(q);
    if (searched) {
      const which = /\bis:open\b/.test(JSON.parse(searched[1])) ? 'open' : 'closed';
      const list = which === 'open' ? open : closed;
      const nodes = list.slice(0, Number(searched[2])).map((n) => ({ number: n.number, title: n.title ?? '', state: String(n.state ?? (which === 'open' ? 'OPEN' : 'CLOSED')).toUpperCase(), ...(n.repository ? { repository: n.repository } : {}) }));
      return { data: { search: { issueCount: count[which] ?? list.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes } } };
    }
    if (/\bnode\(id: [^)]*\) \{ \.\.\. on ProjectV2 \{ items\(first:/.test(q)) {
      // `board` is what carries a Train state: one a test wrote without the field carries its State line's word.
      const keyed = (/** @type {any} */ n, /** @type {any} */ item) => {
        const values = item?.fieldValues?.nodes ?? [];
        if (values.some((/** @type {any} */ v) => v.field?.id === FIELDS['Train state'] || v.field?.name === 'Train state')) return { nodes: values };
        return { nodes: [...values, { name: /\*\*State:\*\*\s*([a-z]+)/i.exec(String(n.body ?? ''))?.[1]?.toLowerCase() ?? 'unset', field: { id: FIELDS['Train state'], name: 'Train state' } }] };
      };
      const listed = board.map((n) => ({ n, item: (n.projectItems?.nodes ?? []).find((/** @type {any} */ i) => !boardNode || !i.project?.id || i.project.id === boardNode) }));
      return { data: { node: { items: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: listed.map(({ n, item }) => ({ id: item?.id ?? null, content: { number: n.number, state: String(n.state ?? 'OPEN').toUpperCase(), ...(n.repository ? { repository: n.repository } : {}) }, fieldValues: keyed(n, item) })) } } } };
    }
    const batch = [...q.matchAll(/\bi(\d+): issue\(number: (\d+)\) \{ projectItems/g)];
    if (!batch.length) return null;
    const onBoard = (/** @type {string} */ n) => [...board, ...items].find((i) => i.number === Number(n) && ours(i));
    return { data: { repository: Object.fromEntries(batch.map((m) => [`i${m[1]}`, byNumber(m[2]) ? { projectItems: onBoard(m[2])?.projectItems ?? { nodes: [] } } : null])) } };
  };
  return (args) => {
    if (args[0] === 'api' && args[1] === 'graphql') {
      const q = String(args.find((a) => String(a).startsWith('query=')) ?? '').slice(6);
      const value = graphql(q);
      return value == null ? null : (asked.push(`graphql:${/^query \{ (\w+)/.exec(q)?.[1] ?? '?'}`), JSON.stringify(value));
    }
    if (args[0] !== 'api' || args.includes('--jq')) return null;
    const url = String(args.find((a, i) => i > 0 && !String(a).startsWith('-')) ?? '');
    const [path, query = ''] = url.split('?');
    for (const [pattern, answer] of routes) {
      const m = path.match(pattern);
      const value = m ? answer(m, new URLSearchParams(query), args) : null;
      if (value != null) return (asked.push(url), JSON.stringify(value));
    }
    return null;
  };
}
