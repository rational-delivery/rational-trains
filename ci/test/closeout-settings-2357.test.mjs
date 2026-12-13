// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadSettings, PRODUCT_FILE, showLines } from '../../lib/settings.mjs';
import { defaultIo, runChecks } from '../../train/doctor.mjs';
import { CORE } from '../../train/doctor/core.mjs';
import { configuredRoles, overriddenSaid } from '../../train/settings.mjs';

const NO_PROBE = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const PATH = 'folder:/Users/jdoe-2357/rt-inbox';
const GH = `ghp_${'Q7r8'.repeat(9)}`;
const NPM = `npm_${'Zz9Y'.repeat(9)}`;
const AUTH = ['_auth', 'Token'].join('');
const COMMAND = `npm config set //registry.npmjs.org/:${AUTH}=${NPM} && GH_TOKEN=${GH} npm ci`;

/** @param {import('node:test').TestContext} t @param {Record<string, string>} files */
function folder(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'override-2357-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  return dir;
}

/** @param {import('node:test').TestContext} t */
const overridden = (t) =>
  loadSettings({
    env: { RT_INSTALL_COMMAND: COMMAND },
    root: folder(t, { 'rational-trains.env': `RT_INBOX=${PATH}\n` }),
    localDir: folder(t, { 'dispatch.env': '' }),
    repoRoot: folder(t, { [PRODUCT_FILE]: 'RT_INBOX=gcs\nRT_INSTALL_COMMAND=npm ci\n' }),
    probes: NO_PROBE,
  });

// protects: [2357-2067a1] an operator's local path or a credential in an overriding value posted on the public train issue
test("[2357-2067a1] the start comment's override lines name the key, the file and the machine, never the value: no local path, no token, no team value", (t) => {
  const said = overriddenSaid(configuredRoles({ settings: overridden(t) }));
  const words = said.replaceAll(os.hostname(), '');
  assert.match(said, /`RT_INBOX` is set from rational-trains\.env, over the team's value/);
  assert.match(said, /`RT_INSTALL_COMMAND` is set from the environment, over the team's value/);
  assert.ok(said.includes(`**Overridden on ${os.hostname()}**`));
  for (const kept of ['/Users/jdoe-2357', 'rt-inbox', GH, NPM, AUTH, 'npm ci', 'gcs', os.tmpdir()]) assert.ok(!words.includes(kept), `the comment holds ${kept}`);
});

// protects: [2357-73bd2e] the values taken off the machine too: --show and the doctor are where an operator reads them
test('[2357-73bd2e] --show and the doctor still print both values on the machine', (t) => {
  const s = overridden(t);
  const show = (/** @type {string} */ variable) => String(showLines(s).find((l) => l.startsWith(`${variable} `)));
  assert.ok(show('RT_INBOX').includes(`${PATH} (local)`) && show('RT_INBOX').includes(`overrides the team's "gcs"`), show('RT_INBOX'));
  assert.ok(show('RT_INSTALL_COMMAND').includes(`${COMMAND} (env)`) && show('RT_INSTALL_COMMAND').includes(`overrides the team's "npm ci"`));

  const io = defaultIo({ env: { HOME: '/home/u', USER: 'u', RT_PLATFORM_STANDIN: 'linux' }, root: '/home/u/product', read: () => null, exists: () => false, list: () => [], run: () => ({ status: 1, stdout: '', stderr: '' }), settings: () => s });
  const check = /** @type {import('../../train/doctor/core.mjs').Check} */ (CORE.find((c) => c.id === 'settings.overrides'));
  const [command, inbox] = runChecks(io, [check]).checks;
  assert.deepEqual([command.level, inbox.level], ['warn', 'warn']);
  assert.match(command.found, /^RT_INSTALL_COMMAND is "npm config set \/\/registry\.npmjs\.org\/:\S+ && \S+ npm ci" from the environment, over the team's "npm ci" in rational-trains\.product\.conf$/, 'the command as the doctor masks its tokens');
  assert.equal(inbox.found, `RT_INBOX is ${JSON.stringify(PATH)} from rational-trains.env, over the team's "gcs" in ${PRODUCT_FILE}`);
});
