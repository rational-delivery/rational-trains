import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PUBLIC_SOURCE } from '../../lib/system-root.mjs';
import { catalog } from '../../train/setup/plugin-settings.mjs';
import { sourceReleaseItems } from '../../train/source-release.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-release-2344-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const CAT = catalog();

/** An account folder whose marketplace is registered at `ref` of the public source. @param {string} name @param {string} ref */
function account(name, ref) {
  const at = path.join(dir, name);
  fs.mkdirSync(path.join(at, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(at, 'plugins', 'known_marketplaces.json'), JSON.stringify({ [CAT.marketplace]: { source: { source: 'github', repo: PUBLIC_SOURCE, ref } } }));
  return at;
}

const gh = (/** @type {string[]} */ args) => {
  if (args.some((a) => a === `repos/${PUBLIC_SOURCE}/git/matching-refs/tags/v`)) return 'refs/tags/v0.8.1\n';
  throw new Error(`unexpected gh ${args.join(' ')}`);
};
const marketplaceItem = (/** @type {string[]} */ accounts) => sourceReleaseItems({ root: null, gh }, 'owner/repo#2344', () => accounts)[1];

// protects: a missing marketplace release turned red, which a trial or an activation would read as its own newly red item
test('[2344-6b73f1] a marketplace at a release its repository lacks is a warning that names it, never a red item', async () => {
  const v = await marketplaceItem([account('missing', 'v0.8.3')]).check();
  assert.equal(v.ok, true);
  assert.equal(v.warn, true);
  assert.match(String(v.note), new RegExp(`${PUBLIC_SOURCE} holds no v0\\.8\\.3`));
});

// protects: the check reading another checkout's accounts than the ones its --root's settings name
test('[2344-6b73f1] the marketplace item reads the accounts the check hands it, and those alone', async () => {
  const held = account('held', 'v0.8.1');
  const v = await marketplaceItem([held]).check();
  assert.deepEqual([v.ok, v.warn], [true, undefined]);
  assert.equal(v.note, `${held}: ${PUBLIC_SOURCE} holds v0.8.1`);
});
