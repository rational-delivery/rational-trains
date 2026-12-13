# Rules for every agent in this repository

The system's rules live in [`instructions/`](instructions/), read on demand by
the step or role that names them ([`instructions/INVENTORY.md`](instructions/INVENTORY.md)
lists each with its home).

**Decisions live in issues. Configuration lives in files.** A train's and a
car's settings are head lines on their own issues; a deployment's are its
files ([the settings](docs/designs/rational-trains-settings.md)).

The words these files use have one meaning each, defined once in the glossary, [`docs/glossary.md`](docs/glossary.md); a page links to its entry instead of defining a word again (omicron-soft/rational-trains#1573).

Every session reads [`instructions/todo.md`](instructions/todo.md), the to-do rule, before it ends or writes the to-do list: reconcile, then write (omicron-soft/rational-trains#1294).

Every session reads [`instructions/sessions.md`](instructions/sessions.md), the session rules, before its first change: its own worktree, a git write run alone, a long body written from a file, a SHA read and never typed (omicron-soft/rational-trains#2139).

The product's direction is [`docs/product.md`](docs/product.md) and its principles [`docs/principles.md`](docs/principles.md): the to-do step and `train-groom` check every item and car against both as well as the to-do list; a conflict with the direction or a product principle is one question to the owner; a divergence from an engineering recommendation is explained in the car's plan and noted to the operator, never a stop (omicron-soft/rational-trains#1578, omicron-soft/rational-trains#2326).
