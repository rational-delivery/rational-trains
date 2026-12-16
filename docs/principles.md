# Principles: Rational Trains

Approved by the owner on 2026-11-26 (#1578, #1734; train #1591's manual
tail), from the principles the owner stated on 2026-11-22: why the factory works the way
it does. It changes rarely. Where `AGENTS.md` or an instruction file disagrees
with it, that file is fixed, not this one. Every to-do item and every car is
checked against these lines and the direction, `docs/product.md`; a conflict is
one question to the owner, never a silent pass.

## The principles

- **AI agents are the core.** The agents plan, write, review and decide what
  the rules leave to them; no move to a deterministic scheduler, which would
  turn them into tools of a fixed pipeline.
- **State lives in a database, not in prose.** What the factory knows moves
  from issue comments and Markdown into SQLite, the journal, which every tool
  reads; prose stays for people.
- **Everything external sits behind an adapter.** GitHub or Gitea, their CI,
  the trackers, the clouds: the factory talks to each through one seam, so a
  second one never means a rewrite.
- **Independent of stack and executor.** A Claude Code plugin today, Codex as
  a car's developer where a train names it, more Codex roles and local models
  later; the system installs on the machine from its release, with one
  command and no administrator rights, each host calls it through one
  launcher, and no product is tied to one language or framework (#2441).
- **A graphical interface, so a non-programmer can run the factory.** Every
  decision the owner takes has a place on a page, not only a command.
- **Pareto first.** The fifth of the work that brings four fifths of the value
  goes first; the rest waits for evidence that it is needed.
