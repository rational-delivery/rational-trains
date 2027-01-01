// @ts-check
// The board's item operations (#2293, #2295): each GraphQL form, and its REST form where GitHub's REST has the operation
// (users/ or orgs/<owner>/projectsV2/<n>/items). One REST lacks, a value's time, passes `graphqlOnly`, which run.mjs says
// under RT_CODE_HOST_TRANSPORT=rest. The board's schema (#2300) is at the end: its fields, options, creation and settings.
import { config } from '../../config.mjs';
import { ghText } from './gh/run.mjs';
import { readBatch } from './batch.mjs';
import { answerOf, restPages } from './gh/pages.mjs';
import { need } from './gh/twin-parts.mjs';

/** @typedef {(args: string[], input?: string, opts?: object) => any} Gh */
/** @typedef {(args: string[], input?: string) => string} Call */
/** @typedef {import('./gh/twin-parts.mjs').Compound} Compound */
/** A value to write; null clears it. `key` names it in the mutation. @typedef {{ key?: string, fieldId: string, type: 'text' | 'number' | 'date' | 'select', value: unknown }} Write */

const VALUES = 'fieldValues(first: 50) { nodes { ... on ProjectV2ItemFieldSingleSelectValue { name updatedAt field { ... on ProjectV2FieldCommon { id name } } } ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { id name } } } } }';

/** An issue's items with every value and when its single selects last changed: REST gives no value's time, so it has no REST form. */
const ITEMS = `projectItems(first: 10) { nodes { id project { id number } ${VALUES} } }`;

/** An issue's items with the Status's name alone. */
export const STATUS_ITEMS = 'projectItems(first: 20) { nodes { project { number } fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } } } }';

/** The signal's issues in its batched read, each value with its time. */
const TIMED_ITEMS = `projectItems(first: 10) { nodes { project { id number } ${VALUES} } }`;

/** The values a write compares with, none with its time. */
const CURRENT = 'fieldValues(first: 50) { nodes { ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { id name } } } ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2FieldCommon { id name } } } ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { id name } } } ... on ProjectV2ItemFieldSingleSelectValue { optionId field { ... on ProjectV2FieldCommon { id name } } } } }';

/** @param {string} what */
const only = (what) => ({ graphqlOnly: what });

/** @typedef {(call: (args: string[]) => string, numbers: number[]) => Map<number, { nodes: any[] }>} ItemsOverRest */

/** A board's REST path, users/ or orgs/ by its owner's type. @param {(args: string[]) => string} call @param {string} owner @param {number | string} number */
function restBoardAt(call, owner, number) {
  const type = answerOf(call(['api', `users/${owner}`]), `users/${owner}`)?.type;
  if (!type) throw new Error(`GitHub did not say what ${owner} is`);
  return `${type === 'Organization' ? 'orgs' : 'users'}/${owner}/projectsV2/${number}`;
}

/** This deployment's board's REST path. @param {(args: string[]) => string} call */
const restBoard = (call) => restBoardAt(call, config().repoOwner, config().boardNumber);

/** @param {any} content */
const ofThisRepo = (content) => String(content?.repository_url ?? '').toLowerCase().endsWith(`/repos/${config().repo.toLowerCase()}`);

/** REST's field types, by the kind a write names. @type {Record<string, Write['type']>} */
const KINDS = Object.freeze({ text: 'text', number: 'number', date: 'date', single_select: 'select' });
/** @param {any} f @returns {Write['type'] | null} */
const kindOf = (f) => (Object.hasOwn(KINDS, String(f?.data_type)) ? KINDS[f.data_type] : null);

/** An item's REST id by its node id: GitHub never gives either to another item, so a pair once read stays true. @type {Map<string, number>} */
const restIds = new Map();

/** The board's REST path where it is the project `projectId` names, else null. @param {Call} call @param {string} projectId */
function restProject(call, projectId) {
  const base = restBoard(call);
  return answerOf(call(['api', base]), base)?.node_id === projectId ? base : null;
}

/** @param {Call} call @param {string} base @returns {any[]} */
const restFields = (call, base) => restPages(call, `${base}/fields?per_page=100`).flat();

/** Every item of the board, each pair of ids kept. @param {Call} call @param {string} base @param {string} [query] @returns {any[]} */
function restItems(call, base, query = '') {
  const items = restPages(call, `${base}/items?${query}per_page=100`).flat();
  for (const i of items) if (i?.node_id && i.id != null) restIds.set(i.node_id, i.id);
  return items;
}

