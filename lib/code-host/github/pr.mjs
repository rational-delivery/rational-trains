// @ts-check
// The code-host port on GitHub (#1997): each operation is the `gh` call the release queue makes, argv for argv,
// through the runner the caller injects, so its retries and time limits stay the caller's.
import { github } from '../../../ci/ci-status.mjs';
import { ghOnce } from '../../../train/release-artifact.mjs';
import { attempt } from '../port.mjs';
import { registrationOf } from './workflows.mjs';

/** @typedef {import('../port.mjs').CodeHost} CodeHost */
/** @typedef {import('../port.mjs').Field} Field */
/** @typedef {(cmd: string, args: string[]) => string} Sh */
/** @typedef {import('../../../train/release-artifact.mjs').Gh} Gh */

/** The worktree's remote, as `gh` fills it in. */
const REPO = '{owner}/{repo}';

/** @type {Readonly<Record<Field, readonly [string, string]>>} */
const JSON_OF = Object.freeze({
  head: ['headRefOid', '.headRefOid'],
  state: ['state', '.state'],
  title: ['title', '.title'],
  branch: ['headRefName', '.headRefName'],
  base: ['baseRefName', '.baseRefName'],
  mergeCommit: ['mergeCommit', '.mergeCommit.oid'],
});

/**
 * `sh` runs every pull-request call (the queue's `liveSh`); `gh` the release list, as `train/queue-artifacts.mjs` runs it.
 * @param {{ sh: Sh, gh?: Gh }} o @returns {Readonly<CodeHost>}
 */
export function githubHost({ sh, gh = ghOnce }) {
  const run = (/** @type {string[]} */ args) => sh('gh', args);
  const api = (/** @type {string[]} */ args) => JSON.parse(run(args));
  /** @type {Map<string, import('./workflows.mjs').Workflow[]>} */
  const memo = new Map();
  return Object.freeze({
    field: (pr, name) =>
      attempt('field', () => {
        if (!Object.hasOwn(JSON_OF, name)) throw new Error(`a pull request has no field ${name}`);
        const [json, jq] = JSON_OF[name];
        return run(['pr', 'view', String(pr), '--json', json, '--jq', jq]).trim();
      }),
    view: (pr) =>
      attempt('view', () => {
        const v = JSON.parse(run(['pr', 'view', String(pr), '--json', 'headRefName,headRefOid,title']));
        return { head: String(v?.headRefOid ?? ''), branch: String(v?.headRefName ?? ''), title: String(v?.title ?? '') };
      }),
    openPrs: () =>
      attempt('openPrs', () => JSON.parse(run(['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,title,headRefName'])).map((/** @type {{ number: unknown, title?: unknown, headRefName?: unknown }} */ p) => ({ number: Number(p.number), title: String(p.title ?? ''), branch: String(p.headRefName ?? '') }))),
    files: (pr) => attempt('files', () => run(['api', '--paginate', `repos/${REPO}/pulls/${pr}/files?per_page=100`, '--jq', '.[] | .filename, (.previous_filename // empty)']).split('\n').filter(Boolean)),
    checks: (sha) => attempt('checks', () => github(sha, { gh: api, repo: REPO })),
    registration: (pr, sha) => attempt('registration', () => registrationOf({ api, text: run, pr, sha, repo: REPO, memo })),
    releases: (repo) =>
      attempt('releases', () => {
        const listed = gh(['release', 'list', '--repo', repo, '--json', 'tagName,isDraft', '--limit', '1000']);
        if (listed.status !== 0) throw new Error(`gh release list failed: ${listed.stderr.trim().split('\n')[0]}`);
        return JSON.parse(listed.stdout).map((/** @type {{ tagName: unknown, isDraft?: unknown }} */ r) => ({ tag: String(r.tagName), draft: r.isDraft === true }));
      }),
    setTitle: (pr, title) =>
      attempt('setTitle', () => {
        run(['pr', 'edit', String(pr), '--title', title]);
        return null;
      }),
    merge: (pr, head) =>
      attempt('merge', () => {
        run(['pr', 'merge', String(pr), '--merge', '--match-head-commit', head]);
        return null;
      }),
  });
}
