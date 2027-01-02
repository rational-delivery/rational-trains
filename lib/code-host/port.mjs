// @ts-check
// The three ports (#1582, #2905): the code host, its CI and the issue tracker, each only the operations the system uses, in
// the system's own words. docs/designs/code-host/ checks each against four hosts. Synchronous, as the queue's own runner is (#1997).

/**
 * How an adapter reaches its host (#2289), RT_CODE_HOST_TRANSPORT: `rest` REST alone; `graphql-then-rest` GraphQL, then REST
 * where GraphQL refused or did not answer, a write only where it was refused; `graphql` no fallback. Every adapter has REST
 * and names its own default: GitHub's is the system's default, and one with no GraphQL (Forgejo) says `rest`.
 * @typedef {'graphql-then-rest' | 'rest' | 'graphql'} Transport
 */

/**
 * A repository, with the host it is on: `host` as its web addresses name it (`github.com`, an instance's own name and port).
 * The product's repository and the system's may be on two hosts, so a call goes where its reference says, never where a text
 * beside it points. A port is one repository's: the chooser gives it for a reference, and only `releases` names another.
 * @typedef {{ host: string, owner: string, name: string }} RepoRef
 */
/** Whatever the host names a comment, a revision or an account by: given back as it came, never read. @typedef {string} Id */

/**
 * @template T
 * @typedef {{ ok: true, value: T }} Done
 */
/**
 * `reason` is `unsupported` where the host has no such operation (`unsupported()` below), which is never an empty answer.
 * `timedOut`: the runner stopped the call at its limit. `indeterminate`: a write whose answer does not settle whether it
 * landed, so the caller reads the state before it says nothing changed. `cause`: what the runner threw, kept whole.
 * @typedef {{ ok: false, op: Op | CiOp | TrackerOp, reason: string, timedOut: boolean, indeterminate: boolean, cause: unknown }} Refusal
 */
/**
 * @template T
 * @typedef {Done<T> | Refusal} Result
 */

// The code host.

/** @typedef {'head' | 'state' | 'title' | 'branch' | 'base' | 'mergeCommit'} Field */
/** @typedef {{ head: string, branch: string, title: string }} HeadView */
/** @typedef {{ number: number, title: string, branch: string }} OpenPr */
/**
 * A pull request: `head` and `baseHead` the commits its two branches stand at, `mergeCommit` only once merged.
 * @typedef {{ number: number, title: string, body: string, state: 'OPEN' | 'CLOSED' | 'MERGED', draft: boolean, branch: string, head: string, base: string, baseHead: string, mergeCommit: string | null, url: string, createdAt: string, updatedAt: string, closedAt: string | null, mergedAt: string | null, files: PrFile[] }} Pr
 */
/** Of a pull request's first hundred files, by path, as its own view lists them; `changes` is the whole. @typedef {{ path: string, additions: number, deletions: number }} PrFile */
/** An issue with the train it is a car of, null for none. @typedef {{ number: number, url: string, createdAt: string, body: string, train: { number: number, body: string } | null }} CarIssue */
/**
 * The issues a pull request closes: `issues` null where the host keeps such links and did not give them, and `named` then
 * those its body names by a closing word, which nothing confirms.
 * @template T
 * @typedef {{ issues: T[] | null, named: number[] }} Closes
 */
