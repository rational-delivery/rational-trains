#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/plugin-refresh.mjs --check | --refresh [--rollback] [--to X.Y.Z] [--config-dir <dir>] [--root <product>] [--log <file>]
//   each Claude account's plugin to the product's pin, one version per account, the newest pin winning; one line.
//   --to: the release where the product pins none, on the marketplace's own repository or folder (#2417).
//   A plugin of pointers never moves down, --rollback included (#2867).
//   0 followed, current or left, 1 a refresh failed, 2 usage
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';

import { releaseRepo } from './release-names.mjs';
import { isMain } from './main.mjs';
import { catalog, CLAUDE_SETTINGS, hasPointers, LOCAL_SETTINGS, pinRef, readClaudeSettings, registered, settingsText } from './plugin-settings.mjs';
import { recordFollower } from './plugin-accounts.mjs';
import { claudeToRun } from './config.mjs';
import { tryHold } from './lock.mjs';
import { declarationsOf, declaredIn, mismatchOf, sameSource, sourceIn, sourceText, userSettings } from './marketplace-source.mjs';
import { listed, MANIFEST, pluginVersion, POINTER_READERS_SINCE } from './plugin-version.mjs';
import { compareReleases, isRelease, RELEASE_TAG } from './release.mjs';
import { stateRoot } from './settings.mjs';
import { configFolders } from './skill-pointers.mjs';
import { commandRoot, FACTORY_REPO, installedRelease, OLD_PUBLIC_SOURCES, productRoot, PUBLIC_SOURCE, systemRoot } from './system-root.mjs';

const USAGE = 'usage: node lib/plugin-refresh.mjs --check | --refresh [--rollback] [--to X.Y.Z] [--config-dir <dir>] [--root <product>] [--log <file>]';
export const LOG = 'plugin-refresh.log';
export const LOCKS = 'plugin-refresh';
const CLAUDE_MS = 5 * 60_000;
const LOCK_WAIT_MS = 10 * 60_000;
/** D5: a rehearsal's deployment and its repositories, the only names it makes or deletes. */
export const REHEARSAL = /^rt-rehearsal-\d{4}-\d{2}-\d{2}-\d+$/;
/** What a marketplace's removal deletes with it, so no refresh removes one that declares them. */
const KEPT_BY_HAND = Object.freeze(['userConfig', 'mcpServers']);
/** What the plugin commands write in a project's settings; every other key is the person's, never put back (#1047 C10). */
const TOUCHED = Object.freeze(['enabledPlugins', 'extraKnownMarketplaces']);

/**
 * @typedef {{ repo: string, ref: string, version: string }} Pin
 * @typedef {{ scope: string, projectPath: string | null, enabled: boolean, version: string | null, at: string | null, errors: string[] }} Install
 * @typedef {import('./marketplace-source.mjs').Source} Source
 * @typedef {{ status: number | null, stdout: string, stderr: string, error?: string | null }} Ran
 * @typedef {(args: string[], o: { cwd: string, env: NodeJS.ProcessEnv }) => Ran} Claude
 * @typedef {{ ok: boolean, line: string }} Outcome
 * @typedef {(pin: Pin, env: NodeJS.ProcessEnv) => boolean | null} Tagged
 * @typedef {{ root: string, account: string, pin: Pin, env: NodeJS.ProcessEnv, home: string, deployment?: string | null, check?: boolean, rollback?: boolean, claude?: Claude, log?: (line: string) => void, system?: string, waitMs?: number, tagged?: Tagged }} Ask
 */

/** @param {string} repo owner/name */
const isRehearsal = (repo) => REHEARSAL.test(repo.split('/')[1] ?? '');

/** #1033: a rehearsal's isolated Claude profile (rehearsal.mjs `profileEnv`), which its own activation may refresh; null for any other account. @param {string | null} deployment @param {NodeJS.ProcessEnv} env */
export function rehearsalProfile(deployment, env) {
  const dir = env.CLAUDE_CONFIG_DIR?.trim();
  return dir && REHEARSAL.test(deployment ?? '') && path.resolve(dir).split(path.sep).includes(`${deployment}.profiles`) ? path.resolve(dir) : null;
}

/** @type {Claude} */
export const runClaude = (args, { cwd, env }) => {
  let claude;
  try {
    claude = claudeToRun(env);
  } catch (error) {
    return { status: null, stdout: '', stderr: '', error: /** @type {Error} */ (error).message };
  }
  const { status, stdout, stderr, error } = spawnSync(claude, args, { cwd, env, encoding: 'utf8', timeout: CLAUDE_MS, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 });
  return { status: error ? null : status, stdout: stdout ?? '', stderr: stderr ?? '', error: error?.message ?? null };
};

