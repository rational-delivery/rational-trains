import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { checkBrief } from '../../train/brief-check.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

function brief(t, text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-authority-2340-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'body.md');
  fs.writeFileSync(file, text);
  return file;
}

for (const [section, text] of [
  ['Authority', '## Rules\nRun only the car tests.\n'],
  ['Rules', '## Authority\nThe train grants the fix.\n'],
  ['Authority', '## Authority\n \n## Rules\nRun only the car tests.\n'],
  ['Rules', '## Authority\nThe train grants the fix.\n## Rules\n \n## Report\nThis text is outside Rules.\n'],
]) {
  // protects: an absent or empty grant reaching a lane as a clean brief (integration)
  test(`[2340-ab4f10] a missing or empty ${section} section exits 4 and names it: ${JSON.stringify(text)}`, (t) => {
    const file = brief(t, text);
    const result = checkBrief(file);
    assert.equal(result.code, 4, result.lines.join('\n'));
    assert.match(result.lines.join('\n'), new RegExp(section));
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    const cli = spawnSync(process.execPath, [path.join(systemRoot(), 'train/brief-check.mjs'), file], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(cli.status, 4, cli.stdout + cli.stderr);
    assert.match(cli.stdout + cli.stderr, new RegExp(section));
  });
}

// protects: rejecting a populated Authority and Rules, or hiding a secret behind a missing section (integration)
test('[2340-ab4f10] both populated sections pass, and a secret still has priority over section errors', (t) => {
  const clean = '## Authority\nThe train grants this fix.\n\n## Rules\nUse the lane budget.\n';
  assert.equal(checkBrief(brief(t, clean)).code, 0);
  const token = ['gh', 'p_', 'A1'.repeat(18)].join('');
  const file = brief(t, `## Rules\nThe credential is ${token}\n`);
  const result = checkBrief(file);
  assert.equal(result.code, 1);
  assert.match(result.lines.join('\n'), /GitHub token/);
  assert.ok(!result.lines.join('\n').includes(token));
  assert.ok(!fs.readFileSync(file, 'utf8').includes(token));
});
