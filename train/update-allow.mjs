// @ts-check
import { SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { Refused } from '../ci/copy-refresh.mjs';
import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { NONE, parseEnvFile, PRODUCT_FILE } from '../lib/settings.mjs';
import { quote } from './command-result.mjs';
import { ownedAt } from './setup/claude-settings.mjs';
import { CLAUDE_SETTINGS } from './setup/plugin-settings.mjs';
import { allowBack, discard, discardCommands, trialWorktree } from './update-trial.mjs';

/** @param {unknown} error */
const firstOf = (error) => scrub(String(/** @type {Error} */ (error)?.message ?? error).trim().split('\n')[0]);

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string }} Ran
 * @typedef {{ root: string, base: string, deployment: string | null, from: string, to: string, check: boolean, yes: boolean, repo: string, pinned: string,
 *   git: (dir: string, args: string[]) => Ran, own: (args: string[]) => string, state: (pr: string) => string, ask: (q: string) => Promise<boolean>,
 *   queue: (o: { worktree: string, pr: string, repo: string, local?: string | null }) => { status: number | null } | Promise<{ status: number | null }>,
 *   run: import('./update-trial.mjs').Run, log: (line: string) => void }} Allow
 */

/**
 * #2156: under none the older release's queue takes no change to the allow rules, so a rollback sends the ones the last update added
 * out first, in a PR of their own through this release's queue. `code` null: go on to the trial.
 * @param {Allow} o @returns {Promise<{ code: number | null, did: string[], left: string[] }>}
 */
export async function allowOutFirst(o) {
  const { base, to, git } = o;
  /** @type {{ code: number | null, did: string[], left: string[] }} */
  const out = { code: null, did: [], left: [] };
  const at = (/** @type {string[]} */ args) => {
    const r = git(base, args);
    return r.status === 0 ? r.stdout : null;
  };
  if (git(base, ['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main']).status !== 0) return out;
  if (parseEnvFile(at(['show', `origin/main:${PRODUCT_FILE}`]) ?? '', PRODUCT_FILE).RT_COPY_UPDATE_RELEASE !== NONE) return out;
  const owned = ownedAt(at, 'origin/main');
  if (!owned) return out;
  const what = `the factory's ${owned.rules.length} allow rule(s) the update to ${o.from} added`;
  const again = `then the rollback: node ${SYSTEM_DIR}/train/update.mjs --to v${to}`;
  const stop = (/** @type {number} */ code, /** @type {string} */ did, /** @type {string[]} */ left) => ({ code, did: [did], left });
  if (o.check) return { ...out, did: [`${what}: out first, in a PR of their own through your queue, since ${to}'s queue takes no change to them (RT_COPY_UPDATE_RELEASE=none)`] };
  let place;
  try {
    place = trialWorktree({ repo: o.root, version: `${to}-allow`, deployment: o.deployment, run: o.run });
  } catch (error) {
    return stop(error instanceof Refused ? 2 : 1, `${what}: not taken out (${firstOf(error)}); nothing was changed`, [`do what it names, ${again}`]);
  }
  const { worktree: wt, branch } = place;
  const drop = (/** @type {boolean} */ pushed) => {
    for (const line of discard({ repo: base, worktree: wt, branch, run: o.run }).lines) o.log(line);
    if (pushed) git(base, ['push', '-q', 'origin', '--delete', branch]);
  };
  const failed = (/** @type {string} */ why, pushed = false) => (drop(pushed), stop(1, `${what}: ${why}; nothing was changed`, [`fix what it names, ${again}`]));
  if (!allowBack(wt, o.run).files.length) return (drop(false), out);
  const title = `Rational Trains: the factory's allow rules out, before the rollback to ${to}`;
  for (const args of [['add', '--', CLAUDE_SETTINGS], ['commit', '-q', '-m', title], ['push', '-q', '-u', 'origin', branch]]) {
    const r = git(wt, args);
    if (r.status !== 0) return failed(`git ${args[0]} failed (${firstOf(r.stderr || r.stdout)})`);
  }
  let n;
  try {
    n = /\/pull\/(\d+)/.exec(o.own(['pr', 'create', '--base', 'main', '--head', branch, '--title', title, '--body', `${what}, which v${to}'s queue takes no change to under RT_COPY_UPDATE_RELEASE=none: this release's queue takes exactly their removal, then the rollback's own PR follows (#2156).`]))?.[1];
  } catch (error) {
    return failed(`gh pr create failed (${firstOf(error)})`, true);
  }
  if (!n) return failed('gh pr create printed no PR link', true);
  const held = (/** @type {string} */ why, code = 1) => stop(code, `PR #${n} (${what}): ${why}, so the rollback waits`, [`cd ${quote(wt)} && ${o.pinned} node ${SYSTEM_DIR}/train/release-queue.mjs --pr ${n}`, `once it is merged: ${discardCommands(place.primary, wt, branch).join(' && ')}`, again]);
  if (!(o.yes || (await o.ask(`Release PR #${n}, the factory's allow rules out before the rollback, through the queue now? [y/N] `)))) return held('left open, not released', 0);
  const q = await o.queue({ worktree: wt, pr: n, repo: o.repo, local: null });
  if (o.state(n) !== 'MERGED') return held(`the queue stopped (exit ${q.status}), not merged`);
  drop(true);
  return { ...out, did: [`PR #${n}: ${what} taken out, released through the queue ahead of the rollback`] };
}