/** What a car's rows are made from, in one read: `commits` its first hundred. @typedef {Pick<Pr, 'number' | 'title' | 'state' | 'url' | 'createdAt' | 'mergedAt' | 'branch' | 'head' | 'base' | 'mergeCommit'> & { closes: Closes<CarIssue>, commits: { sha: string, committedAt: string }[] }} CarPr */
/** @typedef {Pick<Pr, 'number' | 'title' | 'branch' | 'createdAt'> & { closes: Closes<{ number: number, train: number | null }> }} MergedCarPr */
/** Every path of a merged pull request; `files` empty where it is not merged. @typedef {{ number: number, merged: boolean, mergedAt: string | null, base: string, files: Pick<Change, 'path' | 'change'>[] }} PrPaths */
/** What is left of the calls the host allows, until `reset`, in epoch seconds. @typedef {{ remaining: number, reset: number }} Budget */
/** @typedef {{ state: 'open' | 'merged' | 'all', branch?: string, base?: string, limit?: number, own?: boolean }} PrFilter `branch` in any repository, a fork's included; `own`: of the repository's own branches alone, so a fork's of one name is never taken for it */
/** @typedef {{ title: string, body: string, branch: string, base: string, draft?: boolean }} NewPr */
/** @typedef {{ number: number, url: string }} PrRef */
/** One file of a change; `patch` null where the host gives none (a binary file, one too large). @typedef {{ path: string, previous: string | null, change: 'added' | 'modified' | 'removed' | 'renamed', additions: number, deletions: number, patch: string | null }} Change */
/** `login` null where the host knows no account behind the name. @typedef {{ name: string, email: string, login: string | null }} Author */
/** `authors` its author, then its co-authors. @typedef {{ sha: string, parents: string[], message: string, authoredAt: string, committedAt: string, authors: Author[] }} Commit */
/** A push the host itself recorded, whoever pushed (#2157). @typedef {{ id: Id, at: string, after: string, kind: 'push' | 'force_push' | 'branch_creation' }} Push */
/** @typedef {{ owner: string, name: string, url: string, visibility: 'private' | 'internal' | 'public', ownedBy: 'person' | 'organization' }} Repository */
/**
 * Who the calls run as; `email` the address its commits carry. `formerly` is there where the factory has an account of its own
 * (#2962): the logins it may have written by before, in lower case.
 * @typedef {{ id: Id, login: string, email: string, formerly?: string[] }} Account
 */
/** @typedef {{ tag: string, draft: boolean }} Release */
/** `immutable`: its files can no longer change; false where the host has no such promise. @typedef {Release & { url: string, publishedAt: string | null, immutable: boolean, assets: string[] }} ReleaseView */
/** `latest` false leaves the mark where it is; `files` paths on this machine. @typedef {{ tag: string, title: string, notes: string, latest: boolean, files: string[] }} NewRelease */
/** @typedef {{ context: string, state: 'success' | 'failure' | 'pending', description: string }} CommitStatus */
/** A limit the host holds this machine's calls to, in words (#2288). @typedef {{ id: string, what: string, since: string }} HostLimit */

/**
 * `fields` names what is read, so a host is asked for no more. A list is whole or refused, never a shorter one: only
 * `limit` cuts it, the newest first. A batch answers each number apart, in the order asked.
 * @typedef {object} CodeHost
 * @property {(pr: number, name: Field) => Result<string>} field one field of a pull request, its text trimmed
 * @property {(pr: number) => Result<HeadView>} view the head commit, head branch and title in one read
 * @property {() => Result<OpenPr[]>} openPrs of the repository's own branches, never a fork's
 * @property {(pr: number) => Result<string[]>} files every path the pull request changes, a rename's old path too
 * @property {(repo: string) => Result<Release[]>} releases of the repository named, `owner/name` on this host
 * @property {<F extends keyof Pr>(pr: number, fields: readonly F[]) => Result<Pick<Pr, F> | null>} pr null: no pull request of that number
 * @property {<F extends keyof Pr>(filter: PrFilter, fields: readonly F[]) => Result<Pick<Pr, F>[]>} prs
 * @property {<F extends keyof Pr>(prs: readonly number[], fields: readonly F[]) => Result<Result<Pick<Pr, F> | null>[]>} prsOf
 * @property {(pr: number) => Result<number | null>} carOf the car a pull request ships: its branch's name first, then the issues it closes; null where its host keeps no such links, a refusal where it keeps them and did not give them
 * @property {(pr: number) => Result<CarPr | null>} carPr a pull request with its commits and what it closes; null: none of that number
 * @property {(base: string) => Result<MergedCarPr[]>} carPrs those merged into a branch
 * @property {(prs: readonly number[]) => Result<PrPaths[]>} pathsOf refused whole where one of them, or one of its files, was not read
 * @property {(words: string, limit: number) => Result<number[]>} prsSaying those with the words in a comment, the lowest first
 * @property {(pr: number) => Result<Change[]>} changes
 * @property {(pr: number) => Result<Commit[]>} commits oldest first; optional: a host may not name a co-author's account
 * @property {(pr: number) => Result<Comment[]>} comments oldest first; not the tracker's, whose issues may be on another host
 * @property {() => Result<Repository>} repository
 * @property {() => Result<string[]>} collaborators the logins the host lists as collaborators, some of whom may only read: never proof of the right to write
 * @property {() => Result<Account>} account
 * @property {(ref: string) => Result<Commit | null>} commit what a SHA or a full ref (`refs/tags/v1.2.3`) names; null: nothing
 * @property {(sha: string) => Result<Change[]>} commitChanges
 * @property {(base: string, head: string) => Result<number | null>} ahead the commits of `head` that `base` lacks; null: a branch is not there
 * @property {(path: string, ref: string) => Result<string | null>} fileAt null: no such file at that commit
 * @property {(path: string, ref: string) => Result<string[] | null>} namesAt a folder's entries; null: no such folder
 * @property {(branch: string) => Result<Push[]>} pushes optional
 * @property {(sha: string) => Result<CommitStatus[]>} statuses the newest of each context
 * @property {(prefix: string) => Result<string[]>} tags
 * @property {(tag: string) => Result<ReleaseView | null>} release null: the tag has no release
 * @property {(tag: string, to: string, files?: readonly string[]) => Result<null>} download a release's files into the folder `to`, every one unless named
 * @property {() => Result<boolean>} starred by this account; optional
 * @property {() => Result<HostLimit[]>} limits those that stand now
 * @property {() => Result<Budget | null>} budget null: the host names none
 * @property {(pr: number, title: string) => Result<null>} setTitle
 * @property {(pr: number, base: string) => Result<null>} setBase
 * @property {(pr: number) => Result<null>} endDraft optional
 * @property {(pr: number, head: string) => Result<null>} merge a merge commit, only while the head is exactly `head`; `ok` says it merged, read back where the host's own answer is empty
 * @property {(pr: NewPr) => Result<PrRef>} openPr
 * @property {(pr: number, body: string) => Result<CommentRef>} comment
 * @property {(comment: Id, body: string) => Result<null>} editComment
 * @property {(sha: string, status: CommitStatus) => Result<null>} setStatus
 * @property {(release: NewRelease) => Result<{ url: string }>} createRelease published, on a tag already there
 * @property {(tag: string, change: { draft?: false, latest?: true }) => Result<null>} editRelease
 * @property {() => Result<null>} star optional
 */

