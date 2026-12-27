import './fixtures/as-product.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { dirOf } from '../coverage.mjs';
import { SYSTEM_FOLDER, productRoot, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const checkoutFile = (rel) => (rel.startsWith(`${SYSTEM_FOLDER}/`) ? path.join(systemRoot(), rel.slice(SYSTEM_FOLDER.length + 1)) : path.join(root, rel));

// Built at run time: written out whole, each is what the scan refuses, this file included.
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.${'s'.repeat(24)}`;
const GH_TOKEN = ['gh', 'p_'].join('') + 'Q'.repeat(36);

function box() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-1258-'));
  for (const file of ['rational-trains/ci/lib.sh', 'rational-trains/cloud-reviewer/lib/scrub.mjs', 'rational-trains/lib/gcloud.mjs', 'rational-trains/lib/release.mjs', 'rational-trains/lib/settings.mjs', 'rational-trains/lib/env-names.mjs', 'rational-trains/lib/pin.mjs', 'rational-trains/lib/system-root.mjs']) {
    fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    fs.copyFileSync(checkoutFile(file), path.join(dir, file));
  }
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  const write = (file, text) => fs.writeFileSync(path.join(dir, file), text);
  write('README.md', `public anon key: ${jwt({ role: 'anon' })}\n`);
  git('add', '-A');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-1258-tmp-'));
  const pack = () => spawnSync('bash', ['-c', '. rational-trains/ci/lib.sh; pack_source "$1"', '_', tmp], { cwd: dir, encoding: 'utf8' });
  const uploaded = () => (fs.existsSync(path.join(tmp, 'upload')) ? fs.readFileSync(path.join(tmp, 'upload'), 'utf8').split('\0').filter(Boolean).sort() : null);
  return { dir, tmp, git, write, pack, uploaded, done: () => [dir, tmp].forEach((d) => fs.rmSync(d, { recursive: true, force: true })) };
}

test('#1258: the upload scan reads the scrub\'s list, and stops when it cannot', () => {
  const b = box();
  try {
    const clean = b.pack();
    assert.equal(clean.status, 0, clean.stderr);
    assert.ok(b.uploaded().includes('README.md'), 'the public anon key passes');
    b.write('notes.txt', `the token ${GH_TOKEN}\n`);
    const token = b.pack();
    assert.equal(token.status, 3);
    assert.match(token.stderr, /refusing to upload: these files look like they hold a secret:\n {2}notes\.txt\n/);
    fs.rmSync(path.join(b.dir, 'notes.txt'));
    b.write('dump.log', `key=${jwt({ role: 'service_role' })}\n`);
    b.git('add', 'dump.log');
    const key = b.pack();
    assert.equal(key.status, 3);
    assert.match(key.stderr, /dump\.log/);
    b.git('rm', '-q', '--cached', 'dump.log');
    fs.rmSync(path.join(b.dir, 'dump.log'));
    b.write('setup.txt', `${['SUPABASE_SERVICE', '_ROLE_KEY'].join('')}=abc\n`);
    assert.equal(b.pack().status, 3);
    fs.rmSync(path.join(b.dir, 'setup.txt'));
    fs.rmSync(path.join(b.tmp, 'upload'), { force: true });
    fs.rmSync(path.join(b.dir, 'rational-trains/cloud-reviewer/lib/scrub.mjs'));
    const broken = b.pack();
    assert.notEqual(broken.status, 0);
    assert.equal(fs.existsSync(path.join(b.tmp, 'upload')), false, 'nothing listed for upload');
  } finally {
    b.done();
  }
});

test('#1258: coverage includes code, the Pages Functions with it', () => {
  const script = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8');
  const flags = (name) => [...script.matchAll(new RegExp(`'--coverage\\.${name}=([^']+)'`, 'g'))].map((m) => m[1]);
  const include = flags('include');
  const exclude = flags('exclude');
  assert.ok(include.length >= 2, 'the include patterns are read');
  const measured = (file) => include.some((g) => path.matchesGlob(file, g)) && !exclude.some((g) => path.matchesGlob(file, g));
  for (const file of ['src/utils/currency.js', 'src/components/PwaUpdatePrompt/index.jsx', 'src/types/database.ts', 'functions/_lib/docPath.js', 'functions/api/docs/[[path]].js']) assert.ok(measured(file), `${file} is measured`);
  for (const file of ['src/images/logo.jpg', 'src/images/x.svg', 'src/components/Footer/package.json', 'src/content/release-notes.md', 'src/test/utils/docPath.test.js', 'src/utils/changelog.generated.json', 'src/types/tinycolor2.d.ts']) assert.ok(!measured(file), `${file} is not`);
  assert.equal(dirOf('/app/apps/web/functions/_lib/requireAdmin.js'), 'functions');
});
