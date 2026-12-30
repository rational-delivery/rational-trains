# Static analysis: Semgrep CE (the security scan)

> **Status:** built · **Issue:** #672

**Status:** ACTIVE since #672 (train 0.5.16), in `enforce`. Semgrep CE 1.178.0
with its open rules at one commit, offline, in every cloud test run.

One of the tools of [Static analysis](../static-analysis.md), which has the
rules every tool follows: the baseline file, the three modes, what fails a run
and how a car lowers a baseline. This page has what is Semgrep's own.

## What it looks for

Patterns in the code that are known to go wrong when the value comes from
outside:

- HTML built from a value (`dangerouslySetInnerHTML`, HTML in a template
  string, strings joined into HTML);
- a link whose address is a variable, and a redirect to one;
- a regular expression built from a value, and one that can take very long on
  a crafted text (ReDoS);
- a method picked by a name that comes from data, `eval`, a shell command put
  together from parts;
- a secret written in a file: a token, a private key, a password in a URL.

**It reads one file at a time and does not know where a value came from.** A
rule sees "a variable goes into `href`", not "this variable was checked two
lines above". So most of what it finds in code that is already careful is
false, and the first run was exactly that ([below](#the-first-run)). Its worth
is the ratchet: the next `dangerouslySetInnerHTML` from a variable fails the
run, and somebody has to look at it.

## The files

| file | what it is |
|---|---|
| `.semgrep.yml` | which rules run, which folders are scanned, which rules are switched off and why |
| `.semgrepignore` | what is left out of the scanned folders: tests, fixtures, generated files |
| `rational-trains/ci/static/semgrep.mjs` | the adapter: builds the command from the two files and counts what comes back |
| `rational-trains/ci/static/baseline/semgrep.json` | the mode and the count allowed per rule |
| `rational-trains/ci/test/semgrep.test.mjs` | the tests of which suppression lines are counted as having no reason (#958) |

**`.semgrep.yml` is not a file of Semgrep rules.** Semgrep takes its rules on
the command line and has no file for the list, so the list is here and the
adapter reads it. It is a small part of YAML (a section's name, `  - a/path`
lines, `  a.rule: "the reason"` lines, whole-line comments), and the adapter
refuses any other line, naming it: a line that was not understood is never a
setting that was quietly dropped.

## Where it runs

**Only in the runner image** (`rational-trains/ci/test-runner.Dockerfile`, #670): Semgrep is
not an npm package. Its numbers come from a cloud run.

- **Semgrep CE 1.178.0**, as `semgrep` on the `PATH`.
- **The rules:** `/opt/semgrep-rules/` (also in `RT_SEMGREP_RULES`), the
  folders `javascript/`, `typescript/` and `generic/secrets/` of
  `github.com/semgrep/semgrep-rules` at the commit named in
  `/opt/semgrep-rules.commit`. Not the registry's packs, which have no version:
  [Static analysis](../static-analysis.md#versions-and-moving-a-pin) has the
  reason.
- **No account and no network.** The adapter passes `--metrics=off` and
  `--disable-version-check`, and the rules are files in the image.
- The result's version reads `1.178.0, rules a84ff9cc`: the engine and the
  rules' commit, because either one moving can move a count.

## The rules that run

`.semgrep.yml`, section `run`. **Only `security` folders.** The others
(`best-practice`, `correctness`, `portability`) are not about security, and 970
of the 1,074 findings of "every rule" were four of their rules about
translation, props and template strings (#670's measurement).

| rules | why |
|---|---|
| `javascript/lang/security`, `typescript/lang/security` | the language |
| `javascript/browser/security`, `typescript/react/security` | where the app's code runs |
| `javascript/deno/security` | the Supabase functions run on Deno |
| `javascript/node-crypto/security`, `javascript/playwright/security` | what the scripts in `tools/` use |
| `javascript/jose/security`, `javascript/jsonwebtoken/security` | how a caller's token is checked. Nothing imports either library today and the rules cost nothing: they are there for the day a Supabase function does |
| `generic/secrets/security` | secrets in any kind of file: Semgrep's own 50 rules |
| seven files of `generic/secrets/gitleaks` | the patterns for services the repository holds a credential of: OpenAI, Cloudflare, Google Cloud, GitHub |

**Not run, and why:**

- **The `security` folders of libraries the repository does not use** (express,
  jquery, angular, vue, sequelize, mcp and others, 33 folders). Over this scope
  they found nothing, and express, jquery and mcp alone were 57% of the scan's
  matching time. A library that arrives brings its folder into the list in the
  same PR.
- **The rest of `generic/secrets/gitleaks`** (168 patterns for services the
  repository does not use). The whole folder found nothing and was a third of
  the scan's time. gitleaks itself, with all of its rules, scans every car's
  commits and the tree ([gitleaks](gitleaks.md), #673).

**Switched off** (`.semgrep.yml`, section `off`, each with its reason on its
line). All five are about time, and none found anything:

| rule | share of the matching time | what it is about |
|---|---|---|
| `…audit.detect-non-literal-fs-filename` | a fifth | a function's argument reaching `fs`: what the scripts in `tools/` are for |
| `…audit.detect-non-literal-require` | an eighth | `require(variable)`; the scope has no `require()` at all |
| `…audit.path-traversal.path-join-resolve-traversal` | a tenth | a function's argument reaching `path.join` |
| `…audit.unsafe-formatstring` | 6% | a forged log line; severity INFO |
| `…audit.unknown-value-with-script-tag` | more than a third of what was left | a script tag built in JavaScript; the scope builds none |

A switched-off rule the image does not have, or one in a folder that does not
run, is refused by the adapter: an entry that switches nothing off would leave
a reason standing next to nothing.

## What is scanned

`.semgrep.yml`, section `targets`: `<app>/src` (`<app>` is the app's folder, `RT_APP_DIR`), the site's folder,
`functions`, `supabase/functions`, `tools`, and the system's four script
folders that were under `tools/` until #950 (`rational-trains/train`,
`quality`, `cloud-reviewer`, `lib`): the same scope as before the move. `.semgrepignore` takes out the
tests (`test/`, `*.test.*`), the fixtures, the generated files
(`*.generated.*`) and installed or built code. On the first run that left 715
files.

- **The system's copy is never scanned in a product** (#404,
  [the rule](../static-analysis.md#a-product-never-measures-the-systems-copy-404)).
  Where `rational-trains.copy` is at the root, a target inside `rational-trains/`
  is dropped before the scan (the first product's `rational-trains/train`, `quality`,
  `cloud-reviewer` and `lib` among them), a target that holds the copy is
  scanned with `--exclude rational-trains`, and a finding there is not
  counted. A `.semgrep.yml` whose every target is in the copy did not run,
  and says to name the product's own folders. The system's scripts are
  scanned in the system's own repository.
- **Semgrep's own default ignore list is replaced by `.semgrepignore`,** not
  added to. A folder to leave out is named there.
- **Not scanned:** `rational-trains/ci/`, `scripts/`, `services/`, `packages/`, `docs/`, the
  migrations and the files at the repository's root. That is #672's scope, and
  it is the place to widen first.

## The factory's own scan (#888)

In the system's own repository (`omicron-soft/rational-trains`) the factory
measures itself as its own product: its root `.semgrep.yml` and
`.semgrepignore` are the system's there (the owner's ruling on #888, the
boundary's change #1114), and `RT_GATES` in `rational-trains.product.conf`
names `semgrep`. In a product's repository nothing changes: both files stay
the product's.

- **The rules:** only what fits Node code: `javascript/lang/security`,
  `typescript/lang/security` (the `.d.ts` in `types/`),
  `javascript/node-crypto/security` (the copy's integrity and other hashes),
  `generic/secrets/security` and the same seven `generic/secrets/gitleaks`
  files as the first product's. No browser, React, Deno, Playwright, `jose` or
  `jsonwebtoken` folder: nothing here runs in a browser or on Deno, and
  nothing imports those libraries (`report/build.mjs` runs a Chromium
  binary, not Playwright's API).
- **The same five rules off**, for time, as the first product's: #672's measurement
  already held the system's four script folders, and none found anything.
- **The targets are `RT_STATIC_SOURCE`'s folders** (`ci`, `cloud-reviewer`,
  `hooks`, `lib`, `market`, `move`, `orca`, `quality`, `report`, `train`, `types`),
  `ci/` among them, which the first product's scope leaves out. `.semgrepignore` takes out
  the tests (`test/`, `*.test.*`), the fixtures and the generated files; about
  530 files are left.
- **The baseline** is `ci/static/system-baseline/semgrep.json`, in `enforce`,
  from the car's own cloud run, written with `--raise --approved` and the
  ruling's link as the approval for this first baseline only; a later raise
  needs its own.
- The adapter's own comments in `ci/static/semgrep.mjs` describe the
  suppression forms without spelling one (#888): scanned here, a quoted
  suppression in them would count as `nosemgrep-without-reason`.
- **The launcher's files are left out** (`LAUNCHER_FILES` in
  `ci/copy-integrity.mjs`, named in `.semgrepignore`, the smoke checks it):
  `cloud-test.sh` writes them into the upload under `ci/`, and
  `gitleaks-commits.json` holds the branch's own commits, so a count over it
  would move with each branch. The car's first run counted a quoted
  suppression there.

### The factory's first run

2026-11-14, 538 files (10 not fully parsed): **171 findings in 6 rules, all
of severity WARNING, and no secret.** Every one was read, and none is a
defect:

| rule | count | what they are |
|---|---|---|
| `javascript.lang.security.html-in-template-string` | 126 | 58 in `ci/report.mjs`, the run's report page, every value through its `escape`; the rest are terminal messages and usage lines with `<placeholder>` in them, Markdown for a GitHub comment, a prompt, and the launchd plist |
| `javascript.lang.security.audit.detect-non-literal-regexp` | 24 | built from a constant, a version or a label escaped first, the journal's own SQL (`quality/sqlite-functions.mjs`'s REGEXP), or a pattern of the code's own tables |
| `javascript.lang.security.audit.detect-redos` | 12 | each repeated group begins with a character its own body cannot hold (`,`, `.`, `\|`, white space), and every input is one line (`ci/public-paths.mjs`'s, 80 characters) |
| `javascript.lang.security.audit.unsafe-dynamic-method` | 7 | a name looked up in the code's own table, behind `Object.hasOwn`, a `?.` or a check against the tool list (`train/status/mcp-server.mjs`) |
| `javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop` | 1 | a JSON path read in `quality/sqlite-functions.mjs`, each step behind `Object.hasOwn`, and nothing is written |
| `javascript.lang.security.insecure-object-assign` | 1 | the journal's manual steps into `train/plan-lint.mjs`'s own facts object |

## How Semgrep is called

Each part is there for a reason that was measured:

- **From the rules' folder, with `--config` relative to it.** Semgrep makes a
  rule's id from its file's folder as seen from where it was started. Started
  in the rules' folder, the id is the rule's name in Semgrep's registry:
  `javascript.lang.security.audit.detect-redos`. Started anywhere else, the way
  to the rules is in front of it (`opt.semgrep-rules.javascript…`). **The
  registry form is the one used everywhere**: in the baseline, in
  `.semgrep.yml` and in a `nosemgrep` comment.
- **`--project-root <the repository>`.** Without it Semgrep looks for
  `.semgrepignore` in each scanned folder and never reads the one at the root.
- **`--no-git-ignore`.** The same files in a cloud run, whose tree has no
  `.git`, and on a laptop.
- **`--timeout 0`.** Semgrep's own limit is 5 seconds for one rule on one
  file, by the clock. On a busy machine a slow pair runs past it and its
  findings are dropped: in a scan with three times more jobs than cores, 5 of
  65 findings were gone. A count that depends on the load cannot be a baseline.
  The stage's limit is the limit: Semgrep's own 600 seconds ([Time](#time)).
- **Two scans beside each other,** the rules that parse code (2 jobs) and the
  rules that read any file as text (1 job). Semgrep's jobs are threads on one
  heap, and its help warns of long pauses when they outnumber the free cores;
  beside Vitest no core is free. On a busy machine 4 jobs used half as much CPU
  time again as 1 and were no faster than 2.

## Time

**Semgrep has 600 seconds**, the most a tool may have (`MAX_LIMIT_MS`, #2810), where most
other tools have the stage's 120 ([the four with their own](../static-analysis.md#a-tools-own-time-limit-1418)). Beside Vitest, on the cloud run's 32 CPUs of
which Vitest has 28, the scan takes two and a half times as long as alone, and
it moves with the run: a run whose Vitest is slow has a slow scan too.

**Why 600** (#2810). Measured from the journal up to 2026-12-27, on
`E2_HIGHCPU_32` the 34 runs since the limit was 300 s:

| what was measured | value | its limit |
|---|---|---|
| the scans that ended | 174 to 276 s, one more 295 s | 300 s then, 600 s now |
| the scans the limit ended | 6 of 34 | 300 s |
| the scan ÷ the same run's rt-tsc | 2.0 to 2.4, 2.3 at the median | |
| so the six would have needed (their rt-tsc: 141 to 225 s) | about 340 to 540 s | 600 s now |
| on `E2_HIGHCPU_8` | 340 to 450 s | 1200 s then, 1290 s now |

In a release into `main` a scan the limit ends is a failed run: on 2026-12-27
one cost v0.8.11's release 14 minutes, and the rerun's scan took 188 s. What was changed: the
cap and Semgrep's limit from 300 to 600 s, and the stage's from 330 to 630 s,
which must end after it. A scan that ends in time takes no longer than before.

**Why it was 300** (#2709). The scan usually takes 175 to 234 s on the release's
`E2_HIGHCPU_32`, and on 2026-12-24 a release's build on a slow machine of
that type passed the 250 s it had then and lost the run (#2453). 1.5 times
234 s is 351 s, above the cap, so it had the cap, which stayed, since the
stage's own 330 s had to end after it. On `E2_HIGHCPU_8`, where the limits
are four times as long, a run of the same day took 349.7 s of its 1200.

**Why it was 250, and not the shared 120** (#1418). At 120 s Semgrep did not run in a growing share of cloud runs
as the tree grew, every one "timed out after 120 s", while the runs it
finished took 87.6 s at the median and 119.8 s at most. The same branch passed and failed
minutes apart, so the time is the runner's, not the code's:

| what was measured (journal: `static_findings`, `test_runs`) | value |
|---|---|
| Semgrep's seconds ÷ the same run's Vitest seconds, the finished runs | 0.71 at the median, never above 0.75 (correlation 0.97) |
| Vitest in the runs that finished / in those that timed out | 122 s at the median / 165 to 217 s: the slow machines |
| one slow runner (Vitest 168 s), the scan **alone** before the run | 33.7 s: the code rules 33.5 s (2 jobs), the text rules 24.4 s (1 job) |
| the same runner, the scan **beside** Vitest minutes later | the text rules 56.0 s; the code rules ran out of the 120 s |
| alone with more jobs: 6 + 2 / 1 + 1 | 23.3 s / 48.4 s |

So the cost is the contention, not the scan, and the limit follows Vitest:
0.75 of the slowest Vitest seen (217 s) is 163 s, and 1.5 times that is
245 s. The times above have grown past that measure since. **It costs a run no time**: the scan ends at about three quarters of
Vitest, and the run waits for Vitest anyway. Only a Semgrep that genuinely
hangs holds a run, by at most 600 s less its Vitest.

**Not chosen:** more jobs (beside Vitest no core is free, and 4 jobs were no
faster than 2 there, [above](#how-semgrep-is-called)); Semgrep first and alone
(34 s more on every run); a limit raised for every tool (a tool that hangs
would get the same slack).

The first runs, 2026-10-13, before the stage had a limit of its own per tool:

| run (2026-10-13) | what ran | Semgrep | Vitest in that run |
|---|---|---|---|
| 1 | one scan, 4 jobs, every secrets pattern, four rules off | 117.4 s | 120 s |
| 2 | one scan, 2 jobs, without the gitleaks folder | 77.5 s | 105 s |
| 3 | two scans, seven gitleaks files, four rules off | 100.4 s | 148 s |
| 4 | as it is now: two scans, five rules off | 63.9 s | 107 s |

**If it starts to run out of time** it reads "did not run" in red, with
"timed out after 600 s", and holds nothing for that run. First compare its
seconds with the run's Vitest: above 0.75 of it, the scan itself has grown. The first things to
cut are in `.semgrep.yml`: a rule folder whose library went away, then the
slowest rule that finds nothing, with its reason. `semgrep scan --time --json`
(in the image) gives the seconds per rule.

## The baseline

`rational-trains/ci/static/baseline/semgrep.json`. A rule's key is its registry name. A rule
that is not there is allowed 0, which is every rule that found nothing: the
first new finding of any of them fails the run.

**The adapter's own rule, `nosemgrep-without-reason`,** is not one of
Semgrep's. It counts the suppression comments in the scanned files that name no
rule or give no reason. Its baseline is 0.

### The first run

2026-10-13, 715 files: **65 findings in 8 rules, all of severity WARNING, and
no secret.**

| rule | count | where |
|---|---|---|
| `javascript.lang.security.html-in-template-string` | 34 | 5 in the app (the dividend heatmap's tooltip), 29 in `tools/` |
| `javascript.lang.security.audit.detect-non-literal-regexp` | 18 | 3 in the Supabase functions' shared code, 15 in `tools/` |
| `javascript.lang.security.audit.unsafe-dynamic-method` | 4 | the app |
| `javascript.lang.security.audit.detect-redos` | 3 | `tools/` |
| `typescript.react.security.audit.react-href-var` | 3 | the app |
| `javascript.browser.security.raw-html-join` | 1 | `tools/` |
| `javascript.lang.security.insecure-object-assign` | 1 | the app |
| `typescript.react.security.audit.react-dangerouslysetinnerhtml` | 1 | the app |

**All 65 were read, and none is a defect** (the verdicts, one by one, are in
the car's comment on #672). They are in the baseline as they are: #672 fixed
and suppressed nothing, and paying the baseline down is the Ambulance's work
(#661). What they were:

- **HTML in a template string (34):** the app's five are the heatmap's
  tooltip, where every value goes through `escapeHtml`; the rule cannot see an
  escape. In `tools/`, 15 build the two QA report pages, with every outside
  value through `esc()`; the rest are error messages with `<a placeholder>` in
  them, Markdown for a GitHub comment, and a prompt.
- **A regular expression from a variable (18):** built from a number, a
  version number, a constant the caller passes, or a text that is escaped
  first.
- **A possible ReDoS (3):** each repeated group begins with a character its
  own body cannot hold (`/` or `.`), so none can backtrack.
- **A method picked by name (4):** the name comes from a form's select, from
  the code's own constants or from the repository's own FAQ text, and is looked
  up in the code's own table.
- **`href` from a variable (3):** two are behind an http(s) check; the third
  is a branch of the scaffold's calendar that no event reaches.
- **`dangerouslySetInnerHTML` (1):** the formula typeset by KaTeX at build
  time from the registry's own strings.
- **`Object.assign` (1)** and **strings joined into HTML (1):** constants into
  a local object, and a gate's message that is not HTML.

## A false finding: suppress the line, with its reason

```js
// nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- built from a number
const re = new RegExp(`^#{1,${level}}\\s`);
```

- The comment goes **on the finding's line or on the line above it**, names the
  rule by its registry name, and gives the reason after ` -- `. In JSX:
  `{/* nosemgrep: <rule> -- <reason> */}`.
- **A bare `// nosemgrep` is a finding** (`nosemgrep-without-reason`, baseline
  0): Semgrep obeys it for every rule on the line, so it is a gate left open
  with nothing written beside it. So is one that names a rule and no reason.
- **The reason is what stands between ` -- ` and the comment's end, so the
  end itself is not one** (#958). `{/* nosemgrep: <rule> -- */}`,
  `/* nosemgrep: <rule> -- */` and `<!-- nosemgrep: <rule> -- -->` give no
  reason and are counted. Before #958 the closing `*/` was read as the reason
  and such a line passed. Only the empty case is caught: the adapter does not
  judge what a reason says, so `-- x` passes.
- **What counts is what Semgrep obeys, and that is wider than a comment**
  (Semgrep 1.178, measured). On a finding's own line: a space, then `nosem`,
  then anything, so `" nosemgrep"` in a string and a word such as
  ` nosemicolon` suppress the line too. On the line above a finding: `nosem`
  at its start, after anything that is not a letter or a digit. The adapter
  counts every line of either kind that is not in the reasoned form, whether
  or not a finding is near it. So the word after a space cannot stand in a
  scanned file in any other form; `"nosemgrep"` with no space before it can,
  and Semgrep does not obey that one.
- A suppression lowers the rule's count, and
  [the train's release lowers it](../static-analysis.md#lowering-a-baseline) (#2341).
- **A rule that is noise for the whole codebase** is not suppressed line by
  line: it goes under `off` in `.semgrep.yml`, with its reason, and the release
  takes it out of the baseline.

## A finding that looks exploitable

An open redirect, HTML built from a reader's text, a token mishandled in an
Supabase function: **not fixed in the car that met it, and not suppressed.** It is
verified against the code, written up for the owner first, and stays in the baseline
until its own car (#672's rule, and the train's).

## When it says "did not run"

A scan is only as good as what it could read, so the adapter throws, and the
stage then says "did not run" with the reason, when:

- `.semgrep.yml` is not in its format, or names a rule path, a folder to scan
  or a switched-off rule that is not there;
- the rules are not on the machine (a laptop without the image);
- Semgrep exits with anything but 0, or leaves no JSON;
- a scan read no file;
- Semgrep reports **any error other than "this file could not be parsed"**: a
  time limit, memory, a rule that did not load. Only the kinds are kept in the
  reason, never a message, which can quote the source.

A file Semgrep could not parse, or not all of, is the same on every run of the
same tree, so it is counted and shown as the metric `files-not-fully-parsed`
(5 on the first run), beside `files`, the number scanned. A drop in `files`
with no change to the scope is worth a look.

**No message and no source text is kept**, as for every tool: only the rule,
its severity, the file and the line. A secrets rule's own output holds the
secret it found.

## What it cannot hold

Besides [what no ratchet can](../static-analysis.md#what-the-ratchet-cannot-hold):

- **It finds patterns, not flows across files.** Semgrep CE follows a value
  inside one function of one file. A reader's text that reaches a sink through
  another module is not seen.
- **Not every use of a pattern is caught.** `MetricInfoPanel.js` sets
  `dangerouslySetInnerHTML` twice from the same source; the rule reports one,
  because the other value is a callback's argument.
- **Two of #672's four areas have no open rule that fits this code.** A URL an
  Supabase function fetches (the open rules cover a browser's redirect and an
  `href`, and Express on the server), and how a Supabase function handles the
  caller's token (the rules are for the `jose` and `jsonwebtoken` libraries,
  which nothing here imports). "Nothing found" there means nothing looked.
  Those stay with the reviewers.
- **A rule's own clock.** A taint rule gives each function a fraction of a
  second to settle, and on a busy machine some run out (Semgrep counts them as
  fixpoint timeouts). In every scan measured the findings were the same with 0
  of them and with 112, but it is the one place left where load could lower a
  count. It cannot raise one. A count that fell with no change to that rule's
  files is read before the baseline is lowered to it.
- **Secrets only in the scanned folders, and only as they are today.** The
  commits and the history are gitleaks' ([gitleaks](gitleaks.md), #673).
- **A broken `.semgrep.yml` is a scan that did not run**, in red, and on a
  car's run it fails nothing: the stage's rule for any tool that could not
  run (a release fails without an enforced tool's result). A PR that edits
  the file is read with that in mind, and its run's Static analysis section
  must show Semgrep as run.

## Running it by hand

The numbers that go into a baseline are a cloud run's
(`node rational-trains/ci/static/ratchet.mjs --update semgrep --run <the run's folder>`). To
try a change to `.semgrep.yml` without a cloud run, the stage runs in the
runner image over a worktree mounted read-only:

```bash
image=<region>-docker.pkg.dev/<project>/<RT_RUNNER_REPOSITORY>/app-test-runner:$(node rational-trains/ci/runner-tag.mjs)
docker run --rm --network none -v "$PWD:/workspace:ro" -v /tmp/semgrep-out:/out -w /workspace "$image" \
  sh -c 'node rational-trains/ci/static/run.mjs --report /out semgrep; node rational-trains/ci/static/ratchet.mjs --report /out'
```

- The tool has to be in `report` or `enforce`; the results are in
  `/tmp/semgrep-out/static/semgrep.json`.
- Alone on a laptop it is two to three times faster than in a cloud run, so its
  seconds say nothing about the limit.
- With Semgrep 1.178.0 installed and the rules checked out at the image's
  commit, `RT_SEMGREP_RULES=<the checkout> node rational-trains/ci/static/run.mjs semgrep`
  does the same without the image.

## Moving the pin

Semgrep's version and the rules' commit are `ARG` lines in
`rational-trains/ci/test-runner.Dockerfile`.
[Static analysis](../static-analysis.md#versions-and-moving-a-pin) has the
steps: one PR moves the pin and the baseline together, with
`--raise --approved <link>` (the CEO's approval, #1704), and says
which counts moved. Two things are Semgrep's own:

- **Read `.semgrep.yml` against the new rules.** A renamed rule under `off`
  stops the scan with its name, which is the point; a new `security` folder for
  something the repository uses wants adding.
- **The adapter reads four things of Semgrep's JSON:** `version`, `results`
  (`check_id`, `path`, `start.line`, `extra.severity`), `errors` (`type`,
  `level`, `path`) and `paths.scanned`. A version that renames one stops the
  scan rather than counting wrongly.
