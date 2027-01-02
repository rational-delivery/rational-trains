// @ts-check
// node lib/code-host/github/app/check.mjs '{ "file", "repo", "branches" }': what GitHub says of the App, as JSON on stdout, for the
// doctor's lines (#2965). A process of its own, since a check waits for no promise. It only reads, and prints no key and no token.
import path from 'node:path';

import { isMainModule } from '../../../settings.mjs';
import { API, HOST } from '../web.mjs';
import { readApp, TIMEOUT_MS } from './account.mjs';
import { asApp, installationOf, mint, suspendedWords } from './mint.mjs';

/** @typedef {import('./account.mjs').App} App */
/** `train`: a branch the trains make and push to, not one they merge into alone. @typedef {{ name: string, train: boolean }} Branch */
/** `held`: each rule an App may not pass by itself, and where it is kept; `unread`: what could not be read, and why. @typedef {{ name: string, held: { rule: string, where: string }[], unread: string[] }} Rules */
/** @typedef {{ permissions: Record<string, string>, ownedBy: 'person' | 'organization', page: string }} Installation */
/** `refused` why GitHub knows no such App; `away` why it can do nothing on the repository. @typedef {{ refused?: string, asks?: Record<string, string>, page?: string, away?: string, at?: Installation, rules?: Rules[] }} Said */
/** @typedef {(path: string) => Promise<{ status: number, answer: any }>} Get one read of the repository, status 0 where no answer came */
/** `query` asks GitHub's GraphQL; `admin`: the App may read an older protection. @typedef {{ app: App, repo: string, admin: boolean, get: Get, query: (text: string, variables: object) => ReturnType<Get> }} Reader */
/** @typedef {Omit<Rules, 'name'>} Read */

/** An account's settings, an organisation's or a person's own. @param {{ login?: string, type?: string } | undefined} owner */
const settingsOf = (owner) => `https://${HOST}/${owner?.type === 'Organization' ? `organizations/${owner.login}/` : ''}settings`;

/** @param {string} type @param {any} p the rule's parameters @param {boolean} train */
function ruleWords(type, p, train) {
  if (type === 'pull_request') return p?.required_approving_review_count > 0 || p?.require_code_owner_review || p?.require_last_push_approval ? 'a required approval' : train ? 'a change by pull request alone' : null;
  if (type === 'update') return 'a restriction on who may push or merge';
  if (type === 'creation') return train ? 'a restriction on who may make the branch' : null;
  if (type === 'required_linear_history') return 'a linear history';
  if (type === 'required_status_checks') return train ? 'required checks' : null;
  return type === 'required_signatures' ? 'signed commits' : null;
}

const answerOf = (/** @type {number} */ status) => (status ? `HTTP ${status}` : 'no answer');

/** The rulesets' rules on a branch, but those of a ruleset this App may pass. @param {Get} get @param {Branch} branch @returns {Promise<Read>} */
async function rulesets(get, { name, train }) {
  const { status, answer } = await get(`/rules/branches/${encodeURIComponent(name)}?per_page=100`);
  if (status !== 200 || !Array.isArray(answer)) return { held: [], unread: [`the rulesets (${answerOf(status)})`] };
  const found = answer.flatMap((r) => ({ id: r.ruleset_id, rule: ruleWords(r.type, r.parameters, train) })).filter((r) => r.rule !== null);
  const sets = new Map(await Promise.all([...new Set(found.map((r) => r.id))].map(async (id) => /** @type {const} */ ([id, (await get(`/rulesets/${id}`)).answer]))));
  const passes = (/** @type {any} */ set) => ['always', 'exempt', ...(train ? [] : ['pull_requests_only'])].includes(set?.current_user_can_bypass);
  return { held: found.filter((r) => !passes(sets.get(r.id))).map((r) => ({ rule: String(r.rule), where: `the ruleset ${JSON.stringify(String(sets.get(r.id)?.name ?? r.id).slice(0, 80))}` })), unread: [] };
}

/** GitHub holds a push to none where the list is empty. @param {{ contexts?: unknown[], checks?: unknown[] } | null | undefined} asked */
function asksChecks(asked) {
  const lists = [asked?.contexts, asked?.checks].filter((list) => list != null);
  return Boolean(asked) && (!lists.length || lists.some((list) => list.length));
}

