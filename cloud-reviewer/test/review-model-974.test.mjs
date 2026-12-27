import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GEMINI_RATES, costOf, discountOn, priceTier } from '../lib/gemini-rates.mjs';
import { findingsOf, renderCar, REVIEWERS } from '../car-report.mjs';
import { probe, sound } from '../thinking-probe.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { stubbedPath, unlessReal } from '../../ci/test/fixtures/stubs.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const reviewer = path.resolve(here, '..');
const FALLBACK = 'gemini-3.1-pro-preview';
const settings = () => JSON.parse(fs.readFileSync(path.join(reviewer, 'gemini-settings.json'), 'utf8'));
const deployedModel = () => fs.readFileSync(path.join(reviewer, 'deploy.sh'), 'utf8').match(/^GEMINI_MODEL=\$\{REVIEW_MODEL:-([^}]+)\}$/m)?.[1];
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const script = (dir, name, body) => fs.writeFileSync(path.join(dir, name), body, { mode: 0o755 });

function runEntrypoint(extraEnv) {
  const bin = tmp('entry-bin-');
  const seen = path.join(bin, 'review-args.json');
  script(bin, 'git', '#!/usr/bin/env bash\nif [ "$1" = clone ]; then mkdir -p "${@: -1}"; fi\nexit 0\n');
  // The heartbeat's `while sleep 60` ends at once: its sleep would hold the
  // output open for a minute after the script is done.
  script(bin, 'sleep', '#!/usr/bin/env bash\nexit 1\n');
  script(bin, 'node', `#!/usr/bin/env bash
if [ "$1" = /opt/reviewer/review.mjs ]; then
  shift
  exec ${JSON.stringify(process.execPath)} -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2))); console.log(JSON.stringify({kind:"gemini-review"}))' ${JSON.stringify(seen)} "$@"
fi
exec ${JSON.stringify(process.execPath)} "$@"
`);
  const brief = Buffer.from(JSON.stringify({ checkout: 'b'.repeat(40), base: 'a'.repeat(40), head: 'b'.repeat(40) })).toString('base64');
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: bin, TMPDIR: bin, BRIEF: brief, GITHUB_TOKEN: 'stand-in', REPO: 'o/r', ...extraEnv };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const r = spawnSync('bash', [path.join(reviewer, 'entrypoint.sh')], { encoding: 'utf8', env });
  const args = fs.existsSync(seen) ? JSON.parse(fs.readFileSync(seen, 'utf8')) : null;
  fs.rmSync(bin, { recursive: true, force: true });
  const start = r.stdout.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.kind === 'gemini-review-start');
  return { status: r.status, stderr: r.stderr, args, start, model: args?.[args.indexOf('--model') + 1] };
}

test('the job reviews on REVIEW_MODEL, and on 3.1 Pro without it', () => {
  const argon = runEntrypoint({ REVIEW_MODEL: 'gemini-4-argon' });
  assert.equal(argon.status, 0, argon.stderr);
  assert.equal(argon.model, 'gemini-4-argon');
  assert.equal(argon.args.filter((a) => a === '--model').length, 1);
  assert.equal(argon.start.model, 'gemini-4-argon');
  for (const unset of [undefined, '']) {
    const fallback = runEntrypoint({ REVIEW_MODEL: unset });
    assert.equal(fallback.status, 0, fallback.stderr);
    assert.equal(fallback.model, FALLBACK, `REVIEW_MODEL=${JSON.stringify(unset)}`);
    assert.equal(fallback.start.model, FALLBACK);
  }
});

const repo = () => {
  const cwd = tmp('review-repo-');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'const rate = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'const rate = latestRate ?? 0;\n');
  git('commit', '-qam', 'head');
  return cwd;
};

function fakeGemini() {
  const bin = tmp('fake-gemini-');
  const seen = path.join(bin, 'seen.json');
  const events = [
    { type: 'tool_use', tool_id: 't0', tool_name: 'read_file', parameters: { file_path: 'a.js' } },
    { type: 'tool_result', tool_id: 't0', status: 'success' },
    { type: 'message', role: 'assistant', content: 'NO FINDINGS', delta: true },
    { type: 'result', status: 'success', stats: { total_tokens: 1_030_000, input_tokens: 1_000_000, input: 400_000, cached: 600_000 } },
  ];
  script(bin, 'gemini', `#!/usr/bin/env node
const fs = require('fs');
if (process.argv.includes('--version')) { console.log('0.62.0'); process.exit(0); }
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ argv: process.argv.slice(2), settings: fs.readFileSync(process.env.HOME + '/.gemini/settings.json', 'utf8') }));
process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(${JSON.stringify(events.map((e) => JSON.stringify(e)).join('\n') + '\n')}));
`);
  return { bin, seen };
}

