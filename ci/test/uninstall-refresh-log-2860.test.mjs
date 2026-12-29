import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AFTER_LOG, REFRESH_LOG } from '../../lib/session-hook.mjs';
import { DISPOSABLE, KEPT } from '../../train/uninstall.mjs';

// protects: [2860-e96634] a session hook log missing from the uninstall's state-file classifications (unit)
test('[2860-e96634] the plugin refresh log is classified as kept beside the other state-folder logs', () => {
  for (const name of [REFRESH_LOG, AFTER_LOG]) {
    assert.equal(KEPT.test(name), true, `${name} must be kept on purpose`);
    assert.equal(DISPOSABLE.test(name), false, `${name} must never be removed`);
  }
});
