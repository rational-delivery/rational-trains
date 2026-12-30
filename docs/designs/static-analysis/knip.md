# Static analysis: knip (unused files, exports and dependencies)

> **Status:** built · **Issue:** #674

**Status:** ACTIVE since #674 (train 0.5.16, "Static Analysis"). The tool is
in **`enforce`** on four rules: a car that adds a file nothing imports, an
export nothing imports, a dependency nothing uses, or an import of a package
`package.json` does not list, fails its cloud test run. Since #881 it reads
the factory's own code too
([the factory's own entries](#the-factorys-own-entries-881)).

One of the tools of [Static analysis](../static-analysis.md), which has the
rules every tool follows: the baseline file, the three modes, what fails a run
and how a car lowers a baseline.

**knip reads the JSX in a `.js` file since #1230.** knip 6 alone reads such
a file only down to its first JSX expression, and half of the app's source
files are such files; the config hands knip each one with its JSX taken out
in place ("JSX in a `.js` file", below).

## What it looks for

knip starts from the app's **entry points** (where the app, a test, a script
or a deployed function begins), follows every import from there, and reports
what it never reached. It is `knip` 6.38.0, a dev dependency of `@acme/app`
pinned in the lockfile. A whole run takes about four seconds.

| rule | what it is | knip's own name for it |
|---|---|---|
| `unused-files` | a file nothing reaches from an entry point | `files` |
| `unused-exports` | an export, or an exported type, that nothing imports. Used inside its own file or not: the word `export` is then not needed | `exports`, `types` |
| `unused-dependencies` | a package of `<app>/package.json` (`<app>` is the app's folder, `RT_APP_DIR`) that nothing uses, in `dependencies` and `devDependencies` alike | `dependencies`, `devDependencies` |
| `unlisted-dependencies` | a package that is imported, or a binary a script of `package.json` calls, that `package.json` does not list | `unlisted`, `binaries` |

All four are held by the ratchet. Only `<app>` is read: the site's folder
and `tools/` are later cars (#669).

## The scope: `<app>/knip.config.mjs`

What an entry point is, what is read and what is left out are in the config,
and nowhere else. Every entry and every ignore has its reason on the line
above it. This table is the same, for reading in one place. **The config is a
module** (it was `knip.json` until #1230): a JSON file cannot hold the
compiler that lets knip read JSX. The adapter names it with `--config`.

### Entry points knip finds by itself

knip has a plugin for each tool the app uses, and each reads the project's own
files. These are **not** repeated in the config, so that a script nobody calls
any more, or a test setup file the config no longer names, becomes a finding.

| entry | found from |
|---|---|
| `src/index.js` | `index.html`, through `vite.config.mjs` (the Vite plugin) |
| every `src/**/*.test.{js,jsx}` | the `test` block of `vite.config.mjs` (the Vitest plugin) |
| `src/test/setup.js` | `test.setupFiles` there |
| `scripts/generate-doc-dates.mjs`, `generate-changelog.mjs`, `generate-docs-payload.mjs`, `generate-metric-formulas.mjs` (the generated files' writers), `verify-docs-not-bundled.mjs`, `generate-db-types.mjs` | the `scripts` of `package.json` that call them |
| `vite.config.mjs`, `eslint.config.cjs`, `tsconfig.json`, `.dependency-cruiser.cjs`, `knip.config.mjs` | each tool's plugin, as its config file |
| every file a `lazy(() => import(...))` loads, and every other `import()` | the file that holds it, now that knip reads it whole (#1230). Until then 23 such files had a line in `entry` |

**There is no service worker file to name.** `vite-plugin-pwa` writes the
worker at build time from the `workbox` block of `vite.config.mjs`; the app's
side of it is `components/PwaUpdatePrompt`, which `src/index.js` reaches.

### Entry points the config names

| entry | why |
|---|---|
| `functions/**/*.js`, without `functions/_lib/**` | Cloudflare Pages Functions. Pages deploys every file under `functions/` as a route, and nothing in `src/` imports them. `_lib/` is not a route (Pages skips a folder that starts with `_`), so its files count as used only when a route or a test imports them |
| `scripts/generate-pwa-icons.mjs`, `scripts/generate-share-cards.mjs` | run by hand (when the brand mark changes; for the share cards, #1090), as each one's header says. No script of `package.json` calls them |

### The rest of the config

| key | value | why |
|---|---|---|
| `project` | `src/**/*.{js,jsx,ts,tsx,sass,scss}`, `functions/**/*.js`, `scripts/**/*.mjs`, `*.{js,cjs,mjs}` | the app's own code, named folder by folder. A `build/`, `coverage/` or `.wrangler/` folder left by a local run is then never read, with `.gitignore` or without it. There is no `.sass` or `.scss` file today: the two are named so that one added later is read |
| `paths` | `@/*` → `src/*`, `@functions/*` → `functions/*` | the two aliases of `vite.config.mjs` that `tsconfig.json` does not carry. Without them an `@functions/...` import reads as a package nobody listed. The bare `components/x` imports resolve through `tsconfig.json`'s `baseUrl` |
| `include` | `files`, `exports`, `types`, `dependencies`, `unlisted`, `binaries` | the kinds the four rules are made of, and no other. knip's `duplicates` (a thing exported under two names), `unresolved` (an import of a file that is not there: the build fails on it; none today) and the rest are not asked for |
| `ignoreDependencies` | `jscpd`, `circle-flags` | `circle-flags` is the source of the round flags in `public/flags/`, copied by hand when a country is added (`components/CountryFlag/index.js` says how), and never imported on purpose: the app serves its own copies. `jscpd` is a static-analysis tool. `rational-trains/ci/static/jscpd.mjs` runs it, at the repository's root, which is outside this package. (`knip` never reports itself, and it reads `dependency-cruiser` as used from that tool's config file, `.dependency-cruiser.cjs`. It would say, as a hint, that a line here is no longer needed) |
| `ignoreIssues` | `src/types/database.ts`: `exports`, `types` | generated by `pnpm run types:db`. What it exports is the generator's choice |
| `compilers` | `js`: `withoutJsx` | the JSX taken out of each `.js` file in place (next section) |

**The stage adds one flag: `--no-gitignore`.** The cloud run's tree has no
`.git`, and there knip reads every `.gitignore` up to the filesystem's root.
With the flag it reads none anywhere, and `project` above says what is read.
The count is the same in a worktree and in a copy of the tree with no `.git`
(checked for the first baseline).

**No gate of the tool's own goes into the config** (`rules`, `--max-issues`):
the [ratchet](../../glossary.md#ratchet) decides.

## JSX in a `.js` file: the compiler (#1230)

**knip 6 parses a `.js` file with plain JavaScript grammar, and the parser
stops at the first JSX expression.** Of such a file it read the static imports
and exports above the first JSX, and nothing else: no `import()` anywhere, no
import or export below. It said nothing about it. A `.jsx` file is read whole,
and so is a `.js` file with no JSX. The app writes its components as `.js`:
on 2026-10-13, 221 of its 458 source files were cut short, and 206 of their
exports were never read (#674 measured it).

Until #1230 the config made up for the files by naming 23 of them in `entry`
(every file loaded only by an `import()` in such a file, and one imported below
`Layout.js`'s first JSX), and a new `lazy()` page needed its own line there.
The exports it could not make up for.

**Since #1230 the config's `compilers.js` hands knip each `.js` file with its
JSX taken out in place.** `withoutJsx` in `<app>/knip.config.mjs` parses the
file with TypeScript's parser (a pinned devDependency, the type check's own)
and turns every JSX element into an array of the expressions written inside
it: `<A x={f}>{g}</A>` reads as `[    ,f   ,g    ]`, every other character a
space and every line break kept. So:

- what knip reads is plain JavaScript, whole, and every import, `import()`
  and export is there;
- **every finding's place is the place in the file as written**, the same
  line and column. A compiler that emits code (TypeScript's
  `transpileModule`, tried first) drops blank lines and moves every place
  below the first one, which would point the ratchet's "in the files this
  branch changed" at the wrong lines;
- the names the JSX used (`<Row />`) are gone, which changes nothing: knip
  counts an import, not the use of its binding;
- a file with no `<` before a letter or a `>` is handed over as it is.

`src/test/scripts/knipConfig.test.js` holds it: the output parses with the
plain grammar for every `.js` file of `src/`, and imports, `import()` and
exports keep their line and column.

What it changed, on the tree of #1230 (after the deletions below):

| | without the compiler, with the 23 entries | with the compiler, without them |
|---|---|---|
| `unused-files` | 0 | **0**: the entries made up for the files exactly |
| `unused-dependencies`, `unlisted-dependencies` | 0, 0 | 0, 0 |
| `unused-exports` | 61 | **97**: the same 61, 32 below a first JSX, and 4 in files that were entries (an entry's exports are never reported) |
| time | about 2 s | about 4 s |

The 36 more are real and were there all along: the baseline was raised once
for them, by hand and for that rule alone (64 → 97). Renaming the components
to `.jsx` would have done the same, at the cost of touching every component
file.

## What is counted

The adapter, `rational-trains/ci/static/knip.mjs`, runs the app's own `node_modules/.bin/knip`
in `<app>` and counts one finding per thing knip reports, under the rule of its kind (the
first table). A place is the file and the line of the export; for a
dependency, its line in `<app>/package.json`. No name and no source text
is kept.

- **The adapter is also knip's reporter.** knip's own JSON reporter gives the
  findings and not how many files were read, so a run that read almost
  nothing would look like a clean one. knip is started with `--reporter
  rational-trains/ci/static/knip.mjs`, and that file's default export writes knip's counters
  beside the findings (custom reporters are a documented part of knip).
- **It throws, and the tool then reads "did not run"**, when:
  - knip exits with anything but 0 (nothing found) or 1 (something found):
    its config or a config file it loads (`vite.config.mjs`,
    `eslint.config.cjs`) is broken;
  - knip left no report, or one that is not what the reporter writes;
  - `include` no longer asks for one of the kinds the four rules are made of
    (a kind that is not looked for would read as a rule that fell to 0);
  - **knip read fewer files than `<app>/src` holds.** The adapter counts
    the `.js`, `.jsx`, `.ts` and `.tsx` files under `src/` itself (882
    today; a product that names its static scope, the files of its
    `RT_STATIC_EXTENSIONS` in its `RT_STATIC_SOURCE` folders, #879) and
    knip's own count of files (900) may not be below it. With knip
    "read nothing" is never literally no file, so a test for zero would never
    fire. **A `project` in the config that no longer covers `src/` whole
    therefore stops the tool**, and narrowing it means changing the adapter
    too: that is deliberate;
  - a list of findings is not as long as knip's counter for it.
- **A folder that opens with `:/`** in `RT_STATIC_SOURCE` counts into the
  floor from the repository's root
  ([below](#a-package-beside-the-app-2452)).
- **A kind the adapter does not know** (one added to `include`) is counted
  under its own name, `knip/<kind>`, never dropped. No baseline names it, so
  it is allowed 0 and the run fails until somebody decides.
- **`files`** (a metric): how many files knip read. Shown and recorded, never
  held.

### A package beside the app (#2452)

knip runs in the app and reads what the app's `knip.config.mjs` says;
`RT_STATIC_SOURCE=src :/packages/domain/src` raises only the floor. The
product names the sibling in the config, as a workspace of its own:

```js
export default {
  workspaces: {
    '.': { entry: ['src/index.js'], project: ['src/**/*.js'] },
    '../../packages/domain': { entry: ['src/index.js'], project: ['src/**/*.js'] },
  },
  include: ['files', 'exports', 'types', 'dependencies', 'unlisted', 'binaries'],
};
```

- **`workspaces`, not a `../../` pattern in the app's `project`:** knip 6.38.0
  reads the files of such a pattern and does not follow the imports between
  them, so it reports used files as unused.
- **A config that leaves the sibling out fails the run**, naming the floor.
  The floor is a number of files, not a list: knip's count includes the config
  files it reads, so a sibling of only a few files could be missing under it.
  Check that `files` grew by the sibling's files when you add one.

## The first baseline (2026-10-13, train branch at `05a5b5ec`)

| | |
|---|---|
| files read | 900 |
| `unused-files` | **34** |
| `unused-exports` | **65** |
| `unused-dependencies` | **14** |
| `unlisted-dependencies` | **1** |
| the run | 3.3 seconds in the cloud run, beside Vitest; 1.4 to 3 on a laptop |

Nothing was deleted (#701: no car of that train fixes a finding). Paying the
baseline down is the Ambulance train's work (#661). #674's comment has a
verdict on every file and dependency and on the 30 largest exports. The lists
below are that baseline's, kept as the record of what was there.

## Paid down (#1230, Ambulance #3)

**Every unused file and every unused or unlisted dependency is gone**, and
knip reads JSX since the same car (above):

| rule | the first baseline | after #1230 |
|---|---|---|
| `unused-files` | 34 | **0**: the 34 files below deleted, with the six scaffold folders' `package.json` pointers (`Chat`, `Dot`, `Notification`, `Timeline`, `UserAvatar`, `pages/starter`) |
| `unused-dependencies` | 14 (5 after #858) | **0**: `@mui/x-data-grid`, `@mui/x-date-pickers`, `date-fns` and `topojson-client` removed; `circle-flags` kept on purpose, in `ignoreDependencies` |
| `unlisted-dependencies` | 1 | **0**: the `format` script is gone. Nothing ran it, and over `src/` it would have rewritten most of the app to a style the code does not follow. `.prettierrc` stays, for an editor that formats on save |
| `unused-exports` | 65 (64 after #858) | **97**: the 61 still there, and the 36 knip could not read before |

Along with the files: the four tests' lines that named `HeaderView.js` and
`pages/starter/` (`doctrine/allowlist.js`, which also lowers
`KNOWN_SCAFFOLD_HITS` from 5 to 0, those two held every hit;
`chartMotionCoverage`, `iosStandard`, `scrollLockCoverage`), the lines of
`analyticsPrivacy.test.js` that named deleted files, the problem code
`form.request_failed` that only `FormItems/error/errors.js` reported, and
`upcomingFrom` and `withinDays` of `Summary/eventFeed.js`, with no caller since
#340 but their own test. The baseline file's other rules are lowered by the
train's last car (#1234); a count below its baseline fails nothing.

**Lowered since:** `unused-exports` 97 → 93, one export at a time, by the cars
that removed them (#1234, #1243, #1248, #1373); 93 → 53 by #1721 (every one
under `src/pages/`), and 53 → 0 by #1722 (the rest). Since #1722 the baseline
file no longer names `unused-exports`, so, like the other three rules, it is
allowed 0: a car that adds an export nothing imports fails its run. The 97 in
the tables above is #1230's count, kept as the record.

### The unused files

Paths are under `<app>/`. Each was checked by hand as well: every import,
`import()`, `require` and `vi.mock` of the app was read with the JSX grammar,
and none reaches these from a file that is itself reached.

- **What is left of the flatlogic scaffold, 29 files, about 2,500 lines:**
  - `src/components/Chat/{Chat,styles}.js`, `Dot/Dot.js`,
    `Notification/{Notification,styles}.js`, `Search/index.js`,
    `Timeline/{Timeline,styles}.js`, `UserAvatar/{UserAvatar,styles}.js`,
    `components/styles.js`;
  - `src/components/Header/HeaderView.js` (462 lines), the scaffold's header,
    which `Header.js` replaced. It is the only importer of `Notification` and
    `UserAvatar`. Four test files still name it (`doctrine/allowlist.js`,
    `chartMotionCoverage`, `iosStandard`, `scrollLockCoverage`): deleting it
    means deleting those lines;
  - `src/components/FormItems/`: `error/errors.js`,
    `items/{Autocomplete,DatePicker,Files,Images,Select}FormItem.js`,
    `uploaders/{FilesUploader,ImagesUploader,UploadService}.js`. The form
    items the Users form really uses (`InputFormItem`, `SwitchFormItem` and
    the others) are not here;
  - `src/pages/CRUD/Users/helpers/UsersSelectItem.js`,
    `pages/dashboard/mock.js`, `pages/dashboard/components/Table/Table.js`,
    `pages/profile/Icons/CloudIcon.js`, `pages/starter/{Starter,styles}.js`,
    `pages/user/{styles,usersField}.js`.
- **The first product's own, superseded, 2 files:** `src/pages/property/index.js` (246
  lines, the Property page before `property/Overview.js`; no route loads it)
  and `src/pages/profile/Summary/ObjectRow.js`, which only that page imports.
- **Config files, 3:** `.prettierrc.js` (Prettier reads `.prettierrc` first,
  and the two disagree), `tailwind.config.cjs` (Tailwind is not installed),
  and `postcss.config.cjs` (Vite does read it, by name, which knip cannot
  see; it has no plugins).

The four files the jscpd car suspected (`components/styles.js`,
`pages/user/styles.js`, `components/Search/index.js`, `components/Dot/Dot.js`)
are all here: knip agrees.

### The unused dependencies

- **`dependencies`, 13:** `@fullcalendar/core`, `daygrid`, `interaction`,
  `list`, `react`, `timegrid`; `@mui/x-data-grid` (named in two comments
  only); `@mui/x-date-pickers` (imported only by `DatePickerFormItem.js`,
  itself unused); `date-fns`; `react-sortablejs`; `sortablejs`;
  `react-syntax-highlighter`; `topojson-client`. None is in the bundle (Vite
  bundles what is imported), but each is installed, and a known hole in one
  of them is a finding of OSV-Scanner (#676). **Nine are gone since #858**:
  the six `@fullcalendar/*`, `react-sortablejs`, `sortablejs` and
  `react-syntax-highlighter`, with the baseline lowered from 14 to 5.
- **`devDependencies`, 1:** `circle-flags`. `components/CountryFlag/index.js`
  says why it is there: the flags in `public/flags/` were copied from it by
  hand. Nothing imports it.

### The unlisted dependency

`prettier`: the `format` script of `package.json` calls it, and no
`package.json` of the workspace lists it. `pnpm run format` works only where
Prettier happens to be installed globally.

### The unused exports

65, in 46 files. Most are a constant or a helper that is exported and used
only inside its own file. The ones that are more than the word `export`:

- **Never called at all:** `loadExchanges` and `resetExchangesForTest`
  (`pages/holdings/exchanges.js`), `fetchDividendForecastSources` and
  `setAssetBlocked` (`holdingsApi.js`), `hoverOnlySelector`
  (`styles/hover.js`), `isMeasureValue` (`metrics/registry.js`),
  `DEPOSIT_STATUSES`, `BROKER_IDS`, `FORMAT_LABELS`.
  **`loadExchanges` is the one to read:** the file's own comment says the
  database's exchange table replaces the bundled copy "when it has arrived",
  and nothing has ever called the function that fetches it. See #674's
  comment. #1721 deleted it with the other dead ones under `pages/`
  (`resetExchangesForTest`, `fetchDividendForecastSources`,
  `setAssetBlocked`, `FORMAT_LABELS`), so the bundled copy is the only one,
  and the file's comment now says so.
- **Re-exported and imported from the original instead:** `authError` and
  `doInit` (through `context/UserContext.js`), `localDateKey` and `amountIn`
  (through `metrics/index.js`), `VALUABLES_TAB_HREF` and `PROPERTY_TAB_HREF`
  (through `dashboard/streams.js`), `ageOfMoney` and `rateOf` (through
  `metrics/reference/property.js`).
- **Used in a way knip cannot see, 3:** `refusalReason`
  (`FormulaCheck/loadReference.js`), `cleanGroupName` and `cleanNote`
  (`watchlistApi.js`). A test reaches each through `vi.importActual(...)`.
  They are test seams, and the mark below is for them: `cleanGroupName` and
  `cleanNote` carry it since #1721, `refusalReason` since #1722.

**All of them are gone since #1722**, which took the 53 left outside
`src/pages/`: the never-called ones above are deleted, with `navigateTo` and
the `router/navigation.js` it lived in (a navigator stored by `App.js` that
nothing read, from the scaffold) and six wrappers of `components/Wrappers`
nothing rendered (`Tooltip`, `Paper`, `AppBar`, `CircularProgress`,
`LinearProgress`, `Radio`); the re-exports are dropped; every other name lost
the word `export`. Two that read as unused are not: the MCP Worker imports them
(the marks, below).

## The factory's own entries (#881)

In the system's own repository the app is the root, and `knip` reads the
factory's code by the root's `knip.config.mjs`: `project` is the folders of
`RT_STATIC_SOURCE` in the extensions of `RT_STATIC_EXTENSIONS`, read from
`rational-trains.product.conf` through `staticScope()`, so the config and the
adapter's floor (`SOURCE`) are one scope. `knip` 6.38.0 is a pinned
devDependency of the root, and `RT_GATES` names it.

**No entry is listed by hand.** The factory has no bundler and no `scripts`
for knip's plugins to read; it is started from about two hundred places, and
an entry knip misses reads as an unused file. The config reads each place
where a start is named:

| entries | read from |
|---|---|
| the `bin` map | `package.json`, by knip itself |
| every command outside the factory: a skill's, an instruction's, a doc's, a Cloud Build file's, the units', the watchdog's, the reviewer image's | `ci/public-paths.json`, the manifest `ci/public-paths.mjs` writes and `public-paths.test.mjs` holds against discovery ([Public paths](../public-paths.md)); its `.mjs`, `.js`, `.ts` and `.mts` paths |
| what the factory starts itself | its own starters in the scope: every `.sh` file, every executable with no extension (`train/watch/train-watch`, `tw`), each `Dockerfile`, `hooks/hooks.json` and the Orca plugin's manifest, `orca/orca-plugin.json` (#2872). Each path in one, by any of its tails (`$here/lib/timeout.mjs` is `lib/timeout.mjs`), from the root or from the starter's folder, that is a code file there |
| a helper a test runs by path | every test's text, for the files under a `test/` folder alone (`cloud-reviewer/test/bq-trap.mjs`, a fixture module such as `ci/test/fixtures/static-standin.mjs`): a source file a test only names, or reads, stays a finding, and a fixture module no test names any more is one |
| every test | `<folder>/**/*.test.<ext>` |
| each tool's config at the root | `*.config.mjs` (`eslint.factory.config.mjs` is what uses `eslint-plugin-sonarjs`) |

- **An entry's exports count** (`includeEntryExports`). A command here is a
  library too: it exports what its tests import, and an export nothing
  imports is as dead in a command as anywhere. The first product's config leaves it
  off, where an entry is a page or a script.
- **What knip cannot follow** has its reason in the config:
  `ignoreDependencies` names `eslint`, `espree`, `jscpd` and `@babel/parser`
  (loaded through `createRequire`, or run from `node_modules/.bin` by the
  static stage) and `vitest` (the product's own, resolved from its
  `package.json`); `ignoreBinaries` names the machine's commands (`flock`,
  `script`, `plutil`, `xattr`, `crontab`, `taskset`) and the cloud's and the
  reviewers' (`gcloud`, `gemini`, `codex`, `mutator`). The generated
  `types/journal.generated.d.ts` is ignored for its exports, as the first product's
  `database.ts` is.
- **A fixture tree** (a folder under a `test/fixtures/`, which a test hands
  a tool by its path: `static/crapper/repo`, `ts-ready`, `product`) is data,
  not the factory's code: every finding in `**/test/fixtures/*/**` is ignored
  (`ignoreIssues`), and its files still count in the floor. No fixture is an
  entry by a glob: a fixture module imports factory code
  (`smoke-machine.mjs` imports `train/uninstall.mjs`), and a glob would keep
  that code, and the module, alive after its last test is gone.
- **A new way to start the factory** that none of these places names (a
  path built at runtime) reads as an unused file. Name it where it is
  started (a starter, or `TYPED` in `ci/public-paths.mjs` for a spawn), never
  in `entry`.

**`unused-files` is 0, every one explained.** With tests and the `bin` map
alone the first run read 31 files as unused: 22 files of fixture trees (now
ignored as data), three fixture modules tests run by path (`car-end-gh.mjs`,
`scopeless-gh.mjs`, `static-standin.mjs`, now a test's helpers), and
six the factory starts from outside JavaScript, each now reached from its
starter: `ci/link-modules.mjs` and `lib/timeout.mjs` (`ci/local-run.sh`,
`ci/run-tests.sh`, `train/gate.sh`), `quality/record-event.mjs`
(`ci/cloud-test.sh`), `train/watch/train-cost.mjs` (`train/watch/train-watch`),
`train/watch-command.mjs` (`instructions/trains.md`, through the manifest) and
`cloud-reviewer/test/bq-trap.mjs` (run by `gate-lease-946` and
`gate-push-1196`). `ci/test/knip-config-881.test.mjs` holds the entries.

**The first baseline** is `ci/static/system-baseline/knip.json`, the counts
of the car's cloud run (approved by the owner's go on #889, D3), mode
`enforce`: on 2026-11-10, run
`2026-11-10T15-58-26Z_feat-881-knip_aa2028e_84a963`, 4.1 s, 777 files read
(the floor 773), `unused-files`, `unused-dependencies` and
`unlisted-dependencies` 0, `unused-exports` 662
(every one an export, six of them in fixture modules; the 11 types knip
found are the generated file's). The ones read by hand are names used only
in their own file, which need no `export`. Nothing was fixed: the baseline holds them, and later cars lower it.

**Lowered by #1173** (train #1174), `unused-exports` 642 → 90: the word
`export` removed from about 545 names nothing imports, and a name then used
nowhere in its file deleted. What stays is kept on purpose, each for a reader
knip cannot follow:
- a static adapter's interface (`run`, `FROM_APP`, `FROM_ROOT`, `FROM_PATH`,
  `LIMIT_MS`, `SYSTEM_ONLY`, and the reporter's `default` in
  `ci/static/knip.mjs`), which `ci/static/run.mjs` reads by name through
  `import()`, as it does the test stand-in's `run`
  (`ci/test/fixtures/static-standin.mjs`);
- a wizard step's `step`, which `train/setup/wizard.mjs` loads by its file;
- every export of a file `ci/public-paths.json` gives the kind `product`,
  `spawn`, `image` or `watchdog`, and of the product-compiled closure of
  `ci/flag-context.mjs` and `lib/system-root.mjs`: a product or an installed
  copy reaches them from outside this tree;
- `main` of `train/status/mcp-server.mjs`, which another copy of the status
  server calls through `import()`;
- what a test reaches through a computed `import()` or a child's program:
  every export of `ci/survey.mjs`, `PRODUCT_NOTE` (`ci/static/ratchet.mjs`),
  `logUrl` (`quality/testRuns.mjs`), `executionUrl`
  (`cloud-reviewer/cloud-run.mjs`), `localVersions` (`train/snapshot.mjs`),
  `bootstrapIo` (`train/setup/bootstrap.mjs`) and `carBody`
  (`train/setup/steps/95-proof.mjs`);
- every export of `cloud-reviewer/lib/check-quotes.mjs`, a review-method file
  whose bytes `lib/methodology.mjs` fingerprints (#44): a change there moves
  the method's stamp;
- the tools' config files' `default`.

## When the run fails on it

```
== static analysis: FAILED: 1 rule above the baseline, 3 ran, 3 off
   knip       enforce  2.5 s    115 findings, baseline 114 (+1), version 6.38.0
!! knip · unused-files: 35 findings, the baseline allows 34 (+1)
      in the files this branch changed: <app>/src/pages/holdings/LazyThing.js
```

`cd <app> && pnpm exec knip --no-gitignore` prints every finding with its
name. Then, by rule:

- **`unused-files`.** The file is one nothing imports. (A file loaded only
  by `import()` from a component needs nothing since #1230: knip reads it.)
  - Is it a new kind of entry point (a file a platform or a tool loads by
    name)? Add it to `entry` in `<app>/knip.config.mjs`, with the reason.
  - Otherwise it is dead: delete it, or import it.
- **`unused-exports`.** Nothing imports the export. Remove the word `export`
  when the thing is used in its own file, remove the thing when it is not.
  When it is kept on purpose, mark it (next section).
- **`unused-dependencies`.** Remove the package from `package.json`. When a
  tool outside `<app>` uses it, add it to `ignoreDependencies`, with the
  reason.
- **`unlisted-dependencies`.** Add the package to `package.json`: an import
  that resolves only because another package brought it in breaks when that
  package stops.
- **A rule you did not touch went up.** A count is of the whole app: deleting
  the last importer of a file makes that file unused, and the place is then
  in a file the branch did not change. The run says so and lists the rule's
  places.

**Do not raise the baseline** to make room for a finding.

## When it is kept on purpose

Each mark has **its reason next to it** (rule 7 of
[Static analysis](../static-analysis.md)).

- **An export a test reaches in a way knip cannot see** (through
  `vi.importActual`, or by name in a string), or a test seam: the JSDoc tag
  `@public`, on the export, with the reason.

  ```js
  /** @public a test seam: formulaCheck.test.jsx reads it through vi.importActual, which knip cannot follow */
  export const refusalReason = (error) => { /* ... */ };
  ```

  knip then never reports that export. Checked on 6.38.0: an unused export
  with the tag leaves the count.
- **A file a platform or a tool loads:** a line in `entry`, with the reason.
- **A package a tool outside `<app>` runs:** a line in
  `ignoreDependencies`, with the reason.

Do not use `ignore` for a file: it hides every finding in the file, for good.

**The exports marked today, 5** (#1721, #1722), each with its reason on it:

- `cleanGroupName`, `cleanNote` (`pages/holdings/watchlistApi.js`) and
  `refusalReason` (`components/FormulaCheck/loadReference.js`): test seams,
  read through `vi.importActual`.
- `DEPOSIT_STATUSES` (`shared/domain/property/PropertyKindLabels.js`) and
  `expenseCurrency` (`shared/domain/property/propertyMoney.js`): **the MCP Worker
  imports them.** The MCP Worker builds the app's `shared/` code into itself
  through its own `tsconfig.json` paths, and knip reads `<app>` alone, so an
  export only the MCP Worker imports reads as unused here. Before deleting an
  export of `shared/`, `metrics/` or `utils/`, search the MCP Worker's `src` for it.

## Running it locally

```bash
cd <RT_APP_DIR> && pnpm exec knip --no-gitignore   # every finding, by name, from the config

node rational-trains/ci/static/run.mjs knip                    # as the stage runs it: report/static/knip.json
node rational-trains/ci/static/ratchet.mjs                     # the verdict against the baseline
```

It needs nothing but `pnpm install`. `pnpm exec knip --no-gitignore
--trace-file <file>` says what imports a file, and `--trace-export <name>`
what imports an export. Never run `knip --fix` here: it deletes, and what it
deletes is not reviewed. Delete by hand, file by file, as #1230 did.

## Lowering the baseline

A car that deletes dead code leaves the baseline as it is:
[the train's release lowers it](../static-analysis.md#lowering-a-baseline) (#2341).

Deleting an unused file often lowers `unused-dependencies` and
`unused-exports` with it, and can raise nothing.

## What it cannot see

- **What the compiler does not cover.** JSX in a `.js` file is read since
  #1230 (above), and a `.jsx` file always was. A `.ts` or `.tsx` file is
  read by knip itself.
- **A module imported whole.** `import * as format from 'utils/format'` used
  as an object makes every export of that file count as used.
- **A name in a string, or a file read from disk.** A test that reads source
  files with `fs` does not make them used, and an export named only in a
  string is reported.
- **A test counts as a use.** A file or an export that only a test imports is
  used. (knip's `--production` leaves the tests out. It is not what the stage
  runs: test helpers would then all read as unused.)
- **A package knip uses itself.** `sass` is a devDependency with no `.scss`
  file to compile, and knip does not report it, because its own Sass support
  switches on when the package is there. `@vite-pwa/assets-generator` is not
  reported either, as an optional peer of `vite-plugin-pwa`; nothing calls it.
- **Only `<app>`.** Not the site's folder, not `tools/`, not the Supabase
  functions.
- **Counts, not identities** (as every tool here): one dead file deleted and
  another added is the same number.
- **A config that shows it less** (a wider `entry`, an `ignore`) lowers the
  count without removing dead code. An entry point's exports are never
  reported, so every line added to `entry` hides that file's exports too. The
  config is a file in the diff, named after the tool.

## Moving the pin

One PR changes `knip`'s version in `<app>/package.json` and this baseline
together ([Static analysis](../static-analysis.md#versions-and-moving-a-pin)).
A new version can find entry points differently, so the count moves with no
change to the code: the PR says so and writes it with `--raise --approved <link>`
([A raise needs the CEO's approval](../static-analysis.md#a-raise-needs-the-ceos-approval-1704)). A version
that reads JSX in `.js` files by itself makes the compiler unnecessary: run
the stage with and without `compilers` and compare the counts, which should
not move. The adapter reads `report`, `issues`, `counters` and
`options` from what knip hands a reporter, and throws when the counters and
the lists disagree.
