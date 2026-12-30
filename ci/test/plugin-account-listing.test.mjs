import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { catalog, CLAUDE_SETTINGS, MARKETPLACE_FILE, overridesFor, pluginVerdict, skillsIn, userInstalls } from '../../lib/plugin-settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { defaultIo, runChecks } from '../../train/doctor.mjs';
import { CORE } from '../../train/doctor/core.mjs';

const cat = catalog();
const skills = skillsIn(systemRoot());
const source = { source: 'github', repo: 'example-owner/example-system' };
const listingCheck = CORE.find((c) => c.id === 'skills.listed-once');
const put = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
};

function accountAt(t, { installed = skills, registration = source } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-account-listing-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'product');
  const account = path.join(home, '.claude');
  const at = path.join(account, 'plugins', 'cache', 'installed-release');
  put(path.join(root, CLAUDE_SETTINGS), { skillOverrides: { mine: 'name-only' } });
  for (const name of skills) put(path.join(root, '.claude', 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: Product copy.\n---\n`);
  put(path.join(account, 'settings.json'), {
    enabledPlugins: { [cat.key]: true },
    extraKnownMarketplaces: { [cat.marketplace]: { source } },
    skillOverrides: overridesFor(installed ?? skills, cat),
  });
  if (registration) put(path.join(account, 'plugins', 'known_marketplaces.json'), { [cat.marketplace]: { source: registration } });
  if (installed) {
    put(path.join(at, MARKETPLACE_FILE), { name: cat.marketplace, plugins: [{ name: cat.plugin, skills: installed.map((n) => `./plugin/skills/${n}`) }] });
    for (const name of installed) put(path.join(at, 'plugin', 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: Installed pointer.\n---\n`);
    put(path.join(account, 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [cat.key]: [{ scope: 'user', installPath: at }] } });
  }
  return { home, root, account, at };
}

const surfaces = {
  deployment: ({ root, account }) => {
    const result = pluginVerdict(root, 'rational-trains/', { account });
    return { level: result.warn ? 'warn' : result.ok ? 'ok' : 'fail', text: result.note };
  },
  doctor: ({ home, root, account }) => {
    const io = defaultIo({ env: { HOME: home, USER: 'fixture', RT_PLATFORM_STANDIN: 'linux' }, root, accounts: () => [{ name: 'main', dir: account }] });
    const rows = runChecks(io, [listingCheck]).checks;
    return { level: rows[0]?.level, text: rows.map((r) => `${r.found}\n${r.fix ?? ''}`).join('\n') };
  },
};

// protects: account checks counting an unavailable or different plugin as the checkout's; separate file because doctor.test.mjs and setup-plugin-settings.test.mjs are already long (integration)
for (const [surface, check] of Object.entries(surfaces)) {
  test(`[2900-6d4fed] ${surface}: user settings alone cannot install the plugin or list its skills`, (t) => {
    const world = accountAt(t, { installed: null, registration: null });
    const result = check(world);
    assert.equal(result.level, 'warn', result.text);
    assert.doesNotMatch(result.text, /each skill (?:is )?listed once|each listed once/);
    assert.match(result.text, /claude plugin marketplace add/);
    assert.ok(result.text.includes(source.repo), result.text);
    assert.match(result.text, /claude plugin install/);
    assert.ok(result.text.includes(cat.key) && result.text.includes('--scope user'), result.text);
  });

  test(`[2900-6d4fed] ${surface}: adding the marketplace alone still leaves the user plugin uninstalled`, (t) => {
    const world = accountAt(t, { installed: null });
    const result = check(world);
    assert.equal(result.level, 'warn', result.text);
    assert.doesNotMatch(result.text, /each skill (?:is )?listed once|each listed once/);
    assert.match(result.text, /claude plugin install/);
    assert.ok(result.text.includes(cat.key) && result.text.includes('--scope user'), result.text);
  });

  for (const [state, registration] of [['missing', null], ['mismatched', { ...source, ref: 'v0.8.13' }]]) {
    test(`[2900-6d4fed] ${surface}: a cached installation with a ${state} marketplace registration cannot pass`, (t) => {
      const world = accountAt(t, { registration });
      assert.deepEqual(userInstalls(world.account, cat.key), [world.at], 'the installation is still recorded');
      const settings = JSON.parse(fs.readFileSync(path.join(world.account, 'settings.json'), 'utf8'));
      assert.deepEqual(settings.skillOverrides, overridesFor(skills, cat), 'bare names remain hidden');
      const result = check(world);
      assert.equal(result.level, 'warn', result.text);
      assert.doesNotMatch(result.text, /each skill (?:is )?listed once|each listed once/);
      assert.ok(result.text.includes(cat.marketplace), result.text);
      if (registration) assert.match(result.text, /v0\.8\.13/, 'the conflicting registration is explained');
      else assert.match(result.text, /(?:not|no|missing|add|register)/i, 'the absent registration is explained');
      assert.match(result.text, /claude plugin marketplace (?:add|remove)|plugin-refresh\.mjs|rt plugin refresh/, 'a marketplace repair command is supplied');
    });
  }

  test(`[2900-1da73b] ${surface}: a skill absent from the installed plugin is a single product copy`, (t) => {
    assert.ok(skills.includes('train-review'));
    const installed = skills.filter((n) => n !== 'train-review');
    const world = accountAt(t, { installed });
    const before = fs.readFileSync(path.join(world.account, 'settings.json'), 'utf8');
    const result = check(world);
    assert.equal(result.level, 'ok', result.text);
    assert.doesNotMatch(result.text, /(?:listed|lists).*twice/);
    if (surface === 'doctor') assert.ok(result.text.includes(`main: ${skills.length}`), result.text);
    assert.equal(fs.readFileSync(path.join(world.account, 'settings.json'), 'utf8'), before, 'checking cannot hide the new product copy');
  });
}
