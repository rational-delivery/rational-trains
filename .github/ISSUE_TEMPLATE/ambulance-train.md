---
name: Ambulance train
about: The control document of an Ambulance train (🚑💉) - step 0 collects the open P3s and retrospectives into the owner's decision list; then the audits and the fixes
title: "Autopilot train: 🚑💉 Ambulance #<n> 0.5.<x> (<cars>)"
labels: P2
---

<!--
The control document of an Ambulance train (#661, #687): the train that pays
down what the earlier trains left open, every few trains. It is
autopilot-train.md with the Ambulance's parts: the Kind line, step 0 (the
decision list), the go box for it, the audits and the scorecard. Every other
section is autopilot-train.md's, as it is there: change it there first, then
here (rational-trains/cloud-reviewer/test/ambulance.test.mjs fails when the standing
sections differ). docs/designs/ambulance-train.md has the rules and why.

File it like any train: in the train's milestone, with a priority label, and,
where the deployment has a board (`RT_BOARD_NUMBER` is a number; `none` or
unset is no board), on the
Roadmap board with a Status (rational-trains/instructions/roadmap.md); with no
board the journal holds its state and nothing is added. Its cars are this
issue's SUB-ISSUES, which apply links.

`node rational-trains/train/host.mjs issue create` bypasses this template: paste this body yourself.

The sections "Models", "Authority", "The gate before every car" and "The
mobile sweep before close-out" are the owner's standing rules (2026-10-12,
2026-10-04, 2026-10-05, 2026-10-06). They go into every train AS WRITTEN; the
owner should never have to repeat them. Change them only on the owner's word, in
autopilot-train.md first.
-->

**The control document for the autopilot session of <YYYY-MM-DD>.** A session that starts or resumes this train reads **this issue first**, then the instruction files its Rules section names (`CLAUDE.md` does not load them), then the body of the car's own issue. Nothing else is needed to know what to do and how.

This issue is also the run's memory. Each car leaves a comment here when it starts and when it lands. A session that resumes after a crash, a limit cut or the morning then reads exactly where the train stopped.

Baseline: `origin/main` = `<sha>`, **v<its VERSION>**. Open PRs: <none, or which>. Other sessions' worktrees: <none, or which; they are not touched>.

**Kind:** ambulance

The Kind line is the word alone, nothing after it (`signal.mjs --set-state` refuses any other line at the forming, and nothing forms on a default). It is what the dispatcher's signal reads: an Ambulance (🚑💉) may start past a red standard train (guard A2), never right after another Ambulance without the owner's box below, and never with an empty decision list. Train Guard's label starts with 🚑💉.

