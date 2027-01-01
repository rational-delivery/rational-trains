#!/usr/bin/env node
// @ts-check
// node train/watch/release-check.mjs [--json] [--plugin-root DIR]   the marketplace's newest release beside the plugin's, read at most once a day (#1653)
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { sourceRepo, webOf } from '../../lib/code-host/remotes.mjs';
import { wordsOf } from '../../lib/code-host/words.mjs';
import { isMain } from '../../lib/main.mjs';
import { readJson } from '../../lib/files.mjs';
import { sourceIn } from '../../lib/marketplace-source.mjs';
import { PIN_FILE } from '../../lib/pin.mjs';
import { checkoutRoot, systemRoot } from '../../lib/system-root.mjs';
import { reinstallLine } from '../../lib/reinstall.mjs';
import { inRange, outsideLine, supportedRange } from '../../lib/version.mjs';
import { catalog } from '../../lib/plugin-settings.mjs';
import { readyRelease } from '../fetched-release.mjs';
import { compare, parse } from '../version-words.mjs';
import { machineRoot } from './ui-settings.mjs';

export const CHECK_EVERY_MS = 24 * 60 * 60_000;
const RETRY_MS = 60 * 60_000;
const READ_MS = 5_000;
const SUMMARY_LIMIT = 160;
const FILE = 'release-check';

/** @typedef {{ name: string, repo: string | null, pinned: string | null, tags: () => Promise<string>, changelog: (version: string) => Promise<string | null> }} Adapter */
/** @typedef {{ checkedAt?: string, failedAt?: string, source?: string, latest?: string | null, summary?: { version: string, line: string } | null, range?: import('../../lib/version.mjs').Range }} Cache range: the newest's, from the tag list (#1982) */
/** @typedef {{ state: 'newer' | 'current' | 'unread' | 'unsourced', running: string | null, latest: string | null, summary: string | null, whatsNew: string | null, update: string | null, pinned: string | null, outside?: string, ready?: string }} Reading ready: the release `rt check` installed on this machine (#2674), whatever the marketplace's newest; update: the command, null where the product pins the marketplace at `pinned` and its copy refresh moves it; outside: the newest's range leaves `running` out, and the remedy (#1982) */

/** Never throws: a file that does not read, or holds no object, is empty. @param {string} file @returns {Record<string, any>} */
export const readObject = (file) => {
  const value = readJson(file, {});
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
};

/** @param {string} file @param {unknown} value */
function writeJson(file, value) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // #1821: mkdirSync's mode leaves a folder that was already there as it was; one of another owner is left to it.
  const kept = fs.statSync(dir);
  if (kept.mode & 0o077 && kept.uid === process.getuid?.()) fs.chmodSync(dir, 0o700);
  fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(`${file}.${process.pid}`, file);
}

/** The releases of a `git ls-remote --tags` listing, three- or four-part, oldest first. @param {string} listing @returns {string[]} */
const versionsOf = (listing) =>
  listing
    .split('\n')
    .flatMap((line) => /\trefs\/tags\/(v\d[\d.]*)$/.exec(line.trim())?.[1] ?? [])
    .filter((tag) => parse(tag))
    .map((tag) => tag.slice(1))
    .sort(compare);

/** @param {string} listing @returns {string | null} */
export const newestOf = (listing) => versionsOf(listing).at(-1) ?? null;

/** The changelog entry's one line: its first change's bold words and how many more. @param {string} text @param {string} version @returns {string | null} */
export function summaryOf(text, version) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^## v?\d/.test(l) && parse(l.slice(3).trim().split(/\s/)[0]) && compare(l.slice(3).trim().split(/\s/)[0], version) === 0);
  if (at < 0) return null;
  const end = lines.findIndex((l, i) => i > at && l.startsWith('## '));
  const bullets = lines.slice(at + 1, end < 0 ? undefined : end).filter((l) => l.startsWith('- '));
  if (!bullets.length) return null;
  const first = /^- \*\*(.+?)\*\*/.exec(bullets[0])?.[1] ?? bullets[0].slice(2);
  const more = bullets.length - 1;
  const line = `${first.replace(/\.$/, '')}${more ? `, and ${more} more change${more === 1 ? '' : 's'}` : ''}`;
  return line.length <= SUMMARY_LIMIT ? line : `${line.slice(0, SUMMARY_LIMIT - 1)}…`;
}

/** @param {string} cmd @param {string[]} args @returns {Promise<string>} */
const run = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: READ_MS, killSignal: 'SIGKILL', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_DIR: undefined } }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });

/**
 * The marketplace's source as Claude Code keeps it; null where the plugin was not added from one.
 * @param {any} source known_marketplaces.json's `source` @returns {Adapter | null}
 */
export function adapterOf(source) {
  const repo = source?.source === 'github' && typeof source.repo === 'string' ? source.repo : null;
  const at = repo ? sourceRepo(repo) : null;
  const remote = at ? webOf(at).clone : (source?.source === 'git' && source.url) || (source?.source === 'directory' && source.path) || null;
  if (typeof remote !== 'string') return null;
  return {
    name: remote,
    repo,
    pinned: typeof source.ref === 'string' && source.ref ? source.ref : null,
    tags: () => run('git', ['ls-remote', '--tags', remote]),
    changelog: async (version) => {
      if (!repo || !at) return null;
      const res = await fetch(wordsOf(at).raw(repo, 'CHANGELOG.md', `v${version}`), { signal: AbortSignal.timeout(READ_MS) });
      return res.ok ? res.text() : null;
    },
  };
}