/** What an older protection holds against the App, from REST's shape of one. @param {any} p @param {App} app @param {{ train: boolean, where: string }} at @returns {Rules['held']} */
function olderRules(p, { slug }, { train, where }) {
  const named = (/** @type {any} */ list) => Boolean(list?.apps?.some((/** @type {any} */ a) => a.slug === slug));
  const reviews = p?.required_pull_request_reviews;
  const rules = [
    reviews && !named(reviews.bypass_pull_request_allowances) && ruleWords('pull_request', { ...reviews, require_code_owner_review: reviews.require_code_owner_reviews }, train),
    p?.restrictions && !named(p.restrictions) && ruleWords('update', null, train),
    p?.required_signatures?.enabled && ruleWords('required_signatures', null, train),
    p?.required_linear_history?.enabled && ruleWords('required_linear_history', null, train),
    asksChecks(p?.required_status_checks) && ruleWords('required_status_checks', null, train),
  ];
  return rules.filter(Boolean).map((rule) => ({ rule: String(rule), where }));
}

/** A branch's older protection, which an App reads whole only with `administration: read`. @param {Reader} by @param {Branch} branch @returns {Promise<Read>} */
async function protection({ app, get }, { name, train }) {
  const at = `/branches/${encodeURIComponent(name)}`;
  const { status, answer: p } = await get(`${at}/protection`);
  if (status === 404) return { held: [], unread: [] };
  if (status === 200) return { held: olderRules(p, app, { train, where: train ? `the protection of ${name}` : "the branch's protection" }), unread: [] };
  const { status: seen, answer } = await get(at);
  const none = seen === 404 || (seen === 200 && (!answer?.protected || answer.protection?.enabled === false));
  return { held: [], unread: none ? [] : [`an older branch protection (${answerOf(status)})`] };
}

const ALLOWED = '(first: 100) { nodes { actor { ... on App { slug } } } }';
const PATTERNS = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { branchProtectionRules(first: 100) { pageInfo { hasNextPage } nodes {
  pattern requiresApprovingReviews requiredApprovingReviewCount requiresCodeOwnerReviews requireLastPushApproval requiresCommitSignatures requiresLinearHistory
  requiresStatusChecks requiredStatusCheckContexts restrictsPushes bypassPullRequestAllowances${ALLOWED} pushAllowances${ALLOWED} } } } }`;

/** A protection as GraphQL gives it, in REST's shape. @param {any} r */
function restOf(r) {
  const apps = (/** @type {any} */ allowed) => ({ apps: (allowed?.nodes ?? []).map((/** @type {any} */ n) => ({ slug: n?.actor?.slug })) });
  return {
    required_pull_request_reviews: r.requiresApprovingReviews ? { required_approving_review_count: r.requiredApprovingReviewCount, require_code_owner_reviews: r.requiresCodeOwnerReviews, require_last_push_approval: r.requireLastPushApproval, bypass_pull_request_allowances: apps(r.bypassPullRequestAllowances) } : null,
    restrictions: r.restrictsPushes ? apps(r.pushAllowances) : null,
    required_signatures: { enabled: r.requiresCommitSignatures },
    required_linear_history: { enabled: r.requiresLinearHistory },
    required_status_checks: r.requiresStatusChecks ? { contexts: r.requiredStatusCheckContexts } : null,
  };
}

/** The older protections whose pattern takes a branch of this name, there or not: REST knows only the branches there are. @param {Reader} by @param {string} name @returns {Promise<Read>} */
async function patterns({ app, repo, query }, name) {
  const [owner, of] = repo.split('/');
  const { status, answer } = await query(PATTERNS, { owner, name: of });
  const rules = answer?.data?.repository?.branchProtectionRules;
  const whole = Array.isArray(rules?.nodes) && !answer.errors && !rules.pageInfo?.hasNextPage;
  const taken = (rules?.nodes ?? []).filter((/** @type {any} */ r) => path.posix.matchesGlob(name, String(r?.pattern)));
  return {
    held: taken.flatMap((/** @type {any} */ r) => olderRules(restOf(r), app, { train: true, where: `the protection of ${JSON.stringify(r.pattern.slice(0, 80))}` })),
    unread: whole ? [] : [`the older protections by a name's pattern (${status === 200 ? 'not all given' : answerOf(status)})`],
  };
}

