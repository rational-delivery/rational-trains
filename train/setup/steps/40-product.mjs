// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { SECRET_FILE_TEXT, scrubPosted } from '../../../cloud-reviewer/lib/scrub.mjs';
import { loadFacts, loadProduct } from '../../../lib/product.mjs';
import { ConfigError, ENV_FILE, GATE_NAMES, googleCloudOff, isGates, isProductLabel, isValid, NONE, parseEnvFile, parseEnvLines, parseRemote, plainPath, PRODUCT_FILE, readIfThere, REGISTRY, retiredGateNote } from '../../../lib/settings.mjs';
import { installNamesOf, installsByLockfile, lockfileOf, lockfilesHeld, selection } from '../../../lib/seams/product-adapter.mjs';
import { systemPrefix } from '../../../lib/system-root.mjs';
import { autopilotSaid, autopilotState } from '../../autopilot.mjs';
import { MARK } from '../../deployment.mjs';
import { CHANGELOG_ANCHOR, loadReleaseFiles } from '../../release-files.mjs';
import { compare, next, parse, trainLine, written } from '../../versions.mjs';
import { sideLabel } from '../bootstrap.mjs';
import { applyFile, planFile } from '../../../lib/settings-file.mjs';

const BAD = MARK.bad;
const SCRIPTS = Object.freeze(['test', 'lint', 'typecheck', 'build']);
const QA_DIRS = Object.freeze(['e2e', 'tests/e2e']);
const NPM_PLACEHOLDER = /no test specified/;
const TEST_ENTRY = /** @type {import('../../../lib/settings.mjs').Entry} */ (REGISTRY.find((e) => e.variable === 'RT_TEST_COMMAND'));
const INSTALL_ENTRY = /** @type {import('../../../lib/settings.mjs').Entry} */ (REGISTRY.find((e) => e.variable === 'RT_INSTALL_COMMAND'));
export const AGAIN = 'then run this step again';
export const NO_PRODUCT = "no product here: run the wizard again from your product's folder, or with --root <that folder>";
/** A loader's refusal names its file and line, and most say their fix; a step's own already ends in AGAIN. @param {Error} error */
export const settingsRefused = (error) => {
  const first = String(error.message).split('\n')[0];
  return first.includes('run this step again') ? first : `the settings: ${first.replace(/[.:;]?$/, ';')} ${AGAIN}`;
};
/** A setting read back other than as written, and the one fix where it comes from. @param {string} variable @param {string} value @param {{ value: string, level?: string, file?: string | null } | null | undefined} found */
export const readBackWrong = (variable, value, found) => {
  const fix = found?.level === 'env' ? `\`unset ${variable}\` in your shell` : found?.file ? `take that line out of ${path.basename(found.file)}` : `write \`${variable}=${value}\` into ${ENV_FILE}`;
  return `\`${variable}=${value}\` was written, but ${found ? found.value : 'nothing'} is read back: ${fix}, ${AGAIN}`;
};
/** What the root lacks that would tell how the product installs, as the adapter names it (#1938). @param {any} f the step's facts @returns {string} */
const lacking = (f) => (f.adapter === NONE ? 'RT_PRODUCT_ADAPTER is none, no lockfile' : f.adapter == null ? 'no product adapter' : `no ${f.installNames}`);
/** @param {any} f @returns {string} */
const installOpen = (f) => `${lacking(f)} at your product's root, so how it installs is not known: run this step again and give the command that installs its dependencies, or none`;
/** Why the runner's image cannot install with RT_INSTALL_COMMAND unset: no lockfile it installs by, or two. @param {any} f @param {string | undefined} install */
const installUnread = (f, install) => (install != null ? null : !f.runnerLock ? installOpen(f) : f.twoLocks);
const SECRET_NAME = /TOKEN|SECRET|PASSW|PRIVATE|API_KEY|_KEY$|CREDENTIAL/i;
export const HIDDEN = '(a secret, not shown)';

/** @param {string} name @param {string} value */
function secretShaped(name, value) {
  const entry = REGISTRY.find((e) => e.variable === name);
  if (entry?.secret || SECRET_FILE_TEXT.test(`${name}=${value}`)) return true;
  const encoded = scrubPosted(value) !== value;
  return entry ? encoded && !isValid(entry, value) : encoded || SECRET_NAME.test(name);
}

