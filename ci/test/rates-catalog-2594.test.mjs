import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { priceAgentic, servedBy } from '../../cloud-reviewer/claude-pr.mjs';
import { CODEX_MODEL, costOf as codexCost, pricedRun, reviewPr } from '../../cloud-reviewer/codex-train.mjs';
import { costOf as outsideCost } from '../../cloud-reviewer/lib/deepseek.mjs';
import { costOf as geminiCost } from '../../cloud-reviewer/lib/gemini-rates.mjs';
import { runTrain } from '../../cloud-reviewer/lib/train-run.mjs';
import { stateDir } from '../../lib/files.mjs';
import { ConfigError, loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { CATALOG, coverageOf, main as rates, priceOf, rateOf } from '../../quality/rates/index.mjs';
import { everyModel } from '../../quality/rates/models.mjs';
import { price } from '../../quality/sessions.mjs';
import { checkDeployment } from '../../train/deployment.mjs';
import { laneFile, main as laneExec } from '../../train/lane-exec.mjs';
import { writeTest } from '../../train/locked-tests.mjs';
import { lintMakeUp, ratesRead } from '../../train/plan-lint.mjs';
import { trainRates } from '../../train/rates-verdict.mjs';
import { deploymentStep } from '../../train/setup/steps/30-deployment.mjs';
import { main as wizard } from '../../train/setup/wizard.mjs';
import { build, rolesRow } from '../../train/snapshot.mjs';

const ASTRA = 'gpt-6.3-astra';
const LOCAL = { 'gpt-6.1-sol': { input: 1, cached_input: 0.5, output: 3 } };
const { [ASTRA]: _, ...others } = CATALOG.models;
/** The catalog of a release that does not know Astra, as #2590's machine had it. */
const NO_ASTRA = { ...CATALOG, models: others };

/** @param {import('node:test').TestContext} t */
function scratch(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rates-2594-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
/** @param {string} file @param {unknown} what */
const write = (file, what) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof what === 'string' ? what : JSON.stringify(what));
};
const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const shipped = (/** @type {Record<string, string>} */ env = {}) => loadSettings({ env, root: null, localDir: null });

