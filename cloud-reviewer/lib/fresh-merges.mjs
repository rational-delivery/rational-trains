import { execFileSync } from 'node:child_process';

/** @param {NodeJS.ProcessEnv} [env] what git runs in, the process's own by default */
export const gitIn = (env) => (args) => execFileSync('git', args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });

// The report of reportHead still holds when prHead is reached only through merges that each bring in a commit of the
// PR's base (else main) and are git's own merge, tree for tree: then the PR's change is the reviewed one.
export function freshThroughMerges({ reportHead, prHead, base = null, pr = null, git = gitIn(), maxMerges = 5 }) {
  if (!reportHead || !prHead) return false;
  if (reportHead === prHead) return true;
  try {
    const ok = (args) => {
      try {
        git(args);
        return true;
      } catch {
        return false;
      }
    };
    if (!ok(['cat-file', '-e', `${prHead}^{commit}`]) && pr) git(['fetch', '-q', 'origin', `refs/pull/${Number(pr)}/head`]);
    const readable = (b) => ok(['fetch', '-q', 'origin', b]) && ok(['rev-parse', '--verify', '-q', `refs/remotes/origin/${b}`]);
    const bases = base && readable(base) ? [base] : readable('main') ? ['main'] : [];
    if (!bases.length) return false;
    let at = prHead;
    for (let i = 0; i < maxMerges; i += 1) {
      const parents = git(['rev-list', '--parents', '-n', '1', at]).trim().split(/\s+/).slice(1);
      if (parents.length !== 2) return false;
      const [own, brought] = parents;
      if (!bases.some((b) => ok(['merge-base', '--is-ancestor', brought, `refs/remotes/origin/${b}`]))) return false;
      let auto;
      try {
        auto = git(['merge-tree', '--write-tree', own, brought]).split('\n')[0].trim();
      } catch {
        return false;
      }
      if (auto !== git(['rev-parse', `${at}^{tree}`]).trim()) return false;
      if (own === reportHead) return true;
      at = own;
    }
    return false;
  } catch {
    return false;
  }
}
