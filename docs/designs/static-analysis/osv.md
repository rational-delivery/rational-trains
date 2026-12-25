# Static analysis: OSV-Scanner (vulnerable dependencies)

> **Status:** built · **Issue:** #676

**Status:** ACTIVE since #676 (train 0.5.16), in `enforce`. OSV-Scanner 2.6.0
asks the OSV database about every package of `pnpm-lock.yaml` and about the
packages the Supabase functions import, in every cloud test run.

One of the tools of [Static analysis](../static-analysis.md), which has the
rules every tool follows: the baseline file, the three modes, what fails a run
and how a car lowers a baseline. This page has what is OSV's own.

## What it looks for

A package, at the version the first product uses, that has a published vulnerability: an
advisory in the [OSV database](https://osv.dev), which gathers GitHub's
advisories, the CVE records and the registries' own reports of malicious
packages.

It complements Dependabot in two ways. It runs **inside the car, before the
merge**. And it sees the **Supabase functions' imports**, which are in no lockfile:
Deno fetches whatever an `import` names.

**It knows which package and which version, and nothing about how the package
is used.** A vulnerability in a build tool and one in code that runs in a
reader's browser look the same to it. So each finding is read once, by a
person: [the first run](#the-first-run) below.

## The files

| file | what it is |
|---|---|
| `osv-scanner.toml` | the suppressions, each with its reason and the day it stops; a repository with none has no suppressions and is scanned all the same (#2007) |
| `rational-trains/ci/static/osv.mjs` | the adapter: lists the Supabase functions' imports, starts the scanner, applies the suppressions and counts |
| `rational-trains/ci/static/baseline/osv.json` | the mode and the count allowed per rule |
| `rational-trains/ci/test/osv.test.mjs` | its tests, on a stand-in scanner |

## Where it runs

**Only in the runner image** (`rational-trains/ci/test-runner.Dockerfile`, #670): OSV-Scanner
is one binary and not an npm package. Its numbers come from a cloud run.

- **OSV-Scanner 2.6.0**, as `osv-scanner` on the `PATH`, checked against its
  release's SHA-256 when the image is built.
- **It needs the network:** it sends the packages' names and versions to
  `api.osv.dev` and gets the advisories back. Nothing else leaves the run.
- About **2 seconds** of a cloud run, of its 120.

## What is checked

**`pnpm-lock.yaml`**, the workspace's one lockfile: every package of the app,
the marketing site, the sign-in mails and their tools, 1,325 on the first run.
The scanner reads the file itself. An npm product's **`package-lock.json`** is
read the same way (#1753), each finding placed on its package's line there;
which lockfile is the root's is the product adapter's answer
(`rational-trains/lib/seams/product-adapter.mjs`, #1935), and the parser is
picked by the format the adapter declares for it (`pnpm-lock`, `npm-lock`:
`npm-shrinkwrap.json` is read as `package-lock.json` is). Its `FROM_ROOT` is
the declared adapter's lockfiles, wherever the declaration puts them
(`frontend/package-lock.json`), and the JS adapter's where none is declared; a
declaration that cannot be read leaves it empty, so the tool applies and fails
with that declaration's error (#2339). With none of them, the tool is **not applicable** (`the repository has no
pnpm-lock.yaml or package-lock.json or npm-shrinkwrap.json or yarn.lock`),
which fails nothing. So is a lockfile the adapter keeps from OSV (`yarn.lock`,
`osv: false`), one of a format with no parser here, and `RT_PRODUCT_ADAPTER=none`,
each with its reason. A malformed lockfile of a format it reads fails; with
both `pnpm-lock.yaml` and `package-lock.json`, it did not run.

**The Supabase functions' imports.** The adapter reads every source and JSON file
under the folders `RT_IMPORT_ROOTS` names in `rational-trains.product.conf`
(#1596; unset, the first product's `supabase/functions/` and `functions/`; `none`, no
folder; set in the environment of a cloud run, it reaches the build, #1633) (not `node_modules`) and lists the
packages named the way Deno names one:

| the import | what it names |
|---|---|
| `npm:zod@3.23.8`, `npm:@scope/pkg@1.2.3/sub/path` | an npm package |
| `https://esm.sh/@supabase/supabase-js@2.45.4`, also behind `v135/`, `stable/` or `*`, and the packages of `?deps=` | an npm package |
| `jsr:@std/path@1.0.6`, `https://esm.sh/jsr/@std/path@1.0.6` | a JSR package |
| `https://esm.sh/gh/owner/repo@tag`, and a URL of any other host in an import's place (`https://deno.land/std@0.224.0/…`) | code of no registry |

- The three named forms are found **wherever they stand as a quoted text**: an
  `import`, an `export … from`, a dynamic `import()`, a value of an import map
  in `deno.json`. So a quoted `'npm:…'` in a comment is counted too. That is
  the safe side: nothing that is an import is missed.
- **An import the code puts together at run time is found too, and held**
  (#958). It cannot be looked up, so it is an `unpinned-import`, never left
  out and never handed to the scanner. Two forms are read:
  - a registry with no package after it, as a whole quoted text:
    `import('npm:' + name)`, `'jsr:' + name`, `'https://esm.sh/' + name`. It
    is a package with no name;
  - a template text that starts as one of the three forms and goes on with
    `${`: `` `npm:lodash@${version ?? "latest"}` ``. It is read up to the
    brace, so a name or a version with a computed part is unpinned, and a
    whole package and version before the brace
    (`` `npm:left-pad@1.3.0/${file}` ``) is still one exact version and goes
    to the scanner.

  Before #958 both forms gave no import at all. So a quoted `'npm:'` or
  `'https://esm.sh/'` anywhere in the two folders now counts, in a check such
  as `startsWith('npm:')` as well: the safe side again.
- A URL of another host counts only in an import's place. A URL elsewhere in
  the code is an address the code calls, not code it loads.
- The npm packages with **one exact version** go to the scanner as a list of
  the adapter's own (a CycloneDX file in the tool's scratch folder), in the
  same run as the lockfile.

## The rules

A baseline's key is a rule. For this tool a rule is a **severity**, or one of
the adapter's own four.

| rule | what one finding is | held? |
|---|---|---|
| `critical` | one vulnerability of one package version, CVSS 9.0 or more | **held** |
| `high` | the same, 7.0 to 8.9 | **held** |
| `unrated` | the same, when the advisory states no severity at all | **held** |
| `medium`, `low` | the same, 4.0 to 6.9 and below 4.0 | reported |
| `unpinned-import` | a package a Supabase function imports with no exact version | **held** |
| `unchecked-import` | an import the OSV database has no records for | reported |
| `invalid-suppression` | a line of `osv-scanner.toml` that is not part of a whole entry | **held, at 0** |
| `stale-suppression` | an entry of `osv-scanner.toml` that suppresses nothing | reported |

- **One vulnerability is counted once**, whatever ids it goes by: the scanner
  groups a GitHub advisory with its CVE record. A package with three
  vulnerabilities is three findings; the same package in two versions is
  counted for each.
- **A version that is both in the lockfile and pinned in a Supabase function's
  import is counted in each**, so "one vulnerability of one package version"
  is per place the code is deployed from: the lockfile, and the functions'
  imports. Decided on #676. They are two deployments, each with its own fix.
  And counted once, a function could start importing a vulnerable version
  unseen whenever the lockfile already holds that version in the baseline.
- **The severity is the scanner's own figure**, the highest CVSS base score
  among a vulnerability's records, in CVSS's own bands. When a record has no
  score, the severity its source states in words is used (GitHub's `HIGH`,
  `MODERATE`).
- **`unrated` is held, not reported.** A record of a **malicious package** has
  no severity, and it is the worst kind there is. What nobody rated is not
  known to be below high.
- **`unpinned-import` is held, and counted per package, not per file.**
  `@supabase/supabase-js@2` is every 2.x there will ever be: the scanner cannot
  be asked about a version nobody named, and each deploy takes whatever esm.sh
  serves that day. `@2`, `@^2.1.0`, `@latest`, no version, and a name or a
  version the code puts together (`` `https://esm.sh/${name}@1.0.0` ``,
  `'npm:' + name`, [above](#what-is-checked)) are all unpinned. One
  package written one way is one finding, with every file as a place, so
  another function with the same import does not fail a run; another unpinned
  package does. The answer is to write the exact version. Imports with no
  name at all (`'npm:' + name`) are one finding per registry, however many
  there are: nothing tells one from another.
- **`unchecked-import` is only reported.** The OSV database has no JSR
  ecosystem (the scanner drops such a package from its question, saying so
  only in its log), and it cannot know a GitHub repository or a file of
  `deno.land`. They are listed so that their silence is not read as clean.
- **The place of a lockfile finding is the package's line in
  `pnpm-lock.yaml`**; of an import's finding, every file and line that imports
  it. No advisory text is kept, as for every tool: a result is the rule, the
  file and the line.

## Drift on a car, strict on a release (#1781)

**The OSV database is not pinned, and cannot be.** An advisory published today
for a package that did not change is one more finding tomorrow. Before #1781
the run of whichever car came next failed on it, with no line of that car's
diff to blame.

**On a car's run it is drift: reported, not failed.** The run's context
(`rational-trains/ci/static-context.json`, written by `cloud-test.sh` with
git, since the build has no `.git`) carries the files the branch changed and
`lockfile`, the `name@version` entries of `pnpm-lock.yaml`'s `packages:` the
merge base did not have. A vulnerability is **drift** when:

- **in the lockfile**, its package's entry is not one the branch added or
  changed. A branch that does not touch `pnpm-lock.yaml` changed none;
- **in a Supabase function's import**, none of the files that import it is one
  the branch changed.

The adapter marks such a finding `drift` with `<package>@<version> <advisory>`
(the GitHub advisory, else the first id). A held rule above its baseline whose
every finding is drift is `change: 'drift'` in the verdict: the run passes and
the log says so:

```
== osv · high: 2 findings, the baseline allows 1 (+1), every one on what this branch did not change: reported, not failed; a release fails on it (#1781)
      new advisories since the baseline are among: left-pad@1.3.0 GHSA-…, …
```

and `cloud-test.sh` pushes it to the owner's phone (`notify.sh`), **once per
advisory**: what was pushed is kept in
`~/.cache/rt-cloud-test/static-drift-pushed.txt`, and a push that did not
go is tried again on the next run. The list names every drift finding of the
rule, the baseline's own included (a count cannot say which one is new), and
each is pushed only the first time.

**What stays strict:**

- **A finding on a package the car added or changed fails as before**, and so
  does a rule where any finding is the car's, drift beside it or not.
- **No context, no drift.** A run whose context is missing, or whose lockfile
  change could not be worked out, counts every finding as the car's.
- **A branch that changed `osv-scanner.toml` has no drift**: a finding a
  removed or edited entry un-hid is its own.
- **A local run before the upload** (#1779) has no context at the root, so it
  would count drift as the car's; OSV-Scanner is in the runner image only, so
  the local check skips the tool and the cloud run judges it.
- **A release run into `main` fails on drift** (#1381's mark): a known
  advisory never reaches `main` unseen. So drift met by a car is fixed before
  the train's release, in a PR of its own.

**To find which one is new**, the push and the log name each package and
advisory; the list below, [the first run](#the-first-run), names every held
finding of the baseline. `https://osv.dev/list` with the package's name shows
the advisory, and a scan [by hand](#running-it-by-hand) prints the scanner's
own table with the ids.

### What a red night files (#2608)

A nightly build (`coverage-daily`) in which a held severity is above its
baseline, or the class above its gate's `limit`, becomes an **issue the same morning**, not only a red push repeated
each night. The station's next tick reads it from the journal
(`nightly_vulnerability`, [the status source](../status-source.md)) and files
one issue for the whole streak: labels `bug`, `P1` and the product's own, no
milestone. It holds the run and its report, the counts against the baseline,
each critical or high package Dependabot has open with its advisory, vulnerable
range and first patched version, and a hotfix **proposed in words**: one car to
the patched versions, released as the next fourth-digit version, or a dated
[suppression](#a-suppression) where no patched version exists. Where Dependabot
cannot be read, the issue says so and points to the report; so it does in a
repository not confirmed private, whose issue would publish alerts GitHub shows
to maintainers alone. The car is done when the check that night failed passes,
for an `unrated` finding and a function's import too.

It starts no car and no train and edits no lockfile: forming the car is
`train-groom`'s, on the owner's word. `invalid-suppression`, `unpinned-import`
and a scan that did not run are red nights too, and file nothing: they are no
vulnerability.

**Then one of three things, in a PR of its own** (not in the car that met it):

1. **Upgrade** the package. The count returns to the baseline.
2. **Suppress it** in `osv-scanner.toml` when the advisory does not reach what
   the first product ships or no fixed version exists yet, with the reason and a date
   ([below](#a-suppression)).
3. **Raise the baseline** with `--raise --approved <link>` only when neither
   fits and the CEO has approved it, and say why in the PR
   ([A raise needs the CEO's approval](../static-analysis.md#a-raise-needs-the-ceos-approval-1704)).
   A baseline is the list of what is tolerated without a date.

A critical or high vulnerability in code **a reader's browser or a Supabase
function runs** is written up for the owner first, whichever of the three follows.

## A suppression

`osv-scanner.toml`, at the repository's root:

```toml
[[IgnoredVulns]]
id = "GHSA-xxxx-xxxx-xxxx"
ignoreUntil = 2026-12-31
reason = "the build's own file watcher; no pattern comes from outside. Ends with mjml 5."
```

- **`id`:** the advisory's id or any of its aliases (a CVE number).
- **`ignoreUntil`:** the day the entry stops, at 00:00 UTC. **At most 90 days
  ahead.** From that day the finding counts again, and the run that meets it
  fails as it did the first time. An exception is looked at again; it is never
  kept. To keep it, write a new date, at most 90 days ahead again, in a PR
  that says why.
- **`reason`:** not empty. Rule 7 of the stage: a suppression carries its
  reason next to it.
- **An entry that is not whole suppresses nothing** and is itself a finding,
  `invalid-suppression`, held at 0, at its line: no reason, no date, a date
  more than 90 days ahead, a date that does not exist, a key twice, a line
  that is not one of these. So is every line of another table of the scanner's
  config (`[[PackageOverrides]]` can ignore a whole package with no date). A
  broken file never opens the gate.
- **An entry that suppresses nothing is `stale-suppression`**, reported: its
  date has passed, or no finding has its id any more (the package was
  upgraded, or the advisory withdrawn). Remove it.

**The adapter applies the entries, not the scanner.** Left alone, the scanner
obeys the `osv-scanner.toml` beside a lockfile by itself, and it knows nothing
of "a reason" or "90 days". So the adapter starts it with an empty config
(`--config`, which replaces the one it would find), gets everything, and takes
out what a whole entry in force names. The format is still the scanner's own,
and the adapter matches as the scanner does (by id or alias), so a scan by hand
obeys the same entries. It is only less strict: it also obeys an entry with no
reason.

**What is in the baseline needs no entry.** `osv-scanner.toml` has two today, both `xlsx` false positives (#1723, [What train B took](#what-train-b-took-2026-10-28-1723-and-1724)).

## The baseline

`.rational/baseline/osv.json` (first written in `rational-trains/ci/static/baseline/` from the first cloud run, 2026-10-13), as it stands since #1724:

| rule | allowed | |
|---|---|---|
| `critical` | 0 | not in the file: a rule that is not there is allowed 0 |
| `high` | 0 | not in the file since #1724; 13 at the first run, then 5 (#954), 4 (#1540), 1 (#1723) (below) |
| `unrated` | 0 | not in the file |
| `unpinned-import` | 1 | held: `@supabase/supabase-js@2`, in all seven Supabase functions |
| `invalid-suppression` | 0 | not in the file |
| `medium` | 5 on the first run | reported |
| `low` | 3 on the first run | reported |

### The first run

1,325 packages in the lockfile, 7 imports in the Supabase functions, **21
vulnerabilities in 12 packages: no critical, 13 high, 5 medium, 3 low.**
Nothing was upgraded and nothing suppressed: #676 fixed no finding, and paying
the baseline down is the Ambulance's work (#661).

**No critical or high vulnerability reaches what the first product ships.** Eleven of the
thirteen high ones are in tools that run at build time on the repository's own
files; the two in a package the browser does run, `xlsx`, do not apply to the
version installed.

| package | advisory | CVSS | verdict |
|---|---|---|---|
| `sharp` 0.35.4 | GHSA-wq5f-xc86-pv6w (librsvg) | 8.9 | **build tools only.** The icon script and Astro's image step, over the repository's own SVG files. Fixed in 0.35.5 |
| `source-map-js` 1.2.1 | GHSA-68fv-2mgg-jv7q | 8.7 | **build tools only.** PostCSS, Tailwind and the test tools reading source maps they made. Fixed in 1.2.2 |
| `http-cache-semantics` 4.2.0 | GHSA-ch52-4w7c-c8xp | 8.7 | **build tools only.** Astro's cache for remote images during a build; the site is static and serves no shared cache. No fixed version yet |
| `html-minifier` 4.0.0 | GHSA-pfq8-rq6v-vf5m | 8.7 | **build tools only.** MJML compiling the sign-in mails from the repository's own templates. No fixed version |
| `braces` 3.0.3 | GHSA-vfj7-8cjw-p6xm | 8.7 | **build tools only.** The file watcher of `mjml-cli`; no pattern comes from outside. No fixed version yet |
| `devalue` 5.9.2 | GHSA-x5rw-q4pp-hg5g, GHSA-r9w8-h9r3-54w4, GHSA-mcm9-63f2-9j32 | 8.2 | **build tools only.** Astro serialising the marketing pages' own data at build time; the site has no server and no island that receives data. Fixed in 5.9.3 |
| `devalue` 5.9.2 | GHSA-j22f-vq7h-c4qm | 7.5 | the same |
| `brace-expansion` 5.0.9 | GHSA-qhr7-859c-m2p7, GHSA-6j4f-fj2g-mc7p | 7.5 | **build tools only.** `minimatch` 10 under ESLint and `glob`, on the repository's own glob patterns. Fixed in 5.0.11 |
| `xlsx` 0.20.3 | GHSA-4r6h-8v6p-xvw6 (prototype pollution) | 7.8 | **noise.** The code does run in the browser (an import reads a file the reader picks), but the advisory is for versions before 0.19.3. SheetJS no longer publishes to npm, so the record has no fixed version and matches every version; the first product installs 0.20.3 from SheetJS's own CDN |
| `xlsx` 0.20.3 | GHSA-5pgg-2g8v-p4x9 (ReDoS) | 7.5 | **noise**, the same way: fixed in 0.20.2 |

Medium and low, reported and not held: `devalue` (3, as above), `brace-expansion`
(1, as above), `smol-toml` 1.8.0 (Astro and knip reading their own config),
`mjml` 4.18.0 (`mj-include` path traversal; the templates are the
repository's own), `serialize-javascript` 7.1.1 (the service worker's build),
and `katex` 0.16.47 (the formulas are typeset by a script at build time; the
app loads only KaTeX's stylesheet).

### What #954 took (2026-10-17)

The Ambulance's Dependabot car took every fix the tree allowed, each as its
own commit:

| package | from | to | how |
|---|---|---|---|
| `devalue` | 5.9.2 | 5.9.4 | lockfile only (astro asks for `^5.8.1`) |
| `brace-expansion` | 5.0.9 | 5.0.12 | lockfile only (minimatch 10 asks for `^5.0.8`) |
| `source-map-js` | 1.2.1 | 1.2.2 | lockfile only |
| `smol-toml` | 1.8.0 | 1.9.1 | lockfile only |
| `serialize-javascript` | 7.1.1 | 7.1.2 | lockfile only |
| `sharp` | 0.35.4 | 0.35.5 | the app's specifier, `^0.35.5` |
| `katex` | 0.16.47 | 0.19.0 | the app's specifier, `^0.19.0` (what moved, the first product's page `metrics-registry.md`) |

**No `pnpm.overrides`.** Every dependent's range already admitted the fixed
version, so the lockfile moves and nothing pins it. The way to move one
transitive package and nothing else: add a temporary override
(`"devalue@<5.9.3": "^5.9.3"`), `pnpm install`, remove it, `pnpm install`
again; the lockfile keeps the new version and only it. `pnpm update --depth
Infinity <name>` re-resolved unrelated packages too (a second rollup, babel)
and was not used.

**The baseline after it:** the cloud run on the car's tree counted 5 high,
1 medium and no low, and the baseline was lowered to `high: 5` from that run.
The five are the three the owner dismissed on 2026-10-15 (`http-cache-semantics`,
`html-minifier`, `braces`: no fixed version, reasons and end dates on #954)
and the two `xlsx` records above that do not apply to the version installed.

**Left:** `mjml` 4.18.0 (`mj-include` traversal, medium). Its fix is mjml 5,
which changes the toolchain that builds the production sign-in mails, so it is
a car of its own. A stable mjml 5 exists (5.0.0 since 2026-04-16, 5.4.1 now),
and it would also remove `html-minifier` (5 uses `htmlnano`) and `braces`
(5's `chokidar` 4 has no `braces`): the two high ones the owner dismissed with
"mjml 4 leaving the tree" as their end.

**The Supabase functions:** all seven import
`https://esm.sh/@supabase/supabase-js@2`, and nothing else from outside. That
is one `unpinned-import` and **no import the scanner could check**: until the
version is written out, "no vulnerability found in the Supabase functions" means
nothing was looked up. Pinning it is a small car of its own.

### What #1435 took (2026-10-22)

Every cloud run from 16:34 UTC on 2026-10-22 counted `high` 6 against the
baseline's 5, on a lockfile nobody had changed. GitHub had published three
DOMPurify advisories between 16:24 and 16:25 UTC, all for `dompurify` 3.4.16,
the version `posthog-js` brings into the app:

| package | advisory | CVSS | verdict |
|---|---|---|---|
| `dompurify` 3.4.16 | GHSA-cg2g-xh64-v4q7 (`SAFE_FOR_TEMPLATES` with a DOM-returning mode: template expressions survive in a shadow root) | 9.2 | **reaches the browser**, through `posthog-js`. Upgraded: fixed in 3.4.17. Its record was re-scored at 16:45 UTC, so a scan after that counts it as critical, not high |
| `dompurify` 3.4.16 | GHSA-mrv2-3pqr-j5jr (`IN_PLACE`: a hook that removes a parent or sibling leaves its handlers armed) | 7.6 | **reaches the browser**, the same way. Upgraded: fixed in 3.4.17 |
| `dompurify` 3.4.16 | GHSA-c6gr-qvv4-5v3f (SMIL `attributeName=href` guard skipped in XHTML mode) | low | the same; reported, not held. Fixed in 3.4.17 |

- **All three need a non-default DOMPurify configuration** (`IN_PLACE`, a
  `RETURN_DOM` mode with `SAFE_FOR_TEMPLATES`, or the XHTML parser), and
  the first product's own code does not call DOMPurify at all. But the package is in the
  browser bundle and a fixed version is in range, so it was upgraded rather
  than argued.
- **Lockfile only:** `posthog-js` asks for `^3.4.13`, so 3.4.17 (published
  2026-10-12) moved with the temporary-override recipe [above](#what-954-took-2026-10-17)
  and nothing pins it. No suppression, and the baseline's `high` did not move (5 then; #1540 lowered it to 4).
- **Seen on the same scan, not held:** `astro` 7.3.2, GHSA-mpr7-6m5w-76rw
  (View Transitions CSS injection, low; fixed in 7.3.3; the marketing site
  uses the browser's native view transitions, not Astro's `<ClientRouter />`,
  and is static), and `@vitest/mocker` 4.1.11,
  GHSA-xp26-3454-mjgp and GHSA-qxg6-89mg-rqv8 (medium; a test tool).
- **How it was found:** the run's `static/osv.json` holds counts only, so the
  new record was named by a scan by hand. Without the runner image, the
  release binary does the same on a laptop: download
  `osv-scanner_linux_amd64` of the pinned version, check it against the
  Dockerfile's SHA-256, and run
  `osv-scanner scan source --config <an empty file> --lockfile pnpm-lock.yaml --format json`.
  Each vulnerability's `published` and `modified` say which record moved.

### What #1540 took (2026-10-24)

A cloud run at `train/0.5.31`'s head (23b07be1, run
`2026-10-23T22-41-20Z_detached_23b07be1_b89db5`) counted `high` 7 against the
baseline's 5, on a lockfile nobody had changed. Three undici advisories had been
published on 2026-10-23 between 22:12 and 22:15 UTC, and a zod record of
2026-10-01 now matched the version in the tree. The fix rode in car #1540
(the Prettier reformat), because the train runs that car alone and no bump car
could start beside it.

| package | advisory | severity | verdict |
|---|---|---|---|
| `undici` 7.29.1 and 8.10.2 | GHSA-xjj6-f33q-929c (an unhandled error on excessive content-encodings) | high | development only: `jsdom` (the tests), `miniflare` (wrangler's local runtime) and `unifont` (Astro's font step at build). Upgraded to 7.30.1 and 8.12.2 anyway |
| `undici` 7.29.1 and 8.10.2 | GHSA-4qv8-2p9j-2685 (EventSource parser memory), GHSA-f72v-6w45-q472 (SRI with an upper-case algorithm) | moderate | the same; reported, not held. Fixed by the same versions |
| `zod` 4.6.2 | GHSA-mrhx-c7xc-m3w5 (memory on oversized constrained collections) | high | **reaches the MCP server**, which validates every tool's input with zod; also Astro and two lint tools. Upgraded to 4.6.7 (fixed in 4.6.6) |

- **The MCP Worker takes zod directly**, so its range moved to `^4.6.6`.
- **The rest are overrides in the root `package.json`, each scoped to the
  vulnerable range only:** `undici@>=7.0.0 <7.30.1` → 7.30.1 (`miniflare`
  pins 7.29.1 exactly, so a lockfile update cannot move it),
  `undici@>=8.0.0 <8.12.2` → 8.12.2, and `zod@>=4.0.0 <4.6.6` → 4.6.7 (an
  update by `--depth Infinity` left 4.6.2 behind for the other parents and
  rewrote about 600 lockfile lines). Every parent's range admits the version it
  gets except `miniflare`'s exact pin, which a patch release of undici within
  the same major does not break. An override comes out once its parents ask
  for a fixed version themselves.
- No suppression. The upgrades took the count below the old baseline, and
  `high` was lowered 5 → 4 (`.rational/baseline/osv.json`, its note).

### What train B took (2026-10-28, #1723 and #1724)

`high` 4 → 1 → 0, from the cars' cloud runs; the ratchet now holds it at 0 by
not naming it.

| car | package | advisory | what was done |
|---|---|---|---|
| #1723 | `http-cache-semantics` 4.2.0 (via `astro`) | GHSA-ch52-4w7c-c8xp, high | the site's `astro` `^7.3.2` → `^7.4.2`, which brings 4.3.0; astro's own low (GHSA-mpr7-6m5w-76rw, fixed in 7.3.3) goes with it |
| #1723 | `xlsx` 0.20.3 | GHSA-4r6h-8v6p-xvw6, GHSA-5pgg-2g8v-p4x9, high | **false positives**, the product's first two entries in `osv-scanner.toml`, until **2027-01-26**: both OSV records say only `introduced: 0`, with no fixed version, so the scanner matches every xlsx ever published; GitHub's own ranges are `< 0.19.3` and `< 0.20.2`, below the 0.20.3 installed from the SheetJS CDN. It reaches the browser (a file import), so on expiry the record is read again, not the date moved |
| #1723 | `fast-uri` 3.1.9, `serialize-javascript` 7.1.3, `vitest` and `@vitest/*` 4.1.12 | | lockfile only, by the temporary-override recipe [above](#what-954-took-2026-10-17); no override stays |
| #1724 | `html-minifier` 4.0.0 (via `mjml` 4) | GHSA-pfq8-rq6v-vf5m, high, no fixed version | the sign-in mails' package on `mjml` 5.4.1, which builds without it (`braces` 3.0.3 leaves too); mjml 4's own `mj-include` path traversal (GHSA-45h5-66jx-r2wf, medium) goes with 4.18.0 |

- **`high` 4 → 1** by #1723, **1 → 0** by #1724.
- **A new medium, report-only:** `deepmerge` 4.3.1, GHSA-gcqx-w48m-w2h4, via
  `@rollup/plugin-node-resolve` (a build tool). `medium` is under `reportOnly`,
  so it is counted and shown, and fails nothing.

### What #2066 took (2026-10-31)

A new advisory on an unchanged lockfile stopped train #1860's release PR on
`high` 0 → 1: `follow-redirects` 1.16.1 (via `axios`), GHSA-mrwp-f3q8-3g9p
(sensitive headers and custom credentials followed across a redirect), fixed in
1.16.2. One more override in the root `package.json`, scoped to the vulnerable
range: `follow-redirects@>=1.16.0 <1.16.2` → 1.16.2. No baseline moved; it comes
out once `axios` asks for 1.16.2 itself.

### What #1310 took (2026-11-18)

Train #1196's branch read `high` 0 → 1 by drift: `picomatch` 4.0.7,
GHSA-fc5q-39xc-vjpf (ReDoS through single-branch repeated extglobs,
`<= 4.0.7`), which a release into `main` fails on. **No fixed version
exists** (4.0.7 is the latest), so no upgrade. It is a `dev` package pulled in
only by `dependency-cruiser`, `fdir`, `knip` and `tinyglobby`, which match
globs from the repository's own configuration, never from outside input. So
the system's first entry in its own `osv-scanner.toml`, until **2027-02-16**;
on expiry the advisory is read again for a fixed release, not the date moved.
No baseline moved.

## Time

About **2 seconds** (2.1 in the first cloud run, beside Vitest; 2.0 alone on
a laptop), and it does not grow with load: it is one request to the database,
not a scan of the code. That run's test step took 108 seconds with all six
tools on; the runs with five on took 108 to 119.

**When the database cannot be reached** the scanner tries four times, about 25
seconds in all, and the tool then reads "did not run".

## When it says "did not run"

A count is only as good as what was read, so the adapter throws, and the stage
then says "did not run" with the reason, when:

- **the OSV database could not be reached.** The scanner then exits 127 **and
  still writes a JSON with every package and no vulnerability**: read by
  itself, that file is a clean scan. The adapter takes nothing from a run that
  did not exit 0 or 1;
- the scanner wrote anything to its error stream (it is started with
  `--verbosity error`, where a good scan says nothing);
- its output is not the JSON expected, or its exit status and its list
  disagree (1 with no vulnerability, 0 with one);
- it checked fewer packages than the lockfile holds, or an import handed to it
  did not come back checked;
- the lockfile or one of the two functions folders is not there, or
  `osv-scanner.toml` is there and cannot be read (a missing one is no
  suppressions, #2007: before it, every repository without the file read
  "did not run");
- OSV-Scanner is not on the machine (a laptop without the image).

The reason is in the adapter's own words. The scanner's are not kept.

On a car's run, a tool that did not run fails nothing, and holds nothing for
that run (a release fails without an enforced tool's result, and
`RT_STATIC_MISSING=fail` fails a tool not installed): a day
when `api.osv.dev` is down is a day no car is checked. The red line and the
scorecard's count of such runs are what show it.

## What it cannot hold

Besides [what no ratchet can](../static-analysis.md#what-the-ratchet-cannot-hold):

- **What the Supabase functions' imports import.** esm.sh resolves a package's own
  dependencies when it builds it, and no file in the repository names them.
  Only the packages an import names are checked.
- **An unpinned import, at all.** It is held as a count so that no new one
  arrives, and what it brings in is not looked up.
- **An import with no quoted registry in the two folders.** The adapter reads
  text, not the program. `import(spec)` is seen through the quoted `'npm:'`
  or `` `npm:…${` `` that builds `spec`, wherever in the two folders it
  stands. A registry that is itself put together (`'np' + 'm:'`), or that
  comes from outside the code (a request, an environment variable), is seen
  by nothing.
- **JSR packages, GitHub repositories, other hosts.** Listed, never looked up.
- **How a package is used.** Reachability is a person's reading, once per
  finding.
- **The count, not the list.** One vulnerability fixed and another published
  on the same day is the same number, and passes. The table above is the list
  as it was.
- **Only the lockfile's packages.** `tools/` has no lockfile of its own, and a
  binary in the runner image (Semgrep, the scanner itself) is not looked up.
- **A severity that changes.** The database re-rates advisories. One that moves
  from medium to high is one more held finding with no change anywhere here.

## Running it by hand

The numbers that go into a baseline are a cloud run's
(`node rational-trains/ci/static/ratchet.mjs --update osv --run <the run's folder>`). To see
the scanner's own table, with the advisories' ids and the fixed versions, or to
try a change to `osv-scanner.toml`, run it in the runner image over a worktree
mounted read-only (the network must be on):

```bash
image=<region>-docker.pkg.dev/<project>/<RT_RUNNER_REPOSITORY>/app-test-runner:$(node rational-trains/ci/runner-tag.mjs)

# the scanner's own table
docker run --rm -v "$PWD:/workspace:ro" -w /workspace "$image" \
  osv-scanner scan source --lockfile pnpm-lock.yaml

# the stage, as a cloud run counts it
docker run --rm -v "$PWD:/workspace:ro" -v /tmp/osv-out:/out -w /workspace "$image" \
  sh -c 'node rational-trains/ci/static/run.mjs --report /out osv; node rational-trains/ci/static/ratchet.mjs --report /out'
```

- The scanner by hand reads `osv-scanner.toml` itself and obeys every entry it
  can parse, the ones the adapter refuses included.
- The tool has to be in `report` or `enforce`; the stage's result is
  `/tmp/osv-out/static/osv.json`, written as root.

## Moving the pin

OSV-Scanner's version and its SHA-256 are `ARG` lines in
`rational-trains/ci/test-runner.Dockerfile`.
[Static analysis](../static-analysis.md#versions-and-moving-a-pin) has the
steps. What is OSV's own:

- **The adapter reads these of the scanner's JSON:** `results[].source.path`,
  and of each package `package` (`name`, `version`, `ecosystem`), `groups`
  (`ids`, `aliases`, `max_severity`) and `vulnerabilities` (`id`,
  `database_specific.severity`). It needs `--all-packages` to list the
  packages with no vulnerability, which is how it knows the lockfile was read.
- **And these of its behaviour, each measured on 2.6.0:** exit 0 with nothing
  found and 1 with something; 127 when the database is not reached; `--config`
  replacing the config beside the lockfile; a CycloneDX file accepted through
  `--lockfile` when its name ends in `.cdx.json`; nothing on the error stream
  of a good scan. A version that changes one of them makes the tool "did not
  run" rather than count wrongly, and the tests' stand-in scanner
  (`rational-trains/ci/test/osv.test.mjs`) is where each is written down.
