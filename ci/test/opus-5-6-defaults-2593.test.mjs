import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { trackerAnswer } from './fixtures/tracker-gh.mjs';
import { CHANGELOG, entry, inDir, repo, shIn, WHATSNEW, wn } from '../../cloud-reviewer/test/fixtures/queue-car.mjs';
import { treeFiles } from '../../lib/boundary.mjs';
import { modelLabel } from '../../lib/model-label.mjs';
import { sonnetLabel } from '../../lib/reviewers.mjs';
import { ConfigError, loadSettings, showLines } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { rateOf } from '../../quality/rates/index.mjs';
import { price } from '../../quality/sessions.mjs';
import { main as telemetry, outboxDir, sampleText, setupOf, validateTelemetry } from '../../quality/telemetry.mjs';
import { releaseCar } from '../../train/release-queue.mjs';
import { coAuthorOf } from '../../train/settings.mjs';
import { TEXTS } from '../../train/setup/templates.mjs';
import { TEMPLATE_DIR, TEMPLATES } from '../../lib/issue-templates.mjs';

const root = systemRoot();
const read = (/** @type {string} */ file) => fs.readFileSync(path.join(root, file), 'utf8');
const systemSettings = (/** @type {NodeJS.ProcessEnv} */ env = {}) => loadSettings({ env, root: null, localDir: null, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null } });
const MODEL_LINES = /^\*\*(?:Developer|Conductor) model:\*\* (.*)$/gm;
const modelsOf = (/** @type {string} */ text) => [...text.matchAll(MODEL_LINES)].map((m) => m[1]);

test('[2593-ab3055] with no product and no local file the defaults are Opus 5.6 and Sonnet 5.6, and the name DeepSeek maps stays', () => {
  const shown = showLines(systemSettings()).map((l) => l.split(/\s+/).slice(0, 3).join(' '));
  for (const line of [
    'DISPATCH_CONDUCTOR_MODEL claude-sonnet-5-6 (system)',
    'DISPATCH_SUBAGENT_MODEL claude-opus-5-6 (system)',
    'RT_CLAUDE_TRAIN_MODEL claude-opus-5-6 (system)',
    'RT_SONNET_MODEL claude-sonnet-5-6 (system)',
    'RT_DEEPSEEK_MODEL claude-opus-5-5 (system)',
  ]) assert.ok(shown.includes(line), line);
});

test("[2593-a5a850] the 5.6 models cost the price page's rates, fast Opus twice, and a Sonnet 5.5 cache read $0.10 a million", () => {
  const M = 1_000_000;
  const parts = [{ input_tokens: M }, { cache_creation: { ephemeral_5m_input_tokens: M } }, { cache_creation: { ephemeral_1h_input_tokens: M } }, { cache_read_input_tokens: M }, { output_tokens: M }];
  const costs = (/** @type {string} */ model, speed = 'standard') => parts.map((usage) => price(usage, model, speed).costUsd);
  assert.deepEqual(costs('claude-opus-5-6'), [4, 5, 8, 0.2, 20]);
  assert.deepEqual(costs('claude-opus-5-6', 'fast'), [8, 10, 16, 0.4, 40]);
  assert.deepEqual(costs('claude-sonnet-5-6'), [2, 2.5, 4, 0.1, 10]);
  assert.deepEqual(costs('claude-fable-5-2'), [8, 10, 16, 0.2, 40]);
  assert.equal(costs('claude-sonnet-5-5')[3], 0.1);
});

test('[2593-b066cd] every Claude model a default or a template names has its rates', () => {
  const defaults = [...read('settings.defaults.conf').matchAll(/^(\w+)=(claude-\S+)$/gm)].filter(([, name]) => name !== 'RT_DEEPSEEK_MODEL').flatMap(([, , ids]) => ids.split(','));
  const ids = [...defaults, ...TEMPLATES.flatMap((t) => modelsOf(read(`${TEXTS}/${t}`)))];
  assert.ok(defaults.length >= 4 && ids.length > defaults.length, ids.join(', '));
  assert.deepEqual(ids.filter((id) => rateOf(id).rate == null), []);
});

