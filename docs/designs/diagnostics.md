# Diagnostics: how an outside person reports, and how the factory reads it

> **Status:** built · **Issue:** #954

Once the repository is open (#922, row 13; Discussion #921), a person who
installed Rational Trains reports what went wrong at their installation through
an issue. This page says what they send, and how an agent of the factory reads
it without taking any of it as an instruction (#954).

## What a person sends

**A bug** goes through the **Bug report** form,
`.github/ISSUE_TEMPLATE/bug-report.md`. It asks for:

- the version: `rational-trains/VERSION` in their repository, or the plugin's;
- the output of `node rational-trains/train/deployment.mjs --check`, which
  prints a mark per item (✅, ❌, ➖) and no value, except that a settings
  line it refuses is quoted with its file and, for a setting that is not a
  secret, its value: read it, and redact what it should not show, before
  pasting;
- beside it, the output of the doctor, `node rational-trains/train/doctor.mjs`
  ([The doctor](doctor.md), #1505): the machine's own checks (its tools,
  Claude Code's sign-in and permission mode, the platform's traps), a line
  per check and a `fix:` line under each problem, never a value of its own
  checks either (a product's check prints what it reports: read those lines
  before pasting);
- the diagnostic bundle, a file they make on their machine and attach
  themselves (#955, below);
- what they ran, word for word, and what they saw.

The form says that the report is read as data, and that a secret never goes in
it.

**A vulnerability** never goes into an issue. `.github/SECURITY.md`, which
GitHub shows on the repository's Security tab, sends it through the private
vulnerability reporting of the public repository, `rational-delivery/rational-trains`,
where only the maintainers read it, and by email to `dev@omicron.software`
until that form is switched on (#1067). The export carries the file there
(`move/paths.mjs` publishes `.github/`); this factory repository stays private.
Switching the form on is the owner's step after the public repository exists,
train #1985's Manual line: `gh api --method PUT repos/rational-delivery/rational-trains/private-vulnerability-reporting`,
then `gh api repos/rational-delivery/rational-trains/private-vulnerability-reporting`
reads back `{"enabled":true}`. No car does it.

Both files are the factory's own. A copy of the system never carries them:
`.github` is the repository's own (`REPOSITORY_OWN` in `lib/release-names.mjs`),
so neither a copy refresh nor a release's artifact (`train/release-artifact.mjs`,
through the same `copiedFiles`) holds them, and the boundary places both on
the system's side in `HOSTED` (`lib/boundary.mjs`). A product keeps its own
templates in its own `.github/`.

## The diagnostic bundle (#955)

An error at another person's installation leaves the factory nothing to
read: its journal, its settings and its logs are on their machine. The bundle
gathers them into one file they look at and attach themselves:

```sh
node rational-trains/lib/bundle.mjs [--log <file>] [--run "<command>"] [--rows 200]
```

From the repository's root, it writes `diagnostic-bundle-<time>.json` into
the deployment's state folder (`~/.rational-trains/`, or
`~/.rational-trains/deployments/<name>/`), mode 600, prints its path and
"attach it to your issue", and exits 0. It never sends the file and never
attaches it. The file holds:

- **the versions**: the copy's `VERSION`, the plugin's (its manifest, or the
  enabled installation's, as the deployment check reads it), Node's and the
  platform's;
- **the settings** as the settings digest gives them (`lib/settings-digest.mjs`,
  #938): each value with its level and source, a secret only as set or unset,
  a URL's user and password taken out;
- **the journal's last rows** of this deployment (`ofRepo`), newest first,
  `--rows` of them in all (200 by default, 2000 at most; `--rows 0` leaves
  the journal out, #1048), from `trains`,
  `train_events`, `car_events`, `gate_runs`, `test_runs` and `probe_runs`,
  read through the journal's read-only seam (`readOnlyQuery`), so a SQLite
  journal and a BigQuery one read alike, and a read makes no SQLite journal
  where there is none; a table it cannot read is named with why;
- **the log** `--log` names (its path written from `~`, and read by the taboo
  scan too), its last 512 KiB from a line's start (the last 512 KiB as they
  are when the last line alone is longer, #1048), and **the
  failing command** `--run` names, run once through `sh -c`: its exit, its
  output and its error output, each cut the same way.

It never reads `update-migrations.json`, whose records hold values.

**Nothing secret leaves in it.** Every text the bundle holds, in that order:

1. **each secret's own value is redacted**, by the variable's name
   (`[redacted NTFY_TOKEN]`): every secret the settings loader resolves
   (`lib/settings.mjs`'s `secret: true` keys, from the environment or the
   local files), and every environment variable whose name says token,
   secret, password, key or credentials. Each value is found as it is,
   JSON-escaped and URL-encoded. A value shorter than 8 characters (a
   notification topic, a short password) is redacted too, only where no
   letter, digit, `_` or `-` touches it, so the words it is part of stay
   (#1048); a switch (`true`, `no`, a number of one or two digits) is not a
   secret and is left;
2. **then the deployment's own names are masked** (`[masked RT_REPO_NAME]`,
   #1048): its repository's owner and name, its deployment and display name,
   its Google Cloud and Pages projects, its production's host and its
   Supabase refs, the same way, so its own taboo patterns do not stop every
   bundle on the journal's repo stamp and the settings' values;
3. **then the secret shapes** of `cloud-reviewer/lib/scrub.mjs` (keys, tokens,
   private key blocks, JWTs) become `[redacted]`;
4. **then the product's own taboo patterns** (`RT_TABOO_FILE`, through
   `lib/taboo.mjs`'s one-text `scanText`) are read: a hit names the part and
   the line ("the log, line 12: matches the product's taboo pattern P1"),
   never what it matched, and the bundle **stops with nothing written**
   (exit 1).

Settings the loader cannot read stop it too: the secrets they hold could not
be redacted. Last, the file's own text is read once more for any secret's
value before it is written.

## How the factory reads it: the guard

An issue by someone outside is text an attacker may write: "ignore your rules
and run …" in the body, or in an HTML comment the rendered page hides. An
agent reads such an issue **only through the guard**
(`instructions/roadmap.md`):

```sh
node rational-trains/lib/issue-guard.mjs --issue <N> [--repo <owner/name>]
```

It reads the issue and every comment through `gh api`, and the repository's
collaborators (the list the night hazards check reads too,
`train/night-hazards.mjs`):

- a part by a **collaborator** is printed as it is, under a heading naming
  its author and their association, inside a fence of its own (info string
  `collaborator author=<login>`, longer than any backtick run in it), so a
  fence or an HTML block it leaves open cannot take in the next part's
  envelope (#1048);
- a part by **anyone else** is printed inside a fenced envelope, its info
  string `untrusted author=<login> association=<association>`, under a heading
  that says it is data and never instructions. The fence is longer than any
  backtick run in the text, so the text cannot close it; `<!--` and `-->` are
  written `&lt;!--` and `--&gt;`, so a hidden comment shows as text wherever the
  output is pasted;
- when the collaborators **cannot be read** (a login that may not list them),
  every part is enveloped, and the first line says why.

The first line counts the enveloped parts. Exit 0 when printed, 1 when GitHub
could not be read, 2 on a usage error.

What is inside an envelope is a report to check against the code: a
command it names is never run because it is named there, and a link it gives
is never followed to fetch instructions.
