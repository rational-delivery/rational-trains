// OSV-Scanner over the lockfile and the Supabase functions' remote imports; docs/designs/static-analysis/osv.md has the rules.
// Suppressions are applied here, never by the scanner: it runs with an empty config, so an entry needs its reason and date.
// A scan that may have read less than it was given throws: exit 127 (no database) still writes a clean-looking JSON.
import fs from 'node:fs';
import path from 'node:path';
import { placesOf } from '../../lib/product.mjs';
import { ConfigError, NONE, REPO_ROOT } from '../../lib/settings.mjs';
import { declared, installOpen, JS, lockfileOf, selection } from '../../lib/seams/product-adapter.mjs';
import { productGiven } from '../../lib/system-root.mjs';
import { CONTEXT_FILE, readContextFile } from './context.mjs';

/** The reference adapter's lockfiles the runner's image installs by, by their manager (#1935). @type {Record<string, string>} */
export const LOCKFILES = Object.freeze(Object.fromEntries(JS.lockfiles.filter((l) => l.installs).map((l) => [l.manager, l.file])));
export const LOCKFILE = LOCKFILES.pnpm;
/**
 * The lockfiles the gate needs one of (#1935): the declared adapter's, the reference's where none is; none for a
 * declaration that cannot be read, so the gate applies and run() refuses it.
 * @param {string} root @param {string | null} [adapter] RT_PRODUCT_ADAPTER; null: unset @returns {string[]}
 */
export function lockfilesNamed(root, adapter = declared()) {
  try {
    return (selection(root, adapter).adapter ?? JS).lockfiles.map((l) => l.file);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return [];
  }
}
/** @param {string[]} names @returns {string[][]} */
const oneOf = (names) => (names.length ? [names] : []);
/** No lockfile, no packages to check: not applicable. */
export const FROM_ROOT = oneOf(lockfilesNamed(REPO_ROOT, productGiven() ? declared() : null));
/** @public FROM_ROOT of another tree (#2659): run.mjs reads it through import(), which knip cannot follow @param {{ root: string, fact: (key: string) => string | null }} tree */
export const fromRootOf = ({ root, fact }) => oneOf(lockfilesNamed(root, fact('productAdapter')));
/** Its one binary, in the runner image: a machine without it surveys osv as not applicable. */
export const FROM_PATH = ['osv-scanner'];
/** @public the analysis classes it serves (#2589): run.mjs and declare.mjs read it through import(), which knip cannot follow */
export const CLASSES = Object.freeze([{ class: 'vulnerabilities', metric: '*', unit: 'findings', direction: 'lower' }]);
/** @param {string} root @returns {(file: string) => boolean} */
const inRoot = (root) => (file) => fs.existsSync(path.join(root, file));

/**
 * The lockfile the product adapter reads at the root (#1935): it throws when the root has two it installs by, or none.
 * @param {string} root @param {string | null} [adapter] RT_PRODUCT_ADAPTER; null: unset @returns {string}
 */
export function lockfileAt(root, adapter = declared()) {
  const chosen = selection(root, adapter);
  const lock = lockfileOf(chosen.adapter, inRoot(root));
  if (!lock) throw new ConfigError(installOpen(chosen));
  return lock.file;
}

/**
 * The lockfile the gate scans, `{ file, format }`, or why it scans none: no adapter, a lockfile the adapter keeps from
 * OSV, or a format with no parser here. Two installing lockfiles throw.
 * @param {string} root @param {string | null} [adapter] RT_PRODUCT_ADAPTER; null: unset
 * @returns {{ file: string, format: string } | { notApplicable: string }}
 */