/** Why the release's catalog does not cover a list of models. @param {{ model: string, roles: string[] }[]} models */
const uncovered = (models, now = new Date()) =>
  models.flatMap(({ model, roles }) => {
    const entry = CATALOG.models[model];
    if (!entry) return [`${model} (${roles.join(', ')}) has no entry`];
    if (entry.status === 'unknown') return entry.reason?.length > 20 ? [] : [`${model} is unknown with no reason`];
    if (!/^https:\/\//.test(entry.source) || !/^\d{4}-\d{2}-\d{2}$/.test(entry.checked)) return [`${model} has no source or no day checked`];
    return coverageOf({ model, roles }, { now }).state === 'stale' ? [`${model} was last checked on ${entry.checked}, over ${CATALOG.cadence_days} days ago: read its source again and date the entry`] : [];
  });

// protects: a model the factory selects shipped with no price, or with one nobody has read since
test('[2594-b51baa] every model a default, a template, a constant or telemetry names has a fresh entry with its source; a new one without an entry is named', (t) => {
  const all = everyModel();
  assert.deepEqual(uncovered(all), []);
  const roles = new Map(all.map((m) => [m.model, m.roles]));
  for (const [model, role] of [[CODEX_MODEL, 'Codex review'], ['claude-sonnet-5-6', 'test author'], ['deepseek-flash', 'DeepSeek review'], ['gemini-4-argon', 'market synthesis'], ['claude-opus-5-6', 'developer']]) assert.ok(roles.get(model)?.includes(role), `${model}: ${roles.get(model)}`);

  assert.deepEqual(uncovered(everyModel({ settings: shipped({ RT_SONNET_MODEL: 'claude-sonnet-9' }) })), ['claude-sonnet-9 (Sonnet review) has no entry']);
  const root = scratch(t);
  for (const rel of ['train/setup/templates', 'quality/telemetry']) fs.cpSync(path.join(systemRoot(), rel), path.join(root, rel), { recursive: true });
  const template = path.join(root, 'train/setup/templates/autopilot-train.md');
  write(template, fs.readFileSync(template, 'utf8').replace(/^(\*\*Developer model:\*\*) .*$/m, '$1 gpt-9'));
  assert.deepEqual(uncovered(everyModel({ root })), ['gpt-9 (developer) has no entry']);

  const due = new Date(Date.parse(CATALOG.models[CODEX_MODEL].checked) + (CATALOG.cadence_days + 1) * 86_400_000);
  assert.match(uncovered([{ model: CODEX_MODEL, roles: [] }], due).join(), /^gpt-6\.1-sol was last checked on .*, over 90 days ago/);
  for (const alias of ['claude-opus-5-5', 'claude-haiku-4-5']) {
    const by = Object.entries(CATALOG.models).filter(([, m]) => m.aliases?.some((/** @type {string} */ a) => alias.startsWith(a.replace('*', '')))).sort(([, a], [, b]) => b.aliases[0].length - a.aliases[0].length);
    assert.equal(servedBy(alias), by[0][0], `the catalog's aliases say what serves ${alias}`);
  }
});

/** A machine whose Codex file prices gpt-6.1-sol alone and whose running train 39 asked for Astra, its snapshot as the writer builds it. @param {string} home */
function machineOf2590(home) {
  write(path.join(home, '.config', 'codex-rates.json'), LOCAL);
  const at = '2026-12-21T12:00:00.000Z';
  const trains = [[38, 'arrived'], [39, 'running'], [40, 'draft']].map(([train_issue, state]) => ({ train_issue, state, state_at: at, kind: 'standard' }));
  const asked = (/** @type {number} */ train, /** @type {string} */ model) => rolesRow(train, { conductorModel: 'claude-opus-5-6', conductorEffort: 'high', subagentModel: 'claude-opus-5-6', developerEffort: 'high', developerExecutor: 'codex', developerModel: model }, at);
  const rows = { trains, roles: [asked(38, 'gpt-old'), asked(39, ASTRA)], inputs: [], cars: [], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], events: [] };
  const state = { by: 'heartbeat', at, repo: 'acme/shop', deployment: null, rowsAt: at, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, inputsAt: at, inputsReadAt: at, status: { rows, error: null }, inbox: { rows: [], at, error: null }, previous: null };
  const built = build({ trains }, /** @type {any} */ (state));
  assert.deepEqual(built.status.trains.map((/** @type {any} */ t) => [t.train, t.roles?.developers.model ?? null]).sort(), [[38, 'gpt-old'], [39, ASTRA], [40, null]]);
  write(path.join(stateDir(home, null), 'snapshot.json'), built);
}
const RATE_LINE = "each role's model and its rate: ";

/** The deployment check's line. @param {string} root @param {typeof CATALOG} [catalog] */
async function checked(root, catalog) {
  const io = { env: { HOME: root }, root, home: root, codeRoot: root, catalog, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null }, gh: () => assert.fail('no gh here'), run: () => null, logins: { gh: () => null, gcloud: () => null }, listPlugins: () => null };
  const { lines } = await checkDeployment(/** @type {any} */ (io));
  return String(lines.find((l) => l.includes(RATE_LINE)));
}
/** Setup's line, from its deployment step's dry run. @param {string} root @param {typeof CATALOG} [catalog] */
async function setUp(root, catalog) {
  /** @type {string[]} */
  const said = [];
  const facts = (/** @type {string} */ id, /** @type {object} */ f) => ({ id, title: id, detect: () => f, questions: () => [], apply: () => ({ lines: [], status: 0, commands: [] }) });
  const io = { root, home: root, env: {}, dryRun: true, tty: false, catalog, run: (/** @type {string} */ file, /** @type {string[]} */ args) => (file === 'git' ? spawnSync(file, args, { encoding: 'utf8' }) : { status: 1, stdout: '', stderr: '' }), gh: () => assert.fail('no gh here'), say: (/** @type {string} */ l) => said.push(l), ask: async () => false, prompt: async () => '', settings: () => loadSettings({ env: {}, root, localDir: null, repoRoot: root }) };
  await wizard(['--dry-run'], { io: /** @type {any} */ (io), steps: /** @type {any} */ ([facts('machine', { cloud: false, gcloud: { installed: false, account: false, project: null }, gh: { project: false } }), facts('keys', { claude: 'found', codex: 'found', deepseek: 'missing', kimi: 'missing', gemini: 'missing', via: { claude: 'the subscription', codex: "codex's login file" } }), deploymentStep(() => ({ lines: [], status: 0 }))]) });
  return String(said.find((l) => l.includes(RATE_LINE)));
}

