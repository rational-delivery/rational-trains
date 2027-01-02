// @ts-check
// Refuses when the PR's head on GitHub is not the commit checked out here: a review of the unpushed reviews nothing.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { carIssueOf } from '../../lib/car-issue.mjs';
import { listFiles } from './diff.mjs';
import { MAX_ROUNDS, startRefusal } from './ladder.mjs';
import { decideSavedFile } from './read-gate.mjs';
import { roundsFile, roundsOrRefuse } from './round-loader.mjs';
import { factoryAccount, hostFor, productPorts, productRepo, valueOf } from '../../lib/code-host/hosts.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { reviewedSystemFolder } from './prompt.mjs';

export const NET = { timeout: 120_000 };
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 300_000 }).trim();
export { reviewsDir };

/** A reviewer's environment for git: the factory's own account's where it has one, else the process's own (#2967). @param {string} repo the checkout @returns {NodeJS.ProcessEnv} */
export function fetchEnv(repo) {
  const own = factoryAccount(hostFor({ settings: () => loadSettings() }));
  if (!own?.gitEnv) return process.env;
  const { owner, name } = productRepo();
  return own.gitEnv({ repo: `${owner}/${name}`, cwd: repo });
}

/** @param {string} repo the checkout @param {string[]} refs none: every branch of origin's */
export const fetchOrigin = (repo, ...refs) => void execFileSync('git', ['fetch', '--quiet', 'origin', ...refs], { cwd: repo, ...NET, env: fetchEnv(repo) });

/** The names these tools read a pull request's fields by. @type {Readonly<Record<string, keyof import('../../lib/code-host/port.mjs').Pr>>} */
const VIEW = Object.freeze({ number: 'number', title: 'title', headRefOid: 'head', headRefName: 'branch', baseRefName: 'base', state: 'state', mergeCommit: 'mergeCommit' });

/**
 * A pull request's fields, `commits` read apart and oldest first; one that does not read, or is not there, throws.
 * @param {number} pr @param {string[]} names @param {import('../../lib/code-host/port.mjs').CodeHost} host @returns {Record<string, any>}
 */
export function viewOf(pr, names, host) {
  const own = names.filter((n) => n !== 'commits');
  const found = valueOf(host.pr(pr, own.map((n) => VIEW[n])));
  if (!found) throw new Error(`there is no pull request #${pr}`);
  const commits = () => valueOf(host.commits(pr)).map((c) => ({ oid: c.sha, authoredDate: c.authoredAt, committedDate: c.committedAt }));
  return { ...Object.fromEntries(own.map((n) => [n, found[VIEW[n]]])), ...(own.length < names.length ? { commits: commits() } : {}) };
}

// A name at any depth, or a folder (trailing slash) from the root. A reviewer reports defects, not rule-keeping, and its
// token counts stay comparable. No CLAUDE.md: the Claude reviewers run with --safe-mode, which loads none.
export const NOT_FOR_REVIEWERS = Object.freeze(['AGENTS.md', 'AGENTS.override.md']);

/** @param {string} rt reviewedSystemFolder(checkout) @returns {string[]} */
const notForReviewersIn = (rt) => (rt ? [...NOT_FOR_REVIEWERS, `${rt}instructions/`] : [...NOT_FOR_REVIEWERS]);

/** @param {string} file a path from the checkout's root, as git lists it @param {string} rt reviewedSystemFolder(checkout) */
export const notForReviewers = (file, rt) => notForReviewersIn(rt).some((entry) => (entry.endsWith('/') ? file.startsWith(entry) : path.posix.basename(file) === entry));

// The list leaves them out too, so the gate never counts a file the reviewer could not open; the diff still shows them.
/** @param {string} checkout @param {string[]} allFiles the checkout's tracked files @returns {string[]} */
export function withoutAgentInstructions(checkout, allFiles) {
  const rt = reviewedSystemFolder(checkout);
  const kept = [];
  for (const file of allFiles) {
    if (notForReviewers(file, rt)) fs.rmSync(path.join(checkout, file), { force: true });
    else kept.push(file);
  }
  return kept;
}

/**
 * For a checkout that is not a throwaway: restore puts each file back once; an unreadable one stays, counted as kept.
 * @param {string} checkout
 * @param {string[]} allFiles the checkout's tracked files
 * @returns {{ kept: string[], hidden: string[], restore: () => string[] }} restore returns the files it could not put back
 */