/** @param {unknown} text */
const firstLine = (text) => String(text ?? '').trim().split('\n')[0].slice(0, 200);
/** @param {Ran} r */
const causeOf = (r) => firstLine(r.error || r.stderr || r.stdout || `exit ${r.status}`);
/** @param {string} dir */
const real = (dir) => {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
};

/** The product's pin, read where the wizard and every update write it; a string says why there is none. @param {string} root @param {import('./plugin-settings.mjs').Catalog} cat @returns {Pin | string} */
function readPin(root, cat) {
  let value;
  try {
    value = readClaudeSettings(root);
  } catch (error) {
    return firstLine(error instanceof Error ? error.message : error);
  }
  if (!registered(value, cat)) return `${path.join(root, CLAUDE_SETTINGS)} registers no ${cat.key}: nothing to follow`;
  const source = value?.extraKnownMarketplaces[cat.marketplace].source ?? {};
  const release = RELEASE_TAG.exec(String(source.ref ?? ''));
  if (source.source !== 'github' || typeof source.repo !== 'string' || !release) return `${cat.marketplace} in ${path.join(root, CLAUDE_SETTINGS)} is pinned at no release of a GitHub repository (${JSON.stringify(source).slice(0, 120)}): nothing to follow`;
  return { repo: source.repo, ref: source.ref, version: release[1] };
}

/** ~/.claude is Claude Code's default, whose .claude.json lies beside it: no CLAUDE_CONFIG_DIR names it. @param {NodeJS.ProcessEnv} env @param {string} account @param {string} home */
function accountEnv(env, account, home) {
  const { CLAUDE_CONFIG_DIR: _, ...rest } = env;
  return real(account) === real(path.join(home, '.claude')) ? rest : { ...rest, CLAUDE_CONFIG_DIR: account };
}

/** One lock per account, across every deployment of the machine. @param {string} home @param {string} account */
export const lockOf = (home, account) => path.join(stateRoot(home), LOCKS, `${crypto.createHash('sha256').update(real(account)).digest('hex').slice(0, 16)}.lock`);

/** #1047 L7: one for the machine, held from the projects' settings read to their put-back, since two accounts may share a project. @param {string} home */
const settingsLockOf = (home) => path.join(stateRoot(home), LOCKS, 'project-settings.lock');

/** Its fd holds the lock only while its file is still the one at the path, which uninstall removes once free (#1047 C13). @param {number} fd @param {string} file */
export function holdsPath(fd, file) {
  const [held, there] = [fs.fstatSync(fd), fs.statSync(file, { throwIfNoEntry: false })];
  return there != null && held.ino === there.ino && held.dev === there.dev;
}

/** @param {string} file @param {number} ms @returns {number | null} */
export function holdWithin(file, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const fd = tryHold(file);
    if (fd != null && holdsPath(fd, file)) return fd;
    if (fd != null) {
      fs.closeSync(fd);
      continue;
    }
    if (Date.now() >= end) return null;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(250, end - Date.now()));
  }
}

/** @param {unknown} e an entry's error, a string or an object with its message */
const errorText = (e) => firstLine(typeof e === 'string' ? e : (/** @type {any} */ (e)?.message ?? JSON.stringify(e)));

/** Every installation of the plugin on the account, each project's and the user's. @param {Record<string, any>[]} entries @param {string} key @returns {Install[]} */
const installsOf = (entries, key) =>
  entries.filter((e) => e?.id === key).map((e) => {
    const at = typeof (e.readFromFolder ?? e.installPath) === 'string' ? String(e.readFromFolder ?? e.installPath) : null;
    const said = isRelease(e.version) ? e.version : null;
    return { scope: String(e.scope ?? 'user'), projectPath: typeof e.projectPath === 'string' ? e.projectPath : null, enabled: e.enabled !== false, version: (at && pluginVersion(at).version) || said, at, errors: [e.errors ?? []].flat().map(errorText) };
  });

/** @param {string} at a plugin's root */
const declaresKept = (at) => {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(at, MANIFEST), 'utf8'));
    return KEPT_BY_HAND.some((k) => manifest?.[k] != null);
  } catch {
    return false;
  }
};

/** The marketplace's source as `marketplace add` takes it back; null where it cannot be named. @param {string} account @param {string} name */
function sourceOf(account, name) {
  const source = sourceIn(account, name);
  if (source?.source === 'github' && typeof source.repo === 'string') return source.ref ? `${source.repo}@${source.ref}` : source.repo;
  if (source?.source === 'directory' && typeof source.path === 'string') return source.path;
  return source?.source === 'git' && typeof source.url === 'string' && !source.ref ? source.url : null;
}

