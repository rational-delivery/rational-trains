#!/usr/bin/env node
// @ts-check
// node <a checkout of the system, or the plugin folder>/train/setup/bootstrap.mjs --root <product> [--to v<version>] [--source <owner/repo>]
//   [--from <url|path>] [--copy] [--label <side label>] [--yes labels] [--dry-run]   a product's first install, on a pin or with --copy on a
//   committed copy (bootstrap-pin.mjs), one commit on a branch of its own; an installed release runs it as rt setup (train/rt.mjs);
//   exit 0 made, 1 a step failed (nothing kept), 2 refused (nothing written), 3 committed, yet a label not read or not made, 64 usage
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';

import { isMain } from '../../lib/main.mjs';
import { check, COPY_FILE, ignoredFiles, integrityLines, SYSTEM_DIR } from '../../ci/copy-integrity.mjs';
import { compareVersions, FLOOR, refresh, Refused, RUN_TIMEOUT_MS, SOURCE, TAG } from '../../ci/copy-refresh.mjs';
import { entryFilesAt, LAY_POINTER, SESSIONS_RULE_SINCE, uncarried } from '../../lib/instructions.mjs';
import { LAID_MANIFEST } from '../../lib/laid.mjs';
import { OLD_PRODUCT_LABEL } from '../../lib/product.mjs';
import { ENV_FILE, isProductLabel, ownVersion, parseEnvFile, parseEnvLines, parseRemote, PRODUCT_FILE, REGISTRY } from '../../lib/settings.mjs';
import { PIN_FILE } from '../../lib/pin.mjs';
import { filesUnder, SKILLS_HOST } from '../../lib/skills.mjs';
import { limitedSync } from '../../lib/supervise.mjs';
import { installedRelease, PUBLIC_SOURCE, systemFolderOf, systemRoot } from '../../lib/system-root.mjs';
import { reinstallLine } from '../../lib/reinstall.mjs';
import { inRange, outsideLine, supportedRange } from '../../lib/version.mjs';
import { sourceHost } from '../../lib/code-host/hosts.mjs';
import { latestRelease, releasesOf } from '../copy-offer.mjs';
import { defaultIo, labelCommands } from '../deployment.mjs';
import { appendLine, pinnedStart, pinRefusal, startOf } from './bootstrap-pin.mjs';
import { ALLOW_SINCE, withRules } from './claude-settings.mjs';
import { catalog, CLAUDE_SETTINGS, enables, pluginChangeAlone, readClaudeSettings, settingsText, teammateInstall } from '../../lib/plugin-settings.mjs';
import { gitignored } from '../../lib/settings-file.mjs';
import { classify, fromName, keptLine, labelled, readManifest, staleLine, systemText, unknownLine } from './templates.mjs';

export { labelled } from './templates.mjs';