const PAGES = 10;
/** The trains' branches there are that an older protection may hold: GitHub lists a ruleset's with them. @param {Get} get @returns {Promise<{ names: string[], unread: string[] }>} */
async function protectedTrains(get) {
  /** @type {string[]} */
  const names = [];
  for (let page = 1; page <= PAGES; page += 1) {
    const { status, answer } = await get(`/branches?protected=true&per_page=100&page=${page}`);
    if (status !== 200 || !Array.isArray(answer)) return { names, unread: [`the protected branches (${answerOf(status)})`] };
    names.push(...answer.filter((b) => b.name.startsWith('train/') && b.protected && b.protection?.enabled !== false).map((b) => b.name));
    if (answer.length < 100) return { names, unread: [] };
  }
  return { names, unread: [`the protected branches past the first ${PAGES * 100}`] };
}

/** The older protection of the trains' branches, of the next one's name and of those there are, each rule said once. @param {Reader} by @param {Branch} branch @returns {Promise<Read>} */
async function trainsProtection(by, { name }) {
  if (!by.admin) return { held: [], unread: ['an older branch protection (the App has no administration: read)'] };
  const [next, there] = await Promise.all([patterns(by, name), protectedTrains(by.get)]);
  const read = [next, ...(await Promise.all(there.names.map((n) => protection(by, { name: n, train: true }))))];
  const held = new Map(read.flatMap((r) => r.held).reverse().map((h) => [h.rule, h]));
  return { held: [...held.values()].reverse(), unread: [...new Set([...there.unread, ...read.flatMap((r) => r.unread)])] };
}

/** @param {App} app @param {string} repo @param {Branch[]} branches @param {Record<string, string>} given @returns {Promise<Rules[]>} */
async function rulesOf(app, repo, branches, given) {
  /** @type {import('../../hosts.mjs').Rights} */
  const rights = { repository: 'read', ...(given.contents && { code: 'read' }), ...(given.administration && { runners: 'read' }) };
  const token = await mint(app, { repo, rights }).then((t) => t.token, () => null);
  const ask = async (/** @type {string} */ at, /** @type {object} */ post = {}) => {
    try {
      if (!token) throw new Error('no token');
      const res = await fetch(`${API}${at}`, { ...post, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
      return { status: res.status, answer: await res.json() };
    } catch {
      return { status: 0, answer: null };
    }
  };
  /** @type {Reader} */
  const by = { app, repo, admin: Boolean(given.administration), get: (at) => ask(`/repos/${repo}${at}`), query: (text, variables) => ask('/graphql', { method: 'POST', body: JSON.stringify({ query: text, variables }) }) };
  return Promise.all(branches.map(async (branch) => {
    const read = [await rulesets(by.get, branch), await (branch.train ? trainsProtection : protection)(by, branch)];
    return { name: branch.name, held: read.flatMap((r) => r.held), unread: read.flatMap((r) => r.unread) };
  }));
}

/** @param {{ file: string, repo: string | null, branches: Branch[] }} ask @returns {Promise<Said>} */
async function saidOf({ file, repo, branches }) {
  /** @type {Said} */
  let said = {};
  try {
    const app = readApp(file);
    const { status, answer } = await asApp(app, '/app');
    if (status !== 200) return { refused: `GitHub did not say which App this is (HTTP ${status})` };
    if (answer?.slug !== app.slug) return { refused: `the App has another name on GitHub than the slug in its file: write ${JSON.stringify(String(answer?.slug))} there` };
    said = { asks: answer.permissions ?? {}, page: `${settingsOf(answer.owner)}/apps/${app.slug}` };
    if (!repo) return said;
    const at = await installationOf(app, repo);
    if (at.suspended_at) return { ...said, away: suspendedWords(app, repo) };
    const permissions = at.permissions ?? {};
    return { ...said, at: { permissions, ownedBy: at.account?.type === 'Organization' ? 'organization' : 'person', page: `${settingsOf(at.account)}/installations/${at.id}` }, rules: await rulesOf(app, repo, branches, permissions) };
  } catch (error) {
    const why = String(/** @type {Error} */ (error).message);
    return said.asks ? { ...said, away: why } : { refused: why };
  }
}

if (isMainModule(import.meta.url)) process.stdout.write(JSON.stringify(await saidOf(JSON.parse(process.argv[2]))));