/** @param {Call} call @param {string} base @param {string} node */
function restItemId(call, base, node) {
  if (!restIds.has(node)) restItems(call, base);
  return restIds.get(node) ?? null;
}

/**
 * STATUS_ITEMS over REST: each number's item on this deployment's board, the one item every reader of it keeps; an issue
 * on no item has none, as GraphQL answers it.
 * @type {ItemsOverRest}
 */
function statusItemsOverRest(call, numbers) {
  const base = restBoard(call);
  const status = restFields(call, base).find((f) => f?.name === 'Status');
  const items = restItems(call, base, status ? `fields=${status.id}&` : '');
  const out = new Map(numbers.map((n) => [Number(n), /** @type {{ nodes: any[] }} */ ({ nodes: [] })]));
  for (const item of items) {
    const content = item?.content;
    if (item?.content_type !== 'Issue' || !out.has(Number(content?.number)) || !ofThisRepo(content)) continue;
    const name = status ? (item.fields ?? []).find((/** @type {any} */ f) => String(f?.id) === String(status.id))?.value?.name?.raw : undefined;
    out.get(Number(content.number))?.nodes.push({ project: { number: config().boardNumber }, fieldValueByName: name == null ? null : { name } });
  }
  return out;
}

/** A selection's REST form, or null where REST lacks what it asks. @param {string} selection @returns {ItemsOverRest | null} */
export const itemsOverRest = (selection) => (selection === STATUS_ITEMS ? statusItemsOverRest : null);

/** @param {unknown} out @param {string} what */
const parsed = (out, what) => (typeof out === 'string' ? answerOf(out, what) : out);

/**
 * One issue's ITEMS and its node id, which puts it on a board, GraphQL alone: an issue with none reads `{ nodes: [] }`, one
 * GitHub does not have throws.
 * @param {number} issue @param {{ gh?: Gh }} [o] @returns {{ id: string, projectItems: { nodes: any[] } }}
 */
export function onBoards(issue, { gh = ghText } = {}) {
  const q = `query { repository(owner: ${JSON.stringify(config().repoOwner)}, name: ${JSON.stringify(config().repoName)}) { issue(number: ${Number(issue)}) { ${ITEMS} id } } }`;
  const node = parsed(gh(['api', 'graphql', '-f', `query=${q}`], undefined, only("a train's board item, with when each value was set")), `#${issue}'s board items`)?.data?.repository?.issue;
  if (!node) throw new Error(`no issue #${issue}`);
  if (!Array.isArray(node.projectItems?.nodes)) throw new Error(`#${issue}'s board items could not be read`);
  return node;
}

/** @param {number} issue @param {{ gh?: Gh }} [o] */
export const itemsOf = (issue, o) => onBoards(issue, o).projectItems;

/** The state of each issue or pull request with its board items, in one read: GraphQL alone. @param {readonly number[]} numbers @param {{ gh?: Gh }} [o] @returns {Record<string, { number: number, state: string, projectItems?: { nodes: any[] } } | null>} */
export function statesOnBoard(numbers, { gh = ghText } = {}) {
  const parts = numbers.map((n) => `i${Number(n)}: issueOrPullRequest(number: ${Number(n)}) { ... on Issue { number state ${TIMED_ITEMS} } ... on PullRequest { number state } }`);
  const repository = readBatch(parts.join(' '), { gh })?.data?.repository ?? {};
  return Object.fromEntries(numbers.map((n) => [n, repository[`i${Number(n)}`] ?? null]));
}

/** One issue's items with its Status and when it was set, GraphQL alone. @param {number} issue @param {{ gh?: Gh }} [o] */
export function statusItemOf(issue, { gh = ghText } = {}) {
  const q = 'query($owner: String!, $name: String!, $n: Int!) { repository(owner: $owner, name: $name) { issue(number: $n) { projectItems(first: 20) { nodes { id project { number } fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name optionId updatedAt } } } } } } }';
  const args = ['api', 'graphql', '-f', `query=${q}`, '-F', `owner=${config().repoOwner}`, '-F', `name=${config().repoName}`, '-F', `n=${Number(issue)}`];
  return parsed(gh(args, undefined, only("a car's Status, with when it was set")), `#${issue}'s Status`)?.data?.repository?.issue;
}