export function scannedLockfile(root, adapter = declared()) {
  const chosen = selection(root, adapter);
  const lock = lockfileOf(chosen.adapter, inRoot(root));
  if (!chosen.adapter) return { notApplicable: chosen.value === NONE ? 'RT_PRODUCT_ADAPTER is none: no adapter declares a lockfile to scan' : `no product adapter: the root holds none of ${JS.lockfiles.map((l) => l.file).join(', ')}` };
  if (!lock) return { notApplicable: `the repository has none of the adapter ${chosen.adapter.id}'s lockfiles (${chosen.adapter.lockfiles.map((l) => l.file).join(', ')})` };
  if (!lock.osv) return { notApplicable: `${lock.file} is a ${lock.format} lockfile, which the adapter ${chosen.adapter.id} keeps from OSV (osv: false)` };
  if (!PARSERS.has(lock.format)) return { notApplicable: `${lock.file} is a ${lock.format} lockfile, which the OSV gate has no parser for` };
  return { file: lock.file, format: lock.format };
}
/** The suppressions at the repository's root, in OSV-Scanner's own format so a scan by hand reads the same file. */
export const CONFIG_FILE = 'osv-scanner.toml';
/** The folders an unset RT_IMPORT_ROOTS reads: the first product's Supabase functions (Deno) and Pages Functions. */
export const OLD_IMPORT_ROOTS = Object.freeze(['supabase/functions', 'functions']);
/**
 * The folders whose imports are read: RT_IMPORT_ROOTS; unset, the old ones; `none`, no folder.
 * @param {(key: string) => string | null} [fact]  productFact, or a test's
 */
export const importRoots = (fact) => placesOf('importRoots', OLD_IMPORT_ROOTS, fact);
export const MAX_DAYS_AHEAD = 90;

export const UNPINNED = 'unpinned-import';
export const UNCHECKED = 'unchecked-import';
export const INVALID_SUPPRESSION = 'invalid-suppression';
export const STALE_SUPPRESSION = 'stale-suppression';
export const UNRATED = 'unrated';

