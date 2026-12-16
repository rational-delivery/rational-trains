import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { localAnalysers } from '../../train/deployment.mjs';
import { DOCKERFILE, installCommand, readImagePins } from '../../lib/image-tools.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

const ARGS = Object.fromEntries([...fs.readFileSync(DOCKERFILE, 'utf8').matchAll(/^ARG (\w+)=(\S+)$/gm)].map((m) => [m[1], m[2]]));

/** A PATH holding stub executables named `bins`, and a rules folder. @param {string[]} bins */
function machine(bins) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-tools-747-'));
  const bin = path.join(dir, 'bin');
  const rules = path.join(dir, 'rules');
  fs.mkdirSync(bin);
  fs.mkdirSync(rules);
  for (const b of bins) fs.writeFileSync(path.join(bin, b), '#!/bin/sh\n', { mode: 0o755 });
  return { PATH: bin, RT_SEMGREP_RULES: rules };
}

const io = (/** @type {Record<string, string>} */ env, answers = true) => /** @type {any} */ ({ env, arch: 'x64', run: () => (answers ? 'Server: ok\n' : null) });

// protects: a pin said to a person that the image does not run (#747)
test('#747 every pin a command names is a Dockerfile ARG', () => {
  const pins = readImagePins();
  for (const [name, value] of Object.entries(pins)) if (!['SEMGREP_RULES_FOLDERS', 'UNCLEBOB_PACKAGES'].includes(name)) assert.equal(value, ARGS[name], name);
  const said = ['semgrep', '/opt/semgrep-rules', 'gitleaks', 'osv-scanner', 'crapper'].map((m) => installCommand(m, { pins, platform: 'linux', arch: 'x64' })).join('\n');
  for (const name of ['SEMGREP_VERSION', 'SEMGREP_RULES_COMMIT', 'CRAPPER_COMMIT', 'MUTATOR_COMMIT', 'OSV_SCANNER_VERSION', 'OSV_SCANNER_SHA256_AMD64', 'GITLEAKS_VERSION', 'GITLEAKS_SHA256_AMD64']) assert.ok(said.includes(ARGS[name]), name);
  const arm = ['gitleaks', 'osv-scanner'].map((m) => installCommand(m, { pins, platform: 'linux', arch: 'arm64' })).join('\n');
  for (const name of ['OSV_SCANNER_SHA256_ARM64', 'GITLEAKS_SHA256_ARM64']) assert.ok(arm.includes(ARGS[name]), `#2231: ${name}`);
  assert.doesNotMatch(['gitleaks', 'osv-scanner'].map((m) => installCommand(m, { pins, platform: 'darwin', arch: 'arm64' })).join('\n'), /sha256sum/, 'a platform the image pins nothing for is downloaded unchecked, as before');
  assert.match(said, /^sudo mkdir -p \/opt\/semgrep-rules /m);
});

// protects: [1814-722a37] a hand-installed crapper and mutator on other tree-sitter versions than the image's
test('#773 the hand-install for crapper and mutator carries every package the image pins in their venv', () => {
  const image = fs.readFileSync(DOCKERFILE, 'utf8');
  const block = image.slice(image.indexOf('/opt/unclebob/bin/pip install'), image.indexOf('/opt/unclebob/bin/python'));
  const pinned = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1].replace(/\$\{(\w+)\}/g, (_, name) => ARGS[name]));
  assert.ok(pinned.some((p) => p.startsWith('tree-sitter==')), block);
  const said = installCommand('mutator', { pins: readImagePins(), platform: 'linux', arch: 'x64' });
  assert.ok(said.includes(`pip install ${pinned.map((p) => `"${p}"`).join(' ')} && `), said);
});

// protects: a missing analyser said with its command, a present one counted, nothing installed (#747)
test('#747 local: ✅ with every tool on the PATH, ⚠️ with one command per missing tool', async () => {
  const all = await localAnalysers(io(machine(['semgrep', 'gitleaks', 'osv-scanner', 'crapper', 'mutator'])), 'linux', 'local');
  assert.deepEqual([all.ok, all.warn], [true, undefined]);
  assert.equal(all.note, 'semgrep, gitleaks, osv, crapper, mutator on this machine');

  const env = machine(['semgrep', 'gitleaks']);
  const some = await localAnalysers(io(env), 'linux', 'local');
  assert.equal(some.warn, true);
  assert.equal(some.note, `missing osv-scanner, crapper, mutator: \`node ${systemPrefix()}train/analysers.mjs\` prints the 2 commands that install them; present: semgrep, gitleaks`, '#1105: one line, never the commands');
  assert.equal(some.commands?.filter((c) => c.includes('python3 -m venv')).length, 1, 'crapper and mutator share one command');
  assert.ok(some.commands?.some((c) => c.includes(`releases/download/v${ARGS.OSV_SCANNER_VERSION}/osv-scanner_linux_amd64`)));
  assert.ok(!some.note.includes('RT_TEST_EXECUTOR'), 'no engine, no image to offer');
  assert.deepEqual(fs.readdirSync(env.PATH).sort(), ['gitleaks', 'semgrep']);
});

// protects: the image route offered only where an engine can run it (#746, #747)
test('#747 a container engine: local names RT_TEST_EXECUTOR=image, image reads ✅ in the runner image', async () => {
  const env = machine(['podman']);
  const host = await localAnalysers(io(env), 'linux', 'local');
  assert.match(host.note, /; or RT_TEST_EXECUTOR=image runs the step in the runner image, which has them all \(podman\)/);
  const image = await localAnalysers(io(env), 'linux', 'image');
  assert.deepEqual([image.ok, image.warn, image.note], [true, undefined, 'in the runner image (RT_TEST_EXECUTOR=image, podman)']);
  const stopped = await localAnalysers(io(env, false), 'linux', 'image');
  assert.deepEqual([stopped.ok, stopped.commands], [false, undefined], 'an engine that does not answer stops every image run (#2168): no host tool helps it');
  assert.match(stopped.note, /^RT_TEST_EXECUTOR=image, and no docker or podman answers here: every run on this machine stops, exit 64, until one answers; RT_TEST_EXECUTOR=image,local /);
  const noEngine = await localAnalysers(io(machine([])), 'darwin', 'image,local');
  assert.match(noEngine.note, /\(RT_TEST_EXECUTOR=image,local, and no docker or podman answers here\): /, 'image,local falls back to the host tools');
  const darwin = noEngine.commands?.join('\n') ?? '';
  assert.ok(darwin.includes(`gitleaks_${ARGS.GITLEAKS_VERSION}_darwin_x64.tar.gz`) && !darwin.includes('sha256sum'), darwin);
});