export const DEFAULT_SOURCE = PUBLIC_SOURCE;
export const STARTER_CONF = 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n';
export const CHANGELOG_START = '# Changelog\n\n<!-- new entries go directly below this line -->\n';
export const PRIVATE = `the system's repository is private: ${sourceHost.setup.commands.gitSignIn}, and ask for read access`;
/** An identity git guesses from the account and a dotted host name does not count, the commit's committer included: user.useConfigOnly #505 */
export const IDENTITY = Object.freeze(['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].map((ident) => Object.freeze(['-c', 'user.useConfigOnly=true', 'var', ident])));
export const NO_IDENTITY = 'git has no name and email to sign the commit with: git config --global user.name "Your Name", then git config --global user.email you@example.com';
const INSTALLED = installedRelease();
/** No printed command starts a path in an installed release, which rt prune may remove (#2672). */
const SELF = INSTALLED ? 'rt setup' : 'bootstrap';
const RUNNER = INSTALLED ? null : systemRoot();
const UPDATE = `installed: update with node ${SYSTEM_DIR}/train/update.mjs`;
const PINNED = `installed, as ${PIN_FILE} says: rt setup lays the release it names and goes on, rt upgrade moves it to another`;
/** A copy older than 0.7.9 has no update.mjs, and no uninstall.mjs either: both commands run from a checkout of the system (#436). @param {string} root @param {string} source */
const oldCopy = (root, source) =>
  `installed, a copy older than update.mjs (0.7.9): ${RUNNER ? `node ${path.join(RUNNER, 'train/uninstall.mjs')} --root ${root}, then bootstrap again with --copy; or update it in place: node ${path.join(RUNNER, 'ci/copy-refresh.mjs')} --root ${root} --to v<version>` : reinstallLine({ to: ownVersion() ?? '<version>', root, source, copy: true })}`;
const USAGE = ['usage:', INSTALLED ? SELF : 'node <a checkout of the system, or the plugin folder>/train/setup/bootstrap.mjs --root <product>', '[--to v<version>] [--source <owner/repo>] [--from <url|path>] [--copy] [--label <side label>] [--yes labels] [--dry-run]'].join(' ');
const OWN_CHECKOUT = `it is the system's own checkout: ${INSTALLED ? "run rt setup in your product's" : "--root names the product's"}`;
const LABEL_RULE = REGISTRY.find((e) => e.variable === 'RT_PRODUCT_LABEL')?.invalid ?? 'is no side label';
const REFUSED_FETCH = /could not read Username|Authentication failed|Repository not found|Permission denied \(publickey\)|terminal prompts disabled|returned error: 40[13]/i;

/**
 * @typedef {{ say: (line: string) => void, gh: import('../../lib/code-host/hosts.mjs').Runner, tty: boolean, ask: (question: string) => Promise<boolean>,
 *   run: (file: string, args: string[]) => { status: number | null } }} Io
 */

/** @returns {Io} */
export const bootstrapIo = () => ({
  say: (line) => console.log(line),
  gh: (args, input, opts) => sourceHost.runner(args, input, opts),
  tty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  ask: async (question) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      return /^y(es)?$/i.test((await rl.question(question)).trim());
    } finally {
      rl.close();
    }
  },
  run: (file, args) => ({ status: spawnSync(file, args, { stdio: ['ignore', 'ignore', 'inherit'], timeout: 60_000 }).status }),
});

/** @param {string} root @param {string[]} args */
function git(root, args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined } });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: String(r.stderr ?? r.error ?? '').trim().split('\n')[0] };
}

/** @param {string} message */
export const fetchFailure = (message) => (REFUSED_FETCH.test(message) ? PRIVATE : message);

/** @param {string} line @returns {string[]} */
export const argvOf = (line) => (line.match(/(?:"(?:[^"\\]|\\.)*"|[^\s"])+/g) ?? []).map((word) => word.replace(/"(?:[^"\\]|\\.)*"/g, (q) => JSON.parse(q)));

/** @param {string} root @returns {string} */
export function productVersion(root) {
  const three = (/** @type {unknown} */ v) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? ''))?.slice(1, 4).map(Number).join('.') ?? null;
  let own = null;
  try {
    own = three(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))?.version);
  } catch {
    own = null;
  }
  if (own) return own;
  const tags = git(root, ['tag', '--list', 'v*']).out.split('\n').flatMap((t) => three(t.trim()) ?? []);
  return tags.sort(compareVersions).at(-1) ?? FLOOR;
}

const LOCAL_SETTINGS = '.claude/settings.local.json';

/** #1176: the plugin enabled at local scope and not at project scope; null: not so, or a file that does not parse. @param {string} root @returns {string | null} */
export function localScope(root) {
  try {
    const cat = catalog();
    const local = JSON.parse(fs.readFileSync(path.join(root, LOCAL_SETTINGS), 'utf8'));
    if (!enables(local, cat) || enables(readClaudeSettings(root), cat)) return null;
    return `the plugin is installed at local scope (${LOCAL_SETTINGS} alone), which keeps it out of the repository and is not supported: claude plugin uninstall ${cat.key} --scope local, then ${teammateInstall(cat).join(' ')}`;
  } catch {
    return null;
  }
}

/** rt setup acts on the checkout it is called in, so one that --root named is named again. @param {string} root */
function goOn(root) {
  if (!INSTALLED) return '/rt-setup';
  const here = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  return here.ok && fs.realpathSync(here.out) === fs.realpathSync(root) ? SELF : `${SELF} --root ${root}`;
}

/** @param {string} root */
const afterMerge = (root) => `once its pull request has merged, git -C ${root} checkout main, then git -C ${root} pull --ff-only origin main, then ${goOn(root)}`;

/** @param {string} root */
const lastStep = (root) =>
  INSTALLED
    ? `  then set it up, once that is merged and pulled: open claude there and run /rt-setup, or answer the wizard in this terminal:\n  ${goOn(root)}`
    : "  then open claude at the product's root (Claude Code asks once to trust the folder: accept) and run /rt-setup";

