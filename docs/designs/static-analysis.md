# Static analysis: the stage, the baselines and the ratchet

> **Status:** built · **Issue:** #669

**Status:** ACTIVE since #670 (train 0.5.16, "Static Analysis"). #670 built the
stage and installed every tool but gitleaks, which #673 added (cart 0.5.21.3);
**each tool is off until its own car switches it on**. The epic is #669. #1256
(train 0.5.25) gave Rational Trains a gate of its own over `rational-trains/`:
two more tools, `rt-jscpd` and `rt-max-lines`, with their baselines in the
system's own folder ([below](#the-systems-own-gate-1256)). Nothing a reader of
the app sees is changed by any of it.

## Why

A reviewer reads a diff. A tool reads the whole tree, the same way every time:
a function that grew too tangled, a block pasted a second time, an export
nobody imports, an import cycle, a known hole in a dependency, HTML built from
input. The first product had none of that in its test run, only the linter's two rules.

The tools find hundreds of such things in code that is already there. Fixing
them all first would stop the work for weeks, and switching the tools on
without fixing them would bury every new finding under the old ones. So the
stage holds a **ratchet**: what is there today is written down as each tool's
baseline, and from then on **no car of any train may add a finding of that
kind**. The count can only stay or go down. Paying the baselines down is the
Ambulance train's work (#661), not a car's.

## The rules (the owner, 2026-10-13)

