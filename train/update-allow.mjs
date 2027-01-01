// @ts-check
import { SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { Refused } from '../ci/copy-refresh.mjs';
import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { NONE, parseEnvFile, PRODUCT_FILE } from '../lib/settings.mjs';
import { valueOf } from '../lib/code-host/hosts.mjs';
import { quote } from '../lib/command-result.mjs';
import { ownedAt } from './setup/claude-settings.mjs';
import { CLAUDE_SETTINGS } from '../lib/plugin-settings.mjs';
import { allowBack, discard, dropCommands, trialWorktree } from './update-trial.mjs';

/** @param {unknown} error */
const firstOf = (error) => scrub(String(/** @type {Error} */ (error)?.message ?? error).trim().split('\n')[0]);

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string }} Ran
 * @typedef {{ root: string, base: string, deployment: string | null, from: string, to: string, check: boolean, yes: boolean, repo: string, pinned: string,
 *   git: (dir: string, args: string[]) => Ran, own: () => import('../lib/code-host/port.mjs').CodeHost, words: Readonly<import('../lib/code-host/words.mjs').Words>, state: (pr: string) => string, ask: (q: string) => Promise<boolean>,
 *   queue: (o: { worktree: string, pr: string, repo: string, local?: string | null }) => Promise<{ status: number | null, withheld: boolean }>,
 *   run: import('./update-trial.mjs').Run, log: (line: string) => void, earlier?: Earlier | null,
 *   opened?: (at: { worktree: string, branch: string }, pr: { pr: string, url: string }) => void, stopped?: () => void, changed?: (at: { worktree: string, branch: string }) => string | null }} Allow `opened` and `stopped` record what is pushed, for the run that takes it up; `own`: the product's code host, and `words` that host's; `changed`: why the trial of a merged one is not the update's to remove
 * @typedef {{ code: number, closed: boolean, why: string }} Stop why an earlier run's pull request is not taken up: 2 a person's, left as it is, 1 a step that failed
 * @typedef {{ worktree: string, branch: string, n: string, url: string, merged: boolean, stop: Stop | null }} Earlier an earlier run's own trial and pull request (#2673)
 * @typedef {{ code: number | null, did: string[], left: string[], command?: string }} Out `command`: what goes on from here
 */

/** @param {Allow} o */
const againOf = (o) => `then the rollback: node ${SYSTEM_DIR}/train/update.mjs --to v${o.to}`;

/** @param {Allow} o @param {{ worktree: string, n: string }} at */
const queueLine = (o, { worktree, n }) => `cd ${quote(worktree)} && ${o.pinned} node ${SYSTEM_DIR}/train/release-queue.mjs --pr ${n}`;

/** @param {Allow} o @param {{ worktree: string, branch: string }} at */
const dropLine = (o, { worktree, branch }) => dropCommands(o.base, worktree, branch, o.run).join(' && ');

/** @param {Allow} o @param {{ worktree: string, branch: string }} at @param {boolean} pushed */
function drop(o, { worktree, branch }, pushed) {
  for (const line of discard({ repo: o.base, worktree, branch, run: o.run }).lines) o.log(line);
  if (pushed) o.git(o.base, ['push', '-q', 'origin', '--delete', branch]);
}

/** Merged: its trial goes, or stays where someone changed it, and the rollback waits for its folder. @param {Allow} o @param {{ worktree: string, branch: string, n: string }} at @param {string} did @returns {Out} */
function landed(o, at, did) {
  const changed = o.changed?.(at);
  if (changed) return { code: 2, did: [did, `PR #${at.n} is merged, and its trial is kept, since ${changed}, so the rollback waits`], left: [`keep what you need of ${at.worktree}, then remove it: ${dropLine(o, at)}`, againOf(o)] };
  drop(o, at, true);
  return { code: null, did: [did], left: [] };
}

