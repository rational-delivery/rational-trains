// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ignoredFiles } from '../copy-integrity.mjs';
import { fixPushes, loopPast } from '../../cloud-reviewer/lib/ladder.mjs';
import { entryFilesAt, loadInstructions, SESSIONS_POINTER, SESSIONS_RULE_SINCE, todoRuleFilesAt } from '../../lib/instructions.mjs';
import { fakeHost } from '../../lib/code-host/fake.mjs';
import { descriptionBudget, listedBytes } from '../../lib/skills.mjs';
import { POINTER_READERS_SINCE } from '../../lib/plugin-version.mjs';
import { MARKER } from '../../lib/skill-pointers.mjs';
import { namesIn, sessionsBack } from '../../lib/update-migrations.mjs';
import { defaultIo, runChecks } from '../../train/doctor.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { checkRedChecks } from '../../train/queue-red-checks.mjs';
import { autoModeBlock, factoryRules, missingRules, sameSettings, withoutRules, withRules } from '../../train/setup/claude-settings.mjs';
import { catalog, CLAUDE_SETTINGS, readClaudeSettings, sessionListing, writeClaudeSettings } from '../../lib/plugin-settings.mjs';
import { step } from '../../train/setup/steps/45-plugin.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';
import { copySystem } from './fixtures/product.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'new-machine-2159-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (/** @type {string} */ file, /** @type {string} */ text) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text));
const CAT = catalog();
const OWN = Object.freeze({ permissions: { allow: ['Bash(npm test)'] }, enabledPlugins: { 'other@market': true }, model: 'opus' });
const SESSIONS = 'rational-trains/instructions/sessions.md';