1. **The baseline is in the repository, one file per tool:**
   `.rational/baseline/<tool>.json` for a tool over the
   product's code, `rational-trains/ci/static/system-baseline/<tool>.json` for
   one over the system's own (#1256), read only in the system's own
   repository ([#404](#a-product-never-measures-the-systems-copy-404)). The product's are its calibration, in its
   own folder since #1550 (decision D12, Discussion 1169), where
   `RT_STATIC_BASELINES` in `rational-trains.product.conf` says. The old copies
   of the first product's counts in `rational-trains/ci/static/baseline/` are gone since
   #878 ([the factory's own baselines](#the-factorys-own-baselines-878)). It holds the tool's mode and, for each
   rule, the number of findings allowed today. A run compares its counts with
   the files as they are **on the branch under test**. Nothing is read back
   from BigQuery to decide a verdict.
2. **A tool starts in `report`:** it runs, its counts are shown, and it can
   fail nothing. Its own car writes its baseline and switches it to `enforce`.
3. **In `enforce`**, a rule whose count is above its baseline **fails the run**
   and names the rule, the two numbers and where it is. A rule the baseline
   does not name has a baseline of 0, but for an ESLint complexity rule's
   excess, which is not held until it is written
   ([ESLint](static-analysis/eslint.md#the-excess-beside-the-count-1232)).
   A count below the baseline passes, and
   the report says the release lowers the baseline. A car never does (#2341,
   [below](#lowering-a-baseline)). **Every release into `main` lowers what the
   cars paid down, and a release run with slack
   fails** (#1381, [below](#a-release-leaves-no-slack-1381)).
4. **A tool that broke is not a violation.** One that crashed, ran past its
   time limit (120 seconds, [or its own](#a-tools-own-time-limit-1418)), or could not reach its database is reported as **did not
   run**, in red, and fails nothing in a car's run, as a failed BigQuery write
   fails nothing. The scorecard (#663) counts such runs. **A release into
   `main` does not open without every enforced tool's result** (#1700,
   [below](#a-release-needs-every-enforced-tools-result-1700)), and the queue
   merges no car into a train branch without it (#2341,
   [below](#so-does-a-merge-into-a-train-branch-2341)).
5. **Time:** the stage runs beside Vitest. Each tool's seconds are printed. The
   whole cloud run may grow by at most 60 seconds on a clean run.
6. **Versions are pinned:** the npm tools in the lockfile, the binaries and
   Semgrep's rules in `rational-trains/ci/test-runner.Dockerfile`. A tool's version is in its
   result.
7. **Every suppression carries its reason next to it**, as
   `src/test/doctrine/allowlist.js` does. That includes a rule the ratchet
   counts and does not hold (`reportOnly`, below).

## The tools

| tool | what it looks for | installed | switched on by | its page |
|---|---|---|---|---|
| `eslint` | complexity, duplicated logic, long files (`eslint-plugin-sonarjs` and ESLint's own rules) | npm, `eslint-plugin-sonarjs` 4.2.2 | #671 | [eslint](static-analysis/eslint.md) |
| `knip` | unused files, exports and dependencies | npm, `knip` 6.38.0 | #674 | [knip](static-analysis/knip.md) |
| `semgrep` | security: HTML from input, URLs from input, regular expressions open to ReDoS, secrets in code | the runner image, Semgrep CE 1.178.0 and its open rules at one commit | #672 | [semgrep](static-analysis/semgrep.md) |
| `osv` | dependencies with a known vulnerability, the Supabase functions' imports included | the runner image, OSV-Scanner 2.6.0 | #676 | [osv](static-analysis/osv.md) |
| `jscpd` | copy-paste | npm, `jscpd` 5.3.3 | #675 | [jscpd](static-analysis/jscpd.md) |
| `depcruise` | import cycles and module boundaries | npm, `dependency-cruiser` 18.4.0 | #677 | [depcruise](static-analysis/depcruise.md) |
| `gitleaks` | secrets: keys, tokens and passwords in a car's commits and in the tree; the whole history once, by hand | the runner image, gitleaks 8.30.1 | #673 | [gitleaks](static-analysis/gitleaks.md) |
| `deps` | telemetry, **report-only** (#1756): Dependabot's open alerts by severity and the packages behind their latest release by lag; `enforce` is refused. A deployment turns it on with its baseline (the first product: #1763) | the product's package manager (`outdated`) and GitHub's API, with the token `ci-github-alerts-token` | #1756 | [deps](static-analysis/deps.md) |
| `crapper` | CRAP per function, `CC² × (1 − coverage)³ + CC`, from a coverage build's LCOV: functions above 30, and four metrics; it [waits for the tests](#a-tool-that-waits-for-the-tests-741), and is in `enforce` for the system's own code, which the release queue holds on a coverage build of the tree being merged (#883) | the runner image, crapper by commit (#742) | #743 | [crapper](static-analysis/crapper.md) |
| `mutator` | the mutation score of the source files changed since the coverage build's base, each with every test that can notice it: survivors, and seven metrics; **report-only** (#690), it [waits for the tests](#a-tool-that-waits-for-the-tests-741), and is on in `report` for the system's own code | the runner image, mutator by commit (#742) | #744 | [mutator](static-analysis/mutator.md) |
| `rt-jscpd` | copy-paste in **`rational-trains/`** | the app's `jscpd` 5.3.3 | #1256 | [rt-jscpd](static-analysis/rt-jscpd.md) |
| `rt-max-lines` | files of **`rational-trains/`** above 800 lines of code | the app's ESLint, its built-in `max-lines` | #1256 | [rt-max-lines](static-analysis/rt-max-lines.md) |
| `rt-tsc` | type errors of the **system's own code**, per TypeScript code (`checkJs`, not strict); in its own repository only | the root's `typescript` 5.9.3 and `@types/node` | #285 | [rt-tsc](static-analysis/rt-tsc.md) |

gitleaks came last, as cart #857 of its own (#673), and is the one tool whose
car changed the runner image and `rational-trains/ci/cloud-test.sh`: it was
never installed by #670, and a branch's commits have to be uploaded beside the
tree, because the cloud run has no `.git`. Its baseline holds no count: every
rule is at 0, so any finding fails the run. A real secret in the history is
the owner's to rotate, through an issue that names the rule, the file and the commit,
never the value.

**This table is for people. The code has no list of tools.** A tool is a file
in one of the two baseline folders, and the stage finds the tools by reading
them (a name in both is an unreadable baseline, which fails the run).
That is deliberate: the six tool cars ran in three lanes at once, and a shared
list would have been a file every one of them had to edit.

**What a tool measures is said by its classes, never by its name**
([Analysis by class](#analysis-by-class-2589)): a product's Clippy is `lint`,
whatever it is called.

**Formatting is a lane of the run, not a tool of this stage** (#1543). Every
cloud test run runs the product's `pnpm run format:check` (Prettier, #1540)
from the repository's root, beside lint, with its own exit status: a file
Prettier would reformat, or cannot parse, **fails the run**, with no baseline
and no ratchet, because the reformat left none. The report has a **format**
tile beside lint and, when it fails, a **Format** section naming every file
(`format.txt` has Prettier's whole output); the wrapper prints one
`FORMAT <file>` line per file. **To fix it, run `pnpm run format`** at the
root and commit the result. **`rational-trains/` is outside it**:
`.prettierignore` leaves the system to its own lint, with the release files,
generated files, Markdown and JSON. A product with no `format:check` script
reads "not on this branch", which fails nothing.

## Analysis by class (#2589)

The system names **what** a repository measures of itself, by purpose; the
[operator](../glossary.md#operator) of each deployment finds the tools for its
stack, configures them in the product and takes the first readings. A list of
tools that do not apply says nothing about a need: a Rust workspace with no
JavaScript configuration still has duplication, dead code and tests to
measure.

**The catalogue** is data, `rational-trains/lib/seams/analysis-classes.json`:
twelve classes, each its `id`, what it measures in a line, and the result it
expects (a count of findings, or a figure and which way is better). It names no
tool, version or threshold: those stay the operator's.

`mutation`, `coverage`, `complexity`, `boundaries`, `dependency-hygiene`,
`vulnerabilities`, `secrets`, `patterns`, `duplication`, `dead-code`, `lint`,
`types`.

**A tool says which classes it serves**, one or several, and several tools may
serve one:

- a product's declaration by `spec.classes`, each `{ class, metric, unit,
  direction, pin }`: `metric` one of the tool's rules or metrics, or `*` for
  its total; `unit` the words shown beside the number (`findings`, `lines`,
  `basis points`, `%`); `direction` which way is better; `pin` its pinned
  version or image digest. A class outside the catalogue is refused by name.
  The rest of the operator's record is the declaration's already: the
  implementation (`adapter`), the command (`invoke`), the format, the budget
  (`limitMs`), the scope (the invocation's);
- a shipped adapter by its `CLASSES` export
  ([What an adapter says of itself](#what-an-adapter-says-of-itself-1756));
- the app's lint and type check (`RT_LINT`, `RT_TYPECHECK`,
  [#460](product-seams.md#the-checks-seam-lint-format-and-types-as-declared-commands-460))
  serve `lint` and `types` by their own names, `lint` and `typecheck`. Each is
  read where it passed or counted what failed it; an exit that failed and
  counted nothing (a command not found) is no reading.

A figure is read only from the tool's own result, never from a rule the ratchet
adds at 0 because a baseline names it. A rule that found nothing is given by a
count of 0, as every shipped adapter gives the rules it looked for and a SARIF
declaration's `sarif.rules` does; one the result does not name was switched off,
misnamed or not counted, and the class is not measured by it.

**The operator's record** is the JSON file `RT_ANALYSIS_CLASSES` names,
committed in the product:

```json
{
  "types": { "inapplicable": "shell scripts alone" },
  "vulnerabilities": { "required": true },
  "mutation": { "required": true, "policy": "gate", "limit": 0 },
  "duplication": { "policy": "recommend" }
}
```

Only the record makes a class inapplicable, each with its reason; a tool
turned away because the repository lacks its file or package never does. A
record that cannot be read, or that names a class outside the catalogue,
**fails the run** and says why. `policy` and `limit` are
[below](#the-owners-policy-per-class-2603).

**The matrix** (`rational-trains/ci/static/classes.mjs`, `classMatrix`) gives
each class one state:

| state | when |
|---|---|
| `unmapped` | no tool here serves it: none declares it, or each that does is not applicable, switched off, or not on this machine with no baseline |
| `inapplicable` | the record says so, with its reason |
| `awaiting first reading` | a tool that applies declares it, and none has a baseline, so no run reads it; or its tool ran and gave no such figure, or read no file |
| `measured` | a tool that serves it ran `ok` and gave its figure. Each that did is named, with its unit. Shown as `measured (not comparable)` where one was read otherwise than [its baseline's reading](#where-the-counts-came-from-2603) |
| `failed to run` | no tool measured it, and one that serves it did not run, was unavailable or failed its run |
| `out of budget` | no tool measured it, and each that tried ran out of its time (#2220) |
| `mapped` | no reading was due: the files alone were read (the deployment check), its tool [waits for a coverage build](#a-tool-that-waits-for-the-tests-741) and this run is none, or the tool said so (`notDue`, below). Never shown as measured |

**`mutation` has one result for any tool** (#2604):
[the profile](product-seams.md#the-mutation-profile-2604), six outcomes apart,
the sample they are of and a score only from a whole one. The matrix, the
report's Mutation table and the Factory Center show the score with its sample
(`score 75% of the changed files`), or why there is none; a sample in which no
mutant came to an outcome is `awaiting first reading`. The weekly report counts
the car runs' (query 31).

**No class is measured from an empty set.** The stage records which tools
serve what in the run's `static-classes.json`, before it runs any
(`classTools` in `run.mjs`: the files and the `PATH`, nothing run), and the
verdict reads it with the tools' rows.

**A required class follows `RT_STATIC_MISSING`** ([The verdict](#the-verdict)):
one that is unmapped, awaiting, failed to run or out of budget is named on the
run's first line, fails a car's run under `fail`, and fails a release run under
either value, whatever `RT_GATES` leaves out. A `mapped` one holds nothing: a
class only a coverage build reads is not due on a car's run. Every tool's own
row, and every other gate, reads as before.

**Where it is shown**, each from the one matrix: `summary.json`'s
`staticAnalysis.classes`; the line `classes: 9 measured, 1 unmapped
(duplication), …` under the static verdict in the log; the **By class** table
that opens the report's Static analysis section; the survey's first section,
with what to map first; the deployment check's item *the analysis classes*
([The doctor](doctor.md#the-deployment-checks-analysis-classes-2589)); one
`static_findings` row of `kind` `class` per class; the Factory Center, above
the analysers, which says a tool by the classes it serves; and the weekly
report (query 29).

### The owner's policy per class (#2603)

A tool's mode holds all its rules or none, and one tool may serve several
classes. So the owner says in the record how each class's readings are used:

| `policy` | what the ratchet does with the class's rules |
|---|---|
| `off` | the class is not measured (`unmapped`, "its policy is off"); a tool all of whose classes are off is not run |
| `report` | counted and shown, never held |
| `recommend` | as `report`, and the car report has one line per such class whose count rose over its baseline on the run |
| `ratchet` | held at its baseline, as `enforce` holds a tool's |
| `gate` | held at the record's `limit`, whatever the baseline |

**No policy, nothing changes:** the class asks what its tool's baseline mode
does (`enforce` as `ratchet`, `report` as `report`, `off` as `off`), so an
installation reads after its upgrade as it did before, and nothing is
rewritten.

- **Which rules are a class's:** those its tool's declared `metric` names, a
  rule's `:excess` with it (a gate's limit is not the excess's, which keeps
  the baseline's mode there); `*` names every rule no other class of the tool
  names. So `{ "lint": { "policy": "ratchet" }, "complexity": { "policy":
  "report" } }` holds ESLint's lint rules and only reports its two complexity
  rules. A rule no class names (jscpd's `clones`) keeps the baseline's mode
  while any class of its tool is held.
- **A rule two classes name satisfies both:** the ratchet of one and the gate
  of the other each hold it, and what fails names its class.
- **`limit`** is one number for every figure the class's tools give, or one
  per figure (`{ "score_pct": 80, "mutant-survived": 0 }`), which holds those
  alone. A report-only tool's figures are never held. A figure whose better is
  `higher` is held from below. A gate reads
  metrics too (a percentage, a score), which a baseline never counts. What a
  run could not hold as its class asks is said beside its reading: a ratchet
  whose figure is only a metric, a gate whose figure the run did not give.
- **The tool's mode follows:** a tool with any class at `ratchet` or `gate` is
  `enforce` everywhere below (missing at a release, no slack, named on the
  first line), whatever its baseline says; with none, `report`. A baseline
  that is `off`, or a tool `RT_GATES` leaves out, stays off.
- **A policy that can hold nothing fails the run**, saying why: every tool that
  serves the class here is report-only (`REPORT_ONLY`) or the app's own lint or
  type check, whose lane is their gate; or its only holding tool is off, by
  its baseline or by `RT_GATES` (#2656), whether anything else read the class
  or not; or no tool the ratchet holds gives a figure its `limit` names. A tool
  that only did not run this time is judged as any missing tool.
- A gate holds what was measured, `required` that it was measured. A survey
  gates nothing and measures every class, whatever the record says.

A car that lowers any of it needs the CEO's approval
([below](#a-raise-needs-the-ceos-approval-1704)).

## The system's own gate (#1256)

The tools above read the **product's** code, and their baselines are the
product's numbers: #1080 hands them to the product's side. Rational Trains had
no gate over its own code at all, and 12 copies of one timestamp parser grew in
it unseen (the L1 audit on #962). Two tools now read `rational-trains/` itself:

| | the app's | the system's |
|---|---|---|
| copy-paste | `jscpd`, `<app>/.jscpd.json` (`<app>` is the app's folder, `RT_APP_DIR`) | `rt-jscpd`, `rational-trains/.jscpd.json` |
| files above 800 lines of code | `eslint`'s `max-lines`, `<app>/eslint.config.cjs` | `rt-max-lines`, `rational-trains/eslint.config.mjs` (that one rule) |
| baseline | `.rational/baseline/` (`RT_STATIC_BASELINES`) | `rational-trains/ci/static/system-baseline/` |

- **The thresholds are the app's** (50 tokens over 5 lines; 800 lines with
  blank lines and comments skipped), and a test fails if they drift apart.
- **The configs and the baselines live in the system's folder**, so they move
  with it when it becomes a repository of its own (#1080). The tools do not:
  the system installs nothing in a product, and runs the jscpd and ESLint the
  app installs (`ctx.appBin`); in its own repository, whose app is its root,
  ESLint is its own devDependency (#2189).
- **Same ratchet, same rules.** A new copy or a file growing past 800 fails
  the run; a split or a folded copy leaves slack, which the release lowers
  (#2341).
- **The first baselines** are the counts of 2026-10-21 on `train/0.5.25`,
  after that train's two system cars (#1246 one time parser, #1247 the five
  largest files split): 471 duplicated lines, and 1 long file (a test).
- **A third, [`rt-tsc`](static-analysis/rt-tsc.md)** (#285), type-checks the
  system's code with the root's `tsconfig.json`, its errors held per
  TypeScript code ([TypeScript for Rational Trains](typescript.md)).
- **All three run only where the system is the repository's root**
  (`SYSTEM_ONLY`, [below](#whether-a-tool-applies-1694-1753)): in a product
  they are not applicable, and a product holding a copy does not list them
  at all ([the next section](#a-product-never-measures-the-systems-copy-404)).

### The factory's own baselines (#878)

The system's own repository measures its code the way the first product measures its app
(#877), and **every baseline it holds is in `ci/static/system-baseline/`**:
the `rt-` tools, `crapper` and `mutator`, and since #878 `osv`, `gitleaks`,
`deps` and `jscpd`, each with the factory's own first counts from #878's cloud
run, and since #880 `eslint` and #881 `knip` (approved by the owner's go on #889, D3).

- **No product folder here.** This repository is the system, and the
  boundary puts `.rational/` on the product's side, so its
  `rational-trains.product.conf` says `RT_STATIC_BASELINES=none`. The first product's
  numbers that stayed in `ci/static/baseline/` after the extraction (#1550),
  against which `osv`, `gitleaks` and `deps` were judged here, are gone.
- **`system-baseline/` is read only where the system is the repository's
  root**, copy record or not: a product holding the system at
  `rational-trains/`, recorded or laid by hand from an archive, never loads
  the factory's counts, and its own `osv.json` never meets a second one.
- **The old place reads as no baselines when it holds none.** An unset
  `RT_STATIC_BASELINES`, or the old place under `RT_PRODUCT_FACTS=off`, still
  reads `ci/static/baseline/` and every file a product kept there, as before.
  Empty or gone, it is no folder rather than an unreadable one, and the run
  says so: `no baselines (the old place, …ci/static/baseline/, holds none since
  #878: …)`. A branch that empties it under an unset key is held like any
  deleted baseline (#1803), so no count leaves without the trailer. A system
  outside the product's root reads no folder at all: `systemPrefix()` stops it
  first.
- **One duplication tool** (D2): here `jscpd` reads the root with the root's
  `.jscpd.json`, `rt-jscpd`'s config until then, and holds the duplicated
  lines as `rt-jscpd` did; `rt-jscpd` is `off` here, so no clone is counted
  twice, and the scorecard's duplication columns, which read `jscpd`, fill
  ([jscpd](static-analysis/jscpd.md#in-the-systems-own-repository-878)).
- **`RT_GATES`** in the factory's own `rational-trains.product.conf` names
  every gate and the tools it holds; a car that switches a tool on adds its
  name there. The public repository does not ship that file: a checkout of
  it writes its own before the smoke below can run.
- **The whole stage is smoked on the real tree** (#887):
  `ci/test/static-smoke-887.test.mjs` asserts that `RT_GATES` still names the
  train's required tools, that each static tool it names is applicable here
  (`notApplicable()` null: its packages in `package.json`, its config at the
  root, `RT_ESLINT_CONFIG` and `RT_STATIC_SOURCE`'s folders present), and that
  its baseline is `enforce` (`report` only for an adapter's `REPORT_ONLY`:
  `deps`, `mutator`). It reads no live count, so CRAP's coverage variance
  cannot move it. `sqlite-scorecard.test.mjs` then checks, on the scorecard's
  own fixture, that every such tool's scorecard columns are filled; a tool
  added to `RT_GATES` is placed there with its columns or as having none.

## The static scope (#879)

ESLint, knip and dependency-cruiser read the folders and the kinds of file
the product names, two facts of its `rational-trains.product.conf`; the core
knows no product's layout (#842). Each tool runs from the app's own
`node_modules/.bin`, so a product installed with npm runs them too.

| fact | what it is | unset |
|---|---|---|
| `RT_STATIC_SOURCE` | the folders, separated by spaces: a plain path is under `RT_APP_DIR`, one that opens with `:/` is from the repository's root (#2452, [below](#a-package-beside-the-app-2452)) | `src`, for all three |
| `RT_STATIC_EXTENSIONS` | the extensions ESLint and knip's count read, separated by commas | ESLint `--ext .js,.jsx`, knip's count of source files `.js,.jsx,.ts,.tsx` |

- **ESLint** lints the folders with `--ext` the extensions; its second pass
  (complexity and Halstead) reads the same extensions.
- **knip** reads its own config's `project`; the scope is the floor its
  count of files read may not fall below.
- **dependency-cruiser** cruises the folders whole, every kind of file it
  parses, set or not: a glob argument would skip its config's `exclude` and
  `doNotFollow`, so the config narrows the kinds. Only modules under the
  folders count as the product's own.
- This repository names its code folders and `.mjs,.js,.ts,.mts`; ESLint runs
  over them by `eslint.factory.config.mjs` (#880,
  [the factory's own lint](static-analysis/eslint.md#the-factorys-own-lint-880)),
  and knip by the root's `knip.config.mjs` (#881,
  [the factory's own entries](static-analysis/knip.md#the-factorys-own-entries-881)),
  and dependency-cruiser by the root's `.dependency-cruiser.cjs` (#882,
  [the factory's own rules](static-analysis/depcruise.md#the-factorys-own-rules-882)).
- **`RT_ESLINT_CONFIG`** names the ESLint config file under `RT_APP_DIR`
  that both of ESLint's passes read (`--config`); unset, ESLint's own lookup,
  the app's `eslint.config.*`.
- An unset key, and `RT_PRODUCT_FACTS=off`, read exactly as before the fact.
  The committed file reaches the cloud run with the source; a value set only
  in the environment does not cross the build, as `RT_IMPORT_ROOTS` does.

### A package beside the app (#2452)

A monorepo whose tools are installed in `apps/web` names a sibling package by
its path from the repository's root, opened with `:/` (the same mark as in an
end-to-end flow's `covers`, #2451):

```
RT_APP_DIR=apps/web
RT_STATIC_SOURCE=src :/packages/domain/src
```

`src` is `apps/web/src`, as before; `:/packages/domain/src` is
`packages/domain/src`. After the mark comes a plain path inside the
repository: `:/` alone, `:/../x` and `../x` are refused. So is a `:/` entry
that holds the app, or that holds or is held by another entry: its files would
be read twice. Name **each package's own folder**, never a folder of packages
(`:/packages`): the ESLint config's patterns are read from the package.

What to set beside it, in the app's own configs:

| tool | what the system does | what the product sets |
|---|---|---|
| ESLint | lints the sibling in a run of its own, from the sibling's package, by the app's config ([eslint](static-analysis/eslint.md#a-package-beside-the-app-2452)) | nothing where the config's patterns (`src/**`) fit both |
| knip | counts the sibling's files into its floor | the sibling in `workspaces` of `knip.config.mjs`, as `'../../packages/domain'` ([knip](static-analysis/knip.md#a-package-beside-the-app-2452)) |
| dependency-cruiser | cruises the sibling, its modules the product's own | an `exclude` that does not drop `../` ([depcruise](static-analysis/depcruise.md#a-package-beside-the-app-2452)) |
| jscpd | nothing: it does not read `RT_STATIC_SOURCE` | the sibling in `path` of `.jscpd.json` (`["src", "../../packages/domain/src"]`) |

**The counts are combined.** A tool's baseline holds one count per rule over
every folder of the scope; there is no count per source root. Adding a sibling
adds its findings to the app's: measure again and decide that debt in the same
change. A finding's place still names its file from the repository's root.

**To hold a new package at zero** while the app has debt, declare an adapter
of the product's own over that package alone, beside the shipped tool: a
declaration in the `RT_STATIC_ADAPTERS` folder under a name of its own (say
`eslint-domain`; a declaration named `eslint` would replace the shipped tool),
with its own baseline at 0
([the registry](product-seams.md#the-registry-a-products-adapters-beside-the-systems-461)).
Leave the package out of `RT_STATIC_SOURCE` for as long as its own adapter
reads it, or its findings are counted in both.

## A product never measures the system's copy (#404)

The owner's standing rule of 2026-11-04: in a product that holds the system as a
copy (`rational-trains.copy` at its root) or as a release laid from its pin
(`rational-trains.pin`, #2444), that folder, `rational-trains/`, is
never measured. No analyser, ratchet, baseline, report, metric or test run of
the product reads it, as if it were in `.gitignore`. The system's code is
measured in one place only, its own repository, by its own trains. It came
from the first product's cart, its issue 2268: the first product's gates
blocked a copy refresh on the system's own duplicated lines, on Semgrep
findings in the system's scripts and on a credential-shaped sample in the
system's changelog.

The rule lives in the code, so no product can forget it:

- **One definition of the copy**: `copyPrefix()` in `lib/system-root.mjs`
  answers `rational-trains/` where the record or the pin is at the product's root, and
  nothing where the system is the repository's root; `inCopy(path)` asks of
  one path. No adapter knows the pin: each asks these two (#2761). `COPY_FILE` lives there too (`ci/copy-integrity.mjs` re-exports
  it), and `ratchet.mjs`'s `isCopy()` calls it.
- **The baseline folders are the product's own alone.** In a copy the
  stage's folders leave `system-baseline/` out, so the `rt-` tools have no row
  and the raise check never reads a refresh's change there as a raise. An
  unset `RT_STATIC_BASELINES`, the old place under `RT_PRODUCT_FACTS=off`, or
  a folder named inside the copy reads as `none`, never the copy's
  `ci/static/baseline/` (the system's own counts).
- **Every finding inside the copy is dropped before it is counted** (`shape()`
  in `run.mjs`), whatever the tool (eslint, knip, depcruise, semgrep, the
  tree's gitleaks), and the tool's line says so:
  `3 findings in rational-trains/, the system's copy, left out: it is measured in its own repository`.
- **What a filter cannot fix is refused or counted at the source**:
  - jscpd counts a clone on its first place, and its share is the whole
    scan's, so a report that names a file of the copy **did not run**, with
    `add "rational-trains/**" to "ignore" in <the app's .jscpd.json>`; so does
    a config whose `path` holds the copy with no `ignore` naming it, whose
    share would count the copy's lines even with no clone there;
  - depcruise counts `imports` and `unresolved` over the app's own modules
    (the `src/` ones it counts as `modules`), never a module it followed into
    the copy (the first product's flag tests import the copy's `ci/flag-context.mjs`);
  - semgrep drops a target of `.semgrep.yml` inside the copy and passes
    `--exclude rational-trains` for one that holds it;
  - gitleaks lets `^rational-trains/` go in the tree scan and drops a commit
    finding inside the copy;
  - deps skips a Dependabot alert whose manifest is the copy's.
- **The first run after this release lowers, never raises**: what the copy
  had added to a product's counts goes, and the release lowers the baseline
  to it. The first product's one-time raise of #2268 comes down at the first product's next copy
  refresh.

What the system cannot do for a product: the product's own lint and format
scripts, which `run-tests.sh` runs at the product's root. **A product adds
`rational-trains/` to its ESLint ignores** (`ignores` in its flat config) and
to `.prettierignore`; a first install writes the `.prettierignore` line
(`train/setup/bootstrap.mjs`). The copy carries no file a default test glob
takes (`node --test`, Jest, Vitest; `ci/test/copy-clean-404.test.mjs`), save
`lib/test-names.mjs`, a public path that, run as a test file, passes with
none and prints nothing; and no credential-shaped sample in its Markdown,
save one old entry of `CHANGELOG.md`, a file only the release writes, which
the release rewords.

**Unmeasured is not unchecked** (#2751): `copy-integrity` holds the folder to
what the product says it is, a copy to its record's sha256 of each file, a laid
release to the manifest its pin names, and fails the run on any difference
([what each check compares with](updating.md#your-checks-never-measure-the-copy)).

## A comments-only proof for a cleanup PR (#2161)

A car that cuts comments out of a folder changes thousands of lines, which no
reviewer reads. `node rational-trains/ci/static/comment-only.mjs --base <ref>`
proves instead that **only comments changed** on the branch since its merge
base with `<ref>` (the train branch, for a car), so such a car may be
`**Size:** large` with the reason "comments only". A comment-cleanup car's
Done when calls it; the release queue does not (yet). It reads commits, not
the working tree.

- **Exit 0**, `comments only: N files (espree <version> from <where>)`, when
  every changed file passes. **Exit 1**, `not comments only: <file>: <the
  first difference>`, at the first that does not. **Exit 2** when it cannot
  tell (no espree, a ref that is not a commit): never "comments only".
- **`.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.mts`**: both versions parsed with espree
  (latest ECMAScript, module; `commonjs` for `.cjs`; JSX for `.jsx`, and for a
  `.js` that parses only with it, both versions in the same mode). Three
  things must match:
  - **the tokens**, type and value: a string, an operator, a regex or a
    template literal changed, a statement removed;
  - **the program**, the syntax tree without positions: the same tokens can
    parse differently when a line break moves where one matters
    (`return /*⏎*/ x` against `return x`);
  - **the comments a tool reads**, and where: the hashbang, `@ts-*`,
    `eslint*` (its ` -- reason` aside), `global`, coverage, `prettier-ignore`,
    the test environment, `#__PURE__`, `nosemgrep`, `jscpd:`, `knip`. Where
    is the token it stands before and whether it trails a line; for one that
    acts on the next line (`eslint-disable-next-line`, `@ts-ignore`,
    `@ts-expect-error`, `prettier-ignore`, …), also how many lines above its
    code it stands, whether it has a line of its own or trails code (#2192), so
    a blank line or a comment slipped in between fails. One that acts on its
    own line (`eslint-disable-line`, a trailing `nosemgrep`) counts no distance.
- **A parse error in either version fails.**
- **A `.ts` or `.mts` file** (#306): the tokens and the comments a tool reads
  are those of the text **as written**, so a changed annotation, an interface
  member or an `import type` is a difference; only the program comes from
  parsing the text Node's `stripTypeScriptTypes` leaves
  (`lib/strip-types.mjs`). They are read in two passes at the same places:
  the stripped text's, which settles `n! / 2` as a division where Espree alone
  would start a regex, and the erased types' alone, everything else blanked. Stripped, `const v: number` and `const v: string`
  are the same tokens, and every comment inside an erased `interface` or
  `type` is gone, while `tsc` still reads a `@ts-expect-error` there. Beside
  every erased token, whether a line break stands before or after it must
  match too (#384): `readonly /* note⏎ */ value` is a property named
  `readonly` and a mutable `value` to TypeScript, with the same tokens and
  program; a comment edited there, or a line break between two tokens of code,
  still passes. A text
  that does not tokenize, or that Node refuses to strip (an `enum`), fails,
  naming the file.
- **`.sh`**: the lines compared with `#` comments and blank lines removed and
  the indentation trimmed; the shebang is code. A `#` inside quotes, `${…}`,
  `$(…)` or backticks is code, and so is every line of a heredoc, a line that
  starts inside a string or after a `\` continuation, and the rest of the file
  after a heredoc whose word it cannot read.
- **`.sql`**: the same with `--` comments; a `--` inside a string, an `E'…'`
  string, a quoted identifier, a `/* … */` comment or a dollar-quoted body
  (`$$ … $$`, a function's source) is code.
- **Any other change fails**: another kind of file, an added, deleted, renamed
  or copied file, a mode change.

**Where espree comes from**, as `eslint.mjs` finds ESLint: `createRequire`
from the product's app `package.json` (`RT_APP_DIR`), espree itself or the one
its ESLint installs (`<app> via eslint` in the first product), then the repository's
root. **The system's own repository after the move has no app**: its root
`package.json` keeps `espree` among its dev dependencies, and the line says
`from the repository root`. `rational-trains/ci/test/comment-only.test.mjs`
holds both: the app's espree in this checkout, and a throwaway repository laid
out as the post-move one (no app, espree at the root) through the command
itself, with each verdict, and the stop when espree is nowhere.

## How a run goes

1. **`rational-trains/ci/run-tests.sh`** starts `node rational-trains/ci/static/run.mjs --report <report>` in
   the background, beside Vitest, lint, the type check and the node lanes, and
   waits for it after Vitest. The stage has 630 seconds in all (`timeout`),
   above the largest limit a tool may set, so a stage that hangs cannot hold
   the run; on a machine of fewer cores the seconds grow with every tool's
   limit ([Limits that follow the machine](#limits-that-follow-the-machine-2220)).
   The build empties `<report>/static/` once, before it.
   Once the tests have ended, it starts **the pass after the tests**,
   `run.mjs --report <report> --after-tests`, with the same seconds: only
   the tools whose adapter exports `AFTER_TESTS` ([below](#a-tool-that-waits-for-the-tests-741))
   run there, and none of them in the first pass. Each pass replaces only its
   own tools' results, so the folder ends with both.
2. **`rational-trains/ci/static/run.mjs`** reads both baseline folders. For each tool that is
   not `off` it loads the tool's adapter, `rational-trains/ci/static/<tool>.mjs`, or the
   product's own declaration of it, as the merge base has it (`RT_STATIC_ADAPTERS`,
   [the registry](product-seams.md#the-registry-a-products-adapters-beside-the-systems-461)), **in a
   process of its own**, all tools beside each other, each with 120 seconds
   or the limit its adapter sets ([below](#a-tools-own-time-limit-1418)).
   It writes one result per tool, `<report>/static/<tool>.json`: the tool, its
   mode, its status (`ok`, `did not run` with the reason, `off`), its version,
   its seconds, the count per rule and the places, the classes it serves, the
   digest of its configuration and its scope. A tool whose baseline is `off`
   never has its adapter loaded.
3. **`rational-trains/ci/static/ratchet.mjs`** compares the results with the baselines and
   gives the verdict. `rational-trains/ci/run-tests.sh` prints it into the build's log.
4. **`rational-trains/ci/report.mjs`** takes the same reading for the run's verdict: a
   `FAILED` here fails the run, like a lint error. The report page has a
   **Static analysis** section (per tool its status, seconds, total and the
   change against its baseline; what failed, with the places; what can be
   lowered, with the command; every rule's count, folded), `summary.json` has
   one short entry per tool, and `static-verdict.json` has every rule's count.
5. **`rational-trains/quality/write-test-run.mjs`** writes the rows into
   the journal's `static_findings`
   ([Quality metrics](quality-metrics.md#static-analysis-live-since-670)). A
   failed write is one warning line and never changes the verdict.

The stage's own exit status decides nothing. Only the results do, and a tool
with no result did not run.

## A baseline file

```json
{
  "tool": "jscpd",
  "mode": "enforce",
  "note": "anything worth saying about this tool's baseline",
  "rules": {
    "duplicated-lines": 1840
  },
  "reportOnly": {
    "clones": "the ratchet holds the duplicated lines; the number of clones is reported for the scorecard"
  }
}
```

- **`mode`:** `off`, `report` or `enforce`.
- **`rules`:** the count allowed today, per rule. A rule that is not there is
  allowed 0.
- **`reportOnly`:** rules that are counted and shown and **never held**, each
  with its reason. It is how jscpd holds duplicated lines and only reports the
  number of clones, and how OSV holds critical and high and only reports
  medium and low. A rule cannot be under both.
- **`note`:** free text, optional.
- **`reading`:** where the counts came from, optional
  ([below](#where-the-counts-came-from-2603)).
- No other key is allowed, `tool` must be the file's own name, and a count is a
  whole number, 0 or more.

**A baseline file that cannot be read fails the run**, saying what is wrong
with it. It is the gate's own setting. If a stray comma read as "this tool is
off", a typo would open the gate.

**So does a baseline folder that cannot be read** (#1588). A folder lists the
tools, so one that is not there listed none, and none of its tools was run or
judged: `RT_STATIC_BASELINES=.rational/baselines`, one letter off, skipped all
seven product checks and the run passed. Now each such folder is one row of
its own, named by the folder (`baseline unreadable, which fails the run`), and
the verdict is FAILED. An empty folder is still a folder with no tool.

**`RT_STATIC_BASELINES=none` is no folder at all** (#1811), the way every other
product fact reads `none`: the product has no baselines. Only the system's
folder is read, so no product tool is listed, run or held, and nothing of the
product's is lowered or refused at a release. The log, the check before the
upload and the report say `no baselines (RT_STATIC_BASELINES=none)`, and a run
with no other tool is [NOT MEASURED](#the-verdict), never PASSED (#2601). Such a
product's runs write no `static/` folder, so a release that has no folder left
to lower (none of the product's, and a copy's system folder kept) fetches
nothing from the run: it still needs the run of exactly its commit, and says
`nothing to lower: no baselines (RT_STATIC_BASELINES=none)` (#564). A product
that keeps baselines and whose run has no `static/` still stops the release.
Unset is
not `none`: it is the old folder, as before; one that holds no baseline reads
as no folder and says so (#878). A branch that switches a
product's folder to `none` drops its enforced baselines, and the raise check
holds each one like a deleted file (below). `RT_HOT_FILES=none` likewise
marks no hot file.

### Where the counts came from (#2603)

A count taken by jscpd 5.3.3 over `src` and one by jscpd 5.4.4 over `src
packages` look the same in the file. So a baseline may carry its reading:

```json
"reading": {
  "commit": "abc1234",
  "date": "2026-12-22",
  "version": "5.3.3",
  "config": "sha256:…",
  "scope": { "mode": "full" }
}
```

- **`config`** is one digest of the tool's `FROM_ROOT` files, and of a
  product's declaration with the files its `argv` names. A tool that names no
  such file has `null` (ESLint and crapper among them): its configuration is
  not compared. OSV-Scanner's and `deps`' is the lockfile they read.
- **`scope`** is what the tool was asked to read (`affected` without its paths), with `RT_STATIC_SOURCE` and
  `RT_STATIC_EXTENSIONS` for the tools that read them.
- **Who writes it:** the survey's drafts, and `--update <tool> --raise
  --approved <link>`. A lowering keeps the reading it found. A baseline without
  one reads as ever, and is compared with nothing.
- **A run whose version, configuration or scope differs says so**, on the
  tool's line, in the report, in `summary.json` and in the class's state:
  `not comparable since the reading of abc1234: version 5.3.3 → 5.4.4`. The
  counts are judged all the same: no rule loosens on it. `--update` and the
  release's lowering say the same line **before** they write. A new reading is
  taken with `--raise --approved`, which needs no trailer where no count rose,
  but for a mutation tool's other sample ([below](#a-raise-needs-the-ceos-approval-1704)).
- **A mutation tool's reading also says what its counts are compared with**
  (#2604): a run over another kind of sample than its `scope.mode` (`affected`,
  a car's changed files; `full`, the whole code) is not held by that baseline.
  `--raise --approved` takes a run of another sample; it never takes an
  incomplete one, with the tool named or not, so no baseline is lowered, or
  first written, from part of a sample (#2656).

## The verdict

The stage's verdict is one of three words (#2601):

- **FAILED**: a tool's row fails the run, by the table below. It wins over the
  other two.
- **PASSED**: nothing fails, and at least one tool ran `ok`.
- **NOT MEASURED**: nothing fails, and no tool ran `ok`: none is listed, or
  each is `off`, not applicable, or did not run in a way that fails nothing.
  It is the glossary's [not measured](../glossary.md#not-measured), and it
  **fails nothing**, a release included: the ratchet exits 0, no gate is
  added, and a run whose tests passed stays PASSED. A reader asks "is it
  FAILED", never "is it PASSED". The word is `NOT_MEASURED`, exported by
  `rational-trains/ci/static/ratchet.mjs`.

The modes below are the baseline's as the [policies of the tool's
classes](#the-owners-policy-per-class-2603) make them.

| the tool is | what the run does |
|---|---|
| `off` | nothing. The tool is not run, and a result lying there is not read |
| in `report` | it runs. Its counts and their change against the baseline are shown. It fails nothing |
| in `enforce`, every held rule at or below its baseline | passes. A rule below its baseline: "the baseline can be lowered", and that the release lowers it. **In a release run into `main`** (#1381), a rule below its baseline **fails the run**, naming the rule, both numbers and the command |
| in `enforce`, a baseline the car lowered below its merge base's, that base a train branch (#2341) | **a car's run FAILS**, by a row named by the file, with the rule and both counts ([below](#lowering-a-baseline)) |
| in `enforce`, a held rule above its baseline | **the run FAILS**, naming the rule, the two numbers and the places |
| in `enforce`, a figure past its class's `gate` (#2603) | **the run FAILS**, naming the class, the figure and the limit; with every finding of it drift, as the next row |
| in `enforce`, a held rule above its baseline, every finding of it **drift** (#1781: the adapter marked it outside what the branch changed; only [osv](static-analysis/osv.md#drift-on-a-car-strict-on-a-release-1781) marks any) | **reported, not failed** in a car's run (`change: 'drift'`), and pushed to the phone once per advisory. **In a release run into `main`** it is an increase and **fails the run** |
| did not run (it threw, crashed, ran out of time, has no adapter, or the stage left no result) | said in red, with the reason; a tool in `enforce` is named on the run's first line (#2220). **Fails nothing** in a car's run, but under **`RT_STATIC_MISSING=fail`** a tool in `enforce` that ran out of time, crashed or left no result **fails it** ([below](#a-tool-not-installed-on-the-machine-745)). **In a release run into `main`** (#1700), a tool in `enforce` that did not run **fails the run**, its reason followed by "a release into main does not open without every enforced tool's result" |
| not installed on this machine (#745: a command of its `FROM_PATH` is not on the `PATH`, or a folder of its `FROM_DIRS` is not there; [below](#a-tool-not-installed-on-the-machine-745)) | a did not run that names what is missing. **`RT_STATIC_MISSING=warn`** (the default): a warning in the log, the wrapper's lines and the report, failing nothing. **`fail`**: the run FAILS. **In a release run into `main`** a tool in `enforce` fails it under either value, as any tool that did not run |
| not applicable (#1694: the product does not install it; #1753: the repository lacks a file it cannot run without) | said, with the reason. **Fails nothing**, a release's included: it is a result |
| unreadable (its baseline file is broken), or in `enforce` for a report-only tool (#1756: its adapter's `REPORT_ONLY`; the stage does not run it) | **the run FAILS**, naming the file and what is wrong |
| a product's SARIF analyser (#463, [the SARIF profile](product-seams.md#the-sarif-profile-a-products-analyser-without-javascript-463)) whose invocation failed (`executionSuccessful: false`), or that is unavailable (SARIF that does not read, a command that cannot start, a secret not held) | its own state, never a did not run nor zero findings; one that ran out of time or wrote no SARIF at all did not run (#2220), judged as above. **Failed: the run FAILS** in `enforce`, a car's run as a release's; in `report` it is shown, failing nothing. **Unavailable: the run FAILS** in either mode |
| a [class](#analysis-by-class-2589) the operator's record marks `required` that the run did not measure (#2589: unmapped, awaiting its first reading, failed to run or out of budget) | named on the run's first line. **`RT_STATIC_MISSING=warn`**: fails nothing. **`fail`: the run FAILS. In a release run into `main`** it fails under either value. A record that cannot be read fails the run |
| a product's declaration that takes a name no product's tool may (`rt-*`, a gate's or a system check's), an `RT_GATES` name with neither an adapter nor a baseline, or a merge-base copy of the product's adapters that is not its record's (#461) | **the run FAILS** under any `RT_GATES`, naming the file or the name; the system's own tool runs as ever |

## Reading a failure

The build's log, the report page and the last lines of `rational-trains/ci/cloud-test.sh` all
say the same thing:

```
== static analysis: FAILED: 1 rule above the baseline, 5 ran
!! eslint · sonarjs/cognitive-complexity: 41 findings, the baseline allows 40 (+1)
      in the files this branch changed: <app>/src/pages/property/PropertyForm.js:212
```

A stage that measured nothing says why in the same place, with no `!!`:

```
== static analysis: NOT MEASURED: no tool: no baselines (RT_STATIC_BASELINES=none)
```

The reason is the stage's own line: `no tool: …`, `every tool is off`,
`10 not applicable`, `3 did not run`. The report page's tile is amber,
`not measured: <why>`; the car report and the train report say it on their
tests line, and the Factory Center shows it first among the analysers.

- **The rule and the two numbers** are exact.
- **The places are the nearest answer to "which one is new".** A baseline holds
  a count per rule, not a list of places (a list would change with every edited
  line, and every car would conflict in it). So the ratchet names the rule's
  places **in the files the branch changed** against its merge base, which
  `rational-trains/ci/cloud-test.sh` works out and uploads beside the tree
  (`rational-trains/ci/static-context.json`, never committed). When none of the rule's places
  is in a changed file, it says so and lists them: some rules reach across
  files, such as an export that became unused because its only importer was
  deleted. Every place of every rule is in the run's `static/<tool>.json`.
- **What to do:** fix the new finding. That is the whole point of the stage.
  Do not raise the baseline to make room for it.
- **When the finding is not a defect** (the tool is wrong about this line),
  suppress it where the tool's page says to, **with the reason next to it**.
  A suppression without a reason is the thing rule 7 exists to catch.
- **When the increase was decided** (a tool's version or rules were moved, and
  the new count is the old code seen with new eyes), the PR says so in as many
  words, asks the CEO, and writes the count with `--raise --approved <link>`
  once the CEO has approved it
  ([below](#a-raise-needs-the-ceos-approval-1704)).

A tool that **did not run** fails nothing in a car's run, and is still worth a
look: for as long as it does not run, nothing holds its rules. The red line
says why. A release into `main` does not open without it
([below](#a-release-needs-every-enforced-tools-result-1700)), and neither does
the queue merge a car into a train branch without it.

## Lowering a baseline

**Only the train's release lowers a baseline** (#2341), on the merged tree
([a release leaves no slack](#a-release-leaves-no-slack-1381)). A car that
removes findings leaves the file as it is: a count taken on a car's tree is
wrong as soon as another car merges first (#2060 used the last unit of a slack
that #2061, in a parallel lane, had just lowered away).

**A car's run fails on a baseline it lowered**, where its base is a train
branch (`origin/train/…`): a row named by the file says each rule and both
counts, and the route, put the count back
(`it lowers complexity 5 → 3 below the merge base's: only the train's release
lowers a baseline, on the merged tree (#2341): put the count back`). The tool's own row
stays as it was judged. `cloud-test.sh` works the lowerings out with git before
the upload, beside the raises, and the context carries them (`lowers`:
`{ file, tool, rule, before, after, mode, sample }`; a file moved between
folders is compared where it was), so the cloud judges them
without `.git` (`ci/static/lowered.mjs`). It does not fail:

- a release run, a survey, or a run whose base is `main`: a train branch's own,
  a hotfix, an update;
- a recorded copy's own baselines, which its refresh moves;
- a baseline that is not enforced, a tool that is off, a rule its class's
  `gate` holds (#2603), and a mutation baseline read over the whole code
  (#2656): no release lowers them;
- a rule taken out of depcruise's config, which leaves the baseline in the same
  change ([depcruise](static-analysis/depcruise.md));
- a rule no longer held at all, which is [a raise](#a-raise-needs-the-ceos-approval-1704).

**By hand, outside a train** (a hotfix on `main`, or a whole-code mutation
baseline), the command takes the run the counts came from:

```bash
node rational-trains/ci/static/ratchet.mjs --update eslint --run <the cloud run's folder>
```

- **`--run <folder>`** copies that run's results from the reports bucket
  (`gcloud storage`), so the baseline is lowered to exactly the numbers the
  cloud counted. `--report <dir>` reads results from a folder instead, for a
  tool run locally (below).
- **`--update` only lowers.** It rewrites the tool's own file: a count that
  went down is written, but in a car's checkout, whose base is a train branch:
  there a held rule's slack is left to the release and named (#2341), so a raise
  the CEO approved writes that raise alone. A rule that reached 0 leaves the file, and the mode,
  the note and the `reportOnly` reasons stay as they are. A count **above** its
  baseline is refused and named, and the command exits 1.
- **`--raise --approved <link>`** writes a higher count too. It is for a
  tool's first baseline and for an increase the CEO approved, and the PR that
  uses it says why. Without `--approved`, or with a link that is not a
  comment's, it exits 1 and writes nothing (below).
- With no tool named, every tool that ran is updated.
- A count in the file can also be changed by hand. The next run checks it, and
  a count raised by hand is held like one raised with `--raise`.
- **Lowering never needs an approval**, `--update`'s or the release's own
  (`train-release.mjs`): a count that went down, or did not move, is no raise.

### A raise needs the CEO's approval (#1704)

`--raise` was a flag anyone could pass. In #1540 it raised three counts at
once on the claim that a reformat changed no code (jscpd 694 → 855,
`sonarjs/no-identical-functions` 6 → 12, `max-lines` 6 → 8), and the claim
was measured only afterwards (AAR #1697 §3.6). The CEO's decision (§5 A5): a
raise only with the CEO's approval, recorded in the commit, checked by the
ratchet.

1. **The approval is a link** to the CEO's approving comment on an issue, a PR
   or a Discussion of this repository
   (`https://github.com/<owner>/<repo>/issues/<n>#issuecomment-<id>`, or
   `#discussion_r<id>`, `#pullrequestreview-<id>`, `#discussioncomment-<id>`).
2. **The command asks for it:**
   `node rational-trains/ci/static/ratchet.mjs --update <tool> --raise --approved <link> --run <folder>`
   writes the baseline and prints the trailer the commit must carry:

   ```text
   Ratchet-Raise-Approved: <link>
   ```

   It goes in the message's last paragraph, beside `Co-Authored-By:`, where
   git reads trailers (`git log --format='%(trailers)'` shows it).

3. **The context carries the raises.** `rational-trains/ci/cloud-test.sh`
   works out, with git, beside the changed files: for every baseline file the
   branch changed (in either folder, `.rational/baseline/` or
   `rational-trains/ci/static/system-baseline/`), each rule whose count is
   above its count at the merge base (`git show <merge base>:<file>`; a tool
   whose file moved between folders is compared where it was), and whether a
   commit of `<merge base>..HEAD` carrying the trailer, with a link of that
   shape, **raised that rule itself**, to at least its count now. An approval
   is its own commit's raise: it does not cover another rule a later commit
   raised, nor a raise above the count it wrote, nor (when it unheld a rule)
   a count the rule is held at again later, and a trailer on a commit that
   only lowers approves nothing. An uncommitted raise has no commit, so
   no approval.
   **An approval counts only from a count already approved** (#1803): the
   commits are read oldest first, and a trailered commit whose parent held
   the rule above the merge base's count, or above what an earlier approval
   wrote, approves nothing. So an untrailered raise (`1 → 2`) with a trailered
   one on top (`2 → 3`) fails as `1 → 3`, while two approved raises in a row
   hold, and a count lowered back to an approved one holds again.
4. **The ratchet holds it, in every cloud run** (a car's, the queue's merge
   run, a release's): a raise with no approval fails the run, naming the
   file, the rule, both counts and the trailer to add. The tool's row reads as
   a baseline the gate does not accept, the same red as one it cannot read.
5. **A rule no longer held is a raise too:** a held rule moved under
   `reportOnly` (`lines 10 → not held`), and a tool's mode moved out of
   `enforce` (one row, `the mode, enforce → report`, which covers a tool with
   no named rule, such as gitleaks). The check compares what each baseline
   *allows*, a count or nothing held at all.
   **So is a deleted baseline file** (#1803): a tool's file the merge base had
   in an enforced mode, which no folder of the run has now, unholds every rule
   it held (`complexity 1 → not held (deleted)`, or `every rule (the file
   deleted)` for a file that names none). Its tool is listed nowhere, so the
   row is the raise's own, and it needs the trailer on the commit that deleted
   it, like a move to `off`. A file moved to another folder the run reads is
   not deleted: it is compared where it was.
   **A moved product folder is read where the merge base had it** (#1803): the
   folders a tool's old file is looked for in are the run's own and the one
   the merge base's `rational-trains.product.conf` names in
   `RT_STATIC_BASELINES` (none named: the old place,
   `rational-trains/ci/static/baseline/`; `none` names no folder, #1811). A file moved with the folder is
   compared with its old copy, so a raise made in the same change is held,
   never read as a new tool's first counts.
   **So is a mutation baseline's other sample** (#2656): `affected` to `full`
   or back, in a baseline that is enforced, un-holds every run of the sample it
   was read over, so it needs the trailer on its commit though no count moved
   (`(the sample) affected → full`). So does a first sample where the merge
   base's file has no reading, whose counts held every run (`any → full`);
   where no record is named the check cannot tell such a file from another
   tool's, and says so of `affected` alone. `--update <tool> --raise
   --approved <link>` prints the trailer for it, with or without a rule's rise.
6. **So is a class's bar in the record** (#2603, `RT_ANALYSIS_CLASSES`): a
   policy that does less (`ratchet` or `gate`, then `recommend`, `report`,
   `off`), `required` dropped, a class newly `inapplicable`, or a figure
   permitted more than before. A `ratchet` and a `gate` are compared by what
   they permit, never by their names: a baseline at 0 to a gate at 10 is a
   raise, a baseline at 12 to the same gate is not, and a floor loosens
   downwards. The run fails naming the record's file, the class and both
   entries (`mutation: gate at 0 → gate at 3 (mutmut · survived 0 → 3)`) until
   the commit that did it carries the trailer. The record is read as the
   product file of each side names it, so pointing `RT_ANALYSIS_CLASSES`
   elsewhere is judged too, and each baseline above is read under the record:
   a count a `ratchet` holds is a raise in a file whose mode is `report`.
   A figure a `ratchet` is asked to hold and its baseline does not name is a
   rule at 0 or a metric nothing holds, which the run's result settles.
   A tightening needs no approval. Which figures a tool declares for a class
   is the declaration's, read as the merge base has it, and is not judged here.
7. **What is never judged:** a lowered or unchanged count; what tightens (a
   rule the merge base held under `reportOnly`, or a tool not in `enforce`
   there, that is now held; a new tool's file, which holds what nothing held);
   and a run whose context could not be worked out (no merge base), which says
   so and fails nothing, as for the changed files.

`--raise` still asks for the link for a tool's first baseline, so one written
with the command carries it. The check is the link's shape, not its author:
who wrote the comment is the reviewer's to read, in the diff and the trailer.

**#1540's three raises are paid back** (train B, #1740): jscpd's
`duplicated-lines` 844 → 605 (#1710–#1713, #1721) and then no longer held,
`duplicated-tokens` held at 3,673 instead (#1715); `sonarjs/no-identical-functions`
12 → 0 (#1720); `max-lines` 8 → 0 (#1716–#1719), an error for the tests too
since #1719. The raises that train needed, #1711 (`duplicated-tokens` named
under `reportOnly`, product), #1714 (the same in `rt-jscpd`'s system baseline)
and #1715 (tokens into `rules`, lines under `reportOnly`), each carry
`Ratchet-Raise-Approved:` and the link to a comment of the first product's Discussion 1697,
the CEO's decisions of 2026-10-25 (plan B, B1). The same train took knip's
`unused-exports` 93 → 0 (#1721, #1722) and OSV's `high` 4 → 0 (#1723, #1724).

## A release leaves no slack (#1381)

The ratchet compares a run with its baseline, never with the last
measurement. So between two lowerings, the slack between the baseline and the
real count was free to spend, and the ratchet stayed green while it went: after
Ambulance #3 the jscpd baseline was 1,080 duplicated lines; One Dialog (#1250)
brought the count to 1,004 and nobody lowered it; Shared Ground (#1251) went
back up to 1,027 and passed; only then did #1243 lower it to 1,027. Those 23
lines are what the ratchet exists to stop (the owner, 2026-10-21: "the ratchet must
work steadily on every train").

**The invariant: a release into `main`, a train's `0.5.x.0` or a cart's
`0.5.x.y`, leaves no lowerable rule.** Every baseline equals the count at the
released tree, so the next train starts with zero slack. Two pieces hold it:

1. **The release lowers.** `train-release.mjs` finds the cloud run of
   **exactly the commit it releases** in the reports bucket (`findRun`: the
   run folder's name carries the commit; a `-dirty` run is not that commit's,
   and a run of any branch at that commit is), copies its `static/` results
   and lowers every **enforced** baseline to them (`lowerBaselines`, the same
   rewrite as `--update`, lowering only). The rewritten files go into the
   release commit, beside `VERSION` and the changelog, and the release PR's
   body lists each rule, `tool · rule: before → after`, or "Nothing to
   lower." `--dry-run` prints the same and writes nothing.
   - **No run of that commit refuses the release**, dry run included. An older
     run's counts are never taken. Run `rational-trains/ci/cloud-test.sh`
     from the branch's worktree, clean, at its head: the close-out's run is
     the expected one. It refuses too while `origin/main` is not merged into
     the branch, since the queue tests the release merged with `main` and a
     hotfix the branch lacks would move the counts after the lowering.
   - **A tool that did not run** in that run is a `!!` line, and its baseline
     is left as it is. Not lowering is safe; lowering from a missing result
     is not.
   - **It never raises.** A count above its baseline is a `!!` line and stays
     where it is; the release PR's cloud run fails on it, as any run would.
   - **An enforced tool it passed over is named with its reason** (#2656), in
     the log and in the release PR: a mutation tool whose run was over another
     sample than its baseline's, or an incomplete one, and a tool not
     applicable there.
   - A tool in `report` is not lowered: it holds nothing.
   - **A product holding the system as a copy lowers its own baselines
     alone** (#93): with `rational-trains.copy` at its root and the system a
     folder of it, `system-baseline/` is the copy's, a file `copy-integrity`
     holds to its record, and only the system's own repository's release
     lowers it. Since #404 no folder inside the copy is one of the stage's
     there at all ([above](#a-product-never-measures-the-systems-copy-404)):
     not `system-baseline/`, and not the fallback `ci/static/baseline/` an
     unset `RT_STATIC_BASELINES` once read (#98). A folder inside the copy
     named by hand (`ratchet.mjs --baseline`) is still kept: the release
     lowers nothing there, says so in a `==` line, and counts no slack there
     (#102). A product's own folder outside the copy is lowered as before.
2. **The gate holds it.** The release queue runs the cloud tests of a PR into
   `main` as a **release run** (`cloud-test.sh --release`, which marks the
   uploaded `static-context.json`; a mark that cannot be written stops the
   run). There a rule below its baseline **fails** the run:

   ```
   == static analysis: FAILED: 1 rule below the baseline at a release, 8 ran
   !! jscpd · duplicated-lines: 1004 findings, and the baseline still allows 1080: a release into main leaves no slack
         lower it: node rational-trains/ci/static/ratchet.mjs --update jscpd --run <this run> (train-release.mjs does it at the release)
   ```

   **But a mutation baseline of the whole code fails no release by its slack**
   (#2656): the run step 1 lowers from is a car's, over the changed files, so
   the release's own is the first that can tell. Its line says so, with the
   command that lowers it from that run.

   So a release that skipped step 1, or a baseline edited by hand, cannot
   land with slack. An enforced tool that did not run fails it too (#1700,
   below). **Car runs into a train branch pass with slack**: a car pays
   debt down without lowering anything itself (#2341), and the release collects
   it.

   **The mark reaches only the run's own report** (#1392). The context lands
   at the build tree's root, and the CI lane's own tests run in that same
   tree: when `report.mjs` and the ratchet read it from the root by default,
   a release run's mark reached every fixture that called `summarise` without
   saying what it wanted, and a fixture that expects a pass with slack failed,
   so every release into `main` would have failed its own CI lane. Now the
   context is read **only from the file `STATIC_CONTEXT` names**
   (`ratchet.mjs`'s `runContext`), and `run-tests.sh` sets that variable on
   the ratchet's and the report's own command lines, never exported. A caller
   that names nothing, a fixture or a spawned `report.mjs`, gets no changed
   files and no release, wherever it runs. The same holds for the changed
   files, which reached the fixtures' place labels the same way on every
   cloud run. `release-mark-1392.test.mjs` plants a marked context at the root
   of a scratch copy of the system, never the checkout's own (#2425), and
   holds both sides.

**Raising stays manual and loud:** `--update <tool> --raise --approved <link>
--run <folder>`, by hand, with the reason in the baseline's `note` (knip's
64 → 97, #1230) and the CEO's approval in the commit
([#1704](#a-raise-needs-the-ceos-approval-1704)). Neither the release nor the
gate ever raises.

A count that moves on its own between the close-out's run and the queue's
(OSV's database learning that an advisory was withdrawn) fails the release
run with the command; lower it on the branch with that run's folder and queue
the release again.

## A release needs every enforced tool's result (#1700)

A tool that did not run fails nothing in a car's run, on purpose (rule 4): a
crashed tool must not stop every car. But nothing held its rules either, and
that reached `main`: Semgrep timed out in run after run from 2026-10-20 to
10-22, merge-gate runs among them, and two train heads (`train/0.5.25`, PR #1387, and
`train/0.5.26`) were released with no Semgrep result at all (the W43 After
Action Review, #1697 §3.3). #1418 fixed the timeouts; the rule that let them
through is this section's.

- **In a release run** (the queue's `--release` run of a PR into `main`), a
  tool in `enforce` that did not run **fails the run**, but for one the train
  itself adds ([below](#so-does-a-merge-into-a-train-branch-2341), #2742). Its
  line names the tool and why, then the rule:

  ```
  == static analysis: FAILED: 1 did not run (1 enforced, which fails a release), 8 ran
  !! semgrep did not run (600.0 s): timed out after 600 s, and a release into main does not open without every enforced tool's result
  ```

  The wrapper's lines say `STATIC semgrep did not run (which fails the run)`,
  the report page's tile `1 enforced did not run at a release`.
- **Everything else is as before.** A car's own run still passes a tool that
  did not run; the queue is what asks for its result (#2341, below). A tool in
  `report` or `off` holds nothing, a release's included. A tool that is **not
  applicable** (#1694: the product does not install it; #1753: a file it
  cannot run without is not there) is a result, never a refusal.
- **The queue tries once more.** A tool that did not run is often a flake (a
  database out of reach, a slow machine), and a release is the one run that
  now stops on it. So when a release run fails, the queue reads that run's
  summary from the wrapper's cache (`~/.cache/rt-cloud-test/<branch>.json`,
  which `cloud-test.sh` writes; only a summary of this run counts, never one
  an earlier run left), and when its **only** failure is an enforced tool that
  did not run (`onlyStaticFailed` in `summary.json`, and every failed tool
  `did not run`), it says so and runs the cloud tests once more. A second such
  failure stops the release, naming each tool and why. Any other failure
  stops it at once, as before (`runCloudTests` in `train/queue-static.mjs`).

### So does a merge into a train branch (#2341)

#1645's car run passed with semgrep and `rt-tsc` out of time, the queue reused
it (#1780), and no run ever counted semgrep on that tree before it merged: the
next cars were held for its findings. So, into a train branch:

- **A car's run is reused only when its own record shows every enforced tool's
  result**, compared with the branch it merges into (the record's
  `staticAnalysis.base`). A tool that `did not run`, a run whose record is not
  on this machine or carries no static results (its report did not reach the
  store, #2742), or one made before the PR and compared with `main`, which
  judged no lowering, makes the queue run the tests, and it says why. The code
  host's own run ([product seams](product-seams.md)) never carries them, and is
  reused.
- **The queue's own run needs them too.** One that passed without an enforced
  tool's result, or that failed for that alone under `RT_STATIC_MISSING=fail`,
  is run once more. A second such run holds the car, merging nothing:
  `the queue's run into train/0.8.10 has no result of semgrep (timed out after
  600 s) twice`. A run whose summary could not be read has no tool's result,
  and is held the same way.
- **What never holds a car:** a tool only not installed, which a second run
  would not install, one not applicable, one in `report` or `off`, and one the
  car itself adds (below). A run
  that left no record of its own says so in the queue's log and merges as
  before.

**A tool the car itself adds** (#2742) has no declaration at the merge base,
where a run reads them, so no run before the merge has a result of it. The
stage marks it `newTool` beside its "did not run", the queue leaves it out of
the results it asks for and logs its name, and a release run into `main` does
not fail on it, since the declaration reaches `main` by that release alone. It
runs in the first run whose merge base has it. The mark is set only where the
merge base's copy was read whole and has no declaration of it, the branch's
tree has one that holds the contract, and the branch removed no file of the
tool's elsewhere (a move is no new tool). A copy that is missing, changed or
unreadable still holds the car.

The car's own run keeps its verdict, and the limits are #2220's.

## A tool not installed on the machine (#745)

Without the runner image a run takes the host's tools (#690, decision 1 of
2026-11-08), and a tool whose baseline turns it on and whose command is not
there was silent: its `exec` threw, it read "did not run", and a car's run
failed nothing. A local install could run for weeks with a tool its baseline
turned on and never measured.

- **The stage looks before it starts a tool.** Once `notApplicable()` has
  passed it, `notInstalled()` reads its `FROM_PATH` and `FROM_DIRS`; what is
  missing makes it **did not run** with the reason
  `not installed on this machine: <what is missing>`, its result carrying
  `notInstalled`. Its row in the journal stays `did not run`.
- **`RT_STATIC_MISSING`** (`warn` by default; a project or system level,
  carried into the build by the launcher as `RUN_STATIC_MISSING`, to the
  ratchet and the report alone, never to a lane, #2220) decides what that does
  to a tool in `report` or `enforce`, and to a tool in `enforce` that ran out
  of time, crashed or left no result (#2220), which `warn` names on the run's
  first line (`3 did not run (enforced: eslint, rt-tsc)`) and `fail` fails like
  a tool not installed. An installation that set `fail` before #2220 now fails
  a car's run on such a timeout too. `warn`: the log, the wrapper's lines and the report say it as a
  warning, naming the tool and what is missing
  (`STATIC semgrep not installed on this machine: semgrep (a warning; RT_STATIC_MISSING=fail fails the run)`),
  and the report's tile counts it. `fail`: the run FAILS, the reason ending
  `and RT_STATIC_MISSING=fail fails the run`. A tool that is `off` is never
  looked at, and says nothing.
- **A release still holds** a tool its baseline enforces, under either value,
  as any tool that did not run ([above](#a-release-needs-every-enforced-tools-result-1700)).
  The queue does not run it again: a second run installs nothing.
- **The check before the upload skips it**, whatever the setting
  ([below](#the-check-before-the-upload-1779)): the run that goes up judges it.
- **The deployment check names them before a run does** (#747): in local
  mode its item *this machine's analysers* reads each adapter's `notInstalled()`
  (semgrep and its rules, gitleaks, osv-scanner, crapper, mutator), ✅ when
  nothing is missing, ⚠️ on one line naming what is missing and
  `train/analysers.mjs`, which prints the one command per missing tool
  that installs it on this OS at the image's pin (#1105: the commands
  themselves were a wall of text in the check). The pins come from
  `ci/test-runner.Dockerfile`'s `ARG` lines through `lib/image-tools.mjs`,
  never typed twice; it installs nothing. It follows the test executor
  (#2221), whatever the journal: with `docker` or `podman` and
  `RT_TEST_EXECUTOR=local` it names `RT_TEST_EXECUTOR=image`; with `image` and
  an engine it reads ✅ in the runner image. Where the executor is Cloud Build
  it is not this deployment's (➖). For a JavaScript app (#2304) `analysers.mjs` also prints
  the collectors the app itself installs: one line adding each package an
  adapter's `FROM_APP` names that the app lacks, at the version the system's
  own `package.json` runs it at, so they are known to work together, by the
  lockfile the app keeps or else its workspace's at the root (npm's by
  `--workspace <app>`, so the root's lockfile moves with it), and the
  config each needs that the app has none of (`eslint.config.*`,
  `knip.config.mjs`, `.dependency-cruiser.cjs`, `.jscpd.json`), for the
  break-in car to commit before its survey.

## The adapter: what a tool's car writes

`rational-trains/ci/static/<tool>.mjs` exports one function. **Adapters stay
JavaScript** (#306): they are the facades the stage and the survey find by
their `.mjs` name (`run.mjs`, `survey.mjs`), whatever the code behind them is
written in. `ci/static/declare.mjs <tool>` reads an adapter's exports as the
static seam's declaration (#455,
[the module profile](product-seams.md#the-module-profile-todays-static-adapters-455)).

```js
export async function run(ctx) {
  const { code, stdout } = await ctx.exec('pnpm', ['exec', 'eslint', 'src', '--ext', '.js,.jsx', '-f', 'json'], { cwd: 'apps/web' });
  if (code !== 0 && code !== 1) throw new Error(`eslint exited ${code}`);
  const findings = JSON.parse(stdout).flatMap((file) =>
    file.messages.map((m) => ({ rule: m.ruleId, severity: m.severity === 2 ? 'error' : 'warning', file: ctx.rel(file.filePath), line: m.line }))
  );
  return { version: ctx.npmVersion('eslint'), findings };
}
```

- **`ctx.root`** is the repository under test, and **`ctx.tmp`** a folder of
  the tool's own, removed afterwards.
- **`ctx.lcov`** is this run's LCOV files, absolute, for a tool that exports
  `AFTER_TESTS` ([below](#a-tool-that-waits-for-the-tests-741)); empty in the
  first pass.
- **`ctx.reportDir`** is the run's report folder, where the stage writes its
  results, null for a tool run outside the stage: `deps` reads there the
  Dependabot half `run-tests.sh` read before the tests (#1420).
- **`ctx.exec(cmd, args, { cwd, env, input })`** runs a command with no shell
  and resolves to `{ code, signal, stdout, stderr }`. **It does not throw on a
  non-zero exit:** most of these tools exit 1 when they find something, so the
  adapter decides what an exit code means. It throws when the command cannot
  be started. `cwd` is relative to the root.
- **`ctx.npmVersion(pkg)`** is the installed version of an npm tool of
  `<app>`; **`ctx.appBin(name)`** is the absolute path of a command it
  installs (`node_modules/.bin`), for an adapter that runs it outside the
  app's folder (the `rt-` tools); **`ctx.rel(file)`** makes a path relative to
  the root.
- **It returns** `{ version, findings, metrics }`.
  - A finding is `{ rule, severity, file, line, count }`. Only `rule` is
    required. `count` is 1 unless the rule counts something else: jscpd's
    `duplicated-lines` is one finding per clone with `count` set to the clone's
    lines. `file` is relative to the root.
  - A finding may also carry **`drift: true`** (#1781): one the branch did not
    cause, as osv marks a new advisory on a package it did not change, with
    **`note`** naming it as `<package>@<version> <advisory id>`.
  - A finding may carry a **`description`** (#751): what was found at its
    place, in a few words the adapter composes (`+ -> -` for a surviving
    mutant at `lib/maintainability.ts:31`), never a tool's message. The stage
    folds its whitespace to one line, cuts it at `DESCRIPTION_MAX` (200)
    characters ending in ` [cut]`, and keeps at most `MAX_DESCRIPTIONS` (200)
    per tool, counting the rest as the rule's `descriptionsCut`. A result
    holds them per rule as `descriptions: [{ place, text }]`, apart from
    drift's `notes`. The report page shows them beside their place, under a
    rule above its baseline and in the tool's rule table, in `report` mode as
    in `enforce`; a rule nobody holds lists there its other places too, the
    first 20 (#2649). A declared tool's `descriptions` reach the page the same
    way, each at the place it names; a SARIF result's own message is no such
    description, and stays in the raw file alone (#2656). `static-verdict.json`, and
    so the journal's `static_findings`, keeps counts and metrics only: no
    description goes into a row.
  - `reason` beside the findings (#1756) says what part of the tool's work was
    not counted, and why.
  - `metrics` is for a figure that is not a count, such as jscpd's duplication
    percentage. It is shown and recorded, and never held.
  - **No message and no source text.** A result is uploaded and kept for 30
    days, and a secret scanner's message can hold the secret it found.
- **An adapter that cannot read its tool's output throws.** It never returns an
  empty list for a run it could not read: that would read as "no findings", and
  somebody would lower the baseline to it. The stage turns a throw into "did
  not run", with the error's message as the reason.
  - **That reason is kept too** (the report, `summary.json`, the store), so an
    error's message says what went wrong in the adapter's own words and does
    not carry the tool's output along.
- **Importing the adapter does nothing.** All its work is inside `run()`: the
  tests import every adapter to check that it is one.
- **A module there that exports no `run()` is a helper, never a tool**
  (#743): `edn.mjs`, the EDN reader crapper's adapter and mutator's share, and
  `on-path.mjs` (#745). `static.test.mjs` tells the two apart by their
  exports: a helper declares none of an adapter's exports (`FROM_PATH`,
  `AFTER_TESTS` and the rest below), and no baseline names it; one that
  declares them with no `run()` is a broken adapter, and fails the test.

### Whether a tool applies (#1694, #1753)

A tool that cannot apply to the repository is a fact about the repository, not
a failure of the run. Before it starts, `notApplicable()` in `run.mjs` reads
three optional exports of its adapter, files only, never running the tool:

- **`FROM_APP`**, the npm packages it takes from the app's `node_modules`
  (#1694). One the app's `package.json` neither declares nor installs makes
  it **not applicable**: `the app (<app>) does not install knip`.
- **`FROM_ROOT`**, the files it cannot run without, relative to the root
  (#1753). A list inside the list is met by any one of its files. One the
  repository lacks makes it **not applicable**:
  `the repository has no pnpm-lock.yaml or package-lock.json`.
- **`FROM_SOURCES`** (#2649), a function of the root for a tool that reads
  source files, which no fixed list names: null where the repository has one
  to read, else what it lacks and which of the files the branch removed were
  one. crapper's and mutator's: a `package.json` at the root or in the app, or
  a JavaScript or TypeScript source in their measured scope. JavaScript with
  no manifest keeps its reading and its enforced check; a repository with
  neither is **not applicable**, and `coverage`, `complexity` and `mutation`
  read `unmapped` there. The seam's declaration does not carry it.

| tool | `FROM_APP` | `FROM_ROOT` |
|---|---|---|
| eslint | `eslint`, `eslint-plugin-sonarjs` | |
| jscpd | `jscpd` | the app's `.jscpd.json` |
| knip | `knip` | the app's `knip.config.mjs` |
| depcruise | `dependency-cruiser`, `typescript` | the app's `.dependency-cruiser.cjs` |
| semgrep | | `.semgrep.yml` |
| osv | | one of the declared product adapter's lockfiles; with none declared, the JS adapter's: `pnpm-lock.yaml`, `package-lock.json`, `npm-shrinkwrap.json` or `yarn.lock` (#1935) |
| gitleaks | | `.gitleaks.toml` |
| rt-jscpd, rt-max-lines | `jscpd`, `eslint`, after `SYSTEM_ONLY` | |
| rt-tsc | none: `SYSTEM_ONLY` | |

- **`SYSTEM_ONLY`** (#285), `true` for a tool over the system's own code that
  runs only in the system's own repository: wherever the system is not the
  root (`SYSTEM_DIR` is not `.`, a recorded copy or a zip install alike) it is
  **not applicable**, `the system's own code is measured in its own repository`,
  before `FROM_APP` is read. All three `rt-` tools since #404 (rt-tsc alone
  before it). rt-tsc has no `FROM_APP`, so a missing compiler in this
  repository reads **did not run**. In a recorded copy the three are not even
  listed: `system-baseline/` is not one of the stage's folders there
  ([below](#a-product-never-measures-the-systems-copy-404)).
- **`FROM_PATH`** (#1757), the commands an adapter runs from the `PATH`
  (`osv-scanner`, `gitleaks`, `semgrep`, `crapper`, `mutator`), and
  **`FROM_DIRS`** (#745), a function of the environment returning the folders
  on the machine it cannot run without (semgrep's rules,
  `RT_SEMGREP_RULES` or `/opt/semgrep-rules`). The stage reads both after
  `notApplicable()`, through `notInstalled()` in `run.mjs` and the one `onPath`
  of `on-path.mjs`, which [the survey](#the-first-pass-survey-1757) reads
  too: [a tool not installed on the machine](#a-tool-not-installed-on-the-machine-745).
- **A file the branch removed is not a repository without it.** The run's
  context (`rational-trains/ci/static-context.json`) carries `removed`, the
  files deleted against the merge base, a rename's old name included; a
  `FROM_ROOT` file among them, or the last manifest and measured source of
  `FROM_SOURCES`, makes the tool **did not run**
  (`this branch removed .gitleaks.toml, which gitleaks cannot run without`),
  which a release fails on (#1700). So no branch switches a gate off by
  deleting its config. With no context (a local run by hand), an absent file
  reads not applicable.
- **Only what the tool has nothing to run without.** A file whose absence the
  tool should report stays out: osv's `osv-scanner.toml` is not in it, so an
  npm product with a lockfile and no suppressions file reads **did not run**,
  naming the file, rather than going quiet. A tool wrongly read as not
  applicable is a gate that silently stops gating.
- **osv reads either manager's lockfile** (#1753): `managerOf()` in
  `rational-trains/ci/runner-tag.mjs` names it, and a root with both stops the
  tool, as it stops the runner's image.
- **The first product's tree reads every tool as applying**, and the blank product
  (`rational-trains/ci/test/fixtures/blank-product/`, #1926) every tool as not
  applicable, its release passing: `collectors-apply-1753.test.mjs`.
- The status is written as the tool's row with its reason, `count` NULL; the
  ratchet reads it as no figure, never 0 and never a failure, a release's
  included, and the scorecard's tools that did not run do not count it.
- It has 120 seconds. At the limit its whole process group is killed, so
  nothing it started is left running beside Vitest. Once it has returned, its
  process ends, whatever it left open. The 120 seconds are the setting
  `RT_STATIC_LIMIT_MS` (#1442), whose default is in
  `rational-trains/settings.defaults.conf`, at most 300 seconds.

### What an adapter says of itself (#1756)

Three more optional exports, each a reason, read by `declaredBy()` in `run.mjs`:

- **`REPORT_ONLY`**: the tool is telemetry, never a gate. Under a baseline in
  `enforce` the stage does not run it, and the ratchet fails that baseline
  ([The verdict](#the-verdict)). Today: [deps](static-analysis/deps.md).
- **`NOT_LOCAL`**: [the check before the upload](#the-check-before-the-upload-1779)
  skips it and names this reason, once the tool applies: with nothing to read
  it is not applicable there too (#2649). Today: deps (the network, and
  nothing held).
- **`AFTER_TESTS`**: the tool reads the run's coverage, so it runs in the pass
  after the tests, never beside them
  ([A tool that waits for the tests](#a-tool-that-waits-for-the-tests-741)).
  [crapper](static-analysis/crapper.md) is the first (#743),
  [mutator](static-analysis/mutator.md) the second (#744).

And one that is a list: **`CLASSES`** (#2589), the
[analysis classes](#analysis-by-class-2589) it serves, each `{ class, metric,
unit, direction }`. Every shipped adapter has it (`static-declare.test.mjs`),
and it is what the report and the Factory Center say of the tool; one without
it runs as ever and serves no class. Its version is the app's lockfile's or the
runner image's, so it gives no `pin`.

And `run()` may return a `reason` beside its findings: the part of its work it
did not count, and why. The tool stays `ok`; the log line, the report and the
tool's journal row carry the reason (deps: a half with no token or no
registry).

`run()` may instead return **`{ notApplicable: <reason> }`** (#744): what the
tool measures is not on this run, which only running it could tell (mutator:
no source file changed since the base). The tool reads **not applicable**
with that reason, as a tool `notApplicable()` turned away does, never `ok`
with no findings. Where nothing was due on this run (no source file changed) it
adds **`notDue: true`** (#2589), and its [classes](#analysis-by-class-2589) read
`mapped`; without it a tool that waits for the tests could not look (the changed
lines are not known), and they read `failed to run`.

### A tool that waits for the tests (#741)

A tool that reads the run's coverage (crapper, mutator) cannot run beside
Vitest: the coverage does not exist yet. Its adapter exports
**`AFTER_TESTS`**, its reason, read by `declaredBy()` like `REPORT_ONLY`:

- **The first pass leaves it out**, and writes no result for it. **The pass
  after the tests** (`--after-tests`) runs it, and only such tools, with a
  budget no larger than the first pass's. Its result goes into the same
  `<report>/static/`, which the ratchet and `report.mjs` read as any tool's;
  a pass that never ran leaves no result, which reads **did not run**.
- **`ctx.lcov`** is the absolute paths of this run's LCOV files (the coverage
  is written in the source folder, while `ctx.root` is the workspace the tools
  run in): the app's `coverage/lcov.info` and one
  `coverage/system-<lane>.lcov` per system lane, an empty one left out. With
  none, the tool reads **not applicable: no coverage on this run**, as on
  every run that is not a coverage build. In the first pass `ctx.lcov` is
  empty.
- **A coverage build writes the LCOV** (`VITEST_COVERAGE=1`): Vitest's
  `lcovonly` reporter beside json-summary, json and html (`lcovonly`, not
  `lcov`, which would add a second HTML tree to the uploaded report), and the
  system lanes from every process's raw V8 coverage (`NODE_V8_COVERAGE`,
  made one LCOV per lane by `ci/v8-lcov.mjs`, whatever order the processes
  ended in: [crapper's page](static-analysis/crapper.md#the-lanes-lcov-is-built-from-the-raw-coverage-981)), each
  file moved into `coverage/` once Vitest, which empties that folder as it
  starts, has ended. A run without coverage writes none and costs nothing
  more.
- **The survey keeps the same order** ([below](#the-first-pass-survey-1757)):
  the first pass, the coverage, then the `AFTER_TESTS` collectors over that
  LCOV, on this machine and in the cloud alike.
- **The system's own nightly** runs the same build at the system's root:
  `ci/coverage-daily.sh` names the scripts where the system lives
  (`rational-trains/ci/` in a product, `ci/` at the root), and
  `ci/coverage-daily.sh schedule-coverage` creates or updates the coverage
  job alone, never the train branch's.

`static-after-tests.test.mjs` holds it on a fixture adapter
(`fixtures/static/after-tests/`): left out of the first pass, run after with
`ctx.lcov`, not applicable with none, and a first-pass finding above an
enforced baseline that still fails the run after both passes.

### A tool's own time limit (#1418)

An adapter may export `LIMIT_MS`, its own limit in milliseconds, when 120
seconds are not enough for it. `run.mjs` reads it before it starts the tool.

- **Per tool, never one raised for all.** A tool that genuinely hangs keeps its
  120 seconds; a global limit would hand the same slack to it.
- **Argued on the tool's page, from its measured times**: at least 1.5 times
  the worst usual one (the repository's rule for a budget), or the cap where
  that is above it.
- **Four tools have one.** Every other tool has the 120 seconds of
  `RT_STATIC_LIMIT_MS`, or what a deployment sets there; the setting never
  changes these four:

| tool | its limit | set from |
|---|---|---|
| [eslint](static-analysis/eslint.md#time) | 240 s | 61 to 80 s in the cloud when measured; 193.2 s on 8 cores (#2709) |
| [mutator](static-analysis/mutator.md#the-time-limit) | 300 s | its own, below the cap: it uses the time it is given (#2810) |
| [rt-tsc](static-analysis/rt-tsc.md#time) | 240 s | 69 to 110 s usually, over 120 s on a slow machine (#2709) |
| [semgrep](static-analysis/semgrep.md#time) | 600 s | the cap: 174 to 276 s usually, about 340 to 540 s on a slow machine (#2810) |

- **At most `MAX_LIMIT_MS`, 600 seconds** (300 until #2810; `RT_STATIC_LIMIT_MS`
  keeps its own most, 300). The stage's own `timeout` in
  `run-tests.sh` (630 s) is above it, so a tool at its limit is killed by its
  own timer and its "did not run" is written before the stage is stopped.
  `static.test.mjs` holds both.
- **One the stage cannot use** (not a whole number, 0 or less, above the most)
  makes the tool **did not run**, with the reason. It is never quietly
  replaced by another number.
- **What it costs a run:** nothing while the tool ends before Vitest, which the
  run waits for anyway. A longer limit is time only for a tool that hangs.

### Limits that follow the machine (#2220)

The 120 seconds, an adapter's own `LIMIT_MS`, `MAX_LIMIT_MS` and the stage's
630 seconds were set on 32 cores (`RT_TEST_MACHINE`'s `E2_HIGHCPU_32`). A
machine of fewer stretches them all by the same factor, its cores against 32
(`os.availableParallelism()`, `REFERENCE_CORES` in `run.mjs`), at least 1 and at
most `MAX_SCALE`, 4. The stage has at most `MAX_STAGE_MS`, 1320 seconds, on any
machine, so the first pass stays inside the shortest build's 1800 seconds, and
a tool at most the stage's seconds less 30, so its own timer stops it first (#2810): an
`E2_HIGHCPU_8` car run gives a tool 480 seconds, rt-tsc and eslint 960, the mutator 1200, semgrep 1290, the stage 1320.
The pass after the tests takes the first pass's seconds at most, and only
what is left of the build's 3000 seconds (of 1800 in the nightly train's build,
which ends there, and the daily coverage's, which has steps of its own before
the tests, #2628) less 240 for the report and its upload, so a run
never loses its report; a tool it stops reads as did not run.

- **Computed on the worker**, by `stageLimits()` in `run.mjs`, at the start of
  each pass, a survey's included (its first log line says the factor), and handed to the stage
  alone: `run-tests.sh` works the stage's seconds out of the machine's cores by
  the same figure (never by running `run.mjs`, which a test may stand in for), each tool its limit from the stage's argument, the
  mutator's own budget from `ctx.limitMs`. No limit goes through the
  environment, and the tests the mutator runs see neither setting.
- **`RT_STATIC_LIMIT_MS` set at any level above the system's** is the tool
  limit as written, even at the default's value; the adapters' own limits and
  the stage still scale. The launcher hands it on as `RUN_STATIC_LIMIT_MS`
  (empty where only the system's default sets it), and `run-tests.sh` sets it
  on the static stage's command lines alone.

## What a tool's car touches

Only files that carry its tool's name:

- `rational-trains/ci/static/<tool>.mjs`, the adapter, replacing the stub;
- `.rational/baseline/<tool>.json` (or `rational-trains/ci/static/system-baseline/`
  for a tool over the system's own code), the mode and the first baseline;
- the tool's own config file (`<app>/knip.config.mjs`, `.semgrep.yml`, and so on);
- `docs/designs/static-analysis/<tool>.md`, its page.

And nothing else: not `package.json`, not the lockfile, not the runner image,
not `rational-trains/ci/run-tests.sh`, not this page. The order that works:

1. Write the adapter and the config. Set the mode to `report`.
2. Run it: locally for an npm tool (below), or in the cloud for any tool
   (`rational-trains/ci/cloud-test.sh`). Read what it found.
3. Write the first baseline from that run:
   `node rational-trains/ci/static/ratchet.mjs --update <tool> --raise --approved <link> --run <folder>` (or
   `--report <dir>`), and commit it with the trailer it prints (#1704).
4. Set the mode to `enforce`. The next run holds it.

**A tool that is missing or broken in the image is a block for its car**, not
something to repair in its PR: the image is one file every lane shares.

## Running it locally

```bash
node rational-trains/ci/static/run.mjs knip                  # the named tools; with none, every tool that is not off
node rational-trains/ci/static/ratchet.mjs                   # the verdict of what that left in report/
node rational-trains/ci/static/ratchet.mjs --update knip     # lower knip's baseline from it
```

- The results go to `report/static/` in the worktree, which git ignores.
  `--report <dir>` puts them elsewhere.
- A tool that is `off` is not run, named or not: set its mode to `report`
  first.
- **The results folder is one run's.** A run of some tools by name removes
  what an earlier run left for the others, so the verdict then reads them as
  "did not run", never as the counts of an earlier tree.
- The npm tools run anywhere `pnpm install` has run. **Semgrep, OSV-Scanner
  and gitleaks are only in the runner image**, so their numbers come from a
  cloud run (gitleaks also runs locally with its binary on the `PATH`).
- A baseline is compared with the cloud's count, so **the cloud run's numbers
  are the ones that go into a baseline** whenever the two differ.
- Every cloud run does this by itself first: [the check before the
  upload](#the-check-before-the-upload-1779).

## The check before the upload (#1779)

Of the cloud runs that went red from 2026-10-20 on, half were the static stage,
each a 4–5 minute run and another after the fix, while most of its tools
answer in seconds here. So `rational-trains/ci/cloud-test.sh` runs the stage
on this machine first, after the static context is written and before
anything goes up:

```bash
node rational-trains/ci/static/local.mjs [--context <static context>] [--out <file>]
```

- **The same stage:** `run.mjs`'s `runStage`, every adapter, both baseline
  folders, and `ratchet.mjs`'s `verdict` with the branch's changed files, so a
  failure names the rule, both numbers and its places in the files the branch
  changed, as the cloud's does. `rational-trains/ci/test/local-static.test.mjs`
  runs both over one stand-in tree and holds that they agree.
- **A rule above its baseline stops the run** (exit 1) before the upload.
  `--no-local-static` sends it up anyway. A check stopped by a signal
  (Ctrl-C) stops the run; one that does not finish otherwise (a crash, a
  usage error) is one warning line, and the run goes up.
- **It writes nothing that lasts:** its results go to a scratch folder it
  removes, no baseline is rewritten, and nothing is written to the journal
  (the cloud run is the record). It prints no lowering, and fails on a baseline
  the car lowered (#2341), as the cloud does.
- **A tool that cannot run here is skipped and named**, with the adapter's own
  reason (Semgrep without its rules, OSV-Scanner or gitleaks without its
  binary: `not installed on this machine`, #745; deps by its `NOT_LOCAL`,
  #1756), and never reads as a "did not run": the cloud run judges it.
  `RT_STATIC_MISSING=fail` fails no check here.
- **What stays the cloud's:** the raise check (#1704: the context's raises are
  dropped here) and a release's rules (#1381, #1700). A `--release` run skips
  the check, since a release's baselines are the cloud's exact counts; so does
  a `--coverage` run.
- **It shares the machine:** at most half the cores its 1-minute load leaves
  free run at once, never fewer than one (`runStage`'s `concurrency`). It
  reads no setting: the load already counts the other lanes and a dev server. Measured on the 8-core machine, the six npm tools took 30 s
  with 2 at once (ESLint alone 27 s).
- Its seconds go into the run's cache (`localStatic`), and the car report
  prints them beside the cloud stage's slowest tool.

## The first pass: survey (#1757)

A repository the system is brought to has no baselines, and the first product's first ones
were taken by hand, one car per tool (#671–#677). `rt-survey` takes them all
in one pass, and **gates nothing**:

```bash
node rational-trains/ci/survey.mjs           # on this machine (bin rt-survey)
node rational-trains/ci/survey.mjs --cloud   # through cloud-test.sh --survey, on the deployment's cloud runner
```

- **Every collector, from the adapters themselves**: every module of
  `rational-trains/ci/static/` that exports `run()`, the system's own tools
  (`SYSTEM_ONLY`, #741: a generic tool may keep a system baseline too) left out, never a list read from baseline files
  (#1811: under `RT_STATIC_BASELINES=none` there are none). Each runs once in
  `report` mode, whatever its baseline says, through the stage's own
  `runStage`, so `FROM_APP`, `FROM_ROOT`, `REPORT_ONLY` and `NOT_LOCAL` read
  as they do in a run. Each reports `ok` with its figures, or its reason.
  The product's own declarations (`RT_STATIC_ADAPTERS`, #461) are collectors
  too, from the same registry the stage reads, each in place of the system's
  tool of its name.
- **A binary that is not installed** reads `not applicable: <binary> not
  installed` on this machine: an adapter names the commands it runs from the
  `PATH` in **`FROM_PATH`** (`osv-scanner`, `gitleaks`, `semgrep`, `crapper`, `mutator`). The survey
  and the stage read one `onPath` (`on-path.mjs`, #745), the survey's passed to
  the stage; a folder of `FROM_DIRS` not there reads as the stage says it.
- **Coverage once, with a time limit**: the suite as the cloud run takes it
  (`RT_TEST_COMMAND`, else `pretest` and Vitest) with v8's json-summary and
  LCOV over
  the same files (`coverage.mjs`'s `COVERAGE_SCOPE`, which `run-tests.sh` writes too), at
  most `RT_SURVEY_COVERAGE_MINUTES` (20 by default, at most 25, inside the
  cloud build's 30). Over it the suite's process group is stopped, and
  `not measured: timed out after 20 min` is a valid answer. A suite read by
  its exit alone (`RT_TEST_REPORT=none`) has no coverage to read, and says so.
- **Then the collectors that wait for the tests** (`AFTER_TESTS`) run over
  that coverage's LCOV, after the first pass and the coverage, as in a cloud
  run; both passes' results stay in the one folder the report and the journal
  read.
- **Draft baselines on a branch of their own**: for every tool that ran, a
  baseline at that day's counts in mode `report`, its `note` saying it is a
  draft, written by the survey's own writer (never `ratchet.mjs --update`,
  which refuses a tool with no baseline file, #1704). They go where
  `RT_STATIC_BASELINES` says, `.rational/baseline/` under `none`, onto a new
  branch `survey/<date>` (`-2`, `-3` for a second survey that day) committed
  through a scratch index: the working tree, the index and the current branch
  stay as they were, and a branch already there is never moved. A tool the
  product has a baseline for keeps it. **A pull request that merges the
  branch accepts them**, and the ratchet reads them as any baseline; a new
  file in `report` is no raise (#1704), and neither is switching one to
  `enforce` later.
- **The report**, `survey/<date>/report.md` on that branch and printed: the
  [classes](#analysis-by-class-2589) first (#2589), each with what measured it
  or why nothing did, the unmapped ones under **What to map first** with what
  each expects (the suite's own coverage measures `coverage` where no tool
  did); then each figure, what was not measurable and why, what each draft holds, and what to
  switch to `enforce` first: the tools that ran, fewest findings first (one at
  0 holds nothing back), never a report-only one.
- **The rows** (#1757): the run is in the journal as any run, `label` survey
  and `survey = true` on `test_runs`. A survey is a coverage build too
  (`coverage_build`), so every view that leaves coverage builds out of its pass
  rates leaves it out; its coverage is a deployment's starting point in the
  coverage views. A cloud survey's build writes its rows itself; a local one
  writes them as the session's gcloud account (`source` survey), or says why
  not, and never fails on it. A local survey that measured no coverage writes
  no row: a survey's row is a coverage build, and the journal's freshness
  check would read one from `main` as the nightly's (#1087).
- **In the cloud** (`cloud-test.sh --survey`): a coverage build with its own
  cache file (`<branch>.survey.json`), no check before the upload, and
  `RUN_SURVEY=1` in the build: `run.mjs` runs the survey's stage instead of
  the baselines' and leaves the report-mode baselines it ran by in the run's
  `survey-baseline/`, which `report.mjs` judges it by, so its static analysis
  fails nothing; the suite runs under `timeout`, at the limit the launcher
  resolved (`RT_SURVEY_COVERAGE_MINUTES` from its environment or local file,
  handed in as `RUN_SURVEY_MINUTES`, #2015), the one the survey prints. The survey then reads the
  run's `static/` and its summary back from the reports bucket.

Exit 0 whatever it found; 1 only when the survey could not be taken (the cloud
run brought no report back); 2 for a usage error.
`rational-trains/ci/test/survey-1757.test.mjs` runs it over a fixture
repository (`fixtures/survey-product/`: no ESLint, an npm lockfile, a small
suite) in a scratch repository of its own, and runs `run.mjs` there under
`RUN_SURVEY=1` as the build does. `survey.mjs` imports `run.mjs` back, so
`run.mjs` has no top-level `await`: a cycle into a module still in one never
settles, and node exits 13 with nothing surveyed (#2005).

## Versions, and moving a pin

- **npm tools:** exact versions in `<app>/package.json`, held by
  `pnpm-lock.yaml`.
- **Semgrep CE**, **OSV-Scanner** and **gitleaks:** `ARG` lines in
  `rational-trains/ci/test-runner.Dockerfile`. OSV-Scanner's and gitleaks'
  downloads are checked against their releases' SHA-256.
- **Semgrep's rules:** the folders `javascript/`, `typescript/` (React is
  inside both) and `generic/secrets/` of `github.com/semgrep/semgrep-rules` at
  one commit, kept in the image as `/opt/semgrep-rules/` with the repository's
  own layout. The image's build runs them once, so an image whose rules do not
  load never reaches a test run.
  - **Why not the registry's packs** (`p/javascript` and the others): they are
    selections from these same rules, they have no version, and the image is
    rebuilt whenever any dependency changes. An unpinned pack would bring
    whatever is served that day, and a car that only moved a dependency would
    fail the ratchet on a rule it never touched.
- **The OSV database is not pinned, and cannot be:** a new advisory is a new
  finding with no change to the code. That is what the tool is for (#676).

**To move a pin:** one PR changes the pin and the tool's baseline together.
Change the version, run the cloud tests (the image is rebuilt by itself), read
what the new version finds, and write the new counts with
`--update <tool> --raise --approved <link> --run <folder>`, committed with the
trailer it prints. The PR says which counts moved and that the code did not.

## What the ratchet cannot hold

- **Counts, not identities.** One finding fixed and another added in the same
  rule is the same count, and passes.
- **A tool that does not run holds nothing in a car's run.** That is rule 4,
  taken on purpose: a crashed tool must not stop every car. The red "did not
  run" line, the tile on the report page and the row in `static_findings` are
  what make it visible, and the scorecard counts such runs. The release into
  `main` is where it stops: there an enforced tool's result is required
  (#1700), so a car's code that no tool read in the car's own run is read at
  the train's head before it ships.
- **A baseline is a file a PR can edit.** A raised number is a line in the
  diff, in a file named after the tool, and since #1704 it fails the run
  unless the commit that raised it carries the CEO's approval, as does a rule
  moved under `reportOnly` or a mode moved out of `enforce`. What the raise
  check does not see is who wrote the approving comment: that is in the
  trailer, and the reviewer reads it.
- **A tool sees what its config shows it.** A folder left out of a tool's
  scope is not held by it.

## Tests

`rational-trains/ci/test/static.test.mjs` (the runner lane, `pnpm run test:ci`), on a stand-in
tool: an increase fails and names the rule; a decrease passes and says the
release lowers the baseline; a rule missing from the baseline fails; a tool that
crashed or ran out of time did not run and fails nothing; an enforced tool
with no result fails a release run, naming the rule, and nothing else (#1700:
not a car's run, not a tool in `report`, `off` or not applicable); a tool in `report`
never fails; `--update` rewrites the tool's file and lowers only, and
`--raise` refuses without `--approved` (#1704); a broken
baseline file fails the run; and the tree itself, where every tool is one
baseline file with an adapter and a page, and no code lists the tools.
`rational-trains/ci/test/analysis-classes-2589.test.mjs` holds the classes: the
catalogue, a product's declared tools, each state, a required class under both
policies, and each place that shows them.
`rational-trains/ci/test/class-policy-2603.test.mjs` holds the reading and the
policies: what writes a reading, what does not compare and where it is said,
each policy, a tool of two classes, and a policy that can hold nothing.
`rational-trains/ci/test/analysis-two-stacks-2605.test.mjs` is the classes'
smoke, end to end on two stacks (#2605), with real runs of `cloud-test.sh` on
this machine. Gauge I's Python product (`fixtures/gauge-i/`, the class files in
its `classes/` folder) maps ruff, mypy, bandit and a stand-in mutmut to `lint`,
`types`, `patterns` and `mutation` with no file of the core changed: the seeded
surviving mutant reaches the page at its line, the gate at 0 fails on it, and
bandit off the `PATH` is named. The blank product, installed with no baselines,
says `NOT MEASURED`, lists its classes unmapped in the run, the survey and the
deployment check, and holds its next train until the owner's decision, again
after its date and again once a Cargo workspace joins. An assertion whose
message opens `a gap of the core` holds what the core reads wrong today: the
car that mends it turns it.
`rational-trains/ci/test/raise-approval-1704.test.mjs` holds the raise check
(#1704), the class record's too (#2603), in a throwaway git repository: a raise committed with the trailer
passes; the same raise without it, with another repository's link, or not
committed fails naming the rule; a lowering passes; a raise in
`system-baseline/` is held the same way. `release-mark-1392.test.mjs` adds
that a release run whose baselines only went down passes.
`rational-trains/ci/test/copy-not-measured-404.test.mjs` holds #404 in a
fixture product with a copy: its baseline folders are its own alone (unset,
`none` and a folder in the copy read none); the stage gives the same numbers
and verdict with and without findings planted in `rational-trains/`, and
counts one planted outside it; jscpd refuses a report naming a copy file in
either clone order; depcruise's `imports` and `unresolved` are the same with
and without a module followed into the copy; semgrep, gitleaks and deps leave
the copy out; a refresh that moves the copy's baselines raises nothing.
`rational-trains/ci/test/pin-not-measured-2761.test.mjs` holds the same of a
pinned product with no record: the stage, over an adapter that reads the whole
disk, gives the same numbers with and without a finding in the laid folder, in
a checkout and in a tree with no `.git`.
`rational-trains/ci/test/release-ratchet-1381.test.mjs` holds the release
(#1381), with stand-in runs and no network: a release run with slack fails and
a car run does not; only the queue's run into `main` is marked; the run is
exactly the released commit's; the release lowers, never raises, leaves a tool
that did not run alone, and refuses without its run; a cart's and a
train's release write the lowered baseline into their commit and their PR;
and the queue runs a release run once more when only a missing enforced
result failed it, on recorded summaries, never for another failure or a stale
cache (#1700). `rational-trains/ci/test/queue-static-2341.test.mjs` holds the
same of a merge into a train branch, with the runs the queue may reuse, and
`static-lowered-2341.test.mjs` a baseline a car lowered (#2341).
`rational-trains/ci/test/local-static.test.mjs` holds the check before the
upload (#1779): its verdict and the cloud stage's agree on one stand-in tree; a
tool with no binary is skipped with a line and fails nothing; it writes no
baseline, leaves nothing in the tree and leaves the raise check to the cloud;
at most half the free cores run tools at once; and `cloud-test.sh` runs it
after the context and before the upload; a tool not installed here is
skipped, even under `RT_STATIC_MISSING=fail` (#745).
`rational-trains/ci/test/static-missing.test.mjs` holds #745: the stage names
a command off the `PATH` and a `FROM_DIRS` folder not there, never for a tool
off or not applicable; `warn` passes with the warning in the log and the
wrapper's lines, `fail` fails the run, and the queue does not retry it; a
release with an enforcing baseline holds under both.
`rational-trains/ci/test/release-mark-1392.test.mjs` holds where the mark
goes (#1392): with a marked context at the tree's root, `summarise`,
`report.mjs` and the ratchet, naming no `STATIC_CONTEXT`, judge a run with
slack as a car's; named, they fail it; and `run-tests.sh` names it on those
two command lines only, never exported.
