// @ts-check
// The code-host port on GitHub (#1997, #2908): each operation is the `gh` call its caller makes today, argv for argv,
// through the runner the caller injects, so its retries and time limits stay the caller's.
import { issueOfBranch } from '../../car-issue.mjs';
import { config } from '../../config.mjs';
import { attempt, completed, OPS } from '../port.mjs';
import { readBatch } from './batch.mjs';
import { carPrReads } from './car-pr.mjs';
import { PR_HEAD_FIELDS } from './gh/calls.mjs';
import { ghOnce } from './gh/once.mjs';
import { restPages } from './gh/pages.mjs';
import { releaseOps } from './releases.mjs';
import { changeOf, commitOf, linesOf, orNull, repositoryOps, whole } from './repo.mjs';

/** @typedef {import('../port.mjs').CodeHost} CodeHost */
/** @typedef {import('../port.mjs').Field} Field */
/** @typedef {import('../port.mjs').Pr} Pr */
/** `input` is the command's stdin, `twinOf` its REST form, `trim` false an answer as it came and `as` whose call it is: a runner hands them on to `ghRun`. @typedef {(cmd: string, args: string[], opts?: { input?: string, twinOf?: () => any, trim?: boolean, as?: 'person' }) => string} Sh */
/** @typedef {import('./gh/once.mjs').Gh} Gh */
/** @typedef {import('./repo.mjs').Over} Over */

/** The worktree's remote, as `gh` fills it in. */
const REMOTE = '{owner}/{repo}';
/** A list asked for whole: far past any repository's, so one that fills it is refused. */
const WHOLE = 10_000;
/** GitHub's own ends of a pull request's lists. */
const FILES_MOST = 3000;
const COMMITS_MOST = 250;
const BATCH = 25;

/** @type {Readonly<Record<Field, readonly [string, string]>>} */
const JSON_OF = Object.freeze({
  head: ['headRefOid', '.headRefOid'],
  state: ['state', '.state'],
  title: ['title', '.title'],
  branch: ['headRefName', '.headRefName'],
  base: ['baseRefName', '.baseRefName'],
  mergeCommit: ['mergeCommit', '.mergeCommit.oid'],
});

/** gh's `--json` names, which are GraphQL's too. @type {Readonly<Record<keyof Pr, string>>} */
const PR_JSON = Object.freeze({
  ...{ number: 'number', title: 'title', body: 'body', state: 'state', draft: 'isDraft', url: 'url', mergeCommit: 'mergeCommit' },
  ...{ branch: 'headRefName', head: 'headRefOid', base: 'baseRefName', baseHead: 'baseRefOid' },
  ...{ createdAt: 'createdAt', updatedAt: 'updatedAt', closedAt: 'closedAt', mergedAt: 'mergedAt', files: 'files' },
});

/** What GraphQL selects for a field that is more than its name. @type {Readonly<Record<string, string>>} */
const SELECTED = Object.freeze({ mergeCommit: 'mergeCommit { oid }', files: 'files(first: 100) { totalCount nodes { path additions deletions } }' });

/** @param {readonly (keyof Pr)[]} fields */
function jsonOf(fields) {
  const unknown = fields.find((f) => !Object.hasOwn(PR_JSON, f));
  if (unknown) throw new Error(`a pull request has no field ${unknown}`);
  return fields.map((f) => PR_JSON[f]);
}

/** @template {keyof Pr} F @param {any} raw @param {readonly F[]} fields @returns {Pick<Pr, F>} */
function rowOf(raw, fields) {
  const valueOf = (/** @type {F} */ f) => {
    const value = raw[PR_JSON[f]];
    if (value === undefined) throw new Error(`GitHub's answer has no ${PR_JSON[f]}`);
    if (f === 'files') return (value.nodes ?? value).map((/** @type {any} */ x) => ({ path: x.path, additions: x.additions, deletions: x.deletions }));
    return f === 'mergeCommit' ? (value?.oid ?? null) : value;
  };
  return /** @type {Pick<Pr, F>} */ (Object.fromEntries(fields.map((f) => [f, valueOf(f)])));
}

/** A batch's answer, a number GitHub does not have failing the read with the others on its stdout. @param {() => any} read */
function answeredIn(read) {
  try {
    return read();
  } catch (error) {
    let answer;
    try {
      answer = JSON.parse(String(/** @type {any} */ (error)?.stdout));
    } catch {
      throw error;
    }
    if (!answer?.data?.repository) throw error;
    return answer;
  }
}

/**
 * Many pull requests in one GraphQL query, each answered apart. Over REST a number that is not there and a repository that
 * does not read are the same 404, so the repository is read before any is null.
 * @template {keyof Pr} F @param {Sh} sh @param {string} repo @param {readonly number[]} numbers @param {readonly F[]} fields
 * @returns {import('../port.mjs').Result<Pick<Pr, F> | null>[]}
 */
