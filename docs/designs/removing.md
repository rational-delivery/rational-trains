# Removing or reinstalling Rational Trains

> **Status:** built · **Issue:** #436

For a person whose repository holds a copy of Rational Trains (a `rational-trains/` folder and a
`rational-trains.copy` file at its root), or pins a release (a `rational-trains.pin` file there), and who wants it gone,
or wants a fresh copy over one too old to update.
One command does both halves, this machine's and the repository's (#436).

## When to use it

- **To remove the system** from a repository and from this machine.
- **To reinstall over a copy older than 0.7.9**, which has no `train/update.mjs` to update with. `bootstrap.mjs`
  refuses such a copy and names this command. A copy from 0.7.9 on updates instead:
  [Updating Rational Trains](updating.md).

A copy older than 0.7.9 has no `uninstall.mjs` either. So the command runs **from a checkout of the system**, with
`--root` naming your product's checkout, as `bootstrap.mjs` does:

```bash
node <system>/train/uninstall.mjs --root <product> --dry-run
node <system>/train/uninstall.mjs --root <product> [--remove-product] [--keep-journal] [--drop-edits]
```

`<system>` is a checkout of the system, as for `bootstrap.mjs` ([The setup wizard](setup-wizard.md)). `--dry-run` prints what it would remove and writes nothing. Start with it. `--keep-journal` is for a reinstall that carries this installation's records on ([A reinstall under the same name starts clean](#a-reinstall-under-the-same-name-starts-clean-674)). `--drop-edits` is for a pinned product ([A pinned product](#a-pinned-product-2756)).

## Before you start

- No train, tick or release runs on this machine. The command checks it the way an update does and stops otherwise,
  with nothing written (exit 3).
- Your product's tree is clean, and it has no branch named `rational-trains/uninstall` yet. Otherwise it refuses, with
  nothing written (exit 2). A lane's sandbox in `.claude/worktrees/` is not counted as an untracked file: step 3
  judges it (#680).
- In a pinned product, the laid `rational-trains/` is as its release has it, or you add `--drop-edits`
  ([A pinned product](#a-pinned-product-2756)).

## What it removes

**This machine's side comes first**, and only when this checkout really is a deployment here: its
`rational-trains.env` is there, and the dispatcher's worktree, when it is still there, is a worktree of this repository
(the guard `update.mjs` uses, rt#394). Otherwise it prints `the machine: skipped` and leaves the machine alone. A rerun
after a failed step finds the worktree gone and finishes the steps below for the deployment `rational-trains.env`
names; a step with nothing left to remove does nothing (#580).

1. The dispatcher's schedule line (crontab) or LaunchAgent, as `dispatch.sh --uninstall` removes it. A line for the
   same deployment that runs another worktree is kept, and so are that deployment's conductor and car worktrees,
   watchdog, state, telemetry and inbox (steps 3 to 7); only the dispatcher's worktree of this checkout goes.

   Then the conductors (#670), whose sessions no dispatcher is left to close: the session of a train that reads
   `arrived` or `closed` is closed as the dispatcher's tick closes it, idle and with no client attached, and its
   processes are given ten seconds to end. Idle is a minute of silence here (#1107), never more than
   `DISPATCH_IDLE_MINUTES`: the uninstall does not keep a finished train's worktree for the tick's fifteen minutes.
   Any other conductor session, working or not judged, is kept and named with the command that stops it,
   `tmux -L <socket> kill-session -t =train-<N>`.
2. The dispatcher's worktree (`git worktree remove`; it is never forced). One a process still runs in, a conductor's
   doorbell among them, is kept and named with `kill <pid>` (#679). A `tw` tab that shows this deployment is named
   as `tw`'s (#1107), `tw's tab for <deployment> runs in it: close it, or kill <pid>`; without that, its loop ends by
   itself at its next restart (hourly, or when its view ends), since `tw listed` no longer finds the deployment in the
   schedule, and the tab closes with it.

   A worktree that is, or holds, the checkout `--root` names is kept in steps 2 and 3 and named with its command
   (#641): the uninstall's commit is made in it.
3. The deployment's other worktrees (#603), as `git worktree list` names them: each conductor's under the state
   folder's `conductors/`, the lane sandboxes inside them or in your checkout's own `.claude/worktrees/agent-<id>`
   (#680), and each car's or close-out's beside your checkout (`<deployment>-wt-<n>`, `<deployment>-wt-closeout-<n>`,
   `<OLD_WORKTREE_PREFIX><n>` and `<OLD_WORKTREE_PREFIX>closeout-<n>` for the first deployment). Every other worktree `git worktree list` names is kept and named with its
   command, never removed: it may be another deployment's or yours (#759).
   Each goes by `git worktree remove`, never forced, after the worktree reaper's own checks, whatever its age or its
   PR. One is **kept, and named with the command that removes it**, when it holds a change or an untracked file, a
   commit on no branch the remote advertises (its `HEAD` and `train/*`), a process working inside it, a lock, or a
   kept worktree inside it, or when any of that cannot be read. The lock Claude Code puts on a sandbox holds it only
   while the process it names lives; once that is gone, the lock is lifted for the removal. Its folder is never
   removed some other way.
4. The watchdog: its timer disabled (or its LaunchAgent unloaded), and its copies in `~/.local/lib/rt-train/`;
   that folder too once it is empty. What an install from before 0.7.18 left under the old names goes the same
   way (#494): its `OLD_MACHINE_NAMES.watchdog` timer, its copies in `~/.local/lib/<OLD_MACHINE_NAMES.dir>/`, and that folder, or the
   link the update left there, once it leads nowhere. So does a dispatcher's worktree still named
   `<OLD_MACHINE_NAMES.dispatcher>[-<deployment>]`, beside the new one.
5. The deployment's disposable state files: heartbeats, lanes, doorbells, the dispatcher's state and pause, the
   tick lock, the pause's lock and the health check's record with its push, `health.json` (#948), the host clock, the train's signal and inputs, the snapshot, the held session-hook keys,
   `pending-names.json`, `update-migrations.json`, the activation record, `activation.json` (#935), the review rounds' activation marker, `review-rounds-active.json` (#1807), and the self-wait watch's record, `self-wait-watch.json` (#2061); the gate's `gate-waits/` and its admissions, `admitted/`
   (#828: a reinstall under the name admits its trains anew), and `conductors/` once empty.
   Nothing else in the state folder goes, and never the folder itself. A named deployment's `install.json` there is
   marked removed (#674), so an install under the same name again starts clean (below).
6. Telemetry: the machine's token is revoked with the receiver by the running system's own
   `quality/telemetry.mjs --revoke --root <product>` (#1107), which removes the token; then the salt and the
   deployment's outbox (`~/.rational-trains/telemetry/<deployment>/`, its daily `stamp` with it, so a reinstall under
   the same name exports at its first tick). The revoker is bound to this deployment: `--root` reads the product's
   settings, never the running system's checkout's, and the uninstall hands it this deployment's name, `HOME` and
   receiver (`RT_DEPLOYMENT`, `RT_TELEMETRY_URL`), so it never revokes another deployment's token, and a rerun after
   the copy went still revokes. A token not revoked (no receiver named, the receiver did not answer) stays, the run
   exits 1, and the line names the command that revokes it later. The deployment's own settings file
   (`dispatch-<deployment>.env`, which may name the receiver) stays with it, named, so a rerun of the uninstall
   revokes at the same receiver and removes the file then (#1143).
7. The deployment's inbox folders (`~/.rational-trains/inbox-<deployment>.<install id>`, and the
   `inbox-<deployment>` a first install under the name left, where `RT_INBOX` is the system's default) when they
   hold no file but those in `processed/`; one with a file not yet processed is kept and named (#759). A named deployment's
   `~/.config/rt-train/dispatch-<deployment>.env` goes too, and its copy under the folder's old name, `OLD_MACHINE_NAMES.dir`,
   but under `--keep-journal`, which keeps them, named, for the reinstall to carry on with (#2061).
   The `RT_CLAUDE_ACCOUNTS` it names are read before it goes, for steps 9 and 10 (#641).
8. The deployment's caches (#668), `~/.cache/rt-<what>-<deployment>[.<install id>]` (or under `XDG_CACHE_HOME`) and their names from
   before #453, `ratio-<what>-<deployment>`; the caches every deployment shared before 0.7.18, `ratio-<what>`, go
   with the last deployment here and are named by any other (#759); and its tmux sockets, `/tmp/tmux-<uid>/rt-trains-<deployment>` (or under
   `TMUX_TMPDIR`) and `<OLD_MACHINE_NAMES.socket>-<deployment>`, once no server answers on them. A socket whose server still runs
   is kept and named with `tmux -L <socket> kill-server`.

   The plugin refresh's locks (#957), one per Claude account in `~/.rational-trains/plugin-refresh/`: each free one
   goes while the uninstall holds it, and the folder once empty; one a refresh holds is kept and named. The next
   refresh lays its lock again, and one that opened a file the uninstall removed takes the new file's lock (#1047).

   The machine's own locks in the state root, `~/.rational-trains/activation.lock`, `journal.lock` (#1189) and
   `upgrade.lock` (#2675), which every deployment here takes: kept and named while another deployment is left, and with the last one each free one
   goes, one still held being named.

   A path an update left reachable through a link from an old name to the new one (`~/.local/lib/<OLD_MACHINE_NAMES.dir>`,
   `~/.config/<OLD_MACHINE_NAMES.dir>`) is named once, as the real folder, and the link as a link (#667); a link that leads
   nowhere is removed as a link, never left in place (#618).
9. The session hook and the skill pointers that every deployment on this machine shares. With another deployment
   left, they are reconciled to it: its `SessionStart` entry, the hook's copy and its pointers stay, rewritten only
   where they already were (#1107): an uninstall on a `HOME` that never had them writes none. With none left,
   the system's marked `SessionStart` entry and the hook's copy are removed, and every marked skill pointer is pruned
   from `~/.claude`, each `RT_CLAUDE_ACCOUNTS` folder and `~/.agents`, where Codex and Orca read them (#2865); a `hooks`
   key the entry leaves empty goes with it (#759). A hook or a skill without the system's mark is never touched, and the
   `skills` folders themselves stay.

   A pointer runs `rt skill <name>` ([The skill pointers](updating.md#the-skill-pointers-2865)). A release before 0.8.14
   does not know these: its own uninstall leaves them, so run the uninstall of 0.8.14 or later. Where every deployment
   left is on such an older release, this step takes the new pointers back, and that release's next tick writes its own.

   And `tw`, the dashboard of every deployment's `train-watch` (#732): its copy, `~/.local/lib/rt-train/tw.sh`, and
   its link, `~/.local/bin/tw`, are the machine's, kept while another deployment is left (`kept: tw …`), and go with
   the last one, `~/.local/lib/rt-train` too once empty. A `~/.local/bin/tw` that is not the system's link, and your
   own `~/bin/tw`, are never touched. Its tmux socket, `/tmp/tmux-<uid>/watch` (#1189), is named as kept while
   another deployment is left, and goes with the last one once no server answers on it.
10. The plugin's entries the setup wrote into your Claude accounts (#2870), below: given back with the last deployment,
    kept and named with who uses them otherwise.
11. With no deployment left here, the folders an install made, `~/.local/lib`, `~/.claude/logs` and `~/.config/rt-train`,
    once each is empty (#759): another deployment's schedule writes its log into `~/.claude/logs`. Then the link an
    update left at `~/.config/<OLD_MACHINE_NAMES.dir>`, once it leads nowhere (#828); while it leads to a folder that still holds a
    kept file, it is named as kept.

**Then the repository's side**: one commit on a new branch, `rational-trains/uninstall`, from your HEAD. Nothing is
pushed. It removes `rational-trains/`, `rational-trains.copy`, `rational-trains.env.example`, the system's skills in
`.claude/skills/` (one folder per skill of the copy), and the issue templates the system laid: the ones whose text is
a release's. A template you edited is kept, and so is one from the system's copy era, written while it lived inside
its first product (#606), which holds that product's own lines (#641).

A skill the copy no longer ships, which a newer release put in `.claude/skills/` before a rollback (an older copy's
sync removes only the copies of skills it ships), goes too (#1393), file by file: a file goes when your HEAD's history
once held its exact bytes at its path under `rational-trains/skills/`, and the folder goes once nothing else is in it.
A file of it with other bytes, a change or a file of yours, stays, named on a `kept on purpose:` line. A folder of a
name the copy never shipped is your own skill, and is never read.

The same commit takes the plugin out of your `.claude/settings.json` (#763), where the wizard's plugin step put it:
exactly `extraKnownMarketplaces["rational-delivery"]`, `enabledPlugins["rational-trains@rational-delivery"]` and the
skill-loading rule's `skillOverrides` entries (each system skill's bare name `off`, its `rational-trains:<name>` `on`),
each listed with a `-` line in the dry run, and the exact pair of a skill a newer release ruled and a rollback kept
(#1393), with or without its folder; and the factory's allow rules in `permissions.allow`, each the setup or an
update added (#2156), a rule of yours beside them kept. Every other key stays, and a container those entries alone
filled goes; a file they alone filled is removed. A settings file that does not parse is kept as it is, its plugin entries with it,
on a `kept:` line that says why: the uninstall never writes over it.

### The plugin in your own Claude accounts (#2870)

The setup's answer `user` writes three things into each account's own `settings.json`: the marketplace, the plugin turned on, and the
overrides that keep each skill listed once. It records each write in `state.db`, with what was there before
([the record](setup-wizard.md#the-plugin-for-one-person-2869)). The uninstall undoes them by that record alone, never by what an entry
looks like, since Claude Code writes the same ones:

- **What it takes back.** An entry that is still what the setup wrote goes, or goes back to the value it replaced. Each is a `-` or `+` line,
  the same in the dry run, and every other key keeps its bytes. An update that moved the marketplace's release moved the record with it, so
  that entry is still the setup's.
- **What it keeps, and says.** An entry you changed since (`kept in <file>, changed since the setup wrote it: …`), and one the setup did not
  write (`kept in <file>, which the setup did not write: …`): one that was there before, or every one in an account with no record.
- **When.** Only where nothing else on this machine uses the plugin: no other deployment is left in the schedule, and no other project's
  `.claude/settings.json` or `.claude/settings.local.json` turns it on. The projects are those your accounts opened (`.claude.json`) or
  installed the plugin in; another checkout of this product is not one. Otherwise nothing is taken, and one line names the files and who uses
  them.
- **While an update of the plugin runs in an account**, the uninstall waits up to a minute for it, since the update puts back the settings it
  saved. Past that the account is left as it is with its record, on a `FAILED:` line: run the uninstall again.
- **A file that does not parse** is left as it is with its record, on a `FAILED:` line, and the run exits 1. The other accounts are given
  back, and the uninstall run again finishes it. One the setup never wrote into is only a `kept:` line.

### A pinned product (#2756)

A product with a `rational-trains.pin` holds its release in a laid `rational-trains/` that git ignores
([How a release is laid](binary-install.md#how-a-release-is-laid-2749)). There the removal takes these too, each
named by the dry run:

- `rational-trains.pin`, in the commit.
- The line `/rational-trains/` of `.gitignore`, in the commit. Every other line stays, byte for byte.
- The laid folder, a `node_modules` in it included, deleted from this checkout once the commit is made, with the lay's lock, `rt-lay.lock` in the
  checkout's git folder.

**An edit in the laid folder is never lost without your word**, since git holds no copy of it. The folder is compared with
the manifest the pin names. Where a file is changed, added or missing, the command refuses (exit 2, nothing written) and
names the files, ten at most. It also refuses where the folder holds another release or the pin cannot be read. Copy out
what you want to keep, then run it again with `--drop-edits`, which deletes the folder as it is; `rt lay` puts the
release's own files back instead. The folder is compared once more just before it is deleted. If it was edited meanwhile,
or a lay holds it, it is kept and named with the command that deletes it, and the run exits 1.

**With nothing laid**, as in a fresh clone, the names of the system's skills, whose copies in `.claude/skills/` the commit
takes, come from the installed release the pin names. Where that release is not installed either, the command refuses, since
it cannot tell those skills from yours: run `rt lay` there first.

The installed releases in `~/.local/share/rational-trains/versions/` stay: `rt prune` removes them. A laid folder in another
clone, or in another worktree the steps above kept, stays too. Once the removal merges there, git shows it as untracked:
delete it by hand.

The Factory Center hub moves to a surviving deployment first ([Operations center](operations-center.md)). Where none ships
the hub's unit but one is pinned and not laid yet, its release is laid now, so the hub is not removed with this deployment.

## What it keeps

The dry run and the run both end the machine's side with a `kept on purpose:` line naming these paths, each only
when it is there (#759).

- **The journal**: `journal.db` and its `-wal` and `-shm` files, and every other database in the state folder. A
  reinstall under the same name never reads it as its own (#674): see below.
- The state folder's `reports/`, the local test runs' reports.
- **`rational-trains.product.conf`**, unless you add `--remove-product`. A reinstall reads it as it was, but for an
  unset or empty `RT_SYSTEM_REPO`, which the bootstrap sets to `none`, so the product's items stay in the product (#2061).
- `rational-trains.env`, `VERSION`, `CHANGELOG.md`, the lines bootstrap added to `.gitignore` and `.prettierignore`
  (a pinned product's `/rational-trains/` line goes),
  and every file of your product.
- The logs, each named where it is (#668): the dispatcher's log in `~/.claude/logs/` and its cron log beside it, the
  watchdog's log there on macOS, the session hook's `primary-after-move.log` in the state folder, and the plugin
  refresh's `plugin-refresh.log` in the state folder (#2860) and in `~/.rational-trains/` (#957): one file, named once,
  for a deployment with no name.
- `~/.config/rt-train/notify.env`, which every deployment here shares, and the first deployment's `dispatch.env`
  (or the same files under the folder's old name, `OLD_MACHINE_NAMES.dir`).
- With **no deployment left** on this machine, the files every deployment here shared, on a line of their own:
  `leases.db`, `state.db`, `release.lock`, the locks of the release queue's targets (`release-….lock`) and
  `usage-cache.json` in `~/.rational-trains/`, and each deployment's journal under `deployments/`; the empty `telemetry/` goes.
- A worktree, a conductor's session, a socket, a token or an inbox the steps above kept, each on its own line with
  the command that removes it.
- **Claude Code's trust of the conductors' folder** (`hasTrustDialogAccepted` in `~/.claude.json`, or in each
  `RT_CLAUDE_ACCOUNTS` folder's): the uninstall never edits that file, so it names the entry with the command that
  removes it, to run with Claude Code closed; until then a reinstall under the same name does not ask again (#759).

## A deployment that moved to another machine: obsolete (#2420)

When a deployment now runs on another machine, its state folder here can stay as that deployment's backup instead of
being removed. The dry run offers it; the command marks it and removes nothing else:

```bash
node <system>/train/uninstall.mjs --root <product> --obsolete "<where it moved>" [--dry-run]
```

- It writes `obsolete.json` in the deployment's state folder: where it moved, when, and by whom.
- The Factory Center hub lists the deployment greyed, "Moved, backup", with where and when, and starts no server for it.
- Its tick (`dispatch.sh --tick` and `dispatch.mjs --tick`), its watchdog and `update.mjs` do nothing and say why in one
  line. The tick takes no lock and runs no fetch, activation, ingestion or snapshot. The installed watchdog reads the
  mark itself, without a checkout.
- Its nightly test runs (`lib/test-executor/schedule.mjs --run night`, `coverage` or `train`) run nothing and say why in
  one line: no fetch, no test run, no journal collection (#2525).
- The marking names each of these, and checks that the installed copy reads the mark: the dispatcher's worktree (else
  the checkout) for the tick and the update, the launcher each of the deployment's running nightly crontab lines calls,
  and the installed watchdog. Where one predates the mark, it names that reader and its file, and says to update
  first, then mark again. Nights run by Cloud Scheduler's jobs are not this machine's, and the mark does not stop them.
- The shared journal pull leaves its journal as it is. Its dataset's pull is handed to another live deployment here,
  or removed with the last one.

To bring the deployment back to life here, delete `obsolete.json` and lay its pull again
(`train/journal-pull-schedule.mjs --install`).

## A reinstall under the same name starts clean (#674)

A repository deleted and made again under its old name, or a deployment removed and installed again, finds the
state folder, the inbox, the review cache and the journal's rows the earlier install left under its name. Read as
its own, they lied: on 0.7.18's acceptance a new rehearsal's proof read "✅ its train arrived" from the old journal,
and its first review landed as round 2 from the old review cache.

- **The install id.** A named deployment's state folder holds `install.json`: its `id`, the repository and the time
  it was recorded. The id keys every place the install writes: its caches (`rt-<what>-<deployment>.<id>`), its inbox
  (`inbox-<deployment>.<id>`, or `inbox/<deployment>.<id>/` in the reports bucket) and the `repo` stamp on its journal
  rows (`<owner>/<name>@<id>`, in SQLite and in BigQuery alike), which every reader's `ofRepo()` matches. No id
  (every install from before #674, and every first install of a name) keeps every name as it was, so an existing
  installation keeps its history. A cloud build has no state folder: `cloud-test.sh` hands the id in as
  `_INSTALL_ID`, and the nightly builds as `{{install_id}}`, each read as `RT_INSTALL_ID`.
- **Another install's state.** The setup wizard's deployment step reads the name's state folder before anything
  else does. It is another install's when `install.json` is marked removed (this uninstall's mark), names another
  repository, or the checkout's `rational-trains.env` does not name the deployment yet. The step then says so and
  asks `deployment.start`: `clean`, the default, records a new id, and the old records stay where they are, unread;
  `keep` carries them on under the old id. **`--keep-journal`** (#1982) marks the removal as a reinstall's
  (`keep: true` in `install.json`), and the step then proposes `keep` for the same repository: the reinstall an update
  outside its range asks for ([Updating](updating.md#outside-the-range-a-reinstall-that-keeps-the-journal)).
- **The other readers**: the weekly report's queries match `{{journal_repo}}`, the stamp itself, and the deployment
  check's count of Gemini reviews binds it; the probe job is handed `RT_INSTALL_ID` by `probe.sh`. The dashboards'
  links built from `repo` (`v_cars`, `v_trains`) carry a clean start's `@<id>`.
- **The Gemini recovery and the inbox ledger** (#725): a Gemini run's label carries the stamp (the job still clones
  the repository alone), and `gemini-runs.mjs` recovers only the runs whose stamp is this install's; the station's
  ledger lookup reads only this install's claims of its repository, so a clean start's hand-back that an earlier
  install's file shares a name with is taken, not skipped.

A rehearsal's `rehearsal.mjs --delete` prints this command for each of its clones
([The setup wizard](setup-wizard.md)), then reads back its telemetry folder, its token and anything in its state
folder but the databases and `reports/`.

## Reinstall

The command prints the bootstrap to run next. Run it from the same checkout of the system, on the
`rational-trains/uninstall` branch, which bootstrap takes as its start:

```bash
node <system>/train/setup/bootstrap.mjs --root <product>
```

It installs the release on a branch of its own, keeping your product file. Where a committed copy was removed,
the printed command ends in `--copy`, so a copy comes back; without that word the product starts on a pin
([which of the two](setup-wizard.md#a-pin-or-a-committed-copy-2830)). Then `/rt-setup` installs this
machine's side again ([The setup wizard](setup-wizard.md)).

Run from the copy in your product (`node rational-trains/train/uninstall.mjs --root .`), the command has just
removed that copy, so it prints a clone of the copy's source (the pin's `RT_PIN_SOURCE`, else the `source` line of `rational-trains.copy`) beside
your product first, then that clone's bootstrap (#671).

To update an old copy in place instead, with no removal:
`node <system>/ci/copy-refresh.mjs --root <product> --to v<version>`.

## To keep it removed

Push the branch and open its pull request:

```bash
git -C <product> push -u origin rational-trains/uninstall
cd <product> && gh pr create --head rational-trains/uninstall --title "Remove Rational Trains"
```

## The plugin itself (#778)

The uninstall never removes the plugin itself (its only `claude` command is `claude plugin list --json`, which
reads where the plugin is served): it ends with the plugin's own removal, printed for you to run from
your own terminal, after the commit's lines. Each command names the scope the plugin was found at, and the account (#2870):

```bash
cd <product> && claude plugin uninstall rational-trains@rational-delivery --scope project
CLAUDE_CONFIG_DIR=<another account> claude plugin uninstall rational-trains@rational-delivery --scope user
```

An installation of the local scope reads `--scope local`. The project scope
names this product's installation alone, and `cd <product>` names the product it is for: from
any other folder the same command reads another project's settings. The user scope serves every project of its account, so its command
is printed only where nothing else on this machine uses the plugin, by the rule [above](#the-plugin-in-your-own-claude-accounts-2870);
otherwise a `Kept:` line names who does. An account with no installation for this product gets no command. The plugin's saved data
(`~/.claude/plugins/data/<id>/`) normally goes only when its last installed scope does, subject to Claude Code's own
retention rules; add `--keep-data` to keep it whatever the scope.

**The marketplace is optional, shared cleanup.** The uninstall reads `claude plugin list --json` from the product
(the listing alone, for the account its `CLAUDE_CONFIG_DIR` names) and prints

```bash
claude plugin marketplace remove rational-delivery
```

only when no other installation takes a plugin from `rational-delivery`: a user scope still in use, or a project or local
scope of another product. When one does, it names each one and keeps the marketplace. When the listing cannot be
read, it says why, asks you to run `claude plugin list` first, and prints the command. Without `--scope`, the removal
leaves every scope: every plugin installed from that marketplace is uninstalled, and their saved data can go with
them.

Trusting the product's folder from another Claude account on this machine (the machine step asks you to, from your
own account) makes Claude Code add the product's marketplace and the plugin's cache to that account too (#1189).
The uninstall reads each account of the machine (`~/.claude` and each `RT_CLAUDE_ACCOUNTS` folder) whose
`plugins/known_marketplaces.json` holds `rational-delivery`, besides the one the listing read, and names the same
removal for it (with `CLAUDE_CONFIG_DIR=<its folder>` for any but `~/.claude`) and the cache's `rm -rf`, after the plugin's own command there, when its
`plugins/installed_plugins.json` holds no other installation from the marketplace; otherwise it names those and keeps it.

## Checked end to end (#610, #689)

Five walks run the commands a person runs, under a temporary home with stand-ins for `crontab`, `systemctl`,
`launchctl`, `gh` and `gcloud`; nothing touches the machine's own:

- **Linux, the update**, the three `cloud-reviewer/test/pre-opening-smoke-<machine>.test.mjs` files (#1665: `fresh`,
  `upgrade` and `watch`, each on a machine of its own, `fresh` and `upgrade` each closing with its own leftovers
  sweep and stand-ins check; their shared helpers are `pre-opening-smoke-helpers.mjs`): two deployments installed by the wizard;
  an update from the real previous release (its archive, `ci/test/fixtures/previous-release.tar.gz`, `git archive`
  of `v0.7.18`, checked by its release commit) by its own updater: the lockfile-free product stops at the trial,
  before a pull request, and passes once its install command is set; the pull request touches the system's files
  alone, the trial has a folder of its own, and the machine step takes the old display name out of
  `rational-trains.env`, keeping every other byte. A second product beside it pushes to a phone, and its push and
  skills stay its own. The system's own checkout migrates its machine by `update-migrate.mjs --machine`. Then an
  uninstall of each deployment, a reinstall under the same name, and a **leftovers sweep**: every path under the
  home whose name holds the deployment's, and every worktree of its checkout, is the journal, the reports or a path
  a `kept` line of the run names. The home holds `~/.cache`, `~/.claude/logs` and the tmux folder (`TMUX_TMPDIR`),
  where the walk lays the caches, the watchdog's log and a socket with no server that a Mac's run leaves (#668).
- **Linux, the setup**, `cloud-reviewer/test/setup-smoke-689.test.mjs`: a fresh product installed as the agent
  installs it: the plan, whose preflight takes a checkout left on its merged install branch back to `main`; the
  terminal's quick start (each question under its step and number, a key refused and never said back, the consent
  typed, a no that writes nothing); an answers file holding a key, refused; the dry run; the runs on the person's
  yes, with their own commands run in their terminal, until the deployment check itself reads green and Next steps
  leaves nothing; a rerun that changes no byte. Then an uninstall, the sweep, and a reinstall under the same name
  that the wizard starts clean, with an install id of its own (#674).
- **Linux, the bridge**, `ci/test/update-bridge-smoke.test.mjs` (#936): one deployment on the bridge, its
  machine step recording the baseline and making the SQLite journal, then three releases merged through
  `update.mjs`. A candidate whose migration fails: its tick runs the installed release, `activation.json` names the
  step, the session keeps the primary. The fixed candidate, merged while a train holds `dispatch-lock.json`: the
  train's conductor reads the key it retires with a notice, and nothing is activated until the train ends; then the
  tick activates it, its migration takes the key out, the installed copy's journal open keeps the newer views, and
  the station takes an envelope one release newer, naming the column it lacks. Beside it, a `v0.7.18` copy still on
  the machine refuses that envelope whole and replaces the newer views under their stamp: why an extended producer
  waits until no pre-bridge reader or installer is left (#961). Last, a real `update.mjs --machine`, refused while a
  tick holds the lock, then activating the next release with `caller: "update"`, and an uninstall with the sweep.
- **Linux, provenance**, `ci/test/provenance-smoke.test.mjs` (#946): a release tagged, its artifact published
  once through `release-artifact.mjs` and verified; a tampered copy fails the verify and is refused by the copy
  refresh with nothing laid; the deployment's `update.mjs` then refreshes its copy from the checked artifact, and the
  tick activates it. A car-result put on its own plugin and settings, a test run and a car review each written by
  its own journal writer: after a station on other settings takes their files, every row carries its producer's
  `rt_version`, `plugin_version`, `node_version` and `settings_digest`, the shadow files add no second row, each
  digest has one snapshot, and a secret is only `set`. A first deployment on a stand-in BigQuery: a Gemini run
  without provenance lands with NULLs, the backfill records `legacy_repo` and sets the NULL `repo` rows, and its
  second run updates none. `reproduce.mjs` opens a sandbox at the release with the producer's snapshot read back from
  the journal; then an uninstall with the sweep.
- **macOS**, `cloud-reviewer/test/schedule-macos.test.mjs`: `dispatch.sh --install`, `--status` naming the
  LaunchAgent and no crontab line, `machine.mjs --watchdog`, a dry run through the old names' links naming each path
  and the LaunchAgent once, and an uninstall that leaves no agent and names the watchdog's log.

A known gap: a reinstall of the same version is refused while the first install's merged branch,
`rational-trains/install-v<version>`, is still in the checkout, and the wizard's move back to `main` (#656) keeps it:
delete it first (`git branch -D`, once its pull request has merged).

## Exit codes

0 done, 1 a step failed (the line says which and what to do), 2 refused with nothing written, 3 something runs
with nothing written, 64 usage.
