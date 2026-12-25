# Static analysis: rt-tsc (type errors in Rational Trains)

> **Status:** built · **Issue:** #285

**Status:** ACTIVE since #285 (train #230, 0.7.11). The tool is in
**`enforce`**: a car that adds a type error of any TypeScript code to the
system's own code fails its cloud test run.

One of the tools of [Static analysis](../static-analysis.md), and the third
that reads **the system's own code** rather than the product's (with
[rt-jscpd](rt-jscpd.md) and [rt-max-lines](rt-max-lines.md)). Why the system
is type-checked, and where it goes from here:
[TypeScript for Rational Trains](../typescript.md).

## Why it exists

The code carries JSDoc types and `// @ts-check` in over a hundred files, and
nothing ran `tsc` over them: the cloud run's type-check stage runs the
**product's** `typecheck` script, and this repository's root has none. That
stage is pass or fail, so with hundreds of errors it could not be switched
on. A count per code can: it holds what is there and lets nothing new in.

## What it counts

`tsc -p tsconfig.json --noEmit --pretty false --listFiles`, run in the
system's folder with the `tsc` of the root's `node_modules`
(`ctx.appBin('tsc')`), by the root's **`tsconfig.json`**: `checkJs`, not
strict, every `.mjs`, `.js`, `.ts` and `.mts` but `node_modules`, `test/` and
`fixtures/`.

