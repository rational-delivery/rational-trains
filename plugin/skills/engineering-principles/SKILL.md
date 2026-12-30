---
name: engineering-principles
description: The factory's engineering recommendations, product-neutral prose read before code is shaped: KISS, DRY by two consumers, YAGNI, information hiding, dependency inversion, a functional core, contracts first, search before writing, layout by domain, the dependency direction, size as a signal, money and time by Pareto. Use when an agent plans, grooms, grills or designs a car, a module or a refactor, or the owner writes "engineering principles", "how should this be built", "инженерные принципы". Advice, never a gate: a divergence is explained in the car's plan.
allowed-tools: Bash(~/.local/bin/rt skill engineering-principles), Bash(~/.local/bin/rational-trains skill engineering-principles)
---
<!-- rt-pointer: runs rt skill; written by lib/skills.mjs --pointers, rewritten, never edit -->

This is a pointer: the skill's text is in the release of Rational Trains that the session's checkout runs.

1. In the folder the session started in, run `~/.local/bin/rt skill engineering-principles` (`~/.local/bin/rational-trains skill engineering-principles` where `~/.local/bin/rt` is another program, one without the line `# @rt-launcher@`) and follow what it prints. A file it links to is read from the folder its first line names.
2. Only where that program is not there, or it exits 2 and prints no skill, being older than the command: read `rational-trains/skills/engineering-principles/SKILL.md` under the product's root, or `skills/engineering-principles/SKILL.md` in the system's own checkout, and follow that. A file it links to is read from its folder.
3. Where neither file is there, say in one sentence that Rational Trains is not installed here, give this line, which installs it and renews an old launcher, and stop:
   `curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh`
4. If the command fails in any other way, say its line in one sentence and stop.
5. Skip the text's **Versions** step where it has one: the text and the commands it runs are of one release, whatever the plugin's is.
