# An account of their own for your trains: a GitHub App

Without one, your trains act on GitHub with your login: their comments, pushes
and pull requests carry your name, and they share your limit of requests. A
GitHub App is an account of their own. It is optional: everything works without
it, and you can add one or take it out at any time.

## What changes for you

- **The trains write under their own name**, such as `my-trains[bot]`, and use a
  limit of their own. A commit keeps the name and address git has on your machine.
- **Your own work stays yours.** The App takes nobody's access away: you and your
  team sign in, push and merge as before.
- **The go stays a person's.** An App never gives one. The setup asks who does,
  if nobody is named yet (the setting `RT_OWNERS`), and each of them gives a go
  under their own login.
- **GitHub starts to notify you of what the trains do.** It tells nobody of their
  own comments, so you heard nothing while the trains used your login. To hear
  less, open the repository on GitHub and set **Watch** to **Participating and
  @mentions**.

### Services that review your pull requests

CodeRabbit, Copilot or a Claude action go on working, but the author of each of
the trains' pull requests is now the App, and some services skip a bot's:

- **CodeRabbit**, on a plan with seats, reviews the pull requests of an author who
  has a seat: [its page on missing
  reviews](https://docs.coderabbit.ai/pr-reviews/missing-reviews) says how to
  allow another.
- **A Claude action** in your workflows runs for a bot only where the workflow
  names it: add the App's name to the action's list of allowed bots.
- **Any other**: look in its settings for pull requests opened by bots.

The trains' own reviews do not depend on any of them.

## What the App may do, and why

The App is private: only the account that owns it can install it. It receives no
events from GitHub, and it reaches only the repositories you add to it.

| GitHub's permission | why the trains need it |
|---|---|
| Metadata: read | find the repository, its collaborators and the rules of its branches |
| Issues: write | file, edit, label and close issues, and comment |
| Pull requests: write | open, edit and merge pull requests |
| Contents: write | fetch and push branches, write tags and releases |
| Commit statuses: write | write a commit's status |
| Checks: read | read the checks a merge waits for |
| Actions: read | read the workflow runs behind those checks |
| Discussions: write | post reports and comments on Discussions |
| Workflows: write | push and merge a change to your workflow files |
| Organization projects: write | only where your trains have a board and an organisation owns it |
| Dependabot alerts: read | optional: without it, the alerts are said as not read |
| Administration: read | optional: tells when no runner of yours can take a job |

## Who can make one

The account that owns the repository owns the App:

- **your own repository**: you;
- **an organisation's**: one of its owners, or a member they let manage its GitHub
  Apps. If you are neither, the setup says so and changes nothing: ask one of
  them, or skip the step, and your trains go on with your login.

## Make one, or connect one

The setup offers it as one of its steps. For that step alone, at any time:

```sh
rt setup --only github-app
```

- **make**: run it in a terminal of your own. It prints an address of your own
  machine. Open it, press its one button, and GitHub shows the App with everything
  filled in. Change its name if you like, and confirm. GitHub then asks which
  repositories to put it on: choose yours. The page works once, for ten minutes.
  If your browser is on another machine, first run there the `ssh -L` line the
  step prints: it leads the page's address to this machine. If the browser still
  ends on a page it cannot open, copy that page's address and paste it into the
  terminal.
- **connect**: for an App you have already. Give its client ID and the path of a
  private key you downloaded from the App's page, never the key itself.
- **reuse**: offered first where another repository on this machine uses an App
  of the same account.
- **kept**: offered where a key is kept here that no repository uses yet, such as
  a new App whose checks did not pass the first time.
- **skip**: nothing changes.

The setup then reads the App with the same checks as the doctor. Only when none
of them fails does it switch the App on. Otherwise it says what is missing, and
your trains go on with your login.

The App's key is kept on this machine in `~/.config/rt-train/github-apps/`, in a
file only you can read. It is never shown, and it never goes into your
repository. A key that is there already is not written over without your yes.

## One more repository

- **Of the same account**: run the step in that repository and answer **reuse**.
  It opens the page that adds the repository to the App. There is no second App
  and no second key.
- **Of another account**: it needs an App of its own, since a private App reaches
  only its own account's repositories.

## Several people, several machines

- **Another machine connects the same App with a key of its own.** On the App's
  page, generate one more private key, download it there and answer **connect**.
  Never copy a key from another person or machine: each can then be taken back
  alone.
- **Machines that share an App share its name**, so they keep one set of status
  comments instead of one each.

## Undo it

```sh
node rational-trains/train/setup/github-app/undo.mjs
```

It takes the setting out and removes the App's short-lived tokens from this
machine. The trains use your login again.

The App itself stays on GitHub. To delete it, open its page, which the command
prints: **Settings**, **Developer settings**, **GitHub Apps** of the account that
owns it, then **Advanced** and **Delete GitHub App**. Delete the key's file too,
unless another repository on this machine uses it.

How it works inside is in [the factory's own
account](designs/code-host/github-app.md).
