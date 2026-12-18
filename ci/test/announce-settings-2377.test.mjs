import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { defaultIo, runChecks } from '../../train/doctor.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { accountSettings, ANNOUNCE_TOOLS, broad, factoryRules, INBOUND_LINE } from '../../train/setup/claude-settings.mjs';
import { CLAUDE_SETTINGS, writeClaudeSettings } from '../../train/setup/plugin-settings.mjs';
import { allowLines, autoModeLines, inboundLines } from '../../train/setup/steps/60-machine-install.mjs';
import { pluginRemoval } from '../../train/uninstall.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'announce-2377-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const RULES = factoryRules();
const BEFORE = RULES.filter((r) => !ANNOUNCE_TOOLS.includes(r));
const OWN = { model: 'opus', permissions: { allow: ['Bash(npm test)', ...BEFORE], deny: ['Bash(git push *)'] } };

/** A product at 0.8.6 holding the rules of before. @param {Record<string, any>} settings */
function product(settings) {
  const root = fs.mkdtempSync(path.join(dir, 'product-'));
  git(root, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(root, 'rational-trains'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rational-trains', 'VERSION'), '0.8.6\n');
  writeClaudeSettings(root, settings);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'the product at 0.8.6');
  return { root, json: () => JSON.parse(fs.readFileSync(path.join(root, CLAUDE_SETTINGS), 'utf8')) };
}

/** A stand-in home with two conductor accounts, `inbound` naming those whose settings accept. @param {string[]} inbound @param {string[]} [allowed] tools an account allows itself */
function home(inbound, allowed = []) {
  const at = fs.mkdtempSync(path.join(dir, 'home-'));
  const list = [{ name: 'main', dir: path.join(at, '.claude') }, { name: 'work', dir: path.join(at, '.claude-work') }];
  for (const a of list) {
    fs.mkdirSync(a.dir, { recursive: true });
    const value = { model: 'opus', ...(inbound.includes(a.name) ? { crossSessionInbound: 'accept' } : {}), ...(allowed.length ? { permissions: { allow: allowed } } : {}) };
    fs.writeFileSync(accountSettings(a.dir), `${JSON.stringify(value, null, 2)}\n`);
  }
  const bytes = () => list.map((a) => fs.readFileSync(accountSettings(a.dir), 'utf8'));
  return { home: at, list, bytes };
}

/** @param {{ home: string }} h @param {{ root?: string, env?: Record<string, string>, listed?: string | null }} [o] listed: RT_CLAUDE_ACCOUNTS */
const stepIo = (h, { root = dir, env = {}, listed = 'main=~/.claude,work=~/.claude-work' } = {}) => ({ root, dryRun: false, home: h.home, env: { HOME: h.home, ...env }, run: (/** @type {string} */ cmd, /** @type {string[]} */ args) => spawnSync(cmd, args, { encoding: 'utf8' }), settings: () => ({ get: (/** @type {string} */ k) => (k === 'claudeAccounts' ? listed : null) }) });

/** The doctor's announcement rows on a stand-in machine. @param {{ home: string, list: { name: string, dir: string }[] }} h @param {Record<string, any> | null} settings the product's */
function doctored(h, settings, env = {}) {
  const root = path.join(h.home, 'product');
  const files = settings == null ? {} : { [path.join(root, CLAUDE_SETTINGS)]: JSON.stringify(settings) };
  const read = (/** @type {string} */ file) => files[file] ?? (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  const io = defaultIo({ env: { HOME: h.home, RT_PLATFORM_STANDIN: 'linux', ...env }, root, read, accounts: () => h.list, system: path.join(root, 'rational-trains') });
  return runChecks(io, CORE.filter((c) => ['claude.allow', 'conductor.announce'].includes(c.id))).checks;
}

// protects: [2377-31ab94] an install or update that leaves the announcements to the classifier, or lets a broad bare tool in beside them
test('[2377-31ab94] setup and the update add SendMessage and ListAgents to the project\'s allow rules and keep every other rule', () => {
  assert.deepEqual(RULES.slice(-2), ['SendMessage', 'ListAgents']);
  assert.deepEqual(RULES.map(broad).filter(Boolean), []);
  for (const rule of ['Agent', 'Monitor', 'SendMessage(*)', 'ListAgents *', 'Read', 'sendmessage']) assert.ok(broad(rule), rule);

  const p = product(OWN);
  const out = migrateSettings({ root: p.root, from: '0.8.6', to: '0.8.7', env: { HOME: dir } });
  assert.ok(out.steps.includes(`${CLAUDE_SETTINGS}: the factory's allow rules: 2 added, every other rule and key kept`), out.steps.join('\n'));
  assert.deepEqual(p.json().permissions, { allow: ['Bash(npm test)', ...RULES], deny: ['Bash(git push *)'] });
  assert.equal(p.json().model, 'opus');

  const s = product(OWN);
  fs.writeFileSync(path.join(s.root, 'rational-trains.copy'), 'source example/system\ncommit c0ffee0\n');
  const h = home([]);
  const wrote = allowLines(/** @type {any} */ (stepIo(h, { root: s.root })));
  assert.deepEqual(wrote.slice(1).map((l) => l.text), ['  + SendMessage', '  + ListAgents']);
  assert.deepEqual(s.json().permissions.allow, ['Bash(npm test)', ...RULES]);
});

// protects: [2377-39e3b1] a session that writes the operator's own Claude settings while it installs, updates or checks
test("[2377-39e3b1] no step of setup or the update writes an account's settings.json, which the step and the doctor only read", () => {
  const h = home([]);
  const was = h.bytes();
  const p = product(OWN);
  fs.writeFileSync(path.join(p.root, 'rational-trains.copy'), 'source example/system\ncommit c0ffee0\n');
  migrateSettings({ root: p.root, from: '0.8.6', to: '0.8.7', env: { HOME: h.home } });
  for (const lines of [allowLines, autoModeLines, inboundLines]) lines(/** @type {any} */ (stepIo(h, { root: p.root })));
  doctored(h, OWN);
  assert.deepEqual(h.bytes(), was);
  const bare = fs.mkdtempSync(path.join(dir, 'bare-'));
  inboundLines(/** @type {any} */ (stepIo({ home: bare })));
  migrateSettings({ root: product(OWN).root, from: '0.8.6', to: '0.8.7', env: { HOME: bare } });
  assert.deepEqual(fs.readdirSync(bare), [], 'no account settings made where there were none');
});

// protects: [2377-90b17a] a conductor account whose announcements are refused or expire reading well, or a warning with no line to add
test('[2377-90b17a] the doctor warns, with the line to add, for a missing allow rule or crossSessionInbound, and is quiet where both are there', () => {
  const both = home(['main', 'work']);
  const rows = doctored(both, { permissions: { allow: ['Bash(npm test)', ...RULES] } });
  assert.deepEqual(rows.map((r) => [r.id, r.level]), [['claude.allow', 'ok'], ['conductor.announce', 'ok'], ['conductor.announce', 'ok']], 'project-level rules alone, no account-level duplicate, and no allow-rule warning');

  const none = home(['main']);
  const lacking = doctored(none, OWN);
  assert.deepEqual(lacking.map((r) => [r.id, r.level]), [['claude.allow', 'ok'], ['conductor.announce', 'warn'], ['conductor.announce', 'warn']]);
  assert.match(lacking[1].found, /^\.claude\/settings\.json does not allow SendMessage, ListAgents/);
  assert.match(String(lacking[1].fix), /wizard\.mjs --only machine-install writes them, then commit \.claude\/settings\.json/);
  assert.equal(lacking[2].found.split(' has ')[0], '~/.claude-work/settings.json (work)');
  assert.equal(lacking[2].fix, `add the line ${INBOUND_LINE} to ~/.claude-work/settings.json: your own step, which no session takes`);
  assert.ok(lacking.every((r) => !r.required));

  const theirs = home(['main', 'work'], [...ANNOUNCE_TOOLS]);
  assert.deepEqual(doctored(theirs, OWN).map((r) => r.level), ['ok', 'ok', 'ok'], "every account's own rule stands in for the project's");

  const said = inboundLines(/** @type {any} */ (stepIo(none)));
  assert.equal(said.length, 1);
  assert.match(said[0].text, new RegExp(`^the conductors' announcements, your own step, which no session takes: add the line "crossSessionInbound": "accept" to ~/\\.claude-work/settings\\.json \\(work\\);`));
  assert.deepEqual(inboundLines(/** @type {any} */ (stepIo(both))), [], 'nothing to hand over');
  for (const skill of ['skills/rt-setup/SKILL.md', '.claude/skills/rt-setup/SKILL.md']) {
    const text = fs.readFileSync(path.join(systemRoot(), skill), 'utf8');
    for (const words of [INBOUND_LINE, "the conductors' announcements, your own step"]) assert.ok(text.includes(words), `${skill}: ${words}`);
  }
});

// protects: [2377-90b17a] a check of ~/.claude while the conductor, started with no account chosen, runs on the CLAUDE_CONFIG_DIR it inherits (R1 C1)
test('[2377-90b17a] with fewer than two accounts the inherited CLAUDE_CONFIG_DIR is the profile checked and named', () => {
  const h = home(['main']);
  const work = path.join(h.home, '.claude-work');
  const rows = doctored({ ...h, list: [h.list[0]] }, { permissions: { allow: RULES } }, { CLAUDE_CONFIG_DIR: work });
  assert.deepEqual(rows.map((r) => [r.id, r.level]), [['claude.allow', 'ok'], ['conductor.announce', 'ok'], ['conductor.announce', 'warn']]);
  assert.equal(rows[2].found.split(' has ')[0], '~/.claude-work/settings.json (~/.claude-work)', 'no home path printed');
  const said = inboundLines(/** @type {any} */ (stepIo(h, { env: { CLAUDE_CONFIG_DIR: work }, listed: null })));
  assert.match(said[0]?.text ?? '', /add the line "crossSessionInbound": "accept" to ~\/\.claude-work\/settings\.json/);
  assert.deepEqual(inboundLines(/** @type {any} */ (stepIo(h, { listed: null }))), [], '~/.claude, inherited, accepts');
});

// protects: [2377-31ab94] an uninstall that takes a product's own SendMessage or ListAgents rule with the factory's (R1 S1)
test('[2377-31ab94] the uninstall takes the factory\'s script rules out and leaves the bare tools, which may be the product\'s', () => {
  const p = product({ permissions: { allow: ['SendMessage', 'Bash(npm test)', ...BEFORE] } });
  assert.deepEqual(pluginRemoval(p.root)?.value, { permissions: { allow: ['SendMessage', 'Bash(npm test)'] } });
});