/** @param {string} root */
const notCheckout = (root) => `${root} is not a git checkout's root${INSTALLED ? ": run rt setup in your product's checkout" : ''}`;

/** Why a checkout on a pin takes no first install, or one with a laid release whose pin is on the install branch alone (#2830); null for neither. @param {string} root */
function pinnedAlready(root) {
  if (fs.existsSync(path.join(root, PIN_FILE))) return PINNED;
  if (!fs.existsSync(path.join(root, LAID_MANIFEST)) || git(root, ['ls-files', '--', SYSTEM_DIR]).out) return null;
  return `${SYSTEM_DIR}/ is a release that an install laid here, and this branch lacks that install's pull request. Never commit the folder: ${afterMerge(root)}. With no such pull request, delete ${path.join(root, SYSTEM_DIR)} and run ${SELF} again`;
}

/** @param {string} root @param {string} source */
function refusal(root, source) {
  const top = git(root, ['rev-parse', '--show-toplevel']);
  if (!top.ok || fs.realpathSync(top.out) !== fs.realpathSync(root)) return { why: notCheckout(root) };
  if (!systemFolderOf(root)) return { why: OWN_CHECKOUT };
  const pinned = pinnedAlready(root);
  if (pinned) return { why: pinned };
  const origin = parseRemote(git(root, ['remote', 'get-url', 'origin']).out);
  if (!origin) return { why: "its origin is not a GitHub repository: the system installs into GitHub products only" };
  if (`${origin.owner}/${origin.name}`.toLowerCase() === source.toLowerCase()) return { why: OWN_CHECKOUT };
  const local = localScope(root);
  if (local) return { why: `${local}, then run ${SELF} again` };
  const dirty = git(root, ['status', '--porcelain', '--untracked-files=all']);
  const settings = dirty.ok && pluginSettingsAlone(root, dirty.out);
  if (!dirty.ok || (dirty.out && !settings)) return { why: `its tree has uncommitted changes or untracked files: commit, stash or move them first (only ${CLAUDE_SETTINGS} with the plugin's own entries may stay)` };
  if ([SYSTEM_DIR, COPY_FILE].some((f) => fs.existsSync(path.join(root, f)))) return { why: fs.existsSync(path.join(root, SYSTEM_DIR, 'train/update.mjs')) ? UPDATE : oldCopy(root, source) };
  if (!IDENTITY.every((args) => git(root, [...args]).ok)) return { why: NO_IDENTITY };
  return { origin, settings };
}

/**
 * #1982: an installed copy's way on, guarded by the target's range, since an updater from before the rule (0.7.16's) lays a release
 * past it unrefused; releases not read leave it to the updater. Any other refusal is `why` as it is.
 * @param {string} why @param {{ root: string, source: string, to: string | undefined, io: Io }} o
 */
function installedWay(why, { root, source, to, io }) {
  if (why !== UPDATE) return why;
  try {
    const copy = ownVersion(path.join(root, SYSTEM_DIR, 'VERSION'));
    const releases = releasesOf(io.gh, source);
    const target = to === undefined ? releases.at(-1) : TAG.exec(to)?.[1];
    const range = copy && target ? supportedRange(target, releases) : null;
    return copy && target && range && !inRange(copy, range) ? `installed ${copy}, and ${outsideLine(copy, target, range)}: ${reinstallLine({ to: target, root, source, system: RUNNER, copy: true })}` : UPDATE;
  } catch {
    return UPDATE;
  }
}

/** #1099: the project-scope install's settings, the one change bootstrap takes into its commit. @param {string} root @param {string} status */
function pluginSettingsAlone(root, status) {
  if (!/^.{1,2} \.claude\/settings\.json$/.test(status) || !fs.statSync(path.join(root, CLAUDE_SETTINGS), { throwIfNoEntry: false })?.isFile()) return false;
  const head = git(root, ['show', `HEAD:${CLAUDE_SETTINGS}`]);
  return pluginChangeAlone(fs.readFileSync(path.join(root, CLAUDE_SETTINGS), 'utf8'), head.ok ? head.out : null);
}