/** Through this release's queue once allowed, the trial gone with the merge; else it stays and the rollback waits. @param {Allow} o @param {{ worktree: string, branch: string, n: string }} at @param {string} what @returns {Promise<Out>} */
async function land(o, at, what) {
  const { worktree, n } = at;
  const held = (/** @type {string} */ why, code = 1) => ({ code, did: [`PR #${n} (${what}): ${why}, so the rollback waits`], left: [queueLine(o, at), `once it is merged: ${dropLine(o, at)}`, againOf(o)], command: queueLine(o, at) });
  if (!(o.yes || (await o.ask(`Release PR #${n}, the factory's allow rules out before the rollback, through the queue now? [y/N] `)))) return held('left open, not released', 0);
  const q = await o.queue({ worktree, pr: n, repo: o.repo, local: null });
  if (o.state(n) !== 'MERGED') {
    o.stopped?.();
    return q.withheld ? held('left open, not released', 0) : held(`the queue stopped (exit ${q.status}), not merged`);
  }
  return landed(o, at, `PR #${n}: ${what} taken out, released through the queue ahead of the rollback`);
}

/** What a stop leaves to do, its command first. @param {Allow} o @param {Earlier} e @param {Stop} stop @returns {Pick<Out, 'left' | 'command'>} */
function leftOf(o, e, stop) {
  if (stop.closed) return { left: [`to go on with it, reopen it (${e.url}); to drop it: ${dropLine(o, e)}`, againOf(o)], command: dropLine(o, e) };
  return stop.code === 1 ? { left: [againOf(o)] } : { left: [`look at PR #${e.n} (${e.url}), then release it yourself: ${queueLine(o, e)}`, againOf(o)], command: queueLine(o, e) };
}

/** An earlier run's pull request of the same rules, taken up where it stands (#2673). @param {Allow} o @param {Earlier} e @returns {Promise<Out>} */
async function takeUp(o, e) {
  const what = `the factory's allow rules the update to ${o.from} added`;
  if (e.stop) return { code: e.stop.code, did: [`PR #${e.n} (${what}) of an earlier run: ${e.stop.why}, so the rollback waits`], ...leftOf(o, e, e.stop) };
  if (!e.merged) return land(o, e, what);
  return landed(o, e, `PR #${e.n} of an earlier run: ${what} taken out, merged since`);
}

/**
 * #2156: under none the older release's queue takes no change to the allow rules, so a rollback sends the ones the last update added
 * out first, in a PR of their own through this release's queue. `code` null: go on to the trial.
 * @param {Allow} o @returns {Promise<Out>}
 */
export async function allowOutFirst(o) {
  if (o.earlier) return takeUp(o, o.earlier);
  const { base, to, git } = o;
  /** @type {Out} */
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
  const again = againOf(o);
  const stop = (/** @type {number} */ code, /** @type {string} */ did, /** @type {string[]} */ left) => ({ code, did: [did], left });
  if (o.check) return { ...out, did: [`${what}: out first, in a PR of their own through your queue, since ${to}'s queue takes no change to them (RT_COPY_UPDATE_RELEASE=none)`] };
  let place;
  try {
    place = trialWorktree({ repo: o.root, version: `${to}-allow`, deployment: o.deployment, run: o.run });
  } catch (error) {
    return stop(error instanceof Refused ? 2 : 1, `${what}: not taken out (${firstOf(error)}); nothing was changed`, [`do what it names, ${again}`]);
  }
  const { worktree: wt, branch } = place;
  const failed = (/** @type {string} */ why, pushed = false) => (drop(o, place, pushed), stop(1, `${what}: ${why}; nothing was changed`, [`fix what it names, ${again}`]));
  if (!allowBack(wt, o.run).files.length) return (drop(o, place, false), out);
  const title = `Rational Trains: the factory's allow rules out, before the rollback to ${to}`;
  for (const args of [['add', '--', CLAUDE_SETTINGS], ['commit', '-q', '-m', title], ['push', '-q', '-u', 'origin', branch]]) {
    const r = git(wt, args);
    if (r.status !== 0) return failed(`git ${args[0]} failed (${firstOf(r.stderr || r.stdout)})`);
  }
  let made;
  try {
    made = valueOf(o.own().openPr({ base: 'main', branch, title, body: `${what}, which v${to}'s queue takes no change to under RT_COPY_UPDATE_RELEASE=none: this release's queue takes exactly their removal, then the rollback's own PR follows (#2156).` }));
  } catch (error) {
    return failed(`${o.words.newPr} ${o.words.noLink(error) === null ? `failed (${firstOf(error)})` : 'printed no PR link'}`, true);
  }
  const [n, url] = [String(made.number), made.url];
  o.opened?.({ worktree: wt, branch }, { pr: n, url });
  return land(o, { worktree: wt, branch, n }, what);
}