function batchOf(sh, repo, numbers, fields) {
  const selection = jsonOf(fields).map((f) => SELECTED[f] ?? f).join(' ');
  const [owner, name] = repo.split('/');
  const query = numbers.map((n) => `pr${Number(n)}: pullRequest(number: ${Number(n)}) { ${selection} }`).join(' ');
  const { data, errors = [] } = answeredIn(() => readBatch(query, { gh: (args, _input, opts) => sh('gh', args, opts), repo: { owner, name } }));
  if (errors.some((/** @type {any} */ e) => e.type === 'NOT_FOUND')) sh('gh', ['api', `repos/${repo}`, '--jq', '.full_name']);
  return numbers.map((n) =>
    attempt('prsOf', () => {
      const node = data.repository[`pr${Number(n)}`];
      if (node) return rowOf(node, fields);
      const why = errors.find((/** @type {any} */ e) => e.path?.[1] === `pr${Number(n)}`);
      if (why?.type === 'NOT_FOUND') return null;
      throw new Error(why?.message ?? `pull request #${n} was not read`);
    }),
  );
}

/** What GitHub says of a comment's author: a collaborator may only read, and an organisation's member have no right here at all, so neither is told. @type {Readonly<Record<string, import('../port.mjs').Standing | null>>} */
const STANDING = Object.freeze({ OWNER: 'owner', COLLABORATOR: null, MEMBER: null });
const COMMENT_JQ = '.[] | {id, author: .user.login, association: .author_association, body, url: .html_url, createdAt: .created_at, updatedAt: .updated_at, minimized}';

/** Hiding a comment moves its time too, so one that is hidden may not have been edited. @param {any} c @returns {import('../port.mjs').Comment} */
const commentOf = (c) => ({
  id: String(c.id),
  author: c.author === 'ghost' ? null : c.author,
  standing: Object.hasOwn(STANDING, c.association) ? STANDING[c.association] : 'none',
  body: c.body ?? '',
  url: String(c.url),
  createdAt: String(c.createdAt),
  edited: c.minimized ? null : c.updatedAt !== c.createdAt,
});

/** `gh pr list` finds a branch by its name in every fork too. @param {{ isCrossRepository?: boolean }} raw */
const isOwn = (raw) => !raw.isCrossRepository;

/** @param {Over} o @param {Sh} sh @param {string | undefined} repo @returns {Pick<CodeHost, 'pr' | 'prs' | 'prsOf' | 'carOf' | 'changes' | 'commits' | 'comments'>} */
const prReads = (o, sh, repo) => {
  const { run, on } = o;
  const at = `repos/${o.name}`;
  return {
    pr: (n, fields) => attempt('pr', () => orNull(o, () => rowOf(JSON.parse(run(['pr', 'view', String(n), ...on, '--json', jsonOf(fields).join(',')])), fields))),
    prs: ({ state, branch, base, limit, own }, fields) =>
      attempt('prs', () => {
        const by = [...(branch ? ['--head', branch] : []), ...(base ? ['--base', base] : [])];
        const cut = own ? undefined : limit;
        const rows = JSON.parse(run(['pr', 'list', ...on, ...by, '--state', state, '--limit', String(cut ?? WHOLE), '--json', [...jsonOf(fields), ...(own ? ['isCrossRepository'] : [])].join(',')]));
        const read = cut === undefined ? whole(rows, WHOLE, 'pull requests') : rows;
        return (own ? read.filter(isOwn).slice(0, limit) : read).map((/** @type {any} */ r) => rowOf(r, fields));
      }),
    prsOf: (numbers, fields) => attempt('prsOf', () => Array.from({ length: Math.ceil(numbers.length / BATCH) }, (_, i) => batchOf(sh, repo ?? config().repo, numbers.slice(i * BATCH, (i + 1) * BATCH), fields)).flat()),
    carOf: (n) =>
      attempt('carOf', () => {
        const named = issueOfBranch(run(['pr', 'view', String(n), ...on, '--json', 'headRefName', '--jq', '.headRefName']).trim());
        if (named) return named;
        const { closingIssuesReferences: closes } = JSON.parse(run(['pr', 'view', String(n), ...on, '--json', 'headRefName,closingIssuesReferences']));
        if (!Array.isArray(closes)) throw new Error(`the issues #${n} closes were not read`);
        return closes[0]?.number ?? null;
      }),
    changes: (n) => attempt('changes', () => whole(restPages(run, `${at}/pulls/${n}/files?per_page=100`).flat(), FILES_MOST, `files of #${n}`).map(changeOf)),
    commits: (n) => attempt('commits', () => whole(restPages(run, `${at}/pulls/${n}/commits?per_page=100`).flat(), COMMITS_MOST, `commits of #${n}`).map(commitOf)),
    comments: (n) => attempt('comments', () => linesOf(run(['api', '--paginate', `${at}/issues/${n}/comments?per_page=100`, '--jq', COMMENT_JQ])).map((line) => commentOf(JSON.parse(line)))),
  };
};

