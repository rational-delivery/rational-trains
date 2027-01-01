# Sessions: the rules every interactive session keeps

Read before a session's first change (#2139): a polish, a groom, a depot
inspection, any session the owner talks to, and a lane. Every session reads
it: the deployment's root `AGENTS.md` points here, and setup and the update put
that pointer there. Each rule is a line or two, and each comes from a loss
recorded on #2131.

## Working in this repo: every task gets a worktree

**Do every task in its own git worktree** of `origin/main`, never in the
primary checkout: `git fetch -q origin`, then
`git worktree add -b <branch> ../<prefix><issue> origin/main`. In a product with
`rational-trains.pin`, run `~/.local/bin/rt lay --root <the worktree>` next
(`~/.local/bin/rational-trains` where `rt` is another program).
A train's car takes its train branch as the base instead
([`trains.md`](trains.md)). The primary checkout is never pulled, never
checked out on another branch, and never written in.

Directory `<RT_WORKTREE_PREFIX><issue>`, branch `feat/<issue>-<slug>` (`fix/`
for a bug). The prefix is the deployment's, `worktreePrefix()` in
`rational-trains/quality/sessions.mjs` (`RT_WORKTREE_PREFIX`, else worked out
from the deployment's name): a session's cost and its car are found by that
name only.

**Two env files, one copy.** The product's install (`RT_INSTALL_COMMAND`)
runs in the new worktree, and the app's `.env` is copied in where it has one
(`RT_APP_DIR`). `rational-trains.env` is not copied: a worktree with none of
its own reads the primary checkout's.

`git checkout main` fails in a worktree while the primary checkout holds
`main`: read `origin/main` instead (`git diff origin/main`,
`git log origin/main`), never by switching the primary checkout.

**Never stash or discard changes you did not make**: another session's work
may be in any checkout. The stash is shared by every worktree of a
repository, so a session that must set work aside commits it on its own
branch instead.

## A git write runs alone

A git command that writes (`add`, `commit`, `push`, `checkout -b`, `reset`)
runs in its own serialized shell invocation, through whatever executor the
session has, never in parallel with another call: a `cd` lost to a parallel
call once committed another checkout's live work. It names its paths,
`git add <paths>`, never `git add -A`.

- A lane keeps its own contract ([`trains.md`](trains.md), the sandbox rule):
  its bootstrap from the sandbox, then each command as a literal
  `git -C <absolute worktree> …`, with no `cd`, no variable and no runtime
  substitution; it reads HEAD and the branch back with separate literal
  commands.
- Outside a lane, the invocation starts with
  `cd <dir> && [ "$(pwd)" = <dir> ] || exit 1`, and afterwards prints and
  reads HEAD and the branch (`git rev-parse HEAD`, `git branch --show-current`).

## A long body is written from a file

An issue, pull request, comment or Discussion body goes in through the
tracker's or the forge's file or stream input, never through a shell command
substitution or a body given as an argument: a body written through `$(…)`
was cut at about 64 KB, mid-letter, and lost three sections.

- The body is generated first, and only a generation that succeeded is
  submitted; in a shell, generation and submission are one `&&` chain (a
  failed generator not chained once blanked a shared body).
- Before the submission, check that the body is not empty, and not shorter
  than the body just read by more than the intended change.
- On the code host: `node rational-trains/train/host.mjs … --body-file <file>`, or a
  field read from a file, `-F body=@<file>`.

## A SHA is read, never typed

A full SHA in a command or a comment comes from `git rev-parse` or
`node rational-trains/train/host.mjs` in the same step, never from memory or from an earlier output copied by hand: a
SHA typed with a made-up tail was refused by `--match-head-commit`, and the
same habit in a `reset` or in a comment fails silently. The skills and rules
that already say it are instances of this one:
[`train-groom`](../skills/train-groom/SKILL.md) (the release it reads at the
start), [`train-polish`](../skills/train-polish/SKILL.md) (the commits it
ticks) and [`todo.md`](todo.md) (the list's snapshot).
