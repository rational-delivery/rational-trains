# The system's changelog fragments (#1747)

A **system car** (side label `rational-trains`) of a train writes its note
here, as `rational-trains/changelog.d/<its issue>.md`, never in the
product's `changelog.d/`. A product car (the product's side label) writes
`changelog.d/<its issue>.md`, as before (its own `changelog.d/README.md`).
The side is the car's one side label (#1039).

The fragment **opens with its kind**, a line of its own, then flat bullets in
`CHANGELOG.md`'s house style, each ending with the PR and issue numbers:

```markdown
**Change:** breaking

- **The queue checks a system car's note** (#1747): its folder and its kind (PR #1980).
```

The kind is one of three:

- **`breaking`**: a setting renamed or removed (`lib/settings.mjs`'s
  registry); a journal schema change that needs `setup.sh --tables` or
  `--views`; a command or flag removed or changed in meaning; an instruction
  in `rational-trains/instructions/` that changes what a conductor or lane
  does. Each of its bullets has an entry in `HOP_NOTES`
  (`train/update-changes.mjs`) for the version its train releases, in the
  same PR, or the release stops and names it (#2541,
  [the notes' rule](/docs/designs/updating.md#the-hop-as-one-list-2208)).
- **`feature`**: something new the system can do, with nothing above.
- **`fix`**: a defect mended, with nothing above.

The release queue (`train/release-queue.mjs`, its start check in
`train/queue-notes.mjs`) holds a car into a train branch, nothing merged,
when a system car brings no fragment here, when its fragment's first line is
not `**Change:** breaking`, `feature` or `fix`, or when a car's fragment is in
the other side's folder. The refusal names the file and the three kinds:
fix it from the message and run the queue again. A car whose side label cannot
be read is held to its fragment in either folder, a system one with its kind.

The kind is checked against the car's issue too (#1739): a `fix` fragment is
held while the issue has no `**Bug fix:** yes` head line, and a `feature` one
while it has it; a `breaking` one takes either, since a defect's repair can
break an update. The queue reads the line from the journal's newest
`car:<n>:bug_fix` row, so a line added at the hold counts once a tick has
ingested it ([Locked tests §1](/docs/designs/locked-tests.md#1-how-a-car-is-marked-as-a-bug-fix)).

The train's release assembles these into `rational-trains/CHANGELOG.md`
(#1748), the breaking ones first. The kind does **not** choose the version
(#2142): every release bumps the patch, and the minor moves only on the owner's
word (`train-release.mjs --system-bump minor`), as the first product's phase does. As in the product's
folder: open the PR first, then write its number, and no test reads a
fragment (the release removes them).
