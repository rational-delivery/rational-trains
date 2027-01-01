import { NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { executionLabel, executionVars } from '../cloud-run.mjs';
import { inputsOf, versionLabel } from '../job-sync.mjs';
import { labelRepo, ownRun, readRuns, repoByExecution, START_LEAD_MS } from '../../quality/gemini-runs.mjs';
import { REPO_ROOT, TEST_CHECKOUT } from '../../lib/settings.mjs';
import { copySystem } from '../../ci/test/fixtures/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const reviewer = path.resolve(here, '..');
const D = 'second-deploy';
const OTHER_NAME = 'second-repo';
const OTHER = `${NAMES_ENV.RT_REPO_OWNER}/${OTHER_NAME}`;
const HEAD = 'b'.repeat(40);
const BASE = 'a'.repeat(40);
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
/** What the stand-in git lists as the image's inputs. */
const LISTED = `100644 blob ${'0'.repeat(40)}\tVERSION`;
const script = (dir, name, body) => fs.writeFileSync(path.join(dir, name), body, { mode: 0o755 });
const isolated = (home, extra = {}) => ({ PATH: `${home}:${process.env.PATH}`, HOME: home, XDG_CACHE_HOME: path.join(home, 'cache'), TMPDIR: home, RT_QUALITY_OFF: '1', [TEST_CHECKOUT]: process.env[TEST_CHECKOUT], ...NAMES_ENV, ...extra });

test('the execution overrides: none added without a repository, REPO with one', () => {
  assert.equal(executionVars({ brief: 'QkFTRTY0', label: 'PR 7 a title' }), '^~^BRIEF=QkFTRTY0~REVIEW_LABEL=PR 7 a title', "today's string, byte for byte");
  assert.equal(executionVars({ brief: 'QkFTRTY0', label: 'PR 7 a title', repo: null }), '^~^BRIEF=QkFTRTY0~REVIEW_LABEL=PR 7 a title');
  assert.equal(executionVars({ brief: 'QkFTRTY0', label: 'PR 7', repo: OTHER }), `^~^BRIEF=QkFTRTY0~REVIEW_LABEL=PR 7~REPO=${OTHER}`);
  for (const bad of ['', 'no-slash', `${OTHER}~X=y`, 'a/b,c', '/name']) assert.throws(() => executionVars({ brief: 'x', label: 'y', repo: bad }), /owner\/name/, JSON.stringify(bad));
});

function start(extraEnv) {
  const bin = tmp('rt-1645-start-');
  const asked = path.join(bin, 'gcloud.args');
  script(bin, 'gh', `#!/usr/bin/env bash\necho '{"number":7,"title":"A car","headRefOid":"${HEAD}","headRefName":"a-branch","baseRefName":"train/0.5.34"}'\n`);
  script(bin, 'git', `#!/usr/bin/env bash\ncase "$1" in rev-parse) echo ${HEAD} ;; merge-base) echo ${BASE} ;; esac\nexit 0\n`);
  script(bin, 'gcloud', `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > ${JSON.stringify(asked)}\necho gemini-reviewer-x1645\n`);
  try {
    const r = spawnSync(process.execPath, [path.join(reviewer, 'cloud-run.mjs'), 'start', '--pr', '7'], { encoding: 'utf8', env: isolated(bin, extraEnv), timeout: 60_000 });
    const args = fs.existsSync(asked) ? fs.readFileSync(asked, 'utf8').trim().split('\n') : [];
    const vars = args[args.indexOf('--update-env-vars') + 1] ?? '';
    return { status: r.status, stderr: r.stderr, printed: r.status === 0 ? JSON.parse(r.stdout.trim()) : null, vars };
  } finally {
    fs.rmSync(bin, { recursive: true, force: true });
  }
}

// protects: #1049 C12, the first deployment's runs cloning the repository of a named deployment that recreated the job
test("start names the run's repository for every deployment, the first one too", () => {
  const first = start();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.vars, new RegExp(`^\\^~\\^BRIEF=[A-Za-z0-9+/=]+~REVIEW_LABEL=${REPO} PR 7 A car~REPO=${REPO}$`), "the label carries the journal's stamp, the first deployment's own since #941");
  assert.deepEqual([Object.keys(first.printed), first.printed.repo], [['execution', 'pr', 'base', 'head', 'repo'], REPO]);

  const named = start({ RT_DEPLOYMENT: D, RT_REPO_NAME: OTHER_NAME });
  assert.equal(named.status, 0, named.stderr);
  assert.match(named.vars, new RegExp(`~REVIEW_LABEL=${OTHER} PR 7 A car~REPO=${OTHER}$`), 'the label names the repository too, for the image before #1645');
  assert.equal(named.printed.repo, OTHER, 'the line says which repository the run reviews');
  const brief = JSON.parse(Buffer.from(named.vars.match(/BRIEF=([^~]+)/)[1], 'base64').toString('utf8'));
  assert.deepEqual([brief.head, brief.base, brief.pr], [HEAD, BASE, 7]);
});