/** One page of the board's items with their values' times, no body: GraphQL alone. @param {Gh} gh @param {string} board @param {string | null} after */
export function boardPage(gh, board, after) {
  const q = `query { node(id: ${JSON.stringify(board)}) { ... on ProjectV2 { items(first: 100${after ? `, after: ${JSON.stringify(after)}` : ''}) { pageInfo { hasNextPage endCursor } nodes { id content { ... on Issue { number state repository { nameWithOwner } } } ${VALUES} } } } } }`;
  const items = answerOf(gh(['api', 'graphql', '-f', `query=${q}`], undefined, only("the board's items, with when each value was set")), "the board's items")?.data?.node?.items;
  if (!Array.isArray(items?.nodes)) throw new Error("the board's items were not answered");
  return items;
}

/** #2311: the board items of the trains read, by number and without a body, 50 to a query: GraphQL alone. @param {Gh} gh @param {number[]} numbers */
export function boardItems(gh, numbers) {
  const out = new Map();
  for (let i = 0; i < numbers.length; i += 50) {
    const part = numbers.slice(i, i + 50);
    const q = `query { repository(owner: "${config().repoOwner}", name: "${config().repoName}") { ${part.map((n) => `i${n}: issue(number: ${n}) { ${ITEMS} }`).join(' ')} } }`;
    const repo = answerOf(gh(['api', 'graphql', '-f', `query=${q}`], undefined, only("the trains' board items, with when each value was set")), 'the board items by number')?.data?.repository;
    if (!repo) throw new Error(`the board items of ${part.map((n) => `#${n}`).join(', ')} were not answered`);
    for (const n of part) out.set(n, repo[`i${n}`]?.projectItems ?? { nodes: [] });
  }
  return out;
}

/** A REST value as GraphQL's CURRENT selection answers it. @param {Write['type'] | null} kind @param {any} v */
function readValue(kind, v) {
  if (kind === 'text') return { text: need(v.raw, 'text') };
  if (kind === 'number') return { number: v };
  if (kind === 'date') return { date: String(v).slice(0, 10) };
  return { optionId: need(v.id, 'option') };
}

/** @param {any} item @param {any[]} fields */
function valueNodes(item, fields) {
  const field = (/** @type {any} */ f) => ({ field: { id: f.node_id, name: f.name } });
  const title = fields.find((f) => f?.data_type === 'title');
  const own = (item.fields ?? []).flatMap((/** @type {any} */ v) => {
    const f = fields.find((x) => kindOf(x) && String(x.id) === String(v?.id));
    return f && v.value != null ? [{ ...readValue(kindOf(f), v.value), ...field(f) }] : [];
  });
  return title ? [{ text: need(item.content?.title, 'title'), ...field(title) }, ...own] : own;
}

/** REST's issue is the one asked: a transferred issue's redirect answers another repository's, and a pull request is none. @param {any} r @param {string} repo @param {number | string} n */
const sameIssue = (r, repo, n) => Number(r?.number) === Number(n) && !r.pull_request && String(r.repository_url ?? '').toLowerCase().endsWith(`/repos/${repo.toLowerCase()}`);

/**
 * The REST form of one issue's CURRENT values on this deployment's board. An issue on no item declines: REST's list may leave
 * out an archived item, which GraphQL's projectItems keeps.
 * @param {number} n @returns {Compound}
 */
const valuesTwin = (n) => ({
  compound: (call) => {
    const r = answerOf(call(['api', `repos/${config().repo}/issues/${n}`]), `#${n}`);
    if (!sameIssue(r, config().repo, n)) return null;
    const base = restBoard(call);
    const fields = restFields(call, base);
    const asked = fields.filter(kindOf).map((f) => f.id);
    const item = restItems(call, base, asked.length ? `fields=${asked.join(',')}&` : '').find((i) => i?.content_type === 'Issue' && Number(i.content?.number) === n && ofThisRepo(i.content));
    if (!item) return null;
    const nodes = [{ id: need(item.node_id, 'node_id'), project: { number: config().boardNumber }, fieldValues: { nodes: valueNodes(item, fields) } }];
    return JSON.stringify({ data: { repository: { issue: { url: need(r.html_url, 'html_url'), projectItems: { nodes } } } } });
  },
});

/** @public (by hosts.mjs's `boards`, which knip cannot follow) An issue's url and its items with their CURRENT values; over REST, this deployment's board's item alone. @param {number} issue @param {{ gh?: Gh }} [o] */
export function itemValuesOf(issue, { gh = ghText } = {}) {
  const n = Number(issue);
  const q = `query($owner: String!, $name: String!, $n: Int!) { repository(owner: $owner, name: $name) { issue(number: $n) { url projectItems(first: 20) { nodes { id project { number } ${CURRENT} } } } } }`;
  const args = ['api', 'graphql', '-f', `query=${q}`, '-F', `owner=${config().repoOwner}`, '-F', `name=${config().repoName}`, '-F', `n=${n}`];
  const node = parsed(gh(args, undefined, { twinOf: () => valuesTwin(n) }), `#${n}'s board item`)?.data?.repository?.issue;
  if (!node) throw new Error(`no issue #${issue}`);
  return node;
}

/** Adds the issue whose REST id is `id`; GitHub answers an item already there with it. @param {Call} call @param {string} base @param {number} id */
function restAdd(call, base, id) {
  const made = answerOf(call(['api', '-X', 'POST', `${base}/items`, '--input', '-'], JSON.stringify({ type: 'Issue', id })), `${base}/items`);
  restIds.set(need(made?.node_id, 'node_id'), need(made.id, 'id'));
  return made.node_id;
}

/** @public (by hosts.mjs's `boards`, which knip cannot follow) The issue at `url` on the board, its item's id: `gh project item-add`, or REST's for an issue's url. @param {string} url @param {{ gh?: Gh }} [o] @returns {string} */
export function addItem(url, { gh = ghText } = {}) {
  const twin = {
    compound: (/** @type {Call} */ call) => {
      const at = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(String(url));
      const r = at && answerOf(call(['api', `repos/${at[1]}/issues/${at[2]}`]), `#${at[2]}`);
      return at && sameIssue(r, at[1], at[2]) ? restAdd(call, restBoard(call), r.id) : null;
    },
  };
  return gh(['project', 'item-add', String(config().boardNumber), '--owner', config().repoOwner, '--url', url, '--format', 'json', '--jq', '.id'], undefined, { twinOf: () => twin });
}

/** This repository's issue on the board `projectId` names; GitHub answers an item already there with it. @param {string} projectId @param {{ id: string, number: number }} issue @param {{ gh?: Gh }} [o] */
export function addItemById(projectId, issue, { gh = ghText } = {}) {
  const twin = {
    compound: (/** @type {Call} */ call) => {
      const base = restProject(call, projectId);
      const r = base && answerOf(call(['api', `repos/${config().repo}/issues/${Number(issue.number)}`]), `#${issue.number}`);
      if (!base || r?.node_id !== issue.id || !sameIssue(r, config().repo, issue.number)) return null;
      return JSON.stringify({ data: { addProjectV2ItemById: { item: { id: restAdd(call, base, r.id) } } } });
    },
  };
  const q = `mutation { addProjectV2ItemById(input: { projectId: ${JSON.stringify(projectId)}, contentId: ${JSON.stringify(issue.id)} }) { item { id } } }`;
  return parsed(gh(['api', 'graphql', '-f', `query=${q}`], undefined, { twinOf: () => twin }), `#${issue.number}'s item`)?.data?.addProjectV2ItemById?.item?.id ?? null;
}

/** A value as GraphQL's input takes it. @param {Write} w */
function valueOf(w) {
  if (w.type === 'number') return `{ number: ${Number(w.value)} }`;
  const key = /** @type {Record<string, string>} */ ({ date: 'date', select: 'singleSelectOptionId', text: 'text' })[w.type];
  return `{ ${key}: ${JSON.stringify(String(w.value))} }`;
}

/** @param {Write} w */
const answerKey = (w) => w.key ?? (w.value == null ? 'clearProjectV2ItemFieldValue' : 'updateProjectV2ItemFieldValue');

/** @public (by hosts.mjs's `boards`, which knip cannot follow) The one mutation that writes each value, or null for none; one with no key is a single line. @param {{ projectId: string, itemId: string, writes: Write[] }} o */
export function valuesMutation({ projectId, itemId, writes }) {
  const parts = writes.map((w) => {
    const ids = `projectId: ${JSON.stringify(projectId)}, itemId: ${JSON.stringify(itemId)}, fieldId: ${JSON.stringify(w.fieldId)}`;
    const op = w.value == null ? `clearProjectV2ItemFieldValue(input: { ${ids} })` : `updateProjectV2ItemFieldValue(input: { ${ids}, value: ${valueOf(w)} })`;
    return `${w.key ? `${w.key}: ` : ''}${op} { clientMutationId }`;
  });
  if (!parts.length) return null;
  return parts.length === 1 && !writes[0].key ? `mutation { ${parts[0]} }` : `mutation {\n  ${parts.join('\n  ')}\n}`;
}

/** The writes as one PATCH of the item, where the project, each field and the item are the board's. @param {{ projectId: string, itemId: string, writes: Write[] }} o @returns {Compound} */
const writeTwin = ({ projectId, itemId, writes }) => ({
  compound: (call) => {
    const base = restProject(call, projectId);
    const fields = base ? restFields(call, base) : [];
    const sent = writes.map((w) => {
      const f = fields.find((x) => x?.node_id === w.fieldId);
      return f && kindOf(f) === w.type ? { id: f.id, value: w.value == null ? null : w.type === 'number' ? Number(w.value) : String(w.value) } : null;
    });
    const id = base && sent.every(Boolean) ? restItemId(call, base, itemId) : null;
    if (id == null) return null;
    call(['api', '-X', 'PATCH', `${base}/items/${id}`, '--input', '-'], JSON.stringify({ fields: sent }));
    return JSON.stringify({ data: Object.fromEntries(writes.map((w) => [answerKey(w), { clientMutationId: null }])) });
  },
});

/** Writes and clears an item's values in one call; nothing to write sends nothing. @param {{ projectId: string, itemId: string, writes: Write[] }} o @param {{ gh?: Gh }} [g] */
export function writeValues({ projectId, itemId, writes }, { gh = ghText } = {}) {
  const mutation = valuesMutation({ projectId, itemId, writes });
  if (mutation) gh(['api', 'graphql', '-f', `query=${mutation}`], undefined, { twinOf: () => writeTwin({ projectId, itemId, writes }) });
  return mutation != null;
}

/** An item's repository and the option one single select holds, by the item's id. @param {string} itemId @param {string} fieldName @param {{ gh?: Gh }} [o] */
export function optionOf(itemId, fieldName, { gh = ghText } = {}) {
  const twin = {
    compound: (/** @type {Call} */ call) => {
      const base = restBoard(call);
      const field = restFields(call, base).find((f) => f?.name === fieldName);
      const id = field?.data_type === 'single_select' ? restItemId(call, base, itemId) : null;
      if (id == null) return null;
      const item = answerOf(call(['api', `${base}/items/${id}?fields=${field.id}`]), 'the item');
      const repo = /\/repos\/([^/]+\/[^/]+)$/.exec(String(item?.content?.repository_url ?? ''))?.[1];
      const value = (item?.fields ?? []).find((/** @type {any} */ v) => String(v?.id) === String(field.id))?.value;
      const content = item?.content_type === 'Issue' ? { repository: { nameWithOwner: need(repo, 'repository') } } : {};
      return JSON.stringify({ data: { node: { content, fieldValueByName: value ? { optionId: need(value.id, 'option') } : null } } });
    },
  };
  const q = `query($id: ID!) { node(id: $id) { ... on ProjectV2Item { content { ... on Issue { repository { nameWithOwner } } } fieldValueByName(name: ${JSON.stringify(fieldName)}) { ... on ProjectV2ItemFieldSingleSelectValue { optionId } } } } }`;
  return parsed(gh(['api', 'graphql', '-f', `query=${q}`, '-f', `id=${itemId}`], undefined, { twinOf: () => twin }), 'the item')?.data?.node ?? null;
}

/** @public (by hosts.mjs's `boards`, which knip cannot follow) The board's issue items a filter keeps, over REST: their node id, number and repository. @param {string} filter @param {{ gh?: Gh }} [o] */
export function itemsWhere(filter, { gh = ghText } = {}) {
  const owner = config().repoOwner;
  const scope = gh(['api', `users/${owner}`, '--jq', '.type']) === 'Organization' ? 'orgs' : 'users';
  const jq = '.[] | select(.content_type == "Issue") | {id: .node_id, number: .content.number, repo: (.content.repository_url // "" | sub("^.*/repos/"; ""))}';
  const lines = gh(['api', '--paginate', '-X', 'GET', `${scope}/${owner}/projectsV2/${config().boardNumber}/items`, '-f', `q=${filter}`, '-F', 'per_page=100', '--jq', jq]);
  return String(lines)
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const str = JSON.stringify;

/** @template R @typedef {(args: string[], input?: string, opts?: object) => R} AnyGh */

/** One GraphQL call on the board's schema that GitHub's REST has no form of, answered as `gh` gives it. @template R @param {AnyGh<R>} gh @param {string} query @param {string} what @returns {R} */
const graphqlOnly = (gh, query, what) => gh(['api', 'graphql', '-f', `query=${query}`], undefined, only(what));

/**
 * A board's id or address, as `gh project view` prints it; REST gives the id, never the address.
 * @param {{ owner?: string, number?: number | string, key: 'id' | 'url' }} o @param {{ gh?: Gh }} [g] @returns {string}
 */
export function projectView({ owner = config().repoOwner, number = config().boardNumber, key }, { gh = ghText } = {}) {
  const args = ['project', 'view', String(number), '--owner', owner, '--format', 'json', '--jq', `.${key}`];
  if (key === 'url') return gh(args, undefined, only("a board's address, which GitHub's REST never gives"));
  const twin = {
    compound: (/** @type {Call} */ call) => {
      const base = restBoardAt(call, owner, number);
      return answerOf(call(['api', base]), base)?.node_id ?? null;
    },
  };
  return gh(args, undefined, { twinOf: () => twin });
}

/** The board's fields as `gh project field-list` lists them: REST's list differs on the built-in ones (#2295). @param {{ owner?: string, number?: number }} [o] @param {{ gh?: Gh }} [g] @returns {any[]} */
export function fieldList({ owner = config().repoOwner, number = config().boardNumber } = {}, { gh = ghText } = {}) {
  const out = gh(['project', 'field-list', String(number), '--owner', owner, '--format', 'json', '--limit', '100'], undefined, only("the board's fields as gh lists them, the built-in ones with them"));
  const answer = answerOf(out, "the board's fields");
  if (!answer || typeof answer !== 'object') throw new Error("the board's fields were not answered");
  return answer.fields ?? [];
}

export const FIELDS_QUERY =
  'query($owner: String!, $number: Int!) { repositoryOwner(login: $owner) { ... on ProjectV2Owner { projectV2(number: $number) { fields(first: 100) { nodes { ... on ProjectV2FieldCommon { id name dataType } ... on ProjectV2SingleSelectField { options { name } } } } } } } }';

/** A board that is not there throws. @param {string} text */
export function fieldsOf(text) {
  const project = JSON.parse(text)?.data?.repositoryOwner?.projectV2;
  if (!project) throw new Error('the board was not found');
  return /** @type {{ id: string, name: string, dataType: string, options?: { name: string }[] }[]} */ ((project.fields?.nodes ?? []).filter((/** @type {any} */ f) => f?.id));
}

/** Every field with its data type, the built-in ones too, which REST lists otherwise. @param {{ owner: string, number: number | string }} o @param {{ gh?: Gh }} [g] */
export const fieldTypes = ({ owner, number }, { gh = ghText } = {}) =>
  fieldsOf(gh(['api', 'graphql', '-f', `query=${FIELDS_QUERY}`, '-f', `owner=${owner}`, '-F', `number=${number}`], undefined, only("the board's fields with their types, the built-in ones with them")));

/** REST's options as GraphQL names them; a description missing from the answer throws, as a write would send it blank. @param {any} f */
const restOptions = (f) =>
  need(f.options, 'options').map((/** @type {any} */ o) => ({ id: need(o.id, 'option'), name: need(o.name?.raw, 'name'), description: need(o.description, 'description')?.raw ?? '', color: need(o.color, 'color') }));

/** The single-select fields of the board `board` names, with their options. @param {string | null} board @param {{ gh?: Gh }} [o] @returns {any[]} */
export function selectFields(board, { gh = ghText } = {}) {
  const twin = {
    compound: (/** @type {Call} */ call) => {
      const base = board && restProject(call, board);
      if (!base) return null;
      const nodes = restFields(call, base)
        .filter((f) => f?.data_type === 'single_select')
        .map((f) => ({ id: need(f.node_id, 'node_id'), name: f.name, options: restOptions(f).map((/** @type {any} */ o) => ({ id: o.id, name: o.name })) }));
      return str({ data: { node: { fields: { nodes } } } });
    },
  };
  const q = `query { node(id: "${board}") { ... on ProjectV2 { fields(first: 100) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } } } } }`;
  return (answerOf(gh(['api', 'graphql', '-f', `query=${q}`], undefined, { twinOf: () => twin }), "the board's single selects")?.data?.node?.fields?.nodes ?? []).filter((/** @type {any} */ f) => f?.id);
}

/**
 * A single select's options on this deployment's board, each with the id an update must send again. Throws rather than
 * answer a list it is not sure of: the next write replaces the whole list.
 * @param {string} fieldId @param {{ gh?: Gh }} [o] @returns {any[]}
 */
export function fieldOptions(fieldId, { gh = ghText } = {}) {
  const twin = {
    compound: (/** @type {Call} */ call) => {
      const field = restFields(call, restBoard(call)).find((f) => f?.node_id === fieldId);
      return field?.data_type === 'single_select' ? str({ data: { node: { options: restOptions(field) } } }) : null;
    },
  };
  const q = `query { node(id: ${str(fieldId)}) { ... on ProjectV2SingleSelectField { options { id name description color } } } }`;
  const r = answerOf(gh(['api', 'graphql', '-f', `query=${q}`], undefined, { twinOf: () => twin }), "a field's options");
  const options = r?.data?.node?.options;
  if (r?.errors?.length || !Array.isArray(options)) throw new Error(`the field's options could not be read (${r?.errors?.[0]?.message ?? 'no options in the answer'})`);
  return options;
}

/** @param {{ id?: string, name: string, color?: string, description?: string }} o */
const optionInput = (o) => `{ ${o.id ? `id: ${str(o.id)}, ` : ''}name: ${str(o.name)}, color: ${/^[A-Z]+$/.test(String(o.color ?? '')) ? o.color : 'GRAY'}, description: ${str(o.description ?? '')} }`;

/**
 * Replaces a single select's options with `list`, each sent with its id: an option sent without one is made anew, and every
 * item's value of the old one is lost. The answer's options, or null.
 * @param {string} fieldId @param {{ id?: string, name: string, color?: string, description?: string }[]} list @param {{ gh?: Gh }} [o]
 */
export function writeOptions(fieldId, list, { gh = ghText } = {}) {
  const q = `mutation { updateProjectV2Field(input: { fieldId: ${str(fieldId)}, singleSelectOptions: [${list.map(optionInput).join(', ')}] }) { projectV2Field { ... on ProjectV2SingleSelectField { options { id name description } } } } }`;
  return answerOf(graphqlOnly(gh, q, "a single select's options, which GitHub's REST cannot change"), "the field's options")?.data?.updateProjectV2Field?.projectV2Field?.options ?? null;
}

/**
 * A field made with its options, answered as `gh` gives it: GraphQL alone, as a single select's options' shape over REST is
 * not settled in GitHub's documentation (#2300).
 * @template R @param {AnyGh<R>} gh @param {{ projectId: string, name: string, type: string, options?: { name: string, color?: string, description?: string }[] }} o @returns {R}
 */
export function createField(gh, { projectId, name, type, options = [] }) {
  const list = options.length ? `, singleSelectOptions: [${options.map(optionInput).join(', ')}]` : '';
  const q = `mutation { createProjectV2Field(input: { projectId: ${str(projectId)}, dataType: ${type}, name: ${str(name)}${list} }) { projectV2Field { ... on ProjectV2FieldCommon { id name } ... on ProjectV2SingleSelectField { options { id name description } } } } }`;
  return graphqlOnly(gh, q, 'a field made with its options');
}

/** @public (by hosts.mjs's `boards`, which knip cannot follow) createField read: the field made, or null. @param {Parameters<typeof createField>[1]} o @param {{ gh?: Gh }} [g] @returns {any} */
export const newField = (o, { gh = ghText } = {}) => answerOf(createField(gh, o), 'the field made')?.data?.createProjectV2Field?.projectV2Field ?? null;

const REST_TYPES = Object.freeze({ TEXT: 'text', NUMBER: 'number', DATE: 'date' });

/**
 * A field of this deployment's board that takes no options, by `gh project field-create`; nothing it prints is read. REST
 * makes it on a person's board; an organization's asks an issue field's id GitHub's documentation does not explain.
 * @param {string} name @param {'TEXT' | 'NUMBER' | 'DATE'} type @param {{ gh?: Gh }} [o]
 */
export function addField(name, type, { gh = ghText } = {}) {
  const twin = {
    compound: (/** @type {Call} */ call) => {
      const base = restBoard(call);
      if (!base.startsWith('users/')) return null;
      need(answerOf(call(['api', '-X', 'POST', `${base}/fields`, '--input', '-'], str({ name, data_type: REST_TYPES[type] })), `${base}/fields`)?.node_id, 'node_id');
      return '';
    },
  };
  gh(['project', 'field-create', String(config().boardNumber), '--owner', config().repoOwner, '--name', name, '--data-type', type], undefined, { twinOf: () => twin, ...only("a field of an organization's board") });
}

const BOARD = 'id number url title public items(first: 1) { totalCount } repositories(first: 100) { nodes { id } } fields(first: 100) { nodes { ... on ProjectV2FieldCommon { id name dataType } ... on ProjectV2SingleSelectField { options { id name color description } } } }';
const BRIEF = 'id number title';
const SETUP = "setup's board, which GitHub's REST can neither make, copy nor edit";

/** Setup's whole board (#1104), as every call below, answered as `gh` gives it. @template R @param {AnyGh<R>} gh @param {string} id @returns {R} */
export const boardRead = (gh, id) => graphqlOnly(gh, `query { node(id: ${str(id)}) { ... on ProjectV2 { ${BOARD} } } }`, SETUP);

/** @template R @param {AnyGh<R>} gh @param {string} owner @param {string} search @returns {R} */
export const boardsNamed = (gh, owner, search) => graphqlOnly(gh, `query { repositoryOwner(login: ${str(owner)}) { ... on ProjectV2Owner { projectsV2(first: 100, query: ${str(search)}) { nodes { ${BRIEF} } } } } }`, SETUP);

/** The ids a board is made for: its owner's and its repository's. @template R @param {AnyGh<R>} gh @param {string} owner @param {string} name @returns {R} */
export const boardHome = (gh, owner, name) => graphqlOnly(gh, `query { repositoryOwner(login: ${str(owner)}) { id } repository(owner: ${str(owner)}, name: ${str(name)}) { id } }`, SETUP);

/** @template R @param {AnyGh<R>} gh @param {string} owner @param {number} number @returns {R} */
export const ownersBoard = (gh, owner, number) => graphqlOnly(gh, `query { repositoryOwner(login: ${str(owner)}) { id ... on ProjectV2Owner { projectV2(number: ${Number(number)}) { id } } } }`, SETUP);

/** @template R @param {AnyGh<R>} gh @param {{ projectId: string, ownerId: string, title: string }} o @returns {R} */
export const copyBoard = (gh, { projectId, ownerId, title }) => graphqlOnly(gh, `mutation { copyProjectV2(input: { projectId: ${str(projectId)}, ownerId: ${str(ownerId)}, title: ${str(title)}, includeDraftIssues: false }) { projectV2 { ${BRIEF} } } }`, SETUP);

/** @template R @param {AnyGh<R>} gh @param {{ ownerId: string, title: string, repoId: string }} o @returns {R} */
export const makeBoard = (gh, { ownerId, title, repoId }) => graphqlOnly(gh, `mutation { createProjectV2(input: { ownerId: ${str(ownerId)}, title: ${str(title)}, repositoryId: ${str(repoId)} }) { projectV2 { ${BRIEF} } } }`, SETUP);

/** A board's title, visibility, short description or readme. @template R @param {AnyGh<R>} gh @param {string} id @param {{ title?: string, public?: boolean, shortDescription?: string, readme?: string }} settings @returns {R} */
export function boardSettings(gh, id, settings) {
  const set = Object.entries(settings).map(([k, v]) => `${k}: ${typeof v === 'boolean' ? v : str(v)}`);
  return graphqlOnly(gh, `mutation { updateProjectV2(input: { projectId: ${str(id)}, ${set.join(', ')} }) { projectV2 { id } } }`, SETUP);
}

/** @template R @param {AnyGh<R>} gh @param {string} id @param {string} repoId @returns {R} */
export const linkBoard = (gh, id, repoId) => graphqlOnly(gh, `mutation { linkProjectV2ToRepository(input: { projectId: ${str(id)}, repositoryId: ${str(repoId)} }) { repository { id } } }`, SETUP);
