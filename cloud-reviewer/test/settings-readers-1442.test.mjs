import { FAKE, NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadSettings, REGISTRY, REPO_ROOT, SYSTEM_FILE } from '../../lib/settings.mjs';
import { imageEnv } from '../lib/reviewer-settings.mjs';
import { IMAGE_VARIABLES } from '../../lib/env-names.mjs';
import { MAX_PROMPT_TOKENS, TIMEOUT_SECONDS } from '../lib/direct.mjs';
import { authFile, effortDefault, ratesFile } from '../lib/deepseek.mjs';
import { DEEPSEEK_TIMEOUT_SECONDS, PATHS, SONNET_TIMEOUT_SECONDS } from '../claude-pr.mjs';
import { DEFAULT_MODEL as GEMINI_DIRECT_MODEL } from '../gemini-direct.mjs';
import { LIMIT_MS } from '../../ci/static/run.mjs';
import { BASELINE_DIR } from '../../ci/static/ratchet.mjs';
import { HOT_FILES } from '../../train/release-queue.mjs';
import { OLD_PLACES, productFacts } from '../../lib/product.mjs';
import { tokenPath } from '../../quality/migration-ledger.mjs';
import { imageLayout } from './image-layout.mjs';
import { copySystem, notHeld } from '../../ci/test/fixtures/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const reviewer = path.resolve(here, '..');
const RT = path.resolve(reviewer, '..');
const NONE = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
};
const committed = () => loadSettings({ env: {}, root: null, localDir: null, probes: NONE });

const MINE = {
  REVIEW_MODEL: ['system', 'gemini-3.1-pro-preview'],
  REVIEW_TIMEOUT_SECONDS: ['system', '1560'],
  RT_GEMINI_CLI_LINE: ['system', '0.62'],
  RT_GEMINI_TIMEOUT_SECONDS: ['system', '1800'],
  RT_TOOLLESS_MAX_PROMPT_TOKENS: ['system', '400000'],
  RT_SONNET_MODEL: ['system', 'claude-sonnet-5-5'],
  RT_SONNET_TIMEOUT_SECONDS: ['system', '1800'],
  RT_DEEPSEEK_MODEL: ['system', 'claude-opus-5-5'],
  RT_DEEPSEEK_TIMEOUT_SECONDS: ['system', '3600'],
  RT_DEEPSEEK_EFFORT: ['system', 'high'],
  RT_DEEPSEEK_KEY_FILE: ['system', '~/.deepseek/auth.json'],
  RT_DEEPSEEK_RATES_FILE: ['system', '~/.config/deepseek-rates.json'],
  RT_STATIC_LIMIT_MS: ['system', '120000'],
  VITEST_WORKERS: ['system', '28'],
  RT_SUPABASE_TOKEN_FILE: ['system', 'supabase/supabase-token.env'],
  RT_GEMINI_SETTINGS: ['system', 'rational-trains/cloud-reviewer/gemini-settings.json'],
  RT_HOT_FILES: ['project', '.rational/hot-files.json'],
  RT_STATIC_BASELINES: ['project', '.rational/baseline'],
};