/** @param {Install[]} installs @param {string} key @returns {string | null} */
function notLoading(installs, key) {
  const bad = installs.find((i) => i.errors.length);
  return bad ? `${key} (${where(bad)}) does not load: ${bad.errors[0]}` : null;
}

/** @param {string} account @param {string} name @returns {string | null} the GitHub repository the marketplace follows */
function ownerOf(account, name) {
  const source = sourceIn(account, name);
  return source?.source === 'github' && typeof source.repo === 'string' ? source.repo : null;
}

const HOMES = [FACTORY_REPO, PUBLIC_SOURCE, ...OLD_PUBLIC_SOURCES].map((r) => r.toLowerCase());
/** #1969, #2197: the factory and the public source, under any of its names, are one system's homes, so a pin at either moves a marketplace on the other. @param {string} a @param {string} b */
const oneOwner = (a, b) => a.toLowerCase() === b.toLowerCase() || [a, b].every((r) => HOMES.includes(r.toLowerCase()));

/** @param {string} from @param {string} to whether a pin at `to` moves a marketplace on `from` */
const moves = (from, to) => oneOwner(from, to) || (isRehearsal(from) && !isRehearsal(to));

/** #2592: why the declaration cannot follow, before anything is removed. @param {string} account @param {string} name @param {Source} want @returns {string | null} */
function declaredElsewhere(account, name, want) {
  const other = declarationsOf(account, name).find(({ source, managed }) => !sameSource(source, want) && (managed || !(want.repo && source.source === 'github' && source.repo && moves(source.repo, want.repo))));
  if (!other) return null;
  return `${other.file} declares extraKnownMarketplaces.${name} on ${sourceText(other.source)}, not ${sourceText(want)}, and Claude Code ignores a marketplace registered from another source than its declaration's: nothing moved; ${other.managed ? 'ask whoever manages this machine to change' : 'change'} that entry's source to ${JSON.stringify(want)}, then --refresh again`;
}

/** #1033: only the marketplace's own repository moves it, or any pin back from a rehearsal's. @param {Ask} a @param {string} name @returns {string | null} why it is left */
function notOwned(a, name) {
  const owner = ownerOf(a.account, name);
  const pinned = `${a.pin.repo}@${a.pin.ref}`;
  if (owner) return moves(owner, a.pin.repo) ? null : `left on ${owner}: this product pins ${pinned}, and only a product of ${owner} moves this account's ${name}: nothing moved`;
  const rehearsal = REHEARSAL.test(a.deployment ?? '') ? `the rehearsal deployment ${a.deployment}` : isRehearsal(a.pin.repo) ? `the rehearsal's pin ${pinned}` : null;
  return rehearsal ? `left: ${rehearsal} moves no ${name} but a rehearsal's own: nothing moved` : null;
}

/**
 * #2344: whether the pin's repository holds its tag, read as `marketplace add` fetches it; null where it is not read, and the
 * add's own failure then puts the marketplace back. @type {Tagged}
 */
const tagAt = (pin, env) => {
  const r = spawnSync('git', ['ls-remote', '--tags', releaseRepo(pin.repo), `refs/tags/${pin.ref}`], { env: { ...env, GIT_TERMINAL_PROMPT: '0' }, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] });
  return r.status === 0 ? String(r.stdout ?? '').split('\n').some((l) => l.split('\t')[1] === `refs/tags/${pin.ref}`) : null;
};

/** @param {Install} i */
const where = (i) => (i.scope === 'user' ? 'user' : `${i.scope} in ${i.projectPath}`);

/** The plugin's one version on this account, followed or left; never a lock, a log or a mutating command when `check`. @param {Ask} a @returns {Outcome} */
function refreshAccount(a) {
  if (!fs.existsSync(a.account)) return { ok: true, line: 'not there' };
  if (a.check) return decide(a);
  const file = lockOf(a.home, a.account);
  let fd;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fd = holdWithin(file, a.waitMs ?? LOCK_WAIT_MS);
  } catch (error) {
    return { ok: false, line: `the account's lock ${file} cannot be taken (${firstLine(error instanceof Error ? error.message : error)}): nothing moved` };
  }
  if (fd == null) return { ok: false, line: `another refresh of this account holds ${file}: nothing moved, run it again once it ends` };
  try {
    return decide(a);
  } finally {
    fs.closeSync(fd);
  }
}

/** #1047 C17: a rehearsal's build may carry any version, so an account on its repository goes back to the pin's whatever it holds. @param {Ask} a @param {string} name @returns {string | null} that rehearsal's repository */
function rehearsalOf(a, name) {
  const owner = ownerOf(a.account, name);
  return owner != null && isRehearsal(owner) && !isRehearsal(a.pin.repo) ? owner : null;
}