function review(args) {
  const cwd = repo();
  const { bin, seen } = fakeGemini();
  const out = tmp('review-out-');
  const r = spawnSync(process.execPath, [path.join(reviewer, 'review.mjs'), '--repo', cwd, '--base', 'HEAD~1', '--head', 'HEAD', '--out', out, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  const result = JSON.parse(r.stdout.trim().split('\n').pop());
  const s = JSON.parse(fs.readFileSync(seen, 'utf8'));
  for (const d of [cwd, bin, out]) fs.rmSync(d, { recursive: true, force: true });
  return { result, argv: s.argv, settings: JSON.parse(s.settings), model: s.argv[s.argv.indexOf('-m') + 1] };
}

test('a review on Gemini 4 Argon runs Argon, with its alias, and has a cost', () => {
  const { result, model, settings: given } = review(['--model', 'gemini-4-argon']);
  assert.equal(result.gate, 'PASS (no findings)');
  assert.equal(model, 'gemini-4-argon');
  assert.equal(result.model, 'gemini-4-argon');
  assert.equal(given.modelConfigs?.aliases?.['gemini-4-argon']?.modelConfig?.generateContentConfig?.thinkingConfig?.thinkingLevel, 'HIGH');
  // 400k uncached at $4, 600k cached at $0.20, 30k output (thinking included) at $20.
  assert.equal(result.costUsd, 2.32);
  const d = discountOn('gemini-4-argon', Date.now());
  if (d) assert.deepEqual([result.costEffectiveUsd, result.discount.name], [1.16, 'gemini-4-argon-50-off-launch']);
  else assert.equal(result.costEffectiveUsd, undefined, 'after the launch price ends, the list price alone');
  assert.equal(result.priceTier, undefined);
});

test('without --model it is 3.1 Pro, and a long run says its tier was assumed', () => {
  const { result, model } = review([]);
  assert.equal(model, FALLBACK);
  assert.equal(result.model, FALLBACK);
  assert.equal(result.priceTier, 'assumed');
  assert.equal(result.costUsd, 1.28, '400k at $2, 600k cached at $0.20, 30k at $12: the base price');
});

test('the Argon alias names its model, sits under aliases, and the tools stay read-only', () => {
  const s = settings();
  assert.deepEqual(s.tools.core, ['read_file', 'grep_search', 'glob', 'list_directory']);
  for (const key of Object.keys(s.modelConfigs)) assert.ok(['aliases', 'customAliases', 'overrides', 'customOverrides'].includes(key), `modelConfigs.${key} is not read by the CLI`);
  const argon = s.modelConfigs.aliases['gemini-4-argon'];
  assert.equal(argon.extends, 'chat-base');
  assert.equal(argon.modelConfig.model, 'gemini-4-argon');
  assert.deepEqual(argon.modelConfig.generateContentConfig.thinkingConfig, { includeThoughts: true, thinkingLevel: 'HIGH' });
  for (const [name, alias] of Object.entries(s.modelConfigs.aliases)) assert.ok(alias.modelConfig?.model, `${name} names no model`);
});

test("deploy.sh's model has a price and HIGH thinking, and the fallback is 3.1 Pro", () => {
  const model = deployedModel();
  assert.equal(model, FALLBACK, 'deploy.sh names no default model in the expected line');
  assert.ok(GEMINI_RATES.models[model], `${model} has no price in quality/rates/catalog.json`);
  if (model !== FALLBACK) assert.equal(settings().modelConfigs?.aliases?.[model]?.modelConfig?.generateContentConfig?.thinkingConfig?.thinkingLevel, 'HIGH');
  for (const file of ['entrypoint.sh', 'review.mjs']) assert.match(fs.readFileSync(path.join(reviewer, file), 'utf8'), new RegExp(FALLBACK.replace(/\./g, '\\.')), `${file} lost the fallback`);
});

/** `gemini --version` from a HOME of its own. @param {NodeJS.ProcessEnv} [env] */
const geminiVersion = (env = process.env) => spawnSync('gemini', ['--version'], { encoding: 'utf8', env: { PATH: env.PATH, HOME: tmp('gemini-v-'), ...(env.RT_TEST_REAL_TOOLS ? { RT_TEST_REAL_TOOLS: env.RT_TEST_REAL_TOOLS } : {}) } });

test('the version probe reaches the real CLI RT_TEST_REAL_TOOLS names, from a HOME of its own', () => {
  const bin = tmp('real-gemini-');
  try {
    script(bin, 'gemini', '#!/bin/sh\necho 0.62.0\necho "$HOME"\n');
    const asked = { PATH: stubbedPath(bin), HOME: bin, RT_TEST_REAL_TOOLS: 'gemini' };
    const v = geminiVersion(asked);
    const [version, home] = v.stdout.trim().split('\n');
    assert.equal(version, '0.62.0', v.stderr);
    assert.ok(home.startsWith(path.join(os.tmpdir(), 'gemini-v-')), home);
    assert.equal(geminiVersion({ ...asked, RT_TEST_REAL_TOOLS: '' }).status, 1, 'not named, the stub answers');
  } finally {
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test('the pinned CLI sends HIGH for Argon and for 3.1 Pro, read-only tools only', { timeout: 150_000, skip: unlessReal('gemini') }, async (t) => {
  const v = geminiVersion();
  if (v.error || !/^0\.62\./.test(v.stdout.trim())) return t.skip('Gemini CLI 0.62 is not on PATH here (the cloud test image has none): run `node rational-trains/cloud-reviewer/thinking-probe.mjs` where it is');
  for (const model of ['gemini-4-argon', FALLBACK]) {
    const r = await probe(model);
    assert.ok(sound(r), JSON.stringify(r));
  }
});

function deploy(env = {}) {
  const bin = tmp('deploy-bin-');
  const log = path.join(bin, 'gcloud.log');
  const state = path.join(bin, 'job-model');
  script(bin, 'git', '#!/usr/bin/env bash\n[ "$1" = -C ] && shift 2\ncase "$1" in rev-parse) echo abc1234 ;; check-attr) cat > /dev/null ;; ls-tree) printf "100644 blob %040d\\tVERSION\\0" 0 ;; esac\n');
  script(bin, 'gcloud', `#!/usr/bin/env bash
echo "$*" >> ${JSON.stringify(log)}
if [ "$1 $2 $3" = "run jobs deploy" ]; then
  for a in "$@"; do case "$a" in *REVIEW_MODEL=*) printf '%s' "\${a##*REVIEW_MODEL=}" > ${JSON.stringify(state)} ;; esac; done
fi
if [ "$1 $2 $3" = "run jobs describe" ]; then
  model=\${ON_JOB-$(cat ${JSON.stringify(state)} 2>/dev/null)}
  printf '{"spec":{"template":{"spec":{"template":{"spec":{"containers":[{"env":[{"name":"REPO","value":"o/r"},{"name":"REVIEW_MODEL","value":"%s"}]}]}}}}}}' "$model"
fi
`);
  const r = spawnSync('bash', [path.join(reviewer, 'deploy.sh'), 'gemini'], { encoding: 'utf8', cwd: productRoot(), env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env } });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  fs.rmSync(bin, { recursive: true, force: true });
  return { status: r.status, out: r.stdout + r.stderr, calls };
}

test('deploy.sh gemini puts REVIEW_MODEL on the job and reads it back', () => {
  const plain = deploy({ REVIEW_MODEL: '' });
  assert.equal(plain.status, 0, plain.out);
  const set = plain.calls.find((c) => c.startsWith('run jobs deploy gemini-reviewer'));
  assert.match(set, /--set-env-vars \S*REVIEW_MODEL=gemini-3\.1-pro-preview\b/);
  assert.ok(plain.calls.some((c) => c.startsWith('run jobs describe gemini-reviewer')), 'the model was not read back');
  assert.match(plain.out, /reviewing on gemini-3\.1-pro-preview \(read back from the job\)/);
  assert.ok(!plain.calls.some((c) => c.includes('deepseek-reviewer')));

  const argon = deploy({ REVIEW_MODEL: 'gemini-4-argon' });
  assert.equal(argon.status, 0, argon.out);
  assert.match(argon.calls.find((c) => c.startsWith('run jobs deploy')), /REVIEW_MODEL=gemini-4-argon\b/);
  assert.match(argon.out, /reviewing on gemini-4-argon \(read back from the job\)/);

  const drift = deploy({ REVIEW_MODEL: '', ON_JOB: '' });
  assert.equal(drift.status, 1);
  assert.match(drift.out, /its REVIEW_MODEL reads '', not 'gemini-3\.1-pro-preview'/);
});

test('deploy.sh refuses a model with no price or no HIGH alias, before building', () => {
  for (const [model, why] of [
    ['gemini-4-argn', /REVIEW_MODEL=gemini-4-argn: no price in quality\/rates\/catalog\.json and no HIGH thinking alias in gemini-settings\.json; nothing was built or deployed/],
    ['gemini-4-argon,REPO=x', /REVIEW_MODEL=gemini-4-argon,REPO=x: no price/],
    ['constructor', /REVIEW_MODEL=constructor: no price/],
  ]) {
    const r = deploy({ REVIEW_MODEL: model });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, why);
    assert.deepEqual(r.calls, [], 'gcloud was called for a refused model');
  }
  assert.equal(deploy({ REVIEW_MODEL: FALLBACK }).status, 0);
});

test('the probe holds temperature 1 as well as HIGH', () => {
  const r = { model: 'gemini-4-argon', exit: 0, sentTo: 'gemini-4-argon', thinkingLevel: 'HIGH', temperature: 1, tools: ['glob', 'grep_search', 'list_directory', 'read_file'] };
  assert.equal(sound(r), true);
  assert.equal(sound({ ...r, temperature: 0 }), false);
  assert.equal(sound({ ...r, thinkingLevel: null }), false);
  assert.equal(sound({ ...r, tools: [...r.tools, 'run_shell_command'].sort() }), false);
});

test('Argon has a list price and a dated discount; 3.1 Pro goes long per request', () => {
  const m = { input: 1_000_000, cached: 1_000_000, output: 1_000_000 };
  assert.deepEqual(costOf(m, 'gemini-4-argon', '2026-10-13T12:00:00Z'), { costUsd: 24.2, costEffectiveUsd: 24.2, discount: null, tier: 'flat' }, 'the day before the bill first showed the discount');
  assert.deepEqual(costOf(m, 'gemini-4-argon', '2026-10-13T22:00:00Z'), { costUsd: 24.2, costEffectiveUsd: 12.1, discount: { name: 'gemini-4-argon-50-off-launch', factor: 0.5, until: '2026-11-30' }, tier: 'flat' });
  assert.equal(costOf(m, 'gemini-4-argon', '2026-11-30T22:59:59Z').costEffectiveUsd, 12.1, 'its last day, to the last second in Warsaw (winter: UTC+1)');
  assert.equal(costOf(m, 'gemini-4-argon', '2026-11-30T23:00:00Z').discount, null, '1 December in Warsaw: the list price');

  const pro = (tokens) => costOf(tokens, FALLBACK, '2026-10-14T12:00:00Z');
  const LONG_PROMPT = 200_000;
  assert.equal(priceTier({ ...m, largestPrompt: LONG_PROMPT }, FALLBACK), 'base');
  assert.deepEqual(pro({ ...m, largestPrompt: LONG_PROMPT }), { costUsd: 14.2, costEffectiveUsd: 14.2, discount: null, tier: 'base' });
  assert.deepEqual(pro({ ...m, largestPrompt: LONG_PROMPT + 1 }), { costUsd: 22.4, costEffectiveUsd: 22.4, discount: null, tier: 'long' });
  assert.equal(pro({ input: 150_000, cached: 50_000, output: 10_000 }).tier, 'base');
  assert.equal(pro({ input: 150_000, cached: 50_001, output: 10_000 }).tier, 'assumed');
  // The bill's own day, 2026-10-06: summed prompts of 6.2M, charged at the base price to the cent.
  assert.equal(pro({ input: 2_038_000, cached: 4_119_000, output: 269_000 }).costUsd, 8.128);
  assert.equal(costOf(m, 'gemini-unknown', '2026-10-14T12:00:00Z').costUsd, null);
  for (const [name, p] of Object.entries(GEMINI_RATES.models)) {
    assert.match(p.checked, /^\d{4}-\d{2}-\d{2}$/, `${name} has no day it was checked`);
    assert.ok(p.source.length > 20, `${name} has no source`);
  }
});

test("the car report's model row says what ran, and Gemini's heading names no model", () => {
  const head = 'c'.repeat(40);
  const sonnet = { head, gate: 'PASS (no findings)', kept: [], dropped: [], model: 'claude-sonnet-5-5', seconds: 60, costUsd: 0.5 };
  const gemini = { head, gate: 'PASS (no findings)', kept: [], dropped: [], model: 'gemini-4-argon', seconds: 300, costUsd: 2.32 };
  const body = renderCar({ pr: 1000, head, tests: null, sonnet, gemini, rows: findingsOf({ sonnet, gemini }), version: null });
  assert.match(body, /^\| \| Sonnet 5\.6 \| Gemini \|$/m);
  assert.match(body, /^\| model \| ` claude-sonnet-5-5 ` \| ` gemini-4-argon ` \|$/m);
  assert.equal(REVIEWERS.find((r) => r.key === 'gemini').label, 'Gemini');
});
