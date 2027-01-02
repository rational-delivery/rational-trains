// @ts-check
// What in git's configuration signs in by itself, so that no helper is asked: a URL with a password, a rewrite to one, an
// Authorization header (#1587). A car refuses every one (train/car-identity.mjs), the factory those of the product's repository
// alone (#2961). Each is said by its key and never by its value. It imports nothing of the system's: the session hook's copy carries it.
import { spawnSync } from 'node:child_process';

/** @typedef {{ key: string, value: string }} Entry */
/** @typedef {{ base: string, kind: string, from: string }} Rewrite */

const AUTHORITY = /([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^/?#\s]*)/g;
const REMOTE = /^remote\..+\.(?:url|pushurl)$/i;
const REWRITE = /^url\.(.+)\.(insteadof|pushinsteadof)$/i;
const HEADER = /^http\.(?:(.+)\.)?extraheader$/i;

/** git takes such a URL's own password and asks no helper; a user alone is not one. @param {string} text */
export function carriesPassword(text) {
  for (const m of String(text ?? '').matchAll(AUTHORITY)) {
    const at = m[2].lastIndexOf('@');
    if (at > 0 && m[2].slice(0, at).includes(':')) return true;
  }
  return false;
}

/** The whole user part: a token is just as often the user. @param {string} text */
export const redacted = (text) =>
  String(text ?? '').replace(AUTHORITY, (all, scheme, authority) => {
    const at = authority.lastIndexOf('@');
    return at > 0 ? `${scheme}<redacted>${authority.slice(at)}` : all;
  });

/** The effective configuration in a folder, the environment's own overrides in it; or why it cannot be read. @param {string} cwd @param {Record<string, string | undefined>} env @returns {{ listing: string } | { why: string }} */
export function configuredIn(cwd, env) {
  const r = spawnSync('git', ['-C', cwd, 'config', '--list', '-z'], { encoding: 'utf8', env, maxBuffer: 16 << 20 });
  if (r.status === 0) return { listing: r.stdout };
  return { why: `git's configuration in ${cwd} could not be read (${String(r.stderr || r.error?.message || '').trim().split('\n')[0].slice(0, 160)}), so a URL with a password in it cannot be ruled out` };
}

/** @param {string} listing git config --list -z @returns {Entry[]} */
export const entriesOf = (listing) =>
  String(listing ?? '').split('\0').filter(Boolean).map((entry) => {
    const nl = entry.indexOf('\n');
    return nl < 0 ? { key: entry, value: '' } : { key: entry.slice(0, nl), value: entry.slice(nl + 1) };
  });

/** @param {Entry} entry */
const remoteSaid = ({ key, value }) => `${key} carries a password (${redacted(value)})`;
/** @param {Rewrite} rewrite */
const rewriteSaid = ({ base, kind }) => `url.${redacted(base)}.${kind} rewrites a URL to one that carries a password`;
/** @param {Entry} entry */
const headerSaid = ({ key }) => `${redacted(key)} sends an Authorization header`;
/** @param {Entry} entry */
const signsIn = ({ value }) => /^\s*authorization\s*:/i.test(value);
/** @param {Entry} entry @returns {Rewrite[]} */
const rewriteIn = ({ key, value }) => {
  const [, base, kind] = REWRITE.exec(key) ?? [];
  return base ? [{ base, kind, from: value }] : [];
};

/** One line each, whatever repository it is for. @param {string} listing @returns {string[]} */
export const passwordUrls = (listing) =>
  entriesOf(listing).flatMap((entry) => {
    if (REMOTE.test(entry.key)) return carriesPassword(entry.value) ? [remoteSaid(entry)] : [];
    if (HEADER.test(entry.key)) return signsIn(entry) ? [headerSaid(entry)] : [];
    return rewriteIn(entry).filter(({ base }) => carriesPassword(base)).map(rewriteSaid);
  });

/** Whether an environment's git signs in by a car's own identity, by the helper train/car-identity.mjs gives it. @param {Record<string, string | undefined>} env */
export const signsInAsCar = (env) => Object.entries(env).some(([name, value]) => /^GIT_CONFIG_VALUE_\d+$/.test(name) && /\/car-identity\.mjs' credential --repo '/.test(String(value)));

/** The addresses the remotes have, as they are written. @param {Entry[]} entries */
export const remotesIn = (entries) => entries.filter(({ key }) => REMOTE.test(key));

/** The longest rule of a kind an address begins as, the first of two as long. @param {Entry[]} entries @param {string} address @param {string} kind */
const ruleFor = (entries, address, kind) => entries.flatMap(rewriteIn).filter((r) => r.kind.toLowerCase() === kind && address.startsWith(r.from)).reduce((/** @type {Rewrite | null} */ best, r) => (best && best.from.length >= r.from.length ? best : r), null);
/** The one git takes for a push before any other. @param {Entry[]} entries @param {string} address */
export const pushRule = (entries, address) => ruleFor(entries, address, 'pushinsteadof');

/** An address as git connects to it, and the rewrite that made it so. @param {Entry[]} entries @param {string} address @param {{ push?: boolean }} [o] @returns {{ to: string, by: Rewrite | null }} */
export function reached(entries, address, { push = false } = {}) {
  const by = (push ? pushRule(entries, address) : null) ?? ruleFor(entries, address, 'insteadof');
  return { to: by ? by.base + address.slice(by.from.length) : address, by };
}
/** Where a fetch and a push of it go. @param {Entry[]} entries @param {string} address */
export const bothWays = (entries, address) => [false, true].map((push) => reached(entries, address, { push }).to);

/** Whether git applies `http.<scope>.*` to an address, its path read without its case. @param {string | undefined} scope @param {string} address */
function covers(scope, address) {
  if (!scope) return true;
  if (!URL.canParse(scope)) return false;
  const [of, at] = [new URL(scope), new URL(address)];
  const [names, labels] = [of.hostname.split('.'), at.hostname.split('.')];
  if (of.protocol !== at.protocol || of.port !== at.port || (of.username && of.username !== at.username)) return false;
  if (names.length !== labels.length || names.some((n, i) => n !== '*' && n !== labels[i])) return false;
  return `${at.pathname}/`.toLowerCase().startsWith(`${of.pathname.replace(/\/$/, '')}/`.toLowerCase());
}

/**
 * The headers git may send to an address. An empty one clears those before it only where git reads it: git passes over an entry less
 * specific than one it took, so each of those must be as wide as it or wider. @param {Entry[]} entries @param {string} address
 */
function headersTo(entries, address) {
  /** @type {Entry[]} */
  let sent = [];
  /** @type {(string | undefined)[]} */
  const taken = [];
  for (const entry of entries.filter(({ key }) => HEADER.test(key))) {
    const scope = HEADER.exec(entry.key)?.[1];
    if (!covers(scope, address)) continue;
    if (entry.value) sent.push(entry);
    else if (taken.every((t) => !t || (scope && covers(t, scope)))) sent = [];
    taken.push(scope);
  }
  return sent;
}

/**
 * What would sign in to one repository in its helper's place: `addresses` are where it may be reached from beside the remotes,
 * `at` the addresses git then asks, `ours` whether an address is that repository.
 * @param {Entry[]} entries @param {{ addresses: readonly string[], at: readonly string[], ours: (address: string) => boolean }} of @returns {string[]}
 */
export function signsInTo(entries, { addresses, at, ours }) {
  const said = [...remotesIn(entries), ...addresses.map((value) => ({ key: '', value }))].flatMap((entry) =>
    [false, true].flatMap((push) => {
      const { to, by } = reached(entries, entry.value, { push });
      return ours(to) && carriesPassword(to) ? [by ? rewriteSaid(by) : remoteSaid(entry)] : [];
    }),
  );
  return [...new Set([...said, ...at.flatMap((address) => headersTo(entries, address)).filter(signsIn).map(headerSaid)])];
}
