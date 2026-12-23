// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { renderSystem } from '../runner-tag.mjs';
import { renderJob } from '../../lib/test-executor/kubernetes-job.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const read = (file) => fs.readFileSync(path.join(systemRoot(), file), 'utf8');
const INSTALL = 'RUN npm ci && npx playwright install --with-deps chromium';
const instructions = (text) => text.replace(/\\\r?\n\s*/g, ' ').split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
const rendered = () => instructions(renderSystem(read('ci/test-runner.Dockerfile'), null, INSTALL));
// Accept either the absolute folder or its ENV reference in shell commands.
const expanded = (line) => line.replace(/["']/g, '').replace(/\$\{PLAYWRIGHT_BROWSERS_PATH\}|\$PLAYWRIGHT_BROWSERS_PATH\b/g, '/opt/ms-playwright');

// protects: [2534-0b833c] browsers installed under root's home, invisible when a run uses another home or uid
test('[2534-0b833c] the rendered runner sets a shared browser path and creates it before the product installs Chromium', () => {
  const lines = rendered();
  const install = lines.indexOf(INSTALL);
  assert.ok(install >= 0, 'the real template renders the product install command');
  const before = lines.slice(0, install);
  assert.ok(before.some((line) => /^ENV\s+PLAYWRIGHT_BROWSERS_PATH=\/opt\/ms-playwright(?:\s|$)/.test(expanded(line))), 'PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright must be an image ENV before the product install RUN');
  assert.ok(before.some((line) => /^RUN\s/.test(line) && /\bmkdir\s+-p\s+\/opt\/ms-playwright(?:\s|$)/.test(expanded(line))), 'the shared browser folder must exist before the product install RUN');
});

// protects: [2534-0b833c] a chmod before the install leaves the newly installed browsers readable only by root
test('[2534-0b833c] the rendered runner makes installed browsers readable and directories traversable by every uid after the product install', () => {
  const lines = rendered();
  const install = lines.indexOf(INSTALL);
  assert.ok(install >= 0, 'the real template renders the product install command');
  assert.ok(lines.slice(install + 1).some((line) => /^RUN\s/.test(line) && /\bchmod\s+-R\s+a\+rX\s+\/opt\/ms-playwright(?:\s|$)/.test(expanded(line))), 'a RUN after the product install must chmod -R a+rX the shared browser folder');
});

const routes = {
  'cloud-build': ['lib/test-executor/cloud-build.mjs', 'ci/cloudbuild-tests.yaml', 'ci/run-tests.sh'],
  image: ['lib/test-executor/image.mjs', 'lib/test-executor/local.mjs', 'ci/local-run.sh', 'ci/run-tests.sh'],
  kubernetes: ['lib/test-executor/kubernetes.mjs', 'lib/test-executor/kubernetes-job.mjs', 'lib/test-executor/bundle.mjs', 'ci/run-tests.sh'],
};

for (const [executor, files] of Object.entries(routes)) {
  // protects: [2534-f9cffc] an executor replacing or clearing the image's browser path when it changes the run's home
  test(`[2534-f9cffc] ${executor} leaves PLAYWRIGHT_BROWSERS_PATH to the runner image`, () => {
    for (const file of files) {
      const code = read(file).split(/\r?\n/).filter((line) => !/^\s*(?:#|\/\/)/.test(line)).join('\n');
      assert.doesNotMatch(code, /PLAYWRIGHT_BROWSERS_PATH|(?:\/root|\/builder\/home|\$\{?HOME\}?)\/\.cache\/ms-playwright/, `${file} must inherit the image's browser path, including when HOME changes`);
    }

    if (executor === 'kubernetes') {
      const job = renderJob({
        run: 'car-2534-browsers', image: `registry.example.test/runner@sha256:${'ab'.repeat(32)}`, source: '/source.tgz',
        env: { RUN_TEST_COMMAND: 'test', PLAYWRIGHT_BROWSERS_PATH: '/root/.cache/ms-playwright' }, resources: { machine: null }, parts: 1,
      }, {
        context: 'lab', namespace: 'rt-tests', registry: null, pullSecret: null,
        staged: { env: { RUN_TEST_ENV: JSON.stringify({ file: '.env', names: [], secret: null }), RUN_REPORT_PUT: 'https://reports.example.test/report.tgz', RUN_REPORTS_AT: 'folder:/reports' }, reports: [] },
      });
      const container = job.spec.template.spec.containers[0];
      assert.ok(container.env.some(({ name }) => name === 'RUN_TEST_COMMAND'), 'the run environment was rendered');
      assert.ok(!container.env.some(({ name }) => name === 'PLAYWRIGHT_BROWSERS_PATH'), 'a launcher browser path must not override the image ENV');
    }
  });
}
