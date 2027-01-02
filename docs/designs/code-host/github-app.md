# The factory's own account: a GitHub App

> **Status:** approved · **Issue:** #1966
>
> **Built so far:** the key file, the tokens, the permissions and the host's part that answers them (#2959); the factory's calls of the code host (#2960); git's fetches and pushes (#2961); what stays a person's, and the update and the reviewers as the App (#2967); what the doctor says of it (#2965); a car's token (#2964); the setup's step that makes an App or connects one ([#2966](#the-setups-step)); one train taken end to end as the App, with no login of a person ([#2968](#one-train-end-to-end-2968)). What no test can show is [the first run's](#what-only-a-real-app-can-show).

Without an App the factory acts on the code host with the login of the person
whose machine it runs on, and shares that person's limit of 5,000 requests an
hour. An App is an account of its own: its own name on a comment, its own limit,
and tokens that live an hour and can be held to one repository and to named
permissions. It is offered and never required. With `RT_GITHUB_APP_FILE` unset
there is no App, and every call, fetch and push is the person's, as before.

Each installation has an App of its own, private to the account that owns the
repository. One App for everybody would need its private key on every machine, or
a server of ours that makes tokens.

## Who acts as what

| who | with an App | without |
|---|---|---|
| the factory's calls: the tick, the queue, the release, the reviewers, the to-do list | the App (#2960) | the person's `gh` login |
| the factory's fetches and pushes | the App (#2961); a commit keeps the name and address of the checkout's git | the machine's own git credentials |
| a car, in the commands it runs through [its identity](../train-lanes.md#a-cars-own-identity-1463), and the executor's driver in its fetch and push | `RT_CAR_TOKEN_FILE` where set, else the App, with a token for the one repository and a car's rights (#2964) | `RT_CAR_TOKEN_FILE` where set, else the person's login; the driver the person's |
| a comment or an issue the factory wrote | `<slug>[bot]` (#2962) | the person |

**What stays a person's, App or not:**

- registering the App, installing it and accepting a permission it asks for anew;
- the go, the Authority and a check the owner allows red: an App never approves
  (#2963);
- what reaches past the product's repository ([below](#what-stays-a-persons));
- a board that a person owns: no permission of an App reaches it;
- a `git push` the person types in the same checkout (#2961).

## What stays a person's

`PERSONS` in `lib/code-host/github/person.mjs` is the one list (#2967). Each of these
uses the person's `gh` login where there is one, and never the App's token.

| what | why no App can | with no login on the machine |
|---|---|---|
| the system's release on its public source | that repository is another account's, where this App is not installed | it goes on the train's manual tail with its command; the product's own release is done |
| the star on the public source | a star is given by a person | it is not offered |
| a rehearsal of the setup or of a release | it makes and deletes repositories of the person's own account | it refuses before it makes anything |
| an update's reading of the system's releases | they are on the public source too | the update stops before it changes anything |

- **The public release** is made by the person, and it is the person's account that is
  checked against `RT_OWNERS`.
- **The rehearsal** asks `gh auth status` first, and only where an App is set. What it
  starts is given no App, since the repositories it makes have none:
  `RT_GITHUB_APP_FILE=none` in its environment, which holds over a settings file
  that names one. git's words that a session of the factory hands on still reach
  the product's own repository as the App, where a release's rehearsal fetches from.
- **A product of someone else needs none of the first three**: its trains run with no
  personal login on the machine. Its update reads the system's releases with one, so
  `gh auth login` is still needed there.

## The host's part

An App is GitHub's way to have an account of one's own. Another host has a bot's
account, so the code asks the host and never whether there is an App. `own` is an
optional part of a host's adapter, and `factoryAccount(host, { env, settings })` in
`lib/code-host/hosts.mjs` reads it, for the product's host by default. It gives
`null` where the host has no such part or the deployment has set none: the
person's login is then used. Otherwise:

| of the account | what it is |
|---|---|
| `login` | the name the host shows on what it writes, `<slug>[bot]` on GitHub |
| `token({ repo, rights })` | `{ token, expiresAt, narrowed }`, for one repository and the rights asked |
| `refused({ repo, rights }, token)` | the host answered 401 to this token, so no process is given it again |
| `gitEnv({ repo, cwd })`, optional | the environment git runs in as the account, for one repository ([below](#git-as-the-app)) |
| `found`, optional | the variables that name the account to a process whose environment holds nothing else, and no secret: a car's git helper finds it by them (#2964) |

- **Rights are in the system's words** (`code`, `prs`, `issues`), each `read` or
  `write`; the adapter turns them into its host's own. A call asks for what it
  needs, never for all the account has.
- **`token` is synchronous**, as the runners that need it are, and answers from a
  file where it can. A process that lives long keeps no token: it asks each time.
- **`expiresAt` is `null` for a token that never runs out**, and `narrowed` is
  `false` where the host cannot hold a token to what was asked. It can then do all
  its account can, and the caller's own checks are what is left.
- **No token is an error, never another login** ([below](#when-there-is-no-token)).

No file outside `lib/code-host/github/` imports the App or reads
`RT_GITHUB_APP_FILE`, but [the setup's step](#the-setups-step) that makes one (#2966) and the
settings' own line. A test reads the whole tree for it.

## The key file

`RT_GITHUB_APP_FILE` names it: a setting of this machine, in `rational-trains.env`
or the environment, refused in the product file. It holds the one secret that
does not run out, so:

- it is JSON with three names, those of GitHub's own answer when an App is made:
  `client_id`, `slug` and `pem`. Any other is ignored; the client secret and the
  webhook secret do not belong there;
- it is used only at mode 600, and only outside every git checkout;
- a wrong mode, a wrong shape and a key that is no RSA key are each refused in a
  line that names the file and no byte of it.

```json
{ "client_id": "Iv23…", "slug": "my-trains", "pem": "<the private key GitHub gave, each end of a line as \n>" }
```

## The setup's step

`train/setup/steps/35-github-app.mjs` (#2966) is optional, and offered only where the repository's host is GitHub. What a
person reads of it is [the public page](/public/docs/github-app.md). Its parts are in `train/setup/github-app/`:

| file | what it does |
|---|---|
| `github.mjs` | the manifest, from `rowsFor`; the addresses of GitHub's pages; the one exchange of a code for the key; who owns an App |
| `exchange.mjs` | a server on 127.0.0.1 for one answer: a free port, ten minutes, then gone |
| `files.mjs` | the key files in `~/.config/rt-train/github-apps/` (folder 700, files 600), and the App of an account this machine holds |
| `undo.mjs` | `node rational-trains/train/setup/github-app/undo.mjs`: takes the setting out and removes the kept tokens; the key's file stays |

- **The exchange.** The page is at a random path, and the answer is taken only with the `state` the form was given, once,
  and before the time is out. A request whose `Host` is not the server's own is refused. The page is
  on this machine alone, so for a browser elsewhere the step prints an `ssh -L` line with the same port. A pasted address goes through the
  same checks, and is not shown as it is typed, since it holds the code. Of GitHub's answer only `client_id`, `slug` and
  `pem` are kept.
- **A new key is kept at once**, under a name that is free, because GitHub gives it once. If a check then fails, the App is
  not switched on and the next run offers it as `kept`. A key the person brings is checked under a hidden name beside its
  place and moved there only when it works, so a failure leaves nothing.
- **Which App is offered again.** `reuse` is one another checkout uses: the checkouts are those the schedule names, and each
  one's own settings name its file. `kept` is the newest in the setup's own folder that none of them uses. They are two
  answers, so neither stands in for the other. GitHub says whose each App is, and only the repository's owner counts.
- **Switched on last.** `setup.account` reads the App together with the owners. With no line at the level `fail`, `RT_OWNERS`
  is written where the step asked for it, then `RT_GITHUB_APP_FILE`. The step then has the machine and machine-install
  steps [read again](../setup-wizard.md#a-step-that-changes-what-others-read-2966).

## How a token is made

`lib/code-host/github/app/`: `account.mjs` is the part above, the key file's
reading and the kept tokens, and all a caller loads. `token.mjs` is the process that
asks and keeps, `mint.mjs` signs and asks GitHub, `rights.mjs` is the table, and
`git.mjs` with `credential.mjs` is [git's side](#git-as-the-app). `check.mjs` reads the App for
[the doctor](../doctor.md#with-a-github-app-2965).

1. **A JWT** signed RS256 by `node:crypto`. Its `iat` is 60 seconds back and its
   `exp` nine minutes ahead, so a clock a little off either way still asks for no
   more than GitHub's ten minutes.
2. **The installation**, found by the repository. It says what the App was given,
   so a right it lacks is refused by its name, before a token is asked for.
3. **The token**, for that one repository and the permissions asked. A request
   that named none would be given all the App has, so an empty set is refused.

The requests go by `fetch`: GitHub takes a JWT after the word `Bearer`, and `gh`
sends another. A caller that is synchronous has them made by `token.mjs` run as a
process, which reads what is asked on stdin and prints the token on stdout: never
in an argument, never in a log.

**A token's shape is not assumed.** GitHub's installation tokens went from 40
characters to about 520, with dots
([its notice](https://github.blog/changelog/2026-10-02-stateless-github-app-installation-tokens-rolled-out/)).
Any printable line is taken, and `cloud-reviewer/lib/scrub.mjs` hides both forms
and a JWT.

## The permissions

`RIGHTS` in `rights.mjs` is the one table. A token, the setup's manifest (#2966)
and the doctor (#2965) read it, the last two through `rowsFor({ board, ownedBy })`.

| right | GitHub's permission | what needs it |
|---|---|---|
| `repository` | `metadata: read` | the repository, its collaborators and the rules of its branches |
| `issues` | `issues: write` | issues, labels, a train's cars, comments |
| `prs` | `pull_requests: write` | pull requests: opened, edited, merged |
| `code` | `contents: write` | fetches and pushes, tags, releases |
| `statuses` | `statuses: write` | a commit's status |
| `checks` | `checks: read` | the checks a merge waits for |
| `runs` | `actions: read` | the workflow runs and jobs behind them |
| `discussions` | `discussions: write` | reports and comments on Discussions |
| `workflows` | `workflows: write` | a push or a merge that changes `.github/workflows/` |
| `boards` | `organization_projects: write` | an organisation's board: read, items added, fields set |
| `alerts`, optional | `vulnerability_alerts: read` | Dependabot's alerts; without it they are said as not read |
| `runners`, optional | `administration: read` | tells that no self-hosted runner online can take a queued job; without it that job is waited for to the time limit |

- **The factory's ordinary calls ask `ordinaryRights(settings)`**: every row that
  is not optional. An optional right is asked alone, by the call that needs it, so
  an App without it stops that call and no other.
- **The board is asked for only where there is one and an organisation owns it.**
  It is a permission of the organisation; the repository's own Projects permission
  does not stand in for it. With `RT_BOARD_NUMBER` unset or `none` it is not asked.
  With a person's board it is left out of the request, since no App can have it.

## The cache

Tokens are kept as `lib/gcloud.mjs` keeps its own, in `rt-github-app-tokens` under
the machine's cache folder (`XDG_CACHE_HOME`, else `~/.cache`): the folder at mode
700, a file at mode 600 for each App, repository and set of rights.

- **A token with five minutes or less left is not served**, so a call that starts
  with one can end with it.
- **Many that ask at once make one request.** The asking is under one lock, and the
  file is read again once the lock is held. After 30 seconds the lock is waited for
  no longer, and a second token is the worst of it.
- **A token GitHub answered 401 to is taken out** by `refused`, for every process. A
  word that comes late, about a token already replaced, leaves the new one.
- **A folder that cannot be written** costs a request at each call, and says so on
  stderr.

Nothing clears the folder: what is in it is worthless an hour later.

## When there is no token

The call fails with the reason and what mends it. The person's login is never
taken in its place: a write would go out under the wrong name, and nobody would
know that the App had stopped working.

| what happened | what the line says |
|---|---|
| the key file cannot be used | the file, and what is wrong with it |
| the App is not on the repository, or is suspended | where it is added, or who lifts that |
| it was not given a right | each permission by name, `contents: write`, and where it is added and accepted |
| GitHub did not take the signature | the clock, where it is more than a minute off GitHub's, by how much; else the key |
| a rate limit, a failure, no answer in 15 seconds | that, as a `gh` error says it |

The error has `noToken: true`, which says that nothing was sent with it, so a write
did not land. Its words are on `stderr` too, and a timeout has the code `ETIMEDOUT`:
where a runner reads a `gh` call's limit or lost answer
([the transport](transport.md)), it reads this one's and waits as for its own. GitHub's
own words are never quoted.

## git as the App

`gitEnv({ repo, cwd })` is an optional part of the account: the environment git runs in, for the product's
repository and no other. `lib/code-host/own-git.mjs` gives it, by the host `RT_CODE_HOST` names: `takeOwnGit()`
puts it in a process at its start, and each child has it. A host without the part, or a deployment without an App,
leaves the environment as it was given. A shell runs one command in it:
`node lib/code-host/own-git.mjs git fetch -q origin main`.

Who takes it: the dispatcher's tick, with the fetch of `dispatch.sh` and the activation before it; the conductor, in
the line that starts its session; the queue, the train's release, the to-do list, the locked tests; the setup, at
each command, so that an App connected in a run serves the rest of it, and its proof filer alone; the installed
session hook, the catch-up that makes the same move by hand, and the nightly tests' launcher, which read the App from `rational-trains.env`;
the update, for every git it runs or starts, and the session that repairs one; the reviewers on this machine, for the fetch before a
checkout (#2967).

It is made of git's own `GIT_CONFIG_*` variables, after those the environment holds already:

- **git's helpers are cleared for the product's two addresses** (with and without `.git`), and
  `lib/code-host/github/app/credential.mjs` is set in their place. git runs it at each ask, so a push begun after a
  token ran out has a new one. Where the host refuses a token, git says so to the helper, which takes it out of the
  cache.
- **git asks the helper before it sends any login.** With `http.emptyAuth` set for the two addresses, git sends no
  password a person keeps in `~/.netrc`, which it would otherwise do before it asks a helper.
- **Every other address of the product leads to those two.** An `ssh` remote, `origin` under an alias of
  `~/.ssh/config` and a rewrite of the person's to `ssh` are each read over https. A rewrite takes every address that
  begins as it does, and the longest wins: so a remote or a submodule of another repository whose name begins the same
  has a rule of its own, and goes where it went, and so does any address that goes on after the product's name with a
  `-`, a `_` or a `.` (#2986). One that goes on with a letter or a digit, named by no remote and no submodule, is the
  one case that is not known, and is read over https with the person's login: give it a remote. A
  person's own rule for exactly one of these addresses would win over the App's, so it stops the process.
- **No token is in it**, nor in a process's arguments, a remote or the checkout's configuration: nothing is written
  there. A `git push` a person types in the same checkout has none of these variables and asks their own helper.
- **A commit keeps its author**: the name and address are the checkout's.

**The rights are those of the command.** The helper finds the git command that asked, among its parent processes. A
fetch asks `code: read` and a push `code: write`. A push asks for `workflows` too where it changes a file under
`.github/workflows/`: against its branch as last fetched, and in the commits that no branch of the remote pushed to has,
whatever another remote holds (#2986). What it sends is read as git reads it: the refspecs of its words, else
`remote.<name>.push`, else the branch checked out, with each `*` put to the refs it takes. Where that cannot be told, the
right is asked for.

**What signs in by itself is refused first.** git asks no helper where a remote's address holds a password, where a
rewrite leads to one, or where a header says `Authorization`. So the configuration in force, an inherited variable's
included, is read before the network. One of these that applies to the product's repository stops the process with its key
and never its value. One for another repository is kept, as is all other configuration, and the conductor's line holds
the App's variables alone: what the tick inherited may be another host's secret. The checks are
`lib/git-credentials.mjs`, shared with a car's identity, which refuses them for every repository.

**A session in tmux has the server's environment**, which the process that starts it never sees (#2986). So before its
command starts, the pairs it holds are read against the App's own: one that would sign in to the product's repository, or
lead it elsewhere, is left out and said by its key in the pane, and the rest stay. A header with no address of its own is
for every host, so it goes whole; `GIT_CONFIG_PARAMETERS`, what `git -c` gave one command, goes too.

**A car's git stays the car's** (#2964): where the environment already has the helper of a car's identity,
`own-git.mjs` leaves it as it is, since the App's own rights are more. A call of the code host there keeps the car's token
too (#2986). Where the App gave it, a limit it meets is kept by the App's name, and a 401 takes the token out of the
cache, so the next command has a new one. That holds for the factory's own tools, `train/host.mjs` among them: what a car's
`gh`, run by its name, was answered is not seen.

**Without a token git stops.** The helper says why on stderr and tells git to quit, so neither the person's helper nor
a prompt is tried. Two processes go on with the person's login in one case, where the settings cannot be read at all: the
tick's fetch and the activation, since the release that reads them may be what they fetch (#934).

## Other hosts

What each has for this part, from its documentation; neither is built.

| | Forgejo (#1968) | GitLab (#1967) |
|---|---|---|
| the account | an account made for the factory; the documentation names no kind of its own for a bot | the bot user a project access token brings, `project_<id>_bot_<random>`, which takes no paid seat |
| who makes the token | that account, in its settings, or by the API with its password | a Maintainer or an Owner; on gitlab.com it takes a paid plan |
| held to one repository | yes, to chosen repositories, and then with the repository and issue scopes alone | yes, the token is the project's |
| held to the rights asked | no: its scopes are chosen once, when it is made | no: its scopes are chosen once, and a project's token makes no other |
| its end | none is named, so `expiresAt` is `null` | a date, a year away at most by default; it can renew itself (`self_rotate`), and the old one ends at once |
| what the part answers | the token of its own file, `narrowed: false` | the same, with its date |

([Forgejo's scopes](https://forgejo.org/docs/v15.0/user/authentication/token-scope/) and
[its API](https://forgejo.org/docs/v15.0/user/api-usage/);
[GitLab's project access tokens](https://docs.gitlab.com/user/project/settings/project_access_tokens/)
and [their API](https://docs.gitlab.com/api/project_access_tokens/).)

So on both a car cannot be given less than the factory has, and the guard's own
refusals are what holds it (#2964).

## Testing it

No test has a real App or a real key. `githubApp(t, world)` in
`ci/test/fixtures/github-app.mjs` makes a key and its file, and stands in for GitHub
on 127.0.0.1: it checks the signature and its times by its own clock, and gives
tokens of 300 characters. Its `env` leads every process a test starts to it, by a
preload of the test's own. The product has no setting for GitHub's address: one could
send a signature, and then a token, to somebody else.

`privateRemote(t, { repo })` in `private-remote.mjs` beside it is github.com for git: a bare repository behind a
server of the test, which records who signed in. `appMachine(t)` in `app-machine.mjs` puts the two on one machine with a
person's own login, so a test sees at once whose was used.

### One train end to end (#2968)

`ci/test/github-app-smoke-2968.test.mjs` takes the train of `ci/test/port-smoke.test.mjs` over GitHub's own adapter, its
real runners and git's environment, from the setup's step on. Its world is in `ci/test/port-smoke/`:

| file | what it stands in for |
|---|---|
| `as-app.mjs` | the machine with no login of a person, the product's repository, and the owners in their browsers |
| `app-github.mjs` | GitHub behind `gh`: it takes only a token the App's stand-in gave, and keeps what each call asked for |
| `app-clock.mjs` | an hour that passes for GitHub and for the machine at once |

- **Each call names the permission GitHub's documentation asks for it.** One that its token lacks is refused, and one
  that `RIGHTS` lacks fails the test by its name and the call's.
- **What the train did not use:** `statuses: write`, which the size report of a pull request needs
  (`quality/pr-size.mjs`; the train reads statuses alone), `discussions: write`, for the reports, and
  `administration: read`, for a job that waits for a self-hosted runner. The test holds this list, so a permission that
  the walk stops using shows there.
- **A car's merge is refused by its identity's guard**, before anything is sent. No permission could do it: GitHub merges
  with `contents: write` and `pull_requests: write`, and a car needs both for its push and its pull request. A process
  that went past the guard with the car's token could merge, where no rule of the branch stops it.

### What only a real App can show

For the owner's first run, since each rests on GitHub's own answer:

- the manifest's whole flow in a browser, and its return to the address on 127.0.0.1 (#2966);
- the limit of requests, which GitHub counts for each installation;
- a board of an organisation, read and written with `organization_projects` (#2960);
- whether GitHub answers `current_user_can_bypass` to an App's token. Without it one warning of the doctor about a ruleset
  stays (#2965);
- whether an App's edit can be folded into a person's recent revision of an issue, which the go's evidence reads (#2963);
- whether GitHub lets an App edit another account's comment. The factory never tries: it writes a new one that links the
  old (#2962);
- whether a car's token, which cannot read commit statuses, misses a check that is reported as one (#2964).
