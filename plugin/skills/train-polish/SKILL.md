---
name: train-polish
description: Close a polish or hotfix session so hand-found fixes never stay in a local worktree: the findings issue, the branch pushed with a draft PR, ONE route question to the owner, the route carried out. Use at the end of a session that fixed things by hand outside a train, or made a hotfix, when the owner writes "полировка", "отполировали", "закрываем полировку", "хотфикс", "оформи полировку", "не потерять результат", "polish", "hotfix", or "train-polish". It never stops, holds or delays a train.
allowed-tools: Bash(~/.local/bin/rt skill train-polish), Bash(~/.local/bin/rational-trains skill train-polish)
---
<!-- rt-pointer: runs rt skill; written by lib/skills.mjs --pointers, rewritten, never edit -->

This is a pointer: the skill's text is in the release of Rational Trains that the session's checkout runs.

1. In the folder the session started in, run `~/.local/bin/rt skill train-polish` (`~/.local/bin/rational-trains skill train-polish` where `~/.local/bin/rt` is another program, one without the line `# @rt-launcher@`) and follow what it prints. A file it links to is read from the folder its first line names.
2. Only where that program is not there, or it exits 2 and prints no skill, being older than the command: read `rational-trains/skills/train-polish/SKILL.md` under the product's root, or `skills/train-polish/SKILL.md` in the system's own checkout, and follow that. A file it links to is read from its folder.
3. Where neither file is there, say in one sentence that Rational Trains is not installed here, give this line, which installs it and renews an old launcher, and stop:
   `curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh`
4. If the command fails in any other way, say its line in one sentence and stop.
5. Skip the text's **Versions** step where it has one: the text and the commands it runs are of one release, whatever the plugin's is.
