import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, conductorCommand, filesOf, HAND } from '../../train/dispatch.mjs';
import { COMMENTED, issueSaid } from './fixtures/issue-gh.mjs';

const NOW = new Date('2026-12-16T10:00:00Z');
const NO_REPO = { head: () => 'c0ffee00'.padEnd(40, '0'), files: () => [], resolve: () => null, version: () => null };
const SUGGESTIONS = 'CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION';
const result = (status = 0, stdout = '') => ({ status, stdout, stderr: '', error: null });
const readProfile = (file) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;

/** All profiles and commands belong to this fixture; no real CLI, login or account is read. */
function machine(mode = 'default') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'first-run-2308-'));
  const checkout = path.join(home, 'primary');
  fs.mkdirSync(checkout);
  const custom = path.join(home, 'profiles', 'work');
  const inherited = mode === 'explicit-default' ? path.join(home, '.claude') : custom;
  const env = {
    HOME: home, DISPATCH_CHECKOUT: checkout,
    DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX',
    DISPATCH_GATE: 'GATE', DISPATCH_CLAUDE: '/fixture/claude', DISPATCH_START_CHECK_MS: '0',
    ...(mode.startsWith('explicit-') || mode === 'selected-default' ? { CLAUDE_CONFIG_DIR: inherited } : {}),
  };
  const account = mode === 'selected' ? { name: 'work', dir: custom }
    : mode === 'selected-default' ? { name: 'default', dir: path.join(home, '.claude') } : null;
  const profile = path.join(mode.startsWith('explicit-') ? inherited : mode === 'selected' ? custom : home, '.claude.json');
  fs.mkdirSync(path.dirname(profile), { recursive: true });
  const c = config(env);
  const w = { home, c, profile, account, up: false, state: 'ready', launches: [], comments: [] };
  w.run = (cmd, args, opts = {}) => {
    if (cmd === 'GH' && args[1] === 'view') return result(0, issueSaid(`**Short name:** T\n**State:** ${w.state}\n`));
    if (cmd === 'GH' && args[1] === 'comment') return w.comments.push(opts.input), result(0, COMMENTED);
    if (cmd === 'SIGNAL' && args[0] === '--set-state') return w.state = args[2], result();
    if (cmd === 'GATE') return result(0, 'GATE: GO\n');
    if (cmd === 'TMUX' && args[2] === 'has-session') return result(w.up ? 0 : 1);
    if (cmd === 'TMUX' && args[2] === 'new-session') {
      // Read at launch, so preparing the profile after starting Claude cannot pass.
      w.launches.push({ args: [...args], env: opts.env ?? {}, profile: readProfile(profile) });
      w.up = true;
      return result();
    }
    if (cmd === 'TMUX' && args[2] === 'capture-pane') return result(0, '────────────────────\n❯\n────────────────────\n');
    return result(1);
  };
  w.start = (dry = false) => HAND.start(c, w.run, () => true, 708, '🟢', {
    dry, now: NOW, sleep: () => {}, repo: () => NO_REPO, go: null,
    ...(account ? { chosen: { account, why: 'fixture account', unsigned: [] } } : {}),
  });
  w.done = () => fs.rmSync(home, { recursive: true, force: true });
  return w;
}

function assertReady(profile) {
  assert.equal(profile?.hasCompletedOnboarding, true, 'the first-run onboarding must be settled before the CLI starts');
  assert.ok(typeof profile?.theme === 'string' && profile.theme.length > 0, 'the first start must already have a theme');
}