test("each value's default is in one file of its level, and every reader reads it", { skip: notHeld('.rational/hot-files.json') }, () => {
  const s = committed();
  for (const [variable, [level, value]] of Object.entries(MINE)) {
    const entry = REGISTRY.find((e) => e.variable === variable);
    assert.ok(entry, `${variable} is registered`);
    assert.ok(entry.levels.includes(level), `${variable} may come from the ${level} level`);
    const found = s.resolve(variable);
    assert.deepEqual([found?.level, found?.value], [level, value], variable);
  }
  assert.equal(MAX_PROMPT_TOKENS, 400_000);
  assert.equal(TIMEOUT_SECONDS, 1800);
  assert.deepEqual([SONNET_TIMEOUT_SECONDS, DEEPSEEK_TIMEOUT_SECONDS], [1800, 3600]);
  assert.deepEqual([PATHS.sonnet.model, PATHS.deepseek.model], ['claude-sonnet-5-5', 'claude-opus-5-5']);
  assert.equal(effortDefault(), 'high');
  assert.equal(authFile(), path.join(os.homedir(), '.deepseek', 'auth.json'));
  assert.equal(ratesFile(), path.join(os.homedir(), '.config', 'deepseek-rates.json'));
  assert.equal(LIMIT_MS, 120_000);
  assert.equal(HOT_FILES, path.join(REPO_ROOT, productFacts().on ? '.rational/hot-files.json' : OLD_PLACES.hotFiles));
  assert.ok(fs.existsSync(HOT_FILES));
  const text = (rel) => fs.readFileSync(path.join(RT, rel), 'utf8');
  assert.doesNotMatch(text('cloud-reviewer/lib/direct.mjs'), /^export const (MAX_PROMPT_TOKENS|TIMEOUT_SECONDS) = \d/m);
  assert.doesNotMatch(text('cloud-reviewer/claude-pr.mjs'), /_TIMEOUT_SECONDS = \d|model: 'claude-/);
  assert.doesNotMatch(text('cloud-reviewer/review.mjs'), /VERIFIED_GEMINI|default: '(gemini|1800)/);
  assert.doesNotMatch(text('cloud-reviewer/gemini-direct.mjs'), /DEFAULT_MODEL = '/, 'the toolless shadow reads the job\'s model (DeepSeek A1)');
  assert.equal(GEMINI_DIRECT_MODEL, 'gemini-3.1-pro-preview');
  assert.doesNotMatch(text('ci/static/run.mjs'), /^export const LIMIT_MS = \d/m);
  assert.doesNotMatch(text('ci/run-tests.sh'), /VITEST_WORKERS:-/);
  assert.match(text('ci/run-tests.sh'), /^workers=\$\(node \$rt\/lib\/settings\.mjs VITEST_WORKERS\) \|\| exit 1$/m);
  assert.match(text('ci/run-tests.sh'), /--maxWorkers="\$workers"/);
});

function checkoutCopy({ envFile = null, productLines = '' } = {}) {
  const dir = tmp('rt-1442-');
  copySystem(path.join(dir, 'rational-trains'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.copyFileSync(path.join(REPO_ROOT, 'rational-trains.product.conf'), path.join(dir, 'rational-trains.product.conf'));
  fs.appendFileSync(path.join(dir, 'rational-trains.product.conf'), productLines);
  if (envFile != null) write(path.join(dir, 'rational-trains.env'), envFile);
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  return { dir, home, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function exported(file, names, env) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(file)}); process.stdout.write(JSON.stringify(${JSON.stringify(names)}.map((n) => n.split('.').reduce((o, k) => o?.[k], m))));`], { encoding: 'utf8', env, timeout: 60_000 });
  return { status: r.status, stderr: r.stderr, values: r.status === 0 ? JSON.parse(r.stdout) : null };
}

test('rational-trains.env and the environment override a reviewer default; a refused value is said', () => {
  const box = checkoutCopy({ envFile: 'RT_TOOLLESS_MAX_PROMPT_TOKENS=5000\nRT_SONNET_TIMEOUT_SECONDS=90\n' });
  try {
    const base = { PATH: process.env.PATH, HOME: box.home, ...NAMES_ENV };
    const direct = path.join(box.dir, 'rational-trains/cloud-reviewer/lib/direct.mjs');
    const claudePr = path.join(box.dir, 'rational-trains/cloud-reviewer/claude-pr.mjs');
    const local = exported(direct, ['MAX_PROMPT_TOKENS', 'TIMEOUT_SECONDS'], base);
    assert.equal(local.status, 0, local.stderr);
    assert.deepEqual(local.values, [5000, 1800], 'the local level over the system level');
    const fromEnv = exported(claudePr, ['SONNET_TIMEOUT_SECONDS', 'PATHS.sonnet.model', 'DEEPSEEK_TIMEOUT_SECONDS'], { ...base, RT_SONNET_TIMEOUT_SECONDS: '120', RT_SONNET_MODEL: 'claude-sonnet-6' });
    assert.equal(fromEnv.status, 0, fromEnv.stderr);
    assert.deepEqual(fromEnv.values, [120, 'claude-sonnet-6', 3600], 'the environment over the local level');
    const refused = exported(claudePr, ['SONNET_TIMEOUT_SECONDS'], { ...base, RT_SONNET_TIMEOUT_SECONDS: '30 min' });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /RT_SONNET_TIMEOUT_SECONDS\) is not a whole number from 60 to 7200: "30 min"/);
  } finally {
    box.done();
  }
});

test("the image reads the job's environment first, then its own system defaults", () => {
  const img = imageLayout();
  const bin = tmp('rt-1442-bin-');
  try {
    assert.ok(fs.existsSync(path.join(img.opt, 'rational-trains', 'lib', 'settings.mjs')), 'the loader is in the image');
    assert.ok(!fs.existsSync(path.join(img.dir, 'rational-trains.product.conf')) && !fs.existsSync(path.join(img.opt, 'rational-trains.product.conf')), "no product's file in the image");
    write(path.join(bin, 'gemini'), "#!/bin/sh\necho 0.63.1\n", 0o755);
    const job = { PATH: `${bin}:${process.env.PATH}`, HOME: bin, GOOGLE_CLOUD_PROJECT: FAKE.project };
    for (const { variable, value } of imageEnv()) job[variable] = value;
    const direct = exported(path.join(img.reviewer, 'lib/direct.mjs'), ['MAX_PROMPT_TOKENS', 'TIMEOUT_SECONDS'], { ...job, RT_TOOLLESS_MAX_PROMPT_TOKENS: '5000' });
    assert.equal(direct.status, 0, direct.stderr);
    assert.deepEqual(direct.values, [5000, 1800], "the job's environment wins");
    const missing = exported(path.join(img.reviewer, 'lib/direct.mjs'), ['MAX_PROMPT_TOKENS'], { ...job, RT_TOOLLESS_MAX_PROMPT_TOKENS: '' });
    assert.equal(missing.status, 0, missing.stderr);
    assert.deepEqual(missing.values, [400_000], "a value the job lacks: the image's own system default");
    const refused = exported(path.join(img.reviewer, 'lib/direct.mjs'), ['MAX_PROMPT_TOKENS'], { ...job, RT_TOOLLESS_MAX_PROMPT_TOKENS: 'lots' });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /RT_TOOLLESS_MAX_PROMPT_TOKENS\) is not/);

    const review = (env) => {
      const r = spawnSync(process.execPath, [path.join(img.reviewer, 'review.mjs'), '--repo', bin, '--base', 'HEAD', '--out', path.join(bin, 'out')], { encoding: 'utf8', env, timeout: 60_000 });
      return JSON.parse(r.stdout.trim().split('\n').pop()).gate;
    };
    assert.equal(review(job), 'FAIL (Gemini CLI 0.63.1 is not the verified 0.62.x line; check the tool allowlist on it first)');
    assert.match(review({ ...job, RT_GEMINI_CLI_LINE: '0.63' }), /^FAIL \(--base HEAD is not a commit/, 'the line the job names is the line checked');
  } finally {
    img.done();
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

function deploy({ env = {}, envFile = null, jobModel = null, productLines = '' } = {}) {
  const box = checkoutCopy({ envFile, productLines });
  const bin = path.join(box.dir, 'bin');
  const log = path.join(bin, 'gcloud.log');
  const state = path.join(bin, 'job-model');
  write(path.join(bin, 'git'), '#!/usr/bin/env bash\n[ "$1" = -C ] && shift 2\ncase "$1" in rev-parse) echo abc1234 ;; check-attr) cat > /dev/null ;; ls-tree) printf "100644 blob %040d\\tVERSION\\0" 0 ;; esac\n', 0o755);
  write(path.join(bin, 'gcloud'), `#!/usr/bin/env bash
echo "$*" >> ${JSON.stringify(log)}
if [ "$1 $2 $3" = "run jobs deploy" ]; then
  for a in "$@"; do case "$a" in *REVIEW_MODEL=*) printf '%s' "\${a##*REVIEW_MODEL=}" > ${JSON.stringify(state)} ;; esac; done
fi
if [ "$1 $2 $3" = "run jobs describe" ]; then
  if [ -n "$DESCRIBE_FAILS" ]; then echo "ERROR: (gcloud.run.jobs.describe) $DESCRIBE_FAILS" >&2; exit 1; fi
  [ -f ${JSON.stringify(state)} ] || { echo "ERROR: (gcloud.run.jobs.describe) Cannot find job [gemini-reviewer]." >&2; exit 1; }
  printf '{"spec":{"template":{"spec":{"template":{"spec":{"containers":[{"env":[{"name":"REVIEW_MODEL","value":"%s"}]}]}}}}}}' "$(cat ${JSON.stringify(state)})"
fi
`, 0o755);
  if (jobModel != null) fs.writeFileSync(state, jobModel);
  try {
    const r = spawnSync('bash', [path.join(box.dir, 'rational-trains/cloud-reviewer/deploy.sh'), 'gemini'], { encoding: 'utf8', cwd: box.dir, env: { PATH: `${bin}:${process.env.PATH}`, HOME: box.home, ...NAMES_ENV, ...env }, timeout: 120_000 });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    const set = calls.find((c) => c.startsWith('run jobs deploy'))?.match(/--set-env-vars (\S+)/)?.[1] ?? '';
    return { status: r.status, out: r.stdout + r.stderr, calls, vars: Object.fromEntries(set.split(',').filter(Boolean).map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)])) };
  } finally {
    box.done();
  }
}

// protects: [2158-c9d0fc] a team's model in the product file lost to the job's own, as if no one had chosen it
test("[2158-c9d0fc] deploy.sh keeps the job's model unless told, by the environment, a local file or the product file, and puts every image setting on the job", () => {
  const kept = deploy({ jobModel: 'gemini-4-argon' });
  assert.equal(kept.status, 0, kept.out);
  assert.equal(kept.vars.REVIEW_MODEL, 'gemini-4-argon');
  assert.match(kept.out, /keeping the job's own REVIEW_MODEL, gemini-4-argon/);
  assert.match(kept.out, /reviewing on gemini-4-argon \(read back from the job\)/);
  for (const variable of IMAGE_VARIABLES) assert.ok(kept.vars[variable], `${variable} is on the job`);
  assert.deepEqual([kept.vars.REVIEW_TIMEOUT_SECONDS, kept.vars.RT_GEMINI_CLI_LINE, kept.vars.RT_GEMINI_TIMEOUT_SECONDS, kept.vars.RT_TOOLLESS_MAX_PROMPT_TOKENS], ['1560', '0.62', '1800', '400000']);
  assert.ok(kept.calls.findIndex((c) => c.startsWith('run jobs describe')) < kept.calls.findIndex((c) => c.startsWith('run jobs deploy')), 'the job is read before it is deployed');

  const fresh = deploy();
  assert.equal(fresh.status, 0, fresh.out);
  assert.equal(fresh.vars.REVIEW_MODEL, 'gemini-3.1-pro-preview', "a job with none: the system's default");
  assert.doesNotMatch(fresh.out, /keeping the job's own/);

  const unread = deploy({ jobModel: 'gemini-4-argon', env: { DESCRIBE_FAILS: 'There was a problem refreshing your current auth tokens' } });
  assert.equal(unread.status, 1, unread.out);
  assert.match(unread.out, /could not read gemini-reviewer's REVIEW_MODEL, so it cannot be kept/);
  assert.match(unread.out, /refreshing your current auth tokens/, "gcloud's own error is shown");
  assert.deepEqual(unread.calls.filter((c) => !c.startsWith('run jobs describe')), [], 'no build and no deploy');

  const toldEnv = deploy({ jobModel: 'gemini-4-argon', env: { REVIEW_MODEL: 'gemini-3.1-pro-preview' } });
  assert.equal(toldEnv.status, 0, toldEnv.out);
  assert.equal(toldEnv.vars.REVIEW_MODEL, 'gemini-3.1-pro-preview', 'told by the environment');
  assert.ok(!toldEnv.calls.slice(0, -1).some((c) => c.startsWith('run jobs describe')), 'told: the job is read back only, after the deploy');

  const toldLocal = deploy({ jobModel: 'gemini-3.1-pro-preview', envFile: 'REVIEW_MODEL=gemini-4-argon\nREVIEW_TIMEOUT_SECONDS=1200\n' });
  assert.equal(toldLocal.status, 0, toldLocal.out);
  assert.deepEqual([toldLocal.vars.REVIEW_MODEL, toldLocal.vars.REVIEW_TIMEOUT_SECONDS], ['gemini-4-argon', '1200'], 'told by rational-trains.env');

  const team = deploy({ jobModel: 'gemini-3.1-pro-preview', productLines: '\nREVIEW_MODEL=gemini-4-argon\n' });
  assert.equal(team.status, 0, team.out);
  assert.equal(team.vars.REVIEW_MODEL, 'gemini-4-argon', "the product file's model is the deployment's choice, over the job's own (#2158)");
  assert.doesNotMatch(team.out, /keeping the job's own/);
  const mine = deploy({ jobModel: 'gemini-3.1-pro-preview', productLines: '\nREVIEW_MODEL=gemini-4-argon\n', envFile: 'REVIEW_MODEL=gemini-3.1-pro-preview\n' });
  assert.equal(mine.vars.REVIEW_MODEL, 'gemini-3.1-pro-preview', "this machine's file over the product file's");

  const refused = deploy({ envFile: 'REVIEW_TIMEOUT_SECONDS=1800\n' });
  assert.equal(refused.status, 1);
  assert.match(refused.out, /REVIEW_TIMEOUT_SECONDS\) is not a whole number from 60 to 1740: "1800"/, "a budget that does not fit the task's 30 minutes");
  assert.deepEqual(refused.calls, [], 'refused before any gcloud call');
});

test("entrypoint.sh's fallbacks are the system's defaults", () => {
  const s = committed();
  const entry = fs.readFileSync(path.join(reviewer, 'entrypoint.sh'), 'utf8');
  const deploySh = fs.readFileSync(path.join(reviewer, 'deploy.sh'), 'utf8');
  assert.equal(entry.match(/\$\{REVIEW_MODEL:-([^}]+)\}/)?.[1], s.get('reviewModel'));
  assert.equal(entry.match(/\$\{REVIEW_TIMEOUT_SECONDS:-([^}]+)\}/)?.[1], s.get('reviewTimeoutSeconds'));
  assert.equal(deploySh.match(/^GEMINI_MODEL=\$\{REVIEW_MODEL:-([^}]+)\}$/m)?.[1], s.get('reviewModel'));
  assert.equal(s.sourceOf('reviewModel')?.file, SYSTEM_FILE);
});

test('the files named as keys: where they live, and calibration marked', { skip: notHeld('.rational/hot-files.json') }, () => {
  const s = committed();
  const of = (variable) => REGISTRY.find((e) => e.variable === variable);
  assert.deepEqual(['RT_HOT_FILES', 'RT_STATIC_BASELINES', 'RT_GEMINI_SETTINGS'].map((v) => Boolean(of(v).calibration)), [true, true, false]);
  const placed = (key) => path.join(REPO_ROOT, productFacts().on ? s.get(key) : OLD_PLACES[key]);
  assert.equal(placed('staticBaselines'), BASELINE_DIR);
  assert.equal(path.join(REPO_ROOT, s.get('geminiSettings')), path.join(reviewer, 'gemini-settings.json'));
  assert.equal(placed('hotFiles'), HOT_FILES);
  const shown = spawnSync(process.execPath, [path.join(RT, 'lib/settings.mjs'), '--show'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmp('rt-1442-home-'), ...NAMES_ENV } });
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /^RT_HOT_FILES +\.rational\/hot-files\.json \(project\) .*\(calibration: measured, not chosen\)$/m);
  assert.match(shown.stdout, /^VITEST_WORKERS +28 \(system\) /m);
});

test('the Supabase token file is the setting, in the checkout', () => {
  const dir = tmp('rt-1442-token-');
  try {
    write(path.join(dir, 'supabase/supabase-token.env'), 'a\n');
    write(path.join(dir, 'keys/token.env'), 'b\n');
    assert.equal(tokenPath(dir, { env: {} }), path.join(dir, 'supabase/supabase-token.env'));
    assert.equal(tokenPath(dir, { env: { RT_SUPABASE_TOKEN_FILE: 'keys/token.env' } }), path.join(dir, 'keys/token.env'));
    assert.throws(() => tokenPath(dir, { env: { RT_SUPABASE_TOKEN_FILE: '../outside' } }), /not a plain path inside the repository/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
