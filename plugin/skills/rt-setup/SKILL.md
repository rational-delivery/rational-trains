---
name: rt-setup
description: Install Rational Trains in the person's product repository by talking with them, the default way to install, or check an installation: a quick start or the full setup, the dry run retold, run on the person's yes. Use when someone writes "rt-setup", "/rt-setup", "install Rational Trains here", "set up Rational Trains", "install Rational Trains", "настрой Rational Trains", "установи поезда", "установи фабрику", "мастер установки", or asks why their installation's check is red. It never asks for, reads aloud or writes a key.
allowed-tools: Bash(~/.local/bin/rt skill rt-setup), Bash(~/.local/bin/rational-trains skill rt-setup)
---
<!-- rt-pointer: runs rt skill; written by lib/skills.mjs --pointers, rewritten, never edit -->

This is a pointer: the skill's text is in the release of Rational Trains that the session's checkout runs.

1. In the folder the session started in, run `~/.local/bin/rt skill rt-setup` (`~/.local/bin/rational-trains skill rt-setup` where `~/.local/bin/rt` is another program, one without the line `# @rt-launcher@`) and follow what it prints. A file it links to is read from the folder its first line names.
2. Only where that program is not there, or it exits 2 and prints no skill, being older than the command: read `rational-trains/skills/rt-setup/SKILL.md` under the product's root, or `skills/rt-setup/SKILL.md` in the system's own checkout, and follow that. A file it links to is read from its folder.
3. Where neither file is there, Rational Trains is not installed on this machine, or its launcher is older than the command. Say so in one sentence, show this line, which installs it and renews an old launcher, and ask whether to run it:
   `curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh`
   On the person's yes run it, then the command of step 1, chosen anew, and follow what it prints. On a no, say that nothing was installed and that this line is the way to it whenever they want it, and stop.
4. If the command fails in any other way, say its line in one sentence and stop.
5. Skip the text's **Versions** step where it has one: the text and the commands it runs are of one release, whatever the plugin's is.