// Its CI.

/** `not run`: cancelled, or never started. An adapter gives its host's words through `seenAs`. @typedef {'passed' | 'failed' | 'pending' | 'not run'} Seen */
/**
 * A check is named by its producer's `workflow` and its own job's `name`; `run`, `attempt` and `job` tell its executions apart
 * where the host has them, else `at`, when the host was given it, does (`current`, #1823). `conclusion` is the host's own word,
 * but `skipped` and `neutral` are the port's, for a job that had nothing to do. `noRunner`, on a queued job, why the host proved
 * no online runner can take it (#2155); `refused`, the needs its job's preflight refused on this commit, run and attempt, which
 * make it not run, never red (#2169).
 * @typedef {{ name: string, sha: string, state: Seen, conclusion: string, url: string, at?: string, completedAt?: string | null, workflow?: string, run?: number, attempt?: number | null, job?: number, noRunner?: string, refused?: string[] }} HostCheck
 */
/** @typedef {{ name: string, online: boolean, labels: string[] }} Runner */
/**
 * What registers checks: a run, or, on a host with commit statuses alone, one `job` of a workflow, its check's `name`.
 * `workflow` its checks' `workflow`, `run` its checks' `run`, `attempt` its latest attempt and `conclusion` that attempt's once
 * `done` (`''` before): a host that gives neither has its runs judged by their checks alone (#2359), and two with no `run` are
 * told apart by their workflow and job, never taken for one.
 * @typedef {{ name: string, workflow?: string, job?: string, run?: number, attempt?: number, done: boolean, conclusion?: string }} Producer
 */
/**
 * A producer the commit's workflow files name, its `key` the one it registers under: `applies` whether the host starts it for
 * the pull request, a string where that cannot be told, and why.
 * @typedef {{ key: string, name: string, applies: boolean | string }} Due
 */
/**
 * Whether every producer of checks that applies to a pull request's commit has registered there (#2155): `none` no
 * producer applies, `complete` each has, `incomplete` one has not yet, `unknown` the host cannot tell; an empty list of
 * checks alone is never `none`.
 * @typedef {{ state: 'none' | 'complete' | 'incomplete' | 'unknown', producers: Producer[], reason: string }} Registration
 */