/** @param {Install[]} installs each with its version */
const versionsOf = (installs) => installs.map((i) => String(i.version)).sort(compareReleases);

/** @param {Ask} a @param {Install[]} installs @param {string | null} hurt why the plugin does not load now, which no "already at" may hide (#2592) @returns {string | null} why the account stays as it is */
function staysAt(a, installs, hurt) {
  const versions = versionsOf(installs);
  const newest = String(versions.at(-1));
  const order = compareReleases(a.pin.version, newest);
  if (order < 0 && installs.some((i) => i.version === newest && i.at && hasPointers(i.at))) return `left at v${newest}: a plugin of pointers serves every release from v${POINTER_READERS_SINCE} on, so ${a.pin.ref} moves it no lower`;
  if (order < 0 && !a.rollback) return `left at v${newest}: a newer product on this account holds v${newest}, and this one pins ${a.pin.ref}`;
  return order === 0 && versions[0] === newest && !hurt ? `already at ${a.pin.ref}` : null;
}

/**
 * #2417: what `marketplace add` takes for the pin: the pin's repository at its tag; with no project pin (`repo` ''), the
 * marketplace's own repository at the release asked for, or its own folder where that folder holds that release.
 * @param {Ask} a @param {string} name @returns {{ pin: Pin, add: string, tag: boolean } | string} why not
 */
function sourceFor(a, name) {
  if (a.pin.repo) return { pin: a.pin, add: `${a.pin.repo}@${a.pin.ref}`, tag: true };
  const source = sourceIn(a.account, name);
  if (source?.source === 'github' && typeof source.repo === 'string') return { pin: { ...a.pin, repo: source.repo }, add: `${source.repo}@${a.pin.ref}`, tag: true };
  if (source?.source !== 'directory' || typeof source.path !== 'string') return `${name} follows no GitHub repository nor folder (${JSON.stringify(source).slice(0, 120)}), and this product pins no release: nothing moved`;
  const held = pluginVersion(source.path).version;
  return held === a.pin.version ? { pin: { ...a.pin, repo: '' }, add: source.path, tag: false } : `${name} follows the folder ${source.path}, which holds ${held ? `v${held}` : 'no version read'}, not ${a.pin.ref}: nothing moved; bring that folder to ${a.pin.ref}, then run this again`;
}

/** #2417: with no project pin, an account already at the release, or past it, stays, whatever its marketplace's source. @param {Ask} a @param {Install[]} before @param {string} name @param {string | null} hurt */
const unpinnedStays = (a, before, name, hurt) => (a.pin.repo || before.some((i) => !i.version) || rehearsalOf(a, name) ? null : staysAt(a, before, hurt));

/** @param {Ask} a @returns {Outcome} */
function decide(a) {
  const cat = catalog(a.system ?? systemRoot());
  const claude = a.claude ?? runClaude;
  const env = accountEnv(a.env, a.account, a.home);
  const before = listInstalls(claude, a.root, env, cat.key);
  if (typeof before === 'string') return { ok: false, line: `${before}: nothing moved` };
  if (!before.length) return { ok: true, line: `${cat.key} is not installed on this account: nothing to follow` };
  const hurt = notLoading(before, cat.key) ?? mismatchOf(a.account, cat.marketplace);
  const stays = unpinnedStays(a, before, cat.marketplace, hurt);
  if (stays) return { ok: true, line: stays };
  const target = sourceFor(a, cat.marketplace);
  const r = typeof target === 'string' ? { ok: false, line: target } : decideAt({ ...a, pin: target.pin }, { cat, claude, env, before, hurt, add: target.add, tag: target.tag });
  return r.ok || !hurt || r.line.includes(hurt) ? r : { ok: false, line: `${r.line}; before it, ${hurt}` };
}

/** @param {string[]} versions in order */
const span = (versions) => (versions[0] === versions.at(-1) ? `v${versions[0]}` : `v${versions[0]}…${versions.at(-1)}`);

/** @param {string} account @param {string} name @param {Source} want @returns {string} a check's word on the declaration the refresh would write */
function toDeclare(account, name, want) {
  const is = declaredIn(userSettings(account), name);
  return is && !sameSource(is, want) ? `${userSettings(account)} to declare ${name} on ${sourceText(want)}, ` : '';
}

/**
 * @param {Ask} a @param {{ cat: import('./plugin-settings.mjs').Catalog, claude: Claude, env: NodeJS.ProcessEnv, before: Install[], hurt: string | null, add: string, tag: boolean }} o
 * @returns {Outcome}
 */