/** #1766: the cache keeps a hash of the source, never its URL, which may carry a token. @param {Adapter} adapter */
export const sourceKey = (adapter) => createHash('sha256').update(adapter.name).digest('hex');

/** #1821: one cache per source, so two installs of other marketplaces never evict each other. @param {string} home @param {Adapter} adapter */
export const cacheFile = (home, adapter) => path.join(machineRoot(home), `${FILE}-${sourceKey(adapter).slice(0, 16)}.json`);

/** @param {Cache} kept @param {string} source @param {Date} now */
const due = (kept, source, now) => kept.source !== source || (!(now.getTime() - Date.parse(kept.checkedAt ?? '') < CHECK_EVERY_MS) && !(now.getTime() - Date.parse(kept.failedAt ?? '') < RETRY_MS));

/**
 * At most one read a day; offline or refused, the cache is kept and nothing is said, tried again in an hour.
 * @param {{ file: string, adapter: Adapter, now: Date }} o @returns {Promise<Cache>}
 */
async function refresh({ file, adapter, now }) {
  /** @type {Cache} */
  const kept = readObject(file);
  const source = sourceKey(adapter);
  if (!due(kept, source, now)) return kept;
  const same = kept.source === source ? kept : {};
  const versions = await adapter.tags().then(versionsOf, () => []);
  const latest = versions.at(-1) ?? null;
  if (!latest) {
    tryWrite(file, { ...same, source, failedAt: now.toISOString() });
    return same;
  }
  const summary = same.summary?.version === latest ? same.summary : await summaryRead(adapter, latest);
  const range = supportedRange(latest, versions);
  const fresh = { source, checkedAt: now.toISOString(), latest, summary, ...(range ? { range } : {}) };
  tryWrite(file, fresh);
  return fresh;
}

/** @param {Adapter} adapter @param {string} version */
async function summaryRead(adapter, version) {
  try {
    const text = await adapter.changelog(version);
    const line = text ? summaryOf(text, version) : null;
    return line ? { version, line } : null;
  } catch {
    return null;
  }
}

/** @param {string} file @param {Cache} value */
function tryWrite(file, value) {
  try {
    writeJson(file, value);
  } catch {
    // Unremembered: the next read tries again.
  }
}

/** @param {{ marketplace: string, key: string }} cat */
const updateOf = (cat) => `claude plugin marketplace update ${cat.marketplace} && claude plugin update ${cat.key}`;

/**
 * @param {{ running: string | null, cache: Cache, adapter: Adapter | null, cat: { marketplace: string, key: string }, copy?: boolean }} o copy: the product is on no pin, so a reinstall keeps its committed copy (#2830) @returns {Reading}
 */
export function readingOf({ running, cache, adapter, cat, copy = true }) {
  const none = { running, latest: null, summary: null, whatsNew: null, update: null, pinned: null };
  if (!adapter) return { state: 'unsourced', ...none };
  const latest = cache.source === sourceKey(adapter) ? cache.latest ?? null : null;
  if (!latest || !running || !parse(running)) return { state: 'unread', ...none, latest };
  if (compare(latest, running) <= 0) return { state: 'current', ...none, latest };
  const summary = cache.summary?.version === latest ? cache.summary.line : null;
  const whatsNew = adapter.repo ? webOf(sourceRepo(adapter.repo)).file('CHANGELOG.md', `v${latest}`) : null;
  const outside = cache.range && !inRange(running, cache.range) ? `${outsideLine(running, latest, cache.range)}: ${reinstallLine({ to: latest, copy })}` : null;
  return { state: 'newer', running, latest, summary, whatsNew, update: adapter.pinned ? null : updateOf(cat), pinned: adapter.pinned, ...(outside ? { outside } : {}) };
}

/** @param {{ pluginRoot: string, home?: string, account?: string, now?: Date, adapter?: Adapter | null, root?: string | null }} o root: the product's checkout @returns {Promise<Reading>} */
export async function check({ pluginRoot, home = os.homedir(), account = process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, '.claude'), now = new Date(), adapter, root = checkoutRoot(process.cwd()) }) {
  const cat = catalog(pluginRoot);
  const source = adapter === undefined ? adapterOf(sourceIn(account, cat.marketplace)) : adapter;
  const running = readObject(path.join(pluginRoot, '.claude-plugin/plugin.json')).version ?? null;
  const cache = source ? await refresh({ file: cacheFile(home, source), adapter: source, now }) : {};
  const ready = readyRelease(home);
  return { ...readingOf({ running: typeof running === 'string' ? running : null, cache, adapter: source, cat, copy: !(root && fs.existsSync(path.join(root, PIN_FILE))) }), ...(ready ? { ready } : {}) };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--plugin-root');
  const reading = await check({ pluginRoot: at >= 0 && argv[at + 1] ? path.resolve(argv[at + 1]) : systemRoot() }).catch(() => null);
  if (argv.includes('--json')) process.stdout.write(`${JSON.stringify(reading)}\n`);
  else if (reading?.state === 'newer') process.stdout.write(`Rational Trains ${reading.latest} is ${reading.ready === reading.latest ? 'ready' : 'available'} · you run ${reading.running}\n${reading.summary ?? 'what is in it could not be read'}\n${reading.outside ? `${reading.outside}\n` : ''}to update: ${reading.update ?? `the product pins it at ${reading.pinned}: its copy refresh moves it`}\n`);
  else process.stdout.write(`release check: ${reading?.state ?? 'not read'}${reading?.latest ? ` (newest ${reading.latest}, you run ${reading.running})` : ''}\n`);
}