| rule | what | held? |
|---|---|---|
| `TS2339`, `TS2345`, … | one rule per TypeScript code, one finding per `<file>(<line>,<col>): error TS<n>` line of a source file | **yes, by the ratchet**: a code the baseline does not name is held at 0 |
| `suppressed-ts` | one finding per line of a checked file with a `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck` comment (`//`, `///`, `/*`, `/**` or a block comment's `*` line, any case): tsc prints no error for what they hide ([#298](https://github.com/omicron-soft/rational-trains/issues/298)) | **yes, at 0**: the baseline does not name it, as rt-max-lines holds `suppressed-max-lines` |
| `files` (a metric) | the source files tsc checked, from `--listFiles` | no |
| `files-with-errors` (a metric) | the source files with at least one error | no |

The adapter, `ci/static/rt-tsc.mjs`, keeps no message text: the rule, the
file and the line.

## The strict project (#307)

A second run, `tsc -p tsconfig.strict.json`, the same flags: the root's
config with `strict` and `skipLibCheck: false`
([TypeScript, phase 2d](../typescript.md#phase-2d-contracts-as-declarations-307)).

**The strict folders** are its `include`, widened a folder at a time, each
held by the ratchet once it passes:

| entry | since | `strict/*` left |
|---|---|---|
| `types/*.d.ts` | #307 | 0 |
| `quality/journal.mjs` | #307 | 4 (`TS2345` 2, `TS2322` 2) |
| `lib/**/*.mjs` (tests out, as in `tsconfig.json`) | #886, train #889 | 0 |
| `lib/**/*.ts`, from its first file, `lib/maintainability.ts` | #1167, train #1174 | 0 |

`lib/` came in with 43 errors in 10 of its files, fixed by JSDoc types,
narrowing and a typed cast where a value is known to be present (a
`Map.get` of a key the same function set), never a behaviour change.

- **Only the files the list names count** (#886). tsc checks every file
  they import too, under the same strict options, and prints its errors;
  the adapter reads the list with `tsc -p tsconfig.strict.json
  --showConfig` (its `files`, the `include` expanded) and drops every
  `strict/*` finding in a file outside it, so a folder is counted when it
  joins the list and not before. A `--showConfig` that fails or lists no
  file throws: the tool did not run.
- **Its codes are rules of their own**, `strict/TS2322`, `strict/TS7006`, …,
  beside the main project's: a file in both projects counts its error once
  in each. They are held by the same baseline file and only fall.
- **Both projects run, or the tool did not run.** A missing, malformed or
  empty `tsconfig.strict.json` throws as a broken `tsconfig.json` does, so it
  never reads as every `strict/*` code at 0.
- **`files`, `files-with-errors` and `suppressed-ts` count the union** of the
  two projects' files, each file once; a strict error in a file outside
  the list adds nothing to `files-with-errors`.

**A run that did not check the code throws** and reads **did not run**, its
reason the first such line, never a count:

- an `error TS` line with no file, or in a `.json` file: tsc reports a broken
  config that way (malformed JSON as `tsconfig.json(…): error TS1005`, an
  unknown option as `TS5023`, an `include` that matches nothing as `TS18003`,
  no `tsconfig.json` as `TS5058`, no `@types/node` as `TS2688`, after which it
  checks no source at all);
- a signal, an exit other than 0, 1 or 2, or a non-zero exit with no source
  line;
- no source file in tsc's list;
- no `tsc` in `node_modules/.bin`: run `npm install`.

**Never a counted `tsc/fatal`.** `ratchet.mjs --update` reads every code
missing from an `ok` result as 0, so a run that checked nothing, counted as
one finding, would lower the whole baseline to 0, and the train release
lowers from the head's run unattended. A "did not run" leaves the baseline as
it is, and a release run fails on the missing result
([#1700](../static-analysis.md#a-release-needs-every-enforced-tools-result-1700)).

## Only in the system's own repository

The adapter exports `SYSTEM_ONLY = true`: `notApplicable()` in
`ci/static/run.mjs` reads it as **not applicable**, `the system's own types
are checked in its own repository`, wherever the system is not the
repository's root (`SYSTEM_DIR` is not `.`), whether or not a
`rational-trains.copy` record exists: the zip install writes none. A product
never edits its copy, so it sees no new check and no new failure, and its
own app's type check is untouched.

It has **no `FROM_APP`**. In this repository, a checkout without
`typescript` or `@types/node` reads **did not run**, its reason named, never
"not applicable" and never zero findings.

## The baseline

`ci/static/system-baseline/rt-tsc.json`, in the system's own folder for the
reason [rt-jscpd](rt-jscpd.md#the-baseline) gives.

The first baseline is the car's cloud run on `train/0.7.11` of 2026-11-03,
after the train's other cars: 472 errors in 93 files, 257 of them `TS2339`,
written with the CEO's approval of that first baseline
([#285's comment](https://github.com/omicron-soft/rational-trains/issues/285#issuecomment-6605970978));
any later raise needs its own. Nothing was fixed first: paying it down is
the Ambulance's work, the most frequent codes first, and a real defect among
them becomes a fix car.

The first paydown is #884's (train #889): every `TS2339` in `quality/`,
`market/` and `move/`, by JSDoc types alone, never a cast to `any` and never
a behaviour change. Two shapes made most of them, and their fixes are the
pattern for the rest:

- **An options object destructured with `= {}`** (`f(x, { token, post = false } = {})`):
  a key with no default is not on `{}`'s type. The fix is one `@param` with
  every key typed (`typeof` the default where there is one), and a `@param`
  for each parameter before it: TypeScript pairs them by position.
- **A union result read without narrowing** (`{ ok: true, value } | { ok: false, error }`):
  with `strict` off, `!r.ok` and `r.error !== null` do not narrow it. The
  fix is the missing keys as `?: undefined` on each side of the `@returns`.

The second is #885's (train #889): the other 137 `TS2339`, in `train/`,
`cloud-reviewer/`, `ci/` and `lib/`, the same way, which takes the code to
0; 27 other findings went with them (`TS2345`, `TS2353` and others the same
types answered). Three more shapes came up:

- **An array or a `let` built up piece by piece** (`const rows = []`, then
  `rows.push(...)` of rows with different keys): a `@type` on the
  declaration with every key the code reads.
- **A tuple inferred as an array** (`values.map((v) => [v, re(v)])`): a
  `@type {[string, RegExp][]}` on it, or `@returns {Generator<[number, string]>}`
  on a generator that yields pairs.
- **A Node error's `code`** (`child.on('error', (error) => error.code)`): the
  callback's parameter typed `NodeJS.ErrnoException`.

The first `strict/*` counts are #307's, measured on `train/0.7.14` after
the train's other cars (43 in 6 files), written with the CEO's approval of
that first strict baseline
([#307's comment](https://github.com/omicron-soft/rational-trains/issues/307#issuecomment-6612287848)).
39 of those 43 were in files the list did not name (`quality/bigquery.mjs`
31, the SQLite journal's files 6, `train/release-files.mjs` 2), counted
because `lib/settings.mjs` and `quality/journal.mjs` import them. #886
counts only the named files and adds `lib/`, which takes `strict/*` from 43
to `quality/journal.mjs`'s 4, the baseline lowered from the car's cloud run.

## Time

**Its limit is 240 seconds** (`LIMIT_MS` in `rt-tsc.mjs`, #2709). On the
release's `E2_HIGHCPU_32` it usually takes 69 to 110 s, and on 2026-12-24 a
release's build on a slow machine of that type passed the shared 120 s and
lost the run (#2453). On `E2_HIGHCPU_8`, where the limits are four times as
long, a run of the same day took 132.0 s of its 960.

Its first runs took about 12 seconds over the system's 232 files, and about
6 more for the strict project. Since #886 the strict project takes about as long as the main
one (17 and 20 seconds on an 8-core machine at a load of 3): `lib/`'s
imports reach most of the code. Its `--showConfig` takes under a second.

## Running it locally

```bash
node ci/static/run.mjs rt-tsc
node ci/static/ratchet.mjs
node_modules/.bin/tsc -p tsconfig.json --noEmit --pretty false   # every error, with its message
node_modules/.bin/tsc -p tsconfig.strict.json --noEmit --pretty false   # the strict project's
```

After `npm install` the numbers are the cloud's.
