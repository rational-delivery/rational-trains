import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadConfig, renderTemplate } from '../../lib/config.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

/** Seconds of a lane's step spent before and after the build: the static check, the upload, the report (#2628). */
const AROUND_BUILD = 150;

// protects: a slow machine's run ended with no verdict, by its build's limit or by a lane's step ceiling before it
test('[2628-db09d1] the tests\' build may run 2400 s, and ends before a lane\'s default step ceiling', () => {
  const root = systemRoot();
  const text = renderTemplate(fs.readFileSync(path.join(root, 'ci/cloudbuild-tests.yaml'), 'utf8'), loadConfig());
  const timeout = Number(/^timeout: (\d+)s$/m.exec(text)?.[1]);
  assert.equal(timeout, 2400);
  const blank = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2628-'));
  const ceiling = Number(loadSettings({ env: {}, root: null, repoRoot: blank, localDir: blank }).get('stepCeilingMinutes'));
  fs.rmSync(blank, { recursive: true });
  assert.ok(timeout + AROUND_BUILD < ceiling * 60, `${timeout} s and ${AROUND_BUILD} s around it, under ${ceiling} min`);
});
