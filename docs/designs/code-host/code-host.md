# The code host: pull requests, releases and files

> **Status:** approved · **Issue:** #1582
>
> **Built so far:** the contract and its fake (#2905); on GitHub every operation, the release queue's seven (#1997) and the rest (#2908). The queue, the train's release and the release's files ask it (#2911); the next cars of train #2542 move the other tools.

`CodeHost` in `lib/code-host/port.mjs`, one of [the three
ports](../code-host-port.md). Its types say what each operation takes and
answers; this page says what the four hosts have for it.

How to read the table: **GitHub** says whether the operation has a REST form,
so that `RT_CODE_HOST_TRANSPORT=rest` answers it, or is GraphQL's alone.
**Forgejo** is what the two trials on Forgejo 17 measured (#1968, the second
over the first where they differ); what neither met says *not tried*, with the
call Forgejo's own API description names, read as of version 18's development.
**GitLab** (#1967) and **Bitbucket** Cloud are read from their published API
documentation, on 2026-12-31: nobody has run them here, and the car that builds
one checks its column first.
**Refuses** is the answer `unsupported`: the host has no such thing. An
**optional** operation may refuse on any host, and its caller says what it does
then; every other one is needed for a train to run.

## The operations on four hosts

| operation | GitHub | GitLab | Forgejo 17 | Bitbucket |
|---|---|---|---|---|
| `field`, `view`, `pr` | REST | `merge_requests/:iid`; the state is `opened`, `closed`, `merged` or `locked` | `pulls/N`, REST | `pullrequests/N`; the state is `OPEN`, `MERGED`, `DECLINED` or `SUPERSEDED`; a commit's hash may be cut short, so the whole one is a second read |
| `openPrs`, `prs` | REST; a branch in any repository is found by reading the list, as REST filters only by `owner:branch`; `own` and `openPrs` leave out a fork's, `isCrossRepository` | by `source_branch`, `target_branch`, `state` | REST list; pages end only with `Link rel="next"`, never with a short page | a query language, `q=` |
| `prsOf` | GraphQL in one query; REST one number at a time | `iids[]=` in one read | no GraphQL: one number at a time | one number at a time |
| `files`, `changes` | REST | `diffs`: no count of added and deleted lines, so the adapter counts them in the diff, which a file marked `too_large` does not have | `pulls/N/files`, with the counts and no text (*not tried*) | `diffstat` with the counts, the text in `diff` |
| `commits`, optional | the co-authors' accounts are GraphQL's alone; REST names the author's | names and addresses, no accounts; co-authors only as the message's trailers | `pulls/N/commits`; co-authors only as the message's trailers | the author's account where Bitbucket knows the address |
| `carOf` | the branch; then the closing links, GraphQL's alone: over REST a car that only they name is refused, never "none" | the branch; then `closes_issues` | the branch; no closing links. The trial read them from the body's words, which the contract does not | the branch; no closing links |
| `carPr`, `carPrs` | GraphQL in one query, its closing links with it; over REST those links are unread, and the issues the body names stand as candidates | the merge request, its commits and `closes_issues`, each a read | the pull request and its commits; no closing links, so a car comes from the branch or the title | the pull request and its commits; no closing links |
| `pathsOf` | GraphQL, 25 pull requests in one query; REST one number at a time | the `diffs` of each | `pulls/N/files` of each (*not tried*) | `diffstat` of each |
| `prsSaying` | the search, `in:comments`; its index lags | *not looked up* | *not looked up*; else the comments of each, read and filtered | *not looked up*; else as Forgejo |
| `comments`, `comment`, `editComment` | REST | notes of the merge request, apart from an issue's | REST; with no `author_association`, `node_id` or `minimized` | the pull request's own comments |
| `openPr` | REST | REST | `POST pulls`, REST | REST |
| `setTitle`, `setBase` | REST | REST | `PATCH pulls/N` (*not tried*) | REST |
| `endDraft`, optional | GraphQL alone | the title's `Draft:` taken off | the field `draft` is only read; the title's prefix taken off (*not tried*) | the field `draft` |
| `merge` | `PUT …/merge` with the head as `sha`, answered with `{ merged, sha }`; what may merge is `mergeable_state` | `PUT …/merge` with `sha`, 409 where the head has moved; whether it makes a merge commit is the project's setting, not the call's, and a merge train takes it in place of a merge | `POST …/merge` with `{ Do, head_commit_id }`, **answered with an empty body**, so the adapter reads the state after it; what may merge is one boolean, `mergeable` | `POST …/merge` **takes no head commit**: the adapter reads the head just before, and the gap stays; a merge queue answers 202, which is not merged yet |
| `repository` | REST | REST; the visibility may be `internal`; the owner may be a group | REST | REST; private or public; the owner is a workspace |
| `collaborators` | REST | the members at Developer or above, the groups' included | `collaborators`, and one person's `permission` (named by the trial, *not tried*) | `permissions-config`, people and groups apart |
| `account` | REST; the address is made of the id and the login | REST, with its own no-reply address | `GET user` | REST, the address in a read of its own |
| `commit` | REST | REST, by a SHA or a name | `git/commits/{sha}`, not `commits/{sha}` | REST, by a SHA or a name |
| `commitChanges` | REST | the commit's `diff`, the lines counted as above | the commit's diff as text, to be read (*not tried*) | `diffstat` of the commit |
| `ahead` | `compare`, its count | `compare`, its commits counted | `compare/{base}...{head}` (*not tried*) | `commits/{head}?exclude={base}`, counted |
| `fileAt`, `namesAt` | REST | REST | `raw/{path}` and `contents/{path}`; the workflow files were read, the rest *not tried* | REST, by a commit's SHA, since a slash in a branch's name breaks the path |
| `pushes`, optional | `activity?ref=`, REST | the project's events, not filtered by branch | no call by branch: the repository's feed, `activities/feeds`, read and filtered | none: refuses |
| `statuses`, `setStatus` | REST | REST, in other words for the states | `statuses/{sha}`, the same path. The field is `status`, GitHub's is `state`, and there is one more word, `warning`; a branch in the path has its slash encoded | REST; each status needs an address |
| `tags` | `git/matching-refs/tags/` | a search anchored at the start | `git/refs/tags/<prefix>`, 404 where there is none, which is an empty list | a query by name |
| `release`, `releases` | REST; a draft is only in the list | no drafts, and no files of its own: a release holds links | `releases/tags/{tag}`, with a `draft` field (*not tried*) | **no releases**: refuses |
| `createRelease`, `editRelease`, `download` | REST; "latest" is a mark the call sets | REST, the files put somewhere first and linked; "latest" is the newest by `released_at`, never a mark | REST, a file an attachment; "latest" is the newest that is no draft (*not tried*) | refuses; the nearest is the repository's `downloads` |
| `starred`, `star`, optional | REST | REST | `user/starred/{owner}/{repo}` (*not tried*) | none: refuses |
| `limits` | `rate_limit`, and [the record of a refusal](transport.md) | each answer's `RateLimit-*` headers | the instance's own, if any | each answer's headers |
| `budget` | `rate_limit`, the REST calls left | each answer's `RateLimit-*` headers | the instance's own, if any; else null | each answer's headers |

**An answer is the port's own shape.** `merge` says it merged, whatever the
host's body held; a commit, a comment or an account is named by an opaque `Id`,
since GitHub's `node_id` is on none of the others. **A list is whole or
refused**: a page that did not come is never a shorter list.

**What Bitbucket cannot do** is hold a release (`release` and the two writes):
a deployment on it would publish elsewhere. Nothing is built for it.

## The GitHub adapter: what each operation sends (#2908)

`githubHost({ sh, gh, repo })` in `lib/code-host/github/pr.mjs` holds the pull
requests; `repo.mjs` beside it the repository, its commits, files, branches and
statuses; `releases.mjs` the releases. Each operation is the `gh` command a tool
sends today, through that tool's own runner, so its waits and time limits stay.
`repo` (owner/name) goes into every command as `--repo` or in the path; without
it `gh` asks the worktree's own remote, and `prsOf` the deployment's repository.
`ci/test/port-code-host-2908.test.mjs` holds the arguments, and one contract on
this adapter and the fake.

What an answer means here:

- **Nothing there is null, a repository that does not read is a refusal.** GitHub
  says 404 of both, so after a 404 the adapter reads the repository's name once.
- **A list that is as long as the most GitHub gives is refused**, since it may be
  cut: 3000 files of a pull request or a commit, 250 commits of a pull request,
  1000 names in a folder.
- **`carOf`** reads the branch alone, and asks for the closing links only where
  the branch names no car: so a rate limit on GraphQL never hides a car its
  branch names, and refuses one that only the links name.
- **`collaborators`** is GitHub's whole list, as the tools take it today: on an
  organisation's repository it names those who may only read, too.
- **`comments`**: a comment's `author_association` tells the owner and a
  stranger. A `COLLABORATOR` may only read and an organisation's `MEMBER` may
  have no right at all, so their standing is null: `collaborators` is asked.
  A hidden comment's `edited` is null: hiding moves the same time an edit does.
- **What a runner hands on.** The adapter calls `sh('gh', args, opts)`, and `opts`
  are `ghRun`'s: `input`, a comment's text on the command's stdin; `twinOf`, the
  batch's REST form; `trim: false`, a file's text with its own first and last
  spaces. The queue's `liveSh` hands them on.
- **`download`** refuses a name the folder already holds, as `gh` does: a file
  left from before would stand for one the release does not have.
- **`commits`** takes a co-author from the message's trailers, with no account.
- **`limits`** makes no call: it is the machine's own record of what refused.
- **`carPr`**, `carPrs`, `pathsOf` and `prsSaying` are the journal's reads
  (#2917), in `car-pr.mjs`: the queries `quality/sync.mjs`, `quality/prod-verify.mjs`,
  `quality/project-fields.mjs` and `quality/backfill-reviews.mjs` sent, with their
  REST forms. `carPr` gives the first 100 commits and `pr`'s `files` the first 100
  files, since the rows are made of those.

## The GitHub adapter: its REST forms

Moved here from the page of the quality metrics (#2905). How a call chooses between GraphQL and REST is [the transport](transport.md).

- the **repository commands** that spend GraphQL have a REST twin in `lib/code-host/github/gh/twins/repo.mjs` (#2289), in the forms the system passes, each checked against gh live: `repo view [<owner>/<name>]` with `--json` of `name`, `nameWithOwner`, `owner` and `url` and a plain `--jq` path; `repo list <owner>` with those fields and `--limit`, newest push first, from `user/repos` for the person signed in and `orgs/<org>/repos` for an organisation (another person's private repositories are not REST's to list, so that form declines); `repo create <owner>/<name> --private [--description]`, the rehearsal's; `release list --repo` with `tagName`, `isDraft`, `--exclude-drafts` and `--limit`. gh prints the fields sorted by name, and so does the twin. `label list` has none: gh lists labels by creation, which REST does not give. A test reads every such command out of the code, so a new form the twin cannot answer fails it. A repository REST cannot find reads `Not Found (HTTP 404)`, which the rehearsal reads as gone, as it reads GraphQL's "Could not resolve to a Repository";

- the **pull-request commands** have a REST twin in `lib/code-host/github/gh/twins/pr.mjs` (#2292), in the forms the system passes, each checked against gh live, its `--json` fields sorted as gh prints them:
  - `pr view <n>` adds `baseRefOid`, `url`, `isDraft`, `createdAt`, `updatedAt`, `closedAt`, `mergedAt` and `files` (gh's first 100, with their `changeType`). `commits` declines: GraphQL names a commit's co-authors as accounts, which REST cannot; so does `closingIssuesReferences`, which REST does not have, and a branch in place of the number;
  - `pr list` with `--state` (`merged` is REST's closed with a merge), `--head`, `--base`, `--limit`, `--json` and a `--jq` of one row's plain path (`.[0].number // empty`, `.[0].url // ""`), newest first as gh orders them. gh finds a head branch by its name in any repository, a deleted fork's included, and REST's own filter only by `owner:branch`, so the twin reads the list and keeps the rows whose head has that name: a branch with no pull request reads every page;
  - `pr create` with `--base`, `--head`, `--title` and `--body` (or `--body-file -`), and `--draft`, and `pr edit <n>` with `--title` or `--base`, each printing the PR's URL;
  - `pr merge <n> --merge [--match-head-commit <sha>]`, the queue's: REST's `PUT …/merge` with the tested head as its `sha`, so GitHub refuses it once the head has moved. As gh, a merged PR is left as it is and prints nothing; a draft, a closed one, or one whose `mergeable_state` is not `clean`, `unstable` or `has_hooks` declines, since gh refuses a blocked, behind or conflicting one, and REST would merge some of them. A merge whose answer is lost is `indeterminate`: the queue reads the PR's state, and says `issued`, never "nothing was merged", until it reads `MERGED`;

- the **release's reads** have a REST form of their own, passed to `ghRun` as the GraphQL query's `twinOf` (#2296): `carPrs` (`prod-verify.mjs`) lists the pull requests into the train branch from `pulls?base=<branch>&state=all`, every page, and keeps only those with a `merged_at` before it picks a car, its newest PR, a live event or an issue to close; `carPr` and the tracker's `carIssue` (`sync.mjs`) read a pull request, its first 100 commits, and the issue its branch or title names with that issue's parent. REST has no closing references: over REST `closingIssuesReferences` stays unread, the issues the body names by a closing keyword are candidates only (`== quality data: PR #N read over REST: its closing references unread, #a #b candidates only`), and a car comes only from its branch or its title's `(#N)`, read from the issue itself, and is a train's car only as the train's sub-issue. A release PR whose train only its closing references name is held, not stamped: `the train it releases is unread`; a pull request whose car only they name is not synced (`its car unread`), since its row would replace the car's own in `cars_latest`; and a later page that turns to REST keeps the car an earlier GraphQL page confirmed;