for (const mode of ['default', 'explicit-custom', 'explicit-default', 'selected', 'selected-default']) {
  test(`[2308-b5bf15] a fresh ${mode} profile is ready before the conductor launches`, () => {
    const w = machine(mode);
    try {
      // A similarly named file outside the selected profile must not be changed.
      const decoy = mode === 'default' || mode === 'selected-default'
        ? path.join(w.home, '.claude', '.claude.json') : path.join(w.home, '.claude.json');
      fs.mkdirSync(path.dirname(decoy), { recursive: true });
      fs.writeFileSync(decoy, '{"unrelated":"keep this profile"}\n');
      assert.match(w.start(), /^STARTED #708/);
      assert.equal(w.launches.length, 1);
      assert.equal(fs.readFileSync(decoy, 'utf8'), '{"unrelated":"keep this profile"}\n');
      assertReady(w.launches[0].profile);
    } finally {
      w.done();
    }
  });
}

test('[2308-b5bf15] onboarding preserves a profile symlink, its preferences, account and project trust', () => {
  const w = machine('selected');
  try {
    const original = {
      theme: 'light', oauthAccount: { emailAddress: 'owner@example.com', accountUuid: 'fixture-account' },
      projects: { '/another/project': { hasTrustDialogAccepted: true, allowedTools: ['Read'] } },
      numStartups: 41, customPreference: { nested: ['leave', 'alone'] },
    };
    const target = path.join(w.home, 'shared-profile.json');
    fs.writeFileSync(target, `${JSON.stringify(original)}\n`);
    fs.symlinkSync(target, w.profile);
    assert.match(w.start(), /^STARTED #708/);
    assert.equal(fs.lstatSync(w.profile).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(w.profile), target);
    const prepared = readProfile(target);
    for (const [key, value] of Object.entries(original)) assert.deepEqual(prepared[key], value, `${key} must survive preparation`);
    assert.deepEqual(w.launches[0].profile, prepared, 'the launch reads the merged symlink target');
    assertReady(w.launches[0].profile);
  } finally {
    w.done();
  }
});

test('[2308-b5bf15] a held CLI profile lock prevents onboarding from overwriting the profile', () => {
  const w = machine('explicit-custom');
  try {
    const original = '{"theme":"light","customPreference":{"keep":true}}\n';
    fs.writeFileSync(w.profile, original);
    const lock = `${w.profile}.lock`;
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'holder'), 'another CLI owns this lock\n');
    w.start();
    assert.equal(fs.readFileSync(w.profile, 'utf8'), original);
    assert.equal(fs.readFileSync(path.join(lock, 'holder'), 'utf8'), 'another CLI owns this lock\n');
  } finally {
    w.done();
  }
});

test('[2308-b5bf15] a dry start creates no profile, takes no lock and launches no conductor', () => {
  const w = machine('explicit-custom');
  try {
    assert.match(w.start(true), /would start #708/);
    assert.equal(fs.existsSync(w.profile), false);
    assert.equal(fs.existsSync(`${w.profile}.lock`), false);
    assert.equal(fs.existsSync(filesOf(w.c).lock), false);
    assert.deepEqual(w.launches, []);
    assert.deepEqual(w.comments, []);
  } finally {
    w.done();
  }
});

/** Resolve the conductor's env assignments and CLI settings, rather than a global user's preference. */
function suggestionsOff(c, args, launchEnv = {}) {
  const env = { ...c.env, ...launchEnv };
  const from = args.indexOf('env') + 1;
  const to = args.indexOf(c.claude, from);
  for (let i = from; i < to; i++) {
    if (args[i] === '-u') delete env[args[++i]];
    else {
      const at = args[i].indexOf('=');
      if (at > 0) env[args[i].slice(0, at)] = args[i].slice(at + 1);
    }
  }
  if (/^(false|0)$/i.test(env[SUGGESTIONS] ?? '')) return true;
  for (let i = to + 1; i < args.length - 1; i++) {
    if (args[i] !== '--settings') continue;
    const value = args[++i];
    const settings = value.trim().startsWith('{') ? JSON.parse(value) : readProfile(value);
    if (settings?.promptSuggestionEnabled === false) return true;
  }
  return false;
}

test('[2308-dadd2c] the conductor disables prompt suggestions even when its caller enables them', () => {
  const w = machine();
  try {
    w.c.env[SUGGESTIONS] = 'true';
    const original = '{"theme":"light","hasCompletedOnboarding":true,"promptSuggestionEnabled":true}\n';
    fs.writeFileSync(w.profile, original);
    const settingsFile = path.join(w.home, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, '{"promptSuggestionEnabled":true}\n');
    const inherited = process.env[SUGGESTIONS];
    assert.match(w.start(), /^STARTED #708/);
    assert.equal(w.c.env[SUGGESTIONS], 'true', 'the caller keeps its own preference');
    assert.equal(process.env[SUGGESTIONS], inherited, 'other sessions keep their environment');
    const prepared = readProfile(w.profile);
    for (const [key, value] of Object.entries(JSON.parse(original))) assert.deepEqual(prepared[key], value, `${key} stays the user's preference`);
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), '{"promptSuggestionEnabled":true}\n');
    const launch = w.launches[0];
    assert.equal(suggestionsOff(w.c, launch.args, launch.env), true, 'the conductor launch must suppress suggested input');
    assert.equal(suggestionsOff(w.c, conductorCommand(w.c, 709, '🟢')), true, 'every conductor command suppresses suggested input');
  } finally {
    w.done();
  }
});
