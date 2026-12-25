# Static analysis: ESLint with eslint-plugin-sonarjs

> **Status:** built · **Issue:** #671

**Status:** ACTIVE, in `enforce`, since #671 (train 0.5.16, "Static
Analysis").

One of the tools of [Static analysis](../static-analysis.md), which has the
rules every tool follows: the baseline file, the three modes, what fails a run
and how a car lowers a baseline. This page has what is ESLint's own.

## What it holds

A function that grew too tangled, logic written twice, a file that grew too
long, a variable nobody reads. ESLint already was the app's linter; #671 added
nine rules to its config (the tenth of the table, `no-unused-vars`, was
there) and made the ratchet count **every** rule of that config. From then on
no car may add a finding of any of them.

| rule | what it reports | limit |
|---|---|---|
| `sonarjs/cognitive-complexity` | a function that is hard to follow: every branch and loop counts, and counts more the deeper it is nested | above 15 |
| `complexity` | a function with too many paths through it (cyclomatic complexity) | above 20 |
| `max-lines` | a file that is too long; blank lines and comments are not counted. **An error** for the app's source since #665 and for the tests since #1719 | above 800 |
| `sonarjs/no-identical-functions` | two functions in one file with the same body (three lines or more) | |
| `sonarjs/no-duplicated-branches` | two branches of one `if` or `switch` with the same code | |
| `sonarjs/no-all-duplicated-branches` | an `if` or `switch` whose every branch does the same | |
| `sonarjs/no-collapsible-if` | an `if` whose whole body is another `if` | |
| `sonarjs/no-redundant-jump` | a `return`, `continue` or `break` that changes nothing | |
| `sonarjs/prefer-immediate-return` | a value put in a variable only to be returned on the next line | |
| `no-unused-vars` | a variable, import or parameter nobody reads | |

The other rules the config already had are counted too: the two
`react-hooks` rules and ESLint's own `recommended` set. None of them reports
anything today, so each is held at 0: **a new `exhaustive-deps` warning now
fails the cloud run**, where it used to be a line in a log that somebody had
to read. (`no-unused-vars` was there before as well, as a warning.)

**The limits are the owner's (2026-10-13), and so is the list.** It is not the
plugin's `recommended` set: `eslint-plugin-sonarjs` 4 ships 295 rules, and a
flood buries the ones that matter. Adding a rule is a decision, made in a PR
that says so and brings the rule's count into the baseline.

## Every rule and its level (cart "Lint Rules", #1773)