export function hideAgentInstructions(checkout, allFiles) {
  /** @type {{ file: string, link?: string, data?: Buffer, mode?: number }[]} */
  const saved = [];
  const kept = [];
  const rt = reviewedSystemFolder(checkout);
  for (const file of allFiles) {
    if (!notForReviewers(file, rt)) {
      kept.push(file);
      continue;
    }
    const full = path.join(checkout, file);
    try {
      const st = fs.lstatSync(full);
      saved.push(st.isSymbolicLink() ? { file, link: fs.readlinkSync(full) } : { file, data: fs.readFileSync(full), mode: st.mode & 0o7777 });
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      kept.push(file);
      continue;
    }
    fs.rmSync(full, { force: true });
  }
  let done = false;
  const restore = () => {
    if (done) return [];
    done = true;
    const failed = [];
    for (const s of saved) {
      const full = path.join(checkout, s.file);
      try {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        if (s.link !== undefined) fs.symlinkSync(s.link, full);
        else {
          fs.writeFileSync(full, /** @type {Buffer} */ (s.data));
          fs.chmodSync(full, /** @type {number} */ (s.mode));
        }
      } catch {
        failed.push(s.file);
      }
    }
    return failed;
  };
  return { kept, hidden: saved.map((s) => s.file), restore };
}

// A Read tool follows a link: a committed link to a local secret beside an injection would send it to the provider.
// Where a link points is the system's realpath(3) (osPath), never a path string's: path.resolve collapses `b/..`.
/** @param {string} checkout @param {string[]} allFiles the checkout's tracked files @returns {string[]} */
export function linksOutOfCheckout(checkout, allFiles) {
  let root;
  try {
    root = fs.realpathSync.native(checkout);
  } catch {
    root = path.resolve(checkout);
  }
  const outside = (p) => p == null || (p !== root && !p.startsWith(root + path.sep));
  const found = [];
  for (const file of allFiles) {
    const full = path.resolve(checkout, file);
    let target;
    try {
      if (!fs.lstatSync(full).isSymbolicLink()) continue;
      target = fs.readlinkSync(full);
    } catch {
      continue;
    }
    if (outside(osPath(full))) found.push(`${file} -> ${target}`);
  }
  return found;
}

const MAX_LINKS = 40;

// Each `..` resolved from where the part before it really is; null when the place cannot be told (a loop, too many
// links, a `..` after a missing part, a part the system will not resolve).
/** @param {string} p @param {number} [hops] @returns {string | null} */
function osPath(p, hops = 0) {
  if (hops > MAX_LINKS) return null;
  try {
    return fs.realpathSync.native(p);
  } catch {
  }
  const parts = p.split('/');
  for (let k = parts.length - 1; k >= 1; k -= 1) {
    let real;
    try {
      real = fs.realpathSync.native(parts.slice(0, k).join('/') || '/');
    } catch {
      continue;
    }
    const rest = parts.slice(k).filter((s) => s && s !== '.');
    if (!rest.length) return real;
    const next = path.join(real, rest[0]);
    let st;
    try {
      st = fs.lstatSync(next);
    } catch {
      return rest.includes('..') ? null : path.join(real, ...rest);
    }
    if (!st.isSymbolicLink()) return null;
    let target;
    try {
      target = fs.readlinkSync(next);
    } catch {
      return null;
    }
    const from = target.startsWith('/') ? target : `${real}/${target}`;
    return osPath([from, ...rest.slice(1)].join('/'), hops + 1);
  }
  return null;
}

export function refuseLinksOut(checkout, allFiles) {
  const links = linksOutOfCheckout(checkout, allFiles);
  if (links.length) throw new Error(`the PR's checkout has ${links.length === 1 ? 'a symbolic link' : `${links.length} symbolic links`} out of it, which a reviewer's Read tool would follow (#1144): ${links.join(', ')}. Remove ${links.length === 1 ? 'it' : 'them'} from the PR; no reviewer is started.`);
}

// In the review cache, where car-report.mjs reads earlier rounds, never the run's folder (replaced every run).
// Never throws: a failed write is a warning and null, after the review was paid for.
export function keepPerHead(out, name, pr, summary, dir = reviewsDir()) {
  const head = String(summary?.head ?? '');
  if (!/^[0-9a-f]{40}$/.test(head)) return null;
  const file = path.join(dir, `${name}-${Number(pr)}-${head}.json`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(summary, null, 2));
    return file;
  } catch (error) {
    process.stderr.write(`== the copy of this review for ${head.slice(0, 7)} was not kept (${String(error?.message ?? error).split('\n')[0].slice(0, 200)}): a later report cannot rebuild its round from it\n`);
    return null;
  }
}

/** The PR's rounds through the loader (#1597): a refusal throws. @param {number} pr @param {string} [dir] @param {Parameters<typeof roundsOrRefuse>[1]} [o] */
export async function savedRounds(pr, dir = reviewsDir(), o = {}) {
  return (await roundsOrRefuse(pr, { dir, keep: false, ...o })).rounds ?? [];
}