/** @param {string} yaml @returns {string[]} */
function workspaceGlobs(yaml) {
  const text = yaml.replace(/\r/g, '').replace(/(^|[ \t])#.*$/gm, '$1');
  const flow = /^packages[ \t]*:\s*\[([^\]]*)\]/m.exec(text)?.[1];
  const block = /^packages[ \t]*:[ \t]*((?:\n(?:[ \t-].*)?)*)/m.exec(text)?.[1] ?? '';
  const items = flow != null ? flow.split(',') : [...block.matchAll(/^[ \t]*-[ \t]*(.*)$/gm)].map((m) => m[1]);
  return items.map((s) => s.trim().replace(/^(['"])(.*)\1$/, '$2')).filter(Boolean);
}

/** Unset, never none: none would name a file or a glob, take no lanes or code repository, be no label, or install nothing (#60, #70, #604). */
export const LEFT_OUT = Object.freeze({
  RT_TEST_LANES: 'extra test lanes',
  RT_TEST_SOURCE: 'your own CI as the test source, the cloud run unless you name its checks',
  RT_REPO_CODE: 'a second repository of code',
  RT_REVIEW_FACTS: "notes for your reviewers",
  RT_TABOO_FILE: 'your own words the trains must never ship',
  RT_TEST_ALWAYS: 'tests that run on every change',
  RT_NOTES_GENERATED: 'a generated notes file',
  RT_PRODUCT_ADAPTER: 'the product adapter, detected at your root unless you name one',
  RT_INSTALL_COMMAND: 'the install command, which your lockfile gives',
  RT_RUNNER_DOCKERFILE: "your own runner image, the system's unless you name its Dockerfile",
  RT_INSTALL_INPUTS: 'the files an install command reads, which only a command needs',
  RT_RAILGUN_BASELINE_REPO: "the repository a hand-measured baseline was taken from",
  RT_STATIC_SOURCE: "the folders your code checks read, src unless you name them (:/ opens one from your repository's root, for a package beside the app)",
  RT_STATIC_EXTENSIONS: "the kinds of file your code checks read, each check's own unless you name them",
  RT_ESLINT_CONFIG: "the ESLint config your code check reads, ESLint's own unless you name it",
  RT_OWNERS: 'the people whose go a train accepts, where the deployment step named none: any go until you name them',
  RT_WORKTREE_PREFIX: "the name your cars' working folders start with, from your deployment's name",
  RT_AUTOPILOT_DECIDED: 'your recorded choice of how far your trains run on their own, until you make it',
});

/** @typedef {{ variable: string, value: string }} Wanted */
/** @typedef {{ variable: string, what: string, fix?: string }} Left  fix: what the person does, the step run again after it */

/** @param {string} root @param {string} rel */
const subdirs = (root, rel) => {
  try {
    return fs.readdirSync(path.join(root, rel), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => `${rel}/${d.name}`);
  } catch {
    return [];
  }
};

const FOLLOWED = 'only <folder>/* and plain folders are';

/** @param {string} root @param {(rel: string) => any} json @returns {{ dir: string, why: string | null }} */
function appDirOf(root, json) {
  const own = (/** @type {any} */ pkg) => SCRIPTS.some((s) => typeof pkg?.scripts?.[s] === 'string');
  const top = json('package.json');
  if (!top || own(top)) return { dir: '.', why: null };
  const listed = Array.isArray(top.workspaces) ? top.workspaces : (top.workspaces?.packages ?? []);
  const all = [...listed, ...workspaceGlobs(readIfThere(path.join(root, 'pnpm-workspace.yaml')) ?? '')]
    .filter((g) => typeof g === 'string')
    .map((g) => g.replace(/^(!?)(?:\.\/)+/, '$1').replace(/\/+$/, ''));
  const globs = all.filter((g) => !g.startsWith('!') && !/^\.?$/.test(g));
  const excluded = all.filter((g) => g.startsWith('!')).map((g) => g.slice(1));
  const base = (/** @type {string} */ g) => (g.endsWith('/*') ? g.slice(0, -2) : g);
  const unread = globs.filter((g) => !plainPath(base(g)));
  const dirs = globs.filter((g) => !unread.includes(g)).flatMap((g) => (g.endsWith('/*') ? subdirs(root, base(g)) : [g]));
  const apps = [...new Set(dirs)].filter((d) => plainPath(d) && !excluded.some((x) => path.posix.matchesGlob(d, x)) && own(json(`${d}/package.json`)));
  if (apps.length === 1) return { dir: apps[0], why: null };
  const why = apps.length > 1 ? `${apps.sort().join(', ')} each have scripts of their own` : unread.length ? `its workspace globs ${unread.join(', ')} are not followed, ${FOLLOWED}` : null;
  return { dir: '.', why };
}

/**
 * RT_GATES's proposal (#73): the gates the product's scripts give, then every static tool a product runs, each not
 * applicable where its packages or files are missing and held by its baseline's mode, so a survey's baselines hold.
 * @param {{ test: string, app: string[], root: string[], lanes: boolean }} found
 */
export function proposedGates({ test, app, root, lanes }) {
  const typed = app.includes('typecheck') ? ['typecheck', 'typing'] : [];
  return [test !== NONE && 'tests', app.includes('lint') && 'lint', root.includes('format:check') && 'format', ...typed, lanes && 'lanes', ...GATE_NAMES.tools].filter(Boolean).join(' ');
}

/** Its local level, which the product file never writes over: a value there settles the question (#600). @param {import('../wizard.mjs').Io} io */
const localPosthog = (io) => {
  try {
    return io.settings().atLevel('productPosthogProject', 'local');
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return null;
  }
};

/** #2599: an explicit answer's two lines, the mode and the owner's choice of it today; none while the question is unanswered. @param {unknown} answer @returns {Record<string, string>} */
const chosenOf = (answer) => (answer == null ? {} : { RT_AUTOPILOT: String(answer), RT_AUTOPILOT_DECIDED: `${answer} ${new Date().toISOString().slice(0, 10)}` });

/** @param {import('../../autopilot.mjs').AutopilotState} s */
function autopilotWhy(s) {
  if (s.refused) return `it cannot be read, so soft, the stricter mode, is in effect: ${s.refused}`;
  const from = s.level === 'project' ? `your product file (${PRODUCT_FILE}) says ${s.mode}` : `${s.mode} is in effect, the factory's default, with no line of your own`;
  return `${from}, and ${s.decided ? `the recorded choice, ${s.decided}, names another mode` : 'nobody recorded choosing it'}`;
}

/** The step's last line: the mode as the files give it now, or, in a dry run, as the answer's planned file `after` would. @param {any} f @param {Record<string, string>} chosen @param {string} after @param {import('../wizard.mjs').Io} io */
function autopilotEnd(f, chosen, after, io) {
  const line = parseEnvLines(after, PRODUCT_FILE).findLast((l) => l.name === 'RT_AUTOPILOT')?.line ?? null;
  const planned = { resolve: () => ({ value: chosen.RT_AUTOPILOT, level: /** @type {const} */ ('project'), file: PRODUCT_FILE, line, text: PRODUCT_FILE }), atLevel: (/** @type {string} */ _, /** @type {string} */ level) => (level === 'system' ? f.autopilot.factory : chosen.RT_AUTOPILOT_DECIDED) };
  const state = autopilotState(io.dryRun && chosen.RT_AUTOPILOT ? planned : io.settings());
  return { mark: state.valid ? MARK.ok : MARK.warn, text: autopilotSaid(state) };
}

/**
 * What the product adapter says of the root (#1935), plain values the plan prints: the environment's value over the file's.
 * @param {string} root @param {string | undefined} env @param {Record<string, string>} kept
 */
function adapterFacts(root, env, kept) {
  const atRoot = (/** @type {string} */ rel) => fs.existsSync(path.join(root, rel));
  let chosen;
  try {
    chosen = selection(root, env?.trim() || kept.RT_PRODUCT_ADAPTER || null, atRoot);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { refused: settingsRefused(error) };
  }
  const lock = lockfilesHeld(chosen.adapter, atRoot)[0] ?? null;
  let twoLocks = null;
  try {
    lockfileOf(chosen.adapter, atRoot);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    twoLocks = error.message;
  }
  return {
    adapter: chosen.value === NONE ? NONE : (chosen.adapter?.id ?? null),
    lockfile: lock?.manager ?? null,
    filters: Boolean(lock && chosen.adapter?.managers[lock.manager].filters),
    runnerLock: installsByLockfile(chosen, atRoot),
    installNames: installNamesOf(chosen),
    twoLocks,
  };
}

/** @param {import('../wizard.mjs').Io} io */
function detect(io) {
  const root = io.root;
  if (!root) return { refused: NO_PRODUCT };
  const at = (/** @type {string} */ rel) => path.join(root, rel);
  const json = (/** @type {string} */ rel) => {
    try {
      return JSON.parse(fs.readFileSync(at(rel), 'utf8'));
    } catch {
      return null;
    }
  };
  /** @type {Record<string, string>} */
  let kept;
  try {
    kept = Object.fromEntries(
      Object.entries(parseEnvFile(readIfThere(at(PRODUCT_FILE)) ?? '', PRODUCT_FILE))
        .filter(([, v]) => v !== '')
        .map(([k, v]) => [k, secretShaped(k, v) ? HIDDEN : v]),
    );
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { refused: settingsRefused(error) };
  }
  const adapter = adapterFacts(root, io.env.RT_PRODUCT_ADAPTER, kept);
  if ('refused' in adapter) return adapter;
  const { dir: found, why: foundWhy } = appDirOf(root, json);
  const appDir = kept.RT_APP_DIR ?? found;
  const manifest = appDir === '.' ? 'package.json' : `${appDir}/package.json`;
  const pkg = json(manifest) ?? {};
  const scripts = Object.entries(pkg.scripts ?? {}).filter(([, s]) => typeof s === 'string' && !NPM_PLACEHOLDER.test(s));
  const tests = scripts.map(([n]) => n).filter((n) => /^test(?:$|:)/.test(n) && isValid(TEST_ENTRY, n)).sort((a, b) => Number(a !== 'test') - Number(b !== 'test'));
  const tags = io.run('git', ['-C', root, 'tag', '--list', 'v*']).stdout.split('\n').map((t) => t.trim()).filter((t) => parse(t));
  const tag = tags.sort(compare).at(-1) ?? null;
  const ownText = readIfThere(at('VERSION'))?.trim() ?? null;
  const own = parse(ownText);
  const version = [own, parse(pkg.version), parse(tag)].filter((v) => v?.some(Boolean)).sort(compare).at(-1) ?? null;
  const said = [['VERSION says', ownText], [`${manifest} says`, pkg.version], ['the newest tag is', tag]].find(([, text]) => version && parse(text) && compare(parse(text), version) === 0);
  const behind = Boolean(own && version && compare(next(own, { kind: 'train', line: [version[0], version[1]] }), version) <= 0);
  const notes = kept.RT_NOTES_CHANGELOG ?? 'CHANGELOG.md';
  const notesText = readIfThere(at(notes));
  const dir = (/** @type {string} */ rel) => (fs.existsSync(at(rel)) ? rel : null);
  const origin = parseRemote(io.run('git', ['-C', root, 'remote', 'get-url', 'origin']).stdout.trim());
  return {
    label: isProductLabel(io.env.RT_PRODUCT_LABEL) ? /** @type {string} */ (io.env.RT_PRODUCT_LABEL) : sideLabel(root, origin?.name ?? path.basename(root)),
    labelInEffect: fs.existsSync(at(PRODUCT_FILE)),
    appDir,
    found,
    foundWhy,
    appName: typeof pkg.name === 'string' ? pkg.name : null,
    ...adapter,
    scripts: scripts.map(([n]) => n),
    tests,
    vitest: scripts.filter(([, s]) => /\bvitest\b/.test(s)).map(([n]) => n),
    version: version ? version.join('.') : null,
    versionAs: said ? `${said[0]} ${String(said[1]).trim()}` : null,
    versionFile: ownText,
    line: version ? `${version[0]}.${version[1] + Number(behind)}` : '1.0',
    behind,
    tag,
    manifest: typeof pkg.version === 'string' ? manifest : null,
    changelog: { file: notes, there: notesText != null, anchored: Boolean(notesText?.includes(CHANGELOG_ANCHOR)) },
    migrations: dir('supabase/migrations'),
    functions: dir('supabase/functions'),
    e2e: QA_DIRS.filter((d) => fs.existsSync(at(d))),
    qaDir: QA_DIRS.find((d) => fs.existsSync(at(`${d}/flows/index.mjs`))) ?? null,
    baselines: dir('.rational/baseline'),
    gates: proposedGates({ test: kept.RT_TEST_COMMAND ?? tests[0] ?? NONE, app: scripts.map(([n]) => n), root: Object.keys(json('package.json')?.scripts ?? {}), lanes: Boolean(kept.RT_TEST_LANES) }),
    kept,
    localPosthog: kept.RT_POSTHOG_PROJECT_ID == null ? localPosthog(io) : null,
    autopilot: autopilotState(io.settings()),
  };
}

/** Each question no longer asked, and what in the files answers it: #537 @param {any} f @returns {Record<string, string>} */
function settled(f) {
  if (f.refused) return {};
  const kept = ['RT_PRODUCT_LABEL', 'RT_VERSION_LINE', 'RT_PRODUCTION_URL', 'RT_TEST_COMMAND', 'RT_POSTHOG_PROJECT_ID', 'RT_COPY_UPDATE_RELEASE', 'RT_INSTALL_COMMAND', 'RT_GATES'].filter((v) => f.kept[v]).map((v) => [v, `${v}=${f.kept[v]}`]);
  if (f.localPosthog != null) kept.push(['RT_POSTHOG_PROJECT_ID', `RT_POSTHOG_PROJECT_ID=${f.localPosthog}, this machine's (${ENV_FILE} or its own folder), so ${PRODUCT_FILE} leaves it out`]);
  if (f.autopilot.valid) kept.push(['RT_AUTOPILOT', `RT_AUTOPILOT=${f.autopilot.mode}, chosen on ${f.autopilot.decided.split(' ')[1]}`]);
  const notes = f.changelog.anchored ? `${f.changelog.file} holds ${CHANGELOG_ANCHOR.trim()}` : f.kept.RT_NOTES_CHANGELOG && !f.changelog.there ? `RT_NOTES_CHANGELOG=${f.kept.RT_NOTES_CHANGELOG}` : null;
  return Object.fromEntries(notes ? [...kept, ['anchor', notes]] : kept);
}

/** @param {any} f */
export function questions(f) {
  if (f.refused) return [];
  const done = settled(f);
  return [
    { id: 'RT_PRODUCT_LABEL', text: "The label on GitHub that tells your product's trains, cars and known issues from the system's own: its name", default: f.label, why: f.labelInEffect ? 'the label in effect now, which your trains and close-outs already carry: another loses them' : 'set once: every train and close-out of your product is found by it, so a later change loses them', valid: isProductLabel },
    { id: 'RT_VERSION_LINE', text: "Your product's version line, as major.phase (1.0, say): every release the trains make is numbered on that line", default: f.line, why: !f.versionAs ? 'it has no version yet' : f.behind ? `${f.versionAs}, and VERSION says ${f.versionFile}: one phase up, so the first release is above both` : f.versionAs, essential: true },
    { id: 'RT_PRODUCTION_URL', text: "Where is your product live? After each release the trains check that this address serves the new version. Give the address (https, the site's root ending in /), a space, and where the version shows: https://your.site/ bundle (in the site's JavaScript bundle) or https://your.site/ page (in the page itself); none if your product has no site", default: NONE, why: 'none: a release ends once it is merged, with no site to check' },
    { id: 'RT_POSTHOG_PROJECT_ID', text: "Does your product send its usage to PostHog? Give its PostHog project id (a number), or none", default: NONE, why: "each train's report reads from it how reliable your product was in use; none: the report goes without that reading", valid: (/** @type {string} */ v) => v === NONE || /^[1-9][0-9]{0,11}$/.test(v) },
    { id: 'RT_COPY_UPDATE_RELEASE', text: 'When Rational Trains itself is updated in your repository, is that a release of your app? none: no new version and no release notes; version: a new version and its notes', default: NONE, why: 'an update changes only the tools that build your app, not the app itself', valid: (/** @type {string} */ v) => v === NONE || v === 'version' },
    ...(f.runnerLock ? [] : [{ id: 'RT_INSTALL_COMMAND', text: "The command that installs your product's dependencies, or none", why: `${f.adapter === NONE ? 'RT_PRODUCT_ADAPTER is none, so no lockfile is read' : `your repository has ${lacking(f)} at its root`}, and the system never guesses how your product installs`, valid: (/** @type {string} */ v) => isValid(INSTALL_ENTRY, v), essential: true }]),
    ...(f.tests.length < 2 ? [] : [{ id: 'RT_TEST_COMMAND', text: 'Which package.json script runs your main tests? Its name, or none', default: f.tests[0], why: `found: ${f.tests.join(', ')}`, valid: (/** @type {string} */ v) => v === NONE || f.tests.includes(v) }]),
    { id: 'RT_GATES', text: `Which checks fail your product's cloud test runs? Names separated by spaces (${GATE_NAMES.gates.join(', ')}, and the static tools), or none`, default: f.gates, why: 'from your scripts, and every static tool, each not applicable where your app lacks it; a gate left out still runs and fails nothing, so add it here once its script comes', valid: isGates },
    { id: 'RT_AUTOPILOT', text: 'How far do your trains run on their own? full, the default: Rational Trains runs as a full-cycle ADLC, the AI Factory: a trip with no security change is journalled and passes, and a routine fix car added after the go needs no fresh go; soft: every trip and every change to the plan after the go waits for you', default: 'full', why: autopilotWhy(f.autopilot), valid: /^(?:soft|full)$/, consent: true, fresh: true },
    ...(!f.changelog.there ? [] : [{ id: 'anchor', text: `Add the line ${CHANGELOG_ANCHOR.trim()} to ${f.changelog.file}, under its title (yes), or give the path of another notes file`, default: 'yes', why: 'each release writes its notes under that line', valid: (/** @type {string} */ v) => v === 'yes' || plainPath(v) }]),
  ].filter((q) => !Object.hasOwn(done, q.id));
}

/**
 * @param {any} f @param {Record<string, string>} asked
 * @returns {{ wanted: Wanted[], left: Left[], shared: string[] }}
 */
export function proposals(f, asked) {
  /** @type {Record<string, string | Omit<Left, 'variable'>>} */
  const detected = {
    ...Object.fromEntries(Object.entries(LEFT_OUT).map(([variable, what]) => [variable, { what }])),
    RT_APP_DIR: f.appDir,
    RT_QA_DIR: f.qaDir ?? NONE,
    RT_SYSTEM_LANES: 'skip',
    RT_INSTALL_FILTERS: !f.filters ? NONE : f.appName ? `${f.appName}...` : { what: `the package a ${f.lockfile} install starts from`, fix: `your app's package.json has no "name": give it one, ${AGAIN}` },
    RT_TEST_REPORT: f.vitest.includes(f.kept.RT_TEST_COMMAND ?? asked.RT_TEST_COMMAND) ? 'vitest-json' : NONE,
    // Never none by detection, which would read as a release without a version: rt#199
    RT_VERSION_FILE: 'VERSION',
    RT_VERSION_MANIFEST: f.manifest ?? NONE,
    RT_NOTES_GENERATE: f.kept.RT_NOTES_GENERATED ? { what: 'the command that writes your generated notes', fix: `your file names a generated notes file: add \`RT_NOTES_GENERATE=<the command that writes it>\` to ${PRODUCT_FILE}, ${AGAIN}` } : NONE,
    RT_MIGRATIONS_DIR: f.migrations ?? NONE,
    RT_FUNCTIONS_DIR: f.functions ?? NONE,
    RT_IMPORT_ROOTS: f.functions ?? NONE,
    RT_STATIC_BASELINES: f.baselines ?? NONE,
    RT_GATES: f.gates,
    ...asked,
  };
  /** @type {Wanted[]} */
  const wanted = [];
  /** @type {Left[]} */
  const left = [];
  const shared = [];
  for (const e of REGISTRY.filter((r) => r.levels.includes('project') && f.kept[r.variable] == null)) {
    if (e.levels.length > 1 && !Object.hasOwn(asked, e.variable)) {
      shared.push(e.variable);
      continue;
    }
    const value = Object.hasOwn(detected, e.variable) ? detected[e.variable] : isValid(e, NONE) ? NONE : { what: 'a setting nothing here names' };
    if (typeof value === 'string') wanted.push({ variable: e.variable, value });
    else left.push({ variable: e.variable, ...value });
  }
  return { wanted, left, shared };
}

/** @param {string} text */
export function withAnchor(text) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^#{1,6}\s/.test(l));
  if (at >= 0 && /^#\s/.test(lines[at])) lines.splice(at + 1, 0, '', CHANGELOG_ANCHOR.trim());
  else lines.splice(Math.max(at, 0), 0, CHANGELOG_ANCHOR.trim(), '');
  const out = lines.join('\n');
  return out.includes(CHANGELOG_ANCHOR) ? out : `${out}\n`;
}

/** @param {(key: string) => string | null} get @param {(file: string) => string | null} read @param {string | null} [tag] the newest v* tag */
function releaseCheck(get, read, tag = null) {
  const files = loadReleaseFiles({ fact: get });
  if (!files.version) throw new ConfigError(`your settings name no version file, and a release needs one: take \`RT_VERSION_FILE=none\` out of ${PRODUCT_FILE}, ${AGAIN}`);
  const text = read(files.version);
  if (text == null) throw new ConfigError(`${files.version} is not there, and every release numbers itself from it: echo 0.0.0 > ${files.version}, ${AGAIN}`);
  const notes = read(files.changelog);
  if (!notes?.includes(CHANGELOG_ANCHOR)) throw new ConfigError(`${files.changelog} has no line ${CHANGELOG_ANCHOR.trim()}, which every release writes its notes under: ${notes == null ? `echo '# Changelog' > ${files.changelog}, then ` : ''}run this step again and answer yes to adding that line`);
  const line = trainLine(get);
  const first = next(text.trim(), { kind: 'train', line });
  if (tag && compare(first, tag) <= 0) throw new ConfigError(`the first train would be ${written(first, line)}, not above ${tag}, a version already released: run this step again and give a version line above it`);
  return `the first train is ${written(first, line)}; a release writes ${files.list.join(', ')}`;
}

/** A settings file the loader refuses reads as cloud: the warning names the stricter runner. @param {import('../wizard.mjs').Io} io */
const localRun = (io) => {
  try {
    return googleCloudOff(io.settings());
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return false;
  }
};

/** @param {any} f @returns {{ mark: string, text: string }[]} */
const appDirSaid = (f) => [
  ...(f.kept.RT_APP_DIR && f.kept.RT_APP_DIR !== f.found ? [{ mark: MARK.warn, text: `your app's folder is kept as ${f.kept.RT_APP_DIR}, though the files here suggest ${f.found}` }] : []),
  ...(f.foundWhy && f.appDir === '.' ? [{ mark: MARK.warn, text: `your app's folder is ., the repository's root, as the files here name no one app: ${f.foundWhy}; where your app is elsewhere, write \`RT_APP_DIR=<its folder>\` into ${PRODUCT_FILE}, ${AGAIN}` }] : []),
];

/** The note on a retired gate the RT_GATES line written names (#2332). @param {Wanted[]} wanted @returns {{ mark: string, text: string }[]} */
const retiredSaid = (wanted) => wanted.filter((w) => w.variable === 'RT_GATES').flatMap((w) => retiredGateNote(w.value) ?? []).map((text) => ({ mark: MARK.warn, text }));

/** @param {any} f @param {Record<string, unknown>} answers @param {import('../wizard.mjs').Io} io @returns {import('../wizard.mjs').Applied} */
function apply(f, answers, io) {
  if (f.refused) return { lines: [{ mark: BAD, text: f.refused }], status: 1 };
  const root = /** @type {string} */ (io.root);
  const other = typeof answers.anchor === 'string' && answers.anchor !== 'yes' ? answers.anchor : null;
  const chosen = chosenOf(answers.RT_AUTOPILOT);
  const keeps = Object.fromEntries(Object.entries(f.kept).filter(([k]) => !Object.hasOwn(chosen, k)));
  const asked = {
    ...chosen,
    ...(f.kept.RT_PRODUCT_LABEL ? {} : { RT_PRODUCT_LABEL: String(answers.RT_PRODUCT_LABEL ?? f.label) }),
    RT_VERSION_LINE: String(answers.RT_VERSION_LINE ?? f.line),
    RT_PRODUCTION_URL: String(answers.RT_PRODUCTION_URL ?? NONE),
    RT_TEST_COMMAND: String(answers.RT_TEST_COMMAND ?? f.tests[0] ?? NONE),
    ...(f.localPosthog != null ? {} : { RT_POSTHOG_PROJECT_ID: String(answers.RT_POSTHOG_PROJECT_ID ?? NONE) }),
    RT_COPY_UPDATE_RELEASE: String(answers.RT_COPY_UPDATE_RELEASE ?? NONE),
    RT_NOTES_CHANGELOG: other ?? 'CHANGELOG.md',
    ...(answers.RT_INSTALL_COMMAND == null ? {} : { RT_INSTALL_COMMAND: String(answers.RT_INSTALL_COMMAND) }),
    ...(answers.RT_GATES == null ? {} : { RT_GATES: String(answers.RT_GATES) }),
  };
  const { wanted, left, shared } = proposals({ ...f, kept: keeps }, asked);
  const anchor = answers.anchor === 'yes' ? withAnchor(/** @type {string} */ (readIfThere(path.join(root, f.changelog.file)))) : null;
  /** @type {{ mark: string, text: string }[]} */
  const lines = [];
  const say = (/** @type {string} */ text, mark = '') => lines.push({ mark, text });
  let plan;
  try {
    plan = planFile({ file: path.join(root, PRODUCT_FILE), level: 'project', entries: wanted });
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { lines: [{ mark: BAD, text: settingsRefused(error) }], status: 1 };
  }
  const kept = Object.keys(keeps).length;
  if (kept) say(`kept as you set them: ${kept} line${kept === 1 ? '' : 's'} of ${PRODUCT_FILE}`);
  lines.push(...appDirSaid(f));
  const unset = [...new Set(left.filter((l) => !l.fix).map((l) => l.what))];
  if (unset.length) say(`left unset, so their defaults hold: ${unset.join('; ')}`);
  for (const l of left.filter((x) => x.fix)) say(`left unset, ${l.what}: ${l.fix}`);
  if (shared.length) say(`${shared.length} more settings are left to this machine's or the system's defaults`);
  if (f.e2e.length && !f.qaDir) say(`${f.e2e.join(', ')} holds end-to-end tests, but none written as the trains' flows, so the trains run none of them for now`);
  const install = f.kept.RT_INSTALL_COMMAND ?? asked.RT_INSTALL_COMMAND;
  const unread = installUnread(f, install);
  if (unread) say(unread, BAD);
  const run = localRun(io) ? 'test run on this machine' : 'cloud test run';
  const inputs = f.kept.RT_INSTALL_INPUTS;
  if (install != null && install !== NONE && !inputs) say(`the install command ${install}: the ${run} installs by it, and the runner's image is made from the files it reads: name them in ${PRODUCT_FILE}, \`RT_INSTALL_INPUTS=pyproject.toml uv.lock\` say, ${AGAIN}`, BAD);
  else if (install != null && install !== NONE) say(`the install command ${install}: the ${run} installs by it${f.runnerLock ? ', not by your lockfile' : ''}, and the runner's image is made again when one of ${inputs} changes`);
  const verb = io.dryRun ? 'would write' : 'writes';
  say(plan.changed ? `${verb} ${PRODUCT_FILE}:` : `${PRODUCT_FILE}: nothing to change`);
  for (const d of plan.diff) say(`  ${d}`);
  lines.push(...retiredSaid(wanted));
  if (anchor != null) say(`${verb} ${f.changelog.file}: + ${CHANGELOG_ANCHOR.trim()}, under its title and above its first entry`);
  if (plan.changed || anchor != null) say(`the trains read these files from origin/main: the machine-install step offers to commit and push them, alone, before it installs the schedule`);

  /** @type {(key: string) => string | null} */
  let get;
  try {
    if (io.dryRun) {
      const merged = { ...f.kept, ...Object.fromEntries(wanted.map((w) => [w.variable, w.value])) };
      get = (key) => merged[/** @type {any} */ (REGISTRY.find((e) => e.key === key)).variable] ?? null;
    } else {
      applyFile(plan);
      if (anchor != null) fs.writeFileSync(path.join(root, f.changelog.file), anchor);
      // Each place is a getter that throws when the file lacks it.
      Object.values(loadProduct({ env: io.env, root }));
      const settings = io.settings();
      const facts = loadFacts({ env: io.env, settings });
      get = (key) => (key === 'versionLine' ? (settings.get(key) ?? null) : facts.get(key));
    }
    const read = (/** @type {string} */ rel) => (io.dryRun && anchor != null && rel === f.changelog.file ? anchor : readIfThere(path.join(root, rel)));
    say(`${io.dryRun ? 'as it would read back' : 'read back'}: ${releaseCheck(get, read, f.tag)}`, MARK.ok);
  } catch (error) {
    say(settingsRefused(/** @type {Error} */ (error)), BAD);
  }
  if (f.version || f.scripts.length) say(`an existing product: its first train is a survey of its tests and code, before any check holds a change back: \`node ${systemPrefix()}ci/survey.mjs\`, not run here`);
  lines.push(autopilotEnd(f, chosen, plan.after, io));
  return { lines, status: lines.some((l) => l.mark === BAD) ? 1 : 0, commands: [] };
}

/** @type {import('../wizard.mjs').Step} */
export const step = { id: 'product', title: `Your product: how it is versioned, tested, installed and released, written to ${PRODUCT_FILE}`, detect, questions, settled, apply };