function decideAt(a, { cat, claude, env, before, hurt, add, tag }) {
  const foreign = notOwned(a, cat.marketplace);
  if (foreign) return { ok: true, line: foreign };
  const unread = before.find((i) => !i.version);
  if (unread) return { ok: false, line: `the version of ${cat.key} (${where(unread)}) is not read: nothing moved` };
  const versions = versionsOf(before);
  const rehearsed = rehearsalOf(a, cat.marketplace);
  const stays = rehearsed ? null : staysAt(a, before, hurt);
  if (stays) return { ok: true, line: stays };
  /** @type {Source} */
  const want = tag ? { source: 'github', repo: a.pin.repo, ref: a.pin.ref } : { source: 'directory', path: add };
  const elsewhere = declaredElsewhere(a.account, cat.marketplace, want);
  if (elsewhere) return { ok: false, line: elsewhere };
  if (tag && (a.tagged ?? tagAt)(a.pin, env) === false) return { ok: false, line: `${a.pin.repo} holds no tag ${a.pin.ref}, the release this product pins, so ${cat.marketplace} is left as it is: nothing moved; once ${a.pin.ref} is published there (the factory's node move/publish.mjs --tag ${a.pin.ref}), --refresh again` };
  const kept = [a.system ?? systemRoot(), ...before.flatMap((i) => (i.at ? [i.at] : []))].find(declaresKept);
  if (kept) return { ok: false, line: `${path.join(kept, MANIFEST)} declares ${KEPT_BY_HAND.join(' or ')}, which removing the marketplace deletes: nothing moved, follow ${a.pin.ref} by hand` };
  const prior = sourceOf(a.account, cat.marketplace);
  if (!prior) return { ok: false, line: `${cat.marketplace}'s present source is not read from ${path.join(a.account, 'plugins', 'known_marketplaces.json')}, so it could not be put back: nothing moved` };
  const plan = `${span(versions)} → ${a.pin.ref}, ${before.length} installation(s) of ${cat.key}${rehearsed ? `, back from ${rehearsed}` : ''}${hurt && versions[0] === a.pin.version ? `, to mend it: ${hurt}` : ''}`;
  if (a.check) return { ok: true, line: `would follow ${plan}: ${toDeclare(a.account, cat.marketplace, want)}claude plugin marketplace remove ${cat.marketplace}, marketplace add ${add}, then install each again` };
  return move({ ...a, claude, env, cat, before, prior, plan, add, want });
}

/** @param {Claude} claude @param {string} root @param {NodeJS.ProcessEnv} env @param {string} key @returns {Install[] | string} */
function listInstalls(claude, root, env, key) {
  const entries = listed(claude(['plugin', 'list', '--json'], { cwd: root, env }));
  return typeof entries === 'string' ? entries : installsOf(entries, key);
}

/**
 * The marketplace re-added at the pin and every installation laid again, each project's in its own folder; any failure puts
 * the prior source and the installations back. @param {Ask & { claude: Claude, env: NodeJS.ProcessEnv, cat: import('./plugin-settings.mjs').Catalog, before: Install[], prior: string, plan: string, add: string, want: Source }} m
 * @returns {Outcome}
 */
function move(m) {
  const file = settingsLockOf(m.home);
  let fd;
  try {
    fd = holdWithin(file, m.waitMs ?? LOCK_WAIT_MS);
  } catch (error) {
    return { ok: false, line: `the projects' settings lock ${file} cannot be taken (${firstLine(error instanceof Error ? error.message : error)}): nothing moved` };
  }
  if (fd == null) return { ok: false, line: `another account's refresh holds ${file}: nothing moved, run it again once it ends` };
  try {
    return moveHeld(m);
  } finally {
    fs.closeSync(fd);
  }
}

/** @param {Install} i */
const here = (i) => i.scope === 'user' || (i.projectPath != null && fs.existsSync(i.projectPath));

/** The commands of one move, each logged; `step` and `lay` say what failed, null where nothing did. @param {Parameters<typeof move>[0]} m */
function commandsOf(m) {
  const log = m.log ?? (() => {});
  // A project's folder may go while the refresh runs (a worktree removed): the account's own commands then run in the account's.
  const base = () => (fs.existsSync(m.root) ? m.root : m.account);
  const step = (/** @type {string[]} */ args, cwd = base()) => {
    const r = m.claude(args, { cwd, env: m.env });
    log(`claude ${args.join(' ')} (in ${cwd}): ${r.status === 0 ? 'exit 0' : causeOf(r)}`);
    return r.status === 0 ? null : `claude ${args.join(' ')} failed (${causeOf(r)})`;
  };
  const layOne = (/** @type {Install} */ i) => step(['plugin', 'install', m.cat.key, '--scope', i.scope, '--json'], i.projectPath ?? base()) ?? (i.enabled ? null : step(['plugin', 'disable', m.cat.key, '--scope', i.scope], i.projectPath ?? base()));
  const lay = () => m.before.reduce((/** @type {string | null} */ failed, i) => failed ?? (here(i) ? layOne(i) : null), null);
  return { base, step, lay };
}

