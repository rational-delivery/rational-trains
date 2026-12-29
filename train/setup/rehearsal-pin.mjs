// @ts-check
// #2832: a release check's repositories on a pin: which of them hold one, the releases laid on their own machines, the move to a pin and
// back by rt upgrade, and the candidate's own start of a product.
import fs from 'node:fs';
import path from 'node:path';

import { COPY_FILE } from '../../ci/copy-integrity.mjs';
import { compareVersions, fetchRelease } from '../../ci/copy-refresh.mjs';
import { named, readJson, refuseRealHome } from '../../lib/files.mjs';
import { laidCheck } from '../../lib/laid.mjs';
import { IGNORE_LINE, PIN_FILE, PINNED_START_SINCE, readPin } from '../../lib/pin.mjs';
import { MACHINE_NAMES } from '../../lib/settings.mjs';
import { releasesDir, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { MARK } from '../deployment.mjs';
import { isLaid } from '../fetched-release.mjs';
import { MOVES } from '../move-words.mjs';
import { otherRelease } from '../pin-start.mjs';
import { launcherAt } from '../schedule-command.mjs';
import { BRANCH as REMOVED } from '../uninstall.mjs';
import { readUpgrade } from '../upgrade-record.mjs';
import { inside, profileEnv } from './rehearsal-machine.mjs';
import { bad, failedWhole, gh, lastLine, laid, launcherIn, ok, pulled, runTool, staged, toMain, TO_MAIN, tried } from './rehearsal-repos.mjs';

/**
 * @typedef {import('./rehearsal.mjs').Ctx} Ctx
 * @typedef {import('./rehearsal.mjs').Repo} Repo
 * @typedef {import('./rehearsal.mjs').Said} Said
 * @typedef {import('./rehearsal.mjs').System} System
 * @typedef {import('../upgrade-record.mjs').Move} Move
 * @typedef {{ c: Ctx, repo: Repo, sys: System, dir: string, env: NodeJS.ProcessEnv, home: string }} At  a repository's checkout and its own machine
 */

/** @param {string | undefined} version */
const onPins = (version) => version !== undefined && compareVersions(version, PINNED_START_SINCE) >= 0;
/** One of the check's two between N and N+1, never the bridge walk's or the line before's. @param {Ctx} c @param {Repo} repo */
const between = (c, repo) => Boolean(c.state.check && !repo.walk && !repo.line);
/** @param {Ctx} c @param {Repo} repo */
export const startsPinned = (c, repo) => between(c, repo) && repo.via !== 'plugin' && onPins(c.state.system?.initial);
/** @param {Ctx} c @param {Repo} repo */
const movesPin = (c, repo) => between(c, repo) && !startsPinned(c, repo) && onPins(c.state.system?.target);
/** @param {Ctx} c @param {Repo} repo */
const startsAnew = (c, repo) => between(c, repo) && repo.via !== 'plugin' && onPins(c.state.system?.target);

/** What follows a repository's install, from N to N+1 and back. @param {Ctx} c @param {Repo} repo */
export const lastRungsOf = (c, repo) => ['update', 'health', ...(movesPin(c, repo) ? ['pin', 'unpin'] : []), 'rollback', 'remove', ...(startsAnew(c, repo) ? ['start'] : [])];

/** The report's one line of it. @param {Ctx} c @param {Repo} repo */
export const heldLine = (c, repo) => (startsPinned(c, repo) ? 'It ran on a pin, its release laid on its own machine.' : `It ran on a committed copy${movesPin(c, repo) ? ', moved to a pin and back at N+1' : ''}.`);

/** @param {string[]} files */
const namedIn = (files) => `${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}`;
/** @param {string} out git's lines */
const linesIn = (out) => out.split('\n').filter(Boolean);
/** @param {At} at @param {string[]} args */
const git = ({ c, dir, env }, args) => c.io.run('git', ['-C', dir, ...args], { env });
/** @param {At} at @param {string[]} args @param {number} [timeoutMs] */
const rt = ({ c, sys, dir, env }, args, timeoutMs) => c.io.run(launcherIn(env), args, { cwd: dir, env: { ...env, RT_VERSION: sys.target }, timeoutMs });

/** @param {Ctx} c @param {Repo} repo @returns {At} */
function atOf(c, repo) {
  const env = profileEnv(c, repo, 'profile');
  return { c, repo, sys: /** @type {System} */ (c.state.system), dir: path.join(c.scratch, repo.name), env, home: String(env.HOME) };
}

/** The launcher under both its names and a Node for it, as the installer leaves them; a newer launcher stays. @param {string} home @param {string} release its system folder */
function launch(home, release) {
  const from = path.join(release, 'bin', 'rt');
  for (const file of ['rt', 'rational-trains'].map((name) => refuseRealHome(path.join(home, '.local', 'bin', name)))) {
    if ((launcherAt(file) ?? 0) >= (launcherAt(from) ?? 0)) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(from, file);
    fs.chmodSync(file, 0o755);
  }
  const { version } = readJson(path.join(release, 'lib', 'node-release.json'), {});
  const node = path.join(path.dirname(releasesDir(home)), 'runtimes', `node-${version}`, 'bin', 'node');
  if (!version || fs.existsSync(node)) return;
  fs.mkdirSync(path.dirname(node), { recursive: true });
  fs.symlinkSync(process.execPath, node);
}

/**
 * The release on a machine of the rehearsal's own, from the artifact of its own system once that checks; whole or not at all.
 * @param {Ctx} c @param {string} home @param {string} version @returns {string | null} why not
 */
export function putRelease(c, home, version) {
  if (home === c.io.home || !inside(home, c.scratch)) return `v${version} is not put in ${home}: it is no machine of this rehearsal's`;
  const to = path.join(releasesDir(home), version);
  const tmp = fs.mkdtempSync(path.join(c.scratch, '.release-'));
  try {
    if (!isLaid(home, version)) {
      const { tree } = fetchRelease({ source: String(c.state.system?.repo), tag: `v${version}`, dir: tmp, gh: (args) => c.io.gh(args) });
      fs.copyFileSync(path.join(tmp, 'artifact', 'manifest.json'), path.join(path.dirname(tree), 'manifest.json'));
      fs.rmSync(refuseRealHome(to), { recursive: true, force: true });
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(path.dirname(tree), to);
    }
    launch(home, path.join(to, SYSTEM_FOLDER));
    return null;
  } catch (error) {
    return `v${version} is not put on the repository's own machine: ${linesIn(String(/** @type {Error} */ (error).message)).map((l) => l.trim()).join(' ')}`;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Before the bootstrap of a product that starts on a pin: its release. @param {Ctx} c @param {Repo} repo */
export const releaseToStart = (c, repo) => (startsPinned(c, repo) ? putRelease(c, atOf(c, repo).home, String(c.state.system?.initial)) : null);
/** Before an update or a rollback of a product on a pin: the release it goes to. @param {Ctx} c @param {Repo} repo @param {string} to */
export const releaseToReach = (c, repo, to) => (startsPinned(c, repo) ? putRelease(c, atOf(c, repo).home, to) : null);

/** What a checkout's commit has to show of a pin of `version`; null where it does. @param {At} at @param {string} version */
function noPin(at, version) {
  const files = linesIn(git(at, ['ls-tree', '-r', '--name-only', 'HEAD', '--', `${SYSTEM_FOLDER}/`, COPY_FILE]).stdout);
  if (files.length) return `its commit holds the system's files, not a pin alone: ${namedIn(files)}`;
  const pin = tried(() => readPin(at.dir, { ref: 'HEAD' }));
  return pin?.release === version ? null : `its commit holds ${pin ? `a pin of v${pin.release}` : 'no pin that is read'}, not of v${version}`;
}

/** Whether a repository that started on a pin still holds one, of `version`. @param {Ctx} c @param {Repo} repo @param {string} version */
export const offPin = (c, repo, version) => (startsPinned(c, repo) ? noPin(atOf(c, repo), version) : null);

/** A teammate's fresh clone: a pinned product's has no system until the release its pin names is laid. @param {Ctx} c @param {string} dir @param {NodeJS.ProcessEnv} env @returns {string | null} why not */
export function laidForMate(c, dir, env) {
  if (!fs.existsSync(path.join(dir, PIN_FILE))) return null;
  if (fs.existsSync(path.join(dir, SYSTEM_FOLDER))) return `the fresh clone of a pinned product holds ${SYSTEM_FOLDER}/ before any lay`;
  const pin = tried(() => readPin(dir));
  return pin ? (putRelease(c, String(env.HOME), pin.release) ?? laid(c, dir, env)) : `the fresh clone's ${PIN_FILE} is not read`;
}

/** What a removal leaves of a pin in a checkout. @param {string} dir */
export function pinLeft(dir) {
  const ignored = tried(() => fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')) ?? '';
  return [...(fs.existsSync(path.join(dir, PIN_FILE)) ? [PIN_FILE] : []), ...(ignored.split(/\r?\n/).includes(IGNORE_LINE) ? [`.gitignore's line ${IGNORE_LINE}`] : [])];
}

/** @param {string} home @param {string} id */
const entryOf = (home, id) => readUpgrade(home)?.deployments[id];

/**
 * rt upgrade's move as a person makes it: the command with its release named, their merge of its pull request where it waits for
 * that, then the command again. @param {At} at @param {Move} move @param {string} id the deployment's @returns {string | null} why it did not end
 */
export function moved(at, move, id) {
  const { c, repo, home } = at;
  const words = ['upgrade', MOVES[move].flag, '--deployment', id, ...(move === 'pin' ? ['--yes'] : [])];
  const run = () => {
    const r = rt(at, words, 3 * 60 * 60_000);
    (repo.lines ??= {})[`rt ${words.join(' ')}`] = linesIn(`${r.stdout}\n${r.stderr}`);
    return r;
  };
  let r = run();
  const { waits, pr } = entryOf(home, id) ?? {};
  if (r.status === 0 && waits?.for === 'owner' && pr) {
    const merged = gh(c, ['pr', 'merge', String(pr.number), '--merge', '--repo', `${c.state.owner}/${repo.name}`]);
    if (!merged.ok) return `PR #${pr.number} of the move is not merged: ${merged.out}`;
    r = run();
  }
  const e = entryOf(home, id);
  return r.status === 0 && e?.state === 'updated' && e.move === move ? null : `rt ${words.join(' ')} exit ${r.status}: ${e?.why ?? e?.waits?.what ?? lastLine(r)}`;
}

/** What git and the copy's own check say of the checkout after a move; null where both are clean. @param {At} at @returns {string | null} */
function unclean(at) {
  const changed = linesIn(git(at, ['status', '--porcelain', '--untracked-files=all']).stdout);
  if (changed.length) return `git status of the checkout shows ${namedIn(changed.map((l) => l.trim()))}`;
  const r = runTool(at.c, path.join(at.dir, SYSTEM_FOLDER), 'ci/copy-integrity.mjs', ['--check', '--root', at.dir], { cwd: at.dir, env: at.env });
  return r.status === 0 ? null : `ci/copy-integrity.mjs --check exit ${r.status}: ${lastLine(r)}`;
}

/** @param {At} at */
const dispatcherOf = ({ c, repo }) => path.join(c.scratch, named(MACHINE_NAMES.dispatcher, repo.name));

/** The checkout followed after a move to a pin, and what it must show. A file still in git is named before the lay, which refuses it unnamed. @param {At} at @returns {string | null} */
function pinShown(at) {
  const { c, sys, dir, env } = at;
  const behind = pulled(c, dir, env);
  if (behind) return behind;
  const tracked = linesIn(git(at, ['ls-files', '--', SYSTEM_FOLDER]).stdout);
  if (tracked.length) return `git still tracks ${namedIn(tracked)}`;
  const why = noPin(at, sys.target) ?? laid(c, dir, env) ?? unclean(at);
  if (why) return why;
  const runs = tried(() => readPin(dispatcherOf(at)))?.release;
  return runs === sys.target ? null : `the dispatcher's worktree holds ${runs ? `a pin of v${runs}` : 'no pin'}, not of v${sys.target}`;
}

/** The checkout followed after a move back, and the copy it must hold. @param {At} at @returns {string | null} */
function copyShown(at) {
  const { c, sys, dir, env, home } = at;
  const behind = pulled(c, dir, env);
  if (behind) return behind;
  const left = [...pinLeft(dir), ...(fs.existsSync(path.join(dispatcherOf(at), PIN_FILE)) ? [`the dispatcher's worktree's ${PIN_FILE}`] : [])];
  if (left.length) return `the move back left ${left.join(', ')}`;
  if (!fs.existsSync(path.join(dir, COPY_FILE))) return `the checkout holds no ${COPY_FILE}`;
  return unclean(at) ?? putRelease(c, home, sys.target) ?? otherRelease({ main: dir, home, release: sys.target })[0]?.why ?? null;
}

/** What each move must show, and its rung's words. @type {Readonly<Record<Move, { shown: (at: At) => string | null, text: (v: string) => string }>>} */
export const SHOWN = Object.freeze({
  pin: { shown: pinShown, text: (v) => `rt upgrade --pin at v${v}: no file under ${SYSTEM_FOLDER}/ in git, the tree clean, the laid release whole, the dispatcher's worktree on the pin` },
  copy: { shown: copyShown, text: (v) => `rt upgrade --unpin at v${v}: the committed copy is the one the release holds, no pin and no ignore line left, the tree clean` },
});

/** The rungs pin and unpin; `mate`: the teammate rung, run again where the plugin's repository now holds a pin. @param {Move} move @param {(c: Ctx, repo: Repo) => Promise<Said> | Said} [mate] @returns {(c: Ctx, repo: Repo) => Promise<Said>} */
export const moveRung = (move, mate) => async (c, repo) => {
  const at = atOf(c, repo);
  const text = SHOWN[move].text(at.sys.target);
  const why = putRelease(c, at.home, at.sys.target) ?? moved(at, move, repo.name) ?? SHOWN[move].shown(at);
  if (why) return bad(why);
  if (!mate || repo.via !== 'plugin') return ok(text);
  const met = await mate(c, repo);
  return met.mark === MARK.ok ? ok(`${text}; a teammate on it: ${met.text}`) : bad(`a teammate on the pin: ${met.text}`);
};

/** The removal's own commit on main, so the product holds no system there. @param {At} at @returns {string | null} */
function removalMerged(at) {
  for (const args of [['switch', '-q', 'main'], ['merge', '-q', '--ff-only', REMOVED], TO_MAIN, ['branch', '-q', '-D', REMOVED]]) {
    const r = git(at, args);
    if (r.status !== 0) return `git ${args.join(' ')}: ${lastLine(r)}`;
  }
  return null;
}

/** rt setup at the candidate's release; its commit must hold the pin alone. @param {At} at @returns {string | null} */
function setUp(at) {
  const { c, repo, sys, dir, home } = at;
  const missing = putRelease(c, home, sys.target);
  if (missing) return missing;
  const r = rt(at, ['setup', '--root', dir, '--yes', 'labels', '--source', sys.repo]);
  if (r.status !== 0) return failedWhole(c, repo, r, 'rt setup').text;
  repo.removal = { done: [] };
  return noPin(at, sys.target);
}

/** Its pull request merged as the merge rung does it, then main pulled and the release seen laid. @param {At} at @returns {string | null} */
function setupMerged(at) {
  const { c, dir, env } = at;
  const why = toMain((args) => git(at, args), `${SYSTEM_FOLDER}/install-v${at.sys.target}`) ?? pulled(c, dir, env) ?? laid(c, dir, env) ?? noPin(at, at.sys.target);
  if (why) return why;
  const pin = /** @type {import('../../lib/pin.mjs').Pin} */ (readPin(dir));
  const { state } = laidCheck(dir, pin);
  return state === 'ok' ? null : `the release v${pin.release} is not laid whole in the checkout: ${state}`;
}

/** The line of a tick that read a product with no train. One that was skipped, or could not read GitHub, ends by exit 0 too. */
const IDLE = /\| idle: /;

/** The dispatcher installed as the wizard leaves it for a terminal, and its one tick. @param {At} at @returns {string | null} */
function tickedOnce(at) {
  const { c, dir, env } = at;
  const installed = runTool(c, path.join(dir, SYSTEM_FOLDER), 'train/dispatch.sh', ['--install'], { cwd: dir, env });
  if (installed.status !== 0) return `dispatch.sh --install exit ${installed.status}: ${lastLine(installed)}`;
  const r = rt(at, ['tick', '--checkout', dispatcherOf(at)], 30 * 60_000);
  return r.status === 0 && IDLE.test(r.stdout) ? null : `rt tick exit ${r.status}, no tick that read the product's trains: ${linesIn(r.stdout).find((l) => l.includes(' | ')) ?? lastLine(r)}`;
}

/**
 * The candidate's own start of a product, as a stranger's rt setup makes it, once the removal before it is on main; a stage done
 * stays done, so a resume goes on from the one that failed. @param {Ctx} c @param {Repo} repo @param {() => Promise<Said> | Said} remove the remove rung @returns {Promise<Said>}
 */
export async function startRung(c, repo, remove) {
  const at = atOf(c, repo);
  const why = staged(c, (repo.start ??= { done: [] }), [
    ["the removal's commit", () => removalMerged(at)],
    ['rt setup', () => setUp(at)],
    ['the merge', () => setupMerged(at)],
    ['the tick', () => tickedOnce(at)],
  ]);
  if (why) return bad(why);
  const gone = await remove();
  return gone.mark === MARK.ok ? ok(`rt setup at v${at.sys.target}: a pin and no file under ${SYSTEM_FOLDER}/ in its commit, merged, the release laid, one tick ended well, then removed again: ${gone.text}`) : bad(`the removal after it: ${gone.text}`);
}
