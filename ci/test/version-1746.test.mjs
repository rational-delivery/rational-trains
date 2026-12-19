import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { rtVersion, VERSION_FILE } from '../../lib/version.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const SCRIPT = path.join(systemRoot(), 'lib/version.mjs');

test('#1746 rtVersion() reads rational-trains/VERSION from the code\'s own place, whatever the working directory', () => {
  assert.equal(VERSION_FILE, path.join(systemRoot(), 'VERSION'));
  assert.match(rtVersion() ?? '', /^\d+\.\d+\.\d+(?:\.[1-9]\d*)?$/);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'version-1746-'));
  try {
    const run = spawnSync(process.execPath, [SCRIPT], { cwd: scratch, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, `${rtVersion()}\n`);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('#1746 rtVersion() is null without the file, and for a file that is not <major>.<minor>.<patch>', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'version-1746-'));
  try {
    const file = path.join(scratch, 'VERSION');
    assert.equal(rtVersion(file), null);
    for (const text of ['', 'v0.1.0\n', '0.1\n', '0.1.0.0\n', '0.1.0 beta\n', '01.2.3\n', '0.01.0\n', '0.1.00\n']) {
      fs.writeFileSync(file, text);
      assert.equal(rtVersion(file), null, JSON.stringify(text));
    }
    fs.writeFileSync(file, '0.10.30\n');
    assert.equal(rtVersion(file), '0.10.30');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('#1746 rational-trains/CHANGELOG.md\'s newest entry is rational-trains/VERSION', () => {
  const changelog = fs.readFileSync(path.join(systemRoot(), 'CHANGELOG.md'), 'utf8');
  const first = changelog.split('\n').find((l) => l.startsWith('## '));
  assert.match(first ?? '', new RegExp(`^## ${rtVersion()?.replace(/\./g, '\\.')} — \\d{4}-\\d{2}-\\d{2}$`));
});