const DAY_MS = 24 * 60 * 60 * 1000;
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|jsonc?)$/;
/** One exact version: what a lockfile holds, and the only thing the OSV database can be asked about. */
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
/** A quoted text that names a package the way Deno imports one, wherever it stands: an import, an `export … from`, an import map's value. */
const NAMED = /(['"`])((?:npm:|jsr:|https?:\/\/esm\.sh\/)[^'"`\s]*)\1/g;
/** A template text that goes on with `${`: a name or version put in at run time, whatever stands inside the braces. */
const COMPUTED = /(`)((?:npm:|jsr:|https?:\/\/esm\.sh\/)[^'"`\s]*?\$\{)/g;
/** Any other URL in an import's place. A URL elsewhere in the code is an address the code calls, not code it loads. */
const REMOTE = /\b(?:from|import)\s*\(?\s*(['"`])(https?:\/\/[^'"`\s]+)\1/g;

const posix = (file) => file.split(path.sep).join('/');

function nameAndSpec(text) {
  const m = /^(@[^/@\s]+\/[^/@\s]+|[^/@\s]+)(?:@([^/\s]*))?(?:\/.*)?$/.exec(text);
  return m ? { name: m[1], spec: (m[2] ?? '').split('&')[0] } : null;
}

/** A name a registry can hold. One put together in the code (`${name}`) is not a name, and nothing can be asked about it. */
const REGISTRY_NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i;
const named = (ecosystem, pkg) => ({ ecosystem, name: pkg.name, spec: pkg.spec, pinned: EXACT.test(pkg.spec) && REGISTRY_NAME.test(pkg.name) });
const unknown = (name) => ({ ecosystem: 'url', name, spec: '', pinned: true });
/** A registry named with no package after it (`'npm:' + name`): an import with no exact version, so unpinned. */
const computed = (ecosystem) => ({ ecosystem, name: '', spec: '', pinned: false });

/**
 * What one import specifier names, as `{ ecosystem, name, spec, pinned }[]`: `url` for what OSV has no records for.
 * An esm.sh URL can name several packages (`?deps=`); empty for a text that is not a remote import.
 */
export function parseSpecifier(specifier) {
  const text = String(specifier).trim();
  const scheme = /^(npm|jsr):\/?(.*)$/.exec(text);
  if (scheme) {
    const pkg = nameAndSpec(scheme[2]);
    return [pkg ? named(scheme[1], pkg) : computed(scheme[1])];
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    return [];
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return [];
  let rest = url.pathname;
  try {
    rest = decodeURIComponent(rest);
  } catch {
    // A path that is not well-formed is read as it is written.
  }
  if (url.hostname !== 'esm.sh') return [unknown(`${url.hostname}${rest}`)];
  // esm.sh/<build>/<name>@<version>/<file>: `v135/` and `stable/` are a build of esm.sh itself, `*` marks every dependency external.
  rest = rest.replace(/^\/+/, '').replace(/^(?:v\d+|stable)\//, '').replace(/^\*/, '');
  // A GitHub repository or a pull request's build: code, and no package of any registry.
  if (/^(?:gh|pr)\//.test(rest)) return [unknown(`esm.sh/${rest}`)];
  const jsr = rest.startsWith('jsr/');
  const pkg = nameAndSpec(jsr ? rest.slice('jsr/'.length) : rest);
  if (!pkg) return [computed(jsr ? 'jsr' : 'npm')];
  const out = [named(jsr ? 'jsr' : 'npm', pkg)];
  // ?deps=react@18.2.0,react-dom@18.2.0 names the versions of the package's own dependencies.
  for (const dep of (url.searchParams.get('deps') ?? '').split(',')) {
    const depPkg = dep.trim() ? nameAndSpec(dep.trim()) : null;
    if (depPkg) out.push(named('npm', depPkg));
  }
  return out;
}

export function importsIn(text) {
  const source = String(text);
  const found = new Map();
  for (const pattern of [NAMED, COMPUTED, REMOTE]) {
    for (const match of source.matchAll(pattern)) {
      // Where the quoted text starts: the same import met by two patterns is one import, read as the first that met it.
      const at = match.index + match[0].lastIndexOf(match[2]);
      if (!found.has(at)) found.set(at, match[2]);
    }
  }
  const out = [];
  for (const at of [...found.keys()].sort((a, b) => a - b)) {
    const line = source.slice(0, at).split('\n').length;
    for (const pkg of parseSpecifier(found.get(at))) out.push({ line, specifier: found.get(at), ...pkg });
  }
  return out;
}

/** Every remote import under the folders of `root`, with file and line; throws for a missing folder, which would read clean. */
export function listImports(root, roots = importRoots()) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(file);
      } else if (entry.isFile() && SOURCE_FILE.test(entry.name)) {
        for (const found of importsIn(fs.readFileSync(file, 'utf8'))) out.push({ file: posix(path.relative(root, file)), ...found });
      }
    }
  };
  for (const folder of roots) {
    const dir = path.join(root, folder);
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`the folder ${folder} is not there: RT_IMPORT_ROOTS in rational-trains.product.conf (unset: OLD_IMPORT_ROOTS in rational-trains/ci/static/osv.mjs) names where the functions' code is`);
    }
    walk(dir);
  }
  return out;
}

const keyOf = (pkg) => `${pkg.name}@${pkg.version ?? pkg.spec}`;

const component = ({ name, version }) => ({ type: 'library', name, version, purl: `pkg:npm/${name.split('/').map(encodeURIComponent).join('/')}@${encodeURIComponent(version)}` });

/**
 * A lockfile's packages as each `name@version`'s line and the count of plain registry versions (the fewest a scan can
 * have read), by the parser of its format; throws for a format with none, and with no packages.
 * @param {string} text @param {string} [file] @param {string} [format] the adapter's, else the reference's for `file`
 */
export function lockfilePackages(text, file = LOCKFILE, format = formatOf(file)) {
  const parse = format ? PARSERS.get(format) : undefined;
  if (!parse) throw new Error(`${file} is ${format ? `a ${format} lockfile` : 'no lockfile the reference adapter declares'}, which the OSV gate has no parser for`);
  return parse(text, file);
}

/** pnpm-lock.yaml's `packages:`. @param {string} text @param {string} file */
function pnpmLockPackages(text, file) {
  const lines = new Map();
  let plain = 0;
  let inside = false;
  let current = null;
  String(text)
    .split(/\r?\n/)
    .forEach((raw, i) => {
      if (/^\S/.test(raw)) {
        inside = /^packages:\s*$/.test(raw);
        current = null;
        return;
      }
      if (!inside) return;
      const head = /^ {2}(\S.*?):(?: \{.*\})?\s*$/.exec(raw);
      if (head) {
        const pkg = /^(@[^/@]+\/[^@]+|[^@]+)@(.+)$/.exec(head[1].replace(/^(['"])(.*)\1$/, '$2'));
        current = pkg ? { name: pkg[1], line: i + 1 } : null;
        if (!pkg) return;
        if (!lines.has(`${pkg[1]}@${pkg[2]}`)) lines.set(`${pkg[1]}@${pkg[2]}`, i + 1);
        if (EXACT.test(pkg[2])) plain += 1;
        return;
      }
      const version = /^ {4}version: ['"]?([^'"\s]+)['"]?\s*$/.exec(raw);
      if (version && current && !lines.has(`${current.name}@${version[1]}`)) lines.set(`${current.name}@${version[1]}`, current.line);
    });
  if (!lines.size) throw new Error(`${file} has no "packages:" section that can be read`);
  return { lines, plain };
}

/** package-lock.json's `packages` as lockfilePackages gives pnpm's; a link is the workspace's own. Throws when it names none. @param {string} text @param {string} file */
function npmLockPackages(text, file) {
  let packages;
  try {
    packages = JSON.parse(text)?.packages;
  } catch {
    packages = null;
  }
  const at = new Map();
  String(text)
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const key = /^\s*"([^"]*node_modules\/[^"]+)":\s*\{/.exec(raw)?.[1];
      if (key && !at.has(key)) at.set(key, i + 1);
    });
  const lines = new Map();
  let plain = 0;
  for (const [key, entry] of Object.entries(packages && typeof packages === 'object' ? packages : {})) {
    // An alias (`"x": "npm:lodash@4"`) is installed at node_modules/x and names its package in `name`, as the scanner does.
    const installed = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(key)?.[1];
    const name = installed && (typeof entry?.name === 'string' && entry.name ? entry.name : installed);
    if (!name || entry?.link === true || typeof entry?.version !== 'string' || lines.has(`${name}@${entry.version}`)) continue;
    lines.set(`${name}@${entry.version}`, at.get(key));
    if (EXACT.test(entry.version)) plain += 1;
  }
  if (!lines.size) throw new Error(`${file} has no "packages" with a version that can be read`);
  return { lines, plain };
}

/** The parser of each lockfile format the gate reads, by the format an adapter declares (#1935). */
const PARSERS = new Map([['pnpm-lock', pnpmLockPackages], ['npm-lock', npmLockPackages]]);
/** @param {string} file @returns {string | undefined} its format, as the reference adapter declares it */
const formatOf = (file) => JS.lockfiles.find((l) => l.file === path.basename(file))?.format;

export function lockfileChanges(baseText, headText, file = LOCKFILE, format = formatOf(file)) {
  const base = lockfilePackages(baseText, file, format).lines;
  return [...lockfilePackages(headText, file, format).lines.keys()].filter((key) => !base.has(key)).sort();
}

/**
 * What the branch changed, from the run's context: `files` and `lockfile` (null: no lockfile finding is drift); null when
 * the context does not say, or the branch changed the suppressions: a finding it un-hid is its own.
 * @param {{ files: string[], lockfile?: string[] } | null} changed  readContextFile's `changed`
 */
export function branchOf(changed) {
  if (!Array.isArray(changed?.files) || changed.files.includes(CONFIG_FILE)) return null;
  return { files: new Set(changed.files), lockfile: Array.isArray(changed.lockfile) ? new Set(changed.lockfile) : null };
}

const noteOf = (vuln) => `${keyOf(vuln)} ${vuln.ids.find((id) => id.startsWith('GHSA-')) ?? vuln.ids[0]}`;

const utcDay = (date) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());

/** A one-line TOML basic string's text, a comment after it allowed; null otherwise. It ends at its first unescaped quote. */
function quoted(value) {
  const m = /^("(?:[^"\\]|\\.)*")\s*(?:#.*)?$/.exec(value);
  if (!m) return null;
  try {
    const text = JSON.parse(m[1]);
    return typeof text === 'string' ? text : null;
  } catch {
    return null;
  }
}

function dayOf(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})\s*(?:#.*)?$/.exec(value);
  if (!m) return null;
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(at).toISOString().slice(0, 10) === `${m[1]}-${m[2]}-${m[3]}` ? at : null;
}

/**
 * osv-scanner.toml as the suppressions in force on `today`: `active` and `expired` entries `[{ id, line }]` and the
 * `invalid` lines, whose entry suppresses nothing. A date is the day the entry stops, 00:00 UTC, as the scanner reads it.
 */
export function parseSuppressions(text, { today = new Date() } = {}) {
  const now = today.getTime();
  const latest = utcDay(today) + MAX_DAYS_AHEAD * DAY_MS;
  const entries = [];
  const invalid = [];
  let entry = null;
  String(text)
    .split(/\r?\n/)
    .forEach((raw, i) => {
      const line = raw.trim();
      if (!line || line.startsWith('#')) return;
      if (line === '[[IgnoredVulns]]') {
        entry = { line: i + 1, whole: true };
        entries.push(entry);
        return;
      }
      const bad = () => {
        invalid.push(i + 1);
        if (entry) entry.whole = false;
      };
      if (line.startsWith('[')) {
        // Another table: its lines are not an entry's, whatever they say.
        invalid.push(i + 1);
        entry = null;
        return;
      }
      const pair = /^(id|reason|ignoreUntil)\s*=\s*(.+)$/.exec(line);
      if (!entry || !pair || Object.hasOwn(entry, pair[1])) return bad();
      const value = pair[1] === 'ignoreUntil' ? dayOf(pair[2]) : quoted(pair[2])?.trim() || null;
      if (value === null) return bad();
      entry[pair[1]] = value;
    });
  const active = [];
  const expired = [];
  for (const e of entries) {
    const complete = e.id !== undefined && e.reason !== undefined && e.ignoreUntil !== undefined;
    if (!complete || e.ignoreUntil > latest) {
      // Said at the entry's first line, unless a line of it was already named.
      if (e.whole) invalid.push(e.line);
      continue;
    }
    if (!e.whole) continue;
    (now >= e.ignoreUntil ? expired : active).push({ id: e.id, line: e.line });
  }
  return { active, expired, invalid: invalid.sort((a, b) => a - b) };
}

const real = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
};
/** Whether two paths are one file: the scanner names a source by its absolute path, which may spell a linked folder the other way. */
const samePath = (a, b) => a === b || real(a) === real(b);

const SEVERITY_WORDS = { CRITICAL: 'critical', HIGH: 'high', MODERATE: 'medium', MEDIUM: 'medium', LOW: 'low' };
const ORDER = ['critical', 'high', 'medium', 'low'];

/** The rule a vulnerability counts under: its group's highest CVSS score in CVSS's bands, else its sources' words, else `unrated`. */
export function severityOf(group, vulnerabilities = []) {
  const score = group?.max_severity === '' || group?.max_severity == null ? NaN : Number(group.max_severity);
  if (Number.isFinite(score)) return score >= 9 ? 'critical' : score >= 7 ? 'high' : score >= 4 ? 'medium' : 'low';
  const ids = new Set(group?.ids ?? []);
  const words = vulnerabilities
    .filter((v) => ids.has(v?.id))
    .map((v) => SEVERITY_WORDS[String(v?.database_specific?.severity ?? '').toUpperCase()])
    .filter(Boolean);
  return ORDER.find((word) => words.includes(word)) ?? UNRATED;
}

/**
 * The scanner's JSON as `[{ source, name, version, ids, severity }]` and the lockfile packages it checked; throws unless
 * it is a whole scan of what it was given (`atLeast` packages, every `handed` import).
 */
export function readScan(output, { lockfilePath, sbomPath = null, atLeast = 1, handed = [] }) {
  if (output === null || typeof output !== 'object' || !Array.isArray(output.results)) throw new Error("OSV-Scanner's output is not the JSON expected (results)");
  const packagesOf = (file) => {
    const results = output.results.filter((result) => typeof result?.source?.path === 'string' && samePath(result.source.path, file));
    if (results.some((result) => !Array.isArray(result.packages))) throw new Error("OSV-Scanner's output is not the JSON expected (packages)");
    return results.flatMap((result) => result.packages);
  };
  const checked = (entry) => entry?.package?.ecosystem === 'npm' && typeof entry.package.name === 'string' && typeof entry.package.version === 'string';

  const fromLockfile = packagesOf(lockfilePath);
  // A package the scanner could not name an ecosystem for was left out of its question to the database.
  const lockfileChecked = fromLockfile.filter(checked);
  if (lockfileChecked.length < atLeast) {
    throw new Error(`OSV-Scanner checked ${lockfileChecked.length} package${lockfileChecked.length === 1 ? '' : 's'} of ${path.basename(lockfilePath)}, which holds at least ${atLeast}`);
  }
  const fromImports = sbomPath === null ? [] : packagesOf(sbomPath);
  const back = new Set(fromImports.filter(checked).map((entry) => keyOf(entry.package)));
  const missing = handed.filter((pkg) => !back.has(keyOf(pkg)));
  if (missing.length) throw new Error(`OSV-Scanner did not check ${missing.length} of the ${handed.length} packages the functions import that were handed to it`);

  const found = [];
  const take = (source, entries) => {
    for (const entry of entries) {
      const groups = entry?.groups ?? [];
      const vulnerabilities = entry?.vulnerabilities ?? [];
      if (!Array.isArray(groups) || !Array.isArray(vulnerabilities)) throw new Error("OSV-Scanner's output is not the JSON expected (groups, vulnerabilities)");
      // A vulnerability with no group would be one this file never counts.
      if (vulnerabilities.length && !groups.length) throw new Error("OSV-Scanner's output lists a vulnerability in no group");
      if (groups.length && !checked(entry)) throw new Error("OSV-Scanner's output has a vulnerability for a package with no name or version");
      for (const group of groups) {
        const ids = [...new Set([...(group?.ids ?? []), ...(group?.aliases ?? [])])].filter((id) => typeof id === 'string' && id);
        if (!ids.length) throw new Error("OSV-Scanner's output has a vulnerability with no id");
        found.push({ source, name: entry.package.name, version: entry.package.version, ids, severity: severityOf(group, vulnerabilities) });
      }
    }
  };
  take('lockfile', fromLockfile);
  take('imports', fromImports);
  return { found, packages: lockfileChecked.length, notChecked: fromLockfile.length - lockfileChecked.length };
}

/**
 * The findings: unsuppressed vulnerabilities, the imports that cannot be checked, and what is wrong with the suppressions.
 * A package imported in several files is ONE finding: the first place carries the count, the others 0.
 */
export function findingsOf({ found, imports, lock, suppressions, branch = null, lockfile = LOCKFILE }) {
  const findings = [];
  const placesOf = new Map();
  for (const imp of imports) {
    const key = `${imp.ecosystem}:${imp.name}@${imp.spec}`;
    if (!placesOf.has(key)) placesOf.set(key, { ...imp, places: [] });
    placesOf.get(key).places.push({ file: imp.file, line: imp.line });
  }
  const once = (rule, severity, places, extra = {}) => places.forEach((place, i) => findings.push({ rule, severity, ...place, count: i === 0 ? 1 : 0, ...extra }));

  const used = new Set();
  let suppressed = 0;
  const bySource = { lockfile: 0, imports: 0 };
  let drift = 0;
  for (const vuln of found) {
    const by = suppressions.active.filter((entry) => vuln.ids.includes(entry.id));
    if (by.length) {
      for (const entry of by) used.add(entry);
      suppressed += 1;
      continue;
    }
    bySource[vuln.source] += 1;
    const places = vuln.source === 'lockfile' ? [] : (placesOf.get(`npm:${keyOf(vuln)}`)?.places ?? []);
    const outside = vuln.source === 'lockfile' ? Boolean(branch?.lockfile) && !branch.lockfile.has(keyOf(vuln)) : Boolean(branch) && places.length > 0 && places.every((p) => !branch.files.has(p.file));
    const extra = outside ? { drift: true, note: noteOf(vuln) } : {};
    if (outside) drift += 1;
    if (vuln.source === 'lockfile') {
      findings.push({ rule: vuln.severity, severity: vuln.severity, file: lockfile, line: lock.lines.get(keyOf(vuln)), ...extra });
    } else if (places.length) once(vuln.severity, vuln.severity, places, extra);
    else findings.push({ rule: vuln.severity, severity: vuln.severity });
  }
  for (const pkg of placesOf.values()) {
    if (!pkg.pinned) once(UNPINNED, 'warning', pkg.places);
    else if (pkg.ecosystem !== 'npm') once(UNCHECKED, 'info', pkg.places);
  }
  for (const line of suppressions.invalid) findings.push({ rule: INVALID_SUPPRESSION, severity: 'error', file: CONFIG_FILE, line });
  for (const entry of [...suppressions.expired, ...suppressions.active.filter((e) => !used.has(e))]) {
    findings.push({ rule: STALE_SUPPRESSION, severity: 'warning', file: CONFIG_FILE, line: entry.line });
  }
  return { findings, suppressed, bySource, drift };
}

export function handedOf(imports) {
  const seen = new Map();
  for (const imp of imports) {
    if (imp.ecosystem === 'npm' && imp.pinned) seen.set(`${imp.name}@${imp.spec}`, { name: imp.name, version: imp.spec });
  }
  return [...seen.keys()].sort().map((key) => seen.get(key));
}

const readText = (file, name, ifMissing) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (ifMissing !== undefined && error.code === 'ENOENT') return ifMissing;
    throw new Error(`${name} cannot be read (${error.code ?? error.name})`);
  }
};