function entrypoint(repo) {
  const bin = tmp('rt-1645-entry-');
  const gitLog = path.join(bin, 'git.log');
  const curlLog = path.join(bin, 'curl.log');
  const reviewed = path.join(bin, 'reviewed');
  script(bin, 'git', `#!/usr/bin/env bash\necho "$*" >> ${JSON.stringify(gitLog)}\nif [ "$1" = clone ]; then mkdir -p "\${@: -1}"; fi\nexit 0\n`);
  script(bin, 'curl', `#!/usr/bin/env bash\necho "$*" >> ${JSON.stringify(curlLog)}\nprintf 201\n`);
  script(bin, 'sleep', '#!/usr/bin/env bash\nexit 1\n');
  script(bin, 'node', `#!/usr/bin/env bash
if [ "$1" = /opt/reviewer/review.mjs ]; then touch ${JSON.stringify(reviewed)}; echo '{"kind":"gemini-review"}'; exit 0; fi
if [ "$1" = --input-type=module ]; then echo '{"body":"x"}'; exit 0; fi
exec ${JSON.stringify(process.execPath)} "$@"
`);
  const brief = Buffer.from(JSON.stringify({ checkout: HEAD, base: BASE, head: HEAD, pr: 7, comment: true })).toString('base64');
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: bin, TMPDIR: bin, BRIEF: brief, GITHUB_TOKEN: 'stand-in' };
  if (repo !== undefined) env.REPO = repo;
  try {
    const r = spawnSync('bash', [path.join(reviewer, 'entrypoint.sh')], { encoding: 'utf8', env, timeout: 60_000 });
    const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
    const startLine = r.stdout.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.kind === 'gemini-review-start');
    return { status: r.status, stderr: r.stderr, git: read(gitLog), curl: read(curlLog), reviewed: fs.existsSync(reviewed), startLine };
  } finally {
    fs.rmSync(bin, { recursive: true, force: true });
  }
}

test('the entrypoint clones the run\'s repository, says which, and refuses a run with none', () => {
  for (const repo of [REPO, OTHER]) {
    const r = entrypoint(repo);
    assert.equal(r.status, 0, r.stderr);
    const clone = r.git.split('\n').find((l) => l.startsWith('clone --quiet '));
    assert.ok(clone?.includes(`@github.com/${repo}.git `), `the clone is of ${repo}: ${clone}`);
    assert.match(r.git, new RegExp(`remote set-url origin https://github\\.com/${repo}\\.git$`, 'm'));
    assert.match(r.curl, new RegExp(`https://api\\.github\\.com/repos/${repo}/issues/7/comments`), 'the comment goes to the same repository');
    assert.equal(r.startLine.repo, repo);
  }
  for (const repo of [undefined, '', 'no-slash', 'owner/', 'owner/..', 'owner/name/extra', 'own er/name', '-owner/name']) {
    const r = entrypoint(repo);
    assert.equal(r.status, 1, `REPO=${JSON.stringify(repo)}`);
    assert.match(r.stderr, /names no repository to review .*refused, nothing was cloned/);
    assert.deepEqual([r.git, r.curl, r.reviewed, r.startLine], ['', '', false, undefined], `REPO=${JSON.stringify(repo)}: nothing ran`);
  }
});