// Read before a reviewer starts, so a round the ladder forbids is never run and never paid for.
/** @param {number} pr @param {string} head @param {string} [dir] @param {number} [last] */
export async function refuseBeyondLadder(pr, head, dir = reviewsDir(), last = MAX_ROUNDS) {
  const file = roundsFile(pr, dir);
  const why = startRefusal({ pr, head, rounds: decideSavedFile(await savedRounds(pr, dir), file), file, last });
  if (why) throw new Error(why);
}

function mergedView(repo, view) {
  const merge = view.mergeCommit;
  if (view.state !== 'MERGED' || !/^[0-9a-f]{40}$/.test(String(merge ?? ''))) throw new Error(`PR #${view.number} is ${String(view.state).toLowerCase()}: --merged reviews a merged PR only`);
  const has = () => {
    try {
      execFileSync('git', ['cat-file', '-e', `${merge}^{commit}`], { cwd: repo, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  if (!has()) fetchOrigin(repo);
  if (!has()) throw new Error(`PR #${view.number}'s merge commit ${merge.slice(0, 7)} is not in this repository, even after a fetch`);
  const parents = git(repo, 'rev-list', '--parents', '-n', '1', merge).split(' ').slice(1);
  if (parents.length !== 2) throw new Error(`PR #${view.number} was not merged with a merge commit (squash or rebase): its change is not merge^1..merge`);
  return { view: { ...view, headRefOid: merge, prHead: view.headRefOid, reviewed: 'merge' }, base: parents[0] };
}

export async function withPrCheckout({ pr, name, out: outArg, allowOtherHead = false, merged = false, ports = undefined, host = (ports ?? productPorts(NET)).codeHost }, fn) {
  const repo = git(process.cwd(), 'rev-parse', '--show-toplevel');
  let view = viewOf(pr, ['number', 'title', 'headRefOid', 'headRefName', 'baseRefName', 'state', ...(merged ? ['mergeCommit'] : [])], host);
  let base;
  if (merged) {
    ({ view, base } = mergedView(repo, view));
  } else {
    if (view.state !== 'OPEN') throw new Error(`PR #${pr} is ${view.state.toLowerCase()}: a merged train is codex-train.mjs's`);
    const local = git(repo, 'rev-parse', 'HEAD');
    if (view.headRefOid !== local && !allowOtherHead) {
      throw new Error(`PR #${pr}'s head on GitHub is ${view.headRefOid.slice(0, 7)}, but this checkout is at ${local.slice(0, 7)}: push first, or the review misses what is not pushed`);
    }
    // Imported here, not at the top: review.mjs loads this file in the Gemini image, which has no train/.
    const settings = await import('../../train/settings.mjs');
    const lastRoundOf = (n) => settings.lastRoundOf(n, { ports });
    await refuseBeyondLadder(pr, view.headRefOid, reviewsDir(), lastRoundOf(pr));
    fetchOrigin(repo, `+refs/heads/${view.baseRefName}:refs/remotes/origin/${view.baseRefName}`);
    base = git(repo, 'merge-base', `origin/${view.baseRefName}`, view.headRefOid);
  }

  // Only this run's own folder is ever removed, and neither the repo nor the cwd may sit inside it.
  const out = path.resolve(outArg ?? reviewsDir(), `${name}-${pr}`);
  const inside = (p) => p === out || p.startsWith(out + path.sep);
  if (inside(path.resolve(repo)) || inside(process.cwd())) throw new Error(`run this from the repo, not from inside ${out}: that folder is replaced on every run`);
  const checkout = path.join(out, 'checkout');
  // A killed run leaves its checkout registered with git, and `worktree add` would refuse the path.
  try {
    execFileSync('git', ['worktree', 'remove', '--force', checkout], { cwd: repo, stdio: 'ignore' });
  } catch {
  }
  execFileSync('git', ['worktree', 'prune'], { cwd: repo, stdio: 'ignore' });
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  let made = false;
  try {
    // A pinned release is never laid here: a review reads the product's change, not what git ignores.
    git(repo, 'worktree', 'add', '--quiet', '--detach', checkout, view.headRefOid);
    made = true;
    const allFiles = withoutAgentInstructions(checkout, listFiles(checkout));
    refuseLinksOut(checkout, allFiles);
    return await fn({ repo, view, base, out, checkout, allFiles, car: carIssueOf({ branch: view.headRefName }) });
  } finally {
    if (made) execFileSync('git', ['worktree', 'remove', '--force', checkout], { cwd: repo });
  }
}
