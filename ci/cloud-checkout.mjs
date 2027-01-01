#!/usr/bin/env node
// @ts-check
//   node rational-trains/ci/cloud-checkout.mjs FILE: a scheduled build's template rendered, its checkout first (#2919).
// {{checkout_remote}} and {{checkout_known_hosts}} are the product host's ssh address of the repository and the keys that
// pin that host, each a shell word inside a JSON string of a Cloud Build step. Exit 1 on a host that gives no such data.
import fs from 'node:fs';

import { productHost } from '../lib/code-host/hosts.mjs';
import { config, renderTemplate } from '../lib/config.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { systemPrefix } from '../lib/system-root.mjs';

/** @typedef {Pick<import('../lib/code-host/remotes.mjs').Host, 'host'> & Partial<Pick<import('../lib/code-host/remotes.mjs').Host, 'checkout'>>} CheckoutHost */

const KNOWN_HOST = /^\S+ (?:ssh|ecdsa)-\S+ [A-Za-z0-9+/]+=*$/;

/** One word of the step's shell: `$` doubled for Cloud Build, then the JSON string's escapes. @param {string} value */
function word(value) {
  const shell = /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
  return JSON.stringify(shell.replaceAll('$', () => '$$')).slice(1, -1);
}

/** @param {CheckoutHost} host @param {string} repo */
function checkoutOf({ host, checkout }, repo) {
  const remote = checkout?.remote?.(repo);
  if (typeof remote !== 'string' || !/^[^\s-]\S*$/.test(remote)) throw new Error(`${host} gives no address a build clones ${repo} from: no build is rendered`);
  const lines = String(checkout?.knownHosts ?? '').split('\n');
  if (!lines.every((l) => KNOWN_HOST.test(l))) throw new Error(`${host} gives no known_hosts line that pins its keys: no build is rendered, since a clone would trust any host`);
  return new Map([['checkout_remote', word(remote)], ['checkout_known_hosts', word(lines.join('\n'))]]);
}

/**
 * The template with its checkout bound, then the configuration's names.
 * @param {string} text @param {import('../lib/config.mjs').Config} [cfg] @param {{ host?: CheckoutHost } & Parameters<typeof renderTemplate>[2]} [o]
 */
export function renderBuild(text, cfg = config(), { host = productHost(), ...o } = {}) {
  const bound = checkoutOf(host, cfg.repo);
  return renderTemplate(text.replace(/\{\{(checkout_\w+)\}\}/g, (all, name) => bound.get(name) ?? all), cfg, o);
}

if (isMainModule(import.meta.url)) {
  const [file] = process.argv.slice(2);
  try {
    if (!file) throw new Error(`usage: node ${systemPrefix()}ci/cloud-checkout.mjs FILE (a build's template)`);
    process.stdout.write(renderBuild(fs.readFileSync(file, 'utf8')));
  } catch (error) {
    process.stderr.write(`cloud-checkout: ${/** @type {Error} */ (error).message}\n`);
    process.exitCode = 1;
  }
}