function checkout() {
  const dir = tmp('rt-1645-checkout-');
  copySystem(path.join(dir, 'rational-trains'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.copyFileSync(path.join(REPO_ROOT, 'rational-trains.product.conf'), path.join(dir, 'rational-trains.product.conf'));
  return dir;
}

function deploy(dir, { job = null, env = {} } = {}) {
  const bin = tmp('rt-1645-deploy-');
  const log = path.join(bin, 'gcloud.log');
  const jobFile = path.join(bin, 'job.json');
  if (job) fs.writeFileSync(jobFile, JSON.stringify(job));
  script(bin, 'git', `#!/usr/bin/env bash\n[ "$1" = -C ] && shift 2\ncase "$1" in rev-parse) echo abc1234 ;; check-attr) cat > /dev/null ;; ls-tree) printf '${LISTED.replace('\t', '\\t')}\\0' ;; esac\nexit 0\n`);
  script(bin, 'gcloud', `#!/usr/bin/env bash
echo "$*" >> ${JSON.stringify(log)}
job=${JSON.stringify(jobFile)}
if [ "$1 $2 $3" = "run jobs deploy" ]; then
  for a in "$@"; do case "$a" in *REVIEW_MODEL=*) vars=$a ;; esac; done
  ${JSON.stringify(process.execPath)} -e 'const e={};for(const kv of process.argv[1].split(",")){const i=kv.indexOf("=");e[kv.slice(0,i)]=kv.slice(i+1)}require("fs").writeFileSync(process.argv[2],JSON.stringify(e))' "$vars" "$job"
fi
if [ "$1 $2 $3" = "run jobs describe" ]; then
  if [ -n "$DESCRIBE_FAILS" ]; then echo "ERROR: (gcloud.run.jobs.describe) $DESCRIBE_FAILS" >&2; exit 1; fi
  [ -f "$job" ] || { echo "ERROR: (gcloud.run.jobs.describe) Cannot find job [gemini-reviewer]." >&2; exit 1; }
  ${JSON.stringify(process.execPath)} -e 'const e=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(JSON.stringify({spec:{template:{spec:{template:{spec:{containers:[{env:Object.entries(e).map(([name,value])=>({name,value}))}]}}}}}}))' "$job"
fi
exit 0
`);
  try {
    const r = spawnSync('bash', [path.join(dir, 'rational-trains/cloud-reviewer/deploy.sh'), 'gemini'], { encoding: 'utf8', cwd: dir, env: isolated(bin, env), timeout: 120_000 });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    const set = calls.find((c) => c.startsWith('run jobs deploy'))?.match(/--set-env-vars (\S+)/)?.[1] ?? '';
    const vars = Object.fromEntries(set.split(',').filter(Boolean).map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]));
    return { status: r.status, out: r.stdout + r.stderr, calls, vars };
  } finally {
    fs.rmSync(bin, { recursive: true, force: true });
  }
}

