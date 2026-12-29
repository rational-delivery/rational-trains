# A second deployment: standing one up, and the check that says it is complete

> **Status:** built · **Issue:** #1643

Plan A′ on the first product's issue 1079 runs the trains for a
second repository on this machine before the code moves: a cart in `rational-delivery`, then one in
`rational-trains` itself (the first product's issue 1429). Train
#1647 built what such a deployment needs, one car at a time; this page puts it in one place (#1643), in the
order it is done, and `rational-trains/train/deployment.mjs --check` reads it back.

**The standing rule** (#1079): the first product is the **first deployment**, `RT_DEPLOYMENT` unset, and for it every name,
key, path and row is what it was before train #1647. Everything below that takes a deployment's name exists only
for a deployment that sets it.

## The check

```bash
node rational-trains/train/deployment.mjs --check              # this checkout's deployment
node rational-trains/train/deployment.mjs --check --root DIR   # another checkout, with this checkout's code
node rational-trains/train/deployment.mjs --labels [--root DIR]
```

- One line per item, grouped as below: **✅** in place, **❌** missing or wrong (with the setting or the step it
  needs), **➖** not this deployment's: what only a named deployment needs, such as the journal's repo column,
  is never a failure of the first deployment's check, and its line says when it is needed. Exit 1 on any ❌.
- **Never a value.** Not the project, the dataset, the repository, a topic, a token: a reader's words that quote
  one (gcloud names the project it refused) have it replaced by its variable's name.
- **It only reads.** It creates no Google Cloud resource, no secret, no label, no milestone and no token: a
  missing one is a person's step. `--labels` prints the `gh label create` and milestone commands for what is
  missing, for a person to run; it runs none of them. (The issue first had `--labels` make them; the train's
  authority grants no creation, so it prints them.)
- **`--root DIR`** checks a scratch clone of the next deployment's repository with a draft
  `rational-trains.env` and product file, before any of the system's code is there: its settings, its product
  file, its origin and its machine state are `DIR`'s; the code it checks for (the cloud builds' configs) is
  this checkout's.
- An item that needs a setting that is not there (the board's items without `RT_BOARD_NUMBER`, the journal's
  without `RT_GCP_PROJECT` and `RT_DATASET`) says `needs … first` and reads nothing.

**What it printed on 2026-10-25.** In the first product's checkout: `23 ✅, 0 ❌, 3 ➖` (the journal's repo column and the
views' key, train #1647's manual tail; and #1658, a second deployment's precondition). In a scratch clone of
`rational-delivery` with a draft env (its name and repository only): `7 ✅, 19 ❌`, every missing item named. Later
that day, with train #1647's manual tail applied and #1658 built, the first product's checkout read `26 ✅, 0 ❌, 0 ➖`.

## 1. The checkout and its `rational-trains.env`

A checkout of the deployment's own repository on this machine, beside the first product's, with the system's code in it
(until the move, a checkout that carries `rational-trains/`). Its `rational-trains.env`, from
`rational-trains.env.example`, `chmod 600`:

| setting | what | the check |
|---|---|---|
| `RT_DEPLOYMENT` | the deployment's short name, lowercase letters, digits and `-`, from a letter (`rational-delivery`); **never `OLD_PRODUCT_LABEL`**, reserved since its worktree prefix would be the first product's own `OLD_WORKTREE_PREFIX` (#1674). **Only this file or the environment** may set it, never `~/.config/rt-train/`, which every deployment on the machine reads ([Train dispatcher](train-dispatcher.md#two-deployments-one-bucket-1635), #1635) | set: a named deployment |
| `RT_REPO_OWNER`, `RT_REPO_NAME` | the repository, written in the file: a named deployment never takes them from the remote alone | the checkout's origin is that repository |
| `RT_BOARD_NUMBER` | its own Projects board, owned by `RT_REPO_OWNER` (section 3), or `none` or unset: no board, Train Guard's facts read from the journal | set, `none` or unset |
| `RT_GCP_PROJECT`, `RT_DATASET` | the first deployment's, for one journal of every deployment keyed by repository ([Quality metrics](quality-metrics.md#one-journal-keyed-by-repository-1638), #1638); or the deployment's own dataset, its views made only where no row lacks `repo`; or `RT_GCP_PROJECT=none`: no Google Cloud, a SQLite journal | set, or `none` |

`node rational-trains/lib/config.mjs --check` checks the rest of the file, group by group; `--show` prints where
each name came from. What the name changes, each built in one place and each the first product's as before when unset:

- the lane leases, `lanes/<deployment>/<k>.json` in the shared bucket (#1635);
- the dispatcher's state folder `~/.rational-trains/deployments/<deployment>` (`~/.gstack/…` while an older
  system's state is still there), its tmux socket, worktree, logs, crontab
  tag and the watchdog's units (#1636, [Two dispatchers on one machine](train-dispatcher.md#two-dispatchers-on-one-machine-1636));
- the machine-local caches `~/.cache/rt-<what>-<deployment>` (reviews, cloud-test, cloud-e2e, quality; #453), the dispatcher's settings file
  `~/.config/rt-train/dispatch-<deployment>.env` (`notify.env` stays shared), a push's title, the cloud test
  report's heading and train-watch's socket, beats and header (#1637);
- the journal's `repo` stamp on every row it writes (#1638), inside the cloud builds as well: each build runs with
  the name its launcher hands in (#1658);
- the rows the journal's readers read: their own repository's alone, a PR, car issue or train number being its
  repository's (#1658, [Quality metrics](quality-metrics.md#the-readers-by-repository-1658));
- a car's worktree, `<deployment>-wt-<car>`, by which its session cost is found
  ([Quality metrics](quality-metrics.md#the-worktree-prefix-per-deployment-1644), #1644);
- the Gemini job's `REPO` for each of its runs (#1645, [Cloud reviewer](cloud-reviewer.md#each-run-names-its-repository-1645)).

**Shared on purpose**: the usage cache (the one subscription's windows).

**The release queue's lock is per repository and target** (#2824), so two deployments' releases run side by side. Until
then one lock served the whole machine, the owner's decision on train #1647. A deployment still on an older release takes
`~/.rational-trains/release.lock` alone, and its releases and every other one here run one after the other until it
updates ([Train dispatcher](train-dispatcher.md#two-dispatchers-on-one-machine-1636)).

## 2. The product's file

`rational-trains.product.conf`, committed in the deployment's repository
([the boundary](rational-trains-boundary.md)): `RT_APP_DIR`, `RT_QA_DIR`, `RT_FLAG_REGISTRY`, and the facts each
reader takes instead of the first product's old path. Two of them a named deployment must set, or it waits for the first product's
production (#1640, #1646):

- `RT_PRODUCTION_URL`: where a release is served and what proves it (`https://…/ bundle|page`), or `none`;
  either proof counts only on an ok answer (#1674: an error page that names the version is not the release);
- `RT_PREVIEW_PROJECT`: the Cloudflare Pages project of its branch previews, or `none`.

Unset, each reads as the first deployment's: right for the first product, wrong for anyone else, so the check fails them for
a named deployment only. `RT_PRODUCT_FACTS=off` reads every fact as unset, so it fails them too.
`node rational-trains/lib/product.mjs --show` prints them all.

One more line every product writes, the first deployment too (#1924): `RT_VERSION_LINE=<major>.<phase>`, the first
version of its train line (`1.0`: its first train is `1.0.0.0`). It has no old path: the system's own was the first product's
`0.5`, and rd#92 was released as v0.5.0.0 by it. Without it `versions.mjs` refuses to work out a version, in one
error naming the file and the key, and the check shows ❌ with the line to add. The facts' switch does not reach
it.

## 3. GitHub: the board, labels, milestones, the reviewer's token

- **gh logged in**, and the repository readable by it.
- **The board**: a Projects board of the owner's, its number `RT_BOARD_NUMBER`, with the fields the tools write:
  `Status` (Todo, In Progress, Ready for Deployment, Done), `Train state` (draft, ready, running, arrived,
  closed), `Train` (a single select, its options the trains), `Car #`, and the car's times and figures
  (`Dev Time (min)`, `Release Time (min)`, `PR to live (min)`, `Live`, `Version`, `Rounds`, the tests', the
  findings' and the costs'; one list, `BOARD_FIELDS` in `quality/board-fields.mjs`, #1112). Each is found by its id on the first product's board,
  whose columns the owner renamed, and by its name on any other, and **must be of the data type its writer sends**
  (#1674): `Status`, `Train state` and `Train` single selects, `Car #` and the figures numbers, `Live` a date,
  `Version` text. The check reads the types with one GraphQL query (`gh project field-list` gives none).
- **The dispatcher's board is this one** (#1669). `train/signal.mjs` reads and sets `Train state` (the vehicles'
  query, `--set-state`, putting an issue on the board, `--ensure-field`) on the board `boardId()` resolves (`train/board-id.mjs`):
  every deployment's own board, `gh project view <RT_BOARD_NUMBER> --owner <RT_REPO_OWNER>`, once per process; the
  first deployment's pinned id is gone (#470). The check resolves it the same way (`boardIdFor`): ✅ when GitHub
  answers with a board id.
  Reading the board, the signal keeps only what is this deployment's (#1689): a board item of another repository
  never replaces this repository's train of the same number (`ofThisRepo`, by `repository { nameWithOwner }`), and
  an issue's board values (its `Train state`, a dependency's `Status`) come from its item on the resolved board id,
  never from another owner's project that carries the same number (`onBoard`, by the project's `id`). The make-up
  lint reads its cars the same way. An answer without those fields (a stand-in) reads as before for the first
  deployment only.
- **Every `gh` call names the repository** (#1669): the dispatcher sets `GH_REPO` to the deployment's
  `RT_REPO_OWNER/RT_REPO_NAME` on the conductor's start line and in its own tick, so a `gh` call written with no
  `--repo` reaches this deployment's repository, never the one gh defaults to in the checkout
  ([Train dispatcher](train-dispatcher.md#starting-the-conductor)). The "origin is the repository" item above stays,
  for runs by hand.
- **Labels**: `P1`, `P2`, `P3` (one per car, `plan-lint.mjs`), the two sides, the product's (`RT_PRODUCT_LABEL`) and `rational-trains` (a
  train's record is the product's, #1641), `blocks-trains` (a manual tail that holds the next train,
  `ambulance.mjs`), `quality-history` and `ops` (the Quality history issue, `history.mjs`).
- **An open milestone**: a train and its cars share one (`plan-lint.mjs`).
- **The reviewer's token reaches the repository.** The Gemini job clones and comments with
  `github-reviewer-token` (Secret Manager); its access must include the deployment's repository, a GitHub
  setting the owner grants (#1645). The check reads the secret, if this account may, and asks GitHub for the
  repository with it (a read; the comment right is granted with it and is not tried, which would write). A
  session's account may not read the secret; the check then reads the journal instead: a cloud run that spent
  tokens on this repository in 14 days had cloned it with the token. A named deployment before its first car has
  no such run, so it is ❌ until the token is granted and read. **The token never reaches a line** (#1674): a
  stored value with a line break, a CR or a NUL is ❌ with a fixed note before any request (Node's header error
  would quote `Bearer <token>`), and a request that fails is a fixed note, never its error's words. It is ➖
  ("RT_CAR_REVIEWERS names no Gemini") unless the resolved `RT_CAR_REVIEWERS` names `gemini` or
  `gemini_toolless`, as the Gemini job's item below is (#185): a new installation reviews with Sonnet alone.

## 4. Google Cloud: the journal's key, the Gemini job

- **gcloud logged in.**
- **The journal's tables carry `repo`** (#1638): `bash rational-trains/quality/setup.sh --tables`, anyone's
  step, adds the column in place and changes no row. A named deployment's writes are refused until it is there.
- **The views key by repository** (#1639): `bash rational-trains/quality/setup.sh --views`, **the first
  deployment's step** on a dataset it shares: another deployment makes a missing view there and replaces none
  (§4a, #2681). On its own dataset, with no row lacking `repo`, a named deployment makes them all (#201).
  Every view but the two totals (`reviewer_discounts`, `v_gemini_reconcile`), and the billing export's
  `v_costs` only where the dataset has it.
- **The billing export's views** (`v_costs`, `v_gemini_reconcile`, #1986): ✅ where they read `RT_BILLING_EXPORT`'s
  table, ➖ where it is `none` and they say the cost is not read, ❌ where they are made otherwise. Where the views
  are another deployment's (§4a), they are ➖ whatever this deployment's `RT_BILLING_EXPORT` says, with the owner and
  its command, and ❌ only where one is missing (#2681).
- **The Gemini job** `gemini-reviewer` exists: one job for every deployment, each run naming its repository
  (#1645). Its redeploy after train #1647's release is the manual tail's (`deploy.sh gemini`, in manual mode).
- **The nightly coverage build**, if the deployment wants one: `rational-trains/ci/coverage-daily.sh schedule`,
  in manual mode, makes its own Cloud Scheduler job, `rt-<deployment>-coverage-daily` (`RT_COVERAGE_JOB`, #609;
  a deployment updated from before 0.7.18 keeps its `<deployment>-coverage-daily`), beside the first product's
  coverage job, which it never touches (#1758), and `rt-<deployment>-nightly-train` beside it, the whole
  suite on its running train's branch (#1828). Each job's description carries its deployment's mark,
  `[rt-deployment: <deployment>]` (`first` for the first), and a job the project already holds is updated only
  when it carries this deployment's mark or its setting names it (#644): an updated `rt-shop` kept
  `rt-shop-coverage-daily`, a fresh `shop`'s default, so `shop` stops, naming whose it is
  (`config.mjs --take-job`), and names its own; the probe (`quality/probe.sh deploy`) checks its trigger the same
  way before it builds anything. It runs at `RT_NIGHTLY_CRON` (`0 3 * * *`) in
  `RT_TIME_ZONE` (`UTC` unless the product's file names its zone; the first product's names its own). Its build
  clones with **the deployment's own read-only deploy key**, the secret `<deployment>-repo-deploy-key`, readable
  by `ci-tester` (a deploy key opens one repository; the first product's `ci-repo-deploy-key` cannot clone another), and a
  person makes it before `schedule` runs: without it the build fails at its clone (#2014). The app's `.env` is the
  secret `RT_APP_ENV_SECRET` names, and a named deployment's default is `none`: no `.env`, never the first product's
  `ci-app-env`.

## 4a. What only the first deployment does (#395)

A named deployment may write to the first deployment's dataset (`RT_DATASET`, its rows keyed by `repo`, #1638).
Two steps of a shared dataset then stay the first deployment's, the checkout that leaves `RT_DEPLOYMENT` unset
(the first product's); another deployment's attempt says so before it changes anything (#392 items 1.1 and 1.7):

- **The views** (#2681). A shared dataset holds one set of views, made from one deployment's settings (its time
  zone, its billing export), and every deployment's figures read them. They belong to the first deployment: the
  repository `journal_identity` records as `legacy_repo`, which its machine step writes (#941).
  - **Who makes them.** The first deployment's activation, or `bash rational-trains/quality/setup.sh --views` in its
    checkout, makes and replaces them. Another repository's activation, `setup.sh --views` or `rt upgrade` keeps
    every view that is there, whatever its version or query, and says so in one line with the owner and that
    command; it makes only a view that is missing, a row with no `repo` filed under `legacy_repo`.
  - **What the others see until then.** The views as the first deployment last made them: days and weeks in its time
    zone, the bill of its `RT_BILLING_EXPORT`, and no column a newer release adds until it updates. A view another
    deployment made because it was missing carries that deployment's settings until the first one's next step at that
    version or later.
  - **With no `legacy_repo` recorded, or one that cannot be read**, the guard before it holds: a named deployment makes
    no view while the dataset holds a row with no `repo` (exit 2), and makes them all once none does (#201). `--tables`
    is anyone's ([Quality metrics](quality-metrics.md#the-first-deployments-own-stamp-and-the-one-backfill-941)).
  - **The owner is matched by repository**, not by `RT_DEPLOYMENT`: a first deployment whose repository was renamed
    no longer matches its `legacy_repo` and keeps its views as another would.
- **The probe.** `bash rational-trains/quality/probe.sh deploy` is a product's: it deploys from the checkout whose
  `rational-trains.product.conf` names `RT_PROBE_TARGETS`, its production's pages. A checkout that names none says
  whose the probe is and deploys nothing; this repository's deployment (`RT_DEPLOYMENT=rational-trains`) has none,
  since the targets are the first product's.

**A system release's manual tail.** A release that changes a view (`quality/views/`) reaches the shared dataset
only through the first product: its copy refresh (`ci/copy-refresh.mjs --to v<version>`, §7) brings the release,
and then `setup.sh --views` runs from that product's checkout. So the step rides the first product's copy refresh,
not the system's own release, and a train of another deployment names that deployment and the copy version in its
close-out's step 0c (`.github/ISSUE_TEMPLATE/train-close-out.md`).

## 5. This machine: the dispatcher, the watchdog, the push, train-watch

- **The platform, the commands and the Claude login** (#192), on both platforms. The platform reads `macOS
  <version> (<arch>)`, `Linux` or `Linux (WSL)`; any other is ❌ in `platformOf`'s words, and a set
  `RT_PLATFORM_STANDIN` is ❌ (it is for tests). tmux, git, gh, node, the claude command (`DISPATCH_CLAUDE`, else
  `~/.local/bin/claude`) and curl are looked for on the PATH a scheduled job gets (`lib/platform.mjs`'s `jobEnv`),
  never the shell's: a Mac whose Homebrew is on zsh's PATH alone passes a shell and fails at night. A missing one
  is ❌, with its `brew install` on macOS. With no `DISPATCH_CLAUDE` and no `~/.local/bin/claude`, claude is looked
  for on that PATH, the shell's and the Homebrew prefixes (`/opt/homebrew/bin`, `/usr/local/bin`), where
  `brew install --cask claude-code` puts it (#335): found there it stays ❌, since the dispatcher starts
  `~/.local/bin/claude` by its full path, and the line names the `DISPATCH_CLAUDE=<path>` to add to the
  deployment's `dispatch.env`. The login is each `RT_CLAUDE_ACCOUNTS` account's `.credentials.json`, or on macOS
  its Keychain item (`lib/claude-login.mjs`'s `signedIn`, the attributes alone), the accounts read from `--root`'s
  deployment (#335); without it the gate cannot read the windows. With each one there, `claude auth status --json`
  runs as a kicked tick's conductor would (`env -i` with `HOME`, `USER`, `LOGNAME`, `SHELL` and the jobs' PATH alone,
  #1185): "not logged in" there is ❌, since the conductor that tick starts would be logged out (#1814); an answer
  that cannot be read changes nothing.
- **On macOS** the crontab and systemd items give way to four (#192): **the checkout's folder** (under
  `~/Documents`, `~/Desktop`, `~/Downloads` or `~/Library/Mobile Documents` it is ❌: a LaunchAgent cannot read
  it without Full Disk Access; move it, e.g. to `~/code`); **sleep on AC** (`pmset -g custom`'s AC Power
  `sleep` above 0 is ➖: nights run only while it is awake); **the dispatcher's schedule**, ✅ when its
  LaunchAgent is loaded, not switched off in Login Items, and runs this deployment's dispatcher worktree's
  `dispatch.sh`; and **the watchdog**, ✅ when its LaunchAgent is loaded and not switched off
  (`node rational-trains/train/machine.mjs --watchdog`). On Linux the crontab and timer items are as below.
- **The dispatcher**: `rational-trains/train/dispatch.sh --install`, from the deployment's checkout, in manual
  mode. It adds its own crontab line, tagged `# #706 train dispatcher, deployment <deployment>`, beside the first product's,
  and makes `../rt-dispatcher-<deployment>` (#1636). The check finds exactly one line of its own that runs
  (a tagged line commented out with `#` is none) and that is the line `--install` would write now (another
  script's line is stale, `staleLine`; #1674), and the worktree.
- **The watchdog**: its own instance of the template units, `rt-train-watchdog@<deployment>.timer`, enabled,
  and its own copies in `~/.local/lib/rt-train/<deployment>/` (the commands are in
  [Train lanes](train-lanes.md#installing-the-watchdog-between-trains-by-hand)). The installed copies are
  compared byte for byte with the dispatcher worktree's own (#396, `installWatchdog`'s dry run): on Linux the
  three files and the two units, on macOS the three files and the LaunchAgent rendered from that worktree's units
  (its PATH carries node's folder, so a node moved since the install reads as a difference, named so; with the
  installer's Node linked, the folder of whichever Node laid it is none, while that Node is there, #2703). Each
  missing or differing file is named, with the worktree's own command,
  `node <dispatcher worktree>/rational-trains/train/machine.mjs --watchdog`: a bare `machine.mjs --watchdog`
  installs from the checkout it runs in, and a product's primary checkout is stale on purpose.
- **The Codex CLI** (#393), where `RT_CAR_REVIEWERS` or `RT_CLOSEOUT_REVIEWERS` names Codex (else ➖):
  `codex --version` below `CODEX_MIN_VERSION` (`cloud-reviewer/codex-train.mjs`, beside `CODEX_MODEL`, 0.166.0)
  is ❌ with the command that upgrades it, `npm install -g @openai/codex@<minimum>`, printed and never run. An
  old CLI cannot reach the model through a ChatGPT login; a Codex run that fails with `model_not_found` prints
  one line naming the CLI's version and that command.
- **Codex's sandbox** (#2099), on the same condition: `codex exec -s read-only` must read a file here, and a
  version alone never shows it. The probe (`cloud-reviewer/lib/codex-sandbox.mjs`) asks Codex, at low effort, to
  `cat` a nonce in a temporary git repository. ✅ names the codex-cli and the day it was checked; ❌ is a refused
  bubblewrap (every command failed with a `bwrap:` line, as `bwrap: loopback: Failed RTM_NEWADDR` on a host with
  `kernel.apparmor_restrict_unprivileged_userns=1`), with the cure, the AppArmor profile for `/usr/bin/bwrap`, its
  `sudo apparmor_parser -r` and its risk, printed and never run, then what each Codex caller does until then; ⚠️ is
  a probe that could not tell (no login, the plan's limit, a timeout). The verdict is kept in `codex-sandbox.json`
  under the reviews cache, keyed by the codex-cli, the kernel and the sysctl: `ok` for 7 days, the others for 60
  seconds. `node rational-trains/cloud-reviewer/lib/codex-sandbox.mjs --fresh` probes past it and keeps the new
  verdict; the doctor's `linux.codex-sandbox` row probes too, keeps nothing, and probes past the cache with
  `doctor.mjs --fresh`.
- **The push channel**: `NTFY_TOPIC` in `~/.config/rt-train/notify.env`, which every deployment reads; a
  push's title leads with the deployment's name. The check reads that file alone (#1674, DeepSeek A7): the
  watchdog's installed `notify.sh` reads nothing else, so a topic only in `rational-trains.env` or the shell's
  environment is ❌.
- **The dispatcher's push channel** (#106): the dispatcher pushes through `WATCHDOG_NOTIFY_CMD`, which a named
  deployment reads from `~/.config/rt-train/dispatch-<deployment>.env` in place of `dispatch.env` (the first
  deployment's); the watchdog's `notify.sh` reads only the topic in `notify.env`. The line is
  `WATCHDOG_NOTIFY_CMD=~/.local/lib/rt-train/<deployment>/notify.sh`, the watchdog's installed copy
  (`~/.local/lib/rt-train/notify.sh` for the first deployment; `~/.local/lib/<OLD_MACHINE_NAMES.dir>/…` in the fix the check
  prints while only that older folder is there, before an update's machine step moves it, #661). The
  check reads the command from the files the dispatcher's settings loader reads for this deployment (its
  `dispatch-<deployment>.env`, and the checkout's `rational-trains.env`), never the shell's environment, which
  the dispatcher's cron run does not have. Unset, it is ➖ (below); set, it is ❌ when the command's first word is a
  plain path to a file that is not there or not executable, or a relative one; any other first word (a bare
  `cat >> …`, a quoted path, a `NAME=value` assignment, `~user/…`) is the shell's to read, ✅ unchecked. It runs nothing and prints no part of the command.
- **The push is each deployment's own choice** (the owner's decision 8, #202; #661): strongly recommended, never
  required. It is this deployment's `WATCHDOG_NOTIFY_CMD` in its dispatcher's files, never the machine's
  `notify.env`: another deployment's topic there does not turn this one's push on (#661 reverses #400's "a
  machine with a channel reads yes"). Without the line, both push items read ➖ "optional, no push channel
  (decision 8)", so a deployment whose push was answered no updates with no hand edit; with it, both are checked
  as above, so a half-made channel stays ❌. The wizard's machine-install step asks every deployment that has no
  line of its own, a second product on a machine whose `notify.env` another wrote included; a yes writes the
  line and keeps the shared topic, a no writes the line empty (#726): the loader reads it as unset, and the
  watchdog's installed copy, whose unit names `notify.sh` whatever the answer, reads it as this deployment's no
  and pushes nothing to the phone (its issue comment still goes). The first product, which has both, reads as before.
- **train-watch** needs nothing installed: run from the deployment's checkout it asks `files.mjs --deployment`
  and follows that deployment's socket and heartbeats.
- **Claude Code trusts the checkout**, once: open `claude` in the deployment's checkout and accept "trust this
  folder?". The dispatcher starts every conductor there, and a first conductor otherwise stops at that dialog with
  nobody at the terminal (§8, item 17). The check cannot see it; the wizard's machine-install step reads it
  ([The setup wizard](setup-wizard.md#the-machine-install)).

## 6. In the code

Nothing is left to build. The check still reads the code for the builds' precondition, so a regression turns its
line ❌ again: `RT_DEPLOYMENT` in the three Cloud Build configs (`cloudbuild-tests.yaml`, `cloudbuild-sweep.yaml`,
`cloudbuild-e2e.yaml`), which every step of each runs with, empty (unset) for the first deployment. The journal's
readers by number read their own repository's rows ([Quality metrics](quality-metrics.md#the-readers-by-repository-1658)),
which `readers-repo-1658.test.mjs` holds; `v_cars`' links are built from each row's own repository, live once the
first deployment runs `setup.sh --views` after the release that carries it.

## 7. What a product's cloud run checks of the system (#1810)

The system is tested where it lives: today the first product, after the move `rational-trains`. Its two lanes, the reviewer's
(`rational-trains/cloud-reviewer/test`) and the runner's (`rational-trains/ci/test`), read the first product's files
(`.github/ISSUE_TEMPLATE`, `docs/designs`, `<app>` (the app's folder, `RT_APP_DIR`), `pnpm-workspace.yaml`, …) and assert the first product's content: a
dry run in another product's checkout failed both lanes. So **a named deployment's cloud run
(`RT_DEPLOYMENT` set) does not run them**, nor does a run whose copy of the system came without its test folders (the
plugin's zip, which `rational-trains/.gitattributes` keeps them out of, #2154); the product's `RT_SYSTEM_LANES=run` or
`skip` in `rational-trains.product.conf` overrides both, and `node rational-trains/lib/product.mjs --system-lanes`
prints the answer. Skipped, each reads `skipped: tested where the system lives` in the log, the
report and `summary.json` (`skipped: true`), and the verdict reads it as neither pass nor fail. A lane that says
`skipped` in the first product's run is a lane with no status, which fails it. The services lane left the system's run (#493):
a product's services run as a lane it declares in `RT_TEST_LANES`, enforced by `lanes` in `RT_GATES`.

Two checks take their place, each a gate of the run (`system-smoke`, `copy-integrity` in `failedGates`):

- **The system smoke**, `node rational-trains/ci/system-smoke.mjs`: the settings loader reads every setting
  (`settings.mjs --show`), the product's file reads (`product.mjs --show`), `dispatch.mjs`, `release-queue.mjs` and
  `car-report.mjs` are each imported once in a child process of its own (the path never in `argv`, where an entry
  point's `isMain` would run it), and `gate.sh` parses and prints its usage. It takes seconds, runs in the product's
  runner image, and fails the run, naming the check, when the system does not start there. Nothing on the machine or
  in GitHub is touched.
- **The copy's integrity**, while a product carries a copy of the system (the pilot's option A, until the move).
  After copying `rational-trains/` in, a person records it, from the product's checkout:

  ```bash
  node rational-trains/ci/copy-integrity.mjs --write --source <owner>/<product repository> --commit <sha>
  ```

  `rational-trains.copy`, at the root and committed, then holds the source, the commit and a sha256 of every file
  under `rational-trains/` (the files git tracks or does not ignore, as the upload has them; never `node_modules` or
  the four context files `cloud-test.sh` adds to the upload), sorted by path. The run's `--check` hashes the uploaded
  tree again and fails on any file changed, added or missing: an edit made inside the product. No
  `rational-trains.copy` is `absent`, which fails nothing. A product with a `rational-trains.pin` is held to its release's
  manifest instead ([what each check compares with](updating.md#your-checks-never-measure-the-copy), #2751).

  **A refresh is one tool, and only to a release** (#108): from the product's checkout,

  ```bash
  node rational-trains/ci/copy-refresh.mjs --to v0.7.6
  ```

  takes the system's `v<version>` tag (never a branch) from the repository the record's `source` names (`--from
  <url|path>` fetches it elsewhere), lays exactly its files into `rational-trains/` as `git archive` gives them (no
  `test/` folder, none of the system repository's own entries: `.github/`, `.claude/`, `docs/`, `LICENSE`,
  `EVALUATION.md`, `rational-trains.env.example`, `rational-trains.product.conf`), adds and removes files alike, and
  writes `rational-trains.copy` with the new copy's own `copy-integrity.mjs --write`, then `--check`. Nothing outside
  `rational-trains/` and the record is touched. It refuses (exit 2, nothing touched) a copy that differs from its
  record, since the refresh would lose that edit or a note kept inside the folder; a tag with files the product's git
  ignores and does not track (a `.gitignore` line such as `lib/`), named one by one, since the record and a fresh
  checkout would both lack them (#163: `git check-ignore -v <path>` names the rule to undo); and a tag whose `VERSION` disagrees
  is a failure (exit 1) before anything is copied. Last it prints what changed between the copy's version and the tag
  from the tag's `CHANGELOG.md`, oldest first, the `Breaking:` bullets apart: those are the manual steps for the
  product train's `**Manual:**` line. With no record and no `rational-trains/` yet, a checkout of the system makes the
  first copy: `node ci/copy-refresh.mjs --root <the product's checkout> --to v<version> --source <owner/repo>`. The refresh rides the product's next train as a car of the product's side, its note the product's own,
  never on its own unless it is urgent; the tool commits nothing.

  **Where a copy stands, read before an update** (#178): from the product's checkout,

  ```bash
  node rational-trains/train/update-changes.mjs [--to v<version>] [--source <owner/repo>] [--all]
  ```

  prints the installed version, the latest release and the target, then every `Breaking:` bullet between them under
  "Needs your action first", oldest first, then the rest, a count per release (`--all`: every bullet). It reads only
  (exit 0 read, 1 not read, 2 usage or refused). A record with no `x.y.z` `rational-trains/VERSION`, a copy taken
  from the first product's repository before the system had releases of its own, is on `0.0.0`: every release is listed, never
  as a first copy, and `copy-refresh.mjs` prints its breaking bullets the same way. Its releases are read from
  `--source`, else `RT_SYSTEM_REPO`, never from the record's source; with neither it refuses, naming both.
  `changesMarkdown` gives the same for a PR body, at most 60,000 characters.

  **An update is tried before it is laid** (#181): from the product's checkout,

  ```bash
  node rational-trains/train/update-trial.mjs --to v<version> [--source <owner/repo>] [--keep] [--root DIR]
  ```

  adds a fresh worktree of `origin/main` (the old version: a person's checkout may be stale on purpose) beside the
  primary checkout, `rational-trains-update-<deployment>`, or `rational-trains-update-<the checkout's folder>` for the
  first deployment (#683: one folder per deployment), on the branch
  `rational-trains/v<version>`, and there runs `deployment.mjs --check`, lays the release with `copy-refresh.mjs`,
  runs the check again and then the new copy's `system-smoke.mjs`. Only an item that turns ❌ blocks, its note naming
  the line to add (`add RT_VERSION_LINE=<major>.<phase> to rational-trains.product.conf`); an item ❌ before and after
  is listed as already red, since an installation's check is often red for reasons the update did not cause, and with
  no check in the old copy every ❌ blocks. It stops at the first failure, commits and pushes nothing and touches
  nothing outside its worktree and branch, so the product's checkouts, the dispatcher's worktree and the watchdog
  run the old version on; then it removes both from the primary checkout, never from the trial itself (#665;
  `--keep` leaves them and prints the two commands). A folder or branch
  an earlier run left is refused with those two commands, never removed for you. Exit 0 passed, 1 a step failed
  (named, with what to do), 2 usage or refused by the refresh.

  **An update is one command** (#182): from the product's checkout,

  ```bash
  node rational-trains/train/update.mjs [--check] [--to v<version>] [--source <owner/repo>] [--yes | --unattended] [--machine] [--json] [--root DIR]
  ```

  runs the steps above in order and stops at the first failure, the old version still in place. It reads where the
  copy stands (the system's own root, or a product with no copy, is refused; a copy on the target is "nothing to
  update"), refuses while this deployment's tick or train or the machine's release runs (`lib/files.mjs
  --what-runs`; exit 3, nothing changed), then runs the trial. `--check` stops there and discards it. Otherwise it
  commits `rational-trains/` and `rational-trains.copy` in the trial worktree ("Rational Trains <from> → <to>"),
  pushes the branch and opens a PR whose body is the changes, breaking first, and the trial's lines. Where the
  product has a version file, the commit carries its next version and both notes (`update-release.mjs`; none with
  `RT_COPY_UPDATE_RELEASE=none`), and it asks `Release PR #N through the queue now? [y/N]` and releases it through
  the release queue; otherwise it asks `Merge PR #N now? [y/N]` and merges with a merge commit. Either asks on a
  terminal (`--yes` answers yes; no terminal is no; `--unattended` asks nobody and follows the deployment's recorded
  merge permission, [Updating](updating.md#with-nobody-at-the-terminal-2673)). Not merged, it prints the PR
  and `after it merges: node rational-trains/train/update.mjs --machine`. After the merge, or alone with `--machine`
  (refused while the trial branch's PR is not merged), the machine step runs only for a checkout that is a
  deployment on this machine (#394): its `rational-trains.env` there, its dispatcher worktree there, and that
  worktree's `git rev-parse --git-common-dir` the checkout's own (a sibling found by name may be another
  repository's). Otherwise it prints `the machine: skipped, this checkout is not a deployment here (<what is
  missing>)`, removes the trial and changes nothing else, the update's verdict unchanged. Where it runs, it asks what runs again, moves the
  dispatcher's worktree to `origin/main` under the tick's lock (`dispatcherStep`), reinstalls the watchdog from it
  (from the trial worktree where it did not move), moves the state when it can (`machine.mjs --state`) and removes
  the trial worktree, its branch and the remote branch. It ends with one summary: the versions, what needs your
  action (the breaking bullets), what it did, and what is left for you, each with its command. Exit 0 done or
  nothing to do, 1 a step failed, 2 usage or refused, 3 something runs.
  The manual copy refresh is now this one command; [Updating Rational Trains](updating.md) is its page for the
  people who run it (#183). `copy-refresh.mjs` stays the tool a train's refresh car runs.

  **A newer release is proposed, never prompted** (#109): the product's dispatcher reads the record's `source` once a
  day and pushes once per new `v<version>` tag ("Rational Trains 0.7.6 is out; the first product is on 0.7.5: 4 changes, 1
  breaking"), and `train-depot` and `train-groom` list the refresh as a proposed car of the next train
  (`node rational-trains/train/copy-offer.mjs`;
  [Train dispatcher](/docs/designs/train-dispatcher.md#a-new-system-version-is-proposed-109)).

The first product's run (`RT_DEPLOYMENT` unset, no `RT_SYSTEM_LANES`, the folders present) runs both lanes and neither check: its
log, report, summary and verdict are what they were. After the move, `rational-trains` is where the system lives: on
the day the first product's file gains `RT_SYSTEM_LANES=skip` and the new repository's own says `run` (#1428).

## 7a. The blank product: every fact from the product, or its name (#1926)

Every coupling the pilot found (`TRAIN_LINE`, `=none`, the dispatch env, the reviewer token's false ❌) was found one
at a time in a live second repository. The system is now run against an empty product instead:

```bash
node rational-trains/ci/system-smoke.mjs --root rational-trains/ci/test/fixtures/blank-product
```

- **The blank product** (`rational-trains/ci/test/fixtures/blank-product/`) has no `VERSION`, no app folder, no QA
  folder, no history and no `rational-trains.env`. Its `rational-trains.product.conf` gives only the three places the
  product's loader has no default for: `RT_APP_DIR=.`, `RT_QA_DIR=none`, `RT_FLAG_REGISTRY=none`.
- **A root with no `rational-trains/` of its own** is a product the system is brought to: the smoke copies it and
  this checkout's `rational-trains/` into a scratch folder and runs there with nothing of the machine's but `PATH` (a
  scratch `HOME`, no gcloud project, no metadata server). A root that carries the system (the first product's, rd's) runs the
  checks of section 7 as before.
- **The checks**: section 7's (the settings loader, the product's file, the three imports, `gate.sh`) and the read
  paths: `deployment.mjs --check`, `versions.mjs next --train --from 0.0.0` (a product that has released nothing yet),
  the release files (`releaseFiles()`), the production and previews (`production()`, `previewProject()`) and the
  gates a cloud run enforces (`gatesInEffect()`, #73). Each
  must **work from the product's facts, or exit non-zero naming the fact it lacks** (in its error, or on a ❌ line of
  the deployment check) with no stack trace. A check that throws fails whatever its message names.
- **A first-product value in any output fails the smoke**: the values of `PRODUCT_VALUES` (#1925), the moved ones
  (`MOVED_VALUES`: `0.5`, `<app>`) and this deployment's own project, dataset and repository, read from
  `config.mjs` at run time. One is let through only where `BLANK_LEAKS` (`rational-trains/lib/boundary.mjs`) names it
  for that check: a value still to move, with its issue, or the system's own name, with why. The test plants
  `TRAIN_LINE`'s `[0, 5]` back into `versions.mjs`, and the smoke fails on `0.5`.
- **Test Tiers need nothing set** (#1837): a product with no selection runs full. With `RT_TEST_COMMAND` or
  `RT_TEST_REPORT` `none`, or `RT_PRODUCT_FACTS=off`, every cloud run is full whatever `RT_TEST_SCOPE` says, and the
  system's `RT_TEST_FULL_TRIGGERS` hold without a product value; `RT_TEST_ALWAYS` unset is none. A product that can
  select runs its cars affected once `RT_TEST_SCOPE` is `affected` (#1835), and may add its own always-run tests and
  triggers in its file, as the first product's does (#1836)
  ([the tiers](/instructions/cloud-tests.md)).

**What it found on 2026-10-29**: 11 checks ok. Known leaks, each the old path of #1581: the release files are
the first product's (`VERSION`, `<app>/package.json`, `CHANGELOG.md`, the client notes file, `changelog.generated.json`), and so are
the production and the Pages project (`OLD_PRODUCTION`). Two more, outside the value list, both
fixed since by #200:

- **`RT_DEPLOYMENT` was never asked.** A checkout with none is read as the first deployment, so the deployment check
  passed `RT_PRODUCTION_URL` and `RT_PREVIEW_PROJECT` on their old paths and the machine's items read the first product's
  dispatcher and watchdog. The wizard now asks it first (`train/setup/steps/30-deployment.mjs`), its default the
  repository's name (section 8, item 1).
- **`RT_APP_ENV_SECRET` unset was `ci-app-env`**, the first product's secret's name, which no value list holds (#1694's old path).
  It still is for the first deployment alone; a named deployment's unset is `none`, no `.env` (`appEnvSecret()` in
  `lib/product.mjs`).

### The wizard's questions, in order

The smoke prints the facts the blank product had to give: those its file gives, then those a check named, then the
facts it leaves to their reader's old path. This is the question list of the wizard (#1082), with `RT_DEPLOYMENT`
asked first (section 8, item 1). The table is the smoke's of 2026-10-29; rows 0 and 31 are the wizard's since #200:

| # | fact | how the blank product met it |
|---|---|---|
| 0 | `RT_DEPLOYMENT` | never asked then; the wizard asks it first since #200, the repository's name its default |
| 1–3 | `RT_APP_DIR`, `RT_QA_DIR`, `RT_FLAG_REGISTRY` | given: its file names them |
| 4–5 | `RT_REPO_OWNER`, `RT_REPO_NAME` | missing: named by the deployment check |
| 6 | `RT_BOARD_NUMBER` | missing: named by the deployment check |
| 7–8 | `RT_GCP_PROJECT`, `RT_DATASET` | missing: named by the deployment check |
| 9 | `RT_VERSION_LINE` | missing: named by the deployment check and by `versions.mjs` |
| 10 | `NTFY_TOPIC` | missing: named by the deployment check |
| 11–14 | `RT_INSTALL_FILTERS`, `RT_TEST_COMMAND`, `RT_TEST_REPORT`, `RT_TEST_LANES` | old path: the first product's runner and suite |
| 15–20 | `RT_VERSION_FILE`, `RT_VERSION_MANIFEST`, `RT_NOTES_CHANGELOG`, `RT_NOTES_CLIENT`, `RT_NOTES_GENERATE`, `RT_NOTES_GENERATED` | old path: the first product's release files |
| 21–23 | `RT_RELEASE_TEXT_CHECK`, `RT_ANALYTICS_SOURCE`, `RT_ANALYTICS_LANDING` | old path |
| 24–26 | `RT_MIGRATIONS_DIR`, `RT_FUNCTIONS_DIR`, `RT_IMPORT_ROOTS` | old path |
| 27–28 | `RT_ANALYTICS_ELSEWHERE`, `RT_REPORT_PRODUCT_FOLDERS` | old path |
| 29–31 | `RT_PRODUCTION_URL`, `RT_PREVIEW_PROJECT`, `RT_APP_ENV_SECRET` | old path: the first product's production, Pages project and `.env` secret; since #200 a named deployment's unset `RT_APP_ENV_SECRET` is `none` |
| 32 | `RT_CAR_TOKEN_FILE` | old path: off |
| 33 | `RT_GATES` | old path: every gate and static tool, as before; the wizard asks it since #73, its default what it found |

### The gates a product's run enforces: `RT_GATES` (#73)

Which static analysers run and which gates fail a cloud run is the product's (the owner, 2026-11-09, Discussion #757 E1):
`RT_GATES` in `rational-trains.product.conf`, names separated by spaces, or `none`.

- **The names**: the gates `tests` (the main suite, a crash of it included), `lint`, `format`, `typecheck`,
  `typing`, `services` and `lanes` (the product's `RT_TEST_LANES`), and each static tool by its adapter's name
  (`GATE_NAMES` in `lib/settings.mjs`; a name it does not hold is refused, naming `RT_GATES`).
- **Unset is today's whole set**, every gate and tool, and so is `RT_PRODUCT_FACTS=off`: the first product and every product
  installed before #73 change nothing. `none` enforces no gate of the product's.
- **A gate left out still runs** and is reported; it fails nothing, and the report's `GATES` line names each one that
  failed. **A static tool left out does not run** (its adapter is never loaded), reads `off` in every verdict, and is
  never a missing result, a release's included. A named tool keeps its baseline's mode: `RT_GATES` narrows, it never
  turns a tool on.
- **The system's own checks hold under any value**: its lanes (`reviewer`, `ci`), the system smoke and the copy's
  integrity.
- **One value for every reader**: the check before the upload (`ci/static/local.mjs`) reads it as this machine
  resolves it; `cloud-test.sh` resolves it once (the environment over the file) and the build hands it, as
  `RUN_GATES`, to the static stage, the ratchet and the report alone, never to a lane's tests. A survey measures
  every tool whatever it says.
- **The wizard** proposes the gates the product's scripts give (`test`, `lint`, `typecheck` with `typing`, the root's
  `format:check`, lanes the file names) and every product static tool, each not applicable where
  the app lacks it, and writes the answer. The blank smoke prints the policy in effect
  (`gatesInEffect()` in `ci/report.mjs`).

## 8. Learned in the pilot: candidates for the wizard (#1815)

The first second deployment (`rational-delivery`, plan A′ #1079 step 2) was stood up from 2026-10-25 to 2026-10-27;
its journal is machine-local. Each finding below, in
setup order, says what happened, its status (fixed by a car, a person's step, or open), and what a step of the
`/rt-setup` wizard (#1082) should do instead. None of it changes the sections above; these are candidates.

1. **Ask the deployment's name first.** With no `rational-trains.env`, `deployment.mjs --check` reads a new checkout
   as the first deployment and passes the machine items on the first product's dispatcher and watchdog. _Status:_ fixed by #200:
   the wizard asks for `RT_DEPLOYMENT` first, the repository's name its default, and writes it to the env file
   (`train/setup/steps/30-deployment.mjs`).
2. **Detect the product, propose its facts.** The product file's ~30 facts are first-product-shaped (pnpm workspace, Vitest
   JSON, Supabase). _Status:_ open. _Wizard:_ detect the lockfile (npm or pnpm), the `package.json` scripts (lint,
   typecheck, test, build), `VERSION`/`CHANGELOG` and Pages Functions, and propose a value or `none` for each fact.
3. **`none` is not uniform.** `RT_TEST_LANES` refuses `none` ("no lanes" is unset); `RT_STATIC_BASELINES=none` was
   read as a folder (#1811). _Status:_ `RT_STATIC_BASELINES` and `RT_HOT_FILES` take `none` since #1811 (no product
   baselines, no hot files); `RT_TEST_LANES` still refuses it. _Wizard:_ until every fact takes `none`, omit what the
   product has none of.
4. **The app may be the root.** _Status:_ fixed by #1693 (0.5.34.2): `RT_APP_DIR=.`. _Wizard:_ detect it and write
   `.`.
5. **Create the board from the tools' field list, never copy the first product's.** `gh project copy` carries the owner's renamed
   field names (`Dev 🕘`, `Real 🪲`, `Cost, $` …); the tools find fields by id on the first product's board and by name
   elsewhere, so 10 fields had to be renamed (`updateProjectV2Field`). `gh project field-list` returns 30 fields by
   default. _Status:_ done by hand in the pilot. _Wizard:_ create each field under the name the tools look for, and
   list with `--limit 100`.
6. **Labels and milestone.** _Status:_ worked as designed. _Wizard:_ run what `deployment.mjs --labels` prints.
7. **The system's code in the product until the move** (option A, the owner): a committed copy of `rational-trains/`
   with a root `rational-trains.copy` marker. A note kept inside the copied folder was lost once to a refresh by
   `rm -rf` + `git archive`. _Status:_ the marker and its check came with #1810; the refresh is one tool since #108,
   `ci/copy-refresh.mjs --to v<version>` (section 7), which refuses a copy that differs from its record, a note
   inside it included. _Wizard:_ make the first copy with `copy-refresh.mjs --root <product> --to v<version> --source
   <owner/repo>` from a checkout of the system, and keep any note outside the copied folder.
8. **First act after the files: a dry cloud-test run with no car.** In about 15 minutes it found what no check did:
   the first-product-shaped runner (#1694, #1695, 0.5.34.2), the system's lanes failing in a product's tree (#1810), the
   baselines `none` (#1811) and a journal schema gap. _Status:_ a person's step. _Wizard:_ a step of its own, before
   the first car.
9. **The runner image** is built per product from its own lockfile, under its own tag. _Status:_ fixed by #1695.
   _Wizard:_ say that the first run builds it (a few minutes, once).
10. **The app's `.env` secret** is the product's (`RT_APP_ENV_SECRET`); a named deployment's default is none.
    _Status:_ fixed by #1694. _Wizard:_ ask whether the app needs one, and name it.
11. **Cloudflare per deployment needs no code.** `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are local
    settings; a product whose Pages project lives in another account (rd: "Rational Delivery", ADR 0005 there) puts
    that account's id, and a token if one is needed, in its own `rational-trains.env`. The tools only list Pages
    deployments (`wrangler pages deployment list`, read by `preview-verify.mjs`, `ci/target.mjs`, `cloud-sweep.sh`,
    `cloud-e2e.sh`); production is proved by an HTTP read of `RT_PRODUCTION_URL` and needs none. So a token is a
    custom one, **Account → Cloudflare Pages → Read**, for that one account only. `preview-verify.mjs` hands wrangler
    the two from that file when the environment has none (#1888): nothing has to export it. _Status:_ a person's step in the
    pilot: the connector lacked the token scope (HTTP 403, `account-api-tokens.write`). _Wizard, hands-off first_
    (the owner, 2026-10-27: the system is for a non-programmer with a project idea):
    - (a) if the Cloudflare API connector sees the product's account and holds `account-api-tokens.write`, create an
      account-owned Pages Read token, write it to the env (mode 600) and check it;
    - (b) else if `wrangler whoami` lists the account, no token is needed, only `CLOUDFLARE_ACCOUNT_ID`;
    - (c) else ask the person for ONE action: reconnect the connector with Account API Tokens Write for that account
      (then (a)), or the dashboard recipe (My Profile → API Tokens → Create Custom Token) with a `read -s` prompt
      that appends both lines to the env, mode 600, never through a chat.

    Prefer no token at all: one Cloudflare login usually owns several accounts, and `wrangler login`'s consent
    grants a chosen subset (the pilot's had only the first product); re-granting it with the product's account leaves
    `CLOUDFLARE_ACCOUNT_ID` the only setting. Re-run `wrangler login` only between trains (no train `running`): the
    login is shared by every project on the machine. The account id is read from the connector
    (`GET /accounts?name=`), never asked for. The check: `wrangler pages deployment list --project-name
    <RT_PREVIEW_PROJECT>` under that env.

12. **The reviewer's token** can be proved only by a first Gemini run on the product (the session's account may not
    read the secret). _Status:_ a person's step. _Wizard:_ run one and read its result.
13. **The machine step waits for the code on the product's `main`.** The dispatcher's worktree is cut from the
    product's `main`, so `dispatch.sh --install` (manual mode) comes after the copy is merged there; before, its
    cron fails every tick. _Status:_ a person's step. _Wizard:_ check the copy is on `main` before offering it.
14. **Journal schema tails.** A car that adds a column must put `setup.sh --tables` in its train's Manual line;
    #1701's did not, and the first product's runs dropped 5 columns until it was applied by hand (2026-10-27). _Status:_ fixed by
    hand. _Wizard:_ run `setup.sh --tables` as part of its check.
15. **Cosmetic:** the check's redaction replaced a value inside a path
    (`…/RT_DEPLOYMENT/rational-trains.product.conf`). _Status:_ open, a known issue.
16. **A deployment's first train could not start by itself.** The signal's condition 2, "the previous train
    arrived", was red with no earlier train ("its arrival cannot be checked"), so rd#92 stayed 🔴 and was started
    by hand on 2026-10-27, with a copy of the dispatcher's conductor command, its prompt edited, and no lock.
    _Status:_ fixed by #1873. Condition 2 passes a first train ("no earlier train: the first train of this
    deployment") when every other vehicle read is a draft or `ready` and the read was whole; a deployment with an
    earlier train reads as before. And `dispatch.sh --start <train>` is the way out when a signal cannot turn green
    and the owner has given the go: the dispatcher's own start, the lock and the account's gate included, past the
    signal's verdict alone, never past the go or a running train, with one comment naming the red it started past
    ([Train dispatcher](train-dispatcher.md#a-start-by-hand-past-a-red-signal-1873)). _Wizard:_ nothing to do; say that
    the first train starts on the first green tick.
17. **Trust the product's checkout folder in Claude Code, once, at setup.** The dispatcher starts a conductor in the
    deployment's checkout, and Claude Code asks "trust this folder?" the first time it opens one: #92's first conductor
    stopped at that dialog, with nobody at the terminal. _Status:_ a person's step (§5). _Wizard:_ open `claude` in the
    checkout once and accept the dialog, before the first train.
18. **The version line was the first product's.** rd had no version history, and its first train, rd#92, was released as
    v0.5.0.0 (rd PR #97, 2026-10-28): `versions.mjs` fell back to the system's `TRAIN_LINE = [0, 5]`, the first product's phase,
    whenever the current version was not on the train line. rd keeps `0.5.0.0` (the owner, 2026-10-28) and writes
    `RT_VERSION_LINE=0.5` in its own product file. _Status:_ fixed by #1924 (the key, no default) and #1927 (the first product's
    `0.5`, on the product's side). _Wizard:_ ask "What should the first release be called?" with `1.0` as the
    suggestion (a product with a history of its own: the line its next train starts), and write
    `RT_VERSION_LINE=<major>.<phase>`.

## The order

1. **Train #1647's manual tail, by hand, after its release**: `setup.sh --tables`, `check-views.mjs
   --unchanged`, `setup.sh --views`, `check-views.mjs` (no WAIT left)
   ([Quality metrics](quality-metrics.md#every-view-keyed-by-repository-1639)); the Gemini job's redeploy.
2. **#1658 and #1669**, as cars: both built, on cart #1681 (0.5.34.1). After its release, by hand, the first
   deployment's `setup.sh --views` and `check-views.mjs` (`v_cars`' links; the first product's read as before until then).
3. **The token**: the owner grants `github-reviewer-token` access to the deployment's repository.
4. **The deployment's checkout**: its `rational-trains.env` and product file; the board and its fields; the
   labels and a milestone (`deployment.mjs --labels` prints the commands).
5. **The machine**: the dispatcher's `--install`, the watchdog's instance, in manual mode, between trains; and
   Claude Code's trust of the checkout folder, once (§5).
6. **`deployment.mjs --check` in that checkout: no ❌.** Then the first write, and the first car. The first train
   starts on its first green tick (§8, item 16); one whose signal cannot turn green is started with
   `dispatch.sh --start <train>`, by a person, on the owner's go.