/** #1099 G2: the settings' bytes and index entry as they were, put back after a rollback. @param {string} root @returns {() => void} */
function keepSettings(root) {
  const file = path.join(root, CLAUDE_SETTINGS);
  const bytes = fs.readFileSync(file);
  const entry = /^(\d+) ([0-9a-f]+) 0\t/.exec(git(root, ['ls-files', '--stage', '--', CLAUDE_SETTINGS]).out);
  return () => {
    fs.writeFileSync(file, bytes);
    git(root, entry ? ['update-index', '--add', '--cacheinfo', `${entry[1]},${entry[2]},${CLAUDE_SETTINGS}`] : ['rm', '-q', '--cached', '--ignore-unmatch', '--', CLAUDE_SETTINGS]);
  };
}

/** A new installation's side label: its repository's name (rt#70), else one made from it, at most 50 characters (#800). @param {string} repoName */
export function proposedLabel(repoName) {
  if (isProductLabel(repoName)) return repoName;
  const made = `${repoName.replace(/^[^A-Za-z0-9]+/, '').slice(0, 42).replace(/[._-]+$/, '')}-product`;
  return isProductLabel(made) ? made : 'product';
}

/** @param {string} root @returns {string | null | undefined} undefined: no product file; null: it names no label */
function namedLabel(root) {
  const file = path.join(root, PRODUCT_FILE);
  if (!fs.existsSync(file)) return undefined;
  try {
    return parseEnvFile(fs.readFileSync(file, 'utf8'), PRODUCT_FILE).RT_PRODUCT_LABEL || null;
  } catch {
    return OLD_PRODUCT_LABEL;
  }
}

/** An existing product file keeps what it reads, unset the core's fallback; with none, a repository's name proposes one. @param {string} root @param {string} [repoName] */
export function sideLabel(root, repoName) {
  const named = namedLabel(root);
  if (named === undefined && repoName !== undefined) return proposedLabel(repoName);
  return named ?? OLD_PRODUCT_LABEL;
}

/** @param {string} text @param {string} label */
const withLabel = (text, label) => (/^RT_PRODUCT_LABEL=[ \t]*$/m.test(text) ? text.replace(/^RT_PRODUCT_LABEL=[ \t]*$/m, `RT_PRODUCT_LABEL=${label}`) : `${text}${text && !text.endsWith('\n') ? '\n' : ''}RT_PRODUCT_LABEL=${label}\n`);

const REPO_KEY = 'RT_SYSTEM_REPO';
const REPO_KEPT = `${REPO_KEY}=none`;

/** Null: a product file the parser refuses, which this run leaves as it is. @param {string} text */
const systemRepoUnset = (text) => {
  try {
    return !parseEnvFile(text, PRODUCT_FILE)[REPO_KEY];
  } catch {
    return null;
  }
};

/** #2061: an existing product's items stay in the product, as the 0.8.0 update writes: its empty lines go, none is set. @param {string} text */
const withSystemRepo = (text) => {
  if (!systemRepoUnset(text)) return text;
  const rows = text.split('\n');
  const empty = new Set(parseEnvLines(text, PRODUCT_FILE).flatMap((l) => (l.name === REPO_KEY ? [l.line - 1] : [])));
  const kept = rows.filter((_, i) => !empty.has(i)).join('\n');
  return `${kept}${kept && !kept.endsWith('\n') ? '\n' : ''}${REPO_KEPT}\n`;
};

/**
 * @param {string} root @param {string} [label] @param {import('./templates.mjs').Manifest | null} [manifest] the release's, before the copy is fetched the runner's
 * @param {string | null} [version] the release laid; null: the runner's own
 * @returns {{ add: Record<string, string | null>, templates: import('./templates.mjs').Templates }} null: the system's template
 */
export const productFiles = (root, label, manifest, version) => filesToAdd({ root, label, manifest, version });