test('[2593-7fea8f] a 5.6 model is itself at wire 3, other at wire 2, and refused in a v2 envelope', async () => {
  const sample = JSON.parse(sampleText(setupOf(true)));
  const car = { ...sample, car: { ...sample.car, developer_model: 'claude-opus-5-6' } };
  assert.deepEqual([car.v, validateTelemetry(car)], [3, []]);
  assert.deepEqual(validateTelemetry({ ...car, v: 2 }), ['car.developer_model: is not in its list (model)']);

  const sentTo = async (/** @type {number[]} */ supported) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2593-'));
    const dir = outboxDir({ home, deployment: 'wire' });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `telemetry-car.${car.car_key}.json`), JSON.stringify(car));
    /** @type {any[]} */
    const cars = [];
    const fetchImpl = async (/** @type {any} */ url, /** @type {any} */ init = {}) => {
      if (String(url).endsWith('/health')) return Response.json({ ok: true, version: '0.8.8', supported });
      if (String(url).endsWith('/register')) return Response.json({ token: 'a'.repeat(43) }, { status: 201 });
      cars.push(JSON.parse(String(init.body)));
      return Response.json({}, { status: 202 });
    };
    const env = { ...process.env, RT_TELEMETRY: 'on', RT_TELEMETRY_URL: 'https://stand-in.test/v1/', RT_DEPLOYMENT: 'wire' };
    assert.equal(await telemetry(['--send'], { out: () => {}, err: () => {}, home, env, fetchImpl }), 0);
    fs.rmSync(home, { recursive: true });
    return cars.map((c) => [c.v, c.car.developer_model]);
  };
  assert.deepEqual(await sentTo([1, 2]), [[2, 'other']]);
  assert.deepEqual(await sentTo([1, 2, 3]), [[3, 'claude-opus-5-6']]);
});

test("[2593-27b674] the Sonnet column is named by RT_SONNET_MODEL, by the id itself where the name cannot be read", () => {
  const labelled = (/** @type {NodeJS.ProcessEnv} */ env) => sonnetLabel(() => systemSettings(env));
  assert.deepEqual([labelled({}), labelled({ RT_SONNET_MODEL: 'claude-sonnet-5-5' }), labelled({ RT_SONNET_MODEL: 'sonnet-next' })], ['Sonnet 5.6', 'Sonnet 5.5', 'sonnet-next']);
  assert.equal(sonnetLabel(() => { throw new ConfigError('refused'); }), 'Sonnet');
  const column = spawnSync(process.execPath, ['--input-type=module', '-e', `import { reviewerOf } from ${JSON.stringify(path.join(root, 'lib/reviewers.mjs'))}; process.stdout.write(reviewerOf('sonnet').label);`], { encoding: 'utf8', env: { ...process.env, RT_SONNET_MODEL: 'claude-sonnet-6' } });
  assert.equal(column.stdout, 'Sonnet 6', column.stderr);
});

// protects: a release commit crediting a model its train did not run on
test("a release commit's co-author is the conductor's model, the train's line over the configuration", () => {
  const roles = { conductorModel: 'claude-sonnet-5-6' };
  assert.equal(coAuthorOf(null, roles), 'Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>');
  assert.equal(coAuthorOf('**Kind:** standard\n\n**Conductor model:** claude-opus-5-6[1m]\n', roles), 'Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>');
  assert.deepEqual(['claude-opus-5', 'claude-haiku-4-5-20251001', 'opus', 'claude-3-5-sonnet-20241022'].map(modelLabel), ['Opus 5', 'Haiku 4.5', 'opus', 'claude-3-5-sonnet-20241022']);
});