/**
 * The account's own declaration moved to the pin, then the record of the setup's write; `follow` writes that record again from
 * what the settings hold by then. @param {Parameters<typeof move>[0]} m @param {string} mine
 * @returns {{ wrote: boolean, follow: () => void, unwritten: string | null }}
 */
function followDeclaration(m, mine) {
  let wrote = false;
  let follow = () => {};
  try {
    const to = redeclared(mine, m.cat.marketplace, m.want);
    if (to) {
      follow = recordFollower({ home: m.home, folder: m.account, container: 'extraKnownMarketplaces', key: m.cat.marketplace, to, writer: 'lib/plugin-refresh.mjs' });
      declare(mine, m.cat.marketplace, to);
      wrote = true;
      follow();
    }
    return { wrote, follow, unwritten: null };
  } catch (error) {
    return { wrote, follow, unwritten: `${mine} declares extraKnownMarketplaces.${m.cat.marketplace} and ${wrote ? 'the record of what the setup wrote there ' : ''}cannot be written (${firstLine(error instanceof Error ? error.message : error)})` };
  }
}

/** What a failed refresh leaves: the settings as they were, and the record of the setup's write saying what they hold. @param {ReturnType<typeof keepSettings>} undo @param {() => void} follow @param {string} mine */
function undone(undo, follow, mine) {
  const { said } = undo();
  try {
    follow();
    return said;
  } catch (error) {
    return `${said}; the record of what the setup wrote into ${mine} is NOT put back (${firstLine(error instanceof Error ? error.message : error)})`;
  }
}

/** @param {Parameters<typeof move>[0]} m @param {string} declares @param {string} said the put-back's */
function followedLine(m, declares, said) {
  const gone = m.before.filter((i) => !here(i));
  const left = gone.length ? `; not laid again, their folders gone: ${gone.map(where).join(', ')}` : '';
  return `followed ${m.plan}${left}${declares}${said}: a session started before loads it once restarted`;
}

/** @param {Parameters<typeof move>[0]} m @returns {Outcome} */
function moveHeld(m) {
  const { base, step, lay } = commandsOf(m);
  const folders = [m.root, ...m.before.filter(here).flatMap((i) => (i.projectPath ? [i.projectPath] : []))];
  const mine = userSettings(m.account);
  const declared = declaredIn(mine, m.cat.marketplace) ? [mine] : [];
  const undo = keepSettings(folders, declared);
  const { wrote, follow, unwritten } = followDeclaration(m, mine);
  if (unwritten) return { ok: false, line: `${unwritten}: nothing moved${undo().said}` };
  // #2592: the put-back of a refresh that followed keeps the declaration at the pin; a failed one's undoes it.
  const keep = wrote ? keepSettings(folders, declared) : undo;
  const removed = step(['plugin', 'marketplace', 'remove', m.cat.marketplace]);
  if (removed) return { ok: false, line: `${removed}: nothing moved${undone(undo, follow, mine)}` };
  const unlaid = step(['plugin', 'marketplace', 'add', m.add]) ?? lay();
  const settled = unlaid ? { said: '', whole: true } : keep();
  // Read after the put-back, which may itself leave a declaration the registration differs from.
  const failed = unlaid ?? readBack({ ...m, root: base() }, m.before.filter(here));
  if (!failed) return { ok: settled.whole, line: followedLine(m, wrote ? `; ${mine} now declares ${m.cat.marketplace} on ${sourceText(m.want)}` : '', settled.said) };
  step(['plugin', 'marketplace', 'remove', m.cat.marketplace]);
  undo();
  const unmended = step(['plugin', 'marketplace', 'add', m.prior]) ?? lay();
  return { ok: false, line: `${failed}; ${unmended ? `NOT put back (${unmended}): claude plugin marketplace add ${m.prior}, then claude plugin install ${m.cat.key} --scope <scope> in each project` : `put back at ${m.prior}`}${undone(undo, follow, mine)}` };
}

/** #2592: the account's own declaration, where it has one on another source, as it is once moved to the one the marketplace is registered from; null: nothing to move. @param {string} file @param {string} name @param {Source} want @returns {Record<string, unknown> | null} */
function redeclared(file, name, want) {
  const is = declaredIn(file, name);
  return !is || sameSource(is, want) ? null : { ...JSON.parse(fs.readFileSync(file, 'utf8')).extraKnownMarketplaces[name], source: want };
}