<!-- Optional (#989): this train's models, the owner's decision for THIS train. The model is never chosen
per car: the dispatcher forces one model on every subagent of a conductor. Either line goes under
the Kind line, outside this comment, on a line of its own with the value alone on it:

**Developer model:** claude-opus-5-6
**Conductor model:** claude-opus-5-6

The dispatcher starts the conductor with them (`--model`, `CLAUDE_CODE_SUBAGENT_MODEL`) in place of
its configuration (dispatch.env, then ROLES), and its start comment names the line. A value that is
not a model name the CLI takes starts nothing: it is said once on this issue, never replaced by a
default. docs/designs/train-lanes.md §7 has the rule. -->

**Short name:** Ambulance #<n>. It is the train's group label on Train Guard, so the owner gives it when the train is formed; without one, the title is cut to 20 characters.

**Version:** <0.5.x>. **The number first, then a full stop**, and anything else after it: Train Guard's label, the dispatcher's signal and `train-release.mjs` read the number this line opens with, and a train past `draft` whose line gives none is warned about (two trains once lost their label's version to a comma). The number is the train's one release, `node rational-trains/train/versions.mjs next --train` without its last `.0`. The train branch is `train/<this version>`, and Train Guard's label shows it.

**State:** draft. One word, which the tools keep: `draft` (planned, never taken), `ready` (formed, the cars linked, the owner's go ticked), `running`, `arrived` (released, the close-out passed, the retrospective posted) or `closed`. The journal holds it too, and so does the board's "Train state" where the deployment has a board (`RT_BOARD_NUMBER` is a number; `none` or unset is no board); `node rational-trains/train/signal.mjs --set-state <this issue> <state>` moves them all, with no board the line and the journal. The dispatcher starts only a `ready` train, on a green signal; `running` becomes `arrived` by itself once the release is Done and the retrospective is posted.

**Manual:** decided at step 0, from the owner's decisions: what they do by hand for this train, and when ("before the start, …", "after the release, …"), or `none`. Never a PostHog step: PostHog work is the sessions'. A car makes its own flag and its events' tiles; anything else (a rollout, a removal, a tile to delete) the conductor does at the close-out, on the owner's word where one waits on a decision. Until it says `none`, and while it is open, Train Guard's label ends with `· 🫵⛏️ ·`, as it does while a manual car of this train is open, a migration file it added is not applied on production, or a Supabase function it changed has not been deployed there since. When the owner has done it all, start the line with `done` (`**Manual:** done: …`, the rest kept as the record) and run `node rational-trains/quality/train-marks.mjs --train <this issue> --post`: the mark goes. **Once the train is recorded in the journal** (`signal.mjs --set-state <this issue> draft` records it), this line is prose and the mark reads the journal's rows instead: record each step with `node rational-trains/train/manual-step.mjs --train <this issue> --add "<the step>"`, close it with `--done <step>` (or `--drop <step> --why "…"`), or the owner ticks its box on the close-out's step 7, where the tools render it. A line that names steps the journal does not have is a `!!` line in `train-marks.mjs`, and the mark shows only once the train has arrived.

**What makes this issue a vehicle the dispatcher can see**: its board "Train state" where the deployment has a board (`RT_BOARD_NUMBER` is a number; `none` or unset is no board), and always its row in the journal, the key a tick finds a vehicle by. `signal.mjs --set-state <this issue> draft` sets it at the forming, with the line (and `ready` once the owner's go is ticked), and, with a board, puts this issue on it first when it is not there; with no board the journal's row is the key and nothing is added: form it that way, never by editing the State line alone. The title is only the fallback a tick reads to say, loudly, a `ready` vehicle the key missed: keep it `Autopilot train: …` for every kind, with `cart` or `ambulance` in the Kind line, never in the title's second word.

## Goal

Pay down what the earlier trains left open: the open P3s of their known-issues issues, what their retrospectives carried over, and what the audits find. Ordinary cars may not make the code-health numbers worse; this train makes them better, and adds nothing new.

<What the owner wants from this one, in their words where there are any.>

## Step 0: collect, then the owner's decisions (before the go)

1. **Collect.** From a worktree of `origin/main`: `node rational-trains/train/ambulance.mjs collect --train <this issue>` prints the decision list (a dry run); with `--post` it is one comment on this issue, edited in place (more than one past GitHub's size limit). It gathers, in this order:
   - **every open `blocks-trains` issue, first:** each one is decided here, one by one: fixed in this train, or **keep red** with the owner's reason (the signal's guard 4);
   - every open item of the known-issues issues (`Known issues from train #N (P3)`, the older `Train #N known issues (P3)`, the sweeps' `Mobile sweep for train #N … P3 findings`);
   - the **Carry over** of every retrospective since the last Ambulance (`^## Retrospective`);
   - the open lines of this Ambulance's `Shrink candidates for train #<this issue> (P3)` (step 2).
2. **Shrink**, beside the collect: `/deslop-shared-libs` starts from `node rational-trains/quality/coupling.mjs` (the paths three or more trains touched, and the pairs changed together). Each candidate that names the decision it would centralise becomes one `- [ ]` line, with its files, of an issue titled `Shrink candidates for train #<this issue> (P3)` (P3, its side label, and on the board where the deployment has a board (`RT_BOARD_NUMBER` is a number; `none` or unset is no board)); a candidate that names no decision is left out. Collect reads it beside the known-issues issues, so the owner decides each line in the same list.
   - **One comment-cleanup area per Ambulance:** one folder of the tree, the conductor's pick by its comment share (`docs/designs/static-analysis/eslint.md`, "The comment share"), is its own car: its comments brought to `AGENTS.md`'s comment rule and nothing else, proved by `node rational-trains/ci/static/comment-only.mjs --base origin/train/<Version>` (exit 0).
3. **Collect again once the train before this one has arrived:** its retrospective is the last to come in. A re-run keeps every tick, reason and group.
4. **The owner decides**, in the list itself: one box per item, **fix** (words after `fix:` name a group that shares one car), **drop** (the reason after `drop:`), **backlog** (a P3 of its own). A box under a section's heading decides every item of it with none ticked of its own. An item left unticked waits for the next Ambulance.
5. **Apply.** `node rational-trains/train/ambulance.mjs apply --train <this issue> --dry-run`, then without `--dry-run`: each fix becomes a car (a sub-issue of this issue, P3, Todo), a drop is closed with the owner's reason, a backlog item becomes a P3 issue of its own; each known-issues line it decided is ticked off with where it went, and an issue left with no open line is closed. It refuses to do anything while a `blocks-trains` item is undecided, and marks each item **applied** in the list, so a second run never repeats one.
6. **The scorecard before** (section below), then the plan table from the cars, the lane plan, `State: ready` and the owner's go.

## Before the start: the owner's go

- [ ] **The decision list is decided and applied** (step 0): every `blocks-trains` item, and the rest as far as the owner wants.
- [ ] **Authority** as below: ticking it hands every merge of this train, and its release, to the conductor (omicron-soft/rational-trains#601); left unticked, the other boxes still start the train, which runs, reviews and tests unattended while every merge waits for the owner (omicron-soft/rational-trains#1981).
- [ ] **Models** as below: the conductor writes no car's code, each car's developer is a subagent, by the roles the dispatcher's start comment names (never typed here).
- [ ] **Resources this train creates**, if any (GCP, Cloudflare, secrets, IAM roles), listed one by one: <none, or the list>.
- [ ] **Lanes: <3 by default, 1 or 2 for a train whose cars share most of their files>**, how many cars may be developed at the same time, each by its own developer subagent (Models). **Three is the default** again since 2026-10-26: two had been the default since the box overheated under three on 2026-10-14, and what made three safe since is the gate's load ceiling, each lane's test budget (`lane-budget.mjs`) and the tests running in the cloud where the deployment has one; the reason is `docs/designs/train-lanes.md` §1. `1` runs the cars one after another, one developer at a time: it is not "no subagent", and the conductor never builds a car itself.
- [ ] **Closing a finished conductor**: the dispatcher closes this train's tmux session (`🚅 #<this issue>`) only when the train is `arrived` or `closed` **and** the session is idle, and never one that is working.
- [ ] **The resume habit** (`rational-trains/instructions/trains.md`): to revive this train later for a hotfix, start a **fresh** session on this issue (a prompt such as `start a hotfix on #<this issue>`) rather than resuming the old one. A fresh session starts at about 60k tokens instead of 400–690k, and reads what has shipped since from `origin/main` and the train issues. The SessionStart hook already reports how far the checkout is behind.
<!-- Optional (#685): a train only ADDS feature flags. Only when this train takes a flag out of
the product's flag registry (RT_FLAG_REGISTRY), or changes one's default, owner, train or name: one
box per flag, ticked by the owner, the flag's name before the "(". The product's flag guard fails any
removal or change without its ticked box. Delete both lines when the train removes and changes no
flag: an unticked box holds the go. A removal is also named in the retrospective's Surprises. -->
- [ ] **Flags removed:** <name> (<owner issue>)
- [ ] **Flags changed:** <name> (<owner issue>): <what changes>
- [ ] <Any other decision the train needs, one per box, with the recommended option.>
<!-- Only when the last train to run was an Ambulance (the signal's guard A2): tick it to run another one
straight after. Otherwise leave it as it is: the signal reads it as "no", and it does not hold the go. -->
- [ ] Ambulance after Ambulance: yes

## Models (standing rule)

The roles are written once, in the tools: `ROLES` in `rational-trains/train/settings.mjs` (`dispatch.mjs` exports it), each changed by its `DISPATCH_*` variable in `~/.config/rt-train/dispatch.env` (`ROLE_ENV`), and over both this issue's optional `**Conductor model:**` and `**Developer model:**` lines. A train's issue only refers to them. **This section names no model and no effort level**: a typed value goes stale while the configuration moves on, as it did when this text said Sonnet 5.5 at high and the dispatcher started Opus 5.5 at medium, and a conductor reads this text. **The values this train runs on are in the dispatcher's start comment on this issue** ("By role: the conductor on … at … effort, its subagents on …, developers asked for …") **and in the conductor's start prompt** (`The roles (#832): …`), both written from the configuration at the start.

**The conductor runs on the conductor's model and effort** (`conductorModel`, `conductorEffort`). The dispatcher starts it so, with `--model` and `--effort` (`docs/designs/train-dispatcher.md`), and its session log reads that model with that `perTurnEffort`. A conductor started by hand (a resume) takes the same, as the start comment says them: `claude --model <conductorModel> --effort <conductorEffort>`, with `CLAUDE_CODE_SUBAGENT_MODEL=<subagentModel>` in its environment. **The conductor writes no car's code.** It plans, runs the gate, reviews, releases through the queue and keeps this issue.

**Every car's development is done by a subagent on the developers' model (`subagentModel`), at the developers' effort (`developerEffort`):**
- Start it with the Agent tool, `isolation: "worktree"`, the lane brief (`docs/designs/train-lanes.md` §5), and **`effort: "<level>"` passed on every such call**, the level the gate prints at the car's start. The dispatcher forces the model (`CLAUDE_CODE_SUBAGENT_MODEL`); **the effort is not forced**: a subagent that is not told inherits the conductor's (measured). The brief carries **the sandbox rule**: the lane's first act, in its sandbox and with no `cd` to the primary checkout, is `git worktree add` of its car's worktree at an absolute path beside the primary checkout; no other mutating git command runs in the sandbox; a refused command is reported to the conductor, never retried in another shape and never put to the owner.
- **Unless the car's issue names another level:** its own `**Developer effort:**` line wins over this default, for that car. The gate prints the level at the car's start (`settings: the Agent call for #<car> passes effort: "…"`), and that is the one to pass. The model is never chosen per car: only per train, by this issue's optional `**Developer model:**` line.
- **`Lanes: 1` means one developer at a time**, not "no subagent": the next car starts when the previous one has merged and is live on the branch, or, Authority unticked, is held for the owner's merge (its lane freed; a car that depends on it, or shares its files, still waits). A cart of small cars works the same way.
- The subagent takes its car to Ready for Deployment and stops; the conductor alone releases (Authority below).
- **The conductor watches its lanes** (omicron-soft/rational-trains#1585): at every beat it reads the heartbeat's `== lane watch:` lines (`rational-trains/train/lane-watch.mjs`, every process under its session, its lanes' included). On a self-matching wait or a wait on nothing it messages the lane (`SendMessage`) to stop that task (`TaskStop`) and wait on a PID or the line a script prints, and records it here; a lane that has not acted by the next beat is pushed as `⛔ BLOCK` and its car is stopped (re-routed or blocked), never left waiting. A silent lane is a question to the lane, not a block. A flag names the pid, lane, car, age and route, never the command.
- Every other subagent the conductor starts (a search, a read) runs on the developers' model too, which the dispatcher cannot tell apart: keep them few.

**The reviews** are as the Rules say (Sonnet 5.6, and round 1's other reviewers). **Codex reviews every car in round 1** (omicron-soft/rational-trains#1567), on the ChatGPT plan alone.

**A conductor never waits at a dialog.** Claude Code's own "Teach auto mode about your environment?" once stopped a conductor until a person answered it. Its lasting answer, **Don't show again**, is the owner's one machine-wide setting, made once by hand; a session never makes it. The dispatcher says once when a conductor's pane has shown a question for 5 minutes, naming the line, and never answers it, except a permission prompt: that one it answers No, never Yes, by its one key and nothing typed after it.

**The retrospective reads them back** (the close-out's step 8): the model and the effort of the conductor and of each developer, from their session logs, and what each car's session cost at API prices. **Each developer's effort is read per car** from `v_cars`: `developer_effort`, what its own session ran at, beside `set_developer_effort`, what its settings said; from its own session log only where the row has none.

## Authority (the owner, <date of the go>)

- **Full rights to release every car of this train through the release queue (`release-queue.mjs`), and the train through `train-release.mjs`.** With Authority ticked, the session merges and deploys each car itself.
- **Ticking the go's Authority box hands the merges over** (omicron-soft/rational-trains#601): it is the owner's yes to every merge of this train, each car's into the train branch and the release's into `main`, so no merge waits for another yes. **An owner who keeps the merges leaves it unticked** (omicron-soft/rational-trains#1981): the other boxes start the train, and the release queue takes each car, and the release, through every check to the merge and holds it there for the owner (exit 3): its tested candidate is the PR's head, one journal step per PR says so, and the car's lane is freed for the next car. Ticking Authority later lets the queue merge the held cars in order when the conductor runs it again, from the candidate it held, once it has read the go's digest again; a car the owner merges by hand has its step marked done.
- **No questions mid-run.** Anything outside the recorded rulings goes into the final report on this issue.
- **At any fork, take the recommended option.** Write the choice and the reason into the car's comment here, and keep going.
- **A fix car is inside this Authority, never a question** (omicron-soft/rational-trains#2203): a fix car for a defect the train's own work found (a review's verified P1 or P2, the close-out's triage, the mobile sweep, a gate or a check a car broke) is filed, linked as a sub-issue with its row in the plan, and run through the gate and the queue.
- **Widening a car's scope within its issue's goal is inside it too**, to make its Done-when true; a change of the goal is a question.
- **A question this Authority answers is never sent to the owner**: the choice is written in the car's comment here, as at any fork.
- **The order of two Ready cars at the queue is the conductor's, never the owner's question** (omicron-soft/rational-trains#1873): two cars Ready for Deployment that share a file are released with the plain queue command, one after the other, and the second brings the first in; a hold caused only by their order is resolved by the conductor running that command, and the owner is never pushed to run a command this Authority grants.
- **A full block stops the car, not the train.** A blocked action is never worked around. It is recorded here, the car stays where it is, and the train goes on to the next car that does not depend on it. A car still to run that needs its contract goes on over a stub (the Rules, below).
- **A refusal that states no reason is retried, never a stop**. A classifier refusal that states no reason (auto mode's bare `classifier:auto-mode`), of a step this Authority grants (the release, the queue, a merge, a gate), is retried as **the identical command** at every heartbeat or sooner, with one line here per attempt; after 3 failed attempts, one push to the owner (`rational-trains/train/notify.sh`), and the retries go on. Retrying the identical command is not working around a block. A refusal that states a reason ("Auto-Mode Bypass", "Interfere With Workloads") is a block, as above. **A variant or a wrapper of the command is never a retry.**
- **The conductor may start subagents for lanes**, up to the number of lanes set above: one subagent per car (the Agent tool, `isolation: "worktree"`), which takes its car to Ready for Deployment and stops. This is the request that the usual rule, agents only when asked, waits for. A lane has this same authority, minus the merge: **the conductor alone releases**, through the queue. The procedure is `docs/designs/train-lanes.md`.
- **Resources: exactly those listed above.** Anything else is a block.
- **Not included, ever:**
  - applying a migration (CLAUDE.md: by hand only), and writing to the production database;
  - creating a secret;
  - changing machine-wide settings (gstack config, `~/.codex`, `~/.claude/settings.json`);
  - touching another session's worktree or branch.

## The gate before every car (standing rule)

Before a car starts, **and only then** (a car already running is never stopped by it), run the repo gate, `rational-trains/train/gate.sh --train <this issue> --car <the car's issue>`. On GO it also moves the car to **In Progress**, and this issue with its first car (on the board where the deployment has a board (`RT_BOARD_NUMBER` is a number; `none` or unset is no board), with no board in the journal), and that moment starts the car's Dev Time:
- **Load:**
  - Too high means a 1-minute load above the core count, or a 5-minute load above three quarters of it.
  - Then the Chromium browsers are killed (the MCPs relaunch one on next use), and the load is read again.
  - **The ceiling** (the owner's ruling of 2026-10-14: a real load ceiling, WAIT, not kill-Chromium and go on): a 1-minute or a 5-minute load still above three quarters of the cores is a **WAIT**, exit 2: the car does not start, and the gate runs again every 10 minutes. It said GO to a third lane at load 7.2 on 8 cores the night the box overheated and switched itself off. A running lane is never stopped by it.
- **The 5-hour usage window** (the figure `/usage` shows, read from the account's usage endpoint):
  - **10% or more left: go** (a car with a fix round uses 6–8%).
  - **With lanes running, 10% + the share of each lane already running**: `--lanes-running <K>`. A Claude lane's share is 5% (`GATE_LANE_RESERVE_PCT`), a Codex lane's 2% (`GATE_CODEX_LANE_RESERVE_PCT`, an estimate of the Claude work it still causes). The lanes share one window. A running lane is never stopped by the gate.
  - **Under 10% left, or unreadable: do not start the car.** Wait, and re-run the gate **every 10 minutes**.
  - Start the car once the window has **reset**. Then keep going car after car, until the next time it is under 10% before a car.
  - Each pause and each resume is a one-line comment here, with the percentage and the reset time.
- **The weekly usage window** (read from the same endpoint): **under 10% left, or unreadable, the gate says WAIT** too (`GATE_WEEKLY_RESERVE_PCT`, 10% by default; lanes do not raise it). It resets in days, not hours: the pause comment here gives the percentage and the reset time, and the train waits for it. **One train may skip it**: only a train whose own head line says `**Weekly window:** ignored`, which is the owner's business decision, given in their go, for that one train (no session adds the line). The gate then says so in its output, and the 5-hour window above holds as ever.
- **The shared reading**: the usage service rate-limits its readers (HTTP 429). The gate asks again after an HTTP error (the service's `Retry-After`, else 2 s; at most two retries), keeps its last good reading in `~/.rational-trains/usage-cache.json` and uses one under a minute old instead of asking (its line says `read N s ago`). When the retries fail, a reading at most 10 minutes old with at least 10 points above the reserve in both windows stands in (`from the cache, N min old`); otherwise WAIT (usage unreadable), as before.
- **The car's settings**: the gate reads the car's own head lines and this issue's models (`rational-trains/train/settings.mjs`) and prints them in three `settings:` lines; the last one is the effort to pass on the car's Agent call, and all three go into the lane's brief. **A value the allowlist refuses is `GATE: STOP`, exit 3**: the car never starts on a default in its place; the line is fixed on its issue and the gate run again. A car whose `**Runs alone:**` says yes waits while a lane runs, and no car starts beside one In Progress.
- **How to poll it**: to wait for GO, run the gate and read its line `GATE: GO`. **Never the exit status of a pipe:** `gate.sh --check | tail -1` exits 0 at a WAIT, as any pipe does without `pipefail` (the gate's own status, 2 at WAIT and 0 at GO, `--check` too, holds only when it is the last command). After a WAIT on an unreadable window, wait **at least 5 minutes** before the next read.
- **The lane's lease**: last, before it prints `GATE: GO`, the gate takes the lease of the car's lane, `--lane <k>` (the lane the heartbeat names for the car; `1` without it), in the deployment's state store (Cloud Storage, or `leases.db` on this machine with `RT_GCP_PROJECT=none`) with a create-if-absent write. Of two gates for one lane at the same moment exactly one says GO; the other WAITs and names the car that holds it and when its lease runs out: start the car in a free lane, or wait. Every heartbeat renews the train's leases and releases a Done car's, or one held for the owner's merge (omicron-soft/rational-trains#1981), and the car's end, or its hold at the queue, releases its own; a conductor that dies frees its lanes 60 minutes after its last beat, with no one's help. **Who holds a lane:** `node rational-trains/train/lease.mjs show`. **Breaking one by hand**, only if it must be: `node rational-trains/train/lease.mjs break --lane <k> --generation <what show printed>`. A store that cannot be read is a WAIT. Every gate run, `--check` included, is one `gate_runs` row, written after the verdict and never changing it (`docs/designs/train-dispatcher.md`, "The lane lease" and "The gate's record").
- **How to wait for anything else** (a conductor once sat 27 minutes on a loop that waited for itself): use `node rational-trains/train/wait-for.mjs` on one thing: a **PID** (`--pid <n>`), a **file** (`--file <path>`), **the line a script prints** (`--line <text> --in <log>`), or a **PR check** (`--pr <n> --check <name>`), always with `--timeout <duration>` (for example, `--timeout 10m`). Never hand-write a wait loop. **Never `pgrep -f` or `pkill -f` with a pattern that is in the same command:** they match every full command line, the loop's own shell included, so the loop finds itself and never ends, and `pkill -f` kills its own shell. If a pattern is the only way, a character class does not match its own command line: `pgrep -f '[c]i/cloud-sweep.sh'`. The dispatcher says once, on this issue, when a conductor's pane has been silent for 20 minutes on a wait loop, and its nudge may wake it; neither ever kills the loop.

## The mobile sweep before close-out (standing rule)

The session **does not close until the product's mobile sweep has run** (the owner, 2026-10-06), where the product has one: the sweep, its profiles, its pages, its accounts and the targets it takes are the product's own, in its QA folder (`RT_QA_DIR`; `node rational-trains/lib/product.mjs qaDir` prints it). A product with none (`RT_QA_DIR=none`) runs the factory's own layout check there instead: `rational-trains/ci/cloud-sweep.sh --factory close-out`. It runs after the last car has merged and before the close-out issue is worked.

- **In Google Cloud**: `rational-trains/ci/cloud-sweep.sh --pages <the pages the train touched> close-out`, from a fresh worktree of the train's end state (`origin/main`, or the train branch: `--url` its preview).
  - **Profiles, pages and checks:** the product's sweep's, plus the pages the train touched, a screenshot of each.
  - **Accounts:** the product's test accounts, read-only where the product says so, **dev only**. The script refuses production, and any target the product's sweep does not take.
  - It prints the P1 and P2 findings and a one-page report link, and records the run in the journal's `sweep_runs`.
- **By hand on this machine, only as the fallback** (no Google Cloud, `RT_GCP_PROJECT=none`, or the cloud unreachable): the same profiles, pages, accounts and checks in a browser the session drives, against the app's dev server from a fresh worktree, on a port of its own (never 3000 or another session's port).
- **Findings, by severity** (working definition: **P1** a page or action is broken or unreachable on a profile, **P2** a clear visible defect with a way round, **P3** polish):
  - **P1 and P2: offer to fix them straight away**, before closing. A fix is its own PR, and the sweep runs again over it.
  - **P3: never fixed inline.** File **one** separate issue for the whole batch (the first sweep is the model), with the commit it looked at and how sure each finding is.
  - **Open the screenshots of every touched surface** in the report, per role: a check that passes can still show a layout gap.
- **What it cannot show:** what only a real device has (its own browser's quirks, safe-area insets, an installed app, the keyboard) and real touch. Those stay with the product's own checks on a real device. The sweep adds to them, it does not replace them.
- **Result:** one comment on this issue (profiles, pages, findings by severity, the report link, what was offered or filed), repeated in the close-out issue.

## The audits

Run over the codebase on the train branch, at the start (after step 0, before the first car), each from its gstack skill where gstack is installed (a person's optional tool, omicron-soft/rational-trains#110; without it the audit's line here says `not run: no gstack`):

- `/health`: types, lint, tests and dead code, as a baseline;
- `/cso`: a security audit;
- `/test-audit`: weak and duplicate tests, and the test-only code they keep alive;
- `/simplify` and `/deslop-shared-libs`: duplication, and shared code worth extracting. `/deslop-shared-libs` has already run in step 0's Shrink, and its candidates are in the owner's list: here it looks only at what the list did not take.

**The audits that find new work run only while the backlog is at or under its density** (omicron-soft/rational-trains#1483): with the decision list's **Backlog density** over (more open items than one per `RT_AMBULANCE_LINES_PER_ITEM` code lines, 500 by default), `/cso`, `/test-audit` and `/simplify` are not run. Their lines here say `not run: backlog over 1 per <N> lines`, and this Ambulance pays down what is open. `/health` runs either way, as the baseline.

**They finish before the first car starts**: every audit has ended and its summary is posted here before the gate is run for car 1, never beside a lane to save the wait. Once two of them overlapped the first wave, one re-running every Vitest directory, and with three lanes' tests beside them the box overheated and switched itself off.

Their findings are triaged like the reviewers': **each verified against the code**, the real **P1 and P2 fixed in this train as cars**, the P3 into this train's known-issues issue, for the next Ambulance. Also check the measurements themselves: for instance, whether the coverage report counts the files no test loads. Paste each audit's summary here, one comment each.

## The scorecard, before and after

The quality scorecard, **once it exists**: its figures on the train branch before the first car, and again at the close-out, both on this issue. The Ambulance only ever pays debt down: a figure that got worse is named in the retrospective. Until it exists, say so here.

## The train, in order

**The cars come from step 0:** each "fix" item of the decision list is a car, or a group's car, linked here by `apply`; the audits' verified P1 and P2 are cars too. With no open car the signal keeps this train red (guard A3: an empty decision list does not start).

One worktree, one PR and one release per car. **With lanes** (`docs/designs/train-lanes.md`), a car starts when every car in its **depends on** is **Done** (never from a predecessor's branch) **and** its **touches** overlap no car In Progress or Ready for Deployment. The release files (`VERSION`, the two notes, `package.json`, `changelog.generated.json`) never count as touches: the queue resolves them. The conductor fills both columns before the first car, posts the lane plan here, and keeps the heartbeat (`node rational-trains/train/heartbeat.mjs --train <this issue> --lane <k>=<car> --train-lanes <Lanes> --post`, which also reports the load; at the first beat, `--order <car>,<car>,...` when the cars run in an order other than this table's, so the status comment numbers them as they run) at least every 15–20 minutes, woken by a `Monitor` timer every 14 minutes and re-armed when it expires, until the train reads `arrived`, the close-out's fix cars included (one ran 31 minutes without a beat), with a beat right after every merge, the last car's too (the watchdog once paged about a car that had merged) (`CronCreate` never fires in a conductor session: §7 of `docs/designs/train-lanes.md`). Each lane's brief carries its test budget, `node rational-trains/train/lane-budget.mjs --lanes <Lanes>` (§3 and §5 of `docs/designs/train-lanes.md`). **Without lanes**, a car starts only after the previous one has merged and is live. **The cars are this issue's sub-issues**: link each one when the train is formed (`node rational-trains/train/host.mjs api -X POST repos/{owner}/{repo}/issues/<train>/sub_issues -F sub_issue_id=<the car issue's id>`). The train's live status is one comment on this issue, kept by `node rational-trains/quality/train-status.mjs --train <this issue> --post`, and every car report refreshes it. The table below is the plan; the status comment is the live state.

**Train Guard** (the Projects board's view) follows the train from its start where the deployment has a board (`RT_BOARD_NUMBER` is a number; `none` or unset is no board); with no board nothing is added to one, the journal holds every status below, `Car #` is this table's order, and the same commands run. Once the cars are linked, run `node rational-trains/quality/train-board.mjs --train <this issue> --post`: every car gets its `Train`, and a `Car #` in this table's order. When each car starts, the gate runs it again with `--start <the car's issue>`. **The statuses then move by themselves**: In Progress at the gate, **Ready for Deployment** when the car report finds the tests green and the last review round blocking nothing, **Done** when the car is merged into the train branch and `preview-verify.mjs` sees its preview serve the merge. **This issue** goes Ready for Deployment when `train-release.mjs` opens the release (every car Done, the close-out passed), and **Done** when `prod-verify.mjs` sees production serve it; a manual migration task may stay in Todo. Each move is timed, for Dev Time and Release Time (the train's: Ready to Done). **A manual car** (no PR) also starts at the gate and runs in its own worktree, and its last step is `node rational-trains/quality/project-fields.mjs --car <its issue> --post`. Keep the table's order and its `| N | #issue` rows: they are what `Car #` is read from.

| # | car | depends on | touches | developer effort | status |
|---|---|---|---|---|---|
| 1 | #<n>: <title> | — | <areas and files> | <generated from the car's own line: settings.mjs --table> | ⏳ |
| — | **cut line** (optional): the cars above it are the train's goal | | | | |

**The `developer effort` column** (the owner, 2026-10-12: "the level can be changed for each task; when planning, state the level you recommend") **is generated from the car issues, never typed**. The planner writes the recommended level on the **car's own issue**, a head line with the value alone on it, `**Developer effort:** xhigh` (`low` … `max`), and the reason on the lines below it (a small tooling car, money code, a migration); the car issue may also carry `**Review effort:**`, `**Reviewers:**` and `**Runs alone:**` (`docs/designs/train-lanes.md` §7). `node rational-trains/train/settings.mjs --train <this issue> --table --post` writes this column from them, and the gate writes it again at every car's start: `xhigh (issue)` from a car's line, `<level> (default)` without one. **The issue wins**, and the generator says where the table disagreed; a level typed here for a car whose issue has none moves to that issue's line. Without a line, the dispatcher's default (`ROLES.developerEffort`, changed by `DISPATCH_DEVELOPER_EFFORT`) is that `<level>`: the developers' effort the start comment names, never a value typed here. The model is not chosen per car: every developer runs on the train's model (forced). The retrospective reads each developer's effort from `v_cars`.

### The conductor's task list (standing rule)

**The conductor's first act, before the gate or any car, is a task list in its own session**, kept true for the whole run, so that the owner sees where the train is in the tmux pane (`tmux -L rt-trains attach -t train-<this issue>`) without reading a comment.

- **The re-read at the start is the first line**: before the first gate, the conductor reads the diffs of each car the dispatcher's start comment lists under "What changed on main", against the car's issue, and resolves each ❌ of its make-up paragraph. A car whose scope, a number or a path moved gets one dated paragraph on its issue ("Re-read against `main` at the start commit: …") and its row in the table above; otherwise one line here, "re-read against the start commit: no change in scope". Then the `Baseline:` line is set to the start commit. It never stops the train (`rational-trains/instructions/trains.md`, "The re-read at the start").
- **The lines:** the re-read; then one per car in this table's order, with its issue number; then one per close-out stage, in the close-out template's order: mobile sweep (0), Codex over the train (1), the end-to-end flows (1b), triage (2), the train's one release (2b), migrations by hand (3), Supabase functions (4), the train report (6), the scorecard after, beside the one from before, and the retrospective (8). This template's Close-out section is the list to copy: where it and the autopilot template differ, it wins. About ten to twenty lines. No line for the steps inside a car: the car's own comment here carries those.
- **It moves at every change of state:** the car being worked is `in progress`; a car is `completed` when its preview check has passed and it reads Done: the board says Done where the deployment has a board (`RT_BOARD_NUMBER` is a number; `none` or unset is no board), and with no board the journal says Done; the close-out stages the same way.
- **A wait is a line too:** when the gate says WAIT, or a lane is stopped by a limit, the current line says so with the time (`#799 waits for the 5-hour window, back at 15:00 UTC`).
- **With lanes,** each lane's subagent has its own list, which the pane does not show: the conductor keeps one line per running lane (the car and its state from the heartbeat), updated when it reads the heartbeat.
- **The issue stays the run's memory.** The list is the view, not the record. A session that resumes starts with an empty list and rebuilds it from this issue, its status comment and the heartbeat. Nothing is decided from the list alone.

### Not in this train

- <The decision list's items left undecided or sent to the backlog: the list says which, and the next Ambulance collects what is still open.>

## What's new

<Written for the client by the conductor before the release, from what the train's cars changed that a reader can see: plain words, no tracker numbers, no file paths, no dates. A train that changed nothing a reader sees says so in one honest sentence. `train-release.mjs` puts this section into the client notes file as the release's entry, and refuses while it is a placeholder.>

## Rules (rational-trains/instructions/, applied to this train)

- **The rules behind this section** are the system's instruction files, which `CLAUDE.md` does not load. The conductor reads them all before its first gate: `rational-trains/instructions/trains.md`, `rational-trains/instructions/reviews.md`, `rational-trains/instructions/release.md`, `rational-trains/instructions/roadmap.md`, `rational-trains/instructions/cloud-tests.md`, `rational-trains/instructions/migrations.md`, `rational-trains/instructions/todo.md` (the to-do list, at the final report) and `rational-trains/instructions/sessions.md` (the worktree, git writes, body files and SHAs), as `origin/main` has them (`git show origin/main:rational-trains/instructions/trains.md` and so on; where `origin/main` holds a `rational-trains.pin`, git has none of them, and they are in `~/.local/share/rational-trains/versions/<the release it names>/rational-trains/instructions/`): the checkout a conductor starts in is stale on purpose. A lane's brief carries this section, and the lane reads `trains.md`, `reviews.md` and `cloud-tests.md` in its own worktree before its car.
- **Worktree per car:** `../<deployment>-wt-<issue>`, the deployment's worktree prefix (`RT_DEPLOYMENT`'s name, or the first deployment's prefix, `worktreePrefix()` in `rational-trains/quality/sessions.mjs`, where it names none; any other name loses the car's session cost), branch `feat/<issue>-<slug>` (or `fix/` for a bug), **from `origin/train/<Version>`**, the train branch (a car cut from `main` would carry a hotfix's release files the branch has not merged yet, and the queue refuses it), then the product's install (`RT_INSTALL_COMMAND`) and a copy of its app's `.env`, where it has one (`RT_APP_DIR`). Beside it, `rational-trains.env` (the project, dataset and repository the tools run under) needs no copy: a worktree with none of its own reads the primary checkout's, and without either every tool stops with one message naming the file to create. Never touch the primary checkout.
- **Tests where the deployment runs them** before a push: `rational-trains/ci/cloud-test.sh`, in Google Cloud, or on this machine with `RT_GCP_PROJECT=none` (`node rational-trains/lib/config.mjs cloud` says which), and it records its own run. Single files may run locally between fixes.
- **Review of every car** (the `train-review` skill):
  - **Sonnet 5.6** runs locally (`claude-pr.mjs`, high effort, or `--effort xhigh` on money or data) and its triaged verdict gates the merge.
  - **Every other reviewer `RT_CAR_REVIEWERS` names** (Codex, Gemini, DeepSeek, Kimi; the car's `**Reviewers:**` line wins) reviews in round 1 only (rounds 2 and 3 are Sonnet's alone), and does not block.
  - **Codex reviews every car in round 1** (omicron-soft/rational-trains#1567) where `RT_CAR_REVIEWERS` names it, beside Sonnet, on the ChatGPT plan alone, never the Platform key. A run that failed, timed out, hit the plan's limit or found no ChatGPT login is said in the car report and never holds the car: it goes on Sonnet's round. Codex's verified real P1 and P2 are fixed like Sonnet's. Every finding is verified against the code before it counts.
  - Post the car report (`car-report.mjs --post`). It also writes the car's reviews and findings to the journal: the BigQuery dataset `rational-trains.env` names, or the SQLite journal on this machine with `RT_GCP_PROJECT=none`. A review of an earlier commit of the PR is kept as that commit's round by itself, so nothing has to be recorded before a fix is pushed.
  - **Rounds follow the ladder**. The same table is in `rational-trains/instructions/reviews.md` and the `train-review` skill:

    | round | who reviews | when it runs | what blocks the merge | everything else |
    |---|---|---|---|---|
    | **1** | Sonnet, and whoever `RT_CAR_REVIEWERS` adds (Codex and Gemini among them) | always | verified real **P1 and P2**: fix them | P3 and "Known issues" lines: verify against the code, then into the train's ONE known-issues issue if they fail silently |
    | **2, the last by default** | Sonnet alone | only after round 1's fixes | verified real **new P1**: fix it; a car with `**Review rounds:** 3` fixes a new P2 too, a two-round car one that is its own regression or in its subject, at its head with no new round. None found: **green light** | another P2 of a two-round car: verify, then append to the known-issues issue; P3 as round 1 |
    | **3**, only with `**Review rounds:** 3` | Sonnet alone | only if round 2 found and fixed a P1 or P2, and the car's issue says `**Review rounds:** 3` with its reason | verified real **P1**, and a **P2 that is the car's own regression or in its subject**, fixed at its head with no new round | **another P2: verify, then append to the known-issues issue; P3 as round 1** |
    | 4 | — | **never** | — | — |

    - "New" means not reported in an earlier round: something missed earlier, or a regression the fixes caused.
    - A stale review is not a reason for a round on its own. Only the ladder starts a round.
    - Gemini and Codex review round 1 only. Rounds 2 and 3 start neither, and the car report reads "not run (round 1 only)" there: never a missing review, and never a reason to run a model again.
    - Two rounds by default. A car takes a third only with a `**Review rounds:** 3` line on its issue and the reason under it, as money code may; without it the review tools refuse round 3.

  - Verified known issues go into the train's ONE known-issues issue with `node rational-trains/cloud-reviewer/known-issue.mjs --train <this issue> --pr <PR> --id <id>`. It files only what the triage marked `real`.
- **The train branch**: at the start the conductor creates `train/<Version>` from the commit the dispatcher's start comment names (`origin/main` as fetched at the start, which the plan was checked against; a conductor started by hand: `origin/main` as it fetches it) and pushes it. Every car branches from it and its PR **targets it**. A hotfix released to `main` during the train (a manual `0.5.x.y`) is merged into the branch (`git merge origin/main`, pushed).
- **A car carries no version and no release notes:** its note is `changelog.d/<its issue>.md`, a few flat bullets in `CHANGELOG.md`'s house style; a system car's (label `rational-trains`) is `rational-trains/changelog.d/<its issue>.md`, its first line `**Change:** breaking`, `feature` or `fix`. Each lane brief names its car's folder. The client's words are this issue's **What's new** section, not the car's.
- **The car's release goes through the queue** into the train branch: once the car is Ready for Deployment, `node rational-trains/train/release-queue.mjs --pr <PR> --train <this issue> --target train/<Version>` from its worktree. Under a machine-wide lock, one car at a time, it refuses a car that carries a version, brings no fragment, or brings it in the other side's folder or without its kind, brings the branch in (a merge, never a rebase), runs the tests on that tree, where `cloud-test.sh` runs them, and merges. It prints no announcement for a car: only a release into `main` prints one, and the session sends that to every live peer. A failure at any step leaves the car at Ready for Deployment and says why here. **The car's end** is the preview check it runs: `rational-trains/train/preview-verify.mjs` waits for the branch's preview **at the merge commit** (the product's Pages project, `RT_PREVIEW_PROJECT`; with `none` the car ends at its merge), loads it, then records it in the car's ride, sets the car **Done**, posts the **car summary** on the car's issue, fills the car's numbers on the **Projects board** where the deployment has a board (`RT_BOARD_NUMBER` is a number; `none` or unset is no board), refreshes this train's status comment and the **Quality history** issue. Only after that is the worktree removed.
- **The train's one release**, after the close-out has passed on the branch: from a worktree of the branch, `node rational-trains/train/train-release.mjs --train <this issue>` (one version, one CHANGELOG entry from the fragments, the What's new section above; the train issue to **Ready for Deployment**), then `node rational-trains/train/release-queue.mjs --pr <the release PR> --train <this issue>` into `main`, whose `prod-verify` sets this issue **Done** when production serves it.
  - **A red check holds that merge** (`rational-trains/instructions/release.md`, omicron-soft/rational-trains#2155): every check on the release PR's merge candidate, read through the code host, waited for until it registers and settles; a failed one, one not run (cancelled, or queued with no runner) and one still running at the limit hold, unless the owner writes on this issue `**Allowed red:** <check name>: <why>`, one line per check, its name exactly as the code host reports it (a matrix job's `macos (24)`). A session never writes that line.
  - Size the pass to the risk (the table in `rational-trains/instructions/reviews.md`).
  - **P1 and P2 only**. A car fixes those (in its last round, a P1, and a P2 that is its own regression or in its subject: the ladder above). Anything smaller is a known issue only if it fails silently: it goes into ONE known-issues issue (P3), never into another round or another car. The train stops once no P1 or P2 is open.
- **A blocked car may leave a stub, and the train goes on** (`rational-trains/instructions/trains.md`, omicron-soft/rational-trains#2143): where a car still to run needs a blocked car's contract, a stub keeps it and returns a neutral value, with a `STUB(#N)` marker and a test of its shape. It rides as a stub car of its own (its issue, branch and PR, never #N's number), its PR saying `Refs #N`, never `Closes #N`, with one comment on #N and one here. The same plan change moves each car it serves from depending on #N to depending on the stub car, and their gates wait for that plan's ingestion; a car added is a plan change, grilled again, with a fresh go only in `soft` (`RT_AUTOPILOT`). Every stubbed car is retried after the last runnable car, and its issue stays open, never Done, until its implementation is complete; still blocked then, its goal goes to a follow-up issue outside the train. No release into `main` goes out over a stub unless the owner accepts that stub by name.
- **Data:**
  - The accounts the product keeps read-only stay read-only (its own rules name them).
  - Writes happen only on dev, and only to test accounts' own rows.
  - No production writes.
- **Migrations:**
  - <none expected, or which>.
  - A car that needs one writes the file, **never applies it**, and says so in its PR. It merges only if the app works without it.
- **The product's own rules** (its UI standard, the words its copy keeps out, what a user-facing issue carries): its review facts (`RT_REVIEW_FACTS`) and its own skills say them, every car keeps them, and its review reads them.
- **Versions:** the train's is its `Version` line, taken once by `train-release.mjs`. A manual release during the train takes the next `y` (`versions.mjs next --manual`). Neither line skips a number.
- **Two release notes, once:** the fragments make the CHANGELOG entry, and this issue's What's new section the client's.
- **Docs:** each car updates its pages, linked from `docs/README.md`.

## Close-out

When the last car is Done on the train branch, file the close-out from `.github/ISSUE_TEMPLATE/train-close-out.md`. **It runs on the train branch, before production:** a gate, no longer a check afterwards. A train with lanes runs a heartbeat right after the last car's merge (every car Done, so the watchdog has nothing to say), keeps its timer armed through the close-out, and removes `~/.rational-trains/heartbeat-<this issue>.json` and `lanes-<this issue>.json` once this issue reads `arrived`. The close-out covers:
- the mobile sweep above, on the branch's preview (`rational-trains/ci/cloud-sweep.sh --url <its preview>`);
- Codex over the whole train (`origin/main..train/<Version>`);
- the product's end-to-end reader flows, where its QA folder has them (`RT_QA_DIR`), beside Codex, on the branch's preview (`rational-trains/ci/cloud-e2e.sh --url <its preview> close-out`): dev only; a failed flow blocks the release;
- the triage, its fixes merged into the branch as cars;
- **the train's one release** (`train-release.mjs`, then the queue into `main`);
- migrations by hand, after it (option B: a feature that needs one is live behind its flag and turns itself on once its table exists);
- Supabase functions, where the product has them (`RT_FUNCTIONS_DIR`);
- the train report;
- the scorecard after, beside the one from before (section above);
- **the retrospective, last** (the template's step 8): one comment on **this issue** whose first line starts `## Retrospective`, in full `## Retrospective: train #<this issue> (<short name>, <Version>.0)`, then **Went well**, **Went badly**, **Surprises** and **Carry over**, a few bullets each, facts with links, no blame. **No `arrived` without it:** the dispatcher's signal and the Ambulance match that heading, so it stays as written. Its **Carry over** names what this Ambulance leaves, and the next Ambulance collects it. **Right after posting it, kick the dispatcher**: `../rt-dispatcher/rational-trains/train/dispatch.sh --kick <this issue>` (the same command from the dispatcher's worktree under its name before omicron-soft/rational-trains#494, on a machine whose `dispatch.sh --install` has not renamed it yet), from the primary checkout, so this train arrives and the next one starts within a minute instead of at the next 20-minute tick.

**While the sweep, the flows or Codex run, wait on their PID, their build id or the line they print, never on `pgrep -f` with a pattern from the same command** (the gate section above): one close-out waited 27 minutes on a loop that found its own shell.

The owner's own steps are listed there (its step 7).

**The conductor ends with its train**. The retrospective is the conductor's last act: after it this issue reads `arrived` and the session writes nothing more. The dispatcher closes its tmux session (`🚅 #<this issue>`) at a tick, once the session has been idle for 15 minutes; a session that is still writing is never closed. Its transcript stays. To pick this train up again, start a fresh session on this issue (the resume habit above).