/** @typedef {{ level: 'failure' | 'warning' | 'notice', title: string, message: string }} Annotation */
/** @typedef {'permissions' | 'job' | 'step' | 'check'} RiskKind */
/** What a change to the CI's own files risks, in words no host owns (#2193). @typedef {{ kind: RiskKind, path: string, detail: string }} Risk */
/**
 * What an app beside the host's own CI says of a commit, a deployment above all: `conclusion` the host's own word, null until
 * it is `done`, and `url` the app's own page.
 * @typedef {{ id: string, app: string, name: string, done: boolean, conclusion: string | null, url: string | null, startedAt: string | null, completedAt: string | null }} AppRun
 */
/** `null`: the file is not on that side. @typedef {{ path: string, before: string | null, after: string | null }} CiChange */
/** A host's judgement of its own files: `owns` those it can judge. @typedef {{ host: string, owns: (file: string) => boolean, risks: (change: CiChange) => Risk[] }} CiPolicy */
/**
 * @typedef {object} Ci
 * @property {(sha: string) => Result<HostCheck[]>} checks every run of each, not the newest alone; a job its needs preflight refused on this commit, run and attempt reads `not run`, with `refused` (#2169)
 * @property {(sha: string) => Result<AppRun[]>} appRuns the first hundred of a commit, earlier runs of a name too
 * @property {(pr: number, sha: string) => Result<Registration>} registration
 * @property {(check: HostCheck) => Result<Annotation[]>} annotations what a check's job said of itself; optional
 * @property {() => Result<string[]>} workflowFolders where its workflow files are, in order: the host reads the first that is there; the file itself on a host that has only one
 * @property {() => Result<CiPolicy>} policy optional: a change to those files that nobody can judge holds
 */

// The issue tracker.

/** @typedef {{ number: number, url: string }} IssueRef */
/**
 * What a new issue is: `labels` and `milestone` by name, their ids the adapter's; `kind`, `priority` and `side` in no
 * tracker's own words, for one a tool files by itself (#2608).
 * @typedef {{ title: string, body: string, kind?: 'bug', priority?: 'P1', side?: 'product', labels?: string[], milestone?: string | null }} NewIssue
 */
/**
 * `updatedAt` is the last activity, never "the body was edited": on some hosts another issue's mention moves it.
 * `bodyRevision` is the body's own token, read with it and compared for equality alone: it moves with every edit of the
 * body, names no author and approves nothing. null: not to be had, and a check of freshness holds on it.
 * @typedef {{ number: number, title: string, body: string, bodyRevision: string | null, state: 'OPEN' | 'CLOSED', url: string, labels: string[], milestone: string | null, author: string | null, createdAt: string, updatedAt: string, closedAt: string | null }} Issue
 */
/** `title`: words the title holds, upper and lower case being one; `text`: words the title or the body holds as written. @typedef {{ state: 'open' | 'closed' | 'all', labels?: string[], author?: string, title?: string, text?: string, limit?: number }} IssueFilter */
/** @typedef {{ title?: string, body?: string, addLabels?: string[], removeLabels?: string[], milestone?: string }} IssueChange */
/** Whose word a comment is, as the host has it: the repository's owner, one who may write to it, or neither. @typedef {'owner' | 'writer' | 'none'} Standing */
/** `standing` null: the host cannot say, and nobody is trusted on that. `edited` null: as unknown. @typedef {{ id: Id, author: string | null, standing: Standing | null, body: string, url: string, createdAt: string, edited: boolean | null }} Comment */
/** @typedef {{ id: Id, url: string }} CommentRef */
/** @typedef {{ name: string, color: string, description: string }} Label */
/** @typedef {{ title: string, dueOn: string | null }} Milestone */
/** An open critical or high advisory on a dependency. `fixed` null: no patched version. @typedef {{ package: string, severity: string, id: string, url: string | null, range: string | null, fixed: string | null }} Advisory */
/** A comment as its host has it. `repoOwner`: the host says the repository is its author's. @typedef {{ author: string, repoOwner: boolean, text: string }} Approval */
/** A body as one edit left it: `at` the edit, `writtenAt` its last rewrite (#2303), `body` null where the host does not give it. @typedef {{ id: Id, at: string, writtenAt: string, author: string | null, body: string | null }} Revision */
/** A page of a body's edits, the newest first, with the issue as it stands and was opened; no edits: never edited, which a tracker that keeps none may not answer (#2910); `next` asks the page after, null at the end. @typedef {{ createdAt: string, author: string | null, body: string, revisions: Revision[], next: Id | null }} History */
/** @typedef {{ number: number, title: string, body: string, url: string, updatedAt: string }} Discussion */
/** @typedef {{ title: string, body: string, category: string }} NewDiscussion */
/** The project board, whose fields no other of the four hosts gives by an API: its shape is GitHub's module. @typedef {Partial<typeof import('./github/board.mjs')>} Board */

