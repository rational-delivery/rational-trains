# The one command: how an agent reaches the code host

> **Status:** approved · **Issue:** #1582
>
> **Built so far:** all of it on GitHub (#2921), and with a GitHub App as the factory's own account (#2960); another host's adapter answers the same arguments with its own calls.

A lane's brief, the skills, the instructions and the issue templates tell an
agent to run commands on the code host. They name one:

```bash
node rational-trains/train/host.mjs issue view 12 --json title,body
```

(`node train/host.mjs` in the system's own repository.) A text that names a
host's own tool sends an agent to that host wherever the deployment's repository
is: in the Forgejo trial the conductor noticed by itself that `gh` reaches
github.com.

- **The arguments are `gh`'s**, and so is what it prints on GitHub, its errors
  and its exit code included: `--json`, a `--jq` over the answer, a body from a
  file by its path or from stdin.
- **It answers for the deployment's repository** on the host `RT_CODE_HOST`
  names, from whatever folder it runs in. `-R owner/name` names another
  repository of that host. Another host, by `-R`, `--hostname` or an address, is
  refused.
- **The forms it has:** `issue` (`view`, `list`, `create`, `edit`, `comment`,
  `close`, `reopen`), `pr` (the same and `diff`, `checks`, `ready`, `merge`),
  `project` (`view`, `item-list`, `field-list`, `item-add`, `item-edit`) and
  `api <route>`, for the calls with no form of their own: a train's cars, a
  discussion's categories and its creation. Any other is refused by its name with
  exit 64, and nothing is sent. A refusal names an address without its user, its
  password and its query (#2955).
- **It goes through the host's one wrapper** ([the transport](transport.md)), so
  a call GitHub refuses for its limit turns to REST. It does not wait a limit
  out, since an agent's shell ends sooner: it fails with GitHub's words. One call
  may take 5 minutes.
- **Where the factory has an account of its own, the command acts as it**, and a
  token left in the agent's shell changes nothing ([below](#whose-account-a-call-runs-as-2960)).

## Whose account a call runs as (#2960)

One rule holds for every `gh` call of the factory, this command's, the ports', the
queue's and the dispatcher's alike, since each goes through `ghRun` of
`lib/code-host/github/gh/run.mjs`. With `RT_GITHUB_APP_FILE` unset there is
nothing to choose: `gh` gets the environment it was given. With
[a GitHub App](github-app.md):

| the call | runs as |
|---|---|
| for the product's repository, or naming none | the App: `GH_TOKEN` is its token, whatever `GH_TOKEN` or `GITHUB_TOKEN` the environment held |
| for another repository | the environment as it was: the person's login, or none |
| under a car's own identity | the car |
| for a board that a person owns | the person: [no permission of an App reaches it](github-app.md#who-acts-as-what) |
| made with `as: 'person'` | the person: the few calls that cannot be an App's (#2967) |

- **The repository is read from the arguments**, by `repoOfCall` beside `hostCall`
  in `lib/code-host/github/gh/calls.mjs`: `-R`, an `api` route, the `repository`
  or the search a GraphQL query names, an address in place of a number, wherever it
  stands among the options; then
  `GH_REPO`, where `gh` itself would take it. A person's text in an option is never
  read for one. A call that names none (a GraphQL call by a node's id, the limit's
  own reading) is the product's.
- **A board's call is known by what it asks**: `gh project`, a `projectsV2` route, a
  query with a board's fields. Whether a person or an organisation owns it comes with
  the App's token, so it costs no request. An organisation's board is the App's.
- **`api user` is asked as `api users/<slug>[bot]`**: GitHub answers the first for a
  person alone. So `account()` names the App, and a tool that keeps one comment in
  place looks for the App's. What it does with one the person's login wrote is #2962's.
  Where a person is meant, the call is made `as: 'person'`: who sent a message to a
  conductor, who runs the setup, and who makes a release on the public source.
- **A car's identity is known by what gave it**: the environment has a token and,
  beside it, the credential helper that `train/car-identity.mjs` sets for git. A
  token alone may be anyone's, so it is no such sign.
- **The token is asked for at each request**, so one near its end is replaced
  first. It has the factory's ordinary rights; the repository's self-hosted runners
  are read with a token for them alone, since that right is optional.
- **A 401 renews the token once** in a command, and a second is the error. The
  request is made again only where the first wrote nothing for certain: a read, one
  `api` request, and a command that writes in its last request (`issue comment`,
  `pr comment`, `pr merge`, `pr ready`). Any other write fails as one that may have
  landed, and so does not go out twice; a call that read the caller's stdin fails
  too. The next call has the new token.
- **No token, no call.** The error says why and what mends it
  ([when there is no token](github-app.md#when-there-is-no-token)), and nothing is
  sent with the person's login. A rate limit on the asking is waited out as the
  call's own. Local settings that do not read stop a call where they name an App,
  and only there.
- **The limits are kept by account** ([the transport](transport.md)): GitHub counts
  the App's calls apart from the person's.

What does not start in this process goes the same way. The heartbeat writes this
command for the installed watchdog to comment with, so the token is made when the
comment is. A timer's environment is its own, so the command carries the names in
`HANDED_ON` of `lib/settings.mjs`: where the product, the deployment, its settings and
the App's file are, and no secret. A beat of an older release, or of a deployment without an App, still
holds the host's own tool. The to-do list's reader asks in a process of its own,
so the status server is not held while it waits.

## With a car's identity

Where `RT_CAR_TOKEN_FILE` is set, or the factory has an account of its own (#2964), a lane runs it through
`train/car-identity.mjs run -- node <path>/train/host.mjs <arguments>`
([train lanes](../train-lanes.md#a-cars-own-identity-1463)). The guard reads the
arguments as it reads `gh`'s and refuses, before anything is sent, a merge, a
delete, a write of a ref, a GraphQL mutation and the conductor's operations. For
this command it also refuses:

- another repository or another host, in `-R`, a bunch of short options that ends
  in it (`-cR`, #2955), an `api` route or an address
  given in place of a number, and a route that is no repository's;
- every GraphQL query: it can name any repository, and the guard does not read
  queries. `issue view`, `pr view` and the REST routes answer a car's reads;
- an option before the command, and a Node option before the script.

With the identity off, nothing is checked and the command runs as it is.

## What still says `gh`

A text about GitHub itself: a person's sign-in, the setup before the system is
in the repository, the system's own issues, GitHub's limits. Each is in
`lib/code-host/outside/on-purpose.txt` under its reason, and a new one fails
`lib/code-host/outside.mjs`.