/** @param {string} file @param {string} name @param {Record<string, unknown>} entry */
function declare(file, name, entry) {
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  replace(file, settingsText({ ...value, extraKnownMarketplaces: { ...value.extraKnownMarketplaces, [name]: entry } }));
}

/** Whole or not at all, so a write that fails midway leaves the person's settings as they were; a linked file stays a link. @param {string} file @param {Buffer | string} text */
function replace(file, text) {
  const at = real(file);
  const part = `${at}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(part, text, { mode: fs.statSync(at, { throwIfNoEntry: false })?.mode ?? 0o644 });
    fs.renameSync(part, at);
  } finally {
    fs.rmSync(part, { force: true });
  }
}

/**
 * Each project's settings as they were in the keys the commands write, the rest as it is by then: a project's registration is
 * its own, and the removal or an install may rewrite it. @param {string[]} folders @param {string[]} others files beside them
 * @returns {() => { said: string, whole: boolean }} the line's part, every file any call put back; one it cannot is said and never throws
 */
function keepSettings(folders, others) {
  const files = new Set([...folders.flatMap((d) => ['settings.json', 'settings.local.json'].map((f) => path.join(d, '.claude', f))), ...others]);
  const saved = [...files].map((file) => ({ file, bytes: bytesOf(file) }));
  const changed = new Set();
  return () => {
    /** @type {string[]} */
    const lost = [];
    for (const s of saved.filter(({ file }) => fs.existsSync(path.dirname(path.dirname(file))))) {
      try {
        if (putBack(s)) changed.add(s.file);
      } catch (error) {
        lost.push(`${s.file} (${firstLine(error instanceof Error ? error.message : error)})`);
      }
    }
    const back = [...changed].filter((f) => !lost.some((l) => l.startsWith(`${f} (`)));
    return { said: `${back.length ? `; put back as they were: ${back.join(', ')}` : ''}${lost.length ? `; NOT put back as they were: ${lost.join(', ')}` : ''}`, whole: !lost.length };
  };
}

/** @param {string} file @returns {Buffer | null} */
const bytesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file) : null);

/** @param {Buffer} bytes @returns {Record<string, unknown> | null} */
function objectOf(bytes) {
  try {
    const v = JSON.parse(bytes.toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/** @param {Record<string, unknown>} is @param {Record<string, unknown>} was */
function withTouched(is, was) {
  const merged = { ...is };
  for (const k of TOUCHED) {
    if (k in was) merged[k] = was[k];
    else delete merged[k];
  }
  return merged;
}

/**
 * The touched keys as they were, merged into the file as it is now; a file gone or unread before comes back whole, and one
 * unread now is left. @param {{ file: string, bytes: Buffer | null }} s @returns {boolean} written
 */
function putBack({ file, bytes }) {
  const now = bytesOf(file);
  if (bytes == null ? now == null : now?.equals(bytes)) return false;
  const is = now == null ? null : objectOf(now);
  if (now != null && is == null) return false;
  const want = wanted(bytes, is);
  if (want === undefined) return false;
  if (want == null) fs.rmSync(file, { force: true });
  else replace(file, want);
  return true;
}

/**
 * @param {Buffer | null} bytes as it was, null none @param {Record<string, unknown> | null} is as it is now, null gone
 * @returns {Buffer | string | null | undefined} what it holds next: undefined as it is, null no file
 */
function wanted(bytes, is) {
  const was = bytes == null ? {} : objectOf(bytes);
  if (was == null || is == null) return bytes;
  const merged = withTouched(is, was);
  if (bytes != null && isDeepStrictEqual(merged, was)) return bytes;
  if (isDeepStrictEqual(merged, is)) return undefined;
  return bytes == null && !Object.keys(merged).length ? null : `${JSON.stringify(merged, null, 2)}\n`;
}

/** @param {{ claude: Claude, root: string, env: NodeJS.ProcessEnv, account: string, cat: { key: string, marketplace: string }, pin: Pin }} m @param {Install[]} kept */
function readBack(m, kept) {
  const now = listInstalls(m.claude, m.root, m.env, m.cat.key);
  if (typeof now === 'string') return `the read-back: ${now}`;
  const off = kept.filter((i) => !now.some((n) => n.scope === i.scope && n.projectPath === i.projectPath && n.version === m.pin.version));
  if (off.length) return `the read-back lists no ${m.pin.ref} for ${off.map(where).join(', ')}`;
  return notLoading(now, m.cat.key) ?? mismatchOf(m.account, m.cat.marketplace);
}

/** @param {NodeJS.ProcessEnv} env */
const accountsOf = (env) => {
  try {
    return configFolders(env);
  } catch {
    return [path.join(env.HOME || os.homedir(), '.claude')];
  }
};

/** #2417: the product's pin, else the release asked for, on no repository yet (`repo` ''); else why there is none. @param {Pin | string} read @param {string | undefined} to @returns {Pin | string} */
const pinOr = (read, to) => (typeof read === 'string' && to ? { repo: '', ref: pinRef(to), version: to } : read);

/**
 * #2417: the one refresh the upgrade screen shows and the catch-up runs, by `node` with these words: this copy's file at the
 * product's root, to its pin, else to `to`; null words where neither names a release. `pinFrom`: the settings the pin is read
 * from, the update's trial where it differs from the checkout (#2418). An installed release names the file of `root`'s own copy (#2668).
 * @param {{ root: string, to?: string | null, system?: string, pinFrom?: string }} o @returns {{ argv: string[] | null, target: string | null, why: string | null }}
 */
export function refreshPlan({ root, to = null, system = systemRoot(), pinFrom = root }) {
  const at = path.resolve(root);
  const pin = readPin(path.resolve(pinFrom), catalog(system));
  const target = typeof pin === 'string' ? (isRelease(to) ? to : null) : pin.version;
  if (!target) return { argv: null, target: null, why: typeof pin === 'string' ? pin : null };
  return { argv: [path.join(installedRelease() ? commandRoot(at) : system, 'lib', 'plugin-refresh.mjs'), '--refresh', '--root', at, ...(typeof pin === 'string' ? ['--to', target] : [])], target, why: null };
}

/** @param {string} file @param {string} key */
const enabledIn = (file, key) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))?.enabledPlugins?.[key] === true;
  } catch {
    return false;
  }
};

/**
 * #2418: the settings files outside the project's that turn the plugin on, each account's (user scope) and the product's
 * local one, which no project pin moves. @param {{ root: string, env: NodeJS.ProcessEnv, system?: string }} o
 * @returns {{ scope: 'user' | 'local', file: string }[]}
 */
export function scopesOutside({ root, env, system = systemRoot() }) {
  const { key } = catalog(system);
  /** @type {{ scope: 'user' | 'local', file: string }[]} */
  const files = [...accountsOf(env).map((a) => ({ scope: /** @type {const} */ ('user'), file: path.join(a, 'settings.json') })), { scope: 'local', file: path.join(path.resolve(root), LOCAL_SETTINGS) }];
  return files.filter((f) => enabledIn(f.file, key));
}

/** @param {string[]} argv @param {{ env?: NodeJS.ProcessEnv, claude?: Claude, say?: (line: string) => void, system?: string, waitMs?: number, tagged?: Tagged }} [io] @returns {number} */
export function main(argv, { env = process.env, claude = runClaude, say = console.log, system = systemRoot(), waitMs, tagged } = {}) {
  let a;
  try {
    ({ values: a } = parseArgs({ args: argv, options: { check: { type: 'boolean' }, refresh: { type: 'boolean' }, rollback: { type: 'boolean' }, to: { type: 'string' }, 'config-dir': { type: 'string' }, root: { type: 'string' }, log: { type: 'string' } } }));
  } catch {
    a = null;
  }
  if (!a || !a.check === !a.refresh || !isRelease(a.to ?? '0.0.0')) return (console.error(USAGE), 2);
  const home = env.HOME || os.homedir();
  const check = Boolean(a.check);
  const root = path.resolve(a.root ?? productRoot(env));
  const head = `the plugin's refresh${check ? ' (a check, nothing changed)' : ''}`;
  const pin = pinOr(readPin(root, catalog(system)), a.to);
  if (typeof pin === 'string') return (say(`${head}: ${pin}`), 0);
  const file = a.log ? path.resolve(a.log) : path.join(stateRoot(home), LOG);
  /** @type {string | null} */
  let unlogged = null;
  // #1047 C8: a log that cannot be written never stops a refresh between its removal and its re-add.
  const log = check ? () => {} : (/** @type {string} */ line) => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
    } catch (error) {
      unlogged ??= firstLine(error instanceof Error ? error.message : error);
    }
  };
  const accounts = a['config-dir'] ? [path.resolve(a['config-dir'])] : accountsOf(env);
  const said = accounts.map((account) => ({ account, ...refreshAccount({ root, account, pin, env, home, deployment: env.RT_DEPLOYMENT || null, check, rollback: Boolean(a.rollback), claude, log, system, waitMs, tagged }) }));
  const line = `${head} to ${pin.ref}: ${said.map((s) => `${s.account}: ${s.line}`).join('; ')}`;
  log(line);
  say(unlogged ? `${line}; its log ${file} not written (${unlogged})` : line);
  return said.every((s) => s.ok) ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