/**
 * `fields`, lists and batches as CodeHost's. A train and its cars are named by their relation, whatever the host keeps it
 * as; `unsupported` for the go's evidence holds the go.
 * @typedef {object} IssueTracker
 * @property {(marker: string) => Result<IssueRef | null>} openIssueWith the open issue whose body holds the marker, null for none
 * @property {<F extends keyof Issue>(issue: number, fields: readonly F[]) => Result<Pick<Issue, F> | null>} issue null: no issue of that number, a pull request's included
 * @property {<F extends keyof Issue>(filter: IssueFilter, fields: readonly F[]) => Result<Pick<Issue, F>[]>} issues
 * @property {<F extends keyof Issue>(issues: readonly number[], fields: readonly F[]) => Result<Result<Pick<Issue, F> | null>[]>} issuesOf
 * @property {<F extends keyof Issue>(train: number, fields: readonly F[]) => Result<Pick<Issue, F>[]>} carsOf in the order they were linked
 * @property {<F extends keyof Issue, C extends keyof Issue>(train: number, fields: readonly F[], carFields: readonly C[]) => Result<{ issue: Pick<Issue, F>, cars: Pick<Issue, C>[] }>} withCars a train and its cars in one read, so of one moment
 * @property {(car: number) => Result<number | null>} trainOf null: of no train
 * @property {(issue: number) => Result<CarIssue | null>} carIssue null: no issue of that number
 * @property {(issue: number) => Result<Comment[]>} comments oldest first
 * @property {(ref: string) => Result<Approval | null>} approval the comment a reference names, null where the repository has none there; a reference the host's comments never have is refused
 * @property {(issue: number, page?: { first?: number, after?: Id | null }) => Result<History>} revisions the go's evidence (#1592): the account that made each edit, never the person; optional, with `bodiesAt`: a tracker has both or neither (#2910)
 * @property {(issues: readonly number[], at: string) => Result<Result<string | null>[]>} bodiesAt each body as it stood at a moment; null: not opened yet; of no issue an empty list, and nothing is sent, so a caller learns that a history is kept; optional, with `revisions`
 * @property {() => Result<Label[]>} labels
 * @property {() => Result<Milestone[]>} milestones the open ones, the first due first
 * @property {() => Result<Account>} account
 * @property {(name: string) => Result<string | null>} identity a written login as this host compares it; null: no login here
 * @property {(discussion: number) => Result<Discussion | null>} discussion optional, as the five after it
 * @property {(discussion: number) => Result<Comment[]>} discussionComments
 * @property {() => Result<string[]>} discussionCategories
 * @property {(discussion: NewDiscussion) => Result<IssueRef>} createDiscussion
 * @property {(discussion: number, body: string) => Result<null>} editDiscussion
 * @property {(discussion: number, body: string) => Result<CommentRef>} commentDiscussion
 * @property {(issue: NewIssue) => Result<IssueRef>} createIssue
 * @property {(issue: number, change: IssueChange) => Result<null>} editIssue
 * @property {(issue: number, reason: 'completed' | 'not planned', comment?: string) => Result<null>} closeIssue
 * @property {(issue: number) => Result<null>} pinIssue optional
 * @property {(issue: number, body: string) => Result<CommentRef>} comment
 * @property {(comment: Id, body: string) => Result<null>} editComment
 * @property {(comment: Id) => Result<null>} deleteComment
 * @property {(label: Label) => Result<null>} createLabel
 * @property {(train: number, car: number) => Result<null>} link the car is that train's from now on, whichever it was
 * @property {Board | null} board null: the deployment has none
 * @property {() => Promise<Result<Advisory[]>>} [advisories] an enrichment: a tracker that has none leaves it out, and one whose issues more people read than its advisories refuses
 */
