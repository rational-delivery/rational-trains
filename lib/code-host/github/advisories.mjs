// @ts-check
// Dependabot's open alerts, read off GitHub's API: the token goes into one request header and nowhere else. With a GitHub App it
// is the App's, for the alerts alone (#2960).
import { config } from '../../config.mjs';
import { errorCode } from '../../files.mjs';
import { copyPrefix, inCopy } from '../../system-root.mjs';
import { ownAccount } from './app/account.mjs';
import { API } from './web.mjs';

export { API };

/** @typedef {{ env?: Record<string, string | undefined>, fetch?: typeof globalThis.fetch, repo?: string, copy?: string | null }} AlertsOptions */

/** 100 alerts a page: more pages than this is a list that cannot be the repository's, and is not counted. */
const MAX_PAGES = 50;

/** A token to read with, or `why` there is none; `renew` gives a new one in its place. @typedef {{ token: string | null, renew?: () => string, why?: string }} Held */

/** The App's own refusal, in the words that count as not read. @param {any} error */
const notRead = (error) => `not read: ${error.message}`;

/** The App's own failure is thrown: the person's login is not asked in its place. @param {{ exec: Function }} ctx @param {Record<string, string | undefined>} env @param {string} repo @returns {Promise<Held>} */
async function tokenOf(ctx, env, repo) {
  const set = env.RT_GITHUB_ALERTS_TOKEN?.trim();
  if (set) return { token: set };
  const own = ownAccount({ env: { ...process.env, ...env } });
  if (own) {
    const ask = Object.freeze({ repo, rights: { alerts: /** @type {const} */ ('read') } });
    const { token } = own.token(ask);
    return { token, renew: () => (own.refused(ask, token), own.token(ask).token) };
  }
  try {
    const said = await ctx.exec('gh', ['auth', 'token']);
    return { token: said.code === 0 && said.stdout.trim() ? said.stdout.trim() : null };
  } catch {
    return { token: null };
  }
}

/** One page, asked for again where GitHub did not take a token that can be renewed, once. @param {string} url @param {Held} held @param {typeof globalThis.fetch} fetch */
async function pageAt(url, held, fetch) {
  const read = () => fetch(url, { headers: { authorization: `Bearer ${held.token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
  const res = await read();
  if (res.status !== 401 || !held.renew) return res;
  Object.assign(held, { token: held.renew(), renew: undefined });
  return read();
}

/** The Link header's next page, only on GitHub's API: the token is never sent to another host. @param {string | null} link */
export function nextPage(link) {
  const next = /<([^>]+)>;\s*rel="next"/.exec(String(link ?? ''))?.[1];
  if (!next) return null;
  return new URL(next).origin === API ? next : null;
}

/**
 * Dependabot's open alerts over every page, the system's copy left out, or why they were not read.
 * @param {{ exec: Function }} ctx @param {AlertsOptions} [options]
 * @returns {Promise<{ alerts?: Record<string, any>[], skipped?: string }>}
 */
export async function openAlerts(ctx, { env = process.env, fetch = globalThis.fetch, repo = `${config().repoOwner}/${config().repoName}`, copy = copyPrefix() } = {}) {
  const held = await tokenOf(ctx, env, repo).catch((error) => /** @type {Held} */ ({ token: null, why: notRead(error) }));
  if (!held.token) return { skipped: held.why ?? 'not applicable: no token (RT_GITHUB_ALERTS_TOKEN, or `gh auth token` on a developer machine)' };
  const alerts = [];
  /** @type {string | null} */
  let url = `${API}/repos/${repo}/dependabot/alerts?state=open&per_page=100`;
  for (let page = 0; url; page += 1) {
    if (page === MAX_PAGES) return { skipped: `did not run: more than ${MAX_PAGES} pages of alerts` };
    let res;
    try {
      res = await pageAt(url, held, fetch);
    } catch (/** @type {any} */ error) {
      return { skipped: error.noToken ? notRead(error) : `did not run: GitHub could not be reached (${errorCode(error)})` };
    }
    if ([401, 403, 404].includes(res.status)) return { skipped: `not applicable: GitHub answered ${res.status} (the token cannot read Dependabot alerts, or they are off)` };
    if (!res.ok) return { skipped: `did not run: GitHub answered ${res.status}` };
    const list = await res.json().catch(() => null);
    if (!Array.isArray(list)) return { skipped: 'did not run: GitHub answered with no list of alerts' };
    alerts.push(...list.filter((alert) => !inCopy(String(alert?.dependency?.manifest_path ?? ''), copy)));
    url = nextPage(res.headers.get('link'));
  }
  return { alerts };
}

/** @param {Record<string, any>} alert */
export const severityOf = (alert) => String(alert?.security_advisory?.severity ?? '').toLowerCase();
/** @param {unknown} value @returns {string | null} */
const text = (value) => (typeof value === 'string' && value ? value : null);
/** @param {Record<string, any>} alert */
export const packageOf = (alert) => text(alert?.dependency?.package?.name);

/**
 * The open critical and high alerts, each package and advisory once: its vulnerable range and first patched version, null
 * where GitHub names none (#2608).
 * @param {{ exec: Function }} ctx @param {AlertsOptions} [options]
 * @returns {Promise<{ advisories?: { package: string, severity: string, id: string, range: string | null, fixed: string | null }[], skipped?: string }>}
 */
export async function urgentAdvisories(ctx, options = {}) {
  const { alerts, skipped } = await openAlerts(ctx, options);
  if (!alerts) return { skipped };
  const urgent = alerts.filter((alert) => ['critical', 'high'].includes(severityOf(alert)));
  const advisories = urgent.map((alert) => ({
    package: packageOf(alert) ?? 'a package GitHub does not name',
    severity: severityOf(alert),
    id: text(alert.security_advisory?.ghsa_id) ?? 'no advisory id',
    range: text(alert.security_vulnerability?.vulnerable_version_range),
    fixed: text(alert.security_vulnerability?.first_patched_version?.identifier),
  }));
  return { advisories: [...new Map(advisories.map((a) => [`${a.package}\n${a.id}\n${a.range}`, a])).values()] };
}
