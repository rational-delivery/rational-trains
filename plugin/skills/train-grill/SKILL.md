---
name: train-grill
description: Grill a plan before it is built: an independent read-only session (Codex, else a fresh session of the same model) reads it against the code, a second verifies each finding, and only verified P1/P2 edits are applied. Subjects: a train's plan, one car, a Discussion, any issue or plan file; every later change to a plan is grilled again. Use when the owner writes "грилл", "погриль", "прожарь план", "проверь план по коду", "grill", "grill the plan", "grill this car", "grill the discussion", or "train-grill". It never ticks a go box.
allowed-tools: Bash(~/.local/bin/rt skill train-grill), Bash(~/.local/bin/rational-trains skill train-grill)
---
<!-- rt-pointer: runs rt skill; written by lib/skills.mjs --pointers, rewritten, never edit -->

This is a pointer: the skill's text is in the release of Rational Trains that the session's checkout runs.

1. In the folder the session started in, run `~/.local/bin/rt skill train-grill` (`~/.local/bin/rational-trains skill train-grill` where `~/.local/bin/rt` is another program, one without the line `# @rt-launcher@`) and follow what it prints. A file it links to is read from the folder its first line names.
2. Only where that program is not there, or it exits 2 and prints no skill, being older than the command: read `rational-trains/skills/train-grill/SKILL.md` under the product's root, or `skills/train-grill/SKILL.md` in the system's own checkout, and follow that. A file it links to is read from its folder.
3. Where neither file is there, say in one sentence that Rational Trains is not installed here, give this line, which installs it and renews an old launcher, and stop:
   `curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh`
4. If the command fails in any other way, say its line in one sentence and stop.
5. Skip the text's **Versions** step where it has one: the text and the commands it runs are of one release, whatever the plugin's is.