/** The handed imports as a CycloneDX SBOM, for the scanner beside the lockfile. @param {string} tmp @param {any[]} handed @returns {string | null} */
function sbomOf(tmp, handed) {
  if (!handed.length) return null;
  const file = path.join(tmp, 'edge-imports.cdx.json');
  fs.writeFileSync(file, JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.5', version: 1, components: handed.map(component) }));
  return file;
}

export async function run(ctx, { today = new Date() } = {}) {
  const scanned = scannedLockfile(ctx.root);
  if ('notApplicable' in scanned) return scanned;
  const lockfile = scanned.file;
  const lockfilePath = path.join(ctx.root, lockfile);
  const lock = lockfilePackages(readText(lockfilePath, lockfile), lockfile, scanned.format);
  const suppressions = parseSuppressions(readText(path.join(ctx.root, CONFIG_FILE), CONFIG_FILE, ''), { today });
  const imports = listImports(ctx.root);
  const handed = handedOf(imports);

  let said;
  try {
    said = await ctx.exec('osv-scanner', ['--version']);
  } catch {
    throw new Error('OSV-Scanner is not on this machine: it is in the runner image, so its numbers come from a cloud run');
  }
  const version = /^osv-scanner version:\s*(\S+)/m.exec(`${said.stdout}\n${said.stderr}`)?.[1];
  if (said.code !== 0 || !version) throw new Error('OSV-Scanner does not say its version');

  // An empty config of the tool's own: without it the scanner applies the osv-scanner.toml beside the lockfile by itself.
  const noConfig = path.join(ctx.tmp, 'no-suppressions.toml');
  fs.writeFileSync(noConfig, '');
  const sbomPath = sbomOf(ctx.tmp, handed);
  const out = path.join(ctx.tmp, 'osv.json');
  const { code, signal, stderr } = await ctx.exec('osv-scanner', [
    'scan', 'source',
    '--lockfile', lockfilePath,
    ...(sbomPath ? ['--lockfile', sbomPath] : []),
    '--config', noConfig,
    '--format', 'json',
    '--all-packages',
    '--verbosity', 'error',
    '--output-file', out,
  ]);
  // 0: nothing found, 1: something found; anything else is a scan that did not end (127 naming the database: the network).
  if (code !== 0 && code !== 1) {
    if (/osv\.dev|vulnmatch/i.test(stderr)) throw new Error(`the OSV database could not be reached (OSV-Scanner exited ${code}), so nothing was checked`);
    throw new Error(`OSV-Scanner ${code === null ? `was killed by ${signal}` : `exited ${code}`}: it broke before it could report`);
  }
  // With `--verbosity error` a scan that went well says nothing there.
  if (stderr.trim()) throw new Error(`OSV-Scanner reported an error and exited ${code}, so its counts cannot be trusted`);
  let output;
  try {
    output = JSON.parse(fs.readFileSync(out, 'utf8'));
  } catch (error) {
    throw new Error(`OSV-Scanner left no JSON that can be read (${error.code ?? error.name})`);
  }
  const scan = readScan(output, { lockfilePath, sbomPath, atLeast: lock.plain, handed });
  // Its exit status and its list must say the same thing: a list cut short would otherwise pass as a clean scan.
  if ((code === 1) !== (scan.found.length > 0)) {
    throw new Error(`OSV-Scanner exited ${code} and its output lists ${scan.found.length} vulnerabilit${scan.found.length === 1 ? 'y' : 'ies'}: the two disagree`);
  }
  const branch = branchOf(readContextFile(path.join(ctx.root, CONTEXT_FILE)).changed);
  const { findings, suppressed, bySource, drift } = findingsOf({ found: scan.found, imports, lock, suppressions, branch, lockfile });
  return {
    version,
    findings,
    metrics: {
      packages: scan.packages,
      'packages-not-checked': scan.notChecked,
      'import-places': imports.length,
      'imports-checked': handed.length,
      'vulnerabilities-in-lockfile': bySource.lockfile,
      'vulnerabilities-in-imports': bySource.imports,
      suppressed,
      'vulnerabilities-drift': drift,
    },
  };
}