// protects: [2657-d33c8f] #2590: a Codex developer on a model nothing on the machine prices, and a check that asks only for the reviewer's
test("[2594-c73830] with a local file that prices gpt-6.1-sol only, setup and the deployment check name a Codex train's gpt-6.3-astra; the catalog prices its turn", async (t) => {
  const root = scratch(t);
  git(root, 'init', '-q');
  git(root, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git');
  write(path.join(root, 'rational-trains.env'), 'RT_REPO_OWNER=acme\nRT_REPO_NAME=shop\nRT_GCP_PROJECT=none\n');
  write(path.join(root, 'rational-trains.product.conf'), 'RT_CAR_REVIEWERS=sonnet,codex\n');
  machineOf2590(root);
  for (const [who, line] of [['the deployment check', await checked(root, NO_ASTRA)], ['setup', await setUp(root, NO_ASTRA)]]) {
    assert.match(line, /⚠️ .*: developer of train #39 gpt-6\.3-astra: unknown \(no entry in quality\/rates\/catalog\.json\)/, who);
    assert.match(line, /Codex review gpt-6\.1-sol: local \(~\/\.config\/codex-rates\.json\)/, who);
    assert.doesNotMatch(line, /gpt-old/, 'an arrived train runs no developer');
  }
  for (const line of [await checked(root), await setUp(root)]) {
    assert.match(line, /developer of train #39 gpt-6\.3-astra: priced \(https:\/\/developers\.openai\.com\//);
    assert.doesNotMatch(line, /⚠️/);
  }
  const turn = await lane(t, { requests: SHORTS, model: ASTRA, rates: LOCAL });
  assert.equal(turn.cost_usd, Math.round(SHORTS.reduce((usd, r) => usd + (r.input - r.cached) * 8 + r.cached * 0.4 + r.output * 40, 0) / 1e3) / 1e3);
});

// protects: an operator's own price lost under the shipped one, or taken for a model it does not name
test('[2594-90612b] a local file wins over the catalog for the model it names, and the coverage says local beside it', () => {
  const usage = { input: 1e6, cached: 0, output: 0 };
  assert.deepEqual([codexCost({ ...usage, input: 2e5 }, CODEX_MODEL, LOCAL), codexCost({ ...usage, input: 2e5 }, CODEX_MODEL, null)], [0.2, 0.4]);
  assert.equal(codexCost({ ...usage, input: 2e5 }, ASTRA, LOCAL), 1.6, 'a model the file leaves out is the catalog’s');
  const own = { peak: { days: [2], utc: [['01:00', '04:00']] }, models: { 'deepseek-v4-pro': { input_off_peak: 1, input_cache_hit_off_peak: 1, output_off_peak: 1, input_peak: 7, input_cache_hit_peak: 7, output_peak: 7 } } };
  const run = { cached: 0, cacheMiss: 1e6, output: 0 };
  assert.deepEqual([outsideCost(run, 'deepseek-v4-pro', own, '2026-12-22T02:00:00Z'), outsideCost(run, 'deepseek-v4-pro', own, '2026-12-22T05:00:00Z')], [{ usd: 7, window: 'peak' }, { usd: 1, window: 'off-peak' }]);
  const locals = [{ file: '~/.config/codex-rates.json', rates: LOCAL }];
  const said = (/** @type {string} */ model) => coverageOf({ model, roles: ['Codex review'] }, { locals });
  assert.deepEqual([said(CODEX_MODEL).state, said(CODEX_MODEL).source, said(ASTRA).state], ['local', '~/.config/codex-rates.json', 'priced']);
  assert.equal(rateOf(CODEX_MODEL, { local: LOCAL }).rate?.from, 'local');
  assert.deepEqual(['claude-opus-5-6[1m]', 'opus', 'opus[1m]', 'opusplan'].map((m) => said(m).state), ['priced', 'alias', 'alias', 'unknown']);
});

// protects: a price that moved because its reader did; each figure is the old reader's own, at b954a924
test('[2594-cbab58] fixed usages cost what the old readers gave, peak, off-peak, fast and long included', () => {
  const claude = { input_tokens: 1234, cache_read_input_tokens: 80_000, output_tokens: 5678, cache_creation: { ephemeral_5m_input_tokens: 4000, ephemeral_1h_input_tokens: 9000 } };
  const cost = (/** @type {string} */ model, over = {}, speed = 'standard') => Number(price({ ...claude, ...over }, model, speed).costUsd?.toFixed(9));
  const was = { 'claude-opus-5-6': 0.226496, 'claude-opus-5-5': 0.226496, 'claude-opus-5': 0.30312, 'claude-opus-4-8': 0.30312, 'claude-sonnet-5-6': 0.113248, 'claude-sonnet-5-5': 0.113248, 'claude-sonnet-5': 0.121248, 'claude-haiku-5-5': 0.0060624, 'claude-haiku-4-5': 0.060624, 'claude-fable-5-2': 0.436992, 'claude-fable-5-1': 0.54624, 'claude-fable-5': 0.60624 };
  assert.deepEqual(Object.fromEntries(Object.keys(was).map((m) => [m, cost(m)])), was);
  assert.deepEqual([cost('claude-haiku-5-5', { cache_read_input_tokens: 90_000 }), cost('claude-opus-5-6', {}, 'fast')], [0.030812, 0.452992]);

  const turn = { input: 260_000, cached: 200_000, cacheWrite: 30_000, output: 12_000 };
  assert.deepEqual([codexCost(turn, 'gpt-6.1-sol', null), codexCost(turn, 'gpt-6-sol', null)], [0.275, 0.295]);

  const run = { cached: 5_000_000, cacheMiss: 1_200_000, cacheWrite: 300_000, output: 90_000 };
  const [PEAK, AFTER, SUNDAY] = ['2026-12-22T02:30:00Z', '2026-12-22T04:00:00Z', '2026-12-20T02:30:00Z'];
  assert.deepEqual([PEAK, AFTER, SUNDAY].map((at) => outsideCost(run, 'deepseek-v4-pro', null, at)), [{ usd: 2.16, window: 'peak' }, { usd: 1.08, window: 'off-peak' }, { usd: 1.08, window: 'off-peak' }]);
  assert.deepEqual([PEAK, AFTER].map((at) => outsideCost(run, 'deepseek-flash', null, at)?.usd), [0.498, 0.249]);
  assert.deepEqual(outsideCost(run, 'kimi-k3.1-pro', null, PEAK), { usd: 4.3, window: 'flat' });

  const gemini = (/** @type {string} */ model, /** @type {object} */ tokens) => geminiCost(tokens, model, AFTER);
  const [big, small] = [{ input: 300_000, cached: 900_000, output: 21_000, largestPrompt: 200_001 }, { input: 90_000, cached: 50_000, output: 21_000 }];
  assert.deepEqual([gemini('gemini-3.1-pro-preview', big), gemini('gemini-3.1-pro-preview', small)].map((c) => [c.costUsd, c.tier]), [[1.938, 'long'], [0.442, 'base']]);
  assert.deepEqual(['gemini-4-argon', 'gemini-4-neon', 'gemini-4-hydrogen'].map((m) => [gemini(m, big).costUsd, gemini(m, small).costUsd]), [[1.8, 0.79], [1.35, 0.593], [0.675, 0.296]]);
});

// protects: a turn of many small requests billed at the long-context price, or a big request at the short one
test('[2594-67c0c6] a long-context rate is each request’s own: two under the threshold cost the short rate, one over it the long rate', () => {
  const half = { input: 200_000, cache_read: 0, output: 1000 };
  assert.equal(priceOf([half, half], CODEX_MODEL).usd?.toFixed(6), ((400_000 * 2 + 2000 * 10) / 1e6).toFixed(6));
  assert.equal(priceOf([{ ...half, input: 400_000 }], CODEX_MODEL).usd?.toFixed(6), ((400_000 * 4 + 1000 * 15) / 1e6).toFixed(6));
  assert.equal(priceOf([{ input: 100_000, cache_read: 172_000, output: 0 }], CODEX_MODEL).usd?.toFixed(6), ((100_000 * 2 + 172_000 * 0.1) / 1e6).toFixed(6), '272,000 with its cached input is still short');
  assert.equal(priceOf([{ input: 100_000, cache_read: 172_001, output: 0 }], CODEX_MODEL).usd?.toFixed(6), ((100_000 * 4 + 172_001 * 0.2) / 1e6).toFixed(6));
  const total = priceOf({ input: 400_000, cache_read: 0, output: 2000 }, CODEX_MODEL);
  assert.deepEqual([total.usd, 'split' in total && total.split], [null, true], 'a total says nothing of its requests');
});

/** @typedef {{ input: number, cached: number, output: number }} Request */
/** @type {Request[]} */
const SHORTS = [{ input: 120_000, cached: 90_000, output: 900 }, { input: 130_000, cached: 119_000, output: 700 }, { input: 140_000, cached: 129_000, output: 400 }];
/** @type {Request[]} */
const ONE_LONG = [{ input: 20_000, cached: 0, output: 100 }, { input: 300_000, cached: 250_000, output: 1000 }];
/** 52,000 fresh at $2, 338,000 cached at $0.10 and 2,000 out at $10 a million. */
const SHORT_USD = 0.158;
/** The first at the short card, $0.041; the second at the long one: 50,000 at $4, 250,000 at $0.20, 1,000 at $15. */
const LONG_USD = 0.306;

/** The `codex` that serializes trace.json of its CODEX_HOME as the CLI does: a total on stdout, each request in the session file. */
const CODEX = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2), home = process.env.CODEX_HOME;
const t = JSON.parse(fs.readFileSync(path.join(home, 'trace.json'), 'utf8'));
fs.readFileSync(0, 'utf8');
const id = '01a29973-bc5c-7dd1-bc8e-358b4c38225b';
const u = (r) => ({ input_tokens: r.input, cached_input_tokens: r.cached, cache_write_input_tokens: 0, output_tokens: r.output, reasoning_output_tokens: 0 });
const total = t.requests.reduce((a, b) => ({ input: a.input + b.input, cached: a.cached + b.cached, output: a.output + b.output }));
const say = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
for (const [f, text] of Object.entries(t.files ?? {})) { const at = path.join(args[args.indexOf('-C') + 1], f); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, text); }
fs.writeFileSync(args[args.indexOf('-o') + 1], t.answer);
say({ type: 'thread.started', thread_id: id });
say({ type: 'turn.started' });
say({ type: 'item.completed', item: { type: 'command_execution', command: 'cat src/guard.js', exit_code: 0 } });
if (t.dies) process.exit(1);
say({ type: 'turn.completed', usage: u(total) });
if (t.kept) {
  const dir = path.join(home, 'sessions', '2026', '12', '22');
  fs.mkdirSync(dir, { recursive: true });
  const kept = t.kept.map((r, i) => ({ type: 'token_usage_record', payload: { thread_id: id, response_id: 'resp_' + i, usage: u(r) } }));
  fs.writeFileSync(path.join(dir, 'rollout-2026-12-22T10-00-00-' + id + '.jsonl'), [{ type: 'session_meta', payload: { id } }, ...kept, kept[0]].map((l) => JSON.stringify(l)).join('\\n') + '\\n');
}
`;

/** The `claude` of the second author, $0.25. */
const CLAUDE = (/** @type {string} */ test) => `#!${process.execPath}
const fs = require('node:fs');
fs.readFileSync(0, 'utf8');
fs.mkdirSync('ci/test', { recursive: true });
fs.writeFileSync('ci/test/bug-2594.test.mjs', ${JSON.stringify(test)});
console.log(JSON.stringify({ result: '{"answer":"locked","why":null}', usage: { input_tokens: 10, output_tokens: 40 }, total_cost_usd: 0.25 }));
`;

/** `kept`: what the session file holds, every request by default, null for no file. @param {import('node:test').TestContext} t @param {{ requests: Request[], kept?: Request[] | null, answer: string, files?: Record<string, string>, dies?: boolean }} trace */
function codexOf(t, trace) {
  const dir = scratch(t);
  write(path.join(dir, 'home', 'trace.json'), { kept: trace.requests, ...trace });
  write(path.join(dir, 'bin', 'codex'), CODEX);
  fs.chmodSync(path.join(dir, 'bin', 'codex'), 0o755);
  return { dir, env: { ...process.env, PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}`, CODEX_HOME: path.join(dir, 'home') } };
}
/** What stderr is told while `fn` runs. @template T @param {import('node:test').TestContext} t @param {() => Promise<T>} fn @returns {Promise<[T, string]>} */
async function heard(t, fn) {
  let text = '';
  const spy = t.mock.method(process.stderr, 'write', (/** @type {string} */ s) => ((text += s), true));
  try {
    return [await fn(), text];
  } finally {
    spy.mock.restore();
  }
}

