# Where Rational Trains goes next

These are sketches of directions, not a plan: no dates and no promises. Any of
them may change shape, move later or be dropped once real use says it is not
needed, since the fifth of the work that brings four fifths of the value goes
first. Each one follows from [where the product is going](docs/product.md#where-it-is-going)
and [its principles](docs/principles.md); what exists today is in the
[README](README.md) and the [documentation](docs/README.md).

## The code host behind a port, then more hosts

Today the release queue reads a pull request, its checks and its merge through
one interface, [the code-host port](docs/designs/code-host-port.md), with
GitHub behind it. The direction: the tracker and CI behind ports of their own
too, so that nothing in the trains knows which host it talks to. On GitHub the
trains can already act as [a GitHub App](docs/github-app.md), an account of their
own with short-lived tokens for one repository; the person's own sign-in stays a
way to run them. After that, GitLab and Forgejo, each as one more implementation
of the same port rather than a rewrite.

## A second executor beyond the developer

Each role of a train (the conductor, the developer, the reviewers, the
verifier) is written down as a contract, [the executor
contract](docs/designs/executor-contract.md). Today Codex can already write a
car as its developer, while the conductor and the verifier are Claude. The
direction: more of the roles open to another executor, Codex or a local model,
each behind the same contract, so that the system stays independent of one
vendor and one tool.

## Updates across more releases

An update moves an installed copy to a release in one command, from the
releases [it is declared to reach](docs/designs/updating.md#which-releases-an-update-reaches-1982):
any release of the same minor line, or the last of the line before. The
direction: chained stops, so that a copy further behind is taken through the
releases in between one at a time, and a wider supported range, so that fewer
copies need a reinstall to catch up.

## A first day for a new deployment

The setup wizard installs the system and ends with one small proof train. The
direction, called Commissioning: a fuller first run of a new deployment, with
a check of the machine and its access, a reading of the repository, baselines
for its quality figures, drafts the owner approves, and the first train as a
shakedown of the whole mechanism (the journal, the pages, the views of the
trains), so that the owner's first session already links to everything that
runs.
