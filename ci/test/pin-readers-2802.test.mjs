// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { copyEdits, SIDE_LABELS } from '../../lib/boundary.mjs';
import { PIN_FILE } from '../../lib/pin.mjs';
import { pointerText } from '../../lib/skill-pointers.mjs';
import { COPY_FILE, releasesDir, systemRoot } from '../../lib/system-root.mjs';
import { EXIT, sidesReport } from '../../train/touches.mjs';
import { cumulativeChanges, hopOf } from '../../train/update-changes.mjs';
import { installRelease, pinned, putAll } from './fixtures/laid-release.mjs';

const HEAD = '| # | car | depends on | touches | developer effort | status |\n|---|---|---|---|---|---|';
const plan = (touch) => `${HEAD}\n| 1 | #901: fix gate | — | \`${touch}\` | high (issue) | ⏳ |`;
const GATE = 'rational-trains/train/gate.sh';

// protects: a short touch into an ignored release passing the hold and producing no committable fix (unit)
for (const touch of ['gate.sh', 'train/gate.sh', GATE]) {
  test(`[2802-b1eb36] ${touch} matching only the laid folder holds the car`, () => {
    const files = [PIN_FILE, GATE, 'rational-trains/ci/gate.sh', 'apps/web/main.mjs'];
    assert.deepEqual(copyEdits([touch], files), [touch]);
    const got = sidesReport({ plan: plan(touch), files, labelsOf: () => [SIDE_LABELS.product] });
    assert.equal(got.code, EXIT.held, got.lines.join('\n'));
    assert.match(got.lines.join('\n'), /laid folder/);
  });
}

test('[2802-b1eb36] a short touch also matching a product file does not hold as a laid-folder edit', () => {
  for (const [touch, own] of [['gate.sh', 'apps/web/gate.sh'], ['train/gate.sh', 'tools/train/gate.sh']]) {
    const files = [PIN_FILE, GATE, own];
    assert.deepEqual(copyEdits([touch], files), []);
    const got = sidesReport({ plan: plan(touch), files, labelsOf: () => [SIDE_LABELS.product] });
    assert.equal(got.code, EXIT.clear, got.lines.join('\n'));
  }
});

function scratch(t) {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-readers-2802-')));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  return top;
}

const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const SKILL = '---\nname: factory\ndescription: Inspect this product.\n---\n\nThe installed release owns this skill.\n';
const head = { name: 'factory', description: 'Inspect this product.' };

// protects: a machine-wide pointer reading a pinned product's absent git skill instead of the installed release (integration)
test('[2802-da2bdd] a pointer follows origin/main pin to the readable installed release, despite a stale working tree', (t) => {
  const top = scratch(t);
  const home = path.join(top, 'home');
  const root = path.join(top, 'product');
  const pin = installRelease(home, '0.9.1', { 'skills/factory/SKILL.md': SKILL });
  putAll(root, pinned(pin));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'the pin on main');
  git(root, 'remote', 'add', 'origin', root);
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  fs.rmSync(path.join(root, PIN_FILE));
  putAll(root, { [COPY_FILE]: 'a stale copy\n', 'rational-trains/skills/factory/SKILL.md': 'stale local skill\n' });
  const deployment = { repo: 'example-owner/product', checkout: root, prefix: 'rational-trains/', system: path.join(root, 'rational-trains') };
  const module = pathToFileURL(path.join(systemRoot(), 'lib/skill-pointers.mjs')).href;
  const file = path.join(top, 'pointer.md');
  const out = fs.openSync(file, 'w');
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e', `import { pointerText } from ${JSON.stringify(module)}; process.stdout.write(pointerText(${JSON.stringify(head)}, [${JSON.stringify(deployment)}], 600));`], { env: { ...process.env, HOME: home }, stdio: ['ignore', out, 'pipe'] });
  } finally {
    fs.closeSync(out);
  }
  const text = fs.readFileSync(file, 'utf8');
  const line = text.split('\n').find((l) => l.includes(`- ${deployment.repo}:`));
  assert.ok(line, text);
  const command = /`([^`]+)`/.exec(line)?.[1];
  assert.ok(command, line);
  const read = spawnSync('sh', ['-c', command], { env: { ...process.env, HOME: home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
  assert.equal(read.status, 0, `${command}\n${read.stderr}`);
  assert.equal(read.stdout, SKILL);
  assert.ok(command.includes(path.join(releasesDir(home), pin.release, 'rational-trains/skills/factory/SKILL.md')), command);
});

test('[2802-da2bdd] pointers for a committed copy and the system tree keep git show', (t) => {
  const top = scratch(t);
  for (const prefix of ['', 'rational-trains/']) {
    const root = path.join(top, prefix ? 'copy' : 'system');
    putAll(root, { [`${prefix}skills/factory/SKILL.md`]: SKILL, ...(prefix ? { [COPY_FILE]: 'source example-owner/system\n' } : {}) });
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'the committed skill');
    git(root, 'remote', 'add', 'origin', root);
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const text = pointerText(head, [{ repo: 'example-owner/product', checkout: root, prefix, system: path.join(root, prefix) }], 600);
    assert.ok(text.includes(`origin/main:${prefix}skills/factory/SKILL.md`), text);
    assert.match(text, / show /);
  }
});

// protects: a pinned product told to use update.mjs, which refuses its pin (unit)
test('[2802-01daeb] the pinned update step moves the pin with rt upgrade while a copy retains update.mjs', () => {
  const from = '0.9.1';
  const to = '0.9.2';
  const changes = cumulativeChanges('# Changelog\n\n## 0.9.2 — 2026-12-27\n\n- **A fix** (#1).\n', from, to);
  const stand = { from, to, source: 'example-owner/system', latest: to, current: false, down: false, releases: [from, to], changes, copy: { state: 'copy', version: from, source: 'example-owner/system', commit: null } };
  const ctx = { system: 'rational-trains/', cloud: false };
  const copy = hopOf(stand, ctx).you.find((s) => s.id === 'update');
  assert.equal(copy?.command, `node rational-trains/train/update.mjs --to v${to}`);
  const pin = hopOf({ ...stand, copy: { ...stand.copy, pinned: true } }, ctx).you.find((s) => s.id === 'update');
  assert.ok(pin, 'there is a step for moving the pin');
  assert.match(pin.text, /pin/i);
  assert.ok(pin.command?.includes(`rt upgrade --to v${to}`), JSON.stringify(pin));
  assert.doesNotMatch(pin.command, /update\.mjs/);
});