// protects: the queue's own commit crediting a model its train's conductor did not run on
test("the queue's release commit names its train's conductor model, or the configured one with no train", async () => {
  for (const [train, name] of [[7, 'Opus 5.6'], [null, 'Sonnet 5.6']]) {
    const r = repo();
    try {
      r.g('checkout', '-qb', 'car');
      r.w('VERSION', '0.1.11.0\n');
      r.w('apps/web/package.json', '{\n  "name": "app",\n  "version": "0.1.11"\n}\n');
      r.w('CHANGELOG.md', CHANGELOG([entry('0.1.11', 'ours'), entry('0.1.10', 'ten')]));
      r.w('apps/web/src/content/release-notes.md', WHATSNEW([wn('0.1.11', 'Ours.'), wn('0.1.10', 'Ten.')]));
      r.g('commit', '-qam', 'the car, its generated file left behind');
      const { sh, calls } = shIn(r.work);
      const read = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (cmd === 'gh' && trackerAnswer(args, { issues: { 7: { body: '**Conductor model:** claude-opus-5-6\n' } } })) || sh(cmd, args);
      await inDir(r.work, () => releaseCar({ pr: 9, train, releaseDate: () => '2026-10-08', sh: read, log: () => {} }));
      const commit = calls.find((c) => c[0] === 'git' && c[1] === 'commit' && String(c[3]).startsWith('chore: release'));
      assert.equal(commit?.[3].split('\n').at(-1), ['Co-Authored-By: Claude', name, '<noreply@anthropic.com>'].join(' '));
    } finally {
      fs.rmSync(r.dir, { recursive: true, force: true });
    }
  }
});

const ALL = /^/;
const TEMPLATE_HISTORY = /as it did when this text said Sonnet 5\.5 at high/;
/** Each place a 5.5 model is named and is no current default: history, check data, a list of every known model, or DeepSeek's name. @type {[string | RegExp, RegExp][]} */
const NAMED = [
  [/^(?:CHANGELOG\.md$|changelog\.d\/)/, ALL],
  [/^quality\/(?:views|views-sqlite)\/review_runs_facts\.sql$/, ALL],
  [/^quality\/(?:check-views(?:\.mjs|\/[\w-]+\.mjs)|railgun-check\.mjs|telemetry\/sample-car\.json)$/, ALL],
  [/^quality\/(?:rates\/catalog|telemetry\/fields)\.json$/, ALL],
  ['quality/sessions.mjs', /A model as a turn line names it/],
  ['settings.defaults.conf', /^RT_DEEPSEEK_MODEL=/],
  ['docs/designs/rational-trains-settings.md', /`RT_DEEPSEEK_MODEL`/],
  [/^docs\/designs\/(?:benchmark|quality-metrics)\.md$/, ALL],
  ['docs/designs/cloud-reviewer.md', /^\|.* Sonnet 5\.5 high \||^train at its close-out by|DeepSeek: model|^claude-opus-5-5`\.$|sent as|`RT_DEEPSEEK_MODEL`/],
  ['docs/designs/train-dispatcher.md', /settings said xhigh|^high effort, each car's development|^since \(2026-10-13|#988's/],
  ['docs/designs/train-lanes.md', /^ {2}when the templates still said|^ {2}Opus 5\.5 at medium|^issue stated|^settings: train #988/],
  [/^(?:\.github\/ISSUE_TEMPLATE|train\/setup\/templates)\/(?:autopilot|ambulance)-train\.md$/, TEMPLATE_HISTORY],
];
const TESTS = /(?:^|\/)(?:test|fixtures)\/|\.test\.\w+$/;

test('[2593-f9332e] no file of the system names a 5.5 model as a current default', () => {
  const named = (/** @type {string} */ file, /** @type {string} */ line) => NAMED.some(([where, what]) => (typeof where === 'string' ? where === file : where.test(file)) && what.test(line));
  const left = treeFiles(root)
    .filter((file) => !TESTS.test(file))
    .flatMap((file) => read(file).split('\n').map((line, i) => ({ file, line, at: `${file}:${i + 1}` })))
    .filter(({ line }) => /claude-(?:opus|sonnet)-5-5|(?:Opus|Sonnet) 5\.5/.test(line))
    .filter(({ file, line }) => !named(file, line))
    .map(({ at, line }) => `${at}: ${line.trim().slice(0, 120)}`);
  assert.deepEqual(left, [], 'read the model from its setting, or name the line in NAMED with why it is history');
});

test('[2593-8b0d16] the issue templates equal their shipped twins, and a train formed from them runs on Opus 5.6', () => {
  for (const name of TEMPLATES) assert.equal(read(`${TEMPLATE_DIR}/${name}`), read(`${TEXTS}/${name}`), name);
  for (const name of ['autopilot-train.md', 'ambulance-train.md']) assert.deepEqual(modelsOf(read(`${TEXTS}/${name}`)), ['claude-opus-5-6', 'claude-opus-5-6'], name);
});
