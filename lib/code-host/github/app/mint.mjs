// @ts-check
// A token asked of GitHub as the App (#2959): its installation found by the repository, then a token for that one repository
// and the permissions asked. By `fetch`, since GitHub takes a JWT after the word Bearer alone, and `gh` sends another.
import crypto from 'node:crypto';

import { errorCode } from '../../../files.mjs';
import { plainPath } from '../../../settings.mjs';
import { API, HOST } from '../web.mjs';
import { isToken, noToken, TIMEOUT_MS } from './account.mjs';
import { lackingOf, permissionsOf } from './rights.mjs';

/** @typedef {import('./account.mjs').App} App */
/** @typedef {import('../../hosts.mjs').Ask} Ask */
/** @typedef {import('./account.mjs').Minted} Minted */

const CLOCK_OFF_S = 60;
const BACK_S = 60;
/** From `iat`: nine minutes ahead, so a clock a minute fast still asks for no more than GitHub's ten. */
const LIFE_S = 600;

/** @param {App} app @param {number} now */
export function jwtOf({ clientId, key }, now) {
  const part = (/** @type {object} */ o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const iat = Math.floor(now / 1000) - BACK_S;
  const signed = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat, exp: iat + LIFE_S, iss: clientId })}`;
  return `${signed}.${crypto.sign('RSA-SHA256', Buffer.from(signed), key).toString('base64url')}`;
}

/** @param {any} error what `fetch` threw */
function lost(error) {
  const code = errorCode(error);
  if (error?.name === 'TimeoutError' || /TIMEOUT|TIMEDOUT/.test(code)) return noToken(`GitHub did not answer the App in ${TIMEOUT_MS / 1000} s`, 'ETIMEDOUT');
  return noToken(`GitHub could not be reached (${code})`);
}

/** @param {Response} res @param {number} now */
function notTaken(res, now) {
  const off = Math.round((Date.parse(res.headers.get('date') ?? '') - now) / 1000);
  if (Math.abs(off) > CLOCK_OFF_S) return `this machine's clock is ${Math.abs(off)} s ${off > 0 ? 'behind' : 'ahead of'} GitHub's: set it (on Linux, sudo timedatectl set-ntp true)`;
  return "the client_id and the pem are not of one App, or the key was deleted: take a new key on the App's page";
}

/** In seconds, 0 where GitHub names no end. @param {Headers} headers @param {number} now */
function waitOf(headers, now) {
  const reset = headers.get('x-ratelimit-remaining') === '0' ? Math.ceil(Number(headers.get('x-ratelimit-reset')) - now / 1000) : 0;
  return Number(headers.get('retry-after')) || Math.max(0, reset);
}

/** Why GitHub gave no answer to read, null where it gave one; never its own words. @param {Response} res @param {string} text @param {number} now */
function refusalOf(res, text, now) {
  const said = `HTTP ${res.status}`;
  if (res.status === 429 || (res.status === 403 && (res.headers.has('retry-after') || res.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(text)))) {
    const wait = waitOf(res.headers, now);
    return `GitHub's rate limit holds the App (${said})${wait ? `, retry after ${wait} s` : ''}`;
  }
  if (res.status >= 500) return `GitHub failed (${said})`;
  return res.status === 401 ? `GitHub did not take the App's signature (${said}): ${notTaken(res, now)}` : null;
}

/** One request signed by the App's key. @param {App} app @param {string} path @param {object} [body] a POST's @returns {Promise<{ status: number, answer: any }>} */
export async function asApp(app, path, body) {
  const now = Date.now();
  let res;
  let text;
  try {
    res = await fetch(`${API}${path}`, {
      method: body ? 'POST' : 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { authorization: `Bearer ${jwtOf(app, now)}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
      ...(body && { body: JSON.stringify(body) }),
    });
    text = await res.text();
  } catch (error) {
    throw lost(error);
  }
  const why = refusalOf(res, text, now);
  if (why) throw noToken(why);
  try {
    return { status: res.status, answer: JSON.parse(text) };
  } catch {
    return { status: res.status, answer: null };
  }
}

/** The App's installation on a repository, as GitHub answers it. @param {App} app @param {string} repo */
export async function installationOf(app, repo) {
  const { status, answer } = await asApp(app, `/repos/${repo}/installation`);
  if (status === 404) throw noToken(`the GitHub App ${app.slug} is not installed on ${repo}: add the repository at https://${HOST}/apps/${app.slug}/installations/new`);
  if (status !== 200 || !Number.isInteger(answer?.id)) throw noToken(`GitHub did not say where the App ${app.slug} is installed for ${repo} (HTTP ${status})`);
  return answer;
}

/** @param {App} app @param {string} repo */
export const suspendedWords = ({ slug }, repo) => `the GitHub App ${slug} is suspended on ${repo}: the account it is installed on lifts that, in its settings under Applications`;

/** @param {App} app @param {Ask} ask @returns {Promise<Minted>} */
export async function mint(app, { repo, rights }) {
  if (!plainPath(repo) || repo.split('/').length !== 2) throw new Error(`a token is asked for one repository, owner/name, not ${JSON.stringify(repo)}`);
  const at = await installationOf(app, repo);
  if (at.suspended_at) throw noToken(suspendedWords(app, repo));
  const ownedBy = at.account?.type === 'Organization' ? 'organization' : 'person';
  const permissions = permissionsOf(rights, ownedBy);
  const lacking = lackingOf(permissions, at.permissions);
  if (lacking.length) throw noToken(`the GitHub App ${app.slug} was not given ${lacking.join(', ')} on ${repo}: add it on the App's page, then accept it where the App is installed`);
  const { status, answer } = await asApp(app, `/app/installations/${at.id}/access_tokens`, { repositories: [repo.split('/')[1]], permissions });
  const expiresAt = Date.parse(answer?.expires_at);
  if (!isToken(answer?.token) || !expiresAt) throw noToken(`GitHub gave the App ${app.slug} no token for ${repo} (HTTP ${status})`);
  return { token: answer.token, expiresAt, ownedBy };
}