/** @param {{ root: string, label?: string, manifest?: import('./templates.mjs').Manifest | null, version?: string | null, pinned?: boolean }} o pinned: it starts on a pin */
function filesToAdd({ root, label = OLD_PRODUCT_LABEL, manifest = readManifest(systemRoot()), version = null, pinned = false }) {
  /** @type {Record<string, string | null>} */
  const add = {};
  const has = (/** @type {string} */ rel) => fs.existsSync(path.join(root, rel));
  const templates = classify(root, label, manifest);
  for (const rel of [...templates.add, ...templates.stale.map((s) => s.rel)]) add[rel] = null;
  if (!has(PRODUCT_FILE)) add[PRODUCT_FILE] = `${STARTER_CONF}RT_PRODUCT_LABEL=${label}\n`;
  else {
    const text = fs.readFileSync(path.join(root, PRODUCT_FILE), 'utf8');
    const next = withSystemRepo(namedLabel(root) === null ? withLabel(text, label) : text);
    if (next !== text) add[PRODUCT_FILE] = next;
  }
  if (!has('VERSION')) add.VERSION = `${productVersion(root)}\n`;
  if (!has('CHANGELOG.md')) add['CHANGELOG.md'] = CHANGELOG_START;
  const todo = entryFilesAt(root, version == null || compareVersions(version, SESSIONS_RULE_SINCE) >= 0, pinned);
  // A product whose git ignores its entry file keeps it its own: the commit could not carry it.
  for (const rel of uncarried(Object.keys(todo), (paths) => ignoredFiles(root, paths))) delete todo[rel];
  Object.assign(add, todo);
  const rules = version == null || compareVersions(version, ALLOW_SINCE) >= 0 ? allowedText(root) : null;
  if (rules) add[CLAUDE_SETTINGS] = rules;
  return { add, templates };
}

/** #2156: the settings with the factory's allow rules, every other rule and key kept; null where they hold them, git ignores them or they are no JSON object. @param {string} root */
function allowedText(root) {
  try {
    const next = withRules(readClaudeSettings(root));
    return next && !ignoredFiles(root, [CLAUDE_SETTINGS]).length ? settingsText(next) : null;
  } catch {
    return null;
  }
}

const PRETTIER_IGNORE = '.prettierignore';

/** Whether the product's Prettier leaves the system's folder alone already. @param {string} root */
const prettierSkips = (root) => {
  const file = path.join(root, PRETTIER_IGNORE);
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8').split(/\r?\n/).some((line) => [SYSTEM_DIR, `${SYSTEM_DIR}/`, `/${SYSTEM_DIR}`, `/${SYSTEM_DIR}/`].includes(line.trim()));
};

const WORKTREES = '.claude/worktrees/';
/** @type {Record<string, string>} */
const TODO_LINE = { 'AGENTS.md': "the to-do rule's and the direction's pointers, below its own lines", 'CLAUDE.md': '@AGENTS.md, below its own lines' };
/** What the pull request of either start is read by, after the start's own files. */
const READ = `${PRODUCT_FILE}, .claude/skills/, VERSION, CHANGELOG.md, AGENTS.md, CLAUDE.md, .gitignore.`;

/** What the plan says of a file it adds. @param {{ root: string, rel: string, text: string | null, over?: string, label: string | null }} o */
function addedLine({ root, rel, text, over, label }) {
  if (text === null) return `the system's template${over ? `, over ${fromName(over)}'s` : ''}`;
  if (rel === 'VERSION') return text.trim();
  if (rel === CLAUDE_SETTINGS) return `the factory's allow rules, every other rule and key kept`;
  if (rel === PRODUCT_FILE && fs.existsSync(path.join(root, rel))) return [...(label === null ? [] : [`RT_PRODUCT_LABEL=${label}`]), ...(systemRepoUnset(fs.readFileSync(path.join(root, rel), 'utf8')) ? [REPO_KEPT] : [])].join(', ');
  const said = TODO_LINE[rel] && fs.existsSync(path.join(root, rel)) ? TODO_LINE[rel] : 'new';
  return text.includes(LAY_POINTER) ? `${said}, with the line on \`rt lay\`` : said;
}

