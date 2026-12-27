// Imported first: the made-up names and this file's own HOME, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { COPY_FILE, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { catalog } from '../../lib/plugin-settings.mjs';
import { hostReadings } from '../../train/snapshot.mjs';
import { pluginReadings } from '../../train/watch/rt-version.mjs';

const tmp = (/** @type {string} */ name) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `components-1951-${name}-`)));

/** @param {string} dir */
function holdsCopy(dir) {
  fs.writeFileSync(path.join(dir, COPY_FILE), 'x\n');
  fs.mkdirSync(path.join(dir, SYSTEM_FOLDER), { recursive: true });
  fs.writeFileSync(path.join(dir, SYSTEM_FOLDER, 'VERSION'), '0.7.46\n');
}

// protects: [1951-22aef8] the Components line reading a project-scope plugin "not applicable" from the dispatcher's worktree, and saying ✓ all on
test("[1951-22aef8] the snapshot written from the dispatcher's worktree reads the primary checkout's project-scope plugin install", async () => {
  const [primary, worktree, home] = [tmp('primary'), tmp('dispatcher'), tmp('home')];
  try {
    const git = path.join(primary, '.git', 'worktrees', 'dispatcher');
    fs.mkdirSync(git, { recursive: true });
    fs.writeFileSync(path.join(git, 'commondir'), '../..\n');
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${git}\n`);
    for (const dir of [primary, worktree]) holdsCopy(dir);
    const key = catalog().key;
    fs.mkdirSync(path.join(primary, '.claude'));
    fs.writeFileSync(path.join(primary, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { [key]: true } }));
    const installed = path.join(home, 'plugin');
    fs.mkdirSync(path.join(installed, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(installed, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '0.7.46' }));
    const listing = JSON.stringify([{ id: key, scope: 'project', enabled: true, projectPath: primary, installPath: installed }]);
    const o = { env: { HOME: home }, list: () => ({ status: 0, stdout: listing }) };

    assert.equal((await pluginReadings({ root: worktree, ...o }))[0].applies, false, "the worktree's own reading, the one that said ✓ falsely");
    assert.deepEqual(await hostReadings(worktree, o), [{ name: 'plugin', label: 'the plugin', version: '0.7.46', applies: true, why: null }]);
    assert.deepEqual(await hostReadings(primary, o), await hostReadings(worktree, o), 'a primary checkout reads itself');
  } finally {
    for (const d of [primary, worktree, home]) fs.rmSync(d, { recursive: true, force: true });
  }
});
