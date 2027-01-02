# The Rational Trains boundary: what stayed outside rational-trains/, and why

> **Status:** built · **Issue:** #950

Car #950 of train #940 put every file of **Rational Trains** (the system
that builds and ships the first product) into one folder, `rational-trains/`, so that the
system is physically separable from the product: a repository of its own
later is `git filter-repo` over one directory, not archaeology. This page is
the other half of that work: **what stayed outside the folder, and why**. It
is checked, not only written: `rational-trains/lib/boundary.mjs` holds the
lists below, and `rational-trains/ci/test/boundary-950.test.mjs` fails the
build when a file lands on no side.

## The folder

| path | what it is | was |
|---|---|---|
| `rational-trains/train/` | the conductor's tools: the gate, the lanes, the queue, the release, the dispatcher, the watchdog | `tools/train/` |
| `rational-trains/quality/` | the journal: BigQuery's tables and views, every writer and reader | `tools/quality/` |
| `rational-trains/cloud-reviewer/` | the reviewers (Sonnet, Gemini, DeepSeek, Codex), the car report, and the tests of all three folders | `tools/cloud-reviewer/` |
| `rational-trains/ci/` | the cloud test runner, the end-to-end and sweep wrappers, the static-analysis ratchet | `ci/` |
| `rational-trains/lib/` | the names the system runs under (`config.mjs`), what the product hands it (`product.mjs`, and `REPO_ROOT`), this boundary (`boundary.mjs`), the test lanes' made-up names, the rule tests' readers; and what the tools share, written once (#1246): moments and durations (`time.mjs`), the reviewers (`reviewers.mjs`), a JSON read and the state folder (`files.mjs`), the gcloud token (`gcloud.mjs`), this repository's issue references, bare or in full (`issue-refs.mjs`, #87) | `tools/lib/` |
| `rational-trains/package.json`, `rational-trains/ci/package.json` | the two packages of #948, outside the pnpm workspace, installing nothing in a product; the first's devDependencies (ESLint, espree, `@babel/parser`) serve the system's own repository (#2189) | `tools/package.json`, `ci/package.json` |
| `rational-trains/README.md` | the system's README, for its reader | (#949) |
| `rational-trains/move/` | the move to the system's own repository, rehearsed on a scratch clone: the paths from these lists, filter-repo, gitleaks, what would break ([The move](the-move.md), #1600) | (#1600) |

Everything moved with `git mv`, so `git log --follow` reaches each file's
history. **Nothing was left at the old paths**: no shim, no symlink, no
re-export. A stale install that still names an old path fails loudly at
once, rather than half-working on a copy that drifts.

**Why `tools/lib/` moved too.** `config.mjs` is the system's own module (the
deployment's names, read from `rational-trains.env`); `test-names.mjs`,
`body-readers.mjs` and `instructions.mjs` serve the system's tests alone. The
product files that import `config.mjs` are listed as seams below, which is
the honest description: the product calling the system, not the system
lending the product a library. The move kept the depth (`tools/lib/` and
`rational-trains/lib/` are both two levels down), and `config.mjs` finds the
checkout by walking up to its `.git` in any case, so cron's tick, which starts
in `$HOME`, still finds `rational-trains.env`. The `ci/` files went one level
deeper, and each one that counted its way up to the root now counts one
more; `boundary-950.test.mjs` holds the dispatcher's `$here/../..` to the
repository.

### One definition each (#1246)

The L1 audit (#962) found the system's own helpers written many times over:
the BigQuery timestamp parser in 12 copies with five contracts (two threw a
`RangeError` on an empty value, two passed the raw string through), the
reviewer list in about 14, and `readJson`, `gcloudToken`, `stateDir` and the
repository's root a few times each. Each now has one home in `lib/`, and the
old names re-export it where a caller or a test imports them:

- **`lib/time.mjs`**: `bqMs` and `bqIso` read epoch seconds as BigQuery's REST
  answer writes them (`"1.792071163067E9"`), a number, an ISO string or a
  Date, and return null for anything else, never a throw. `utcMinute` is the
  `2026-10-20 07:00 UTC` stamp, `ago` the "2 h 05 min", `minSec` the "2 min
  5 s" with #481's rounding. The ISO-only normalisers of the journal's writers
  (`journal.mjs`, `railgun.mjs`, `reviews.mjs`, `gate-row.mjs`) are not copies
  and stay: their input is ISO or nothing, and a number there is a mistake to
  refuse. `train/usage.mjs`'s reader of milliseconds is named `msIso` so it
  is not taken for one.
- **`lib/reviewers.mjs`**: the reviewer registry
  ([Cloud reviewer](cloud-reviewer.md#the-reviewers-written-once-1246)).
- **`lib/files.mjs`, `lib/gcloud.mjs`, `lib/product.mjs`'s `REPO_ROOT`**.

**What kept its own copy, and why**: `train/watchdog.mjs`'s `stateDir` (an
installed copy that must import nothing), `ci/flag-context.mjs`'s root (the
app's type check takes the file in, and `config.mjs` with it would not
type), `lib/ladder.mjs`'s and `lib/deepseek.mjs`'s reviewer values (the
Gemini job's image holds `cloud-reviewer/` alone). `one-definition-1246.test.mjs`
greps the folder for a second copy of each.

## What stayed outside, and why

### The product's configuration, handed in

The system runs the product's app, flows and checks, but they are the
product's. They stay where the product keeps them, and the product names them
in one committed file at the repository root, **`rational-trains.product.conf`**,
which `rational-trains/lib/product.mjs` reads (the environment may override a
value). No script under `rational-trains/ci/` names these folders itself; the
test fails if one does, and since #1551 the dry check holds the whole folder to
the same rule ("Product data still inside the folder", below).

| value | today | what the system does with it |
|---|---|---|
| `RT_APP_DIR` | `apps/web` | the app the cloud runner lints, type-checks, tests (`pnpm run lint`, `typecheck`, `pretest`, then Vitest), builds for the sweep (`RT_SWEEP_BUILD`, #1937: unset, the product adapter's `build` script, its `build/`), writes the dev `.env` into, counts the type-checked share of (`src/`), and runs the static stage over (ESLint, knip, jscpd, dependency-cruiser read their configs there). It may be `.`, the repository's root (#1693: `rational-delivery`'s site is an Astro app at its root); only `.` as the whole value, `./x` and `..` stay refused, and every reader then names the app's files from the root (`src/`, `.env`, `build/`) |
| `RT_QA_DIR` | `tools/qa` | the mobile sweep's pages and test accounts (`sweep.mjs`, `sweep-lib.mjs`), the end-to-end flows (`e2e.mjs`, `flows/`), and the server that serves a build to both (`serve.mjs`) |
| `RT_FLAG_REGISTRY` | `apps/web/src/flags/registry.js` | the flag guard compares it against the base branch (`ci/flag-context.mjs`, #685) |
| `RT_REVIEW_FACTS` | `docs/designs/reviewer-facts.md` | The first product's facts for the reviewers' prompt, the product's addition to a prompt that must not name the first product (the first product's page `reviewer-facts.md`, #1446). Every reviewer reads it at the review's base commit, never the PR's head (#1444: `reviewFactsAt` in `rational-trains/lib/product.mjs`), into the system's prompt in `rational-trains/prompts/review/`; #1440 registers the key in the settings loader's registry (`rational-trains/lib/settings.mjs`), which refuses a name it does not know |

| `RT_VERSION_LINE` | `0.5` (#1927) | the first version of the product's train line, `<major>.<phase>`, read by `train/versions.mjs` (#1924): no default and no old path, since the old one was the first product's own line written into the system (rd#92, a product with no history, was released as v0.5.0.0 by it). Unset, no version is worked out (one error naming this file and the key), and `train/deployment.mjs --check` shows ❌ with the line to add. Not one of the facts below: `RT_PRODUCT_FACTS=off` does not reach it. `none` (#2208), the system's own repository's: no train line, every version three parts and each release the next third |

#### The product's facts (#1545), each optional

The places the system's runner, release and checks still name for the first product
(#1080) become keys of the same file. Each is **optional, and unset is
today's behaviour**: its reader keeps its old path until the pilot (#1429)
has run green and the move is done (#1581; the owner, 2026-10-23: the trains keep
running). `none` is a value, not an unset key: the product has no such thing.
Every reader asks `productFact(key)` in `rational-trains/lib/product.mjs`,
which answers `null` for an unset key.

| key | what the product hands in | The first product's value (set by #1550) |
|---|---|---|
| `RT_INSTALL_FILTERS` | the workspace packages the cloud runner's image installs (pnpm `--filter` selectors, space-separated) | `@acme/app... @acme/mcp...` |
| `RT_TEST_COMMAND` | the product's main suite: the script in `RT_APP_DIR` the cloud run runs | `test` |
| `RT_TEST_REPORT` | how its result is read: `vitest-json`, or `none` ("no tests ran", never a crash) | `vitest-json` |
| `RT_TEST_LANES` | extra test lanes, `name=script` pairs, space-separated | `qa=test:qa` |
| `RT_VERSION_FILE` | the file that carries the version, or `none` | `VERSION` |
| `RT_VERSION_MANIFEST` | a manifest with its three-part translation, or `none` | `apps/web/package.json` |
| `RT_NOTES_CHANGELOG` | the developers' release notes | `CHANGELOG.md` |
| `RT_NOTES_CLIENT` | the client's release notes, or `none` | the client notes file, under `apps/web/src/content/` |
| `RT_NOTES_GENERATE` | the command that regenerates a notes artefact after a release (plain words, no shell), or `none` | `node apps/web/scripts/generate-changelog.mjs` |
| `RT_NOTES_GENERATED` | the file that command writes | `apps/web/src/utils/changelog.generated.json` |
| `RT_RELEASE_TEXT_CHECK` | a module whose `check(text)` returns the release words the product forbids, or `none` | the doctrine's blocked words |
| `RT_ANALYTICS_SOURCE` | the folder the tile check reads analytics events from, or `none` | `apps/web/src` |
| `RT_MIGRATIONS_DIR` (#1596) | the database's migrations folder, one `<14-digit version>_<name>.sql` each, read by the migration ledger, the hours estimate (`quality/human.mjs`) and the board's manual steps (`quality/project-fields.mjs`), or `none` (no file to apply: the ledger asks nothing and holds no train); unset reads `none` (#592), and the old path `supabase/migrations` only under `RT_PRODUCT_FACTS=off`; the update to 0.7.18 writes that old path into a product file that left it unset | The first product: `supabase/migrations` (#1599) |
| `RT_FUNCTIONS_DIR` (#1596) | the database's Supabase functions folder, one folder each, read by the board's deploy step, or `none`; unset as `RT_MIGRATIONS_DIR` (#592) | The first product: `supabase/functions` (#1599) |
| `RT_IMPORT_ROOTS` (#1596) | the folders of code the lockfile does not cover, whose `npm:`, `jsr:` and esm.sh imports the OSV check reads, space-separated, or `none` | The first product: `supabase/functions functions` (#1599) |
| `RT_ANALYTICS_LANDING` (#1596) | a second folder the tile check reads the SDK's `.capture()` calls from, or `none` | The first product: its site's `src` folder (#1599) |
| `RT_ANALYTICS_ELSEWHERE` (#1596) | a JSON file, `{"<event>": "<what sends it>"}`, of the events sent from code the tile check does not read (a Worker, a Pages Function), or `none` | The first product: `.rational/analytics-elsewhere.json` (the two events of `OLD_SENT_ELSEWHERE`, #1599) |
| `RT_REPORT_PRODUCT_FOLDERS` (#1596) | the product's folders inside `tools/` or `ci/`, which the weekly report's lines by area (query 8 of `report/queries.sql`, `{{product_folders}}`, rendered by `config.mjs --render`) count as the product's, space-separated, or `none` | The first product: `tools/qa` (#1599) |
| `RT_PRODUCTION_URL` (#1640) | where a release is served and what proves it is: an https origin ending in `/` (no path: the deploy smoke asks the origin), a space, and `bundle` (the page's main bundle carries the version as the build stamps it) or `page` (the page itself carries it, a meta tag's content for one), read by `quality/prod-verify.mjs`, which waits there and runs the deploy smoke there; or `none`: the release ends at its merge, its `production_verified` says `<version>: no production`, and the car's end runs as ever (Done, the board, the summary, the train's cars filled with no live of the release's) | The first product: its site's origin and `bundle`, `OLD_PRODUCTION` (#1646) |
| `RT_PREVIEW_PROJECT` (#1640) | the Cloudflare Pages project: `train/preview-verify.mjs` lists its branch previews, `prod-verify.mjs` reads its builds while it waits, and its `live` is the product's own for the readers (`ride`, `statuses`, `summary`, `train-status`, `project-fields`); or `none`: a car ends at its merge into the train branch (`NO PREVIEW`, its `preview_verified` saying `<merge>: no preview`) | The first product: its Pages project, `OLD_PRODUCTION.project` (#1646) |
| `RT_APP_ENV_SECRET` (#1694) | the Secret Manager secret the cloud builds (tests, sweep, end-to-end flows) write into the app's `.env`, or `none` (no `.env`, and no secret fetched); unset: `ci-app-env` for the first deployment, `none` for a named one ([Cloud reviewer](cloud-reviewer.md#what-a-product-must-provide-and-what-it-may-leave-out-1694)) | The first product: `ci-app-env` (#1694) |
| `RT_CAR_TOKEN_FILE` (**local**: `rational-trains.env`) | the file holding a car's own limited identity on the code host (#1463, read by `rational-trains/train/car-identity.mjs`: [Train lanes](train-lanes.md#a-cars-own-identity-1463)); unset: a token from the factory's own account where it has one (#2964), else off | unset |

**The one switch back: `RT_PRODUCT_FACTS=off`** (local: `rational-trains.env`,
`~/.config/rt-train/`, or the environment; unset is `on`). Off, every
`productFact()` but the label answers `null` whatever this file says, so every
reader takes its old path at once (the label is identity, not a path: below); `RT_HOT_FILES` and `RT_STATIC_BASELINES` read as their
old places under `rational-trains/` (`calibrationPlace()`). `ci/cloud-test.sh`
passes it into the build (`_PRODUCT_FACTS`), and the run's report says which
way it ran (`Product facts` in its header; a `PRODUCT FACTS off` line in the
wrapper's output). For a shell: `node rational-trains/lib/product.mjs --facts`
(`on`/`off`) and `--fact NAME` (the value, or nothing).

**`.rational/`** is on the product's side (decision D12 of Discussion 1169):
the product's calibration of the system, measured from its own runs, not
chosen (the ratchet's baselines, the hot files), moved there from
`rational-trains/` by #1550. `boundary.mjs` placed it before it existed
(`planned`, #1545); #1551 took the mark off, so a tree without it is now a
stale list like any other entry.

Every key of this file, of the system's defaults (`rational-trains/settings.defaults.conf`) and of a
developer's own (`rational-trains.env`, `~/.config/rt-train/`), with its level, committed value and
readers, and the homes outside the repository (the systemd units, the crontab line, the Cloud Run job's
environment, the board's fields), is on one generated page:
[Rational Trains settings](rational-trains-settings.md) (#990).

Missing values are never guessed. Without the file, or without a value, the
runner stops with one message naming the file, as `config.mjs` does for the
deployment's names. The `.conf` name is deliberate: every `*.env` file is
gitignored here and refused by the cloud upload by name, and this one is
committed.

The app's build and test commands are its own `package.json` scripts, called
by name (`lint`, `typecheck`, `pretest`, `build`). A product's services run
as a lane it declares in `RT_TEST_LANES` (#493), and the root `package.json` runs the system's lanes as
`test:reviewer`, `test:ci`, `test:cloud` and `test:cloud:coverage`.

### Places a host fixes

| file | side | why it is there |
|---|---|---|
| `.github/ISSUE_TEMPLATE/autopilot-train.md`, `ambulance-train.md`, `train-close-out.md` | system | GitHub reads issue templates from this folder and nowhere else. They are the system's data, not code. |
| `.github/ISSUE_TEMPLATE/holdings.md` | product | the text policy's three questions |
| `.claude/skills/<name>/`: `train-review`, `train-polish`, `train-groom`, `train-depot`, `train-weekly-report`, `report-pdf` | system | Claude Code reads a project's skills from `.claude/skills/` and nowhere else. Each is a **tracked copy** of its one source in `rational-trains/skills/<name>/` (#1423, below). |
| `rational-trains.env.example` | system | the template of the deployment's names file, which `config.mjs` reads at the checkout's root; the template sits where the file is made (#944) |

### The skills: one source, a tracked copy (#1423)

Every skill of the system's has its **one source** in
`rational-trains/skills/<name>/SKILL.md`, which moves with the folder.
`train-depot` (the depot inspection) came in from one machine's
`~/.claude/skills/`, where it was in no repository, with its paths made
repository-relative. `.claude/skills/` holds a **copy** of each, committed
rather than made at a worktree's start, so a fresh worktree, an agent's
included, has the skills without running anything.

- **Edit the source, then copy it:** `node rational-trains/lib/skills.mjs
  --sync` writes every missing or changed copy and removes a copied skill's
  file whose source is gone. It leaves a folder of `.claude/skills/` with no
  source where it is (someone's skill in progress), and the check names it.
- **The check** (`node rational-trains/lib/skills.mjs`, and
  `boundaryProblems`, so `boundary-950.test.mjs`): every copy is its source
  byte for byte, every source has its copy, every source skill has a
  `SKILL.md` whose front matter names its folder and says what it is for, and
  a file in `.claude/skills/` with no source fails. A `train-*` skill always
  needs one; a product's own skill would be named in `PRODUCT_SKILLS`
  (`skills.mjs`), which the command and the boundary both read, so they
  judge a tree alike.
- **`HOSTED` reads the skills from their sources** (`skillEntries` in
  `boundary.mjs`): a new skill needs no line there, only its source.
- **Links keep their depth.** `rational-trains/skills/<name>/` and
  `.claude/skills/<name>/` are both three folders down, so
  `../../../docs/x.md` reaches the same page from either, and the copy needs
  no rewriting (`skills-1423.test.mjs` holds every link to that).
- **The reviewers keep out of both:** the prompt's boundary
  (`rational-trains/prompts/review/boundary.txt`) and DeepSeek's `SKILL_FILES`
  name `rational-trains/skills/` beside `.claude/skills/`. Both follow the
  checkout under review, never the reviewer's install (#81): at the system's
  own root its `skills/` and `instructions/` are the code under review, so the
  boundary names only `.claude/skills/` and the person's own folders there,
  and the files hidden from a reviewer (`hideAgentInstructions`) are the
  `AGENTS.md` files alone.
- **What a skill costs a session:** Claude Code lists each skill's name and
  description at every start; the body loads only when it runs.
  `node rational-trains/lib/skills.mjs --listing` prints that cost, and
  `node rational-trains/lib/instructions.mjs --tokens` the whole start with
  it (#2159). A description is held to `RT_SKILL_DESCRIPTION_BYTES` (600
  UTF-8 bytes, room for the pointer's `(pointer) ` label included): the check
  refuses a source over it, so a description keeps its trigger words and the
  sentence that says when not to use the skill, and the rest goes into the
  body.
- **A pointer per skill in the operator's Claude folders** (#425): a session
  lists the skills of the folder it starts in, so a checkout behind `main`
  lists old ones or none. `node rational-trains/lib/skills.mjs --pointers
  [--dry-run]` writes `<folder>/skills/<name>/SKILL.md` into `~/.claude` and
  each `RT_CLAUDE_ACCOUNTS` folder: the source's name, its description led
  by `(pointer)` (#660: the slash menu cuts a description's end, and in a
  product's own checkout the tracked copy is listed too, under the same name,
  #598) and cut on a character to `RT_SKILL_DESCRIPTION_BYTES` where another
  deployment's is longer (#2159; the repositories it reads are the body's
  steps), and a body that runs **the session's own product's skill, never another
  product's** (#660): first from `origin/main` of the dispatcher's checkout
  whose repository is the session's own (one command per repository that
  ships it, from the crontab), else the repository's own copy
  (`.claude/skills/<name>`, `rational-trains/skills/<name>` or
  `skills/<name>`), and only in a session with neither the one repository
  that ships it, or a question which one, where several do. Every pointer carries the
  marker line `<!-- rt-skill-pointer: … -->`: a `SKILL.md` without it, or a
  linked folder, is kept and named, never written over, and a marked pointer
  of a skill nothing ships any more is removed (not while a checkout cannot
  be read).
  - It runs after the machine-install step's read-back, once `dispatch.sh
    --status` reads the dispatcher as installed (before that it writes
    nothing and says the first tick will), after `train/update.mjs --machine`
    has moved the dispatcher, and in the dispatcher's tick whenever a dry run
    of it finds a pointer to write or remove: a skill added or removed, an
    account folder made since, a pointer deleted. The disk is compared, not
    a stamp of the last run, which would miss the last two (PR #518, round 1).
    So a skill merged into `main` is listed within one tick, and a skill whose text changed
    needs nothing: every pointer reads `origin/main`. Never in a car's or a
    conductor's run.

### The plugin (L1 of #1081, #1445)

`rational-trains/` is a Claude Code plugin's root: `.claude-plugin/plugin.json`
carries `name` (`rational-trains`), `version`, `description`, `author` and
`keywords`, and no component path. The marketplace's entry lists its skills:
the pointers in `plugin/skills/`, not the sources above
([What the plugin holds](updating.md#what-the-plugin-holds-2866)). They load as
`rational-trains:<name>`. `rational-trains/ci/test/plugin-1081.test.mjs`
holds the manifest's shape, and `ci/plugin-check.mjs` has the pinned Claude
Code validate and install the plugin as it ships and list every skill, in every cloud run
of the system's repository ([Checking it](plugin-ui.md#checking-it), #2547).

- **This repository never loads the plugin** while `.claude/skills/` holds
  the copies (until the move, step 9 of #1079): a session would list each
  skill twice, `train-groom` and `rational-trains:train-groom`. The plugin is
  proved from a second checkout or a scratch folder, as the test does.
- **The version follows the system's release**: each system release writes
  its `VERSION` into the manifest (`train/train-release.mjs`). It matters at
  L2, where an installed plugin stays on its version until the manifest's changes.
- **What it may do without the rest of the system** (#1081's decision): each
  skill opens with a `**Needs:**` line (its own text from the release the checkout
  runs, #2868, the folder at the checkout's root,
  `rational-trains.env`, `gh`, the journal, as that skill uses them) and, when
  one is missing, says which in one sentence and stops, before a tool runs
  into a stack trace. The tools already stop with one sentence when
  `rational-trains.env` is missing (`config.mjs`).
- **The plugin without the system** (#764, #16's decision): installed from
  the marketplace, the plugin can sit in a repository that holds no copy of
  the system. "Installed here" is a `rational-trains/` at the checkout's
  root, or the system's own repository, whose root is the system. Without
  either, only `rt-setup` works:

  | skill | without the system it |
  |---|---|
  | `rt-setup` | installs it: the line that installs `rt`, on the person's yes, then `rt setup` from that release, its dry run shown first, then the installed wizard (#2869) |
  | every other one (`train-*`, `market-evaluation`, `report-pdf`) | says in one sentence that Rational Trains is not installed here, names `/rational-trains:rt-setup` as what installs it, and stops |

  The sentence is the same in each skill's **Needs:** line, and
  `ci/test/plugin-1081.test.mjs` holds it there. The name is the plugin's
  namespaced one: without the copy, `.claude/skills/` holds no `rt-setup`. The
  bootstrap runs on Node alone (its imports are the system's own files, no
  package), so the plugin's folder runs it with nothing installed;
  `cloud-reviewer/test/setup-bootstrap.test.mjs` proves it from a plugin
  laid out as Claude Code caches one, on the empty product of
  `cloud-reviewer/test/fixtures/empty-product/`, through to the installed
  wizard's plan.
- **What travels:** a skill's links into `instructions/` and to another skill
  stay inside the folder (the test resolves every one from the scratch copy).
  Its links into `docs/` and `.github/` are this repository's pages, open in a
  checkout of it, and are the rest of the system.
- **The zip** is `git archive` of the folder: tracked files only, so no
  `rational-trains.env`, no state, no secret. The README's offline block makes
  it, unpacks it, adds the folder as a marketplace and installs from it (#2866).
- **The marketplace (L2, #762) is in:** `.claude-plugin/marketplace.json`
  at the same root names the marketplace **`rational-delivery`** (the
  methodology, the umbrella for later plugins) and lists one entry,
  `rational-trains` at `./`. Its name is never renamed once published:
  products' `enabledPlugins` keys carry it (`rational-trains@rational-delivery`).
  The test checks the entry against the manifest, and `ci/plugin-check.mjs`
  has Claude Code validate both.
- **Not in yet:** a separate marketplace repository, and Anthropic's
  directory (L6), the only one that requires a `LICENSE`.

### Where the product calls the system (the seams)

A file outside `rational-trains/` whose code names `rational-trains/` (an
import, or a script it runs) is a seam, and each is listed with its reason:

- `package.json`: the system's three test lanes and the cloud run, as `pnpm run …`.
- `<app>/vite.config.mjs` (`<app>` is the app's folder, `RT_APP_DIR`): Vitest's worker count from the lanes' shared budget (`train/lane-budget.mjs`, #964).
- `<app>/src/test/flags/flagOwnership.test.js`, `problemLoggingFlag.test.js`: the flag guard (`ci/flag-context.mjs`, #685).
- `<app>/scripts/generate-db-types.mjs`: types only when the migration ledgers agree (`quality/migration-ledger.mjs`).
- the product's AI service's `deploy.sh` and `tools/*.mjs`, under `services/`: this deployment's project, and the warehouse through the journal's seam (`lib/config.mjs`, `quality/journal.mjs`, #945).
- `tools/qa/sweep-lib.mjs`: the dev Supabase project's name (`lib/config.mjs`, #944).

A comment that only mentions a path is not a seam. Hundreds of docs and
comments do.

### Both sides' knowledge, in one place

`docs/` stays one knowledge base with one index. The system's design pages
are [train lanes](train-lanes.md), [the dispatcher](train-dispatcher.md),
[quality metrics](quality-metrics.md), [the cloud reviewer](cloud-reviewer.md),
[conductor rules](conductor-rules.md), this page, and, since #1612, the
generated [settings page](rational-trains-settings.md), [the move](the-move.md),
[the Ambulance train](ambulance-train.md), the pages of the static stage's
own checks, [rt-jscpd](static-analysis/rt-jscpd.md) and
[rt-max-lines](static-analysis/rt-max-lines.md), and, since #1643,
[a second deployment](second-deployment.md), and the
[market evaluation](market-evaluation.md) its skill runs (#2158 found both
outside the list). `rational-trains/README.md` links them, and they move with the folder when it becomes a repository
(`SYSTEM_DOCS` in `rational-trains/lib/boundary.mjs`).

**A product's static-analysis pages are its own** (the owner's decision on #86,
2026-11-02: a repository's own settings live in that repository).
[Static analysis](static-analysis.md) and its eight tool pages (depcruise,
deps, eslint, gitleaks, jscpd, knip, osv, semgrep) describe, in a product,
that product's configs and baselines, so they are no system page there: the
side check reads them as `docs/` (shared), and the system's own repository
keeps its pages of the mechanism.

**The move's break list** (#1612). The rehearsal (`rational-trains/move/rehearse.mjs`)
reads every file the move keeps for a path it leaves behind. Each page the
system linked and the move did not carry was decided once: the system's went
into `SYSTEM_DOCS` (above); the product's stay, and are cited the way the
citing file can:
- **a system design page** links the product's page by its full address on
  `main` (Release Process, Analytics, Reviewer facts, the product doctrine,
  Working in the repo, Shared code, the metrics registry, the mobile sweep and
  the end-to-end flows, whose flows and accounts are the product's): `docs/` is
  where a citation by address may stand (`names-944`'s allowlist);
- **a file under `rational-trains/`, or a skill's copy**, names the product's
  page in words (`the product's Release Process page`, with its path in a code
  span), never by address, since no file of the system names the deployment's
  repository (#944);
- **the train templates** (`.github/ISSUE_TEMPLATE/`) keep citing the
  product's pages by path, in code spans: a train's issues are the product's
  record and are filed in its repository (#1641), where the path resolves;
- **code** names no product page at all: the rules inventory finds the product
  doctrine as the page `CLAUDE.md` imports beside `AGENTS.md`, the Ambulance's
  car body names the product's text-policy template by its file name, and
  the typing report says "the product's TypeScript page".

The new repository's secret scan reads `rational-trains/.gitleaks.toml`, its
own (at its root on the day): the first product's allowlists for the system's own made-up
test tokens, with their reasons, and none of the product's. The first product's root
`.gitleaks.toml` is unchanged and still the one every scan here reads.
`AGENTS.md`, `CLAUDE.md`, `CHANGELOG.md`, `changelog.d/` and `VERSION` are
the product's: the system writes a release's entry and version into them, in
the product's words.

## A car's side, from its touches (#1039)

The issues are split the way the files are: every issue carries exactly one
side label, the product's (`RT_PRODUCT_LABEL`) or `rational-trains` (the system), so that
the system's repository of its own is one `gh issue transfer` over a label
rather than archaeology. The product's label is its `RT_PRODUCT_LABEL`
(rt#70): unset, `OLD_PRODUCT_LABEL`, the first product's; a new installation's bootstrap writes its
repository's name. `infra` and `ops` are kinds of work, not sides; the
milestone is the phase and `P1`/`P2`/`P3` the priority. Four axes, each on its
own.

**Every deployment's label is written explicitly: materialise, then require**
(#796). The label is the identity every train, car, close-out, known issue
and the Quality history is found by, so nothing relabels and no train reads
two labels:
- **Read under every switch.** `RT_PRODUCT_FACTS=off` hides every other fact;
  the label (`IDENTITY_KEYS` in `lib/product.mjs`) reads the same either way,
  so the switch back never moves a train to another label.
- **Pinned today.** The system's own repository carries
  `RT_PRODUCT_LABEL` set to the first product's label in its product file (its updater refuses it as a
  copy, `update-changes.mjs`). A copy updated across 0.7.21 has the label it
  read until then written where its product file left the key unset
  (`lib/update-migrations.mjs`, a `kept` value): the environment's
  `RT_PRODUCT_LABEL` if it set one, else the file's, else the core's fallback,
  so removing the override afterwards keeps it. An explicit label is never
  touched, and a label need not match the repository's name.
- **Refused where it would move.** Before the new copy is installed, the
  update compares the label read until now with the label it will read. Only a
  set label `RT_PRODUCT_FACTS=off` hid can make them differ; the update then
  stops naming both and where each comes from, and runs again once they agree
  (`RT_PRODUCT_LABEL` set to the label read until now, or the switch on).
- **The bridge.** `train/deployment.mjs --check` shows ⚠️ for a product file
  without the key, with the exact line to add, the label in effect now, and
  the core's fallback label still stands. Removing the fallback, so that a
  missing label is a configuration error naming the file and the key, is
  #545, not done yet. A new installation's explicit choice is #800.

**A train's record is the product's** (#1641, the owner's decision on train #1647,
option 1). A train's control issue, its close-out, its known-issues list and the
issues an Ambulance makes from them take the product's label, whatever their cars' sides
(those issues but for [the Ambulance's own rule](#an-item-found-in-a-product-is-filed-by-its-side-122)):
they are the record of the product's road (its version, its board numbers, the
journal's rows), and the product's trains still run in its repository after the
move. "Where the change lands" does not fit them, so they are not placed by it.
Until #1641 a train issue was the system's control document, labelled
`rational-trains`; that put almost every crossing link on the transfer
([The move](the-move.md#the-transfers-plan)). The filers give the label
(`known-issue.mjs`, `ambulance.mjs`, the close-out template), the
[`train-groom` skill](/skills/train-groom/SKILL.md) files a train
with it, and the two checks below read it for the train issue as for its cars;
`move/sides.mjs` relabels the issues filed before
([The sides, before the day](the-move.md#the-sides-before-the-day-1641)).

**A car's side follows where its change lands**, and the lists above already
decide that for files. `boundary.mjs` `sideOf` reads one planned touch through
them, as a plan table's `touches` cell writes it, and `carSide` a car's touches
together:

- a path from the root is placed by the lists, whether or not it exists yet
  (a car may create it): `rational-trains/` is the system's; a top-level entry
  its side in `TOP`; a file of a host's place its side in `HOSTED`, and a folder
  there the side of the files `HOSTED` lists under it, or none when they are on
  both sides (`.github/ISSUE_TEMPLATE/`);
- the system's design pages (`SYSTEM_DOCS`, named above) are the system's;
- **what both sides write into decides nothing** (`SHARED`): `docs/`, its
  system pages aside, `AGENTS.md`, `CLAUDE.md`, `README.md`, `CHANGELOG.md`,
  `changelog.d/` and `VERSION`. A tool's car that adds its line to `AGENTS.md`
  and `docs/README.md` is still the tool's: counting them would call half the
  trains' cars "both" and teach the check to be skipped;
- a bare name or a tail (`Holdings.js`, `context/UserContext.js`, as plan
  tables write them) by the tree's files it names, and only when they are all
  on one side; otherwise it is placed nowhere and the line says to write it
  from the root.

A car whose placed touches land on one side is that side's. One that lands on
**both** is not labelled twice: it is **a car that wants splitting**, along
this boundary. One whose touches decide nothing (only shared or unplaced ones)
keeps the label its planner gave it.

**A product that holds the system as a [copy](../glossary.md#system) has no system side** (#86).
Where its tree holds `rational-trains.copy`, which
`ci/copy-integrity.mjs --write` writes, `rational-trains/`
is the product's own, refreshed from the system's repository,
where the system's changes are made and released. `sideOf` then places on
the product's side every touch the lists above call the system's, so a car
that refreshes the copy beside a change of its own is one car with the product's label, never
"both"; `rational-trains.copy` itself is the product's (`TOP`). The side
check holds a car labelled `rational-trains` there, and the make-up lint
makes it a ❌. A car whose touches are inside the copy but leave
`rational-trains.copy` alone gets a `==` line naming them: an edit in place,
which the cloud run's `copy-integrity` gate fails, while a refresh rewrites
the record too. Nothing there makes a system release
([Release](/instructions/release.md)).

**A pinned product is read as a copy** (#2761). Its
[pin](../glossary.md#pin) says the
same as the record does, and wins over a record left beside it: no system
side, every car with the product's label, the pin itself the product's
(`TOP`). What differs comes from the folder, which is [laid](../glossary.md#lay):

- **A touch inside `rational-trains/` holds the car**, with a `!!` line from
  the side check, whatever else the car touches: no commit carries such an
  edit, so the change belongs in the system's repository. A bare name or a
  path's tail holds it too where only laid files have it (#2802).
- **The list of files adds the release's.** `treeFiles` of a checkout names
  the files of the folder's own manifest, where that is the pin's, so a
  finding on a bare `gate.sh` still goes to the system's side; a folder that
  is not laid, or is another release, adds none. The plan check reads a commit, so it takes
  them from the installed release the commit's pin names; where that release
  is not installed the plan is not checked, and the line says what installs it.
- **A changed pin trips the release queue's
  [tripwire](train-dispatcher.md#the-tripwire-a-risky-change-waits-for-the-owner-1980)**
  as the merge and review policy, since it replaces the queue, the tripwire
  and the defaults at once with none of them in the diff. Under
  `RT_AUTOPILOT=full` the queue compares the two releases'
  `settings.defaults.conf`, the committed copy's where the car moves from one
  or back: a guarded key that changes holds, and so does a side it cannot
  read, a release that is not installed among them. The mode is the base's
  own: its product file's line, then the defaults of the release its pin
  names, and `soft` where they cannot be read.
- **Its lines are the copy's**, in the hours' estimate, in `railgun_lines` and
  `v_pr_size`, and in the weekly report: an update is no work of the product's.

**The system's own repository is all the system's** (rt#308). Where the tree
holds `lib/boundary.mjs` at its root and no `rational-trains/` folder
(`layoutOf` reads `root`, rt#164), `sideOf` places on the system's side every
touch the tree holds or that lies under one of its own folders the lists do
not place (`train/`, `lib/`, `ci/`, `quality/`, `cloud-reviewer/`, a file a
car will make there), and `package.json`, `package-lock.json` and
`rational-trains.product.conf` with them, which `TOP` gives a product. An
analyser's config at the root, `.semgrep.yml` and `.semgrepignore`, is the
system's there even before the tree holds it: the factory measures itself as
its own product ([the owner's ruling on rt#888](https://github.com/omicron-soft/rational-trains/issues/888#issuecomment-6865551830));
in a product's repository both stay the product's. The
shared files stay shared, and a product folder the tree does not hold
(`apps/`) stays the product's. The side check holds every car labelled
with the product's label there, whatever its touches decide: "this repository is the system:
label it `rational-trains`" (rt#385), and it never names the product's label as the label a
car takes. A car with a touch on the product's side there (`osv-scanner.toml`,
`tools/qa/…`, a root file `TOP` gives a product) is held
whatever its label, the line naming those touches: they belong in a product's
repository, or they are written wrong. The release queue's note check reads the same: at the
root every car is the system's, its note `changelog.d/<issue>.md` with its
`**Change:**` line, and a car with the product's label is refused for its label, never told to
move its note to the folder it is already in. A product beside the system
reads both checks as before.

`node rational-trains/train/touches.mjs --sides --plan <file> [--labels]` is
the check: each car of the plan table in `<file>`, its touches read as the
release queue reads them, its side, and with `--labels` its labels from
GitHub. It **holds** (exit 2) a car on both sides, a car with no side label or
both, and a car whose one label contradicts its touches. A plan row it cannot
read the touches from (shorter than the table's `touches` column, or in a table
with none) makes it **unreadable** (exit 3) and names the car, with or without
`--labels`: such a car was once left out of the check entirely, and it said
clear (#1127). An empty cell, or `—`, is read: a car that names no touches. The
[`train-groom` skill](/skills/train-groom/SKILL.md) runs it on
its draft before a train is formed, and does not form the train while it
holds. With `--labels --train <T>` (#1641), on what was filed, it reads the
train issue's own label as well and holds anything but the product's label alone.

**Accepting the make-up (#1422)** is the skill's last step, run once the train
is filed: `node rational-trains/train/plan-lint.mjs --train <N> --post`. It
writes one checklist comment on the train issue and repeats the side question
for each filed car: exactly one side label is a ❌ when missing. A label that
disagrees with its touches is only a ⚠️ there, because this check holds it at
the forming. The train issue's own side label is an item of its own (#1641):
The product's label is ✅, anything else a ❌ before the go and a ⚠️ once the train has
run. The comment sits beside the effort line, priority, milestone,
board Status, stale paths, and any two cars that share a file with no
`depends on` chain between them. `signal.mjs --set-state <N> ready` refuses
while the comment shows any ❌ ([Train dispatcher](train-dispatcher.md),
"Accepting a train's make-up"). The skill side and the system side divide the
same way as for the other checks. The skill
(`.claude/skills/train-groom/SKILL.md`, the system's, by `HOSTED`) says when
to run the lint and what to do with its list. The tool
(`rational-trains/train/plan-lint.mjs`) judges plain data. It reads no issue
body of its own: `dispatch.mjs`'s `makeUpOf` reads the plan where the
dispatcher already reads it.

### An item found in a product is filed by its side (#122)

A train's record stays the product's, but what an Ambulance sends back to
the backlog, and a known issue a review found, is not a record: it is a
piece of work, and its side is the side of the files it names. **When in doubt, an item stays in the product**
(the owner, 2026-11-02): a product may be private to its owner, while the system's
repository is open to third parties, so only what is plainly the system's
goes there.

- **`boundary.mjs` `namedSide(text, files)`** reads the paths a text names
  (`namedPaths`: a path with a `/`, or a bare file name, never an
  `owner/repo#N` reference or a web address) through the same lists as
  `sideOf`, the shared and unplaced ones deciding nothing. It differs from
  `sideOf` in one way: **the copy's files count as the system's**, since
  "whose is this work" is asked of where the change would be made, and in a
  copy-holding product that is the system's repository. `system` means every
  placed path is the system's; anything else (`product`, `both`, `none`) is
  the product's.
- **The layout comes first** (#164, `layoutOf(files)`): `copy` where the tree
  holds `rational-trains.copy` or `rational-trains.pin`, `root` where the system is the repository
  itself (`lib/boundary.mjs` at the top, no `rational-trains/` folder),
  `nested` otherwise. At the root a named path the tree holds, or one under a
  top folder of the tree the lists do not place (`train/new-tool.mjs`), is the
  system's before the lists are read (`train/gate.sh`, `lib/settings.mjs`);
  anything else goes through the lists as before, so `<app>/…` is still
  the product's. There the item stays in this repository, labelled
  `rational-trains`, even with `RT_SYSTEM_REPO` set.
- **The Ambulance's backlog** (`ambulance.mjs apply`, `boundary.mjs` `itemPlace`): a
  backlog issue whose every item names only the system's files is the
  system's. With `RT_SYSTEM_REPO` set it is created in that repository,
  labelled `rational-trains`, with no milestone, its body's references written
  in full (`owner/repo#N`, `qualify` of `move/issues.mjs`), and the decision
  list and the source line say where it went (`backlog <owner/name>#N`).
  Without the setting it is labelled `rational-trains` in the product, unless
  the product holds a copy, where there is no system side and it stays
  with the product's label. In a product an item naming no file keeps its group
  on the product's side, so nothing leaves on a guess. In the system's own
  repository (the `root` layout, #2253) such an item is neutral: the items that
  name a place decide, and a group where none does keeps the product's label.
  A **car** takes the product's label in a product, relabelled at its forming
  by its touches, and `rational-trains` at the root, where every car is the
  system's. The train's own records keep their rule.
- **A known issue** (`known-issue.mjs`): with `RT_SYSTEM_REPO` set, an item
  whose place and title name only the system's files goes to the system's one
  open list "Known issues reported from <owner/name>", labelled
  `rational-trains`, its references in full; the rest stays in the train's one
  known-issues list, the product's. An Ambulance in the system's repository
  collects that list with the train-numbered ones (#164).
- **`RT_SYSTEM_REPO`** (`rational-trains.product.conf`, `owner/name` or
  `none`) is the product's to set
  ([settings](rational-trains-settings.md)), and kept as set, `none`
  included. Unset is the public source, `rational-delivery/rational-trains`
  (#1969): a new installation's system items go there. An existing one never
  reads it, since the 0.8.0 update writes `none` where it left the setting
  unset (#2001), so its items stay where they went.
- **The audit, `node rational-trains/train/side-audit.mjs [--json]`**, is
  read-only: the open issues whose one side label the places they name
  contradict, an issue with the product's label naming only the system's files or the reverse,
  the records (train issues, close-outs, known-issues lists) left out. The
  [`train-depot` skill](/skills/train-depot/SKILL.md) shows its count and its
  list (step 6).

### Two repositories, two names (#1969)

The system lives in two repositories, and the code reads each name from one
place, `lib/system-root.mjs`:

- **The public source**, `PUBLIC_SOURCE`, `rational-delivery/rational-trains`:
  the releases and their artifacts, the plugin's marketplace, the docs a
  person follows from a page or a line, the star, and a new installation's
  system items. Its earlier name, `OLD_PUBLIC_SOURCES` (#2197), stays one of
  the system's homes for `lib/plugin-refresh.mjs`, so an installation made at
  it keeps refreshing; the 0.8.3 update moves a copy's record and its
  marketplace from it to the new name, once, and a rollback moves them back.
  An explicit `RT_SYSTEM_REPO` is never rewritten. Every comparison takes the
  whole `owner/name`: the public source shares the factory's repository name
  under another owner.
- **The factory**, `FACTORY_REPO`, `omicron-soft/rational-trains`, private:
  the system's own trains and issues, its known-issues list, and every
  decision cited as `omicron-soft/rational-trains#N`. Its journal's repository
  key is its deployment's origin (`quality/bigquery.mjs` `repoStamp`), read
  from neither name.

| Use | Where | Name |
| --- | --- | --- |
| A new installation's pin or first copy, and its plugin | `train/setup/bootstrap.mjs` `DEFAULT_SOURCE`, `train/setup/bootstrap-pin.mjs`, `train/setup/steps/45-plugin.mjs` | public source |
| A reproduction's clone, when nothing else names one | `train/reproduce.mjs` | public source |
| A new installation's system items (`RT_SYSTEM_REPO` unset) | `lib/product.mjs` `systemRepo` | public source |
| The docs links a person follows | `quality/train-reviews.mjs` (the metrics page), `quality/history.mjs` (the locked tests), `train/setup/steps/95-proof.mjs` (the glossary) | public source |
| The star on the Factory Center | `train/ops/node/star-source.mjs` | public source |
| A release's commit, its tag and its artifact, from the export (#1971) | `move/publish.mjs` | public source |
| The addresses the Mac check answers from a local folder, as it installs its own release (#2680) | `ci/macos-check.mjs` `release` | public source |
| The one source a pinned release that is not installed is fetched from (#2749) | `lib/lay.mjs` | public source |
| The source of a release `RT_VERSION` names, whose skill `rt skill` prints, when it is not installed (#2864) | `train/rt-skill.mjs` | public source |
| The source a pinned product's update refuses to leave for a release that is not installed, exit 2 (#2825) | `train/update-pin.mjs` | public source |
| The one source a release must come from for another machine to fetch it, as the check before a pin and the move itself read it (#2826, #2829) | `train/pin-start.mjs` | public source |
| The system's own issues, where a train's record and its references go | `train/deployment.mjs` `SYSTEM_ISSUES` | factory |
| The rules' decisions, cited in a product's instructions | `lib/instructions.mjs` (#1294, #1578), `train/setup/templates.mjs` (#1100) | factory |
| The glossary, linked from the Factory Center's page | `train/ops/node/glossary.mjs` (#2924) | factory |
| The system's own deployment, whose update releases itself | `train/update.mjs` `receiverDeploy` | factory |
| The system's own repository, whose releases and rehearsals still use a person's login beside a GitHub App | `lib/code-host/github/doctor.mjs` (#2965) | factory |
| The 0.8.0 move of an installed copy and its marketplace | `lib/update-migrations.mjs` `SOURCE_0_8_0` | both |
| A marketplace either repository holds, refreshed as one owner's | `lib/plugin-refresh.mjs` | both |
| The blank smoke, which reads either name as no leak | `ci/system-smoke.mjs` | both |
| The factory's release published on the public source, only from the factory (#2344) | `train/queue-artifacts.mjs` `publishPublic` | both |
| Each public release recorded on the factory's release PR, in the factory's journal alone (#2607) | `quality/published.mjs` | both |

`ci/test/two-names-1969.test.mjs` lists every module that reads either
name, with its side, and fails on one it does not list, on the old
`SYSTEM_REPO`, and on either name written out in code.

An installed copy moves by its update, never by hand. The update that
crosses 0.8.0 rewrites its copy's record (`rational-trains.copy`'s `source`
line) and the plugin's marketplace (`extraKnownMarketplaces`, its repository;
the ref is the pin's) from the factory to the public source, once: the trial's
settings step applies the move, and a later update finds nothing to move.
`update.mjs --source omicron-soft/rational-trains` still reads the factory's
tags and records the factory. A rollback from 0.8.0 goes back through the
factory with no `--source`: the updater reads the move it undoes from the same
entry, takes the release before from the factory's tags, and writes the
record and the marketplace back to the factory, since the older copy knows no
public source. Its teammates' plugin moves back by hand, as the update's last
lines say, since the older refresh leaves a marketplace another repository
holds.

The move is walked on the released code too (#2089):
`ci/test/factory-era-update-1969.test.mjs` lays a product's copy from the
factory with the last 0.7 release's own `ci/copy-refresh.mjs`, updates it to
0.8.0 with that release's own `train/update.mjs`, and finds the record and the
marketplace on main moved once; the next update, from the public source, moves
nothing and reads the public source's tags alone. `ci/cloud-test.sh` packs that
release as `ci/factory-era.tgz` for the cloud run, which has no `.git`.

## Product data still inside the folder

These were the product's facts kept beside the system code that reads them,
listed here by #950 so the next step could hand them in (#1080, train #1552,
Product Facts). Each is now **handed in** (a value in
`rational-trains.product.conf`, read through `rational-trains/lib/product.mjs`),
**moved** to the product's side, or kept as an **old path** until the pilot
(#1429) has run green and the move (step 9 of #1079) is done (the owner,
2026-10-23: the trains keep running). The old paths go together with the
switch `RT_PRODUCT_FACTS`, in **#1581**, never before both of those hold.

| item | what became of it | what stays, and until when |
|---|---|---|
| `rational-trains/train/hot-files.json`, the product's files where cars met (#704) | **moved** to `.rational/hot-files.json`, read by the queue as `RT_HOT_FILES` (#1550) | the old copy, read only under `RT_PRODUCT_FACTS=off` (`OLD_PLACES`): old path, #1581 |
| `rational-trains/ci/static/baseline/*.json`, the ratchet's counts of the product's findings | **moved** to `.rational/baseline/`, read by `ratchet.mjs` as `RT_STATIC_BASELINES` (#1550) | the old copy, as above: old path, #1581. The system's own counts, `ci/static/system-baseline/` (`rt-jscpd`, `rt-max-lines`, #1256) with their configs, are the system's and stay; those two tools still run the jscpd and ESLint the app installs, like every tool of the stage |
| `rational-trains/ci/test-runner.Dockerfile` installed the workspace filtered to the app's package, and `runner-tag.mjs` read the workspace's `apps/` and `packages/` manifests | **handed in**: `RT_INSTALL_FILTERS` (#1546, the first product's value #1550). `runner-tag.mjs` reads the workspace from `pnpm-workspace.yaml`, not from folder names, and renders the filters into the Dockerfile the build is given; since #1936 that Dockerfile names no product and pins no pnpm (pnpm from the product's `packageManager`) | `OLD_INSTALL_FILTERS` and its note in `runner-tag.mjs` (#1936), the first product's selectors under `RT_PRODUCT_FACTS=off`, written as its image always had them so its tag holds: old path, #1581 |
| `rational-trains/ci/test/e2e.test.mjs` and `sweep.test.mjs` tested the product's `tools/qa/` code | **moved**: the `tools/qa/`-only parts are in `tools/qa/test/`, the product's `qa` lane (`RT_TEST_LANES=qa=test:qa`, #1547, #1550) | the copies here: old path, #1581 |
| the product's commands: pnpm, Vitest and its JSON report | **handed in**: `RT_TEST_COMMAND`, `RT_TEST_REPORT`, `RT_TEST_LANES` (#1547; `none` reads "no tests ran", never a crash) | nothing |
| the release named the product's files itself | **handed in**: `RT_VERSION_FILE`, `RT_VERSION_MANIFEST`, `RT_NOTES_CHANGELOG`, `RT_NOTES_CLIENT`, `RT_NOTES_GENERATE`, `RT_NOTES_GENERATED`, read by `release-files.mjs` (#1548; the first product's page `release-process.md`) | `OLD_RELEASE_FILES`, the record of the first product's files an unset key reads: old path, #1581 |
| the release checked What's new against the app's doctrine word list | **handed in**: `RT_RELEASE_TEXT_CHECK`, a module whose `check(text)` returns the forbidden uses (#1549; the first product's module `releaseTextCheck.js`, #1550; the first product's page `release-process.md`) | `OLD_TEXT_CHECK`, `WHATS_NEW` and the inline check's refusal in `train-release.mjs`, and the two tests that compare it with the handed-in one (`release-pr-checks`, and #1550's test): old path, #1581 |
| `quality/tile-check.mjs` read the app's analytics source | **handed in**: `RT_ANALYTICS_SOURCE` (#1549, #1550; the first product's page `analytics.md`) | `OLD_ANALYTICS_SOURCE` and its usage line: old path, #1581 |
| the database's places: `quality/migration-ledger.mjs`, `quality/human.mjs` and `quality/project-fields.mjs` read the first product's Supabase migrations and functions folders, and `ci/static/osv.mjs` its Edge and Pages Functions as `IMPORT_ROOTS` | **handed in**: `RT_MIGRATIONS_DIR`, `RT_FUNCTIONS_DIR`, `RT_IMPORT_ROOTS` (#1596; the first product's values #1599) | `OLD_DATABASE` in `lib/product.mjs` (read by all three) and `OLD_IMPORT_ROOTS` in `osv.mjs`: old path, #1581 |
| the tile check's other sources: the landing page's source in the site's folder, and two catalogue lines naming the MCP Worker's and the Pages Function's senders | **handed in**: `RT_ANALYTICS_LANDING` and `RT_ANALYTICS_ELSEWHERE`, a JSON file of the events sent elsewhere (#1596; the first product's values and file #1599) | `OLD_ANALYTICS_LANDING` and `OLD_SENT_ELSEWHERE` in `tile-check.mjs`: old path, #1581 |
| production and the previews: `quality/prod-verify.mjs` waited for the first product's address and read its Pages project's builds, `train/preview-verify.mjs` listed that project's previews, and the `live` readers and the two views compared a live's detail with that project's name | **handed in**: `RT_PRODUCTION_URL` and `RT_PREVIEW_PROJECT` (#1640; the first product's values #1646), read through `production()`, `previewProject()` and `isProductLive()` in `lib/product.mjs`. SQL cannot read the facts, so every product's own live is written as `<project> (production)` (`PRODUCTION_MARK`), a deployment that names itself (`RT_DEPLOYMENT`) and another product's first deployment alike, and `v_cars.sql` and `v_trains.sql` read that mark; only the first deployment's app (`OLD_PRODUCTION.project`, no `RT_DEPLOYMENT`) is written as before | `OLD_PRODUCTION` in `lib/product.mjs`, and the views' arm for the first deployment's project (`detail` equal to `OLD_PRODUCTION.project`, since its rows carry no mark): old path, #1581 |
| the weekly report's areas: `report/queries.sql` put `tools/qa/` on the product's side by name | **handed in**: `RT_REPORT_PRODUCT_FOLDERS`, rendered into query 8 as `{{product_folders}}` (#1596; the first product's value #1599) | `OLD_REPORT_PRODUCT_FOLDERS` in `lib/config.mjs`, which renders it: old path, #1581 |

### The dry check (#1551)

`rational-trains/ci/test/dry-check-1080.test.mjs` reads every file under
`rational-trains/` and fails on a line that names a first-product path, except through
`rational-trains/lib/product.mjs`. A first-product path is read from the tree, never
written in the test: every folder one level inside a product folder of `TOP`
(the app's folder, `tools/qa`, `supabase/migrations`, the AI service's folder, …; the
shared `docs/` and `changelog.d/` and the hidden folders aside), and the scope of
every scoped `package.json` outside the folder (`@acme/`). Both forms count: as
written, and as a regex literal writes it (`apps\/web` for `apps/web`). A comment in a file of
code is never a hit (`//`, `#`, `*`, `/*`, SQL's `--`, a trailing ` // …`): it
says where a fact came from, and nothing runs it.

What remains is in `rational-trains/ci/test/dry-check-allowlist.mjs`, each entry an
argument with its kind, in the manner of `names-allowlist.mjs` (#944):

- **fixture**: the system's tests (`cloud-reviewer/test/`, `ci/test/`) and the
  PR-size and railgun self-checks build made-up trees with the first product's shapes. A
  test folder's entry never covers an **import** of the product's real code:
  each such test has an entry of its own.
- **schema**: the journal's BigQuery column descriptions (`quality/schema/`).
- **record**: the #986 backfill's evidence.
- **boundary**: `boundary.mjs`'s `SEAMS`, whose job is to name the product's
  files that call the system.
- **old path**: every item of the table above that stays, each naming #1581.
- **couples** and **prose**: what this train did not hand in, each naming
  #1582 (below). None is left: #1596, #1597 and #1582 itself handed in or
  moved every one, so a line of the instruction files or the skills that names
  a first-product path fails the check again.

An entry that covers nothing fails the test, so each goes when its reason
does, and #1581 empties the old-path ones. Shown once on #1551's car: a line
`export const PLANTED_1551 = '<the app's folder>/src';` added to
`rational-trains/train/touches.mjs` failed the check, naming that line; then it
was taken out.

### What still couples (#1582)

The dry check found places the train did not hand in. Each is an allowlist
entry naming **#1582**, which hands them in or moves them (split at the forming
of train #1595: items 1–3 are #1596, items 5–6 #1597, item 4 stays #1582).

**Handed in by #1596** (items 1–3), each an optional fact in the table above,
its literal kept as an old path naming #1581 (the table of "Product data still
inside the folder"): the database's places (`RT_MIGRATIONS_DIR`,
`RT_FUNCTIONS_DIR`, `RT_IMPORT_ROOTS`), the tile check's other sources
(`RT_ANALYTICS_LANDING`, `RT_ANALYTICS_ELSEWHERE`), and the weekly report's
areas (`RT_REPORT_PRODUCT_FOLDERS`). Their `couples` entries are gone. The first product's
values are written in #1599, each the old literal, so the path is unchanged.

**Handed in by #1597** (items 5–6), with no new key: the release files #1548
already declares.

- **The system's test of the product's code moved to the product's side.**
  The second-visit flow's bounded wait (#1004) is tested in the product's `qa`
  lane (`tools/qa/test/second-visit.test.mjs`, #1598). `closeout-1004.test.mjs`
  no longer imports `tools/qa/`, and its `couples` entry is gone. The
  case's old copy sits with the other old copies in `ci/test/e2e.test.mjs`
  (old path, #1581). With the facts off the `qa` lane does not run, and the old
  copy runs instead. `fallback-1080.test.mjs` now also reads **dynamic** imports
  (`await import('…')`) on both sides. The lane's copy was a dynamic import, and
  a check that read only static ones would not have seen that the lane tests it.
- **The bare file names** (the known issues of train #1552, #1575), each read
  through `train/release-files.mjs`: `train/watch/train-status-brief.mjs` reads
  main's version from `RT_VERSION_FILE` (`mainVersionPath`), and so does
  `train/plan-check.mjs` (`gitRepo`'s `versionFile`, with its reasons naming that
  file). `quality/railgun.mjs` and `quality/pr-size.mjs` build their `release`
  class from the product's release files, matched by their last part:
  `RT_NOTES_CHANGELOG`, `RT_VERSION_FILE`, `RT_NOTES_GENERATED` and
  `RT_NOTES_CLIENT` (`releaseNames`; the version manifest is code). Unset, or
  under `RT_PRODUCT_FACTS=off`, each reads the first product's files and gives today's
  patterns byte for byte.

**Said through the facts, or moved to the product's side, by #1582** (item 4):
the system's instruction files and skills, each line judged by which side it
belongs to. Their `prose` entries are gone.

- **Said through the facts:** a line that tells a session what the system does
  with the product's file names the fact. `instructions/cloud-tests.md` gives
  the product's lanes as `RT_TEST_COMMAND` (in `RT_APP_DIR`) and
  `RT_TEST_LANES`, beside the system's own `test:reviewer` and `test:ci`;
  `instructions/release.md` the derived manifest as `RT_VERSION_MANIFEST` and
  the two notes as `RT_NOTES_CHANGELOG` and `RT_NOTES_CLIENT` (and `VERSION` as
  `RT_VERSION_FILE`); the `train-polish` skill the client's notes the same way,
  and the app's `.env` as the one in the folder `product.mjs appDir` prints;
  the `train-weekly-report` skill What's new as `RT_NOTES_CLIENT` and the
  report's product folders as `RT_REPORT_PRODUCT_FOLDERS`. Each line says how
  to read the value (`node rational-trains/lib/product.mjs --show`, `--fact
  <key>`), and `rules-inventory-1423.test.mjs` fails a name the settings loader
  does not know.
- **Moved to the product's side:** the first product's commands by name went to the
  product doctrine, the first product's page `product-doctrine.md`, which every session loads: the
  app's test lanes (`Running and testing the app`), and a new section,
  Releasing the first product,
  with the release files by name (`VERSION`, the derived `package.json`,
  the client notes file) and the two deploys by hand, the AI service's `deploy.sh` and the
  sign-in mails' push. `instructions/migrations.md` keeps the system's half: a
  service or a template the product deploys by hand is a person's step, in
  manual mode. The rules inventory moved those two lines' homes to `doctrine`.
- **Neutral samples:** the `train-groom` skill's example of a car's touches is
  a file and a folder of the system's own.

What still couples:

- **The journal's SQL views** (`quality/views/railgun_lines.sql`,
  `v_pr_size.sql`) still classify by the first product's release file names.
  `PATH_CLASSES` and `SIZE_CLASSES` keep those patterns as the old path, and the
  views' self-checks (`railgun-check.mjs`, `pr-size-check.mjs`) compare the
  views against them. A view reads the journal's history, and nothing fills a
  product's names into its text at deploy time. Another product's journal
  therefore counts its own release files as code there, though the live figures
  (`pathClass`, `sizeClass`) do not. Filed as **#1943**, with the other readers
  of the release files' bare names (below).

### The first product's values, not only its paths (#1925)

The dry check looks for the first product's **paths**. The version line,
`TRAIN_LINE = [0, 5]` in `train/versions.mjs`, passed it, because the leak was
a **value**. The second deployment met it when rd#92 released as v0.5.0.0.
#1925 went through the system's code (tests and comments aside) for the first product's
values: version lines, release file names, the first product's names, its time zone, its
cloud region, and the sizes chosen for its suite. Each value found is now an
entry of `PRODUCT_VALUES` in `rational-trains/lib/boundary.mjs`, with every
file that writes it and the issue that moves it to the product's side or makes
it a deployment setting (for an old path, #1581). Since #448 there is no
**kept** entry: what the old list kept is either the system's own (`VERSION`,
`CHANGELOG.md`, `Phase 1`, dropped) or a line of [the taboo debt](#the-taboo-gate-448),
which says where a product's name is written at all.

`boundary-950.test.mjs` fails when a named place stops writing its value: take
it off the list. A value counts only as a whole token (`OLD_PRODUCTION.project` is not
the same name with a suffix), and in its regex-escaped form too (`CHANGELOG\.md`). The list,
with `MOVED_VALUES`, is what the blank-product smoke (#1926) looks for. When an
issue moves a value, its entry loses that place.

| value | decision | where, and why |
|---|---|---|
| `[0, 5]` (`TRAIN_LINE`) | moved by **#1924** / **#1927** | The first product's version line as the system's default. Gone from `versions.mjs` (#1924): the key, `RT_VERSION_LINE`, is the system's and has no default; the value, `0.5`, is the first product's product file's (#1927) |
| the operator's time zone | moved by **#68** | the operator's time zone no longer cuts the journal's days or labels the comments' times from the code: every reader takes `RT_TIME_ZONE` (`UTC` by default; the first product's product file and this repository's own name the operator's zone), the views and `report/queries.sql` write `'{{time_zone}}'`, which `config.mjs` renders, and a comment names the zone it is in ("times in UTC"). `PRODUCT_VALUES` files no `Warsaw` any more, and the taboo scan (#448) finds the zone on no line it reads: only the views' fixtures (`check-views/fixture.mjs` pins the zone their days were written for) and the #986 backfill hold it, both outside what it reads |
| `europe-central2`, its registry host `europe-central2-docker.pkg.dev`, `E2_HIGHCPU_32`, the previews' host name | moved by **#69** | the region and the test build's machine are deployment settings, `RT_GCP_REGION` and `RT_TEST_MACHINE`: every script and reader takes them from the loader, the build configs render `{{region}}` and `{{test_machine}}`, the test builds hand `RT_GCP_REGION` to their worker, and a build minute's price follows the machine and the region (`ci/build-times.mjs`; a region with no known rate prices nothing). The system's defaults stay `europe-central2` and `E2_HIGHCPU_32`, so the first product needs no step; the wizard asks a new installation for its region and proposes `E2_HIGHCPU_8`. The usage lines say `<preview-url>`. `PRODUCT_VALUES` files none of the four any more |
| `OLD_PRODUCT_LABEL`, the product's side label (`SIDE_LABELS.product`, `plan-lint.mjs`'s messages), the product's site (`quality/reviews.mjs`), the tile check's sentence that named the first product a web app (`quality/tile-check.mjs`) | moved by **rt#70** | the side label is a product fact, `RT_PRODUCT_LABEL`: `SIDE_LABELS.product` is a getter, so no tool reads it at import, and every reader (the deployment check's labels, `touches.mjs`, `plan-lint.mjs`, `ambulance.mjs`, `known-issue.mjs`, the proof and canary steps, the Quality history) takes it when it files or checks. Unset reads `OLD_PRODUCT_LABEL` (kept), so the first product and rational-delivery keep their label and their make-up lint; bootstrap writes a new installation's repository name into its starter product file and into its copy of the close-out template, whose front matter cannot read a setting. A review's link hosts take the product's production from `RT_PRODUCTION_URL`, and the tile check says why `$screen` never comes in product-neutral words |
| the first product's board id (`board-id.mjs`) | moved by **#470** | The first product's board, pinned only with `RT_DEPLOYMENT` unset. Gone: every deployment's board is the one its `RT_BOARD_NUMBER` names, read from GitHub once a process (`boardIdFor`), the first's too |
| `VERSION`, `CHANGELOG.md`, the client notes file, `changelog.generated.json` outside `release-files.mjs` | filed **#1943** | `car-report.mjs`, `watch/rt-version.mjs` and `run-tests.sh` read the first product's file; `diff.mjs`, `human.mjs`, two views and `report/queries.sql` classify by its names; `release-queue.mjs`, `plan-check.mjs`, `plan-lint.mjs` and `versions.mjs` say them |
| the owner's name (`OLD_LIST_NAME_496` in `train/ambulance.mjs`) | filed **#496** | The first product's owner by name. Gone from the system's output (rt#471): the decision list, the dispatcher's lines, the gate's weekly note, the settings page, the prompts and the journal's `owner` value (`owner`, the role) say "the owner". Kept for one release only as the decision list's old heading, which `madeBefore` and `isAmbulanceMade` match back beside the new one so a re-run over an old list files no duplicate. The go's parse never read the name (rt#70): a train issue whose go heading names the owner by name reads as before |
| the four cache names of `OLD_CACHES` (in `lib/files.mjs`) | filed **#496** | the caches' names before `rt-<what>[-<deployment>]` (#453, the fix of #1680): read while a machine has only the old folder, for one release |
| `OLD_MACHINE_NAMES.dir`, `OLD_MACHINE_NAMES.watchdog`, `OLD_MACHINE_NAMES.socket`, `OLD_MACHINE_NAMES.dispatcher` (`OLD_MACHINE_NAMES` in `lib/settings.mjs`, and `dispatch.sh`, `notify.sh` and `train-watch` in shell) | filed **#496** | the machine's settings folder, watchdog units, tmux socket and dispatcher worktree before `rt-*` (#494): read beside the new names for one release, while the update's machine step moves the folders and leaves a link at each old name ([The machine's own names](machine-state.md#the-machines-own-names-494)) |
| `OLD_PRODUCTION`'s project and address, the release files in `product.mjs`, `release-files.mjs`, `train-release.mjs` and the views' live arm | filed **#1581** | the old paths of the table above |
| the views' fixtures, the journal's descriptions, the #986 backfill, `OLD_WORKTREE_PREFIX`, `OLD_CLOUD_NAMES.runnerRepository`, the coverage job's old name, `RESERVED_DEPLOYMENTS`, `move/issues.mjs` | in the taboo debt (#448) | once kept here; now each line is a debt entry naming the car that clears it, or outside what the scan reads (the backfill and `quality/check-views/`). The blank smoke still looks for the operator's city, the first product's name, its worktree prefix, its runner repository, and its probe and coverage jobs' names, each a `MOVED_VALUES` entry (`lib/boundary.mjs`) with the key that replaced it |
| the word for a quotient in `quality/pr-size.mjs` | the taboo gate's one exception | the word, not the name: the estimate-to-actual figure of a car's size, excepted by its exact lines in the factory's patterns |

`boundary.mjs`'s value check does not read itself, because naming the product is
the job of its lists; the taboo scan reads it, and its lines are debt. Its side
labels name no product: the product's is `RT_PRODUCT_LABEL`, read when asked (rt#70).

## The taboo gate (#448)

The owner's rule (#842): a hard reference to a product in anything the system
ships is a P1 defect, comments and instructions included. `lib/taboo.mjs`
enforces it for every line kind: exec, comment, a JSON `"description"`, and
prose (`.md`, `.txt`).

- **What it reads** is what the copy ships, as `ci/copy-refresh.mjs` lays it
  (no `REPOSITORY_OWN` entry, no `test/` path), plus the three templates
  bootstrap installs, read in `.github/ISSUE_TEMPLATE/` and never again in
  `train/setup/templates/` (a release's copy of them), each as the copy ships
  it: the side label bootstrap writes into a product's templates (`labels:`,
  `side label`, `--label`) is read back as the shipped text has it, so a
  product's own name pattern never fails on it (#644). Left out, each with its
  reason (`EXCLUDED`): `CHANGELOG.md` and `changelog.d/` (history),
  `quality/backfill/` and `quality/fixtures/` (evidence) and
  `quality/check-views/` (the views' self-check fixtures).
- **No product pattern ships.** The factory's regression patterns are a test
  fixture, `ci/test/fixtures/taboo/patterns.json`: the census's G1-G6 and G10
  (#433) and the bare identity, `OLD_PRODUCT_LABEL`, as a word, with its one exception by
  line and content, the same word as the mathematical quotient of `quality/pr-size.mjs`. A
  product adds its own with `RT_TABOO_FILE`, a JSON file outside the copy
  ([settings](rational-trains-settings.md)); a file the copy ships is refused.
  An exception names its pattern by id alone, so **every id is one file's**
  (#644): two pattern files sharing an id are refused, and so is a product
  pattern under an id the shipped debt holds (`G1`-`G6`, `G10`, `word`), which
  would judge the factory's entries and rewrite the copy's debt.
- **The debt** (`lib/taboo-debt.generated.json`) is the census of what the
  naming cars of 0.7.18 left: each line by its file, its pattern and the hash
  of its trimmed text (so the debt names no product itself), its kind, its
  count and the car that clears it (#451, #452, #469, #496, or #545 for what no
  open car holds yet). A line is never placed by its number, so a moved line
  is the same line.
- **It only falls.** Every hit must be in the debt, as many times as it is
  there: a new line, a copy of a debt line elsewhere, or a debt line rewritten
  to another value under the same count, fails. A debt line gone fails too,
  until `node rational-trains/lib/taboo.mjs --patterns <file> --write` lowers
  it; `--write` keeps each entry's car and refuses an addition.
  `ci/test/taboo.test.mjs` runs the scan in the system's `ci` lane, holds the
  debt to the census in every kind, and seeds a violation of each kind.
- `node rational-trains/lib/taboo.mjs --patterns <file> --list` prints every
  hit with its line, pattern and kind.

## Falling back (#1553)

The owner, 2026-10-23: *«нельзя сломать то, что есть сейчас, если честно, я тогда
останусь без рук»*. So the way back from the product's facts is **proved, not
assumed**, and written down as the words the owner says, so that every session reads
them the same way.

**What proves it.** `rational-trains/ci/test/fallback-1080.test.mjs`
compares, for **every** fact key and both calibration keys, the old path its
reader takes (with the key unset or with `RT_PRODUCT_FACTS=off`) against what
the first product's value in `rational-trains.product.conf` gives. The test has one row per
key, and a key registered without a row fails it. A value planted wrong is named
by its key, for every key the file holds:

- **the runner:** the Dockerfile's own install line against `RT_INSTALL_FILTERS`. The selectors are the same, so the image and its tag are the same either way;
- **the tests:** run-tests.sh's unset branch (`pretest`, then `vitest run`) against the app's `test` script and its `pretest`; Vitest's JSON report against `RT_TEST_REPORT`. The QA lane (`RT_TEST_LANES`) is the exception that needs a different check. Off, the lane does not run, so every QA module it tests must also be tested by the old copies in the system's `ci` lane (imports read static and dynamic, #1597);
- **the release:** `OLD_RELEASE_FILES` against the six release keys. The text check (`OLD_TEXT_CHECK`, the doctrine's two modules) is compared against the modules the first product's `releaseTextCheck.js` reads, and on the same texts the two give the same answers;
- **the checks:** `OLD_ANALYTICS_SOURCE` against `RT_ANALYTICS_SOURCE`, `OLD_ANALYTICS_LANDING` against `RT_ANALYTICS_LANDING`, and `OLD_SENT_ELSEWHERE` against the events of the file `RT_ANALYTICS_ELSEWHERE` names (#1596);
- **the database:** `OLD_DATABASE` against `RT_MIGRATIONS_DIR` and `RT_FUNCTIONS_DIR`, and `OLD_IMPORT_ROOTS` against `RT_IMPORT_ROOTS` (#1596);
- **the report:** the query 8 arm `OLD_REPORT_PRODUCT_FOLDERS` renders against the one `RT_REPORT_PRODUCT_FOLDERS` renders (#1596). The car's own identity (`RT_CAR_TOKEN_FILE`) is local, and a committed line naming it is refused;
- **the deploys:** `OLD_PRODUCTION` against `production()` given `RT_PRODUCTION_URL` (the address and the proof), and against `previewProject()` and the product's own live detail given `RT_PREVIEW_PROJECT` (#1640);
- **the calibration:** the old hot-files registry must list the same files as `.rational/hot-files.json`, so a change to one is copied into the other until #1581. The old baselines must be **no stricter** than `.rational/baseline/`: the same tools, a mode no stricter, and every rule either side names (held or
`reportOnly`) allowed at least as much as the first product allows it. A car or a release lowers a count in `.rational/` only, and that stays allowed, because the switch off never fails a run that passes with it on.

**Each «откати факт …» is a case of its own** (#1588). Every comparison reads
the reader's effective value (`runner-tag.mjs` for the runner, the release's
`loadReleaseFiles()` for the release keys), not the line itself, so a deleted
line is its old path and agrees by construction. Before, the drill read a
deleted line as drift, which meant the documented rollback could never get its
green cloud run. The test deletes each rollback's lines below (and all of them
together) from a scratch copy of the product's file and holds that nothing
drifts. Every fact the file holds belongs to exactly one of them, and
deleting only one of the generator's two lines is named as what it is: half a
fact, refused.

Shown once on the car: `RT_ANALYTICS_SOURCE` set to the app's `src/pages` written into the
committed file failed the test with `analyticsSource`: the old path reads
the app's `src`, the first product names its `src/pages`. Then the file was restored from a
copy. The drill itself ran once with the switch off, and its PR (#1553's) links
both runs: a full cloud run, green, whose report says `Product facts off`, and the
release's dry runs, the same with the switch off and on. The first run with
the switch off was red, and the cause was not a reader. Three of the system's
own tests took the switch to be on: `product-facts-1545`'s shell case, and
`settings-readers-1442`'s two checks of where the calibration is read from. So
«выключи Product Facts» would have been confirmed by a red run. Those tests now
pin the switch or follow it, and a lane may run under either setting.

**The three phrases, and what a session does on each:**

| The owner says | what it is | what a session does |
|---|---|---|
| **«выключи Product Facts»** | the switch, the first and cheapest step; nothing is merged | `RT_PRODUCT_FACTS=off` in `rational-trains.env` (the local level: the primary checkout's file, read by every worktree), which is a person's step or a manual-mode session's. Then one cloud run (`rational-trains/ci/cloud-test.sh`) to confirm: the wrapper prints `== product facts OFF`, and the report's header says `Product facts off`. `node rational-trains/lib/product.mjs --facts` answers `off`. **«включи Product Facts»** takes the line out (or sets `on`), with one cloud run again. |
| **«откати факт …»** (раннера / тестов / релиза / проверок / базы / отчёта / выкладки) | one fact back to its old path, for good | one small PR **straight into `main`**, outside any train and outside the release queue, that deletes that fact's lines from `rational-trains.product.conf`: the runner's are `RT_PRODUCT_ADAPTER` (#1935), `RT_INSTALL_FILTERS`, `RT_INSTALL_COMMAND` (#604), `RT_RUNNER_DOCKERFILE` and `RT_INSTALL_INPUTS` (#457), `RT_PREPARE_COMMAND` and `RT_PREPARE_OUTPUTS` (#456), which go together; the tests' are `RT_TEST_COMMAND`, `RT_TEST_REPORT`, `RT_TEST_LANES`, `RT_APP_ENV_SECRET` (#1694) and `RT_SWEEP_BUILD` (#1937); the release's are `RT_VERSION_FILE` to `RT_NOTES_GENERATED`, where `RT_NOTES_GENERATE` and `RT_NOTES_GENERATED` are one fact and go together, because one without the other is refused; the checks' are `RT_RELEASE_TEXT_CHECK`, `RT_ANALYTICS_SOURCE`, `RT_ANALYTICS_LANDING` and `RT_ANALYTICS_ELSEWHERE`; the database's are `RT_MIGRATIONS_DIR`, `RT_FUNCTIONS_DIR` and `RT_IMPORT_ROOTS`; the report's is `RT_REPORT_PRODUCT_FOLDERS` (#1596); the deploys' are `RT_PRODUCTION_URL` and `RT_PREVIEW_PROJECT` (#1640). Before the merge, a cloud run on the PR, green. The PR takes the next manual version (`versions.mjs next --manual`) and its two notes, like any release into `main`. |
| **«откати Product Facts целиком»** | the whole train back | the train is one merge into `main`, so one PR with `git revert -m 1 <the train's merge>`, **outside the queue**, with a cloud run green before the merge. The system is then back at the release before it. |

**Why the last two bypass the queue:** a broken release path must not be needed
to release its own fix. The queue, `train-release.mjs` and the cloud run's
readers are what the facts feed, so the way back cannot depend on them working.
The cloud run still gates the merge, because the readers it runs with an unset key
are the old paths.

The calibration keys are not facts. Deleting `RT_STATIC_BASELINES` sends the
ratchet back to its old folder. Deleting `RT_HOT_FILES` leaves the queue with no
hot files, which only marks overlaps. For both, the way back is the switch.

## What a person re-installs

The installed watchdog, the dispatcher's crontab line, the train dashboard's
link in `~/bin` and the daily coverage build's schedule were each made from
the old paths. #950's **Manual step 2** has the exact commands, in order, with
their checks and their undo; [train lanes](train-lanes.md#installing-the-watchdog-between-trains-by-hand)
and [the dispatcher](train-dispatcher.md#installing-it-the-owners-step-after-707s-release)
say the same in their own sections. `dispatch.sh --status` names a crontab
line from before the move (`!! the crontab line does not run …`).