/** @typedef {Pick<IssueTracker, 'approval'>} Approvals */

export const FIELDS = Object.freeze(/** @type {Field[]} */ (['head', 'state', 'title', 'branch', 'base', 'mergeCommit']));
export const WRITES = Object.freeze(/** @type {const} */ (['setTitle', 'merge', 'setBase', 'endDraft', 'openPr', 'comment', 'editComment', 'setStatus', 'createRelease', 'editRelease', 'star']));
export const CI_OPS = Object.freeze(/** @type {const} */ (['checks', 'appRuns', 'registration', 'annotations', 'workflowFolders', 'policy']));
const READS = /** @type {const} */ (['field', 'view', 'openPrs', 'files', 'releases', 'pr', 'prs', 'prsOf', 'carOf', 'carPr', 'carPrs', 'pathsOf', 'prsSaying', 'changes', 'commits', 'comments', 'repository', 'collaborators', 'account', 'commit', 'commitChanges', 'ahead', 'fileAt', 'namesAt', 'pushes', 'statuses', 'tags', 'release', 'download', 'starred', 'limits', 'budget']);
export const OPS = Object.freeze([...READS, ...WRITES]);
const TRACKER_WRITES = Object.freeze(/** @type {const} */ (['createIssue', 'editIssue', 'closeIssue', 'pinIssue', 'comment', 'editComment', 'deleteComment', 'createLabel', 'link', 'createDiscussion', 'editDiscussion', 'commentDiscussion']));
const TRACKER_READS = /** @type {const} */ (['openIssueWith', 'issue', 'issues', 'issuesOf', 'carsOf', 'withCars', 'trainOf', 'carIssue', 'comments', 'approval', 'revisions', 'bodiesAt', 'labels', 'milestones', 'account', 'identity', 'discussion', 'discussionComments', 'discussionCategories']);
/** Every operation a tracker answers; `advisories` is not one, since a tracker with none leaves it out. */
export const TRACKER_OPS = Object.freeze([...TRACKER_READS, ...TRACKER_WRITES]);

/** @typedef {(typeof OPS)[number]} Op */
/** @typedef {(typeof CI_OPS)[number]} CiOp */
/** @typedef {(typeof TRACKER_OPS)[number] | 'advisories'} TrackerOp */

/** @type {readonly Refusal['op'][]} */
const UNSETTLED = Object.freeze([...WRITES, ...TRACKER_WRITES]);

/** @param {Refusal['op']} op @param {unknown} error @returns {Refusal} */
function refused(op, error) {
  const e = /** @type {{ message?: unknown, timedOut?: unknown } | null | undefined} */ (error);
  return { ok: false, op, reason: String(e?.message ?? error), timedOut: e?.timedOut === true, indeterminate: UNSETTLED.includes(op), cause: error };
}

/**
 * @template T
 * @param {Refusal['op']} op @param {() => T} fn @returns {Result<T>}
 */
export function attempt(op, fn) {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return refused(op, error);
  }
}

/** The answer of a host that has no such operation: nothing was asked, so a write is settled. @param {Refusal['op']} op @returns {Refusal} */
export const unsupported = (op) => ({ ok: false, op, reason: 'unsupported', timedOut: false, indeterminate: false, cause: new Error(`this host has no operation ${op}`) });

/**
 * An adapter's port with every operation there: one it does not give answers `unsupported`.
 * @template T
 * @param {readonly Refusal['op'][]} ops @param {Partial<NoInfer<T>>} has @returns {T}
 */
export const completed = (ops, has) => /** @type {T} */ (Object.freeze({ ...Object.fromEntries(ops.map((op) => [op, () => unsupported(op)])), ...has }));

/** A host's word for a check, by its adapter's table: one the table lacks never passes, and nothing waits for it. @param {Readonly<Record<string, Seen>>} words @param {string} word @returns {Seen} */
export const seenAs = (words, word) => (Object.hasOwn(words, word) ? words[word] : 'failed');

/**
 * Above 0 where `a` came after `b`: by its run, then its attempt, a check run of no workflow by itself, since a re-requested
 * one is a new check run; with no run, by the time each was given, where both have one.
 * @param {HostCheck} a @param {HostCheck} b
 */