/** A product as bootstrap lays it on a new machine: the copy, its skills synced, the entry files, the team's file and this machine's override. */
function freshProduct() {
  const root = fs.mkdtempSync(path.join(dir, 'product-'));
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  const copy = copySystem(path.join(root, 'rational-trains'), { tests: false });
  put(path.join(root, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nGATE_RESERVE_PCT=15\n');
  put(path.join(root, 'rational-trains.env'), 'RT_GCP_PROJECT=none\nGATE_RESERVE_PCT=30\n');
  put(path.join(root, CLAUDE_SETTINGS), JSON.stringify(OWN, null, 2));
  put(path.join(root, 'AGENTS.md'), '# Our rules\n\nKeep the tests green.\n');
  for (const [rel, text] of Object.entries(entryFilesAt(root))) put(path.join(root, rel), text);
  const crontab = path.join(home, 'crontab');
  fs.writeFileSync(crontab, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const env = { ...process.env, HOME: home, RT_PRODUCT_ROOT: root, DISPATCH_CRONTAB: crontab };
  delete env.CLAUDE_CONFIG_DIR;
  const node = (/** @type {string} */ script, /** @type {string[]} */ ...args) => spawnSync(process.execPath, [path.join(copy, script), ...args], { cwd: root, env, encoding: 'utf8' });
  assert.equal(node('lib/skills.mjs', '--sync', root).status, 0);
  return { root, home, copy, node, accounts: [{ name: 'main', dir: path.join(home, '.claude') }, { name: 'family', dir: path.join(home, '.claude-family') }] };
}

// protects: [2159-496b0f] [2159-82da80] a new machine's start that loses the team's file, hides this machine's override, cannot reach the session rules, drops the product's own settings, gives one repair for every profile, lists a skill twice or leaves part of its start unmeasured
test("[2159-82da80] a fresh installation: the team's settings and the override said, the session rules reachable, the product's settings kept, each profile's own repair, each skill listed once and the start measured whole", () => {
  const p = freshProduct();
  const [main, family] = p.accounts;
  const shipped = fs.readdirSync(path.join(p.copy, 'skills'));
  for (const n of shipped) put(path.join(main.dir, 'skills', n, 'SKILL.md'), `---\nname: ${n}\ndescription: (pointer) a plugin-free deployment's\n---\n${MARKER}\n`);
  put(path.join(main.dir, 'settings.json'), JSON.stringify({ autoMode: JSON.parse(autoModeBlock().join('\n')).autoMode }));
  put(path.join(family.dir, 'settings.json'), '{}');
  const io = { root: p.root, dryRun: false, run: () => ({ status: 0, stdout: '', stderr: '' }) };
  assert.equal(step.apply(step.detect(/** @type {any} */ (io), /** @type {any} */ ({ steps: ['plugin'] })), { register: 'yes' }, /** @type {any} */ (io), /** @type {any} */ ({})).status, 0);

  const doctor = defaultIo({ env: { HOME: p.home, USER: 'u', RT_PRODUCT_ROOT: p.root }, root: p.root, accounts: () => p.accounts });
  const rows = (/** @type {string} */ id) => runChecks(doctor, CORE.filter((c) => c.id === id)).checks.map((r) => [r.level, r.found, r.fix]);
  assert.deepEqual(rows('settings.overrides').map((r) => r.slice(0, 2)), [['warn', 'GATE_RESERVE_PCT is "30" from rational-trains.env, over the team\'s "15" in rational-trains.product.conf']]);
  assert.equal(rows('claude.allow')[0][0], 'warn', "the factory's rules not laid yet");
  const auto = rows('claude.auto-mode');
  assert.equal(auto.length, 1, 'only the profile that lacks its lines');
  assert.match(String(auto[0][1]), /^~\/\.claude-family\/settings\.json \(family\) has no autoMode\.environment line/);
  assert.match(String(auto[0][2]), /in ~\/\.claude-family\/settings\.json, after "\$defaults", or in a session of that account/);
  writeClaudeSettings(p.root, withRules(readClaudeSettings(p.root)));
  assert.equal(rows('claude.allow')[0][0], 'ok');
  const kept = /** @type {any} */ (readClaudeSettings(p.root));
  assert.deepEqual([kept.model, kept.enabledPlugins['other@market'], kept.permissions.allow.includes('Bash(npm test)'), kept.enabledPlugins[CAT.key]], ['opus', true, true, true], "the product's own keys beside the plugin and the rules");

  assert.ok(loadInstructions(p.root).links.includes(SESSIONS) && fs.existsSync(path.join(p.root, SESSIONS)), 'the session rules are reachable');
  assert.deepEqual(rows('skills.listed-once'), [['ok', `main: ${shipped.length}, family: ${shipped.length} skills, each listed once beside ${CAT.key}`, null]], "the shared pointers kept, the plugin's listed");
  assert.deepEqual(sessionListing({ account: main.dir, root: p.root, system: p.copy }).twice, []);

  const tokens = p.node('lib/instructions.mjs', '--tokens', p.root);
  assert.equal(tokens.status, 0, tokens.stderr);
  const lines = tokens.stdout.split('\n');
  const app = lines.slice(lines.findIndex((l) => l.startsWith('app: ')), lines.findIndex((l) => l.startsWith('conductor: ')));
  assert.equal(app.filter((l) => l.startsWith(`  ${SESSIONS}: `)).length, 1, 'the session rules counted once');
  for (const start of [`skills: ${shipped.length} listed, `, 'session hook: 0 bytes', `mcp: ${CAT.key} enabled, 1 server(s) read as metadata, none started`, '  trains: instructions, eager: ', '  trains: ', 'whole start, app: ', 'whole start, conductor: ']) assert.ok(lines.some((l) => l.startsWith(start)), `${start}\n${tokens.stdout}`);
  assert.ok(!lines.some((l) => l.includes('listed twice')), tokens.stdout);
  for (const n of shipped) assert.ok(listedBytes(String(/^description: (.*)$/m.exec(fs.readFileSync(path.join(p.root, '.claude', 'skills', n, 'SKILL.md'), 'utf8'))?.[1])) <= descriptionBudget(), n);
});

// protects: #2865's R1C1: a person whose own account turned the plugin on told to write thirty overrides by hand, or a command that leaves a skill listed twice (integration)
test('[2870-5f205b] an account that turned the plugin on by itself gets one command, and after it the doctor finds each skill once', () => {
  const p = freshProduct();
  const [main] = p.accounts;
  put(path.join(p.copy, 'VERSION'), `${POINTER_READERS_SINCE}\n`);
  put(path.join(p.root, 'rational-trains.copy'), 'source example-owner/example-system\ncommit 0000000\n');
  git(p.root, 'init', '-q', '-b', 'main');
  const own = { theme: 'dark', enabledPlugins: { [CAT.key]: true }, extraKnownMarketplaces: { [CAT.marketplace]: { source: { source: 'github', repo: 'example-owner/example-system' } } } };
  const file = path.join(main.dir, 'settings.json');
  put(file, JSON.stringify(own));
  const doctor = defaultIo({ env: { HOME: p.home, USER: 'u', RT_PRODUCT_ROOT: p.root }, root: p.root, accounts: () => [main] });
  const row = () => runChecks(doctor, CORE.filter((c) => c.id === 'skills.listed-once')).checks[0];
  put(path.join(main.dir, 'plugins/known_marketplaces.json'), JSON.stringify(own.extraKnownMarketplaces));
  put(path.join(main.dir, 'plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { [CAT.key]: [{ scope: 'user', installPath: p.copy }] } }));
  assert.equal(row().level, 'warn');
  const [, script, only] = /^node \S*?(train\/setup\/wizard\.mjs) --only (\w+), and answer user: /.exec(String(row().fix)) ?? [];
  assert.ok(script, String(row().fix));

  const answers = path.join(p.home, 'answers.json');
  put(answers, JSON.stringify({ 'plugin.register': 'user' }));
  const ran = p.node(script, '--only', only, '--answers', answers);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.deepEqual([row().level, row().found.includes('each listed once')], ['ok', true], row().found);
  const { skillOverrides, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(rest, own);
  assert.equal(skillOverrides['train-groom'], 'off');
});

// protects: an existing installation whose update, rollback and update again lose the product's own rules or settings, leave the session rules unreachable or doubled, or lose the team's value under this machine's override
test("an existing installation, updated, rolled back and updated again: one reachable session-rules pointer, the product's rules and settings as they were, the override standing", () => {
  const repo = fs.mkdtempSync(path.join(dir, 'existing-'));
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  git(repo, 'init', '-q', '-b', 'main');
  put(path.join(repo, 'rational-trains/VERSION'), '0.8.3\n');
  put(path.join(repo, 'CLAUDE.md'), '@AGENTS.md\n');
  put(path.join(repo, 'AGENTS.md'), '# Our rules\n\nKeep the tests green.\n');
  for (const [rel, text] of Object.entries(todoRuleFilesAt(repo))) put(path.join(repo, rel), text);
  put(path.join(repo, CLAUDE_SETTINGS), JSON.stringify(OWN, null, 2));
  const commit = (/** @type {string} */ m) => (git(repo, 'add', '-A'), git(repo, 'commit', '-qm', m));
  commit('the product at 0.8.3');
  const agents = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
  const update = () => migrateSettings({ root: repo, from: '0.8.3', to: SESSIONS_RULE_SINCE, env: { HOME: home } });

  update();
  commit('the update');
  assert.equal(loadInstructions(repo).text.split(SESSIONS_POINTER).length - 1, 1);
  assert.deepEqual(sessionsBack(repo, { from: SESSIONS_RULE_SINCE, to: '0.8.3', ignores: (paths) => ignoredFiles(repo, paths) }).files, ['AGENTS.md']);
  assert.equal(fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8'), agents, 'the rollback leaves the product\'s rules as they were');
  commit('the rollback');
  update();
  const loaded = loadInstructions(repo);
  assert.ok(loaded.links.includes(SESSIONS), 'reachable again');
  assert.equal(loaded.text.split(SESSIONS_POINTER).length - 1, 1, 'one pointer');
  const settings = readClaudeSettings(repo);
  assert.deepEqual([factoryRules().length > 0, missingRules(settings), sameSettings(withoutRules(settings), OWN)], [true, [], true], "the factory's rules beside the product's own keys, each kept");
  assert.equal(namesIn('', 'rational-trains.env', [{ file: 'dispatch.env', text: 'GATE_RESERVE_PCT=50\n' }], { GATE_RESERVE_PCT: '15' }), null, "a rollback keeps this machine's override");
  assert.equal(namesIn('', 'rational-trains.env', [], { GATE_RESERVE_PCT: '15' })?.text, 'GATE_RESERVE_PCT=15\n', "and the team's value where none overrides it");
});

const HEAD = 'a'.repeat(40);
const job = (/** @type {string} */ name, /** @type {string} */ state, attempt = 1) => ({ name, state, workflow: 'workflow:1', run: 7, attempt, job: attempt, url: `https://github.com/o/r/actions/runs/7/job/${attempt}` });

// protects: a car's fix loop that never stops, a re-push or a rerun that resets it, or a release merged before its checks registered or over a red one a rerun has not replaced
test("the review's retry limit and the release's check gate, through fakes, reruns and a late registration included; the live auto-mode classifier needs the operator's configured profile and is not proved here", async () => {
  const sha = (/** @type {number} */ k) => String(k).padStart(40, 'b');
  const pushes = (/** @type {number} */ k) => [{ id: '1', after: HEAD, at: '2026-12-10T10:00:00.000Z' }, ...Array.from({ length: k }, (_, i) => ({ id: String(i + 2), after: sha(i + 2), at: `2026-12-10T10:0${i + 1}:00.000Z` }))];
  const round = { head: HEAD, sonnet: { ran: true, gate: 'PASS' }, findings: [], known: [] };
  assert.equal(loopPast(fixPushes({ rounds: [round], pushes: pushes(3) }), 3), false, 'at the limit');
  const rerun = [...pushes(3), { id: '9', after: HEAD, at: '2026-12-10T10:20:00.000Z' }];
  assert.equal(loopPast(fixPushes({ rounds: [round], pushes: rerun }), 3), true, 'a push back to the reviewed head counts, never resets');

  const incomplete = { state: 'incomplete', producers: [], reason: 'not registered yet: ci' };
  const gate = async (/** @type {number} */ minutes, onNap = (/** @type {any} */ _w, /** @type {number} */ _n) => {}) => {
    const host = fakeHost({ prs: [{ number: 10, head: HEAD, state: 'OPEN', title: 'release (#10)', branch: 'train/0.8.4' }], registrations: { [HEAD]: incomplete } });
    let [t, naps] = [0, 0];
    const clock = { now: () => t, pollMs: 30_000, sleep: async (/** @type {number} */ ms) => ((t += ms), onNap(host.world, ++naps)) };
    return checkRedChecks({ pr: 10, train: 2149, head: HEAD, host, readBody: () => '', log: () => {}, minutes, clock }).catch((/** @type {Error} */ e) => e);
  };
  assert.match(String((await gate(1))?.message), /hold its merge into main: after 1 min, not registered yet: ci/, 'never registered: held at the limit');
  const late = await gate(30, (w, n) => {
    if (n === 1) Object.assign(w, { registrations: { [HEAD]: { state: 'complete', producers: [{ name: 'ci', run: 7, done: true }], reason: '' } }, checks: { [HEAD]: [job('ci', 'pending')] } });
    if (n === 2) w.checks = { [HEAD]: [job('ci', 'failed'), job('ci', 'passed', 2)] };
  });
  assert.deepEqual(late, [], 'registered late, then its failed run replaced by a green rerun: it passes');
});