test("deploy.sh: the first deployment's repository as before; a named one keeps the job's", () => {
  const dir = checkout();
  try {
    const job = { REPO, REVIEW_MODEL: 'gemini-3.1-pro-preview' };
    const first = deploy(dir, { job: { ...job, REPO: OTHER } });
    assert.equal(first.status, 0, first.out);
    assert.equal(first.vars.REPO, REPO, "the first deployment's own, as before, whatever the job had");
    assert.doesNotMatch(first.out, /keeping the job's own REPO/);
    assert.equal(first.calls.filter((c) => c.startsWith('run jobs describe')).length, 2, 'the model before, the model after: no read of REPO');

    const named = deploy(dir, { job, env: { RT_DEPLOYMENT: D, RT_REPO_NAME: OTHER_NAME } });
    assert.equal(named.status, 0, named.out);
    assert.equal(named.vars.REPO, REPO, "the job's own REPO stays its default");
    assert.match(named.out, new RegExp(`keeping the job's own REPO, ${REPO}, as its default: ${D} names its own, ${OTHER}, on each run`));
    assert.equal(named.vars.REVIEW_MODEL, 'gemini-3.1-pro-preview', 'the model is kept as before');

    const fresh = deploy(dir, { env: { RT_DEPLOYMENT: D, RT_REPO_NAME: OTHER_NAME } });
    assert.equal(fresh.status, 0, fresh.out);
    assert.equal(fresh.vars.REPO, OTHER, "a job that does not exist yet: the deployment's own");

    const unread = deploy(dir, { job, env: { RT_DEPLOYMENT: D, RT_REPO_NAME: OTHER_NAME, REVIEW_MODEL: 'gemini-3.1-pro-preview', DESCRIBE_FAILS: 'There was a problem refreshing your current auth tokens' } });
    assert.equal(unread.status, 1, unread.out);
    assert.match(unread.out, /could not read gemini-reviewer's REPO, so it cannot be kept/);
    assert.deepEqual(unread.calls.filter((c) => !c.startsWith('run jobs describe')), [], 'no build and no deploy');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: #951 a job deployed without the labels its ownership record is checked against
test("deploy.sh labels the job with its version tag and job-sync.mjs's hash of the image's inputs", () => {
  const dir = checkout();
  try {
    const r = deploy(dir, { job: { REPO, REVIEW_MODEL: 'gemini-3.1-pro-preview' } });
    assert.equal(r.status, 0, r.out);
    const rt = path.join(dir, 'rational-trains');
    const labels = r.calls.find((c) => c.startsWith('run jobs deploy'))?.match(/--labels (\S+)/)?.[1];
    assert.equal(labels, `rt-version=${versionLabel(fs.readFileSync(path.join(rt, 'VERSION'), 'utf8').trim())},rt-inputs=${inputsOf(rt, (_, args) => (args.includes('ls-tree') ? `${LISTED}\0` : ''))}`, 'the hash of what the stand-in git lists');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const VERDICT = { kind: 'gemini-review', prLine: 'PR #7: a car', head: HEAD, gate: 'PASS', tokens: { input: 1, cached: 0, output: 1 }, costUsd: 0.01, seconds: 60 };
const entry = (execution, payload, timestamp = '2026-10-25T10:00:00Z') => ({ timestamp, labels: { 'run.googleapis.com/execution_name': execution }, jsonPayload: payload });

function runsFor(cfg) {
  const calls = [];
  const run = (cmd, args) => {
    calls.push(args[2]);
    if (args[2].includes('"gemini-review-start"')) {
      return JSON.stringify([
        entry('a', { kind: 'gemini-review-start', label: 'PR 7 a car' }),
        entry('b', { kind: 'gemini-review-start', repo: cfg.first, label: 'PR 7 a car' }),
        entry('c', { kind: 'gemini-review-start', repo: OTHER, label: `${OTHER} PR 7 a car` }),
        entry('d', { kind: 'gemini-review-start', label: `${OTHER} PR 8 another car` }),
      ]);
    }
    return JSON.stringify(['a', 'b', 'c', 'd'].map((x) => entry(x, VERDICT)));
  };
  const rows = readRuns({ since: '2026-10-22T10:00:00.000Z', run, cfg: { deployment: cfg.deployment, repo: cfg.repo } });
  return { executions: rows.map((r) => r.row.execution), calls };
}

test('gemini-runs: each deployment writes its own repository\'s runs', () => {
  const first = runsFor({ deployment: null, repo: REPO, first: REPO });
  assert.deepEqual(first.executions, ['a', 'b'], "the runs naming none (the job's own) and its own; not the other repository's, by its repo or its label");
  assert.equal(first.calls[0], 'resource.type="cloud_run_job" AND resource.labels.job_name="gemini-reviewer" AND jsonPayload.kind="gemini-review" AND timestamp>="2026-10-22T10:00:00.000Z"', "the verdicts' filter, byte for byte");
  const startsSince = new Date(Date.parse('2026-10-22T10:00:00.000Z') - START_LEAD_MS).toISOString();
  assert.equal(first.calls[1], `resource.type="cloud_run_job" AND resource.labels.job_name="gemini-reviewer" AND jsonPayload.kind="gemini-review-start" AND timestamp>="${startsSince}"`, 'the start lines from before the window too');
  assert.ok(START_LEAD_MS >= 30 * 60_000, "at least the job's task limit");

  const named = runsFor({ deployment: D, repo: OTHER, first: REPO });
  assert.deepEqual(named.executions, ['c', 'd'], 'only the runs naming its repository, the old image\'s by its label');

  assert.deepEqual([...repoByExecution([entry('x', { kind: 'gemini-review-start', repo: OTHER }), entry('y', { kind: 'gemini-review', repo: REPO }), entry('z', { kind: 'gemini-review-start', repo: '' })])], [['x', OTHER]]);
  assert.deepEqual([labelRepo(`${OTHER} PR 7 x`), labelRepo('PR 7 x'), labelRepo('PR #388 (#402 replay)'), labelRepo(null)], [OTHER, null, null, null]);
  assert.equal(labelRepo(executionLabel(7, 'A car', OTHER)), OTHER, "cloud-run.mjs's label, read back");
  assert.equal(executionLabel(7, 'A car'), 'PR 7 A car', "the first deployment's label, as it was");
  assert.deepEqual([ownRun(undefined, { deployment: null, repo: REPO }), ownRun(undefined, { deployment: D, repo: OTHER }), ownRun(REPO, { deployment: D, repo: REPO })], [true, false, true]);
});

// protects: #725 C10, a clean reinstall's recovery taking an earlier install's Gemini runs as its own, so the reconcile counts them twice
test("gemini-runs: an install with an id recovers its own runs, never an earlier install's of the same repository", () => {
  const ID = 'cafe0123';
  const started = start({ RT_DEPLOYMENT: D, RT_REPO_NAME: OTHER_NAME, RT_INSTALL_ID: ID });
  assert.equal(started.status, 0, started.stderr);
  assert.match(started.vars, new RegExp(`~REVIEW_LABEL=${OTHER}@${ID} PR 7 A car~REPO=${OTHER}$`), 'the label carries the install, the clone the repository alone');
  assert.equal(labelRepo(executionLabel(7, 'A car', `${OTHER}@${ID}`)), `${OTHER}@${ID}`);

  const starts = [
    entry('before', { kind: 'gemini-review-start', repo: OTHER, label: `${OTHER} PR 7 a car` }),
    entry('earlier', { kind: 'gemini-review-start', repo: OTHER, label: `${OTHER}@deadbeef PR 7 a car` }),
    entry('own', { kind: 'gemini-review-start', repo: OTHER, label: `${OTHER}@${ID} PR 8 a car` }),
  ];
  const run = (cmd, args) => JSON.stringify(args[2].includes('"gemini-review-start"') ? starts : ['before', 'earlier', 'own'].map((x) => entry(x, VERDICT)));
  const of = (cfg) => readRuns({ since: '2026-10-22T10:00:00.000Z', run, cfg }).map((r) => r.row.execution);
  assert.deepEqual(of({ deployment: D, repo: OTHER, installId: ID }), ['own']);
  assert.deepEqual(of({ deployment: D, repo: OTHER, installId: null }), ['before'], 'an install with no id, as before #674');
});