function later(a, b) {
  const executed = (a.run ?? 0) - (b.run ?? 0) || (a.attempt ?? a.job ?? 0) - (b.attempt ?? b.job ?? 0);
  return executed || (a.run === undefined && b.run === undefined && Date.parse(a.at ?? '') - Date.parse(b.at ?? '')) || 0;
}

/**
 * The executions that stand: a newer run of a workflow, or a later attempt of that run, supersedes the earlier executions
 * of a name, and those nothing orders each stand, as same-named jobs of one attempt (matrix entries) do (#1823).
 * @param {HostCheck[]} found @returns {HostCheck[]}
 */
export function current(found) {
  const keyOf = (/** @type {HostCheck} */ c) => `${c.workflow ?? ''}\u0000${c.name}`;
  /** @type {Map<string, HostCheck[]>} */
  const named = new Map();
  for (const c of found) named.set(keyOf(c), [...(named.get(keyOf(c)) ?? []), c]);
  return found.filter((c) => !named.get(keyOf(c))?.some((other) => later(other, c) > 0));
}

/**
 * Whether a check is a producer's: by the run where both name one, else by the workflow, and by the job where the producer
 * is one. That neither names a run makes no match (#2909).
 * @param {HostCheck} c @param {Producer} p
 */
export function isOf(c, p) {
  if (c.run !== undefined && p.run !== undefined) return c.run === p.run;
  return p.workflow !== undefined && c.workflow === p.workflow && (p.job === undefined || c.name === p.job);
}

/**
 * Why no runner can take a queued job, or null where one may: only the whole of the runners it could take proves it, so
 * `inventory` is null where that whole is not known (#2155). A job its host runs on machines of its own is never asked.
 * @param {string[]} labels @param {Runner[] | null} inventory @returns {string | null}
 */
export function noRunnerOf(labels, inventory) {
  if (!inventory) return null;
  const carries = (/** @type {Runner} */ r) => labels.every((l) => r.labels.some((x) => x.toLowerCase() === l.toLowerCase()));
  if (inventory.some((r) => r.online && carries(r))) return null;
  const listed = inventory.map((r) => `${r.name} ${r.online ? 'online' : 'offline'} (${r.labels.join(', ')})`).join('; ');
  return `queued, and no online runner carries ${labels.join(', ')}; the runners: ${listed || 'none'}`;
}

/**
 * What has registered (`here`) against what the commit's workflow files name (`due`, null where the host cannot list them):
 * what cannot be known is `unknown`, never `none` (#2909). `host` is the host's name in the reason.
 * @param {string} host @param {Due[] | null} due @param {(Producer & { key: string })[]} here @returns {Registration}
 */
export function registered(host, due, here) {
  const producers = here.map(({ key: _, ...p }) => p);
  if (!due) return { state: 'unknown', producers, reason: `${host} does not say which workflows apply` };
  const keys = new Set(here.map((p) => p.key));
  const late = due.filter((d) => !keys.has(d.key));
  const missing = late.filter((d) => d.applies === true).map((d) => d.name);
  const unsure = late.filter((d) => typeof d.applies === 'string').map((d) => `${d.name} (${d.applies})`);
  if (missing.length) return { state: 'incomplete', producers, reason: `not registered yet: ${missing.join(', ')}` };
  if (unsure.length) return { state: 'unknown', producers, reason: `it cannot be told whether ${host} starts ${unsure.join('; ')}` };
  return { state: producers.length ? 'complete' : 'none', producers, reason: '' };
}

/** @type {Readonly<Record<RiskKind, string>>} */
const RISKS = Object.freeze({ permissions: 'widens its permissions', job: 'removes a job', step: 'removes a step', check: 'weakens a check' });

/**
 * The risks of the changed files the host's policy owns, each read on both sides.
 * @param {{ policy: CiPolicy, files: string[], read: (side: 'base' | 'head', file: string) => string | null }} o @returns {Risk[]}
 */
export const ciRisks = ({ policy, files, read }) => files.filter((f) => policy.owns(f)).flatMap((path) => policy.risks({ path, before: read('base', path), after: read('head', path) }));

/** @param {Risk} risk */
export const riskText = (risk) => `${risk.path} ${RISKS[risk.kind]} (${risk.detail})`;
