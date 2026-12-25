import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ConfigError, loadSettings, parseEnvFile, PRODUCT_FILE, REPO_ROOT, showLines, SYSTEM_FILE } from '../../lib/settings.mjs';
import { briefText } from '../../train/brief-check.mjs';
import { conductorCommand } from '../../train/dispatch.mjs';
import { manualStep } from '../../train/manual-step.mjs';
import { autopilotNow } from '../../train/plan-digest.mjs';
import { ROLES } from '../../train/settings.mjs';
import { promptText } from '../../lib/prompts.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

/** A folder with `files`, removed after the test. @param {import('node:test').TestContext} t @param {Record<string, string>} [files] */
function folder(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autopilot-2193-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  return dir;
}

/** @param {string} repoRoot @param {{ env?: Record<string, string>, localDir?: string | null }} [o] */
const settingsAt = (repoRoot, { env = {}, localDir = null } = {}) => loadSettings({ env, root: null, localDir, repoRoot });
const shown = (/** @type {ReturnType<typeof loadSettings>} */ s) => showLines(s).find((l) => l.startsWith('RT_AUTOPILOT '));

// protects: [2373-2d3cd8] the shipped default left in soft, this factory left in soft, or a lane's environment turning the tripwire off
test('[2193-be8249] RT_AUTOPILOT: the defaults say full and so does this factory, --show names its level, the environment and a local file are refused', (t) => {
  assert.equal(parseEnvFile(fs.readFileSync(SYSTEM_FILE, 'utf8')).RT_AUTOPILOT, 'full');
  const own = parseEnvFile(fs.readFileSync(path.join(REPO_ROOT, PRODUCT_FILE), 'utf8')).RT_AUTOPILOT;
  assert.equal(own, systemPrefix() === '' ? 'full' : own, "this factory's own product file says full");
  const none = settingsAt(folder(t));
  none.check();
  assert.deepEqual([none.get('autopilot'), none.resolve('autopilot')?.level], ['full', 'system']);
  assert.match(String(shown(none)), /^RT_AUTOPILOT\s+full \(system\)\s+from RT_AUTOPILOT in \S+settings\.defaults\.conf$/);
  const factory = settingsAt(folder(t, { [PRODUCT_FILE]: 'RT_AUTOPILOT=full\n' }));
  assert.match(String(shown(factory)), /^RT_AUTOPILOT\s+full \(project\)\s+from RT_AUTOPILOT in \S+rational-trains\.product\.conf$/);
  assert.equal(autopilotNow(() => factory), 'full');

  const fromEnv = settingsAt(folder(t), { env: { RT_AUTOPILOT: 'full' } });
  assert.throws(() => fromEnv.get('autopilot'), (/** @type {any} */ e) => e instanceof ConfigError && e.variable === 'RT_AUTOPILOT' && /a team's key \(#2193\)/.test(e.message));
  assert.equal(autopilotNow(() => fromEnv), 'soft', 'a refused read is the stricter mode');
  const local = settingsAt(folder(t), { localDir: folder(t, { 'dispatch.env': 'RT_AUTOPILOT=full\n' }) });
  assert.throws(() => local.check(), /RT_AUTOPILOT is .* a setting of the project or system level/);
  assert.throws(() => settingsAt(folder(t, { [PRODUCT_FILE]: 'RT_AUTOPILOT=yes\n' })).get('autopilot'), /is not soft or full/);
  assert.deepEqual([loadSettings().get('autopilot'), autopilotNow(), autopilotNow(() => none)], [own ?? 'full', 'soft', 'soft'], "under a test the checkout's own product file and defaults give soft");
});

// protects: a conductor or a lane that does not know which mode its train runs in
test('[2193-a56559] the rendered start prompt and the lane brief name the mode, and manual-step --list says it', async () => {
  const c = { checkout: '/x', claude: 'claude', roles: ROLES };
  for (const mode of /** @type {const} */ (['soft', 'full'])) {
    const prompt = conductorCommand({ ...c, autopilot: mode }, 2202, '🟢', ROLES).at(-1);
    assert.ok(prompt.includes(`The mode (#2193): #2202 runs in RT_AUTOPILOT=${mode}; in soft,`), prompt);
    assert.ok(!prompt.includes("'"), 'the start prompt holds no apostrophe');
    const brief = briefText({ car: '2193', title: 'T', branch: 'feat/2193-x', version: '0.8.3', body: 'B', primary: '/x/checkout', appDir: '.', manager: 'npm', work: '/srv/lanes/work', template: promptText('lane/brief'), autopilot: mode });
    assert.ok(brief.includes(`The mode (#2193): this train runs in RT_AUTOPILOT=${mode}. In soft,`), brief);
    const listed = await manualStep({ train: 7, action: 'list', token: 't', queryImpl: async () => [], gh: () => '[]', autopilot: mode });
    assert.ok(listed.lines.some((l) => l.startsWith(`== RT_AUTOPILOT=${mode} (#2193): a tripwire step`)), listed.lines.join('\n'));
  }
  assert.ok(conductorCommand(c, 2202, '🟢', ROLES).at(-1).includes('runs in RT_AUTOPILOT=soft;'), 'no mode given: the settings say it');
});
