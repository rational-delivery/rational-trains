# The documentation

Three ways in, by who you are. Start with the first page of yours; the rest
of each list is there when you need it. Each word the trains use has one
meaning, in [the glossary](glossary.md).

## Use: you run trains for your product

- [Getting started](getting-started.md): what it needs, the plugin, the setup
  wizard step by step, and the first train, the proof, with its go.
- [The Factory Center](designs/operations-center.md): every train, its cars,
  what waits for you and the quality figures, on one local page in your
  browser.
- [The product](product.md): what Rational Trains is, where it is going and
  who it is for.
- [The principles](principles.md): why it works the way it does.
- [The Ambulance train](designs/ambulance-train.md): every few trains, one that
  collects what the earlier ones left open, asks you what to do with each item
  and pays the debt down.
- [The to-do list](designs/todo-list.md): a Markdown list in git that several
  sessions and people write, never losing an edit.
- [Market evaluation](designs/market-evaluation.md): a synthetic panel over a
  text, and what it is not.

## Run: you keep an installation going

- [The GitHub App](github-app.md): an account of their own for your trains,
  optional: what it may do, what changes for you, and how to undo it.
- [Updating Rational Trains](designs/updating.md): the one command that
  updates a copy, what it does and what to do when it stops, and
  [which releases an update reaches](designs/updating.md#which-releases-an-update-reaches-1982).
- [The SQLite journal](designs/sqlite-journal.md): the local mode, the
  journal in a file on your machine; and [the quality metrics](designs/quality-metrics.md):
  the cloud mode's journal in BigQuery, its tables and views.
- [The settings](designs/rational-trains-settings.md): every setting, where it
  lives and what reads it.
- [The setup wizard](designs/setup-wizard.md): every step of the install, what
  it reads, asks and writes.
- [The doctor](designs/doctor.md): one read-only check of this machine, with
  the fix under each problem.
- [Rational Trains on a Mac](designs/macos.md): what a Mac needs, and where it
  differs from Linux.
- [The machine's state](designs/machine-state.md): the state folder and its
  files.
- [A second deployment](designs/second-deployment.md): a second product on the
  same machine.
- [Removing or reinstalling](designs/removing.md).
- [Diagnostics](designs/diagnostics.md): the bug report, the security policy,
  and how an agent reads an outside issue.
- [Telemetry](designs/telemetry.md): the anonymous data a car sends, only on
  your yes.
- [The status source](designs/status-source.md): the one snapshot every view
  of the trains reads.
- [The ride check](designs/ride-check.md): a train's ride read back step by
  step.

## Build: you work on the system itself

- [The boundary](designs/rational-trains-boundary.md): what is the system's
  and what a product keeps.
- [Product seams](designs/product-seams.md): the places a product plugs its
  own tests, checks, analysers and runner into the trains.
- [The glossary](glossary.md): every word of the trains with its one meaning.
- [Public paths](designs/public-paths.md): every path of the system that code
  outside it calls.
- [The executor contract](designs/executor-contract.md): each role (conductor,
  developer, reviewer, verifier, test author) with its input, output and
  limits.
- [Install and update from the release](designs/binary-install.md): the
  design of the one-command install and update, the `rt` launcher, and the
  Orca adapter, approved and not built yet.
- [The code-host port](designs/code-host-port.md): what the trains ask of the
  host of the code, its CI and its issues, behind three interfaces, with a page
  for each on what GitHub, GitLab, Forgejo and Bitbucket have for it:
  [the code host](designs/code-host/code-host.md),
  [the CI](designs/code-host/ci.md),
  [the issue tracker](designs/code-host/tracker.md) and its optional
  [board](designs/code-host/board.md); what [shows who approved a
  train](designs/code-host/go.md); [the one command an agent
  runs](designs/code-host/command.md); [how the calls meet GitHub's rate
  limits](designs/code-host/transport.md); and [the factory's own account
  there](designs/code-host/github-app.md), a GitHub App.
- [The train dispatcher](designs/train-dispatcher.md): the signal, and the
  start on green.
- [Train lanes](designs/train-lanes.md): one conductor, independent cars in
  parallel.
- [The grill](designs/train-grill.md): a plan read against the code, every
  finding verified before it changes anything.
- [Conductor rules](designs/conductor-rules.md): where the conductor's rules
  went, the instruction files.
- [The cloud reviewer](designs/cloud-reviewer.md): the reviewers of each car
  and of each train, and the tests in the cloud.
- [Locked reproduction tests](designs/locked-tests.md): a bug fix's failing
  test, written first by another session.
- [Static analysis](designs/static-analysis.md): the baselines and the
  ratchet, with a page per tool: [crapper](designs/static-analysis/crapper.md),
  [dependency-cruiser](designs/static-analysis/depcruise.md),
  [deps](designs/static-analysis/deps.md),
  [ESLint](designs/static-analysis/eslint.md),
  [gitleaks](designs/static-analysis/gitleaks.md),
  [jscpd](designs/static-analysis/jscpd.md),
  [knip](designs/static-analysis/knip.md),
  [mutator](designs/static-analysis/mutator.md),
  [OSV-Scanner](designs/static-analysis/osv.md),
  [rt-jscpd](designs/static-analysis/rt-jscpd.md),
  [rt-max-lines](designs/static-analysis/rt-max-lines.md),
  [rt-tsc](designs/static-analysis/rt-tsc.md) and
  [Semgrep](designs/static-analysis/semgrep.md).
- [The benchmark](designs/benchmark.md): one figure per release, on the same
  frozen tasks.
- [TypeScript for Rational Trains](designs/typescript.md): checked first, then
  erasable TypeScript file by file.
- [Elegant Objects for new modules](designs/elegant-objects.md): the rule for
  the system's new code.
- [Plugin UI](designs/plugin-ui.md): the plugin's view in Claude Desktop, with
  the spike's [report, in Russian](designs/plugin-ui/spike-report-ru.md).
- [The move, and the export to the public repository](designs/the-move.md):
  what a release publishes, and what it leaves out.

The licence is in [LICENSE](../LICENSE); what changed in each release, in the
[changelog](../CHANGELOG.md).
