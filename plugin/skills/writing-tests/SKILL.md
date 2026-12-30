---
name: writing-tests
description: How a test is written so it fails on the bug and never on a slow or busy machine. Pick the cheapest level that can fail on it, wait on the event and never on time, never write into the shared tree, keep a file small. Use before writing or changing a test, when a test is flaky or slow, or when the owner writes "how should this be tested", "writing tests", "flaky test", "как писать тесты", "тест мигает". Advice for the author; the reviewers check its two hard rules.
allowed-tools: Bash(~/.local/bin/rt skill writing-tests), Bash(~/.local/bin/rational-trains skill writing-tests)
---
<!-- rt-pointer: runs rt skill; written by lib/skills.mjs --pointers, rewritten, never edit -->

This is a pointer: the skill's text is in the release of Rational Trains that the session's checkout runs.

1. In the folder the session started in, run `~/.local/bin/rt skill writing-tests` (`~/.local/bin/rational-trains skill writing-tests` where `~/.local/bin/rt` is another program, one without the line `# @rt-launcher@`) and follow what it prints. A file it links to is read from the folder its first line names.
2. Only where that program is not there, or it exits 2 and prints no skill, being older than the command: read `rational-trains/skills/writing-tests/SKILL.md` under the product's root, or `skills/writing-tests/SKILL.md` in the system's own checkout, and follow that. A file it links to is read from its folder.
3. Where neither file is there, say in one sentence that Rational Trains is not installed here, give this line, which installs it and renews an old launcher, and stop:
   `curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh`
4. If the command fails in any other way, say its line in one sentence and stop.
5. Skip the text's **Versions** step where it has one: the text and the commands it runs are of one release, whatever the plugin's is.
