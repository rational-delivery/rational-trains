import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { desktopCliDir } from '../../lib/config.mjs';
import { runClaude } from '../../lib/plugin-refresh.mjs';

/** A HOME with Desktop's CLI, or none, and a PATH with no claude. @param {import('node:test').TestContext} t @param {boolean} desktop */
function machine(t, desktop) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-2400-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const cli = path.join(desktopCliDir(home, 'linux'), '2.1.340', 'claude');
  if (desktop) {
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.writeFileSync(cli, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({ at: process.argv[1], args: process.argv.slice(2) }));\n`, { mode: 0o755 });
  }
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync('/bin/sh', path.join(bin, 'sh'));
  return { dir, cli, env: { PATH: bin, HOME: home } };
}

// protects: #2400 S1, the plugin refresh, the gate's own remedy, runs Desktop's CLI where the PATH has no claude
test('the plugin refresh runs Desktop\'s CLI by its absolute path with no claude on the PATH', (t) => {
  const m = machine(t, true);
  const r = runClaude(['plugin', 'list', '--json'], { cwd: m.dir, env: m.env });
  assert.equal(r.status, 0, r.error ?? r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { at: m.cli, args: ['plugin', 'list', '--json'] });
});

// protects: #2400 S1, with neither, the refresh's cause names the PATH and Desktop's folder, and nothing runs
test('the plugin refresh with no claude anywhere says where it looked', (t) => {
  const m = machine(t, false);
  const r = runClaude(['plugin', 'list', '--json'], { cwd: m.dir, env: m.env });
  assert.equal(r.status, null);
  assert.match(String(r.error), /PATH.*claude-code/);
});