/** Up to the last `@` before the host's path, query or fragment: a password may hold an unencoded `@` (#314). @param {string} text @returns {string} */
export const withoutUserinfo = (text) => text.replace(/\b([a-z][\w+.-]*:\/\/)[^/?#\s]*@/gi, '$1');

/** Each of `rels` and each folder above it that is not there yet. @param {string} root @param {string[]} rels @returns {string[]} */
const notThere = (root, rels) =>
  [...new Set(rels.flatMap((rel) => rel.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'))))].filter((rel) => !fs.lstatSync(path.join(root, rel), { throwIfNoEntry: false }));

/** @param {string} root @returns {string[]} the commit hooks the product's git runs */
const commitHooks = (root) => {
  const dir = path.resolve(root, git(root, ['rev-parse', '--git-path', 'hooks']).out);
  return ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit'].map((name) => path.join(dir, name)).filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
};

/** The committed copy (#198), as an install made it before a product could start on a pin. @param {{ root: string, tag: string, source: string, from?: string, timeout?: number }} o @returns {import('./bootstrap-pin.mjs').Start} */
function copiedStart({ root, tag, source, from, timeout }) {
  return {
    plan: `${SYSTEM_DIR}/ and ${COPY_FILE}: ${source} ${tag}${from ? ` from ${withoutUserinfo(from)}` : ''}`,
    files: [COPY_FILE],
    ignore: [],
    others: [],
    commit: 'the first copy',
    body: `The first copy of Rational Trains. Read: ${COPY_FILE}`,
    lay(log) {
      try {
        refresh({ root, tag, source, from, log, timeout });
      } catch (error) {
        if (error instanceof Refused) throw error;
        throw new Error(fetchFailure(/** @type {Error} */ (error).message));
      }
    },
    broken() {
      const committed = check(root);
      if (committed.state !== 'ok') return integrityLines(committed);
      return git(root, ['status', '--porcelain', '--untracked-files=all', '--', SYSTEM_DIR, COPY_FILE]).out.split('\n').filter(Boolean).map((line) => `   ${line}`);
    },
    broke: `the commit's copy no longer matches ${COPY_FILE}`,
    keep: `${SYSTEM_DIR}/ and ${COPY_FILE}`,
  };
}

/** A commit that does not hold what was written ends the run: a hook of the product's is what rewrites one. @param {string} root @param {import('./bootstrap-pin.mjs').Start} start */
function proveCommit(root, start) {
  const broken = start.broken();
  if (!broken.length) return;
  const hooks = commitHooks(root);
  throw new Error([`${start.broke}: ${hooks.length ? `a commit hook rewrote it (${hooks.join(', ')})` : 'something in the commit rewrote it'}; let the hook leave ${start.keep} alone, then run ${SELF} again`, ...broken].join('\n'));
}

/** @param {string} root @param {string} branch @param {string[]} back @param {string} start @param {Set<string>} made */
function rollBack(root, branch, back, start, made) {
  git(root, ['reset', '-q', start]);
  for (const rel of [...made].sort((a, b) => b.split('/').length - a.split('/').length)) {
    const file = path.join(root, rel);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    // rational-trains/ was not there (refusal): all of it is this run's.
    if (rel === SYSTEM_DIR) fs.rmSync(file, { recursive: true, force: true });
    else if (stat && !stat.isDirectory()) fs.rmSync(file);
    else if (stat && !fs.readdirSync(file).length) fs.rmdirSync(file);
  }
  git(root, ['reset', '-q', '--hard']);
  git(root, ['switch', '-q', ...back]);
  git(root, ['branch', '-q', '-D', branch]);
}

/** @param {string} root @param {(line: string) => void} say @param {number} [timeout] */
function syncSkills(root, say, timeout = RUN_TIMEOUT_MS) {
  const skills = limitedSync(process.execPath, [path.join(root, SYSTEM_DIR, 'lib/skills.mjs'), '--sync', root], { encoding: 'utf8', env: { ...process.env, RT_PRODUCT_ROOT: root } }, { limitMs: timeout });
  if (skills.error) throw new Error(`the skills were not synced: ${skills.error.message}`);
  for (const line of skills.stdout.trim().split('\n').filter(Boolean)) say(`  ${line}`);
  if (!fs.existsSync(path.join(root, '.claude/skills/rt-setup/SKILL.md'))) throw new Error(`the skills were not synced: ${skills.stderr.trim().split('\n')[0]}`);
}

/** @param {string[]} argv @param {{ io?: Io, timeout?: number }} [o] `timeout`: each step's of the copy and the skills @returns {Promise<number>} */
export async function main(argv, o = {}) {
  const io = o.io ?? bootstrapIo();
  let a;
  try {
    ({ values: a } = parseArgs({ args: argv, options: { root: { type: 'string' }, to: { type: 'string' }, source: { type: 'string' }, from: { type: 'string' }, copy: { type: 'boolean' }, label: { type: 'string' }, yes: { type: 'string' }, 'dry-run': { type: 'boolean' } } }));
  } catch {
    a = {};
  }
  if (!a.root || (a.yes && a.yes !== 'labels')) {
    io.say(USAGE);
    return 64;
  }
  const root = path.resolve(a.root);
  const source = a.source ?? DEFAULT_SOURCE;
  const refuse = (/** @type {string} */ why) => (io.say(`${SELF}: refused, nothing written: ${why}`), 2);
  if (!SOURCE.test(source)) return refuse(`--source <owner/repo> names the system's repository: ${JSON.stringify(source)}`);
  if (!fs.existsSync(root)) return refuse(notCheckout(root));
  const found = refusal(root, source);
  if (!found.origin) return refuse(installedWay(found.why, { root, source, to: a.to, io }));
  const repo = `${found.origin.owner}/${found.origin.name}`;
  let tag = a.to;
  try {
    tag ??= `v${latestRelease(io.gh, source) ?? ''}`;
  } catch (error) {
    return refuse(`${source}'s releases could not be read (${String(/** @type {Error} */ (error).message).split('\n')[0]}): give --to v<version>`);
  }
  if (!TAG.test(tag)) return refuse(tag === 'v' ? `${source} has no v<x.y.z> release: give --to` : `--to takes a release tag, v<major>.<minor>.<patch>: ${JSON.stringify(tag)}`);
  const branch = `${SYSTEM_DIR}/install-${tag}`;
  if (git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).ok) return refuse(`the branch ${branch} is there already: ${afterMerge(root)}; one that an earlier installation left, delete it first`);
  const named = namedLabel(root);
  if (named && a.label !== undefined && a.label !== named) return refuse(`${PRODUCT_FILE} says RT_PRODUCT_LABEL=${named}, and --label ${a.label} would change it: leave --label out, or change that line first`);
  // #866: a product file with no label line reads the core's fallback, as the wizard's sideLabel does, so its issues keep theirs.
  const label = named ?? a.label ?? (named === null ? OLD_PRODUCT_LABEL : proposedLabel(found.origin.name));
  if (!isProductLabel(label)) return refuse(named ? `${PRODUCT_FILE} says RT_PRODUCT_LABEL=${JSON.stringify(label)}, which is no side label: name the product's own, or remove the line` : `--label ${JSON.stringify(label)} ${LABEL_RULE}: give another`);
  const asked = { root, source, version: tag.slice(1), home: os.homedir(), copy: a.copy, from: a.from, gh: io.gh, git: (/** @type {string[]} */ args) => git(root, args) };
  const { pinned, first, note } = startOf(asked);
  const unready = pinned ? pinRefusal(asked, SELF) : null;
  if (unready) return refuse(unready);
  const way = pinned ? pinnedStart(asked) : copiedStart({ root, tag, source, from: a.from, timeout: o.timeout });
  const { add, templates } = filesToAdd({ root, label, version: asked.version, pinned });
  const ignore = [ENV_FILE, WORKTREES].filter((entry) => !gitignored(root, entry));
  const unformatted = prettierSkips(root) ? [] : [PRETTIER_IGNORE];
  const ignored = ignoredFiles(root, [...way.files, '.claude/skills/rt-setup/SKILL.md', ...Object.keys(add), ...unformatted]);
  if (ignored.length) return refuse(`the product's git ignores ${ignored.join(', ')}, so the commit would lack them: un-ignore them first`);

  const over = Object.fromEntries(templates.stale.map((s) => [s.rel, s.from]));
  const plan = [
    way.plan,
    `.claude/skills/: the system's skills, rt-setup among them (${SYSTEM_DIR}/lib/skills.mjs --sync)`,
    `the side label ${label}: ${named ? `${PRODUCT_FILE} names it` : a.label !== undefined ? 'yours' : named === null ? `${PRODUCT_FILE} names none, so the core's fallback, the label its issues carry; --label <name> chooses another, once` : `from the repository's name; --label <name> chooses another, once`}`,
    ...Object.entries(add).map(([rel, text]) => `${rel}: ${addedLine({ root, rel, text, over: over[rel], label: named === null ? label : null })}`),
    ...[...way.ignore, ...ignore].map((entry) => `.gitignore: + ${entry}`),
    ...unformatted.map(() => `${PRETTIER_IGNORE}: + ${SYSTEM_DIR}/`),
    ...(found.settings ? [`${CLAUDE_SETTINGS}: the plugin's own entries, as its project-scope install left them, in the same commit`] : []),
  ];
  io.say(`${SELF}: this product starts ${first}`);
  io.say(`${SELF}: ${repo} (${root}), one commit on ${branch}, from its HEAD; nothing is pushed`);
  for (const line of plan) io.say(`  + ${line}`);
  if (named === null && label !== OLD_PRODUCT_LABEL) io.say(`  ! ${PRODUCT_FILE} names no label, so its issues carry ${OLD_PRODUCT_LABEL}: under ${label} they will no longer be found`);
  for (const rel of templates.kept) io.say(keptLine(rel, label));
  for (const rel of templates.unknown) io.say(unknownLine(rel));
  if (a['dry-run']) {
    way.others.forEach((line) => io.say(line));
    io.say(`a dry run: nothing written. The label commands for ${repo} are printed after a real run; none runs without your yes (--yes labels).`);
    return 0;
  }

  const from = git(root, ['symbolic-ref', '-q', '--short', 'HEAD']);
  const start = git(root, ['rev-parse', 'HEAD']).out;
  const back = from.ok ? [from.out] : ['--detach', start];
  const restore = found.settings ? keepSettings(root) : () => {};
  const switched = git(root, ['switch', '-q', '-c', branch]);
  if (!switched.ok) return refuse(`git could not make ${branch}: ${switched.err}`);
  /** @type {Set<string>} */
  const made = new Set();
  const willWrite = (/** @type {string[]} */ rels) => notThere(root, rels).forEach((rel) => made.add(rel));
  try {
    willWrite([SYSTEM_DIR, ...way.files]);
    way.lay(io.say);
    willWrite(filesUnder(root, `${SYSTEM_DIR}/skills/`).map((rel) => `${SKILLS_HOST}${rel.slice(`${SYSTEM_DIR}/skills/`.length)}`));
    syncSkills(root, io.say, o.timeout);
    const fetched = readManifest(path.join(root, SYSTEM_DIR));
    const laid = fetched ? filesToAdd({ root, label, manifest: fetched, version: asked.version, pinned }) : { add, templates };
    if (fetched) for (const s of laid.templates.stale) io.say(staleLine(s));
    willWrite([...Object.keys(laid.add), ...(ignore.length ? ['.gitignore'] : []), ...unformatted]);
    for (const [rel, text] of Object.entries(laid.add)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      const sys = text === null ? systemText(path.basename(rel), fetched) : null;
      if (text !== null) fs.writeFileSync(path.join(root, rel), text);
      else if (sys !== null) fs.writeFileSync(path.join(root, rel), labelled(sys, label));
    }
    for (const entry of ignore) appendLine(root, '.gitignore', entry);
    if (unformatted.length) appendLine(root, PRETTIER_IGNORE, `${SYSTEM_DIR}/`);
    for (const step of [['add', '-A'], ['commit', '-q', '-m', `Rational Trains ${tag}: ${way.commit} (bootstrap)`]]) {
      const r = git(root, step);
      if (!r.ok) throw new Error(`git ${step[0]} failed: ${r.err}`);
    }
    proveCommit(root, way);
  } catch (error) {
    rollBack(root, branch, back, start, made);
    restore();
    io.say(`${SELF}: ${withoutUserinfo(/** @type {Error} */ (error).message)}`);
    io.say('Nothing was kept: the tree and the branch are as they were.');
    return error instanceof Refused ? 2 : 1;
  }
  io.say(`committed on ${branch}: ${git(root, ['rev-parse', '--short', 'HEAD']).out}`);

  const labels = labelCommands({ ...defaultIo({ root, env: { ...process.env, RT_REPO_OWNER: found.origin.owner, RT_REPO_NAME: found.origin.name } }), gh: io.gh });
  const commands = labels.commands ?? [];
  for (const line of labels.lines) io.say(line);
  let failed = labels.status !== 0;
  if (commands.length && (a.yes === 'labels' || (io.tty && (await io.ask(`make these in ${repo}? [y/N] `))))) {
    for (const line of commands) {
      const [cmd, ...args] = argvOf(line);
      const made = io.run(cmd, args).status === 0;
      failed ||= !made;
      io.say(`${made ? 'made' : '❌ failed'}: ${line}`);
    }
  } else if (commands.length) io.say('Not run: they wait for your yes (run them yourself, as printed).');

  way.others.forEach((line) => io.say(line));
  io.say('Next:');
  io.say(`  git -C ${root} push -u origin ${branch}`);
  const pr = sourceHost.setup.commands.openPr({ repo, branch, title: `Rational Trains ${tag}`, body: `${way.body}, ${READ}${note}` });
  io.say(`  ${pr.map((word) => (/\s/.test(word) ? `"${word}"` : word)).join(' ')}`);
  io.say('  merge it into main (any merge method), then go back to main, so the wizard writes there:');
  io.say(`  git -C ${root} checkout main`);
  io.say(`  git -C ${root} pull --ff-only origin main`);
  io.say(lastStep(root));
  return failed ? 3 : 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
