# The one command: how an agent reaches the code host

> **Status:** approved · **Issue:** #1582
>
> **Built so far:** all of it on GitHub (#2921); another host's adapter answers the same arguments with its own calls.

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

## With a car's identity

Where `RT_CAR_TOKEN_FILE` is set, a lane runs it through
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
