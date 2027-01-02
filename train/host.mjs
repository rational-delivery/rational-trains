#!/usr/bin/env node
// @ts-check
// node rational-trains/train/host.mjs issue|pr|project <verb> [args...] | api <route> [args...]
// The one command an agent reaches the code host by (#2921): gh's arguments, for the deployment's repository on the host
// RT_CODE_HOST names, as the factory's own account where it has one (#2960). 64: a form this command does not have, or another
// host; nothing was sent.
import { spawnSync } from 'node:child_process';

import { productHost, productRepo, targetsOf } from '../lib/code-host/hosts.mjs';
import { addressShown, slugOf } from '../lib/code-host/remotes.mjs';
import { ConfigError, isMainModule } from '../lib/settings.mjs';

/** A route may be any of the host's. */
const FORMS = new Map(Object.entries({
  issue: ['view', 'list', 'create', 'edit', 'comment', 'close', 'reopen'],
  pr: ['view', 'list', 'diff', 'checks', 'create', 'edit', 'ready', 'comment', 'close', 'reopen', 'merge'],
  project: ['view', 'item-list', 'field-list', 'item-add', 'item-edit'],
  api: [],
}));
const USAGE = `it takes ${[...FORMS].map(([noun, verbs]) => (verbs.length ? `${noun} ${verbs.join('|')}` : `${noun} ROUTE`)).join(', ')}`;
/** As long as a list of many pages may take. */
const TIMEOUT = 300_000;

/** Why nothing is sent, or null. @param {string[]} args @param {string} host @returns {string | null} */
export function formRefusal(args, host) {
  const [noun = '', verb = ''] = args;
  const verbs = FORMS.get(noun);
  if (!verbs) return `${JSON.stringify(addressShown(noun))} is no form of this command: ${USAGE}`;
  if (verbs.length ? !verbs.includes(verb) : !verb) return `${JSON.stringify(`${noun} ${addressShown(verb)}`.trim())} is no form of this command: ${USAGE}`;
  const other = targetsOf(args, host).find((t) => t.host !== host);
  return other ? `${JSON.stringify(addressShown(other.text))} is on another host than ${host}, the deployment's` : null;
}

/**
 * No wait at a rate limit: an agent's shell ends sooner than one. The call then turns to REST, else fails with the host's words.
 * @param {string[]} args
 * @param {{ host?: Pick<import('../lib/code-host/hosts.mjs').Adapter, 'host' | 'runner'>, repo?: string, spawn?: (cmd: string, args: string[], opts: object) => { status: number | null, signal?: string | null, stdout?: any, stderr?: any, error?: Error }, env?: NodeJS.ProcessEnv, out?: (text: string | Buffer) => void, err?: (text: string) => void }} [io]
 * @returns {number}
 */
export function main(args, { host = productHost(), repo = slugOf(productRepo()), spawn = spawnSync, env = process.env, out = (text) => process.stdout.write(text), err = (text) => process.stderr.write(text) } = {}) {
  const refused = formRefusal(args, host.host);
  if (refused) {
    err(`host: refused: ${refused}; nothing was sent\n`);
    return 64;
  }
  /** What the host's own tool printed last, its bytes: the runner trims their text, and a REST answer in its place has no line end of its own. */
  let printed = Buffer.alloc(0);
  /** The caller's stdin is the tool's own, which alone knows every form that reads it. @param {string} cmd @param {string[]} argv @param {{ input?: string }} opts */
  const run = (cmd, argv, opts) => {
    // No encoding gives bytes; 'buffer' by its name would refuse a REST twin's body, which is text.
    const r = spawn(cmd, argv, { ...opts, encoding: undefined, stdio: [opts.input == null ? 'inherit' : 'pipe', 'pipe', 'pipe'] });
    if (r.error || r.status !== 0) throw Object.assign(r.error ?? new Error(`${cmd} stopped with ${r.status ?? r.signal}`), { status: r.status, signal: r.signal, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') });
    err(String(r.stderr ?? ''));
    printed = Buffer.from(r.stdout);
    return String(printed);
  };
  try {
    const text = host.runner(args, undefined, { run, env: { ...env, GH_REPO: repo, GH_HOST: host.host }, timeout: TIMEOUT, waits: [] });
    out(text === String(printed).trim() ? printed : `${text}\n`);
    return 0;
  } catch (error) {
    const e = /** @type {{ status?: number | null, stdout?: string, stderr?: string, noToken?: boolean, message: string }} */ (error);
    out(e.stdout ?? '');
    err((!e.noToken && e.stderr) || (e.status ? '' : `host: ${e.message}\n`));
    return e.status || 1;
  }
}

if (isMainModule(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error(`host: ${error.message}`);
    process.exitCode = 1;
  }
}
