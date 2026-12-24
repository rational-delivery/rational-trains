import '../../lib/test-names.mjs';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadSettings, REGISTRY, useRegistry } from '../../lib/settings.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { readMergedSettings } from '../../train/queue-bring-in.mjs';
import { stopStep } from '../../train/queue-stop.mjs';

afterEach(() => useRegistry(REGISTRY));

/** A merged tree whose registry has `queueNew` in the place of `releaseFetch`, and whose defaults set `lines`. */
function mergedTree(t, lines) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'merged-tree-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.join(systemRoot(), 'lib'), path.join(root, 'lib'), { recursive: true });
  const file = path.join(root, 'lib/settings.mjs');
  const text = fs.readFileSync(file, 'utf8');
  const renamed = text.replace("key: 'releaseFetch', variable: 'RT_RELEASE_FETCH'", "key: 'queueNew', variable: 'RT_QUEUE_NEW'");
  assert.notEqual(renamed, text);
  fs.writeFileSync(file, renamed);
  const systemFile = path.join(root, 'settings.defaults.conf');
  fs.writeFileSync(systemFile, `${lines.join('\n')}\n`);
  const read = (key) => loadSettings({ env: {}, root: null, localDir: null, repoRoot: root, systemFile }).get(key);
  return { root, read };
}

const merge = (root, moved = 'lib/settings.mjs\n') => readMergedSettings({ sh: () => moved, from: 'HEAD~1', root, repoRoot: root });

// protects: a loader made after the merge refusing a name the merged tree reads, or a key only the car's older code asks for (integration)
test('after the merge the settings are read by the merged registry, beside the keys only the older code has', async (t) => {
  const { root, read } = mergedTree(t, ['RT_QUEUE_NEW=on']);
  assert.throws(() => read('codeHostTransport'), /RT_QUEUE_NEW, which no tool reads/);
  assert.equal(await merge(root), true);
  assert.deepEqual([read('queueNew'), read('releaseFetch')], ['on', null]);
});

// protects: a name the merged tree itself dropped passing on the older registry's word, and a refusal that changes the registry (integration)
test('a name the merged tree does not know is refused by its own code, and this process reads as before', async (t) => {
  const { root, read } = mergedTree(t, ['RT_RELEASE_FETCH=on']);
  await assert.rejects(merge(root), /RT_RELEASE_FETCH, which no tool reads/);
  assert.equal(read('releaseFetch'), 'on');
  assert.equal(stopStep("read the merged tree's settings"), 'bring_in');
});

// protects: a queue given its product's root, an installed release's always, stopping at the merge on the copy's place (integration)
test('with RT_PRODUCT_ROOT given the merged registry is read too, and the root is given still', async (t) => {
  const { root, read } = mergedTree(t, ['RT_QUEUE_NEW=on']);
  const [before, given] = [process.env.RT_PRODUCT_ROOT, productRoot()];
  t.after(() => (before === undefined ? delete process.env.RT_PRODUCT_ROOT : (process.env.RT_PRODUCT_ROOT = before)));
  process.env.RT_PRODUCT_ROOT = given;
  assert.equal(await merge(root), true);
  assert.deepEqual([read('queueNew'), process.env.RT_PRODUCT_ROOT], ['on', given]);
});

// protects: a queue whose merge moved no setting loading another tree's code (unit)
test('a merge that moved no settings file reads nothing', async () => {
  assert.equal(await merge('/nowhere', ''), false);
});
