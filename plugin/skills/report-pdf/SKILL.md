---
name: report-pdf
description: Turn a GitHub Discussion or issue of this repo, as published (its body and its comments), into a themed PDF with charts, in the language the owner asks for, and attach it to that Discussion or issue. Generic: the weekly CTO report first, then any Discussion or issue that has to go to an investor or a client. Use when the owner writes "сделай PDF", "PDF из дискуссии", "PDF для инвесторов", "отчёт в PDF", "report-pdf", or asks for a PDF of a Discussion or issue. It reads and builds; it never edits the Discussion's text.
allowed-tools: Bash(~/.local/bin/rt skill report-pdf), Bash(~/.local/bin/rational-trains skill report-pdf)
---
<!-- rt-pointer: runs rt skill; written by lib/skills.mjs --pointers, rewritten, never edit -->

This is a pointer: the skill's text is in the release of Rational Trains that the session's checkout runs.

1. In the folder the session started in, run `~/.local/bin/rt skill report-pdf` (`~/.local/bin/rational-trains skill report-pdf` where `~/.local/bin/rt` is another program, one without the line `# @rt-launcher@`) and follow what it prints. A file it links to is read from the folder its first line names.
2. Only where that program is not there, or it exits 2 and prints no skill, being older than the command: read `rational-trains/skills/report-pdf/SKILL.md` under the product's root, or `skills/report-pdf/SKILL.md` in the system's own checkout, and follow that. A file it links to is read from its folder.
3. Where neither file is there, say in one sentence that Rational Trains is not installed here, give this line, which installs it and renews an old launcher, and stop:
   `curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh`
4. If the command fails in any other way, say its line in one sentence and stop.
5. Skip the text's **Versions** step where it has one: the text and the commands it runs are of one release, whatever the plugin's is.
