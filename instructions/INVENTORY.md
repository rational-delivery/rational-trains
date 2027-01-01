# Rules inventory: every rule, one home

Every rule a session loaded from `CLAUDE.md`, `AGENTS.md` and
`docs/designs/conductor-rules.md` before #1443, one line each, under the file
it came from, with exactly one home (#1439, car 1 of #1423). #1443 moved the
rules by this list, and the list stays: a rule a move drops is a rule no agent
follows any more, and nothing else would say so. A rule written since goes
under its own file's heading (`` ## `rational-trains/instructions/trains.md` ``),
with its home.

**The homes:**

- **`always`**: loaded by every session on every task, so it stays in
  `AGENTS.md` (or `CLAUDE.md`): worktrees, never stash others' work, the docs,
  and the few prohibitions an app task can run into (a migration is never
  applied by an agent).
- **`instructions/<concern>.md`**: a system instruction file,
  `rational-trains/instructions/<concern>.md`, read on demand by the role that
  needs it (the conductor's start, the `train-*` skills, the train templates).
  The concerns: `trains`, `reviews`, `release`, `roadmap`, `cloud-tests`,
  `migrations`, since #1294 `todo`, and since #2139 `sessions`, which the root
  `AGENTS.md`'s pointers make every session read. `sessions` holds the
  worktree recipe that was `always` before, so a deployment installed from the
  plugin alone has it too.
- **`doctrine`**: the product doctrine, the page `CLAUDE.md` imports beside
  `AGENTS.md` (the first product's is `docs/designs/product-doctrine.md`; the check reads its
  name from that import, #1612): what anyone touching `apps/` keeps (the app's
  tests, its linter, its dev server, its hosting).
- **`deleted`**: with the reason in the note (said twice, or a file's
  description of itself that the move makes untrue).

**The check** (`node rational-trains/lib/rules-inventory.mjs`, and
`rational-trains/cloud-reviewer/test/rules-inventory-1423.test.mjs`) holds the
list both ways. Each line's rule is found in its home, and a deleted one in no
file a session or a role reads. Each rule of `CLAUDE.md`, `AGENTS.md` and the
eight instruction files (every H2 and H3 heading, and every bolded block: a
paragraph or list item with bold in it, named by its first bold span) has a
line naming that file as its home. A line's key is `§ <heading>`,
`**<bold>**`, or `"<phrase>"` for a rule written without bold, quoted from the
file. So a rule moved, removed or added needs its line changed in the same
change, and a rule copied into a second file fails there. The product
doctrine is a home, never a source: the product's own rules are not this
list's. `--list` prints every rule of the ten files. In the system's own
repository, which holds no product's `CLAUDE.md`, the rule files are the
eight instruction files alone, and a line homed `always` or `doctrine` is left
to a product's check (#1978).

**Before and after the move**, by
`node rational-trains/lib/instructions.mjs --tokens` (before on
`train/0.5.28` at `1fd4f476`, after on #1443's branch; tokens are UTF-8 bytes
÷ 3, the reviewers' estimate, so high):

| a session's start | bytes before | tokens before | bytes after | tokens after |
|---|---|---|---|---|
| an app-only task: `CLAUDE.md` with its imports | 34,950 | ~11,652 | 18,891 | ~6,298 |
| a conductor's start: the same, and after the move the six instruction files its start prompt names (the train issue it reads comes on top) | 34,950 | ~11,652 | 39,408 | ~13,140 |

Before the move both roles paid the same, of which `conductor-rules.md` was
13,418 bytes (~4,473 tokens) and `AGENTS.md` 13,519 (~4,507): an app-only
session carried every train rule. After it, an app-only session carries none
and pays about half; the conductor reads the same rules from six files, with a
pointer list in `CLAUDE.md` and a head on each file on top.

**After the skills move** (#1423, the same command on its branch): an
app-only start **18,891 bytes, ~6,298 tokens**, unchanged, and a conductor's
**39,375 bytes, ~13,129 tokens** (`trains.md`'s three skill links are shorter
now that they point at the sources). Skills load nothing at a start but their
listing, each skill's name and description (`node
rational-trains/lib/skills.mjs --listing`): the repository's six come to
4,735 bytes, ~1,580 tokens, against 4,142 bytes for its five before.
`train-depot`'s 593 bytes are not new on this machine, where its user-level
copy was listed in every session already; they are new to every other
checkout, which had no `train-depot` at all.

**The start measured whole** (#2159): `--tokens` counts, beside each set's
files, an ordinary session's `sessions.md` (once, even where an import
loads it), the skills' descriptions as this checkout's sessions list them (a
skill listed twice counts twice, and the doctor's `skills.listed-once` names
the fix), the session hook's output, and the enabled plugin's MCP metadata:
its server instructions and tool names eager, its tools' descriptions and
schemas deferred and apart, read from the server's module without starting
it; a plugin no settings scope turns on is said disabled, a server that does
not load unavailable. Each description is held to `RT_SKILL_DESCRIPTION_BYTES`
(600 with the pointer's `(pointer) ` label), which took the ten skills'
listing from 9,223 bytes to 5,669.

Skills added since carry no rule of their own, so they have no line below:
[`market-evaluation`](../skills/market-evaluation/SKILL.md) (#1844), the
synthetic market panel that `train-groom` offers once for a standard train
with a car that ships a feature flag, and anyone may run by hand; an option,
never a gate ([Market evaluation](/docs/designs/market-evaluation.md)).

## `CLAUDE.md`

| rule | home | note |
|---|---|---|
| § Skill routing | always | gstack reads the routing in `CLAUDE.md` itself, first (`claude-md.test.mjs`) |
| § How this file works | always | rewritten by #1443: one pointer line per instruction file in place of the conductor rules' import |

## `AGENTS.md`

| rule | home | note |
|---|---|---|
| "For every coding agent that opens this repository" | always | the file's purpose |
| "Two more sets of rules live in `docs/`" | always | the pointers: the product doctrine, imported, and since #1443 the instruction files, read on demand |
| **Read it before you change anything under `apps/`.** | always | the pointer to the product doctrine |
| "Polish and hotfixes never hold the next train" | deleted | said in full by conductor-rules.md's **Polish never holds a train** (`instructions/release.md`) |
| "a polish or hotfix session ends with the" | instructions/trains.md | the `train-polish` skill |
| "A train is formed with the" | instructions/trains.md | the `train-groom` skill, and the owner's go asked for, ticked by the owner or on their direct instruction alone (#2141) |
| "The train skills are named `train-<name>`" | instructions/trains.md | #1040; the pointer skills `factory`, `rt-setup`, `market-evaluation`, `report-pdf` are not (#1841), nor `engineering-principles` (#2326), nor `writing-tests` (#2606) |
| "A reviewer never reads this file" | always | extended by #1443 to the instruction files, which the harnesses remove too (`NOT_FOR_REVIEWERS`) |
| § Working in this repo: every task gets a worktree | instructions/sessions.md | #2139: the recipe moved for any deployment, which the plugin alone never gave it; a product takes its own copy out of `AGENTS.md` (the release's manual tail) |
| **Do every task in its own git worktree** | instructions/sessions.md | #2139: with the two-line recipe; in a pinned product `rt lay` after it (#2760) |
| **Two env files, one copy.** | instructions/sessions.md | #2139: every worktree needs both, whatever its task |
| "A train's car (#605) starts from `origin/train/0.5.<x>` instead" | instructions/trains.md | |
| "Directory `<RT_WORKTREE_PREFIX><issue>`, branch `feat/<issue>-<slug>`" | instructions/sessions.md | #2139 |
| **dev** | always | the first bold of "A blank page, 17 test files failing to collect …": a fresh worktree lacks `.env` or `node_modules`; the product's own symptom, which #2139 left in place |
| "`git checkout main` fails in a worktree" | instructions/sessions.md | #2139 |
| **Dev server:** | doctrine | the app's dev server and its port |
| **Never stash or discard changes you did not make** | instructions/sessions.md | #2139 |
| "the to-do rule, before it ends or writes the to-do list" | always | #1294: the pointer setup and the update put below the file's own lines, so every session reads `instructions/todo.md` |
| "the session rules, before its first change" | always | #2139: the pointer setup and the update crossing 0.8.4 put below the file's own lines, and a rollback below 0.8.4 takes out, so every session reads `instructions/sessions.md` |
| "The product's direction is" | always | #1578: the pointer the deployment step and the update crossing 0.7.40 put below the file's own lines, naming `RT_PRODUCT_DOC` and `RT_PRINCIPLES_DOC` |
| "After the merge: `node rational-trains/train/host.mjs pr merge` without `--delete-branch`" | instructions/release.md | a merge is the release's step; in a train the queue does it |
| § Documentation | always | |
| **update the relevant page as part of the change** | always | with "never a project ref, token, password or real amount" |
| **Decisions live in issues. Configuration lives in files.** | always | #990: the owner's line of 2026-10-14, written in when the settings page landed; its train form (a car's head lines, `dispatch.env`) stays in `instructions/trains.md` |
| § Testing | always | the heading stays, over the one always rule below and a pointer to the cloud's rules and the doctrine's small loop; both halves moved (#1443) |
| **The full suite runs where the deployment runs it** | instructions/cloud-tests.md | #468: Google Cloud, or this machine with `RT_GCP_PROJECT=none` |
| **Before a push, that is the whole test step** | instructions/cloud-tests.md | since #1832 it names the run's tier: a car's run is the car tier; since #110 `cloud-test.sh` alone, with no gstack binary |
| **Local runs are for the small loop:** | doctrine | the app's Vitest, and the `--` trap of its filtered test command |
| "The lanes: the system's own" | instructions/cloud-tests.md | the four test lanes; since #1582 the product's are said by its facts (`RT_TEST_COMMAND`, `RT_TEST_LANES`), and a product's by name moved to its doctrine (**The app's test lanes:**) |
| **Types** | doctrine | the app's `tsc` and its generated database types; its `// @ts-check` line holds for the system's files too, and the doctrine is loaded by every session, so #1443 did not say it twice in `instructions/cloud-tests.md` |
| **The system's lanes run only where the system is tested** | instructions/cloud-tests.md | #1810, #2154: RT_SYSTEM_LANES, else a named deployment or a copy with no test folders skips; the system smoke and the copy's integrity in their place; the first deployment's run as it was |
| **What a product must provide** | instructions/cloud-tests.md | #1694: the stages a product may lack, the system's lanes by their own command, the app's `.env` secret |
| **Static analysis** | instructions/cloud-tests.md | the baselines and the ratchet |
| **Before the upload, the static stage runs here** | instructions/cloud-tests.md | #1779: the same adapters and ratchet on this machine, a stop before the upload; the cloud stage stays the verdict |
| **Coverage is a build of its own** | instructions/cloud-tests.md | |
| **A reader's flows run end to end in the cloud** | instructions/cloud-tests.md | |
| "Three standing rules" | doctrine | the introduction of the three below |
| **Do not unpin the worker count** | doctrine | the app's Vite config, with the lanes' `RT_TEST_WORKERS` (its old name read for one release, #608) |
| **Do not raise the global `testTimeout`.** | doctrine | |
| **Never assert on `Date.now()` deltas.** | doctrine | |
| **check `waitFor` before any timeout** | doctrine | |
| **A comment that claims a property — "pays no round trip", "dies with its hook", "only an admin can rewrite this" — is a claim, and without a test it goes stale** | always | code on both sides; #971's three defects were each such a comment |
| **Comments are for agents, and only where the code cannot say it** | always | #1697 §6, the owner's decision of 10-25 (#1731), made stricter by #2160: five kinds kept (a JSDoc type tag, a suppression's reason, a short invariant, a script's synopsis, a decision anchor `<code>#N` by `RT_REPO_CODE`), a test's card one line, winning over gstack's; the brief and `trains.md` point here |
| § Linting | doctrine | the app's linter |
| **Nothing runs on a merge** | doctrine | |
| **Of `react-hooks`, two rules are on, and only two:** | doctrine | |
| **Complexity, duplicated logic and long files** | doctrine | |
| **The fingerprint idiom:** | doctrine | |
| **Do not turn on a plugin's `recommended` set** | doctrine | |
| **An error fails the lint lane; a warning is held by the ratchet** | instructions/cloud-tests.md | the ratchet is the cloud run's |
| § Migrations are applied BY HAND, and never by an agent on autopilot | always | #1443: the heading over the three prohibitions below, which stay always loaded; it says the prohibition itself, and is a standing rule of #771 (`claude-md.test.mjs`). The procedure under it moved to `instructions/migrations.md`, whose H1 is no rule |
| **Merging a PR does not apply its migration. Nothing does** | always | an app task may write a migration, and must know nothing applies it |
| **Never apply a migration in auto mode.** | always | the one prohibition no session may load on demand |
| **Ship the feature, leave the migration.** | always | |
| **Applying is a separate, deliberate job** | instructions/migrations.md | |
| **`prod-verify.mjs` names any file nobody applied** | instructions/migrations.md | |
| **Before applying, read the schema, not the ledger** | instructions/migrations.md | |
| "Schema reads and targeted applies go through the Management API" | instructions/migrations.md | |
| **Nor does merging deploy:** | instructions/migrations.md | the manual tail, as the close-out's steps 3 to 5 |
| **a Supabase function** | instructions/migrations.md | |
| **the product's AI service** | doctrine | its "a new AI feature is a task there" was product doctrine in all but place, and #1582 moved it there with its deploy command |
| **the sign-in mail templates** | doctrine | the product's push command, moved by #1582; `instructions/migrations.md` keeps the rule that a product's deploy by hand is a person's step |
| § Cloudflare | doctrine | the app's and the site's two Pages projects, and `wrangler` |

## `rational-trains/instructions/trains.md`

| rule | home | note |
|---|---|---|
| **The sandbox rule** | instructions/trains.md | #1534: a lane runs no mutating git in its Agent sandbox but its first act, `git worktree add` to an absolute path, and in a [pinned](../docs/glossary.md#pin) product `rt lay` after it (#2760); a refusal goes to the conductor, never to the owner |
| **The lane brief is a file, checked before the lane starts** | instructions/trains.md | #1734: written to the conductor's scratchpad from the train branch's template and the conductor's body, checked by `brief-check.mjs` for secrets and for its Authority and Rules (#2340); a lane starts only on exit 0, and exit 1 leaves the files scrubbed for the body to be written again with a credential's name, never its value |
| **A lane hands its car back as a file** | instructions/trains.md | #1854: the lane's last act puts a `car-result` file into the inbox with `car-result.mjs`; the conductor reads it with `car-result.mjs read` before the queue, the prose a summary for people; the queue takes a car into a train's branch only with it, `ready`, at the head it merges (#2620) |
| **A refusal that states no reason is retried, never a stop** | instructions/trains.md | #1569: the identical command at every heartbeat, one line per attempt, a push after 3; a refusal with a reason stays a block, a variant is never a retry |
| **that states no reason** | instructions/trains.md | #1569: a step the Authority grants, retried as the identical command at every heartbeat or sooner, one line on the train issue per attempt |
| **3 failed attempts** | instructions/trains.md | #1569: one push to the owner, and the retries go on |
| **that states a reason** | instructions/trains.md | #1569: "Auto-Mode Bypass", "Interfere With Workloads": a block, as the Authority says |
| **A variant or a wrapper is never a retry** | instructions/trains.md | #1569: another shape of the step works around the block; a lane's refusal still goes to the conductor |
| **doorbell** | instructions/trains.md | #1565: armed in the background at the start and after each ring; a No the dispatcher gave ends it with the reason, never a key typed into the pane; an owner's message ends it too, read within the train's Authority, which a message never widens (#1939) |
| **The re-read at the start** | instructions/trains.md | #1651: before the first gate, the conductor reads the diffs of each car the start comment lists against its issue (a dated paragraph where its scope moved, else one line on the train), resolves the make-up's ❌, then sets the `Baseline:` line to the start commit; it never stops the train |
| **A car's comments follow the comment rule** | instructions/trains.md | #2160: the rule whole, which the lane brief carries since a product may have no `AGENTS.md` (#395); the car report's **Comment rule:** line is telemetry, and a comments-only car proves itself with `comment-only.mjs` (#2161) |
| **The car's worktree takes the deployment's worktree prefix** | instructions/trains.md | #1644: `<deployment>-wt-<car>` for a deployment that names itself, the first deployment's prefix where `RT_DEPLOYMENT` is unset; a car's session cost is found by that name only. AGENTS.md's "Directory …" line stays the product's own |
| **Every lane brief names its car's folder** | instructions/trains.md | #1747: a product car's note is `changelog.d/<issue>.md`, a `rational-trains` car's `rational-trains/changelog.d/<issue>.md` with its `**Change:**` line |
| **A product's train releases its product only** | instructions/trains.md | #1153: its conductor and lanes run no `update.mjs`, plugin refresh, `claude update`, `/gstack-upgrade` or factory check; 2c is the factory's trains' own, a product's close-out reads it "not needed" (#1100) |
| **The go is a row, checked twice** | instructions/trains.md | #1592: the station records the go as a grant with the digest of the plan its edit left; the signal starts the train only with that plan unmoved, and the queue refuses its release into `main` when it moved |
| **Authority is a grant of its own, the merges' alone** | instructions/trains.md | #1981: the other go boxes start the train; Authority, recorded apart and checked against `RT_OWNERS`, decides its merges: unticked, the queue holds each car and the release at its last check for the owner and frees the car's lane, and a later tick lets the queue merge them in order |
| **A check that is off holds a train's start** | instructions/trains.md | #2602: until it is switched on or the owner's dated decision, linked to their own comment, covers it; the proof train and a train led by a break-in car excepted; asked again past its date or on a new stack; no session words a decision for the owner |
| **Who ticks the go boxes** | instructions/trains.md | #2141: the owner by default; a session only on the owner's direct instruction in its own conversation, after a green make-up lint, never over a ❌, the owner's words and the date recorded in the Authority section |
| **A changed plan is grilled again** | instructions/trains.md | #2141: a car added (a polish car and a change at the start's re-read too), folded, rescoped or trimmed, or a train extended: the grill scoped to the change, its verification and the make-up lint again before the plan is reported ready or the car handed on; every kind of vehicle |
| **A car moved out of a riding train** | instructions/trains.md | #1329: its row stays, marked `↪️ moved to #N`, and its sub-issue is detached; the roster, the order and the lint leave it out |
| **When a train has started, the owner is given the command to watch it** | instructions/trains.md | #111: the deployment's own `train-watch` line, in the start comment and its push |
| **These checks are code, and the conductor calls them** | instructions/trains.md | #1581: the gate before every car, read from the journal, and a car starts on its `GATE: GO` alone |
| **The order of two Ready cars at the queue is the conductor's, never a question to the owner** | instructions/trains.md | #1873 (#2203 for the rest of the Authority): the plain queue command, the second car bringing the first in; only a car In Progress holds; a car held at the queue frees its lane after a beat |
| **A car never force-pushes** | instructions/trains.md | #1503: the push guard and the car identity's hook refuse it; a refused push is a refused command |
| **A car that changes what a person sees proves it with a screenshot** | instructions/trains.md | #1507: `car-proof.mjs` on the last head, before the last car report |
| **A car's Done-when IDs are held by its tests** | instructions/trains.md | #1510: each `[<car>-<key>]` in the test that holds its item, `done-ids.mjs` before the PR |
| **A locked bug-fix car's third act is its test** | instructions/trains.md | #1748: `locked-tests.mjs write` before any edit; the lane never edits the test, it flags it (#1742) |
| **A lane starts by the train's executor** | instructions/trains.md | #1736: an Agent call for `claude`, `lane-exec.mjs` for `codex` |
| **The lane watch** | instructions/trains.md | #1585: `lane-watch.mjs` every beat, one line per self-matching wait, wait on nothing, silent lane or load past the lane's budget (#2340); the conductor reads them at every beat |
| **Every wait ends: by its event, by its timeout, or by the ceiling** | instructions/trains.md | #1587: `wait-for.mjs` with `--timeout`, a background step under `lane-run.mjs`, never a hand-written loop |
| **A blocked car may leave a stub, and the train goes on** | instructions/trains.md | #2143, the owner's rule of 2026-10-04 (the audit #2131): a stub car keeps the contract later cars need with a neutral value, `STUB(#N)` and a shape test, `Refs #N`; the cars it serves depend on it, not on #N; a plan change (#2141, a fresh go only in `soft`, #2193); #N retried after the last runnable car and never Done until complete, else a follow-up outside the train; no release into `main` over a stub without the owner naming it. The template's Rules point here |
| **A push that needs the owner is urgent** | instructions/trains.md | #1545: `notify.sh --urgent`, its first words `⛔ BLOCK` or `⏳ DECIDE` |
| **Times and ids in a train's comments are read, never written from memory** | instructions/trains.md | #2140 (the audit #2131): `date -u`, the board, `train/host.mjs` or `git` at the moment of writing; train #698's comments carried remembered ones |
| **Never edit a script while it runs** | instructions/trains.md | #2140: bash reads a script as it goes (#421); a change to a running train's bash scripts waits for the run to end, or goes into a copy; a script read whole first, as `dispatch.sh`'s `main`, is safe |
| **A check is shown to fail once before it is trusted** | instructions/trains.md | #2140: #983's channel rule made general; in the same block, a probe reads the content type and the body, not only the status code |

## `rational-trains/instructions/release.md`

| rule | home | note |
|---|---|---|
| **A system car's note is the system's** | instructions/release.md | #1747: `rational-trains/changelog.d/<issue>.md`, its first line `**Change:** breaking`, `feature` or `fix`; the queue holds a car with no fragment there, no valid kind, or a fragment in the other side's folder, and names the fix |
| **The system's version is the release's to write** | instructions/release.md | #1748: `train-release.mjs` takes it from the system's fragments and writes `rational-trains/VERSION`, `plugin.json` and its entry; the queue tags the merge `rt-v<version>`; a hotfix runs `--system` |
| **Where the system is the repository's root** | instructions/release.md | #2208: one side, `changelog.d/` read once, one version (the system's next patch), one `CHANGELOG.md` entry and `plugin.json`, no client notes; `RT_VERSION_LINE=none`, three-part `VERSION`, the tag `v<version>` |
| **A hotfix or a cart of the system takes the fourth digit** | instructions/release.md | #2548: `--system --system-bump hotfix`, or a cart's Version line; `versions.mjs next --manual`; the same four parts in `VERSION`, `plugin.json`, the changelog and the tag |
| **Where the product holds the system as a copy** | instructions/release.md | #86: the [copy](../docs/glossary.md#system) is the product's; no system release or tag from it, no note in its `changelog.d/`, no system side (`touches.mjs --sides` holds a `rational-trains` label) |
| "Whether a copy's update is a release of the product" | instructions/release.md | #412, and #599: the product's `RT_COPY_UPDATE_RELEASE`, inside **Where the product holds the system as a copy**; under `version`, `update-release.mjs` writes the next manual version and both notes in the trial, the baselines are lowered from a cloud run of the PR's head, and the product's queue alone merges; no version file: the PR merged as before |
| **A product's release moves nothing but the product** | instructions/release.md | #1153: the copy, the plugin's pin, Claude Code and external skills move only by their own update, on their owner's word; an update may take a product version, a product's release never takes an update |
| **A key renamed or removed, or a change to what the machine step installs, ships with its migration** | instructions/release.md | #561: an entry in `lib/update-migrations.mjs` (its version, the names renamed and removed, the machine steps' ids in `train/update-migrate.mjs`), which the update runs in release order; the note's kind is `breaking` |
| **A car merged after the release commit** | instructions/release.md | #1422: `train-release.mjs` again from the branch, never a hand edit of `CHANGELOG.md` |
| **A product's record of the released head is the release's** | instructions/release.md | #2116: `RT_RELEASE_RECORD`, run by `train-release.mjs` at the head it releases and committed in the release commit; the queue holds a PR that names the train itself |
| **Every merge into `main` takes the product's next version, with one exception** | instructions/release.md | #599: a copy update under `RT_COPY_UPDATE_RELEASE=none` whose every path is the copy's |
| **A setting a deployment needs to work as intended ships as an update migration, never as a manual tail** | instructions/release.md | #923: the entry writes it where it is unset |
| **Expand, then contract** | instructions/release.md | #923: a release only expands; the contract ships no earlier than the next |
| **Two Ready cars that share a file merge in the order the conductor runs them** | instructions/release.md | #1873: no flag; a conflict stops the second at its bring-in with the file named; docs pages and the static-analysis baselines are `info`; a stopped car's lane is freed after a beat and taken again through the cap |
| **A red check holds a train's release into main** | instructions/release.md | #2155: every check on the merge candidate, read through the code host and waited for until registered and settled; a failed, not run (cancelled, or queued with no runner) or unsettled one holds unless the owner's `**Allowed red:** <check name>: <why>` line names it |

## `rational-trains/instructions/migrations.md`

| rule | home | note |
|---|---|---|
| **a service or a template the product deploys by hand** | instructions/migrations.md | #1582: the system's half of the product's services and sign-in mail templates, a person's step in manual mode; their commands moved to the doctrine |
| **A migration's contract statement carries `-- contract: <why>` on the line directly above it, and a merged migration is never edited** | instructions/migrations.md | #1504: new behaviour is a new migration |

## `rational-trains/instructions/roadmap.md`

| rule | home | note |
|---|---|---|
| **Every issue takes exactly one side label** | instructions/roadmap.md | #1039, and #1641: a train's record (its control issue, close-out, known-issues list, an Ambulance's issues) is the product's, its side label, whatever its cars' sides |
| **A spike ends in money** | instructions/roadmap.md | #964, from Discussion #926: the gain on the subscription (window, trains bought back), for a client at API prices, and as a share of today's cost, before the recommendation |
| **An agent reads an outside person's issue only through the guard** | instructions/roadmap.md | #954: `issue-guard.mjs` fences every part by someone who is not a collaborator |

## `rational-trains/instructions/cloud-tests.md`

| rule | home | note |
|---|---|---|
| **A repository nobody measured starts with a survey** | instructions/cloud-tests.md | #1757: `rt-survey` gates nothing; draft baselines in `report` and the report go to a new branch `survey/<date>`, accepted by a pull request; `--cloud` is a coverage build labelled survey |
| **A car runs the flows its change reaches** | instructions/cloud-tests.md | #1830: `e2e-select.mjs` picks them from the flows' `covers`, `cloud-e2e.sh` runs them on the car's preview, the car report shows them; a failed flow is a finding, never a hold by itself |
| **Without Google Cloud the same command runs here** | instructions/cloud-tests.md | #213: `RT_GCP_PROJECT=none`, one run at a time on the machine, the report a `file://` link |
| **The machine follows the run's kind** | instructions/cloud-tests.md | #1663: `RT_CAR_TEST_MACHINE` for a car's run, `RT_TEST_MACHINE` for the release, coverage, a survey and the nightlies |
| **The release into `main` traces the system lanes** | instructions/cloud-tests.md | #1511: its `test-reach.json`; no other run traces |
| **A failed test is flaky only on the same commit's evidence** | instructions/cloud-tests.md | #1482: same-commit evidence only (rt Discussion #1138, jinka check-ci-jobs) |
| **Test Tiers: which tests a run runs** | instructions/cloud-tests.md | #1837: a car affected, the release, coverage and the train branch's nightly full, `--full` to force it, the report's `Tests:` line; the train ships `RT_TEST_SCOPE=full`, #1835 flips it |
| **Car: affected.** | instructions/cloud-tests.md | #1823, #1827: `select-tests.mjs`, `vitest related`; any doubt is full |
| **Release and nightly: full.** | instructions/cloud-tests.md | #1827: `--release`, `--coverage`, a survey, whatever `RT_TEST_SCOPE` says |
| **The train branch, nightly: full** | instructions/cloud-tests.md | #1828: the nightly train job (`RT_NIGHTLY_TRAIN_JOB`), the whole suite on the running `train/*` |
| **To force full** | instructions/cloud-tests.md | #1827: `cloud-test.sh --full` |
| **The report's head says the tier** | instructions/cloud-tests.md | #1827: `Tests: affected, N of M files` or `Tests: full`; health figures count full runs only (#1826) |
| **A product's browsers go into the runner image, at `/opt/ms-playwright`** | instructions/cloud-tests.md | #2534: the system's image sets `PLAYWRIGHT_BROWSERS_PATH`; the product's install command puts them there, as root alone |
| **Train #1837 ships `RT_TEST_SCOPE=full`** | instructions/cloud-tests.md | #1835 flips the default after the manual tail |
| **A pinned product's run carries the release its pin names** | instructions/cloud-tests.md | #2753: `rt` [lays](../docs/glossary.md#lay) the release of the [pin](../docs/glossary.md#pin) before the bundle is packed, an edit there is laid over and named, and a run with no such release stops before anything goes up |
| **A run in Cloud Build stops itself before the build's limit** | instructions/cloud-tests.md | #2810: its tests end 240 s before the limit, the report still goes up FAILED and names the test files that had not ended |

## `rational-trains/instructions/reviews.md`

| rule | home | note |
|---|---|---|
| **A gating review that read too little of a large car gets one cross-check, then counts** | instructions/reviews.md | #1136, #1544: under `RT_REVIEW_MIN_READ_PERCENT` (30) of the changed files on a car of `RT_REVIEW_READ_GATE_FILES` or more; one cross-check run of Sonnet, its focus the unread files, then the round counts on both tries' share; never a third |
| **Every reviewer reviews under a focus, `general` for all of them for now** | instructions/reviews.md | #1576: `RT_REVIEW_FOCUS`, a prompt file and a value, never a ladder change |
| **The verifier is never the car's developer** | instructions/reviews.md | #1574: the lane records itself as the author and fixes; a fresh session judges with `verify-findings.mjs` |
| **A finding on a locked test goes back to the test's author** | instructions/reviews.md | #1741: the lane flags it, never mends it |
| **A last round's real P1 is released only when verified fixed at the PR's head** | instructions/reviews.md | #1575: a later commit alone releases nothing |
| **A last round's real P2 that is the car's own regression, or in its subject, is fixed by the car at its head, with no new round** | instructions/reviews.md | #2164: the verifier gives each real P2 its kind (`regression`, `in-subject`, `other`) with its evidence; the own kinds hold the release until verified fixed at the head, `other` goes to the known-issues issue, none recorded holds until one is given; the exception to #2203's fix car |
| **The queue merges on the journal's evidence, never on the PR's text** | instructions/reviews.md | #1508: a real finding's outcome is its note in the journal |
| **No gate beside the ladder** | instructions/reviews.md | #2157: a reviewer anyone adds is a round-1 reviewer in `RT_CAR_REVIEWERS` or the car's `**Reviewers:**` line, held by the ladder; no session's own review loop |
| **A car's fix loop is counted and stopped** | instructions/reviews.md | #2157: `RT_CAR_FIX_PUSHES_MAX` (3) pushes after the last counted round, from the forge's push records; past it `⛔ loop` in the beat, the lane driver hands the car back blocked (no PR: one manual step), the station pushes the stop |

## `rational-trains/instructions/todo.md`

| rule | home | note |
|---|---|---|
| **One list per project, holding only its own work.** | instructions/todo.md | #1294: the place is `RT_TODO_LIST`, never named in a file; the system's rollout into a product is the system's list's, the product's own work the product's; under `none`, the final report |
| **Every write goes through the writer** | instructions/todo.md | #1293: `train/todo-list.mjs`, a fresh fetch before each write, never a copy read earlier |
| § The step before a session ends | instructions/todo.md | #531 item 2: the owner's local step, written once |
| **Read the list first** | instructions/todo.md | `--show`, and the live state it points at |
| **Check each of the session's open items against it** | instructions/todo.md | each an `--item` of `--show` |
| **already solved** | instructions/todo.md | not added, said with the evidence |
| **overlap** | instructions/todo.md | merged into the item, never a second line |
| **contradiction** | instructions/todo.md | one question to the owner |
| **against the direction or the principles** | instructions/todo.md | #1578: `--show` reads `RT_PRODUCT_DOC` and `RT_PRINCIPLES_DOC` beside the list; a conflict is one question to the owner, a document missing or unreadable is said so |
| **The principles in two strengths** | instructions/todo.md | #2326: `## Product principles` bind (`contradiction`, one question to the owner), `## Engineering recommendations` advise (`recommendation`, explained in the item or the car's plan and noted to the operator, never a stop, never a gate); neither heading: wholly binding; `train-groom` and `train-grill` read both |
| **Only then write what is left** | instructions/todo.md | the owner's, a session's (and its mode), where the results are recorded |
| **Every item says why, and whose** | instructions/todo.md | with **One item per thing** |
| **Tick a step right after it is done and verified** | instructions/todo.md | the owner's own steps too, and the reconcile at the end of every turn that changed something |
| **An item's state comes from its source, read now** | instructions/todo.md | never a search index, never memory |
| § The list's shape | instructions/todo.md | #531 D2: the sections and the archive |
| **The sections** | instructions/todo.md | the writer's `--init`; "add to the to-do list" means Candidates for cars, which `train-groom` reads first |
| **The snapshot at the list's top** | instructions/todo.md | `--show` says behind; the code-dependent items re-checked |
| **A session that does not read this file** | instructions/todo.md | its items stay open until a session that reads it ticks them from their source |

## `rational-trains/instructions/sessions.md`

| rule | home | note |
|---|---|---|
| § A git write runs alone | instructions/sessions.md | #2139: its own serialized invocation, named paths, never `git add -A`; a lane keeps its literal `git -C` contract, any other session checks its directory first and reads HEAD and the branch after |
| § A long body is written from a file | instructions/sessions.md | #2139: the forge's file or stream input, never `$(…)` or a body-valued argument; generated before it is submitted, and checked against the body just read |
| § A SHA is read, never typed | instructions/sessions.md | #2139: from `git rev-parse` or `train/host.mjs` in the same step; it links the instances `train-groom`, `train-polish` and `todo.md` already said |

## `docs/designs/conductor-rules.md`

| rule | home | note |
|---|---|---|
| "The working rules of the autopilot" | deleted | the page's description of itself: the page becomes the instruction files, each with its own head |
| "Moved out of `CLAUDE.md` by #948" | deleted | the history of #948, which `docs/designs/working-in-the-repo.md` keeps |
| § Roadmap: milestones, labels, per-PR hygiene | instructions/roadmap.md | |
| **Milestones are the sprints (Phase 1/2/3/…) and the only field that encodes phase, never a label.** | instructions/roadmap.md | |
| **Every PR that touches issues or roadmap state leaves the board and docs consistent:** | instructions/roadmap.md | |
| § Versioning and release notes | instructions/release.md | |
| **`0.<phase>.<train>.<y>`** | instructions/release.md | `VERSION` is the single source of truth |
| **A train releases once** | instructions/release.md | |
| **Anything released outside a train** | instructions/release.md | |
| **Polish never holds a train** | instructions/release.md | |
| **Bump with it:** | instructions/release.md | `versions.mjs next`, and `package.json` is derived |
| **Every release needs TWO notes, in the bump's commit:** | instructions/release.md | |
| **After a merge that bumps `VERSION`, announce it to every live peer session** | instructions/release.md | |
| **A car's release goes through the queue** | instructions/release.md | |
| § Reviewing a diff: dispatch in parallel, analyse afterwards | instructions/reviews.md | |
| "Review earns its keep" | instructions/reviews.md | |
| **Dispatch every specialist in ONE message, then analyse:** | instructions/reviews.md | |
| **Size the pass to the risk, not to the line count.** | instructions/reviews.md | with its table |
| **Sonnet reviews every car; Codex and Gemini its round 1 where `RT_CAR_REVIEWERS` names them; Codex the train too** | instructions/reviews.md | |
| **Sonnet 5.6 at high effort** | instructions/reviews.md | |
| **Gemini** | instructions/reviews.md | |
| **The system's defaults (#185): Sonnet alone per car** | instructions/reviews.md | #185: Claude alone per train |
| **Who else reviews round 1 is `RT_CAR_REVIEWERS`** | instructions/reviews.md | #1707: Kimi in Gemini's shadow |
| **Codex reviews every car in round 1, on the ChatGPT plan alone** | instructions/reviews.md | #1567: never the Platform key, never the gate |
| **Codex reviews the whole train once, at the close-out** | instructions/reviews.md | |
| **Every kept finding is verified against the code before it counts.** | instructions/reviews.md | |
| **The car report** | instructions/reviews.md | |
| **Repeat rounds only where they earn it: the ladder** | instructions/reviews.md | with its table (`ladder.test.mjs`) |
| "means not reported in an earlier round" | instructions/reviews.md | the ladder's "New" |
| "A stale review is not a reason for a round on its own" | instructions/reviews.md | |
| "Rounds 2 and 3 start neither" | instructions/reviews.md | |
| "A fix needs no step before its push" | instructions/reviews.md | |
| **Reviewers report P1 and P2 only, and a car fixes only those** | instructions/reviews.md | |
| **Every train starts from a control issue** | instructions/trains.md | with the `train-groom` skill |
| **the authority** | instructions/trains.md | |
| **the gate before every car** | instructions/trains.md | |
| **the mobile sweep before close-out** | instructions/trains.md | |
| **Lanes** | instructions/trains.md | |
| **depends on is Done** | instructions/trains.md | when a car starts |
| **Ready for Deployment and stops** | instructions/trains.md | the conductor alone releases |
| **One machine** | instructions/trains.md | |
| **heartbeat** | instructions/trains.md | |
| **A car's settings live on the car, a train's models on the train** | instructions/trains.md | |
| **Every train ends with a close-out issue** | instructions/trains.md | with its steps 0 to 7 |
| "The close-out issue is the train's last task" | instructions/trains.md | |
| **Over the test budget** | instructions/trains.md | #2855: the train report's Test time over `RT_TEST_SECONDS_BUDGET` is a clean-up candidate in the retrospective's Carry over, never a hold |
| **A conductor ends with its train** | instructions/trains.md | and how to revive one |
| **Every few trains, an Ambulance** | instructions/trains.md | |
