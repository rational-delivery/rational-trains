# The cloud reviewer's image (#463, #465): Node, git, ripgrep and Gemini CLI.
# Built by deploy.sh with Cloud Build into the region's RT_RUNNER_REPOSITORY (RT_GCP_REGION).
# One job runs it: gemini-reviewer, through the entrypoint below. (The
# toolless DeepSeek job that shared it, #891, was retired by #1049: DeepSeek
# reviews with tools, on the laptop's key.)
#
# The build context is rational-trains/ (#1444; cloudbuild.yaml, deploy.sh),
# laid out under /opt/rational-trains as in the repository, so every relative
# import and file read works as it does there: the reviewer's own folder, the
# system's lib/ (the prompt's loader, the product's facts at the review's base
# commit, the settings loader), its prompts/ and its defaults.
FROM node:24-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ripgrep ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

# Pinned: the prompt and the gate were measured against this version (#402 replays).
RUN npm install -g @google/gemini-cli@0.62.0 && npm cache clean --force

# review.mjs reads gemini-settings.json from beside itself and gives Gemini a
# private HOME holding it, so no settings file belongs in the image's HOME.
COPY cloud-reviewer/lib/ /opt/rational-trains/cloud-reviewer/lib/
COPY cloud-reviewer/review.mjs cloud-reviewer/entrypoint.sh cloud-reviewer/gemini-settings.json /opt/rational-trains/cloud-reviewer/
# codex-train.mjs, whose `scrub` is the one every reviewer's text goes through:
# review.mjs loads it through lib/direct.mjs and lib/deepseek.mjs (#1023).
# test/gemini-direct-1023.test.mjs holds that everything review.mjs loads is
# copied: a module missing here is a job that dies at its first line.
COPY cloud-reviewer/codex-train.mjs /opt/rational-trains/cloud-reviewer/
# The one gh wrapper, which lib/pr-checkout.mjs calls gh through (R1742-cc0780). The job runs no gh call.
COPY quality/gh.mjs /opt/rational-trains/quality/
COPY quality/gh/ /opt/rational-trains/quality/gh/
# Every model's rate and its one reader (#2594): lib/gemini-rates.mjs prices a review from them, as every local reviewer does.
COPY quality/rates/ /opt/rational-trains/quality/rates/
# The system's own (#1444): the reviewers' prompt words and their loader, the
# product's facts reader, and the settings loader with the system's defaults.
# The image reads no product's file from disk: the facts come from the clone,
# at the review's base commit. VERSION is the rt_version every verdict carries (#937).
COPY lib/ /opt/rational-trains/lib/
COPY prompts/ /opt/rational-trains/prompts/
COPY settings.defaults.conf VERSION /opt/rational-trains/
# The triage section lib/methodology.mjs fingerprints with the prompt: without it every review here is stamped null (#797).
COPY skills/train-review/SKILL.md /opt/rational-trains/skills/train-review/
# The job's command and entrypoint.sh name /opt/reviewer: the reviewer's folder, as before.
RUN ln -s /opt/rational-trains/cloud-reviewer /opt/reviewer \
 && chmod +x /opt/rational-trains/cloud-reviewer/entrypoint.sh

USER node
WORKDIR /home/node
ENTRYPOINT ["/opt/reviewer/entrypoint.sh"]
