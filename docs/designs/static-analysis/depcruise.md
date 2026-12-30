# Static analysis: dependency-cruiser (import cycles and module boundaries)

> **Status:** built · **Issue:** #677

**Status:** ACTIVE since #677 (train 0.5.16, "Static Analysis"). The tool is
in **`enforce`** on its six rules (the first four and, since #1235, two for the
layers of `src/shared/`) and on one count of the adapter's own: a car that adds
an import cycle, or an import across one of the boundaries, fails its cloud
test run.

One of the tools of [Static analysis](../static-analysis.md), which has the
rules every tool follows: the baseline file, the three modes, what fails a run
and how a car lowers a baseline.

## What it looks for

Which file imports which, in `<app>/src` (`<app>` is the app's folder, `RT_APP_DIR`), and four things about that
(the owner, 2026-10-13: all four, as counts), joined since #1235 by the two rules
for `src/shared/` below:

| rule | what it finds | why it matters |
|---|---|---|
| `import-cycle` | an import that is part of a cycle: the file it imports leads back, by imports, to the file it is in | files in a cycle cannot be read, tested or moved one at a time, and whether such code even starts can depend on which of them is imported first |
| `cross-page-import` | a file of `pages/<a>/` imports a file from inside `pages/<b>/` | what two pages share lives outside both. A page that reaches into another cannot change without that one |
| `component-in-utils-or-metrics` | a file of `utils/` or `metrics/` imports a React component: anything from `components/` or `pages/`, or any `.jsx` or `.tsx` file | the arithmetic and the helpers stay usable, and testable, without the screen |
| `import-from-test` | a file outside `src/test/` imports from `src/test/` | test code does not go into the bundle |

**And one count that is the adapter's own, held like the rules:**

| rule | what it finds | why it matters |
|---|---|---|
| `import-not-followed` | an import of the app's own code by Vite's `@/` name for `src` (`@/pages/b/x`) | the build follows that name and this tool cannot, so no rule of the config sees such an import. Uncounted, it would be a way past every one of them |

**And two that hold the layers of `src/shared/`** (#1235, train 0.5.23, "One
Dialog"), each allowed 0: neither is named in the baseline. The whole of it is
on Shared code (the first product's page `shared-code.md`).

| rule | what it finds | why it matters |
|---|---|---|
| `shared-imports-pages` | a file of `src/shared/` imports a file of `src/pages/` | what pages share lives below them. A shared module that imports a page is a cross-page import that `cross-page-import` does not count, so a move could lower that count while the layering got worse |
| `domain-imports-ui` | a file of `src/shared/domain/` imports React, MUI or Emotion, a file of `shared/ui/`, `shared/charts/`, `components/`, `context/` or `hooks/`, or any `.jsx` or `.tsx` file | the rules and figures stay pure: usable, and testable, without the screen |

The adapter counts them as it counts any rule of the config.

## Where the rules come from (#882)

**From the product's own config, never from the core** (#842). The adapter
reads the names of the config's `forbidden` list, in its order
(`ruleNames` in `rational-trains/ci/static/depcruise.mjs`), and the core
names no rule of any product. Until #882 it held the first product's six in a list of its
own, `RULES`.

- **A rule added to the config counts** from the next run, with no change to
  the core: it has a row in the result, 0 when it found nothing, and a rule
  the baseline does not name is allowed 0.
- **A run must have applied every rule the config names.** The report's
  `summary.ruleSetUsed.forbidden` is checked against the config: a rule the
  report lacks makes the tool **did not run**, never a count of 0.
- **A rule lost from the config is said, not read as 0.** A rule the tool's
  baseline names (held or report-only) that the run did not apply makes the
  tool **did not run**, naming it: the change that takes a rule out of the
  config takes it out of the baseline too, in the same diff, the one lowering a
  car makes (#2341). A
  rule held at 0 is named in no baseline: taking it out is a change to the
  config alone, in the diff a reviewer reads.
- **The applied rules are the report's `ruleSetUsed`** (#973): the
  `forbidden` list's and the `required` list's names, and `not-in-allowed`
  when the config has an `allowed` list, at its `allowedSeverity`. A
  baseline may hold any of them.
- **Every applied rule has its row**, and so has `import-not-followed`: a
  scorecard reads a 0, never an empty cell.

The first product's config gives the same six as before, in the same order:
`import-cycle`, `cross-page-import`, `component-in-utils-or-metrics`,
`shared-imports-pages`, `domain-imports-ui` and `import-from-test`.
`rational-trains/ci/test/depcruise.test.mjs` holds them as a fixture: the
reader gives them, a report without any one of them is refused, and, where
the checkout holds `<app>/.dependency-cruiser.cjs`, the real config still
reads as them.

## The factory's own rules (#882)

This repository cruises its own code, `RT_STATIC_SOURCE`'s folders, by the
root's `.dependency-cruiser.cjs`, with `dependency-cruiser` 18.4.0 a pinned
devDependency of the root and TypeScript 5.9.3 its parser. Its baseline is
`ci/static/system-baseline/depcruise.json`, in `enforce`, and `RT_GATES`
names `depcruise`.

| rule | what it finds |
|---|---|
| `import-cycle` | an import that is part of a cycle, counted as above |
| `import-from-test` | a file outside every `test/` folder that imports from one |
| `lib-stays-below` | a file of `lib/` that imports one of `train/`, `quality/`, `ci/`, `cloud-reviewer/` or `move/`, outside the listed debt (#2122) |
| `reviewers-not-queue` | a file of `cloud-reviewer/`, its `test/` left out, that imports `train/release-queue.mjs` or a `train/queue-*.mjs` (#2122) |

- **Two trees are left out** (`exclude`): a tree under a test's
  `fixtures/<name>/` is another product's, read as data (as knip leaves it,
  #881), and a path above the root is the first product's file a test reads
  only where the system is its `rational-trains/` (`ci/test/e2e.test.mjs`'s
  `tools/qa/`); either would be an import of the app's own the tool cannot
  follow.
- **One module name is left out** (`exclude`, `^orca$`): Orca gives its plugin's panel a
  module named `orca` (#2873), and unfollowed it would read as the folder `orca/`. The
  folder's own files are cruised.
- No boundary rule of the first product's applies: the factory has no `pages/` and no
  `shared/`. Its own two boundaries are the last two rows, both `error` and
  allowed 0: the baseline names neither.
- **`lib/`'s debt is a list of pairs** (`LIB_DEBT` in the config, #2120): this
  importer from that module, each with its reason. A new importer of a listed
  module is a finding, and so is a new upward import in a listed file. One rule
  cannot pair the two ends, so each importer has an entry of its own under the
  one name; the adapter reads the name once and counts them together. A pair
  no longer imported leaves the list: `ci/test/lib-stays-below-2120.test.mjs`,
  which reads the same list, fails on it.
- **One upward import no scanner sees:** `lib/files.mjs` loads
  `train/watch/schedule-line.mjs`, a public path, by
  `createRequire(import.meta.url)(…)` on call. The rule does not count it and
  the list does not name it. `lib/config.mjs`'s `require()` of
  `train/release-files.mjs` is seen, and is in the list.
- **The first count, 2026-11-10:** 732 files, 7,067 imports, 0 unresolved;
  `import-cycle` **46**, `import-from-test` 0. The cycles run through
  `train/settings.mjs`, `quality/statuses.mjs`, `quality/reviews.mjs` and
  `lib/skills.mjs`; paying them down is a car of its own.
- **The hub edges cut, #1170:** `import-cycle` **4**. Each shared piece moved
  to a module that imports none of its importers (`lib/tokens.mjs`,
  `lib/front-matter.mjs`, `quality/journal-statuses.mjs`,
  `ci/static/context.mjs`; `SYSTEM_REPO` to `lib/system-root.mjs`,
  `CHANGE_KINDS` to `train/version-words.mjs`), the old module re-exporting
  it. Two pairs are left: `cloud-reviewer/claude-pr.mjs` ↔
  `cloud-reviewer/lib/local-review.mjs` (the agentic run lives in the
  command's file) and `ci/static/run.mjs` ↔ `ci/survey.mjs` (the stage's
  command starts a survey's cloud pass).

It is `dependency-cruiser` 18.4.0, a dev dependency of `@acme/app` pinned in
the lockfile. It reads every file with TypeScript's parser (5.9.3, pinned the
same way) and builds the graph of imports.

## The config: `<app>/.dependency-cruiser.cjs`

The six rules are in the config, each with its name and a one-line comment,
and nowhere else. The adapter adds only where the report goes.

| option | value | why |
|---|---|---|
| `parser` | `tsc` | every file is read by TypeScript's parser. The tool's default (acorn) cannot read JSX in a `.js` file, which is most of this app; it then falls back, silently, to a parser that guesses. On the first run that parser took the words "import a broker statement from Overview", on the Holdings page, for an import |
| `tsConfig` | `tsconfig.json` | the bare imports (`components/x`, `utils/y`) resolve through its `baseUrl`, as they do for `tsc` and for Vite's aliases |
| `doNotFollow` | `node_modules` | a package is named in the graph and not read: the rules are about the app's own files |
| `enhancedResolveOptions` | the app's extensions, and `exports` | so that `./x` finds `x.jsx`, and a package that names its files only in `exports` (uuid, `@dicebear/styles`) is found |

**No gate of the tool's own is used:** the adapter asks for the JSON report,
which exits 0 whatever it found. The [ratchet](../../glossary.md#ratchet) decides. A rule's severity
(`error` for a cycle, a test import and the two rules for `src/shared/`, `warn`
for `cross-page-import` and `component-in-utils-or-metrics`) is a label in the
result and changes no verdict: all six are held alike.
dependency-cruiser's own known-violations file (`--baseline`,
`--ignore-known`) is not used either: the baseline is
`rational-trains/ci/static/baseline/depcruise.json`, like every tool's.

## What is counted

The adapter, `rational-trains/ci/static/depcruise.mjs`, runs the app's own
`node_modules/.bin/depcruise` over the static scope's folders in `<app>` and reads its
JSON report: `depcruise src` while the product names no `RT_STATIC_SOURCE` (#879,
[the static scope](../static-analysis.md#the-static-scope-879)). The folders go whole,
never as globs: a glob argument skips the config's `exclude` and `doNotFollow`, so the
config, not `RT_STATIC_EXTENSIONS`, narrows the kinds of file.

- **One finding is one import:** a pair of files, the one that imports and the
  one that is imported, under one rule. A file that names the same other file
  twice (a static import and an `import()`, or `./x` and `pages/a/x`) is one
  finding, not two.
- **Its place is the importing file, at the line of the import.** That is the
  file a car edits to add one, so when a rule is above its baseline the ratchet
  names it among the files the branch changed.
- **An `import()` is an import like any other,** for every rule: the route
  warm-up's `import('../pages/holdings')` is `utils/` importing a page.
- **An `import type` counts too** (none is in the app today). A cycle made
  only of type imports does nothing at run time. When the app's TypeScript
  reaches one, leaving such cycles out is a decided change to the rule
  (dependency-cruiser's `viaOnly: { dependencyTypesNot: ['type-only'] }`, and
  then a cycle counted by the adapter itself), written in a PR of its own.
- **A JSDoc type** (`@typedef {import('../holdings/x').T}`) **is not an
  import** and is not seen.
- **An import by the `@/` name is its own finding,** `import-not-followed`,
  at the importing file: the tool could not follow it, so it is under none of
  the rules, whatever it imports. The app writes its imports by a relative or
  a bare name (`../x`, `components/x`). The one scaffold file that did not
  went with the scaffold (#1230), and the count is 0: it is not named in the
  baseline, so it is allowed 0.
- **Three figures are metrics, shown and never held:** `modules` (the app's
  files that were read), `imports`, and `unresolved` (every import the tool
  could not follow, below).

### A package beside the app (#2452)

A folder of `RT_STATIC_SOURCE` that opens with `:/` is cruised with the app's,
as `../../packages/domain/src` from the app's folder. Its modules count as the
product's own (`modules`, `imports`, `unresolved`), an import from one root
into the other is followed, and a cycle through both is counted. The tool's
report names the sibling's files as `../../…`; the adapter's places are paths
from the repository's root.

**A config whose `exclude` drops `../` drops the sibling**, so a sibling with
no module cruised fails the run, naming the folder. An import of the sibling by
its package's name is followed where the package manager links it into the
app's `node_modules`; one that is not linked is counted in `unresolved`.

### How a cycle is counted

**Not as "a cycle".** Three files that import each other in two circles have
no one number of cycles, and the tool's own list is no better: it finds one
circle per import and then lists each circle once, so which circles it shows
depends on the order it walked the files in.

So the count is of **imports that are part of a cycle**. An import is part of
one when the file it imports leads back, by imports, to the file it is in.
That is a fact about that import alone: it is the same whatever order the
files or their imports are read in, on any machine. The adapter reads it from
the mark the tool puts on each import, never from the tool's list.

- A circle of two files is **2**; of three files, **3**.
- **An import that closes or joins a circle raises the count by at least 1,**
  and usually by more: every import along the new circle now counts.
- **No added import lowers it.** Only taking an import out does.
- Putting the imports of a file in another order changes nothing (checked: the
  count stayed 6).

For the tree of the first baseline the tool's summary and its `err` report
said "3", the count of circles it happened to list. The ratchet's number for
the same tree was **6**. Since #1231 both are 0.

## The first baseline (2026-10-13, train branch at `0c61cc71`)

| | |
|---|---|
| files read | 890 (4,633 imports) |
| `import-cycle` | **6** imports, in 2 groups of files |
| `cross-page-import` | **224** imports: 73 files import 76 files of another page |
| `component-in-utils-or-metrics` | **17** imports, from 6 files |
| `import-from-test` | **0**. It is not named in the baseline, and a rule that is not named is allowed 0 |
| `import-not-followed` | **1**: `components/FormItems/uploaders/UploadService.js` imports `@/config` |
| `unresolved` (a metric) | 4: that one and three more, below |
| the cruise | 4 to 16 seconds on a shared machine |

Nothing was fixed (#701: no car of that train fixes a finding). Paying the
baseline down is the Ambulance train's work (#661). #677's comment has a
verdict on every cycle, on the 17 and on the 30 most imported files of
another page.

## Lowered after Shared Ground (2026-10-21, #1243)

The train that moved the shared code into `src/shared/` (#1251) paid the
boundary rules down, and its last car lowered the baseline to what the train
branch measured: `cross-page-import` **221 → 23** and
`component-in-utils-or-metrics` **17 → 12**. The tables in this page are the
first baseline's, kept as the record of where the findings were.

## The module graph, at folder level

dependency-cruiser's own Mermaid output, each folder of `src` as one node and
`src/test` left out. An arrow is "imports from".

```mermaid
flowchart LR

subgraph 0["src"]
1["components"]
2["config.js"]
3["content"]
4["context"]
5["flags"]
6["hooks"]
7["images"]
8["index.js"]
9["metrics"]
A["pages"]
B["router"]
C["styles"]
D["themes"]
E["types"]
F["utils"]
end
1-->4
1-->6
1-->A
1-->F
1-->C
1-->5
1-->B
1-->3
1-->9
1-->D
4-->1
4-->6
4-->A
4-->F
4-->2
4-->9
4-->D
5-->F
6-->4
6-->A
6-->F
6-->C
8-->2
8-->1
8-->4
8-->5
8-->F
A-->F
A-->1
A-->C
A-->2
A-->4
A-->D
A-->7
A-->9
A-->5
A-->6
D-->C
F-->A
F-->1
F-->6
F-->5
```

- **`metrics` imports nothing of the app,** and `styles`, `content` and
  `types` neither: they are the bottom of the graph.
- **`utils` → `pages` and `utils` → `components`** are the 17 imports of
  `component-in-utils-or-metrics`.
- **`components`, `context`, `hooks` and `pages` all import each other.** No
  rule holds that today: the config's rules are the decided ones, and another
  is a decision.

### The pages, one against another

Every arrow here is `cross-page-import`: the 224 imports, as 30 pairs of
pages.

```mermaid
flowchart LR

subgraph 0["src"]
subgraph 1["pages"]
2["CRUD"]
3["dashboard"]
4["error"]
5["library"]
6["login"]
7["summary"]
8["profile"]
9["property"]
A["reset"]
B["holdings"]
C["starter"]
D["user"]
E["valuables"]
F["verify"]
end
end
3-->B
3-->7
3-->9
3-->E
3-->8
7-->8
7-->9
7-->B
7-->E
7-->3
8-->9
8-->B
8-->E
8-->3
9-->B
9-->7
9-->8
9-->3
A-->6
B-->8
B-->3
B-->7
D-->7
D-->B
E-->7
E-->9
E-->B
E-->8
E-->3
F-->6
```

**To draw them again** (in `<app>`; quote the patterns):

```bash
pnpm exec depcruise src --output-type mermaid --include-only '^src/' --exclude '^src/test/' --collapse '^src/[^/]+'
pnpm exec depcruise src/pages --output-type mermaid --include-only '^src/pages/' --collapse '^src/pages/[^/]+'
```

## The cycles: none since #1231

`import-cycle` counts **0**. The first baseline held six imports in two
groups of files, and car #1231 (train 0.5.22) took them out without changing
what runs. Paths are under `<app>/src/`.

**1. `pages/property/`: three files, four imports, two circles.** The
circles were `propertyAdapter` ⇄ `monthLedger`, and `propertyAdapter` →
`rentTax` → `monthLedger` → `propertyAdapter`. Both went through one import:
`monthLedger.js` read the constant `RYCZALT_TAX` (the law's bands) from
`propertyAdapter.js`, which imports `monthLedger.js` for its table of months.

- The constant is now in **`shared/domain/ryczaltTax.js`**, the home of a
  pure money or tax constant (the owner's layout ruling, 2026-10-20:
  `src/shared/{domain,ui,charts}`). `propertyAdapter.js`, `monthLedger.js`,
  `rentReceipts.js` and the tests read it from there.
- It had worked only because every use across the circle was inside a
  function, and because `rentTax.js`'s `export const ryczaltOn =
  ryczaltOnRevenue` reads a `function` declaration of `monthLedger.js`: as a
  `const` arrow there it would have failed at load whenever `monthLedger.js`
  was the first of the three imported. With no circle, nothing depends on that.

**2. `components/Layout/components/`: two files, two imports.**
`DisplayCurrencyPicker.js` loads `CurrencyChooser.js` by an `import()`, a
chunk of its own with the flags, and the chooser imported the picker back
for `CurrencyLine` and `useCurrencyEntries`.

- Those two (and `currencyName`, which only they use) are now in
  **`currencyEntries.js`** beside them. Both files import it, the chooser
  never imports the picker, and the chunk is as it was.

A cycle that appears again fails the run (the ratchet holds the count; this
train's last car lowers the baseline to 0). "When the run fails on it", below,
says how to find the import that points backwards.

## Where the boundary findings are

**`cross-page-import`, 224.** Most are one thing: the code of a section that
other sections need was written inside that section's page folder.

| imported from | imports | the most imported files |
|---|---|---|
| `pages/holdings/` | 87 | `chartWindow.js` (15 files import it), `data.js` (11), `ChartTooltip.js` (6), `LoadState.js`, `deriveHoldings.js`, `styles.js` (5 each) |
| `pages/summary/` | 44 | `LedgerFigures.js` (20), `primitives.js` (5), `returnMode.js` (4) |
| `pages/profile/` | 26 | `Summary/assets.js`, `Summary/rate.js` (5 each), `Summary/WideDrop.js`, `Summary/inflation.js` (4 each) |
| `pages/property/` | 22 | `rentTax.js` (7), `propertyMoney.js` (6) |
| `pages/valuables/` | 21 | `model.js` (5), `launch.js` (4) |
| `pages/dashboard/` | 14 | `components/StreamCard/Tile.js` (6) |
| `pages/login/` | 10 | the sign-in screen's frame, which `reset/` and `verify/` reuse (5 each) |

- **The page that imports most is the summary page** (`pages/summary/`, 64): it is
  the page of all three streams, so it reads each stream's model and opens
  each stream's own dialogs.
- **Then the dashboard** (46), for the same reason.
- **The two graphs above say where a split would cut:** `holdings/` holds
  the chart frame, the tooltip, the load states and the holdings model that
  every section uses, and `summary/` holds the ledger's figures that every
  Overview prints.

**`component-in-utils-or-metrics`, 17**, all from `utils/`; `metrics/` has
none.

| file | imports | what they are |
|---|---|---|
| `utils/routePrefetch.js` | 9 | an `import()` of each product page, to warm its chunk into the cache. Deliberate: it is the same `import()` the router calls |
| `utils/ownedStreams.js` | 3 | the three sections' caches (`propertyCache.js`, `holdingsCache.js`, `valuablesCache.js`), which are not components and live in `pages/` |
| `utils/faqContent.js` | 2 | two constants that live in `pages/` (`import/brokers.js`, `valuables/launch.js`) |
| `utils/currency/fxHistoryStore.js` | 1 | `pages/holdings/holdingsApi.js`, a data call |
| `utils/offline.js` | 1 | `components/Snackbar`, to show the "no connection" message |
| `utils/sessionEnd.js` | 1 | `components/PwaUpdatePrompt/updateSignal.js`, a signal and not a component |

The rule reads folders, not code: it cannot tell a component from a constant
that lives beside one. Seven of the 17 are such files. That is the rule doing
its work all the same: a helper that needs a file from a page folder says the
file is in the wrong folder.

## When the run fails on it

```
== static analysis: FAILED: 1 rule above the baseline, …
   depcruise  enforce  7.9 s    248 findings, baseline 247 (+1), version 18.4.0, typescript 5.9.3
!! depcruise · cross-page-import: 225 findings, the baseline allows 224 (+1)
      in the files this branch changed: <app>/src/pages/library/LibraryIndexPage.js:1
```

That is one line added to a page: `import { formatCet } from
'../holdings/format';`.

1. **See every finding, with both ends.** `pnpm exec depcruise src
   --output-type err` in `<app>` prints each import a rule found, and for a
   cycle the whole circle. (That command exits with the number of `error`
   findings, 0 since #1231. It is the tool's own gate, which the stage does not
   use.)
2. **Take the import out**, by rule:
   - **`cross-page-import`:** move what the two pages share out of `pages/`:
     a component to `components/`, a figure to `metrics/`, a helper to
     `utils/`, a hook to `hooks/`. Then both pages import it from there.
   - **`import-cycle`:** find the import that points "backwards" and move
     what it needs into a file both sides can import. It is often one
     constant or one small function.
   - **`component-in-utils-or-metrics`:** the helper is not a helper if it
     needs the screen. Hand it what it needs as an argument, or move it next
     to the component that uses it.
   - **`import-from-test`:** move the shared piece out of `src/test/`. There
     is no case for the reverse.
   - **`import-not-followed`:** write the import by its relative name, or by
     its bare one where the file is in a folder of `src` (`'../b/x'` or
     `'pages/b/x'`, not `'@/pages/b/x'`). The rules then read it like any
     other.
3. **Do not raise the baseline** to make room for an import.

**The count of `import-cycle` can rise by more than the imports added:** one
import that joins two files already tied to others makes every import along
the new circle count. In a check, one line added to `propertyMoney.js` took
the count from 6 to 9. Taking that line out again is still the whole fix.

## When the import is deliberate

There is no comment in the code that hides an import from the tool. An import
that is the design is written into its rule, in the config, **with the reason
beside it** (rule 7 of [Static analysis](../static-analysis.md)):

```js
{
  name: 'cross-page-import',
  from: { path: '^src/pages/([^/]+)/' },
  to: {
    path: '^src/pages/[^/]+/',
    // reset/ and verify/ are steps of the sign-in screen and wear its frame: one feature in three folders.
    pathNot: ['^src/pages/$1/', '^src/pages/login/'],
  },
}
```

That takes those imports out of the count for good, later ones of the same
kind included, so it is a decision, and the PR that makes it lowers the
baseline by the same number. A `pathNot` without a reason is the thing rule 7
exists to catch.

None is in the first product's config today (the factory's own holds
[`lib/`'s debt](#the-factorys-own-rules-882)): the first baseline holds what was there,
excepted nothing, and judged it in #677's comment.

## Running it locally

```bash
cd <RT_APP_DIR> && pnpm exec depcruise src --output-type err     # every finding, and each cycle's circle
cd <RT_APP_DIR> && pnpm exec depcruise src --output-type err --focus '^src/pages/property/'   # one folder and its neighbours

node rational-trains/ci/static/run.mjs depcruise         # as the stage runs it: report/static/depcruise.json
node rational-trains/ci/static/ratchet.mjs               # the verdict against the baseline
```

It needs nothing but `pnpm install`. The local count and the cloud's are the
same number: the same tool over the same files (checked for the first
baseline, and in a copy of the tree with no `.git`).

## Lowering the baseline

A car that takes imports out leaves the baseline as it is:
[the train's release lowers it](../static-analysis.md#lowering-a-baseline) (#2341).

## When it says "did not run"

The adapter refuses to count a cruise it cannot trust, and the tool then reads
as **did not run**, in red, with the reason. On a car's run it fails nothing
(a release fails without an enforced tool's result), and for as long as it
lasts nothing holds its rules.

| the reason says | what happened |
|---|---|
| `depcruise exited N` | the cruise itself failed: a config that is not JavaScript, a folder that is not there. The reason gives the command that shows why |
| `was not told to read the files with TypeScript's parser`, or `did not find TypeScript` | `parser: 'tsc'` left the config, or TypeScript is not installed. The count would be the guessing parser's |
| `ran without the rule …` | the report did not apply a rule the config names: the tool read another config, or one whose rule it did not take |
| `baseline holds the rule …, which … no longer names` | a rule the baseline holds is gone from the config, or renamed. It would count 0 from then on, and somebody would lower the baseline to it: take it out of the baseline in the same change, or put it back |
| `names no rule in its forbidden list` | the config has no `forbidden` list, or an empty one: the cruise would hold nothing |
| `could not follow N imports of the app's own files` | the tool no longer resolves the app's imports (`tsconfig.json`'s `baseUrl`, or the extensions). Every import it cannot follow is one no rule saw |
| `cruised no file of <app>/src` | the config excludes the source, or the folder moved |
| `cruised no file of packages/domain/src: check exclude` | the config's `exclude` drops a folder beside the app (`../`) |
| `reports a finding of a kind this adapter does not count` | a rule about folders or reachability was added to the config. The adapter counts imports and files |
| `disagrees with itself` | the report's summary lists a finding its list of imports does not have: a report that was cut short |

## What it cannot see

- **Three imports it cannot follow** (`unresolved`):
  - `virtual:pwa-register/react`, a name the build makes, and two tests'
    `@functions/…` (the Pages Functions, outside `src`). No rule is about
    them, and they are only counted in the metric.
  - An import by Vite's `@` name for `src`, which `tsconfig.json` has no path
    for, is the app's own file, so it is a finding of `import-not-followed`,
    allowed 0: one fails the run. The one there was, `@/config` in the
    scaffold's `UploadService.js`, went with that file (#1230). Teaching the
    tool the name is one line in `tsconfig.json` (`"paths": { "@/*": ["*"] }`);
    with it, the rule could go.
  - An import of the app's own file by a relative or a bare name that cannot
    be followed is neither: it stops the run ("did not run", above). A bare
    name is the app's own when it begins with a name under a cruised folder
    (`components/x`) or with a cruised folder itself (`train/b`, cruising
    `lib` and `train`, #973).
- **A JSDoc type import**, as above: `rentTax.js` names two types of
  `pages/holdings/` that way, and neither is counted.
- **What a file does with an import.** A cycle that works and a cycle that
  fails at load are the same finding.
- **Only `<app>/src`.** Not the site's folder, not `tools/`, not the Supabase
  functions, not `<app>/functions`.
- **Counts, not identities** (as every tool here): one import taken out and
  another added under the same rule is the same number.
- **A config that shows it less** (an `exclude`, a `pathNot`) lowers a count
  without removing an import. The config is a file in the diff, named after
  the tool, and that is where a reviewer looks.

## Moving the pin

One PR changes `dependency-cruiser`'s version (or TypeScript's, whose parser
it uses) in `<app>/package.json` and this baseline together
([Static analysis](../static-analysis.md#versions-and-moving-a-pin)). A new
version can resolve or parse differently, so a count can move with no change
to the code: the PR says so and writes it with `--raise --approved <link>`,
the CEO's approving comment
([A raise needs the CEO's approval](../static-analysis.md#a-raise-needs-the-ceos-approval-1704)). The adapter reads
`modules[].source`, `modules[].dependencies[]` (`module`, `resolved`,
`couldNotResolve`, `rules`) and `summary` (`violations`, `optionsUsed.parser`,
`ruleSetUsed`'s `forbidden`, `required`, `allowed` and `allowedSeverity`,
`environment.transpilersFound`, `totalCruised`) from
the JSON report, and `forbidden[].name` from the config, and throws when one is
missing.
