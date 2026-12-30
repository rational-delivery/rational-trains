---
name: train-review
description: Review every car of this repo with Sonnet 5.6 (local, high effort) and Gemini (cloud) side by side, with DeepSeek V4 Pro beside them in round 1 on trial, triage what they find, and post the car report on the PR. Use on every car, right after the car's branch is pushed and its PR opened. Gemini and DeepSeek review round 1 only; rounds 2 and 3 are Sonnet's alone. Sonnet's review gates the release queue; the others' do not. Codex reviews round 1 where RT_CAR_REVIEWERS names it, never gating, and the whole train at its close-out.
allowed-tools: Bash(~/.local/bin/rt skill train-review), Bash(~/.local/bin/rational-trains skill train-review)
---
<!-- rt-pointer: runs rt skill; written by lib/skills.mjs --pointers, rewritten, never edit -->

This is a pointer: the skill's text is in the release of Rational Trains that the session's checkout runs.

1. In the folder the session started in, run `~/.local/bin/rt skill train-review` (`~/.local/bin/rational-trains skill train-review` where `~/.local/bin/rt` is another program, one without the line `# @rt-launcher@`) and follow what it prints. A file it links to is read from the folder its first line names.
2. Only where that program is not there, or it exits 2 and prints no skill, being older than the command: read `rational-trains/skills/train-review/SKILL.md` under the product's root, or `skills/train-review/SKILL.md` in the system's own checkout, and follow that. A file it links to is read from its folder.
3. Where neither file is there, say in one sentence that Rational Trains is not installed here, give this line, which installs it and renews an old launcher, and stop:
   `curl -fsSL https://github.com/rational-delivery/rational-trains/releases/latest/download/install.sh | sh`
4. If the command fails in any other way, say its line in one sentence and stop.
5. Skip the text's **Versions** step where it has one: the text and the commands it runs are of one release, whatever the plugin's is.