/** The address a command printed last, and the number or id at its end. @param {string} text @param {RegExp} at @param {string} what */
function printedBy(text, at, what) {
  const url = linesOf(text).at(-1) ?? '';
  const id = at.exec(url)?.[1];
  if (!id) throw new Error(`${what} printed no link: ${url.slice(0, 160)}`);
  return { id, url };
}

/** @param {Over} o @returns {Pick<CodeHost, 'setTitle' | 'setBase' | 'endDraft' | 'merge' | 'openPr' | 'comment' | 'editComment'>} */
const prWrites = ({ run, name, on }) => {
  const done = (/** @type {string[]} */ args) => {
    run(args);
    return null;
  };
  return {
    setTitle: (pr, title) => attempt('setTitle', () => done(['pr', 'edit', String(pr), ...on, '--title', title])),
    setBase: (pr, base) => attempt('setBase', () => done(['pr', 'edit', String(pr), ...on, '--base', base])),
    endDraft: (pr) => attempt('endDraft', () => done(['pr', 'ready', String(pr), ...on])),
    merge: (pr, head) => attempt('merge', () => done(['pr', 'merge', String(pr), ...on, '--merge', '--match-head-commit', head])),
    openPr: ({ title, body, branch, base, draft }) =>
      attempt('openPr', () => {
        const { id, url } = printedBy(run(['pr', 'create', ...on, '--base', base, '--head', branch, '--title', title, '--body', body, ...(draft ? ['--draft'] : [])]), /\/pull\/(\d+)$/, 'gh pr create');
        return { number: Number(id), url };
      }),
    comment: (pr, body) => attempt('comment', () => printedBy(run(['pr', 'comment', String(pr), ...on, '--body-file', '-'], { input: body }), /#issuecomment-(\d+)$/, 'gh pr comment')),
    editComment: (id, body) => attempt('editComment', () => done(['api', '-X', 'PATCH', `repos/${name}/issues/comments/${id}`, '-f', `body=${body}`])),
  };
};

/** @param {Over} o @returns {Pick<CodeHost, 'field' | 'view' | 'openPrs' | 'files'>} */
const queueReads = ({ run, name, on }) => ({
  field: (pr, field) =>
    attempt('field', () => {
      if (!Object.hasOwn(JSON_OF, field)) throw new Error(`a pull request has no field ${field}`);
      const [json, jq] = JSON_OF[field];
      return run(['pr', 'view', String(pr), ...on, '--json', json, '--jq', jq]).trim();
    }),
  view: (pr) =>
    attempt('view', () => {
      const v = JSON.parse(run(['pr', 'view', String(pr), ...on, '--json', PR_HEAD_FIELDS]));
      return { head: String(v?.headRefOid ?? ''), branch: String(v?.headRefName ?? ''), title: String(v?.title ?? '') };
    }),
  openPrs: () =>
    attempt('openPrs', () => JSON.parse(run(['pr', 'list', ...on, '--state', 'open', '--limit', '200', '--json', 'number,title,headRefName,isCrossRepository'])).filter(isOwn).map((/** @type {any} */ p) => ({ number: Number(p.number), title: String(p.title ?? ''), branch: String(p.headRefName ?? '') }))),
  files: (pr) => attempt('files', () => run(['api', '--paginate', `repos/${name}/pulls/${pr}/files?per_page=100`, '--jq', '.[] | .filename, (.previous_filename // empty)']).split('\n').filter(Boolean)),
});

/**
 * `sh` runs every call but a release's (the queue's `liveSh`); `gh` those, as `train/release-artifact.mjs` runs them. `repo`,
 * owner/name, is the repository asked; unset, the worktree's own remote. `limitDir`: the state folder the limits are kept in.
 * @param {{ sh: Sh, gh?: Gh, repo?: string, limitDir?: string | null }} o @returns {Readonly<CodeHost>}
 */
export function githubHost({ sh, gh = ghOnce, repo, limitDir }) {
  /** @type {Over} */
  const over = { run: (args, opts) => (opts ? sh('gh', args, opts) : sh('gh', args)), gh, name: repo ?? REMOTE, on: repo ? ['--repo', repo] : [] };
  return completed(OPS, { ...queueReads(over), ...prReads(over, sh, repo), ...carPrReads(over, repo), ...prWrites(over), ...repositoryOps(over, limitDir), ...releaseOps(over) });
}
