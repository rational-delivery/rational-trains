import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { catalog, CLAUDE_SETTINGS, readClaudeSettings } from '../../train/setup/plugin-settings.mjs';
import { step } from '../../train/setup/steps/45-plugin.mjs';

const cat = catalog();
const VERSION = '0.1.23';
const SOURCE = 'example-owner/example-system';

/** An isolated product and Claude profile, with no project entry for this plugin. */
function world(t, userInstall) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-user-scope-2306-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'product');
  const home = path.join(scratch, 'home');
  const account = path.join(home, '.claude');
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  };
  fs.mkdirSync(path.join(root, 'rational-trains'), { recursive: true });
  fs.writeFileSync(path.join(root, 'rational-trains', 'VERSION'), `${VERSION}\n`);
  fs.writeFileSync(path.join(root, 'rational-trains.copy'), `source ${SOURCE}\n`);
  const own = { model: 'opus', enabledPlugins: { 'other@market': true } };
  write(path.join(root, CLAUDE_SETTINGS), own);
  const userSettings = path.join(account, 'settings.json');
  write(userSettings, { model: 'sonnet', enabledPlugins: { 'other@market': true, ...(userInstall ? { [cat.key]: true } : {}) } });
  const installPath = path.join(account, 'plugins', 'cache', cat.marketplace, cat.plugin, '0.1.22');
  const installed = userInstall ? [{ scope: 'user', installPath, version: '0.1.22' }] : [];
  write(path.join(account, 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [cat.key]: installed } });
  if (userInstall) write(path.join(installPath, '.claude-plugin', 'plugin.json'), { name: cat.plugin, version: '0.1.22' });
  const before = fs.readFileSync(userSettings, 'utf8');
  const io = {
    root, home, env: { HOME: home }, dryRun: false,
    run: (file, args) => {
      if (file === 'git' && args.includes('check-ignore')) return { status: 1, stdout: '', stderr: '' };
      if (file === 'git' && args.includes('--intent-to-add')) return { status: 0, stdout: '', stderr: '' };
      if (file === 'claude' && args.join(' ') === 'plugin list --json') return {
        status: 0, stdout: JSON.stringify(installed.map((entry) => ({ id: cat.key, enabled: true, ...entry }))), stderr: '',
      };
      assert.fail(`unexpected command: ${file} ${args.join(' ')}`);
    },
  };
  return { root, io, own, userSettings, before };
}

function register(w) {
  const ctx = { facts: {}, steps: ['plugin'] };
  const facts = step.detect(w.io, ctx);
  return step.apply(facts, { register: 'yes' }, w.io, ctx);
}

test('[2306-d4c011] a user-scope install gets a pinned project entry and the Desktop scope explanation', (t) => {
  const w = world(t, true);
  assert.equal(readClaudeSettings(w.root)?.enabledPlugins?.[cat.key], undefined);
  const out = register(w);
  const text = out.lines.map((line) => line.text).join('\n');
  assert.equal(out.status, 0, text);
  const settings = readClaudeSettings(w.root);
  assert.equal(settings?.enabledPlugins?.[cat.key], true, 'the project enables the plugin');
  assert.deepEqual(settings?.extraKnownMarketplaces?.[cat.marketplace], {
    source: { source: 'github', repo: SOURCE, ref: `v${VERSION}` },
  }, 'the project pins its copy, even when the user installed another version');
  assert.equal(settings?.model, w.own.model);
  assert.equal(settings?.enabledPlugins?.['other@market'], true);
  assert.equal(fs.readFileSync(w.userSettings, 'utf8'), w.before, 'the user settings stay intact');
  assert.match(text, /Claude Desktop installed the plugin for your user; the project entry is added so this repository pins v0\.1\.23/);
});

test('[2306-d4c011] registering without a user-scope install does not claim Desktop installed one', (t) => {
  const w = world(t, false);
  const out = register(w);
  const text = out.lines.map((line) => line.text).join('\n');
  assert.equal(out.status, 0, text);
  assert.equal(readClaudeSettings(w.root)?.enabledPlugins?.[cat.key], true);
  assert.doesNotMatch(text, /Claude Desktop installed the plugin for your user/);
  assert.equal(fs.readFileSync(w.userSettings, 'utf8'), w.before);
});
