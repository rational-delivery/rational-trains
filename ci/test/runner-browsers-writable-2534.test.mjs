// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { renderSystem } from '../runner-tag.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

// protects: [2534-0b833c] a test run that is not root and installs a browser itself refused with EACCES, in the folder or in one root made there
test('[2534-0b833c] the rendered runner makes the browsers folder and all in it writable by every uid after the product install', () => {
  const install = 'RUN npm ci';
  const lines = renderSystem(fs.readFileSync(path.join(systemRoot(), 'ci/test-runner.Dockerfile'), 'utf8'), null, install).split('\n');
  const at = lines.indexOf(install);
  assert.ok(at >= 0, 'the template renders the product install');
  assert.ok(lines.slice(at + 1).some((l) => /^RUN\s.*\bchmod -R a\+w \/opt\/ms-playwright(?:\s|$)/.test(l)));
});
