---
name: train-weekly-report
description: Write the week's CTO→CEO report of this repo from the journal, GitHub, git and the transcripts, against the previous week and industry benchmarks, leading with outcomes, and post it as a GitHub Discussion in English; its PDF is the report-pdf skill. Weekly, only when the owner asks. Use when the owner writes "отчёт за неделю", "недельный отчёт", "итоги недели", "отчёт CTO", "отчёт для CEO", "weekly report", "CTO report", or "train-weekly-report". It never starts, holds or changes a train.
allowed-tools: Bash(~/.local/bin/rt skill train-weekly-report), Bash(~/.local/bin/rational-trains skill train-weekly-report)
---
<!-- rt-pointer: runs rt skill; written by lib/skills.mjs --pointers, rewritten, never edit -->

This is a pointer: the skill's text is in the release of Rational Trains that the session's checkout runs.

1. In the folder the session started in, run `~/.local/bin/rt skill train-weekly-report` (`~/.local/bin/rational-trains skill train-weekly-report` where `~/.local/bin/rt` is another program, one without the line `# @rt-launcher@`) and follow what it prints. A file it links to is read from the folder its first line names.
2. Only where that program is not there, or it exits 2 and prints no skill, being older than the command: read `rational-trains/skills/train-weekly-report/SKILL.md` under the product's root, or `skills/train-weekly-report/SKILL.md` in the system's own checkout, and follow that. A file it links to is read from its folder.
3. Where neither file is there, say in one sentence that Rational Trains is not installed here, give this line, which installs it and renews an old launcher, and stop:
   `curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh`
4. If the command fails in any other way, say its line in one sentence and stop.
5. Skip the text's **Versions** step where it has one: the text and the commands it runs are of one release, whatever the plugin's is.