const PLAN = { login: { kind: 'chatgpt', billing: 'subscription' }, skip: null };
/** @typedef {{ requests: Request[], kept?: Request[] | null, model?: string, rates?: object | null, dies?: boolean }} Run  dies: it stops before it reports its usage */

/** The turn_usage row of one Codex developer turn. @param {import('node:test').TestContext} t @param {Run} o */
async function lane(t, { model = CODEX_MODEL, rates: local = null, ...trace }) {
  const { dir, env } = codexOf(t, { ...trace, answer: '{"status":"done","commit":"feat: x"}' });
  const worktree = path.join(dir, 'wt');
  fs.mkdirSync(worktree);
  /** @type {any[]} */
  const rows = [];
  const io = { env, login: () => PLAN, sandbox: () => ({ state: 'ok' }), issue: () => ({ title: 'x', body: '**Developer effort:** high', text: 'x', labels: ['rational-trains'] }), branch: () => 'feat/2594-x', out: () => {}, rates: local, write: async (/** @type {any} */ tables) => void rows.push(...tables.turn_usage) };
  assert.equal(await laneExec(['--turn', '--car', '2594', '--worktree', worktree, '--base', 'origin/train/1', '--model', model], /** @type {any} */ (io)), 0);
  assert.ok(fs.existsSync(laneFile(worktree, 1, 'events.jsonl')));
  return rows[0];
}

