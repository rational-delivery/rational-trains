---
name: market-evaluation
description: Run a synthetic market panel over one text (a feature's description, a page, a file or a URL) and post what it found as a GitHub Discussion marked synthetic and unverified. It finds blind spots and questions for real interviews; it never measures demand. Use when the owner writes "рыночная оценка", "синтетическая панель", "прогони через рынок", "спроси персон", "market evaluation", "synthetic panel", or "market-evaluation", or says yes to train-groom's offer. Every run costs money: it runs only on the owner's yes.
allowed-tools: Bash(~/.local/bin/rt skill market-evaluation), Bash(~/.local/bin/rational-trains skill market-evaluation)
---
<!-- rt-pointer: runs rt skill; written by lib/skills.mjs --pointers, rewritten, never edit -->

This is a pointer: the skill's text is in the release of Rational Trains that the session's checkout runs.

1. In the folder the session started in, run `~/.local/bin/rt skill market-evaluation` (`~/.local/bin/rational-trains skill market-evaluation` where `~/.local/bin/rt` is another program, one without the line `# @rt-launcher@`) and follow what it prints. A file it links to is read from the folder its first line names.
2. Only where that program is not there, or it exits 2 and prints no skill, being older than the command: read `rational-trains/skills/market-evaluation/SKILL.md` under the product's root, or `skills/market-evaluation/SKILL.md` in the system's own checkout, and follow that. A file it links to is read from its folder.
3. Where neither file is there, say in one sentence that Rational Trains is not installed here, give this line, which installs it and renews an old launcher, and stop:
   `curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh`
4. If the command fails in any other way, say its line in one sentence and stop.
5. Skip the text's **Versions** step where it has one: the text and the commands it runs are of one release, whatever the plugin's is.
