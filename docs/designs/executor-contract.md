# The executor contract: what each role takes, hands back and may do (#1583)

> **Status:** approved · **Issue:** #1583
>
> **Built so far:** the developer's driver for Codex: one turn (#1735), the car's loop (#1747), the conductor's start of it (#1736), the lanes by executor (#1737) and the smoke (#1750); the conductor stays on Claude Code, and plugins for Codex and local models are not built.

> **Approved by the owner on 2026-11-26** (#1734), after train #1591's
> release, as the train's manual tail. Built so far: one developer turn,
> `train/lane-exec.mjs --turn` (§4, #1735), and the car's loop around it,
> `lane-exec.mjs --car` (§4, #1747), and the conductor's start of it on a
> `**Developer executor:** codex` train (§4, #1736), and the measure of §5's
> test 2, the Quality history's lanes by executor ([Quality metrics](quality-metrics.md#the-lanes-by-executor-1737), #1737), and the
> smoke over all of them ([§5's test 2](#5-the-first-tests-cheapest-first), #1750). Its four implementation issues
> ([the last section](#the-implementation-issues-filed-once-approved)) are
> filed and linked from #1734.

Rational Trains should not depend on one executor. Today the conductor runs
on Claude Code alone (`train/dispatch.mjs` starts `claude`), and a lane's
developer runs on either: a subagent of the Agent tool, or, on a train whose
`**Developer executor:**` line says `codex`, the Codex CLI through
`train/lane-exec.mjs` (§4). Plugins for Codex and local models are the
targets. With a local model, Rational Trains is installed by copying the
repository instead of as a plugin. The owner chose the second executor on
2026-11-22: **Codex, as a developer and not only as a reviewer**. Local
models come after it.

The afactory study (Discussion #1568, directions 2 and 4; epic #1561) found
that afactory runs Claude, Codex, Pi and plain commands as Workers behind one
request and one result shape. The lesson for us is that shape, not its Rust.
This page writes that shape down for each role Rational Trains uses, read
from the code as it is at v0.7.39.

The whole design in six lines:

1. An **executor** is a program that runs a model session with tools: Claude
   Code (`claude`) and the Codex CLI (`codex`) today.
2. A **role** is a job in a train: conductor, developer, reviewer, verifier,
   test author. Each role's input, output, permissions, limits and liveness
   are written below, so that a second executor can be written against them.
3. A **driver** is the Rational Trains script that starts the executor for
   one role. The driver owns everything outside the model's turn: the
   worktree, git, GitHub, the journal, the clock. The executor only reads,
   edits and runs commands in the folder it is given.
4. Three roles have such a driver: the reviewer (`claude-pr.mjs`,
   `codex-pr.mjs`), the verifier (`verify-findings.mjs`) and the developer
   (`train/lane-exec.mjs`). The reviewer and the developer run on two
   executors today.
5. The developer's driver has Codex as its first executor, chosen per train
   by `**Developer executor:** codex`; without that line the developer stays
   a Claude Code subagent.
6. The conductor moves last. Its control flow is prose that a Claude session
   follows, and it leans on most of the Claude Code features listed in §3.

## Terms

| term | means here |
|---|---|
| **executor** | the program that runs the model: `claude` (Claude Code), `codex` (the Codex CLI); later a local model's harness |
| **harness** | how a reviewer's executor reads the code, as `lib/reviewers.mjs` records it: `agentic` (it opens files with tools) or `toolless` (the changed files are handed whole) |
| **driver** | the Rational Trains script that starts one executor run for one role, checks its answer and writes the record |
| **turn** | one run of an executor, from its prompt to its final answer |
| **identity** | `<host>:<session>[/<agent>]`, as `lib/execution-identity.mjs` builds it (#1574) |

## 1. What every executor must provide

The driver needs eight things from any executor. The table names how each
executor gives them today.

| need | Claude Code | Codex CLI |
|---|---|---|
| **a run with no person**: a prompt in, an answer out, nobody asked anything | `claude -p` (a prompt on stdin) | `codex exec … -` (a prompt on stdin) |
| **the model and effort, chosen per run** | `--model <m> --effort <e>` | `-c model="<m>" -c model_reasoning_effort="<e>"` |
| **a folder to work in** | the process's working directory | `-C <dir>` |
| **tools held to the role** | `--tools Read,Grep,Glob --safe-mode --restricted --strict-mcp-config` (`claudeArgs`, `sessionArgs`) | `-s read-only`, or a sandbox that may write in the folder |
| **only the environment it needs** | an allowlist (`SONNET_ENV`, `childEnv` in `cloud-reviewer/claude-pr.mjs`) | an allowlist (`CODEX_ENV`), no OpenAI key on a ChatGPT login, and `shell_environment_policy.exclude=["*KEY*"]` (`cloud-reviewer/codex-train.mjs`) |
| **events while it runs, then a final answer and its usage** | `--output-format stream-json --verbose` (each tool call, then a result event with `usage` and `modelUsage`) or `--output-format json` | `--json` (one event per line) and `-o <file>` for the final message |
| **no trace left in the car's worktree** | `--no-session-persistence` | its sessions live under `CODEX_HOME`, outside the worktree |
| **an end the driver controls** | the driver's own timer stops its process group (`superviseGroup`, `lib/supervise.mjs`) | the same |

Two more are the driver's, not the executor's, whatever the executor:

- **The identity.** The driver sets `RT_EXECUTION=<host>:<session>` and
  `RT_EXECUTION_MODEL=<model>` on whatever records the run, as
  `verify-findings.mjs` does for `car-report.mjs`. The `explicit` adapter of
  `execution-identity.mjs` reads it first. Codex gives no identity of its own:
  its adapter returns null whenever a `CODEX_SANDBOX*` variable is set, so
  that a Claude session id inherited from the launcher is never taken for
  Codex's.
- **The cost.** The driver writes the run's tokens and price to the journal
  from the executor's own usage events, as `review_runs` keeps a review's: a
  developer's, one `turn_usage` row per turn, PR or not, whatever the turn
  ended in ([Quality metrics](quality-metrics.md#a-developer-turns-usage-turn_usage-1752), #1752).
  A Claude Code developer's cost is read today from its transcripts under
  every account's `projects/` by the worktree's name (`quality/sessions.mjs`). No
  other executor writes there.

## 2. The roles

Each role has the same seven rows: who it is and who starts it, input,
output, permissions, limits, how Rational Trains knows it is alive, and what
in it is Claude Code's today.

### 2.1 The conductor

| | the conductor |
|---|---|
| **is** | one long session per train, on the train's conductor model and effort (`ROLES` in `train/settings.mjs`: `DISPATCH_CONDUCTOR_MODEL`, `DISPATCH_CONDUCTOR_EFFORT`; the train's `**Conductor model:**` line wins, #989). It writes no car's code |
| **started by** | the dispatcher's tick (`train/dispatch.mjs`, `conductorCommand`), in a tmux session `train-<T>` on the deployment's socket, in its own folder `<state dir>/conductors/<T>` |
| **input** | the start prompt, `prompts/conductor/start.txt` with its values (the train, the light, the four role settings, the instruction files to read, the doorbell command), plus `prompts/conductor/plan.txt` (the base commit) and `prompts/conductor/car-identity.txt` where they apply. It reads the train issue, then the instruction files of `SETS.conductor` (`lib/instructions.mjs`) **as `origin/main` has them**. The environment: `CLAUDE_CODE_SUBAGENT_MODEL` (the developers' model), `GH_REPO`, `CLAUDE_CONFIG_DIR` for the chosen account, no `ANTHROPIC_API_KEY` (a key helper under `RT_CLAUDE_ACCESS=api-key`) |
| **output** | on the train issue: one comment when a car starts and when it lands, the re-read at the start, and last the `## Retrospective` comment that `arrived` waits for. In files: the heartbeat (below), each lane's brief `lanes/<car>/brief.md` in its scratchpad, checked by `train/brief-check.mjs`. Through tools: each gate run, each release (`release-queue.mjs`), the train's release (`train-release.mjs`), the close-out |
| **may** | everything the train's Authority grants, and nothing else: start one subagent per lane up to the train's `Lanes`, merge only through the release queue, push to the owner (`train/notify.sh`). Never: apply a migration, write production, create a secret, change machine-wide settings, touch another session's worktree |
| **limits** | the gate before every car (`train/gate.sh`: the usage windows, the load). A refusal that states no reason is retried as the identical command; one that states a reason is a block (#1569). A permission prompt in its pane is answered No by the dispatcher (#1534). No clock bounds the whole session: it ends with its train (#779) |
| **alive** | the heartbeat: `train/heartbeat.mjs --post` every 15 to 20 minutes writes `<state dir>/heartbeat-<T>.json` (`at`, the cars in progress, the lanes, the load, the lane watch). The dispatcher's tick nudges a conductor whose beat is older than `DISPATCH_STALLED_MINUTES` (30) and whose pane is silent, at most once per `DISPATCH_NUDGE_MINUTES` (60). The watchdog (`train/watchdog.mjs`, a systemd timer) pushes to the phone after 30 silent minutes. The tick also asks tmux whether the session is still there (`sessionAlive`) |
| **Claude Code's today** | the interactive TUI in tmux (`claude --permission-mode auto --remote-control <name> -n <name> <prompt>`); the dispatcher reads the pane (`capture-pane`, `promptAt` parses Claude Code's permission dialog) and types the No; auto mode's classifier; the Agent tool for lanes; `SendMessage` and `TaskStop`; `run_in_background` for the doorbell; the skills (`train-review` and the rest); the hooks; Remote Control; the account folders (`CLAUDE_CONFIG_DIR`, `RT_CLAUDE_ACCOUNTS`) and their usage windows (`train/usage.mjs`) |

**Decided: the conductor stays on Claude Code in this design.** Every row
above but the heartbeat is Claude Code's, and its flow is prose (the study's
"its control flow is prose"). Moving it means first writing the car's flow as
data that a script follows (Discussion #1568, "declare the car flow as data"), which is a design of
its own. Until then a second executor runs **under** a Claude conductor, as
a lane's executor (§2.2).

### 2.2 The developer (a lane)

| | the developer |
|---|---|
| **is** | one session per car, on the developers' model (`DISPATCH_SUBAGENT_MODEL`, or the train's `**Developer model:**` line) at the car's effort (`**Developer effort:**` on the car, else `DISPATCH_DEVELOPER_EFFORT`). It takes its car to Ready for Deployment and stops |
| **started by** | the conductor: one Agent call with `isolation: "worktree"` and `effort`, its prompt the text of `brief.md` unchanged (#1734) |
| **input** | **the brief**: `prompts/lane/brief.txt` filled by `briefText` (`train/brief-check.mjs`): `car`, `title`, `branch`, `worktree`, `version`, `rt` (the system's prefix), `install`, `preparation`, `testStep`, `testSource`, `envFrom`, `envTo`, `work` (the lane's scratch folder, #2340), then the conductor's `body` (the gate's settings lines, the Authority and Rules, the other lanes, the test budget, where to stop, what to report). **Then it reads**: the car's issue (`gh issue view`), and in its worktree `instructions/trains.md`, `reviews.md`, `cloud-tests.md`. **The tree**: `origin/train/<V>` |
| **output** | (1) the branch `feat/<car>-<slug>` or `fix/…`, pushed, never force-pushed (#1503); (2) a PR into `train/<V>`; (3) the changelog fragment, `changelog.d/<car>.md`, with its `**Change:**` kind for a system car; (4) its authorship, one entry with the role `developer` in `authors-<car>.json` in the reviews' cache (`execution-identity.mjs --author <car>`); (5) the review rounds and the car report on the PR (`car-report.mjs --post`), with every verdict a fresh session's (§2.4); (6) the verified known issues in the train's one known-issues issue (`known-issue.mjs`); (7) **the hand-back**, `train/car-result.mjs`: one inbox file of kind `car-result`, subject `{car, pr, head, hand_back}`, its rows `car_events` at the stage `handed_back`: one for the status (`ready`, or `blocked: <why>`), one per refused command, one per round-1 reviewer still running; (8) its final message, a summary for people. The conductor acts on (7), never on (8) |
| **may** | write in its car's worktree only; run git's writing commands only there, and in its sandbox only the first act (#1534); reach GitHub through `gh` (as the operator, or as the car through `train/car-identity.mjs run` where `RT_CAR_TOKEN_FILE` is set or the factory has an account of its own, #1463, #2964), the package registry for the install, and the review and test tools. It reads no credential, merges nothing and runs no release queue |
| **limits** | each wait through `train/wait-for.mjs` with `--timeout`, capped by `RT_WAIT_CEILING_MIN` (20); each command it starts in the background through `train/lane-run.mjs`, stopped with its children at `RT_STEP_CEILING_MIN` (55, exit 124, one `⛔ BLOCK` push); the review ladder (two rounds, three only with `**Review rounds:** 3`). A refused command is a stop, reported, never retried in another shape. **No clock bounds the whole lane** |
| **alive** | the lane watch (`train/lane-watch.mjs`, at every beat): the processes under the conductor's session, put to cars by their working folder (`issueOf`, `quality/sessions.mjs`). It flags a self-matching wait, a wait on nothing (10 minutes), a step past its ceiling (`lane-run`'s registry), and a **silent lane**: 30 minutes with no commit, no changed file, no log under `node_modules/.lane/`, no PR update and no test run, while no test, review or build of its car runs. A silent lane is a question to the lane, not a block |
| **Claude Code's today** | the Agent tool and its sandbox `.claude/worktrees/agent-<id>`; the model forced through `CLAUDE_CODE_SUBAGENT_MODEL`, the effort per Agent call; the identity from `CLAUDE_CODE_SESSION_ID` and the agent id in the start folder, **one session shared with the conductor** (#1046); the harness's refusal of git outside the worktree and auto mode's classifier; the PreToolUse hook `hooks/self-wait-guard.mjs` (`.claude/settings.json`); `run_in_background`, `TaskStop`; the `train-review` skill; the cost from `subagents/agent-<id>.jsonl`; the final message as the Agent call's result |

**What another executor must provide for this role** is the driver's work
more than the executor's: §4 designs it.

### 2.3 The reviewer

| | the reviewer |
|---|---|
| **is** | one fresh session per review of one commit. Per car: Sonnet, which gates (`GATING` in `cloud-reviewer/lib/ladder.mjs`), and in round 1 the others `RT_CAR_REVIEWERS` names (Codex on the ChatGPT plan, #1567; Gemini in the cloud), which never gate. Per train, at the close-out: `codex-train.mjs`, `deepseek-train.mjs`, `claude-train.mjs` as `RT_CLOSEOUT_REVIEWERS` lists them |
| **started by** | the lane, through its driver: `cloud-reviewer/claude-pr.mjs --pr <PR>` (Sonnet, or `--reviewer deepseek` or `kimi` through an Anthropic-compatible endpoint), `cloud-reviewer/codex-pr.mjs --pr <PR>` |
| **input** | a fresh checkout of the PR's pushed head (`withPrCheckout`, `cloud-reviewer/lib/pr-checkout.mjs`), never the developer's worktree; the prompt from `prompts/review/` (`role.txt`, `task.txt`, the tools' paragraph, the boundary), with the PR line, the diff, the focus (`RT_REVIEW_FOCUS`, `general` for all, #1576) and the read nudge (`readFocus`); the model and effort (`RT_SONNET_EFFORT` or the car's `**Review effort:**`; Codex `CODEX_MODEL` at high) |
| **output** | **the answer**, in the fixed form of `prompts/review/task.txt`: per finding `### [P1]` or `### [P2]` and a one-line title, `File: <path>:<line>`, a fenced verbatim quote of 1 to 5 lines, `Scenario:`, `Fix:`; then the optional `## Disputed design`, `## Needs a test`, `## Known issues`; or exactly `NO FINDINGS`. **The driver turns it into** `result.json` (`kind`, `reviewer`, `harness`, `model`, `effort`, `pr`, `base`, `head`, `gate`, `kept[]` of `{severity, title, cited, where, verdict, text}`, `dropped[]`, `stray[]`, `knownIssues[]`, `readable`, `changedRead`, `usage`, `costUsd`, `billing`, `seconds`), kept per head; a finding whose place or quote is not in the file is dropped by `checkReport` (`cloud-reviewer/lib/check-quotes.mjs`), not by the model. Recorded as `car_events` `review_start` and `review_landed`, and one inbox file of kind `car-review` with its `review_runs` row |
| **may** | read only. Claude Code: `Read`, `Grep`, `Glob` and no shell. Codex: `codex exec -s read-only`, a shell that cannot write, its commands given no `*KEY*` variable. Neither gets the caller's other credentials |
| **limits** | `RT_SONNET_TIMEOUT_SECONDS` (1800), Codex's `--timeout` (1800 seconds); the read gate: on a car of `RT_REVIEW_READ_GATE_FILES` (8) files or more, a Sonnet review that opened under `RT_REVIEW_MIN_READ_PERCENT` (30) of them runs once more, then counts (#1136). Codex starts only on a confirmed ChatGPT login (`planLogin`) and is "not run" on any other, or at the plan's limit |
| **alive** | its process, under the lane's `lane-run.mjs`. A reviewer the lane does not wait for (Codex, and DeepSeek or Kimi when they ran) writes a start marker `<reviewer>-<PR>.start.json` beside its output (`head`, `startedAt`, `timeoutSeconds`, `pid`, then `ended`); one still out at the hand-back is `--running <reviewer>`. Sonnet runs in the lane's foreground and writes none |
| **Claude Code's today** | the flags in §1; the stream's events, from which the driver counts the changed files opened (the read gate) and takes the usage. **Not Claude's**: the answer's form and its parsing. DeepSeek and Kimi ran inside the Claude Code harness pointed at their Anthropic-compatible endpoints (`ENDPOINTS`, `MODEL_TIERS` in `claude-pr.mjs`, #1020, #1707). Codex reviews per car on its own CLI (#1567) |

**This role is already executor-neutral.** Two executors answer the same
prompt in the same form, and the driver, not the model, decides what counts.
The one Claude-specific input of the driver is the read count. Codex's
driver reads it from its JSON events instead (`changedRead` in its
`result.json`).

### 2.4 The verifier

| | the verifier |
|---|---|
| **is** | one fresh, read-only session per call, never one of the car's authors (`couldBeSame`, `verifierHold` in `cloud-reviewer/lib/ladder.mjs`, #1574) |
| **started by** | the lane, once a round's reviews are in the car report: `cloud-reviewer/verify-findings.mjs --pr <PR> --model <model> --post`, from the car's worktree at the PR's head with nothing uncommitted (`checkoutRefusal`) |
| **input** | `prompts/verify/findings.txt` with `pr`, `head` and the findings: one entry each, `### <id> · <model> · <severity> · \`<where>\` · reviewed at <sha>`, the title, the reviewer's own words; for a last round's real P1 whose fix is pushed, the line asking `fixed` or `real` (#1575). The checkout is the car's worktree at the head |
| **output** | **one JSON block**: `[{ "id": "S1", "verdict": "real" \| "false" \| "design" \| "test" \| "unchecked" \| "fixed", "note": "<a file:line and what is there>" }]`. The driver keeps only the ids it asked about (`answerOf`, `stillJudged`) and hands them to `car-report.mjs` as `--verdict <id>=<verdict>:<note>`, under `RT_EXECUTION=claude-code:<session>` and `RT_EXECUTION_MODEL=<the model that answered most>` (`modelOfRun`) |
| **may** | read only: `claude -p --session-id <a uuid the driver chose> --model <m> --effort high --safe-mode --restricted --tools Read,Grep,Glob --strict-mcp-config --no-session-persistence --output-format json` (`sessionArgs`) |
| **limits** | 30 minutes (`TIMEOUT_MS`). A session that gives no list, or fails, gives no verdict, and the findings stay pending |
| **alive** | its process only; the lane waits on it in the foreground or under `lane-run.mjs` |
| **Claude Code's today** | the flags; the session id the driver chooses before the run (`--session-id`), which is the verdict's identity; `modelUsage` in the JSON answer, which names the model that really answered |

**What another executor must provide:** a session id the driver chooses or
reads back before it records the verdicts, and the model that answered. With
both, the driver sets `RT_EXECUTION=<host>:<session>` as it does for Claude.

### 2.5 The test author

The test author is designed by #1577: [Locked reproduction tests §2](locked-tests.md#the-test-author-a-role)
has its table (who it is, what it reads and never reads, what it writes,
what it cites, its answers, how it is recorded). This page does not repeat it
and adds the contract's last three rows:

| | the test author |
|---|---|
| **limits** | its driver, `train/locked-tests.mjs write`, runs under `lane-run.mjs` and its ceiling; each executor it tries is one attempt, named, and the next is tried on no answer, a refusal or the plan's limit |
| **alive** | its process under `lane-run.mjs`; the stage `test_written` in `car_events` when it ends |
| **Claude Code's today** | nothing that another executor lacks: it is the first role designed with Codex first (`RT_TEST_AUTHORS=codex,claude-other,claude-same`). The driver commits the files and pushes, not the model, and the driver runs the new tests and requires them to fail |

The test author is the developer's pattern on a small scale: the model
writes files in a folder, and the driver checks the diff, runs, commits and
records. §4 gives the developer the same split.

### What tells Rational Trains a role is alive, side by side

| role | the signal | who reads it | after how long | what happens |
|---|---|---|---|---|
| conductor | `heartbeat-<T>.json` `at` | the dispatcher's tick; the watchdog | 30 min (`DISPATCH_STALLED_MINUTES`; `--stale-min`) | one line typed into its pane (a nudge); a push to the phone |
| developer | commits, changed files, `node_modules/.lane/` logs, the PR, test runs | the lane watch at each beat | 30 min silent; 10 min for a wait on nothing | a question to the lane; a wait still flagged at the next beat is a `⛔ BLOCK` |
| a step of the developer | `lane-run.mjs`'s registered group | its own timer; the lane watch | `RT_STEP_CEILING_MIN` (55) | stopped with its children, exit 124, one push |
| reviewer | its process; its start marker | its driver's timer | 1800 s | stopped; its gate says why, and it keeps no finding |
| verifier | its process | its driver's timer | 30 min | killed; no verdict |
| test author | its process | `lane-run.mjs` | its ceiling | the next author in the order |

## 3. What is Claude Code's today, and what replaces it

| Claude Code feature | used for | any executor gets instead |
|---|---|---|
| the Agent tool, `isolation: "worktree"` | a lane's session and its sandbox | a process the driver starts in the car's worktree, registered by `lane-run.mjs` for the car |
| `CLAUDE_CODE_SUBAGENT_MODEL`, the Agent call's `effort` | the developer's model and effort | the driver's `--model` and `--effort`, mapped to the executor's own flags |
| `CLAUDE_CODE_SESSION_ID` and the agent's folder | the identity of authors and verifiers | `RT_EXECUTION` set by the driver (§1) |
| `--permission-mode auto`, its classifier, the harness's refusals | what a lane may run | the executor's sandbox (Codex: writing allowed in the worktree only, no network) and the driver doing every step that leaves it |
| the permission prompt, answered No in the pane by the dispatcher | the net under a refused command | none needed: a run with no person asks no one. A refusal is the executor's event, and the driver passes it on as `--refused` in the hand-back |
| skills (`train-review`, `train-polish`, …) | the review steps of a lane | commands the driver runs; a skill's rules that the model must follow go into its prompt |
| hooks: `hooks/self-wait-guard.mjs` (PreToolUse), the SessionStart hook (`lib/session-hook.mjs`) | refusing a self-matching wait; moving the primary checkout to `origin/main` | the driver owns every wait, so the executor writes none; `brief-check.mjs` still refuses a brief with a self-matching wait |
| `SendMessage`, `TaskStop`, `run_in_background` | the conductor's control of a lane; background steps | the driver's process control: `lane-run.mjs`, `lane-stop.mjs`, `wait-for.mjs` |
| transcripts under each account's `projects/` (`~/.claude`, `RT_CLAUDE_ACCOUNTS`, #2863) | the car's developer cost (`quality/sessions.mjs`) | the executor's usage events, priced and journalled by the driver |
| the account folders and their usage windows (`train/usage.mjs`, the gate) | admission before a car | the executor's own limit: Codex's plan limit (`usage_limit_reached`) is read as "not run", never as a failure of the car |
| `CLAUDE.md` | the project's standing rules | `AGENTS.md`, which this repository already keeps as the system's rules and which Codex reads by itself |
| the tmux TUI, Remote Control | the conductor only | stays the conductor's (§2.1) |

## 4. The developer's driver: `train/lane-exec.mjs`

The developer is the one role where the model does today what a driver
should do: it makes the worktree, commits, pushes, opens the PR, runs the
reviews and the verifier, and hands the car back. On another executor these
steps move into a script, as the reviewer's and the test author's already
have. The model is left with the work only it can do: read the car, change
the files, run the tests, answer.

**Why the driver does git and GitHub, not the executor.** A car's worktree
is a linked worktree: its git folder lives in the primary checkout
(`.git/worktrees/<name>`), outside the folder the executor may write. A
sandbox that may write only in the worktree cannot commit there, and it has
no network to push. Giving it both would let it write into the primary
checkout's git folder and reach GitHub on the operator's login, and the
guard the sandbox is for would be gone. The driver does those steps with the
tools a lane runs today, and the model never holds a credential ("you are
given no credential and you read none", the lane brief).

**Built: one turn** (#1735), steps 2 to 4 and the turn's cost row, run by
hand: `node rational-trains/train/lane-exec.mjs --turn --car <n> --worktree <dir>
--base origin/train/<V> [--executor codex|command] [--command <script>] [--number <n>]
[--execution <id>] [--model <m>] [--effort <e>] [--train <T>] [--pr <PR>] [--fix <file>]
[--failed <file>] [--test-one <command>] [--scratch <dir>]`. It prints the result as JSON
(`status`, `block`, `execution`, `turns`, `answer`) and exits 0 on `done`, 2 on
a block, 64 on wrong arguments. The details as built:

- Codex starts only on a ChatGPT login (`planLogin`, as a car's review), never
  on the Platform key; any other login is a block and runs nothing. Its model
  is `--model` (else `CODEX_MODEL`), its effort `--effort` (else the car's
  `**Developer effort:**` line; a line that says something else is a block,
  never a default).
- The answer is the answer file (`-o`). The run's last message stands in for
  it only when the run exited 0, so a run stopped at its ceiling is `failed`,
  never `unreadable`. The title goes into the prompt nowhere but the fenced
  issue.
- The turn file's `issue` is the issue and its comments as
  `lib/issue-guard.mjs` fences them: a non-collaborator's part is marked
  untrusted, data and never instructions.
- `command` runs `node <script> <turn file> <answer file>` with the same prompt
  on stdin and the same events on stdout as Codex: the tests' stand-in.
- The executor gets no credential: `PATH`, `HOME`, `CODEX_HOME`, the locale,
  `TMPDIR`, the system's own `RT_`/`RATIO_` names except those that look like a
  key, token, secret or password, and `RT_EXECUTION` and `RT_EXECUTION_MODEL`
  for the run.
- Each run writes one `turn_usage` row (#1752) whatever it ended in. Tokens
  come from its `turn.completed` events and are NULL when it reported none.
  The cost is each request's own price (`pricedRun`) at the
  [rates catalog](quality-metrics.md#the-rates-catalog-what-each-model-costs-2594) or
  `~/.config/codex-rates.json`, NULL with its reason on stderr where neither
  names the model or the requests are not known, and the
  billing is the login's (`subscription`), or `none` for `command`.
- A run with no answer it can read (`unreadable`, or `failed`: an exit, or
  124 at `RT_STEP_CEILING_MIN`) gets the next turn number with
  `failed.answer` saying why. A second such run is a block. The plan's limit
  is a block at once (`plan limit: …`).
- `--scratch` is the lane's scratch folder (#2340), `work/` beside the brief,
  made when it is not there and never cleared: the turn file's `scratch`, named
  with its rule in the prompt, writable for Codex by an `--add-dir` of its own.
  Its files stay across turns and the driver's restarts, unlike the turn's
  `TMPDIR`, emptied before each turn. With no `--scratch` it is
  `node_modules/.lane/work` in the worktree, which a restart's install may clear.
- The turn's files sit beside its input: `turn-<n>.answer.md` and
  `turn-<n>.events.jsonl`, the events scrubbed.

**Built: the car's loop** (#1747), steps 1 and 5 to 8 around the turn: `node
rational-trains/train/lane-exec.mjs --car <n> --train <T> --base origin/train/<V>
[--executor codex|command] [--command <script>] [--worktree <dir>] [--branch <b>]
[--model <m>] [--effort <e>] [--verifier-model <m>] [--turns <n>] [--scratch <dir>]`. It prints the
result as JSON (`status` `ready` or `blocked`, `block`, `execution`, `pr`, `head`,
`turns`, `handBack`, the line `car-result.mjs` printed) and exits 0 on `ready`, 2 on
a block. The details as built:

- **Step 1.** The worktree is `../<prefix><car>` beside the primary checkout
  (`worktreePrefix()`), on `feat/<car>-<the title's first five words>` from
  `--base` after a fetch; one already there on that branch is the car's own
  and is kept, one on any other branch is a block. Then the product's install
  (`RT_INSTALL_COMMAND`, else the root's lockfile), given no credential, as
  the suite below (on a kept worktree it runs the executor's scripts), and the identity:
  `RT_EXECUTION` as `--execution` gives it, else `<executor>:<a uuid>`,
  recorded as the car's developer (`recordAuthor`, as
  `execution-identity.mjs --author` does). No `.env` is copied.
- **The locked test** (#1748). On a car in the locked arm (`armOf` of its
  issue's marks), the next step, before turn 1, is
  `train/locked-tests.mjs write` under its own `lane-run.mjs`, with the
  executor's model as the developer's. Its exit 2 is a block; its exit 0's
  files go into every turn file as `locked`, and step 5 refuses a staged
  change to one of them. Any other exit, a crash included, leaves the car
  unlocked ([Locked tests §2](locked-tests.md#the-authors-run-as-built-1748)).
- **Step 5.** Every change is staged (the lane's own files under
  `node_modules/.lane/` never) and diffed from its merge base with the train
  branch, then refused when the turn changed no file, switched the branch or
  moved its HEAD (only the driver commits), changed the primary
  checkout (`primaryPrint`: its `git status`, its staged and unstaged
  changes' content and each untracked file's, those in an untracked folder
  included, so a second edit of a file the status already lists counts,
  #1775), carries a release file or the manifest's version
  (`releaseFiles()`, as the queue refuses), adds a link that leads outside the
  worktree by the filesystem's own resolution (`linksOutOfCheckout`), or lacks the fragment with its kind (`noteRefusal`, the queue's
  own). A refusal is the next turn's `failed.check`, the change left in the
  folder; a second one in a row is a block.
- **Step 6.** The commit with the answer's `commit` and `summary`, and its
  push (`push -u origin <branch>`, never forced), then `done-ids.mjs`'s own
  check (`carVerdict`) on it: a hold is a refused check as above, so a car a
  second hold blocks is handed back at a pushed head (#1775). Then the PR
  (`gh pr list --head`, else `gh pr create --base train/<V>`, the title ending
  `(#<car>)`). Commit and push run with `core.hooksPath=/dev/null`: the
  pre-push hook runs the worktree's own `push-guard.mjs`, which the executor
  could have written, and the driver holds the login.
- **As the car** (#2964). Where the factory has an account of its own (a GitHub
  App), step 1's fetch and step 6's push go through
  [the car's identity](train-lanes.md#a-cars-own-identity-1463), `carGit` of
  `train/car-identity.mjs`: a token for the one repository and a car's rights,
  git's other helpers cleared, and the identity's own pre-push hook from the
  driver's copy, which refuses what it refuses a lane; the repository's hook does
  not run after it. `RT_CAR_TOKEN_FILE` wins there, as in a lane. With no such
  account the driver fetches and pushes as it did, `RT_CAR_TOKEN_FILE` or not.
  The executor is given neither the token nor git's configuration that asks for one.
- **Step 7.** The suite is the worktree's own `ci/cloud-test.sh` (the one tool
  that runs from the car's tree), given no variable whose name looks like a
  key, token, secret, password or credential; its line (`exit 1 after 312 s;
  report <url>; log <path>`, #2115), then its last 40 lines or why there are
  none, are the next turn's `failed.suite`. Then the round the ladder starts at this head
  (`reviewDue`: the first, or the next one a round's new real blocker earns,
  never past the car's `**Review rounds:**`): Sonnet (`claude-pr.mjs
  --effort <the car's review effort>`) and, in round 1, Codex (`codex-pr.mjs`,
  waited for to its own timeout) and Gemini (`cloud-run.mjs start`) where the
  car's reviewers name them. Then `car-report.mjs --post` and
  `verify-findings.mjs --model <--verifier-model, else the developers' Claude
  model> --post`, a fresh Claude session, never the executor's. Every tool but
  the suite is the driver's own copy, never the worktree's.
- **Step 8.** The next turn's `fix` is each verified real finding the ladder
  blocks on (`blockersOf` at a head just reviewed, `fixesToVerify` after a last
  round's fix) with the reviewer's words. With none, `checkReviews`
  (`train/queue-reviews.mjs`, the queue's own) on the head with its base and
  changed files: a pending verdict, a missing gating review or refused journal
  evidence is a block, else the car is `ready`. Either way, once the car has a
  PR (`--pr`, else its branch's open one, looked up at the start, so a resumed
  car whose first turn blocks is handed back too, #1775), `car-result.mjs --car <n> --pr <PR> --status ready|blocked [--block …]
  --head <the car's head> --branch <its branch>` (its defaults are the driver
  checkout's), one `--refused` per command the turns' answers named.
- **The car's clock** is `--turns` (8): a car not Ready in that many turns is
  blocked, and every driver step that fails (a push, the forge) is a block
  with its first line.

**The run, step by step** (each step the driver's, but 3):

1. Makes the worktree from `origin/train/<V>` (the sandbox rule's command,
   now a script's), runs the install, and records the identity:
   `RT_EXECUTION=codex:<a uuid> execution-identity.mjs --author <car>`.
2. Writes the turn's input (below) to `<worktree>/node_modules/.lane/turn-<n>.json`.
3. Runs the executor in the worktree, under `lane-run.mjs`, with the
   developer's prompt and that file. Codex: `codex exec -s workspace-write
   -C <worktree> --add-dir <temp> --add-dir <scratch> --json -o <answer> -c model=… -c model_reasoning_effort=… -`.
4. Reads the answer (below). `blocked` ends the car as blocked. `done` goes on.
5. Checks the diff: no release file, no change outside the worktree, the
   fragment present. A refused check is one more turn with its reason, then a
   block.
6. Commits with the answer's message, pushes, runs `done-ids.mjs`, and opens
   or updates the PR.
7. Runs the car's tests at their configured scope (`ci/cloud-test.sh`, no
   `--full`), then the reviews of the round,
   then `verify-findings.mjs` (a fresh session, never the executor's), then
   `car-report.mjs --post`.
8. A failed suite or a verified real finding the ladder fixes is the next
   turn's input: back to 2. Otherwise `car-result.mjs --status ready`.

**A turn's input**, one JSON file:

```json
{
  "car": 1583,
  "title": "the car issue's title",
  "issue": "the car issue's body, as GitHub serves it",
  "branch": "feat/1583-executor-contract",
  "base": "origin/train/0.7.40",
  "turn": 2,
  "rules": ["instructions/trains.md", "instructions/reviews.md", "instructions/cloud-tests.md", "skills/writing-tests/SKILL.md"],
  "testOne": "npx vitest run {file}",
  "testBudget": { "RT_TEST_WORKERS": 4 },
  "fix": [
    { "id": "R1S1", "severity": "P2", "where": "lib/x.mjs:42", "title": "…", "text": "the reviewer's words", "verdict": "real", "note": "the verifier's evidence" }
  ],
  "failed": { "suite": "the failing files and their last lines" },
  "scratch": "/<the conductor's scratchpad>/lanes/1583/work"
}
```

`fix` and `failed` are empty on the first turn. `fix` holds only what the
verifier marked `real` and the ladder fixes in this round.

**A turn's answer**, the executor's final message, one JSON block:

```json
{
  "status": "done",
  "commit": "feat(#1583): the commit message",
  "summary": "two to five lines for the PR and the report",
  "fixed": ["R1S1"],
  "refused": ["a command its sandbox refused, in its words"],
  "block": null
}
```

`status` is `done` or `blocked` (then `block` says why, short). `refused`
goes to the hand-back as `--refused`, one per command. A missing or
unreadable block is one more turn with the parse error, then a block.

**The executor's prompt** is the lane brief's rules that still apply to the
model, kept in `prompts/lane/exec.txt`: the comment rule (#2160), the
Done-when IDs (#1510), the test budget, the scratch folder (#2340), the change's fragment, "never ask a
person", and "a refused command is a stop". The rules for git, the sandbox,
waits and the hand-back go away, because the model no longer does those
things.

**What the conductor sees does not change.** It starts the driver under
`lane-run.mjs --lane --car <car>`, not with an Agent call, its brief's body
handed over as `--body` (the turn file's `brief`) and its scratch folder as `--scratch`, and reads the same
`car-result` file, the same car report and the same lane watch (built in
#1736: [Train lanes §4](train-lanes.md#a-lane-on-another-executor-1736)). A train chooses the developers' executor with a head
line, `**Developer executor:** codex` (`claude` when absent), because the
model is chosen per train and never per car (#989).

## 5. The first tests, cheapest first

0. **Already run: a reviewer on another executor.** DeepSeek and Kimi
   reviewed inside the Claude Code harness through their Anthropic-compatible
   endpoints (#1020, #1707; both now retired, `neverAgain`), and Codex reviews
   every car in round 1 on its own CLI (#1567). The reviewer's contract
   (§2.3) has two executors behind one answer form. Nothing more is needed
   here to start.
1. **One developer turn on Codex, by hand** (the first implementation
   issue). `lane-exec.mjs` with two executors: `codex`, and `command`, a
   stand-in script that the tests drive with no model. One small real car of
   a cart, a docs or tooling change, run by its driver from a person's
   terminal, never by the dispatcher, with Sonnet's review and a fresh
   verifier as on any car. It passes when the car reaches Ready for
   Deployment with no step done by hand, and the journal holds its
   identity, its cost and its hand-back.
2. **A lane of a train on Codex.** The conductor starts the driver for a
   car of a train whose `**Developer executor:**` line says `codex`. Then
   the A/B: the same measures as a Claude lane's (review rounds, verified real
   findings per 100 code lines, escapes, cost, time from GO to Ready).
   Its smoke, `ci/test/developer-executor-smoke-1750.test.mjs` (#1750), runs
   this path with no model: the gate's driver command for such a train, its
   executor swapped for the `command` stand-in, takes one car through
   `lane-run.mjs --lane` and `lane-exec.mjs` to `car-result.mjs --status
   ready` in a temporary repository and SQLite journal, with a stand-in
   forge and stand-in reviews. It then reads the run's identity, its
   `turn_usage` row and the car in the Quality history's Codex column.

## Decisions taken here, each with its reason

| point of #1583's issue | decided | why |
|---|---|---|
| the roles | conductor, developer, reviewer, verifier, test author; each with input, output, may, limits, alive and Claude Code's today (§2) | the issue's list; the test author's own table stays #1577's |
| the shape of an input and an output | a file or prompt the driver writes, and an answer the driver parses: the reviewer's fixed markdown (as today), the verifier's JSON list (as today), the developer's turn file and JSON answer (new, §4) | the driver, not the model, decides what counts: `checkReport` already drops an unquoted finding, `answerOf` an id not asked about |
| who does git, GitHub and the journal | the driver, for every role on another executor | a sandbox that may write only in the worktree cannot commit there or push; the test author's design already does it this way (#1577) |
| identity | `RT_EXECUTION=<host>:<session>`, set by the driver | the `explicit` adapter exists (#1574), and Codex gives no identity of its own |
| liveness | the existing signals: the heartbeat for the conductor, the lane watch and `lane-run.mjs` for a lane, the driver's timer for a reviewer and a verifier | each already works for any process; nothing in them is Claude's but the conductor's pane |
| the conductor | stays on Claude Code | its flow is prose, and nearly every feature it uses is Claude Code's; it moves after the car's flow is data (Discussion #1568, "declare the car flow as data") |
| how a train picks the executor | `**Developer executor:**`, a train head line | the model is per train, never per car (#989) |
| the first test | one developer turn on Codex, by hand, with a `command` stand-in for the tests | the reviewer's test has run; the owner named Codex as a developer next (2026-11-22) |

## What this design leaves open

- **A whole lane's clock.** No limit bounds a developer today, on any
  executor; the lane watch only asks. The driver holds a number of turns
  (`--turns`, 8, #1747), so that its loop ends; a total time stays open until
  the first test measures what a turn takes.
- **Admission before a non-Claude lane.** The gate reads the Claude
  account's windows. A Codex lane's limit is known only when Codex refuses.
  The first test reads that refusal as `blocked: plan limit`, and admission
  waits for its numbers.
- **Local models.** They come through one of the two executors: Claude Code
  pointed at an Anthropic-compatible endpoint (as DeepSeek ran), or the Codex
  CLI with a local provider. Installing by copying the repository instead
  of as a plugin is part of that work. Neither is designed here.

## The implementation issues, filed once approved

Each is a car of its own, in this order (each needs the one before it):

1. **The smallest real test: one developer turn on Codex.**
   `train/lane-exec.mjs` (§4) with the executors `codex` and `command`, the
   turn file and the answer's parser, `prompts/lane/exec.txt`, the driver's
   cost row (the executor's usage, priced as Codex's reviews are), and one
   car of a cart run by hand. Its tests run the `command` stand-in only.
2. **The conductor starts it.** The train line `**Developer executor:**`
   (`TRAIN_LINES` in `train/settings.mjs`, journalled at GO), the start by
   `lane-run.mjs` instead of an Agent call, and the brief's body handed to the
   driver. `instructions/trains.md` and `docs/designs/train-lanes.md` §4 and §5
   change with it.
3. **A train's lane on Codex, and its measure.** One train with one Codex
   lane beside Claude lanes, and the comparison in the Quality history.
4. **Admission for a non-Claude executor.** The gate reads the Codex plan's
   window where it can be read, and `blocked: plan limit` becomes a wait, not
   a block.

The test author (#1577's issue 2) is built on its own page's plan and needs
none of these; it is the second role, after the reviewer, written against
this contract from the start.
