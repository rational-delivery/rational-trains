import { moveLaid } from '../lib/lay-worktree.mjs';
import { releaseFiles, withOrca, writtenFiles } from './release-files.mjs';

/** The branch at `head` again, with the release that commit pins: the merge may have laid another (#2752). @param {(cmd: string, args: string[]) => string} sh @param {string} head @param {string} root */
function putBack(sh, head, root) {
  const git = (/** @type {string[]} */ args) => {
    try {
      return { status: 0, stdout: sh('git', args), stderr: '' };
    } catch (/** @type {any} */ error) {
      return { status: 1, stdout: '', stderr: String(error?.stderr || error?.message || error) };
    }
  };
  moveLaid(root, head, git, { by: ['reset', '-q', '--keep'] });
}

/** Only this run's own commits are undone, and by `reset --keep`, which refuses rather than overwrite a change made meanwhile (#752). */
export function backToEntry({ sh, run, log, root = process.cwd() }) {
  const entry = run.carHead.slice(0, 12);
  try {
    const head = sh('git', ['rev-parse', 'HEAD']).trim();
    if (head === run.carHead) return;
    if (head !== run.made) {
      log(`!! the branch is at ${head.slice(0, 12)}, which is not the queue's last commit (${run.made ? run.made.slice(0, 12) : 'none'}): left as it is; \`git reset --keep ${entry}\` puts it back at the PR's head`);
      return;
    }
    putBack(sh, run.carHead, root);
    log(`== the branch is back at ${entry}, the PR's head: the queue's own commits are undone, so the identical run can start again`);
  } catch (error) {
    log(`!! the branch could not be put back at ${entry}, the PR's head (${String(error?.message ?? error).split('\n')[0].slice(0, 500)}): it keeps the queue's commits; \`git reset --keep ${entry}\` by hand once the changes in its way are kept elsewhere`);
  }
}

/** A failed push may still have landed (a timeout after the remote took it): unread, it counts as landed, and the branch is left as it is. */
export function pushLanded({ sh, ref, head }) {
  try {
    return sh('git', ['ls-remote', 'origin', ref]).split('\t')[0].trim() === head;
  } catch {
    return true;
  }
}

export function leaveAsFound({ sh, carHead, log, release = releaseFiles(), root = process.cwd() }) {
  try {
    const written = sh('git', ['status', '--porcelain', '--', ...writtenFiles(withOrca(release, () => true))]).split('\n').filter(Boolean).map((l) => l.slice(3));
    if (written.length) sh('git', ['checkout', '-q', 'HEAD', '--', ...written]);
    if (sh('git', ['rev-parse', 'HEAD']).trim() !== carHead) putBack(sh, carHead, root);
    // Named, never removed: a file is not the queue's to delete.
    const left = sh('git', ['status', '--porcelain']).split('\n').filter(Boolean).map((l) => l.slice(3));
    if (left.length) log(`!! dry run: the branch is back at ${carHead.slice(0, 8)}, but ${left.length} file(s) the run left are still here: ${left.slice(0, 5).join(', ')}${left.length > 5 ? ', …' : ''}`);
    else log(`== dry run: the branch is back at ${carHead.slice(0, 8)}, nothing of the run left in it`);
  } catch (error) {
    log(`!! dry run: the branch could not be put back at ${carHead.slice(0, 8)} (${String(error?.message ?? error).split('\n')[0]}): \`git reset --keep ${carHead.slice(0, 12)}\` by hand`);
  }
}
