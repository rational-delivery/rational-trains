// @ts-check
// A journal view's addresses (#2924): `{{host_url:issue c.car_issue}}` or `{{host_url:commit c.merge_commit}}` in a view's
// file becomes the expression that gives each row the address its own host writes, the host its pull request's address names.
import fs from 'node:fs';
import path from 'node:path';

import { HOSTS, LEGACY } from '../lib/code-host/remotes.mjs';

/** @typedef {Pick<import('../lib/code-host/remotes.mjs').Host, 'sql'>} UrlHost */

const PLACE = /\{\{\s*host_url:(issue|commit)\s+(\w+)\.(\w+)\s*\}\}/g;

/**
 * The view's text with its addresses alone filled in. A row with no pull request's address is LEGACY's; one on a host this
 * release does not know has no address, never another host's.
 * @param {string} text @param {'bigquery' | 'sqlite'} dialect @param {readonly UrlHost[]} [hosts]
 */
export function withHostUrls(text, dialect, hosts = Object.values(HOSTS)) {
  return text.replace(PLACE, (_, what, alias, column) => {
    const row = { repo: `${alias}.repo`, url: `${alias}.url` };
    const value = `${alias}.${column}`;
    const rules = (/** @type {UrlHost} */ { sql }) => (dialect === 'sqlite' ? sql.sqlite : sql.bigquery);
    const address = (/** @type {UrlHost} */ host) => (what === 'commit' ? rules(host).commit(row, value) : rules(host).issue(row, value));
    const own = hosts.map((host) => `WHEN ${rules(host).mine(row.url)} THEN ${address(host)}`);
    return ['CASE', `WHEN ${value} IS NULL THEN NULL`, `WHEN ${row.url} IS NULL THEN ${address(LEGACY)}`, ...own, 'END'].join(' ');
  });
}

/** Each BigQuery view's file by its name, as the installer makes it but for the configuration's names, left in; an older file with its addresses written out is read as it is. @param {string} dir @param {readonly UrlHost[]} [hosts] @returns {Record<string, string>} */
export const readViews = (dir, hosts) => Object.fromEntries(fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => [f.replace(/\.sql$/, ''), withHostUrls(fs.readFileSync(path.join(dir, f), 'utf8'), 'bigquery', hosts)]));
