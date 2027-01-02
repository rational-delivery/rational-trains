// @ts-check
// What the setup asks of GitHub to make an App (#2966): the form GitHub fills in from a manifest, and the key it gives once for it.
import { TIMEOUT_MS } from '../../../lib/code-host/github/app/account.mjs';
import { asApp } from '../../../lib/code-host/github/app/mint.mjs';
import { rowsFor } from '../../../lib/code-host/github/app/rights.mjs';
import { API, github, HOST } from '../../../lib/code-host/github/web.mjs';
import { errorCode } from '../../../lib/files.mjs';
import { ConfigError } from '../../../lib/settings.mjs';

/** @typedef {'person' | 'organization'} Kind what an account is */
/** @typedef {import('../../../lib/code-host/github/app/account.mjs').App} App */

/** GitHub's own limit for an App's name. */
const NAME_LENGTH = 34;
const SUFFIX = ' trains';

/**
 * The App as GitHub's form opens with it, its name the person's to change there. A hook has to have an address, so the one of
 * no use here is the repository's page, switched off. @param {{ repo: string, redirect: string, board: boolean, ownedBy: Kind }} o
 */
export function manifestOf({ repo, redirect, board, ownedBy }) {
  const url = github.web(repo).repository;
  return {
    name: `${repo.split('/')[1].slice(0, NAME_LENGTH - SUFFIX.length)}${SUFFIX}`,
    url,
    description: "Rational Trains' own account: it acts for the trains in place of a person's login.",
    public: false,
    redirect_url: redirect,
    hook_attributes: { url, active: false },
    default_events: [],
    default_permissions: Object.fromEntries(rowsFor({ board, ownedBy }).map((r) => [r.permission, r.level])),
  };
}

/** Where an account registers an App, an organisation at its own address. @param {string} owner @param {Kind} ownedBy */
const settingsAt = (owner, ownedBy) => `https://${HOST}/${ownedBy === 'organization' ? `organizations/${owner}/` : ''}settings/apps`;
/** @param {string} owner @param {Kind} ownedBy @param {string} state */
export const formAt = (owner, ownedBy, state) => `${settingsAt(owner, ownedBy)}/new?state=${state}`;
/** The App's own page, where a key is taken and the App is deleted. @param {string} owner @param {Kind} ownedBy @param {string} slug */
export const pageOf = (owner, ownedBy, slug) => `${settingsAt(owner, ownedBy)}/${slug}`;
/** Where a repository is added to an App's installation. @param {string} slug */
export const installAt = (slug) => `https://${HOST}/apps/${slug}/installations/new`;

/** One request with no login. @param {string} path @param {'GET' | 'POST'} method @returns {Promise<{ status: number, answer: any }>} */
async function asked(path, method) {
  try {
    const res = await fetch(`${API}${path}`, { method, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
    return { status: res.status, answer: await res.json().catch(() => null) };
  } catch (error) {
    // Its message may hold the address, and so the code.
    throw new ConfigError(`GitHub could not be reached (${errorCode(error)})`);
  }
}

/** The App and its key, for the one code GitHub sent the browser back with; what else the answer holds, two secrets among it, goes no further. @param {string} code @returns {Promise<unknown>} */
export async function converted(code) {
  const { status, answer } = await asked(`/app-manifests/${encodeURIComponent(code)}/conversions`, 'POST');
  if (status !== 201) throw new ConfigError(`GitHub did not give the new App's key (HTTP ${status})`);
  return answer;
}

/** What GitHub says an account is, by the person's login where there is one, since an account may be hidden from others; null: not read. @param {string} owner @param {(args: string[]) => string | null} person @returns {Promise<Kind | null>} */
export async function kindOf(owner, person) {
  const type = person(['api', `users/${owner}`, '--jq', '.type'])?.trim() || (await asked(`/users/${owner}`, 'GET').then(({ answer }) => answer?.type, () => null));
  return type === 'Organization' ? 'organization' : type === 'User' ? 'person' : null;
}

/** The App as GitHub knows it. @param {App} app @returns {Promise<{ slug: string, owner: string, ownedBy: Kind }>} */
export async function appAt(app) {
  const { status, answer } = await asApp(app, '/app');
  if (status !== 200 || !answer?.slug || !answer.owner?.login) throw new ConfigError(`GitHub did not say which App this is (HTTP ${status})`);
  return { slug: String(answer.slug), owner: String(answer.owner.login), ownedBy: answer.owner.type === 'Organization' ? 'organization' : 'person' };
}

/** Whether the App is on the repository already; no answer is a no. @param {App} app @param {string} repo */
export const isOn = (app, repo) => asApp(app, `/repos/${repo}/installation`).then(({ status }) => status === 200, () => false);