The cart (#1767 to #1771) added six plugins and put every rule of
`<app>/eslint.config.cjs` (`<app>` is the app's folder, `RT_APP_DIR`) at one of three levels:

- **Error at 0.** The config says `error`, nothing in `src/` reports it, and
  the baseline does not name it: a finding fails the lint lane at once.
- **Ratchet.** A warning held at its count in `.rational/baseline/eslint.json`
  (`rules`), or at 0 when the baseline does not name it: the count may stay or
  go down, never up.
- **Report-only.** A warning named under the baseline's `reportOnly`, with its
  reason: counted in every run and in the scorecard's `eslint_reported`,
  never held. Each is mostly false, or too large for one step.

The 105 rules and their counts at the cart's end (ESLint 10.10.0, 1,076
files, on `train/0.5.36.3` at `17cb7b76`). The levels and counts come from
the config, the baseline and a run; the baseline file is the one to trust when
they move.

| rule | where | level | count |
|---|---|---|---|
| `react-hooks/rules-of-hooks` | `src/` | error at 0 | 0 |
| `max-lines` (800, blanks and comments not counted) | `src/` | error at 0 | 0 |
| `sonarjs/no-commented-code` (#1768) | `src/` | error at 0 | 0 |
| `no-unsanitized/method`, `no-unsanitized/property` (#1768) | app source; off in `src/test/` | error at 0 | 0 |
| `@eslint-community/eslint-comments/require-description` (#1769) | `src/` | error at 0 | 0 |
| `unicorn/no-incorrect-template-string-interpolation`, `unicorn/error-message`, `unicorn/no-invalid-argument-count` (#1769) | `src/` | error at 0 | 0 |
| `vitest/expect-expect` (`expect*` helpers count), `vitest/no-disabled-tests`, `vitest/no-commented-out-tests` (#1769) | `src/test/` | error at 0 | 0 |
| `vitest/no-focused-tests`, `vitest/valid-expect` (`maxArgs: 2`) (#1770) | `src/test/` | error at 0 | 0 |
| `no-restricted-imports`: the `@mui/icons-material` barrel; an icon is imported by its path, `@mui/icons-material/<Name>` (#1833) | `src/` | error at 0 | 0 |
| ESLint's `recommended` set, 58 rules (below) | `src/` | error at 0 | 0 |
| `sonarjs/cognitive-complexity` (15) | `src/` | ratchet | 122 |
| `complexity` (20) | `src/` | ratchet | 99 |
| `max-params` (4) (#1770) | `src/` | ratchet | 33 |
| `max-depth` (4) (#1770) | `src/` | ratchet | 7 |
| `max-nested-callbacks` (4) (#1770) | `src/` | ratchet | 5 |
| `regexp/no-super-linear-backtracking` (#1770) | `src/` | ratchet | 34 |
| `regexp/no-contradiction-with-assertion` (#1770) | `src/` | ratchet | 15 |
| `regexp/no-dupe-characters-character-class` (#1770) | `src/` | ratchet | 11 |
| `regexp/no-useless-assertions` (#1770) | `src/` | ratchet | 4 |
| `regexp/no-dupe-disjunctions` (#1770) | `src/` | ratchet | 2 |
| `testing-library/prefer-find-by` (#1770) | `src/test/` | ratchet | 39 |
| `vitest/no-conditional-expect` (#1770) | `src/test/` | ratchet | 38 |
| `no-unused-vars` | `src/` | ratchet | 3 |
| `sonarjs/no-identical-functions`, `no-duplicated-branches`, `no-all-duplicated-branches`, `no-collapsible-if`, `no-redundant-jump`, `prefer-immediate-return` | `src/` | ratchet | 0 |
| `react-hooks/exhaustive-deps` | `src/` | ratchet | 0 |
| `no-case-declarations`, `no-extra-boolean-cast`, `no-prototype-builtins`, `no-useless-assignment` (the four of `recommended` the config lowers to warnings) | `src/` | ratchet | 0 |
| `testing-library/no-node-access` | `src/test/` | report-only: a judgement on how a test reads the DOM | 650 |
| `unicorn/consistent-function-scoping` | `src/` | report-only: a judgement on where a helper lives | 475 |
| `unicorn/no-nested-ternary` (on again after `eslint-config-prettier`) | `src/` | report-only: real, but too large for one step; paydown #1972 | 240 |
| `unicorn/require-array-sort-compare` | `src/` | report-only: mostly false, every sample sorts strings | 197 |
| `testing-library/no-container` | `src/test/` | report-only: mostly false, SVG shapes, `aria-hidden`, `inert` and MUI's ripple | 43 |
| `testing-library/no-unnecessary-act` | `src/test/` | report-only: mostly false, `await act(async () => {})` is a deliberate flush | 42 |
| `unicorn/no-thenable` | `src/` | report-only: mostly false, the metric input's `then` and thenable query mocks | 25 |
| `testing-library/prefer-presence-queries` | `src/test/` | report-only: mostly false, `getBy*(…).closest(…)` asserted null | 7 |
| `testing-library/no-manual-cleanup` | `src/test/` | report-only: mostly false, a `cleanup()` between two renders in one test | 3 |

ESLint's `recommended` rules at error, each at 0: `constructor-super`,
`for-direction`, `getter-return`, `no-async-promise-executor`,
`no-class-assign`, `no-compare-neg-zero`, `no-cond-assign`, `no-const-assign`,
`no-constant-binary-expression`, `no-constant-condition`, `no-control-regex`,
`no-debugger`, `no-delete-var`, `no-dupe-args`, `no-dupe-class-members`,
`no-dupe-else-if`, `no-dupe-keys`, `no-duplicate-case`, `no-empty`,
`no-empty-character-class`, `no-empty-pattern`, `no-empty-static-block`,
`no-ex-assign`, `no-fallthrough`, `no-func-assign`, `no-global-assign`,
`no-import-assign`, `no-invalid-regexp`, `no-irregular-whitespace`,
`no-loss-of-precision`, `no-misleading-character-class`,
`no-new-native-nonconstructor`, `no-nonoctal-decimal-escape`, `no-obj-calls`,
`no-octal`, `no-redeclare`, `no-regex-spaces`, `no-self-assign`,
`no-setter-return`, `no-shadow-restricted-names`, `no-sparse-arrays`,
`no-this-before-super`, `no-unassigned-vars`, `no-undef`, `no-unreachable`,
`no-unsafe-finally`, `no-unsafe-negation`, `no-unsafe-optional-chaining`,
`no-unused-labels`, `no-unused-private-class-members`,
`no-useless-backreference`, `no-useless-catch`, `no-useless-escape`,
`no-with`, `preserve-caught-error`, `require-yield`, `use-isnan`,
`valid-typeof`.

The plugins, at exact versions (#1768): `eslint-plugin-sonarjs` 4.2.2,
`eslint-plugin-react-hooks` 7.1.1, `@eslint-community/eslint-plugin-eslint-comments`
4.8.1, `eslint-plugin-regexp` 3.3.2, `eslint-plugin-no-unsanitized` 4.1.5,
`eslint-plugin-unicorn` 79.0.0, `@vitest/eslint-plugin` 1.6.27 (the last
whose TypeScript peer the app's 5.9 meets), `eslint-plugin-testing-library`
7.16.2. Chosen rules only, never a plugin's `recommended` set.

**Left out, and why:**

- `eslint-plugin-jsx-a11y`: its peers stop at ESLint 9, and the app runs 10.
  Taken when it supports 10.
- `typescript-eslint`'s type-aware rules (`no-floating-promises`,
  `no-misused-promises`): they need types, and the app's are partial (#664).
  Their own car, over the `@ts-check` files only.
- `eslint-plugin-jsdoc`: its `recommended` set asks for more comments (6,733
  findings, mostly `require-*`), the opposite of the comment rule (#1731), and
  checking JSDoc types is `tsc`'s job.
- `eslint-plugin-import-x`: 211 of its findings are `no-unresolved` without
  Vite's resolver, and knip and dependency-cruiser already hold imports.
- Every plugin's `recommended` set: about 29,000 findings.
- The system's own code: [its own lint](#the-factorys-own-lint-880), in its
  own repository.

## The comment share (#1771)

No ESLint plugin measures how much of the code is comment, so the adapter
counts it itself, over the files ESLint read, with #1726's rule
(`rational-trains/lib/line-kinds.mjs`, which `railgun.mjs` imports too): a
trimmed line that starts `//`, `/*` or `*` is a comment, an empty one is a
blank, anything else is code (a line with code and a trailing comment is
code). A comment with a JSDoc type tag (`@type {`, `@param {`, `@returns {`,
`@typedef {`, `@property {`, `@template`) is a type comment. Four metric rows
(`kind = 'metric'`) under the ESLint tool in `static_findings`, counts only,
no path:

| metric | what it is | at the cart's end |
|---|---|---|
| `comment_share_pct` | comment lines of all files, as a share of all their lines (blanks included, as the weekly report's `comment_pct`) | 22.6 |
| `comment_share_p90_file` | the 90th percentile of each file's own share (interpolated, as `PERCENTILE_CONT`) | 50.0 |
| `type_comment_share_pct` | type comments as a share of the comment lines | 10.1 |
| `files_over_40pct_comments` | files whose comment lines are more than 40% of their lines | 213 |

**Telemetry, never a gate.** Nothing holds these numbers: the threshold
for a future gate is chosen later, from this data and #1726's per-car
figures.

**A car's own share** is its report's **Comment rule:** line (#2160): the
comment lines its code and test files add, JSDoc types excluded, of all their
added lines, and the bare `#N` and chains among them, against `AGENTS.md`'s
rule. Telemetry too. These whole-tree figures pick each Ambulance's one
comment-cleanup folder ([Ambulance train](../ambulance-train.md#1a-the-shrink-step-2160)).

## Complexity as a distribution (#1754)

The held counts say how many functions are over a limit (`complexity` over
20, `sonarjs/cognitive-complexity` over 15), not how complex the code is. So
the adapter takes a second, report-only pass over the same files: only those
two rules, each at limit 0 (ESLint's `ruleFilter`), so every function reports
its value. It reads the number from each report in memory and keeps nothing
of the message; a report a disable comment suppressed counts too. Nine metric
rows under the ESLint tool, two decimals, no path:

| metric | what it is | at the car's end |
|---|---|---|
| `complexity-max`, `complexity-mean`, `complexity-p90` | a function's cyclomatic complexity: the largest, the mean, the 90th percentile (interpolated, as `PERCENTILE_CONT`) | 101, 1.71, 3 |
| `cognitive-max`, `cognitive-mean`, `cognitive-p90` | the same for its cognitive complexity; sonarjs reports only a value above 0, so a function it does not report counts 0 | 152, 0.54, 1 |
| `module-complexity-max`, `module-complexity-mean` | a file's value is the sum of its functions' cyclomatic complexity (0 for a file with none), over every file ESLint read | 399, 39.2 |
| `functions-measured` | the functions measured: every one reports its cyclomatic value | 24,598 |

Over the functions it reads, the values above the limits are exactly the held
counts (99 and 122), so the two passes agree. A rule the app's config does not
turn on is not measured: no cognitive rows without sonarjs, none at all
without `complexity`.

**It never costs the counts.** The second pass must end within 85% of the
tool's limit, counted from the adapter's start; past it, or if it breaks, the
metrics are absent (NULL in the scorecard) and the counts stand. Measured on
this machine: the first pass 31 s, the tool 40.6 s with the second, inside the
120 s it had then. The check before the upload (#1779) runs it too: about a third
more for ESLint there, not double, so it is not skipped.

**Telemetry, never a gate**: the counts already gate. The scorecard
(`v_train_scorecard`) shows `complexity_max`, `cognitive_max` and
`cognitive_p90` with `_worse` marks
([Quality metrics](../quality-metrics.md#the-figures)), and the train's status
comment and the Quality history print them under Code health; the places stay in the
run's `static/eslint.json`, kept as every tool's.

## The Maintainability Index (#2029)

A number a stranger can read without our vocabulary, for a repository's first
figures (`rt-survey`, #1757). Its value is a common language, not control: the
counts already gate.

**Per file, Microsoft's adapted form**, the one people compare against:

    MI = MAX(0, (171 − 5.2·ln(V) − 0.23·CC − 16.2·ln(LOC)) × 100 / 171)

- `V`, the file's **Halstead volume**: N·log2(n), N every operator and operand
  counted, n the distinct ones.
- `CC`, the sum of its functions' cyclomatic complexity, from the same pass's
  `complexity` reports (0 for a file with none, as `module-complexity-*`).
- `LOC`, its code lines without comments and blanks, by #1726's rule
  (`fileKinds`, the comment share's count above): not a new census of the tree.

**Halstead rides the second pass.** An inline rule, `rt-maintainability/halstead`
(`rational-trains/lib/maintainability.ts`, registered by the adapter in
the pass's `overrideConfig`), walks each file's tree once and reports one
message, `halstead <N1> <N2> <n1> <n2>`; the adapter reads the four numbers
and keeps nothing else, a suppressed report included. No new dependency and no
second parse, and the product's own parser reads JSX and TypeScript as the
product does.

**What is an operator and what an operand.** The whole number comes from this
choice, and two defensible choices give two MIs, so it is written down here and
pinned by hand-counted fixtures in `maintainability.test.mjs`:

| | counted as | why |
|---|---|---|
| a name (`Identifier`, `PrivateIdentifier`, `JSXIdentifier`), `this`, `super` | an operand, keyed by its name | what the code operates on |
| a string (a literal, a template's part, JSX text trimmed) | an operand, keyed by its **value** | `'a'`, `"a"` and `` `a` `` are one constant; a template's empty part and JSX's whitespace are nothing written, and count nothing |
| any other literal (number, regex, `true`, `null`, bigint) | an operand, keyed by its source | |
| every other node | **one operator**, keyed by its type and the fields that change the operation: `operator` (`+`, `===`, `typeof`), `kind` (`const`, `get`), `computed`, `optional`, `async`, `generator`, `delegate`, `static`, `await` | one construct of the language is one operation: `a.b` and `a[b]` are two operators, unary and binary `-` are two |
| `Program`, `ExpressionStatement`, `ChainExpression`, `ClassBody`, a JSX opening tag, an empty JSX expression, an import or export specifier, a shorthand property, a declarator with no initialiser | nothing | no syntax of their own, or syntax another node carries: counted, they would measure the parser's tree shape |
| a JSX closing tag | nothing, its name included | it repeats the opening tag, as `)` repeats `(` |
| two operand nodes at one place (a shorthand property's key and value, `import { a }`) | one operand | one name written once |

Grouping parentheses, semicolons and commas are not nodes, so formatting moves
no figure (a test reformats a fixture and gets the same counts). A type
annotation under a TypeScript parser is its nodes like any other.

**Metric rows under the ESLint tool**, two decimals, no path and no source
text, over the **files measured**: the files ESLint read, parsed by the second
pass, with a volume and code lines above 0 (a logarithm of 0 is no index). A
file ESLint could not parse is in no figure and counted nowhere.

| metric | what it is | on 2026-10-30 |
|---|---|---|
| `mi-min`, `mi-p10`, `mi-mean` | the index: the lowest, the 10th percentile (interpolated, as `PERCENTILE_CONT`), the mean | 0, 3.13, 27.21 |
| `files-below-20`, `files-below-10` | files whose index is under Microsoft's two thresholds | 376, 199 |
| `halstead-volume-max`, `halstead-volume-mean` | the volume component | 46,227.1, 6,855.27 |
| `code-lines-mean` | the code-lines component | 154.7 |
| `files-measured` | the denominator: the files the figures are over | 1,075 of 1,077 read |

The cyclomatic component is `module-complexity-mean` and `-max`, above. The
three components are stored beside the index because they are what a car can
act on; the index only compares.

**The denominator is ESLint's file set.** A product file ESLint does not lint
is in no figure; `files-measured` says the size, so a figure from one
repository is read against the same denominator in the next. The system's own
files (`rt-jscpd`, `rt-max-lines`) are not in it.

**Read it as a trend of one repository, never as a verdict.** MI was calibrated
on procedural code of the 1970s to 90s, and Visual Studio averages it over a
type's members, where this takes whole files: a whole file's volume and lines
weigh more, so the figures here run lower than an IDE's for the same code. It is
report-only, with no baseline, no mark and no gate (Discussion #1744, and
[Quality metrics](../quality-metrics.md#the-maintainability-index-is-never-a-gate-2029)
for why it can never be one).

**Inside the pass's deadline.** It shares the second pass's 85% of the tool's
limit; past it every MI row is absent (NULL in the journal) and the counts
stand. Measured on this machine on 2026-10-30, the tool took 48.7 s before and
52.1 s with the rule, inside the 120 s it had then; in the cloud, 61 to 76 s in the
day's runs before it and 80.5 s in the car's first run with it.

## Why a held rule is a warning

The cloud run has two places ESLint reaches, and they do different work:

- **The lint lane** (`pnpm --filter @acme/app lint`) fails the run on an
  ESLint **error**, as it always did. It exits 0 on a warning.
- **The static-analysis stage** counts every finding, error or warning, per
  rule, and the ratchet fails the run when a rule's count is above its
  baseline.

So the new rules are warnings. Made errors, they would turn the lint lane red
on the findings the baseline allows (258 at the first run, fewer since: the
baseline file has today's count). As warnings they leave the lane
green and the ratchet holds them: the count may stay or go down, never up.
**Do not make one of them an error** while its baseline is above 0.

**`max-lines` is the one that became an error** (#665): the car split the
app's longest source files by responsibility until none was over 800 lines
of code, so for the source nothing was left for a baseline to allow, and a
file that grows past 800 now fails the lint lane at once. The tests kept it a
warning until #1719 (a test file is long by its cases, and six were over 800
on the day), so `max-lines` kept a baseline of the tests' findings. The splits are pure moves; Shared code (the first product's page `shared-code.md`)
lists them.
The tests' own splits came later, one car per pair of files: #1716 split
`test/valuables/valuablesApi.test.js` and `ValuablesContext.live.test.jsx`
into three parts each (`<name>.<what>.test.js(x)` beside them, the original
keeping its name and first part), moved the client mock and the shared rows to
`test/valuables/fixtures/`, kept every `vi.mock` call in each part, and
lowered `max-lines` 8 → 6. #1717 split the three holdings files the same
way: `HoldingsContext.test.jsx` (plus `.dividends` and `.hiddenAccounts`,
the mocked APIs in `fixtures/holdingsContextApi.js`, which each part's
`vi.mock` factory imports), `dividendEvents.test.js` (plus `.paid` and
`.coverage`, the rows in `fixtures/dividendEventsRows.js`) and
`Dividends.calendar.months.test.jsx` (plus `.settled`; the mocked context's
mutable state stays in each part, which assigns it, and the account, holding
and calendar queries are in `fixtures/dividendsCalendarMonths.js`), and
lowered `max-lines` 6 → 3. #1718 split the last two the reformat had pushed
over: `metrics/reference.test.js` (plus `.dividends`, `.review` and `.fixes`;
the hand-checked fixture, its figures and the ledger builders in
`test/metrics/fixtures/reference.js`, the walk of the pages' keys staying in
the original) and `dashboard/streams.test.js` (plus `.property`, `.build` and
`.history`; the reading date, chart frame and streams input in
`test/dashboard/fixtures/streams.js`, the axis test and its static
`NetWorthChart` import staying in the original), and lowered `max-lines`
3 → 1. #1719 split the last one, `doctrine/analyticsPrivacy.test.js`: the
original keeps the app's config, the `track()` scan every new event edits (so
its hot-file entry stays true) and the dead-click scan, `.routes` takes the
deployment names, route shapes, the posthog-js build and the marketing site,
and `.reports` what `identifyReader` and a reported problem hand to PostHog;
no helper is shared, so there is no `fixtures/`. With no file over 800,
`max-lines` left the baseline and became **an error for the tests too**: the
tests' block in `eslint.config.cjs` no longer sets it, so a test file that
grows past 800 lines of code fails the lint lane at once.

**`sonarjs/no-identical-functions` is at 0** (#1720). All twelve findings
were a test helper written again in a second `describe` or `it` of the same
file. Each is now defined once, at the narrowest scope that covers its users:
the module, or the enclosing `describe`. The baseline no longer names the rule,
so a helper copied into a second test fails the ratchet. The fix is to hoist
it, not to raise the count.

`no-unused-vars` was to become an error if it reported nothing when #671 ran.
It reported 3, so it stays a warning with 3 in the baseline. Once those are
gone it can be made an error, in the PR that removes the last one.

The lint lane's log ends `✖ N problems (0 errors, N warnings)` (258 at the
first run), and the report page's lint tile shows the same count. That is the baseline, seen
from the other side. The number to watch is the ratchet's.

## What is counted

`rational-trains/ci/static/eslint.mjs` runs the app's own `node_modules/.bin/eslint` over
the static scope: while the product names none, the same files as the lint lane
(`eslint src --ext .js,.jsx` in `<app>`), and with `RT_STATIC_SOURCE` and
`RT_STATIC_EXTENSIONS` their folders and `--ext` (#879,
[the static scope](../static-analysis.md#the-static-scope-879)). It reads the app's config
and its JSON output:

- **One finding per message**, under the rule's own name, with its severity
  and its place. No message text and no source leave the adapter.
- **`eslint/fatal`:** a file ESLint could not parse. None of the rules saw
  that file, so it is a finding of its own, allowed 0.
- **`eslint/unused-disable-directive`:** an `eslint-disable` comment that
  suppresses nothing. Allowed 0: delete it, as
  The linter (the first product's page `working-in-the-repo.md`) says.
- **`eslint/unnamed`:** any other message with no rule. None is known today.
- **Two figures that are shown and never held:** `files`, how many files
  ESLint read (881 on the first run), and `suppressed`, how many findings a
  disable comment in the code suppressed (53: 49 of
  `react-hooks/exhaustive-deps` and 4 of `no-unused-vars`, all there before
  #671). Beside them, the four comment-share metrics
  ([The comment share](#the-comment-share-1771)).
- **It throws** when ESLint exits with anything but 0 or 1, when its output
  cannot be read, and when it read no file. The stage then says "did not run"
  and holds nothing for that run.

### A package beside the app (#2452)

A folder of `RT_STATIC_SOURCE` that opens with `:/` is outside the app, and
ESLint ignores a file outside its working folder. So the app's folders are
linted from the app, as ever, and **each folder outside it in a run of its
own**, never all from a common ancestor: a config's `files: ['src/**']` would
match nothing there, and its findings would vanish.

- **The working folder** is the nearest one at or above the folder with a
  `package.json`, short of one that holds the app; else the folder's parent.
  So `src/**` means `packages/domain/src/**` there.
- **The config** is the app's, by `--config`: `RT_ESLINT_CONFIG`, else the file
  ESLint's own lookup finds from the app. A config the lookup finds **above
  both** (at the monorepo's root) is run from its own folder, which its
  patterns are written from.
- **ESLint and its plugins are the app's.** The sibling installs none.
- **Both passes do so**, and their results are joined: one count per rule, one
  `files`, one complexity distribution (its figures are left out where one run
  could not measure them).
- **A sibling for whose files the config turns no rule on did not run**, by
  name: zero findings there would look clean.

**Tests are counted like the rest of `src/`.** A test file over 800 lines or
a test helper written twice is a finding (six of the eight long files at the
first run were tests); since #1719 the first is also a lint error.

**What it does not see:** a `.ts` or `.tsx` file. The config reads `.js` and
`.jsx`, and the app has one TypeScript file today
(`src/types/database.ts`, generated). When the app gets TypeScript sources of
its own, the config needs a TypeScript parser, and that PR brings their
findings into the baseline.

## The factory's own lint (#880)

In the system's own repository the app is the root, and `eslint` lints the
factory's code: the folders of `RT_STATIC_SOURCE`, `.mjs,.js,.ts,.mts`, its
tests included, as the first product's `src/` includes its own.

- **The config is its own file, `eslint.factory.config.mjs`**, which
  `RT_ESLINT_CONFIG` names in `rational-trains.product.conf`. The root's
  `eslint.config.mjs` stays `rt-max-lines`' alone: that tool counts every
  finding of its config, so these rules there would be its findings. It
  imports nothing installed, so a product's copy reads it with nothing
  more; the factory's file imports the plugin and is read only here.
- **The first product's measured set at the first product's levels, every rule a warning**:
  `sonarjs/cognitive-complexity` above 15, `complexity` above 20, and the
  seven other sonarjs rules the first product holds (`no-identical-functions`,
  `no-duplicated-branches`, `no-all-duplicated-branches`, `no-collapsible-if`,
  `no-redundant-jump`, `prefer-immediate-return`, `no-commented-code`).
  `max-lines` is not in it: `rt-max-lines` holds it. No lint lane runs over
  the factory, so a warning breaks nothing but the ratchet.
- **A `.ts` or `.mts` file is read through its stripped text**, by the
  processor the two configs share (`typed` in `eslint.config.mjs`); the
  plugin is registered for every file, since ESLint checks the second
  pass's rules against a file before its processor runs.
- **Inline configuration is off**, as in `rt-max-lines`: no comment lifts a
  rule, and `suppressed` stays 0. The one directive the factory had
  (`ci/report.mjs`, for a rule no config turns on) is gone.
- **The baseline** is `ci/static/system-baseline/eslint.json`, the counts of
  the car's cloud run (approved by the owner's go on #889, D3): on
  2026-11-10, ESLint 10.14.0 and the plugin 4.2.2 over 778 files,
  `sonarjs/cognitive-complexity` 341, `complexity` 270,
  `sonarjs/no-identical-functions` 2, `sonarjs/prefer-immediate-return` 2,
  `sonarjs/no-duplicated-branches` 1, the rest 0. The complexity
  distribution and the Maintainability Index are measured as in the first product
  (`complexity-max` 133, `cognitive-max` 191), 33 s for the tool in the cloud
  and about 67 s on this machine.
- **Two Elegant Objects rules, the factory's alone** (#1164, Discussion
  #1140's A; the guidance is [Elegant Objects](../elegant-objects.md)), ESLint
  core rules with no plugin, warnings held like the rest. They entered the
  baseline as a raise with the owner's approval (#1704), at the car's cloud
  run's counts (90 and 42 on `8cf2920`, 855 files):

  | rule | what it reports | limit |
  |---|---|---|
  | `max-params` | a function that takes too many parameters | above 4 |
  | `no-restricted-syntax` | a `class` (declaration or expression) or a `this` | any |

- **`null` and `let` are counted, never held**: the second pass sets
  `no-restricted-syntax` to two selectors of its own (`Literal[raw="null"]`,
  `VariableDeclaration[kind=/^(let|var)$/]`) and writes `null-count`,
  `null-per-kloc`, `let-var-count` and `let-var-per-kloc` (per 1,000 code
  lines, `fileKinds`' count) beside the Maintainability Index: 11,430 (73.8)
  and 1,551 (10.01) on `8cf2920`. Only where the system is the repository:
  a product's run counts neither, and neither rule is in `eslint.config.mjs`.

## The first run (2026-10-13, #671)

ESLint 10.10.0 with `eslint-plugin-sonarjs` 4.2.2, over 881 files. **Nothing
was fixed:** this is the tree as it was.

| rule | findings | of them in `src/test/` |
|---|---|---|
| `sonarjs/cognitive-complexity` | 132 | 10 |
| `complexity` | 107 | 8 |
| `max-lines` | 8 | 6 |
| `sonarjs/no-identical-functions` | 6 | 6 |
| `no-unused-vars` | 3 | 1 |
| `sonarjs/no-collapsible-if` | 1 | 0 |
| `sonarjs/prefer-immediate-return` | 1 | 0 |
| every other rule | 0 | 0 |
| **all** | **258** | **31** |

- **151 functions** are above one of the two complexity limits, and 88 of
  them above both. The two rules mostly name the same functions for different
  reasons, so one function split usually lowers both counts.
- **The highest:** two functions in `src/metrics/reference/` (cognitive
  complexity 154 and 135), then three page components (107, 96 and 89).
- **The two long files outside the tests** are `pages/holdings/Dividends.js`
  (946 lines of code) and `pages/holdings/holdingsApi.js` (935).
- **The 30 highest were read**, and each has a verdict in a comment on #671.
  None is a P1 or a P2: they are functions worth splitting, not defects.
  Paying the baseline down is the Ambulance's work (#661).

## The excess beside the count (#1232)

**The count alone missed a function that grew.** A function already above
the limit can grow and the count does not move: on 2026-11-13 the factory's
largest cyclomatic complexity went 137 → 146 (`main()` of
`train/setup/rehearsal.mjs`) while a car lowered the count 267 → 266.

**So the ratchet also holds each complexity rule's excess:** the sum, over the
functions above the limit, of how far each is above it (value − limit). It is
a row of its own beside the rule's count, `complexity:excess` and
`sonarjs/cognitive-complexity:excess`, held like a count: it may fall, never
rise, and a release into `main` leaves no slack. A function that grows from
25 to 30 adds 5 to the excess and fails the run; one split below the limit
takes its whole excess off. The row's places are the functions above the
limit, those in the files a branch changed named first.

- **Read from the lint's own messages**, each with its own limit (`has a
  complexity of 25. Maximum allowed is 20`), never from the distribution
  pass above, which may run out of time. The cognitive excess needs no
  `complexity` rule.
- **A message whose value cannot be read leaves that excess unavailable,
  never 0**: the result says so in its reason; where the baseline holds it,
  the run fails (`!! eslint · complexity:excess: not measured in this run`),
  and no update writes or lowers it.
- **A baseline that does not name the excess yet is not failed by it**: the
  run reports it with the command that writes it
  (`ratchet.mjs --update eslint`). There an absent row means "not held yet",
  where an absent count means 0; an explicit `0` is held, and kept at 0 by
  every update and the release's lowering. The first write needs no
  approval; once written, a higher value or the row's removal is a raise
  (#1704). A release's lowering never writes a row the baseline lacks.
- The factory's baseline names both from this car's cloud run. A product's
  starts holding them when its `--update` writes them.

## When the ratchet fails on ESLint

```
!! eslint · sonarjs/cognitive-complexity: 133 findings, the baseline allows 132 (+1)
      in the files this branch changed: <app>/src/pages/property/PropertyForm.js:212
```

1. **Fix the new finding.** Split the function, take the repeated body out,
   delete the unused import. `pnpm --filter @acme/app lint` prints the
   message with the score; the place is in the failure.
2. **A function that was already above the limit and grew** adds no finding,
   and raises the rule's excess (`!! eslint · complexity:excess: 3271 above
   the threshold in all, the baseline allows 3262 (+9)`), which fails the run
   where the baseline names it (#1232). A function that **crosses** the
   limit adds one finding and its excess.
3. **A finding that is not a defect** is suppressed where it is, with the
   reason in the same comment, after `--`:

   ```js
   // eslint-disable-next-line sonarjs/cognitive-complexity -- one switch over the touch events, a case each: the iOS tap standard reads it top to bottom
   const onEvent = (event) => {
   ```

   For `max-lines`, a block comment at the top of the file:
   `/* eslint-disable max-lines -- <the reason> */`. **A suppression with no
   reason is refused in review**, as an `exhaustive-deps` one is. The
   `suppressed` figure in the report shows how many there are.
4. **Never raise the baseline to make room.** `--raise --approved <link>` is
   for a first baseline, a moved pin and a changed limit (below), each with
   the CEO's approval.

A car that removes findings leaves the baseline as it is:
[the train's release lowers it](../static-analysis.md#lowering-a-baseline) (#2341).

## Running it locally

```bash
node rational-trains/ci/static/run.mjs eslint          # about 15 seconds; the result is report/static/eslint.json
node rational-trains/ci/static/ratchet.mjs             # the verdict
pnpm --filter @acme/app lint          # the same findings, with their messages
```

ESLint's findings do not depend on the machine, so a local count is the
cloud's count.

## Time

About 15 seconds locally, single-threaded. In the cloud run it is one process
beside Vitest, like the lint lane, which the new rules made a few seconds
slower. Neither is what the run waits for: Vitest takes about two minutes.
Each run's report gives the tool's seconds.

**Its limit is 240 seconds** (`LIMIT_MS` in `eslint.mjs`, #2709), not the shared
120: the runs measured in the cloud took 61 to 80.5 s
([above](#the-maintainability-index-2029)), too near it for a slow machine. On
`E2_HIGHCPU_8`, where the limits are four times as long, a run of 2026-12-24
took 193.2 s of its 960.

## Changing a rule, a limit or the plugin's version

One PR changes the config (or the pin) and the baseline together, and says
which counts moved and that the code did not: run the tool, read what
changed, and write the counts with
`node rational-trains/ci/static/ratchet.mjs --update eslint --raise --approved <link> --report report`,
the link being the CEO's approving comment, and commit them with the trailer
it prints
([A raise needs the CEO's approval](../static-analysis.md#a-raise-needs-the-ceos-approval-1704)).

The `lint` script of `<app>/package.json` and `LINT_ARGS` in
`rational-trains/ci/static/eslint.mjs` both name the files ESLint reads. They must stay the
same list, or the ratchet counts a different tree from the one the lint lane
checks.