/** @param {import('node:test').TestContext} t */
function productRepo(t) {
  const dir = scratch(t);
  const [origin, repo] = [path.join(dir, 'origin.git'), path.join(dir, 'repo')];
  execFileSync('git', ['init', '-q', '--bare', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(repo, 'config', k, v);
  write(path.join(repo, 'src/guard.js'), 'export const guard = (s) => s;\n');
  write(path.join(repo, '.gitignore'), 'node_modules/\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main:train/1');
  git(repo, 'fetch', '-q', 'origin');
  return { dir, repo };
}

/** A review's result, as codex-pr.mjs and codex-train.mjs both get it. @param {import('node:test').TestContext} t @param {Run} trace */
async function review(t, trace) {
  const { repo, dir } = productRepo(t);
  git(repo, 'checkout', '-q', '-b', 'feat/1');
  write(path.join(repo, 'src/guard.js'), 'export const guard = (session) => session?.user ?? null;\n');
  git(repo, 'commit', '-qam', 'feat/1');
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #901 from o/feat/1', 'feat/1');
  const { env } = codexOf(t, { ...trace, answer: 'NO FINDINGS' });
  const before = { PATH: process.env.PATH, CODEX_HOME: process.env.CODEX_HOME };
  Object.assign(process.env, { PATH: env.PATH, CODEX_HOME: env.CODEX_HOME });
  try {
    const to = git(repo, 'rev-parse', 'HEAD');
    const [result] = await runTrain({ repo, to, train: [{ pr: 901, merge: to, title: 'feat: a guard' }], out: path.join(dir, 'out'), parallel: 1, review: reviewPr, extra: { model: CODEX_MODEL, effort: 'high', timeoutMs: 30_000, rates: null, login: PLAN.login } });
    return result;
  } finally {
    process.env.PATH = before.PATH;
    if (before.CODEX_HOME === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = before.CODEX_HOME;
  }
}

/** The locked_tests row of a Codex author's test. @param {import('node:test').TestContext} t @param {Run} trace */
async function author(t, trace) {
  const { repo, dir } = productRepo(t);
  const worktree = path.join(dir, 'rt-wt-2594');
  git(repo, 'worktree', 'add', '-q', '-b', 'fix/2594-the-bug', worktree, 'origin/train/1');
  const fails = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('the bug', () => assert.equal(1 + 1, 3));\n";
  const { dir: at, env } = codexOf(t, { ...trace, answer: trace.dies ? '' : '{"answer":"locked","why":null}', files: trace.dies ? {} : { 'ci/test/bug-2594.test.mjs': fails } });
  write(path.join(at, 'bin', 'claude'), CLAUDE(fails));
  fs.chmodSync(path.join(at, 'bin', 'claude'), 0o755);
  const body = '**Developer effort:** high\n**Bug fix:** yes\n\nThe bug.\n\n## Done when\n\n- [ ] the bug is gone';
  /** @type {any[]} */
  const rows = [];
  const deps = { issue: () => ({ title: 'x', body, text: body, labels: ['rational-trains'] }), login: () => PLAN, sandbox: () => ({ state: 'ok' }), author: () => {}, write: async (/** @type {any} */ tables) => (rows.push(...(tables.locked_tests ?? [])), { ok: true }), revisions: async () => [] };
  // The operator's own ~/.config is not this test's.
  const home = process.env.HOME;
  process.env.HOME = dir;
  try {
    const { code } = await writeTest({ car: 2594, train: 1, base: 'origin/train/1', model: 'claude-opus-5-6', worktree, env: { ...env, HOME: dir, RT_TEST_ONE: 'node-tap node --test --test-reporter=tap --test-reporter-destination={report} {file}', RT_TEST_AUTHORS: 'codex,claude-other', RT_EXECUTION: 'claude-code:the-developer' } }, /** @type {any} */ (deps));
    assert.equal(code, 0);
    return rows[0];
  } finally {
    process.env.HOME = home;
  }
}

// protects: a Codex cost read off a turn's total, which no caller can tell from one long request (#2590 finding 5)
test("[2594-ec8dcc] a review, a developer's turn and a locked test's author are priced request by request from Codex's session file, and at null with the reason without it", async (t) => {
  assert.ok(SHORTS.every((r) => r.input < 272_000) && SHORTS.reduce((n, r) => n + r.input, 0) > 272_000);
  /** @type {[string, (t: import('node:test').TestContext, run: Run) => Promise<any>, string][]} */
  const callers = [['review', review, 'costUsd'], ['developer', lane, 'cost_usd'], ['author', author, 'cost_usd']];
  for (const [who, run, field] of callers) {
    assert.equal((await run(t, { requests: SHORTS }))[field], SHORT_USD, `${who}: three short requests past the threshold together`);
    assert.equal((await run(t, { requests: ONE_LONG }))[field], LONG_USD, `${who}: its one long request at the long rate`);
    for (const kept of [null, SHORTS.slice(1)]) {
      const [row, said] = await heard(t, () => run(t, { requests: SHORTS, kept }));
      assert.equal(row[field], null, `${who}: ${kept ? 'a session file short of a request' : 'no session file'}`);
      assert.match(row.costNote ?? said, /a request over 272000 input tokens has a price of its own, and the run's total of 390000 does not say whether one was; Codex's session file gives no requests that add up to it/, who);
    }
  }
  const after = await author(t, { requests: SHORTS, dies: true });
  assert.deepEqual([after.harness, after.tokens_output, after.cost_usd], ['claude-code', 40, null], "an author killed before its usage spent an unknown amount, so the next one's $0.25 is not the total");
  const under = await lane(t, { requests: SHORTS.slice(0, 2), kept: null });
  assert.equal(under.cost_usd, 0.119, 'a total under the threshold holds no long request, so it needs no file');
});

// protects: a cost of 0, or a neighbour's price, on a model nobody has priced
test('[2594-6018d7] a model with no entry, or an unknown one, prices null in every reader, never 0 and never a neighbour’s', () => {
  const claude = { input_tokens: 1000, output_tokens: 1000 };
  assert.deepEqual(['claude-opus-5-7', 'claude-opus', '<synthetic>', null, 'constructor'].map((m) => price(claude, m).costUsd), [null, null, null, null, null]);
  assert.equal(price(claude, 'claude-opus-4-8', 'fast').costUsd, null, 'no fast price is published for it');
  for (const model of ['gpt-6.1', 'gpt-6.1-sol-mini', 'gemini-3-flash-preview']) assert.equal(codexCost({ input: 1000, cached: 0, output: 1000 }, model, null), null, model);
  assert.equal(outsideCost({ cached: 0, cacheMiss: 1000, output: 1000 }, 'deepseek-v4', null, '2026-12-22T12:00:00Z'), null);
  assert.equal(geminiCost({ input: 1000, output: 1000 }, 'gemini-3-flash-preview', '2026-12-22T12:00:00Z').costUsd, null);
  const mixed = priceAgentic({ byModel: [{ alias: 'a', input: 10, cached: 0, cacheWrite: 0, output: 1 }, { alias: 'b', input: 10, cached: 0, cacheWrite: 0, output: 1 }] }, { rates: null, at: '2026-12-22T12:00:00Z', alias: 'a', served: (a) => (a === 'a' ? 'deepseek-flash' : 'deepseek-v9') });
  assert.deepEqual([mixed.costUsd, /no rate for deepseek-v9/.test(String(mixed.costNote))], [null, true], 'one part unpriced makes the whole unknown');
  assert.match(String(rateOf('gemini-3-flash-preview').why), /no Standard text output price/);
  assert.deepEqual(pricedRun('', { model: CODEX_MODEL, rates: null }), { costUsd: null, costNote: 'no usage reported' });
});

// protects: a train that rides on a model nobody can price with no word of it before the go, or held for it
test('[2594-f124a4] the make-up lint warns with the model and the role on a developer or a reviewer with no rate, never a stop, and passes a train all priced', (t) => {
  const head = { state: 'draft', stateWord: 'draft', kind: 'cart', kindRefusal: null, version: '1.0.1', shortName: 'x', manual: 'none' };
  const of = (/** @type {string} */ body, /** @type {string} */ car, /** @type {Record<string, string>} */ env = {}) => {
    const facts = { train: 1, head, body, cars: { 2: { body: car, labels: [], refused: [] } }, plan: { order: [], depends: {}, touches: {} } };
    const r = lintMakeUp({ ...facts, rates: trainRates(facts, { settings: shipped(env), home: scratch(t) }) }, { board: false });
    return r.sections.find((s) => s.name === 'Rates')?.items ?? [];
  };
  const codex = '**Developer executor:** codex\n**Developer model:** gpt-9-nova\n';
  assert.deepEqual(of(codex, '').map((i) => [i.level, i.text.split(' has no rate')[0]]), [['warn', '`gpt-9-nova` (developer)']]);
  assert.deepEqual(of('**Developer model:** claude-opus-9\n', '').map((i) => i.text.split(' has no rate')[0]), ['`claude-opus-9` (developer)']);
  const [ok, alias] = of('**Developer model:** opus\n**Conductor model:** claude-opus-5-6[1m]\n', '');
  assert.deepEqual([ok.level, ok.text.includes('`claude-opus-5-6[1m]`'), alias.level, alias.text], ['ok', true, 'info', '`opus` (developer) is an alias: the CLI picks its model, and each session is priced by the id it ran on']);
  assert.deepEqual(of('', '**Reviewers:** sonnet, kimi_agentic\n', { RT_KIMI_MODEL: 'kimi-k9' }).map((i) => [i.level, i.text.split(' has no rate')[0]]), [['warn', '`kimi-k9` (Kimi review)']]);
  assert.deepEqual(of('', '', { RT_KIMI_MODEL: 'kimi-k9' }).map((i) => i.level), ['ok'], 'a reviewer no car starts is no warning');
  const [priced, ...more] = of(codex.replace('gpt-9-nova', ASTRA), '**Reviewers:** sonnet, codex\n');
  assert.deepEqual([priced.level, more], ['ok', []]);
  for (const model of [ASTRA, CODEX_MODEL, 'claude-sonnet-5-6']) assert.ok(priced.text.includes(`\`${model}\``), priced.text);
  const bare = { train: 1, head, cars: {}, plan: { order: [], depends: {}, touches: {} } };
  const said = (/** @type {object} */ over) => lintMakeUp({ ...bare, ...over }, { board: false });
  assert.deepEqual(said({}).sections.find((s) => s.name === 'Rates')?.items, [], 'a stand-in that read no rates says nothing of them');
  const refused = said({ rates: ratesRead(bare, () => { throw new ConfigError('line 3: not a NAME=value line'); }) });
  assert.deepEqual(refused.sections.find((s) => s.name === 'Rates')?.items, [{ level: 'warn', text: "the models' rates could not be read (line 3: not a NAME=value line)" }]);
  assert.equal(refused.errors, said({}).errors, 'a refused settings file is a warning of the rates, never an error');
});

// protects: a report that leaves a model out, or shows it twice, or without its state
test('[2594-de4574] --coverage prints one row a model with its state', async (t) => {
  const home = scratch(t);
  write(path.join(home, '.config', 'codex-rates.json'), LOCAL);
  /** @type {string[]} */
  const said = [];
  assert.equal(await rates(['--coverage'], { say: (l) => said.push(l), get: () => null, home }), 0);
  const rows = said.filter((l) => l.startsWith('| ')).slice(2).map((l) => l.slice(2, -2).split(' | '));
  const models = rows.map((r) => r[0]);
  assert.equal(new Set(models).size, models.length);
  for (const model of [...Object.keys(CATALOG.models), ...everyModel().map((m) => m.model)]) assert.ok(models.includes(model), model);
  assert.ok(rows.every((r) => r.length === 7 && /^(?:priced|local|stale: |unknown: )/.test(r[6])), JSON.stringify(rows));
  const row = (/** @type {string} */ model) => rows.find((r) => r[0] === model) ?? [];
  assert.deepEqual([row(CODEX_MODEL)[4], row(CODEX_MODEL)[6]], ['~/.config/codex-rates.json', 'local']);
  assert.deepEqual([row(ASTRA)[1], row(ASTRA)[6]], ['openai', 'priced']);
  assert.match(row('gemini-3-flash-preview')[6], /^unknown: Vertex AI's price page/);
  assert.equal(await rates([], { say: () => {} }), 64);
});
