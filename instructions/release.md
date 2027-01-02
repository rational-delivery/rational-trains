# Release: versions, the two release notes, the queue and the merge

Read before a merge or any release: a car's, a train's, a polish's or a
hotfix's (#1443: `CLAUDE.md` names this file and loads none of it). Each rule
is a line or two; its reasons are on the page it links.

## Versioning and release notes

`VERSION` at the repo root (`RT_VERSION_FILE`) is the single source of truth:
**`0.<phase>.<train>.<y>`** since `0.5.0.0` (#605), no leading zeros.
The reasons are the product's Release Process page
(`docs/designs/release-process.md`: a product page, which stays with it, #1612).

- **A train releases once**, as the next train (`0.5.1.0`). Its cars merge
  into `train/0.5.x` with **no version and no notes**, only a
  `changelog.d/<issue>.md` fragment; `rational-trains/train/train-release.mjs` makes the
  one release PR.
- **A car merged after the release commit** (#1422) is released by running
  `train-release.mjs --train <T>` again from the branch's worktree, never
  by a hand edit of `CHANGELOG.md`. It finds the branch's own release commit
  of that version, adds the notes merged since to its entries (a system
  note under the Breaking lead when breaking; a note whose top-level line
  the entry holds already is left out whole, while a repeated sub-bullet or
  continuation line of another car's note stays, #1838), keeps the
  version and the client's notes (beside a product, a `--system-bump`
  asked of it once the system's number is written is said not applied,
  `!!`, #1838), where the system is the root also writes
  the shipped templates as the release commit does (#1500), never the
  product file (#2075), removes the fragments and pushes one commit
  onto the open release PR. It names each note it added by car and refuses
  one whose car is not the train's (its plan table, its sub-issues); a run
  with nothing new changes nothing. Step 2c's release check then goes on in
  its scratch folder, since only the notes moved
  ([Setup wizard](/docs/designs/setup-wizard.md)).
- **A product's record of the released head is the release's** (#2116): a
  product whose gate needs a record of the train's final commit sets
  `RT_RELEASE_RECORD`, and never sends that record as a car. The release
  runs it at the head it releases, before it writes anything, and
  commits the files it wrote in the release commit (a late run records its
  new head again). A failed or timed-out record, one that writes nothing, or
  one that writes a release file or a note stops the release with nothing
  written. The queue holds a PR into a train branch whose branch or title
  names the train's own issue, never reading it as a car
  ([The release's record seam](/docs/designs/product-seams.md)).
- **A system car's note is the system's** (#1747): a car labelled
  `rational-trains` writes `rational-trains/changelog.d/<issue>.md` instead,
  its first line `**Change:** breaking`, `feature` or `fix`, then the
  bullets. **Breaking**: a setting renamed or removed, a journal schema
  change that needs `setup.sh --tables` or `--views`, a command or flag
  removed or changed in meaning, or an instruction here that changes what a
  conductor or lane does
  ([`changelog.d/README.md`](/changelog.d/README.md)).
  The queue holds, at its start, a system car with no fragment there, one
  with no valid kind, and any car whose fragment is in the other side's
  folder; the refusal names the file and the three kinds, and the conductor
  fixes it from the message and runs the queue again.
- **The system's version is the release's to write** (#1748), never a
  person's: `train-release.mjs` bumps the **patch** on every release
  (`0.7.0` → `0.7.1`), whatever its fragments' kinds (#2142). The minor
  (and the major) moves only on the owner's word, as the product's phase does:
  `--system-bump minor` (or `major`) on that release, which its PR's body
  records; a conductor never chooses it. `breaking` still sorts the entry
  and tells a deployment what to do by hand; it no longer picks the
  number. The release writes `rational-trains/VERSION`,
  `plugin.json` and the entry in `rational-trains/CHANGELOG.md`, and removes
  the fragments. A train of system cars only still takes the product's next
  version, its `CHANGELOG.md` entry one line naming the system's. The
  release queue tags the merge into `main` `rt-v<version>` and pushes it
  once; a failed push is a `!!` line, never a failed release. A `0.5.N.y`
  hotfix that touches the system runs `node
  rational-trains/train/train-release.mjs --system` before its bump commit
  (Release Process, "Rational Trains has its own version").
- **Where the system is the repository's root** (its own repository, #2208),
  the system's `changelog.d/`, `VERSION` and `CHANGELOG.md` are the
  product's, so a release has **one side**. `train-release.mjs` reads
  `changelog.d/` once, each fragment with its `**Change:**` kind, and writes
  one version, the system's: the next patch (`0.7.4` → `0.7.5`), the minor or
  major only with `--system-bump`. It writes one `CHANGELOG.md` entry and
  the versions of `.claude-plugin/plugin.json` and `orca/orca-plugin.json`;
  there are no client notes and no second release on top. The train's
  `**Version:**` line names that number (`0.7.5`, never a fourth digit for a
  standard train or an Ambulance). The
  product file says `RT_VERSION_LINE=none`: no train line, so
  `versions.mjs next --train` prints the next patch, the queue writes `VERSION`
  with three parts, and the tag is `v<version>` (`rt-v<version>` beside a
  product). `train-release.mjs` refuses `--manual` and `--phase`.
- **A hotfix or a cart of the system takes the fourth digit** (#2548), as a
  product's does, and no formed train's number moves: `0.7.5` → `0.7.5.1` →
  `0.7.5.2`, and the train after them is `0.7.6`. `versions.mjs next --manual`
  prints it there.
  - A hotfix runs `train-release.mjs --system --system-bump hotfix`, and
    that is its whole bump.
  - A cart names it on its `**Version:**` line, after `main`'s release or
    after a train formed ahead (`0.7.6.1` behind a train on `0.7.6`), and is
    released from `train/<the four parts>`. A cart formed with three parts
    keeps them.
  - `VERSION`, `.claude-plugin/plugin.json`, the changelog and the tag carry
    the same four parts, and `orca/orca-plugin.json` says them as `0.7.5+1`,
    since Orca takes three (#2872); `lib/release.mjs` owns a release's words and order.
    Telemetry sends such a release with no version, since its receiver takes
    three parts.
  - A copy at 0.8.7 or older passes over a four-part release and updates
    straight to the next three-part one; Claude Code's plugin takes it.
  - A machine that follows the system's own `main` from 0.8.7 or older cannot
    activate a four-part release by its own tick (it reads the number as no
    version). Once the train has ended, run
    `node <a checkout of the release>/train/activate.mjs --check` on it.
- **Where the product holds the system as a copy** (`rational-trains.copy`
  at its root, #86) or as the release its pin names (`rational-trains.pin`),
  that copy is the product's own: it is refreshed from the
  system's repository, which alone releases and tags the system. Nothing in
  the product makes a system release. `train-release.mjs` reads no fragment
  in the copy's `changelog.d/` and writes none of the copy's files, and
  refuses `--system` and `--system-bump`. The queue tags no merge that moves
  the copy's `VERSION` (a refresh), and holds a car whose note is only in the
  copy's folder: every car's note is `changelog.d/<issue>.md`, with no kind,
  and that root note alone decides (#118), so a refresh that brings the
  system's own same-numbered fragment holds no car that has its note.
  Every car there is the product's side: the side check places the copy on the
  product's side and holds a `rational-trains` label
  ([A car's side](/docs/designs/rational-trains-boundary.md#a-cars-side-from-its-touches-1039)).
  **Whether a copy's update is a release of the product is the product's
  `RT_COPY_UPDATE_RELEASE`** (#599). `version` (unset, today's, #412):
  `update.mjs` has the new copy's `train/update-release.mjs` write the next
  manual version and both notes (the system's changes as the entry, one
  fixed sentence for the client), lowers the baselines from a cloud run of
  the PR's head, and hands the PR to the product's own queue, which alone
  merges it. `none` (a new install's default): the same PR and the same
  queue, with **no version and no notes**; the copy is verified at its merge
  commit (`prod-verify.mjs --copy-update`), never the app's page. A product
  with no version file and `version` gets the PR merged as it is
  ([Updating](/docs/designs/updating.md#is-an-update-a-release-599)).
- **A product's release moves nothing but the product** (#1153): a train's,
  a cart's, a polish's or a hotfix's release writes the product's version and
  notes, and never moves the copy, the plugin's pin, Claude Code or an
  external skill. Each moves only by its own update, on its owner's word:
  the copy by `update.mjs`'s pull request of its own, Claude Code and the
  skills by each person's or deployment's choice. An update may take a
  product version (above); a product's release never takes an update. The
  factory's tests, release check and rehearsal are its own trains'
  ([Updating](/docs/designs/updating.md#a-products-release-moves-nothing-else-1153)).
- **Every merge into `main` takes the product's next version, with one
  exception** (#599): a copy update under `RT_COPY_UPDATE_RELEASE=none`, there
  and on `main`, whose every path is the copy's (`rational-trains/`,
  `rational-trains.copy` or `rational-trains.pin`, the shipped issue templates, the product file, the
  lowered baselines, and the root `AGENTS.md` and `CLAUDE.md` exactly as the
  update crossing 0.7.33 lays the to-do pointer in them, #1432) and whose copy
  `VERSION` moves. The queue takes no
  version, writes no notes and tags nothing for it; any other path, and it
  refuses, naming the files.
- **A key renamed or removed, or a change to what the machine step installs,
  ships with its migration** (#561): the car adds its entry to
  `rational-trains/lib/update-migrations.mjs`, its version the train's
  `**Version:**`, the names it renames (`[old, new]`, beside the registry
  entry's `was`) and removes, and the id of each machine step, a repeatable
  function in `train/update-migrate.mjs`; its note's kind is `breaking`
  ([What an update migrates](/docs/designs/updating.md#what-an-update-migrates)).
- **A setting a deployment needs to work as intended ships as an update
  migration, never as a manual tail** (#923): the car's entry writes it into
  the product file where it is unset (`wanted`, its value a function of the
  machine that answers `null` where the deployment does not need it), and an
  explicit value stays.
- **Expand, then contract** (#923): a release only expands (a key, a column,
  a view column added; an old name stays readable); the matching contract (a
  name removed, a column dropped) ships no earlier than the next release.
- **Anything released outside a train** (a polish session, a manual task, a
  hotfix) takes the next `y` (`0.5.1.1`). The phase moves (`0.6.0.0`) on
  the owner's word.
- **Polish never holds a train** (#1036): the next train starts on time, and
  polish or a hotfix rides a car of a moving train or ships as a manual
  `0.5.N.y`, the owner's call asked once when its issue is filed. A cart goes first
  only by taking the next free version, and only the manual tail (access,
  rights, service accounts, migrations) waits on the owner
  (the rule: Release Process, "Polish never holds a train").
- `node rational-trains/train/versions.mjs next --train|--manual` prints the next
  version. **Bump with it:** `node rational-trains/train/versions.mjs write
  --version <full version>` writes the version file and its manifest
  (#110: no gstack binary); a level is never picked by a tool.
  The version manifest (`RT_VERSION_MANIFEST`, the version's three-part
  translation) is **derived**: never edit it on its own.
- **Every release needs TWO notes, in the bump's commit:** an entry in the
  developers' notes, `RT_NOTES_CHANGELOG`
  (`CHANGELOG.md` by default: `## <version as read> — <date>`, flat
  bullets, no headings), and a `## <version>` section in the
  client's notes, `RT_NOTES_CLIENT`, without which the release does not appear
  in the app. Each key is the product's (`rational-trains.product.conf`, #1548;
  `node rational-trains/lib/product.mjs --fact notesClient` prints one), and
  the product's files by name are its doctrine's (the page `CLAUDE.md`
  imports).
  The second is for the client: plain words, no tracker numbers, file paths or
  dates, and one honest sentence even when nothing visible changed. For a
  train the conductor writes it on the train issue (`## What's new`). Never
  merge the two files.
- **After a merge that bumps `VERSION`, announce it to every live peer
  session**, unasked (#485): `ListAgents`, then one `SendMessage` each with
  the PR, the version taken, the main commit and the next free version.
  **A peer is a session of this repository or deployment** (#2377): one
  whose directory `ListAgents` shows inside this repository's checkout or
  its worktrees, and the owner; a session of another product hears nothing.
  Where `ListAgents` shows no directory, the announcement names this
  repository in its first line and goes to no other session. An
  announcement refused (auto mode's classifier) or not delivered is one
  line on the train issue, or on the findings issue outside a train, never
  lost.
  **Only that merge** (#779): a car merged into a train branch is announced to
  nobody
  (the cost: Release Process, "Only a version bump is announced").
- **A car's release goes through the queue** (#614), from its worktree once it
  is Ready for Deployment: `node rational-trains/train/release-queue.mjs --pr <PR>
  --train <train> [--target train/0.5.x]`. It prints the announcement after a
  release into `main`; after a car, none
  (the queue: Release Process, "The release queue").
  It reads the PR's head branch, head commit and title at its start (#752),
  and holds, nothing merged: a PR it cannot read (its read tried three
  times), a checkout whose HEAD is not the PR's head (both commits named:
  push the car first, run it from the car's worktree), and a car whose issue
  neither the PR's branch (`fix/<N>-…`) nor its title (`… (#<N>)` or
  `#<N> …`) names, before any note check. A run that stops before its push
  undoes its own merge commits (`git reset --keep`), so the identical command
  starts again at the PR's head; a change made meanwhile in its way is kept,
  and the `!!` line names the reset to run by hand.
  It checks a car's reviews before it merges (#1732): into a train
  branch, a car whose rounds on this machine (car-report's `rounds-<PR>.json`)
  do not let it merge by the ladder, or that has none, is held at `start`,
  nothing merged, a `--dry-run` too. The refusal names why: no review recorded
  (post the car report, `car-report.mjs --pr <PR> --post`), no counted round
  (run Sonnet), a finding waiting for its verdict (verify it, `--verdict
  <id>=…`), a verified real blocking finding (fix it; its fix is the next
  round's, or, in the last round, no round follows). Then run the queue again
  ([Train lanes §6](/docs/designs/train-lanes.md#6-what-the-conductor-keeps)).
- **Two Ready cars that share a file merge in the order the conductor runs
  them** (#1873): the queue releases the car it runs first, says so (`==
  touches: shares <files> with #N (Ready): released first`), and the other
  brings it in at its own release, where a conflict in the shared file stops
  it at `bring origin/<target> in` with the file named, for its lane to
  resolve by a merge, never a rebase. No flag is needed and none is printed:
  only a car still In Progress holds a release, and `--allow-overlap <car>`
  stays for that case. Docs pages (`docs/**`, a `*.md` outside the folders
  read as code) and the static-analysis baselines are `info`, never a hold.
  A car the queue stopped, nothing merged, is marked held: the first
  heartbeat after one beat frees its lane, and it takes a lane again through
  the train's cap (its fix's gate, or the queue's next run) before a fix or
  that run starts.
- **A red check holds a train's release into main** (#2155): the queue reads
  every check on the release PR's merge candidate through the code host, not
  only the CI that `RT_TEST_SOURCE` names, once the candidate is published (one
  the queue made is pushed to the PR first). It waits up to 30 minutes for the
  checks of every workflow that applies to the PR to register and settle: an
  empty list is no evidence, so it waits until the code host shows which
  workflows apply (on GitHub, the commit's workflow files read against the PR's
  base and files). A failed check holds the merge, named with its URL and the
  commit; a cancelled one, or one queued while no online runner of the
  self-hosted pool it asks for carries its labels, holds as **not run**; one
  still running at the limit, or a workflow not yet registered, holds; skipped
  and neutral pass, and so does a run a later attempt replaced. A finished
  run whose latest attempt failed or was cancelled before it reported a check
  (an invalid workflow file's `startup_failure`) holds as a red check, or as
  not run, under its workflow's name (#2359). A train never
  merges into `main` over such a check unless the owner's line on the train
  issue names it: `**Allowed red:** <check name>: <why>`, one line per check,
  the name exactly as the code host reports it (a matrix job is `macos (24)`,
  never its workflow's `macos-smoke`); only a run with no check is named by
  its workflow, and that line lets none of its jobs through. The queue says each check a line lets
  through in its output and in its release comment, as red, not run or not
  settled, and says once, then ignores, a line whose check is green or not
  there. A session never writes that line: it is the owner's
  ([The code-host port](/docs/designs/code-host-port.md#the-red-check-hold-2155)).
  Where the factory has an account of its own (a GitHub App), that is checked
  (#2963): a line counts while the edit that wrote it was made by one of
  `RT_OWNERS`, whoever edits the issue later. One the factory's account wrote is
  said in the queue's output and in its hold, and lets nothing through; an owner
  makes it theirs by writing it again with a reason of their own
  ([Whose word counts](/docs/designs/code-host/go.md#whose-word-counts)).
- After the merge: `node rational-trains/train/host.mjs pr merge` without
  `--delete-branch` (it fails from a worktree), confirm `MERGED`, `git worktree remove ../<prefix><n> &&
  git worktree prune` (`<prefix>` the deployment's worktree prefix,
  `<deployment>-wt-` for a deployment that names itself, #1644, `trains.md`), delete the
  local branch. GitHub has already deleted
  the remote branch (`delete_branch_on_merge`, #1217).
