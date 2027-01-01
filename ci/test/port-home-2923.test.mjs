// @ts-check
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

import * as advisories from '../../lib/code-host/github/advisories.mjs';
import * as checks from '../../lib/code-host/github/ci.mjs';
import * as once from '../../lib/code-host/github/gh/once.mjs';
import { treeFiles } from '../../lib/boundary.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import * as hosts from '../../lib/code-host/hosts.mjs';
import * as status from '../ci-status.mjs';
import * as deps from '../static/deps.mjs';
import { imageLayout } from '../../cloud-reviewer/test/image-layout.mjs';

const ROOT = systemRoot();
const CONFIG = path.join(ROOT, '.dependency-cruiser.cjs');
const textOf = (/** @type {string} */ rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const importsOf = (/** @type {string} */ rel) => ts.preProcessFile(textOf(rel)).importedFiles.filter((i) => i.fileName.startsWith('.')).map((i) => path.posix.join(path.posix.dirname(rel), i.fileName));

// protects: the code host's adapter importing the folders above lib/ again, or its debt written back into the list (integration)
test("[2923-d45896] no entry names train #2542, and lib/ imports nothing above it but the rest of the list", { skip: fs.existsSync(CONFIG) ? false : 'no root config here' }, () => {
  assert.doesNotMatch(textOf('.dependency-cruiser.cjs'), /#2542/);
  /** @type {{ name: string, from: { path: string, pathNot?: string[] }, to: { path: string, pathNot?: string[] } }[]} */
  const rules = createRequire(import.meta.url)(CONFIG).forbidden.filter((/** @type {{ name: string }} */ r) => r.name === 'lib-stays-below');
  const matches = (/** @type {{ path: string, pathNot?: string[] }} */ side, /** @type {string} */ rel) => new RegExp(side.path).test(rel) && !(side.pathNot ?? []).some((not) => new RegExp(not).test(rel));
  const lib = treeFiles(ROOT).filter((f) => /^lib\/.*\.mjs$/.test(f) && !f.includes('/test/'));
  assert.ok(lib.includes('lib/code-host/github/gh/run.mjs') && lib.includes('lib/code-host/github/ci.mjs') && lib.includes('lib/code-host/github/advisories.mjs'));
  const up = lib.flatMap((from) => importsOf(from).filter((to) => !to.startsWith('lib/')).map((to) => ({ from, to })));
  assert.ok(up.length, 'the walk sees the rest of the list');
  const said = (/** @type {typeof up} */ list) => list.map(({ from, to }) => `${from} imports ${to}`);
  assert.deepEqual(said(up.filter(({ from, to }) => rules.some((r) => matches(r.from, from) && matches(r.to, to)))), []);
  assert.deepEqual(said(up.filter(({ from }) => from.startsWith('lib/code-host/') || from === 'lib/stops.mjs')), []);
});

// protects: a reviewer's image whose first import of the wrapper finds no file, or a deploy that names a folder that moved (process)
test('[2923-f4c029] the reviewer loads in the image as the Dockerfile lays it out, and every input its deploy names is there', (t) => {
  const image = imageLayout();
  t.after(image.done);
  const parts = path.join(image.opt, 'rational-trains/lib/code-host/github/gh');
  const at = (/** @type {string} */ rel) => JSON.stringify(pathToFileURL(path.join(image.opt, 'rational-trains', rel)).href);
  const load = `for (const file of [${['cloud-reviewer/lib/pr-checkout.mjs', 'cloud-reviewer/lib/direct.mjs', 'cloud-reviewer/lib/comment.mjs'].map(at).join(', ')}]) await import(file);
    const hosts = await import(${at('lib/code-host/hosts.mjs')});
    console.log(Object.keys(hosts).sort().join(' '));`;
  const said = execFileSync(process.execPath, ['--input-type=module', '-e', load], { cwd: image.dir, env: { PATH: process.env.PATH, HOME: image.dir }, encoding: 'utf8', timeout: 60_000 });
  assert.equal(said.trim(), Object.keys(hosts).sort().join(' '));
  assert.ok(fs.existsSync(path.join(parts, 'run.mjs')));
  assert.equal(fs.existsSync(path.join(image.opt, 'rational-trains/quality/gh')), false, 'the old folder is not in the image');
  const inputs = [...(/^image_paths=\((.*)\)$/m.exec(textOf('cloud-reviewer/deploy.sh'))?.[1] ?? '').matchAll(/"\$rt\/([^"]+)"/g)].map((m) => m[1]);
  assert.ok(inputs.includes('lib'), inputs.join(' '));
  assert.deepEqual(inputs.filter((rel) => !fs.existsSync(path.join(ROOT, rel))), []);
});

// protects: an importer of an old place left without a function, or with a second copy of it (unit)
test('[2923-743c32] each module a reader moved out of gives the one function of its new place', () => {
  assert.equal(status.github, checks.github);
  assert.deepEqual([deps.API, deps.nextPage, deps.urgentAdvisories], [advisories.API, advisories.nextPage, advisories.urgentAdvisories]);
});

// protects: a release's gh call that throws, or loses gh's own words, where its caller reads a status (process)
test('ghOnce gives a call as its status and output, never a throw', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-once-'));
  const was = process.env.PATH;
  t.after(() => {
    process.env.PATH = was;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(dir, 'gh'), '#!/bin/sh\n[ "$2" = list ] && { echo listed; exit 0; }\necho "release not found" >&2\nexit 4\n', { mode: 0o755 });
  process.env.PATH = `${dir}${path.delimiter}${was}`;
  assert.deepEqual(once.ghOnce(['release', 'list']), { status: 0, stdout: 'listed', stderr: '' });
  assert.deepEqual(once.ghOnce(['release', 'view', 'v0']), { status: 4, stdout: '', stderr: 'release not found\n' });
  fs.rmSync(path.join(dir, 'gh'));
  process.env.PATH = dir;
  const none = once.ghOnce(['release', 'list']);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /ENOENT/);
});
