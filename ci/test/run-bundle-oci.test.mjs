// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { asked, boot, bundled, cleanUp, imageRoot, SIGNER, tmp } from './fixtures/bundle-run.mjs';
import { ORAS, runnerPinProblems } from '../image-pins.mjs';
import { ociOf, orasInstall, registryAccess, stageBundle } from '../../lib/test-executor/bundle.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const installed = spawnSync('oras', ['version']).status === 0;
const sha = (bytes) => `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`;
const basic = (user) => `Basic ${Buffer.from(`${user}:${crypto.randomBytes(8).toString('hex')}`).toString('base64')}`;
const [WRITER, READER] = [basic('rt-pusher'), basic('rt-reader')];
const MAY = { [WRITER]: ['GET', 'HEAD', 'POST', 'PUT'], [READER]: ['GET', 'HEAD'] };

const blobs = new Map();
const manifests = new Map();
const seen = [];
function put({ kind, repo, ref, url }, stored) {
  const digest = kind === 'blobs' ? url.searchParams.get('digest') : sha(stored.body);
  if (digest !== sha(stored.body)) return [400, {}];
  if (kind === 'blobs') blobs.set(digest, stored);
  else manifests.set(digest, stored).set(`${repo}:${ref}`, stored);
  return [201, { location: `/v2/${repo}/${kind}/${digest}`, 'docker-content-digest': digest }];
}
function answer(req, res, body) {
  const url = new URL(req.url ?? '/', 'http://registry');
  seen.push(`${req.method} ${url.pathname}`);
  if (!MAY[req.headers.authorization ?? '']?.includes(req.method ?? '')) return res.writeHead(req.headers.authorization ? 403 : 401, { 'www-authenticate': 'Basic realm="rt-fixture"' }).end();
  const [, repo, kind, ref = ''] = /^\/v2\/(.+)\/(blobs|manifests)\/(uploads\/[^/]*|[^/]+)$/.exec(url.pathname) ?? [];
  if (req.method === 'POST') return res.writeHead(202, { location: `/v2/${repo}/blobs/uploads/${crypto.randomUUID()}`, 'content-length': 0 }).end();
  if (req.method === 'PUT') return res.writeHead(...put({ kind, repo, ref, url }, { body, type: kind === 'blobs' ? 'application/octet-stream' : req.headers['content-type'] })).end();
  const found = (kind === 'blobs' ? blobs : manifests).get(kind === 'blobs' || ref.startsWith('sha256:') ? ref : `${repo}:${ref}`);
  if (!found) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': found.type, 'content-length': found.body.length, 'docker-content-digest': sha(found.body) });
  res.end(req.method === 'HEAD' ? undefined : found.body);
}
const registry = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => answer(req, res, Buffer.concat(chunks)));
});
await new Promise((resolve) => registry.listen(0, () => resolve(undefined)));
const host = `localhost:${/** @type {import('node:net').AddressInfo} */ (registry.address()).port}`;
const REPOSITORY = `${host}/team/rt-source`;
after(() => (registry.close(), cleanUp()));

const login = (auth) => {
  const dir = tmp('rt-2227-login-');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ auths: auth ? { [host]: { auth: auth.slice('Basic '.length) } } : {} }));
  return dir;
};
const withPath = (PATH, fn) => {
  const was = process.env.PATH;
  process.env.PATH = PATH;
  return fn().finally(() => (process.env.PATH = was));
};

// protects: [2227-3c5c2d] a run that reaches its source by anything but its artifact's digest, needs the launcher's checkout, or pulls with no login of its own; a registry read without one
test('[2227-3c5c2d] a run pulls its source by digest from a private registry, with no launcher filesystem and its own read-only login, and puts its report by its presigned URL', { skip: !installed && 'oras is not installed here (the runner image has it)', timeout: 180_000 }, async () => {
  const { tgz, environment } = bundled();
  process.env.DOCKER_CONFIG = login(WRITER);
  const before = asked.length;
  const staged = await stageBundle({ source: tgz, run: 'run-2227', signer: SIGNER, environment, reports: `folder:${tmp('rt-2227-reports-')}`, oci: { repository: REPOSITORY, secret: 'rt-bundle-read' } });
  delete process.env.DOCKER_CONFIG;
  const digest = staged.env.RUN_SOURCE_OCI?.split('@')[1] ?? '';
  assert.equal(staged.env.RUN_SOURCE_OCI, `${REPOSITORY}@${digest}`);
  assert.equal(JSON.parse(manifests.get(digest).body).artifactType, 'application/vnd.rational-trains.source.v1');
  assert.equal(staged.env.RUN_SOURCE_GET, undefined, 'no presigned URL for the source');
  assert.deepEqual(staged.access, registryAccess('rt-bundle-read'));
  assert.equal(staged.env.RUN_SOURCE_REGISTRY_CONFIG, `${staged.access.volumeMounts[0].mountPath}/config.json`);

  const run = (config) => boot({ ...staged.env, RUN_IMAGE_APP: imageRoot(), APP_ENV: 'EXAMPLE_KEY=example-value\n', RUN_SOURCE_REGISTRY_CONFIG: config }, 'run-2227');
  const unmounted = await run(path.join(tmp('rt-2227-none-'), 'config.json'));
  assert.equal(unmounted.status, 64, unmounted.out);
  assert.match(unmounted.out, /!! no registry login at .*: mount RT_TEST_BUNDLE_PULL_SECRET there \(#2227\)\. No test ran/);
  const anonymous = await run(path.join(login(null), 'config.json'));
  assert.equal(anonymous.status, 64, anonymous.out);
  assert.match(anonymous.out, /!! the source bundle could not be pulled from .*: no test ran/);
  const pulled = seen.length;
  const worker = await run(path.join(login(READER), 'config.json'));
  assert.equal(worker.status, 0, worker.out);
  assert.match(worker.out, /^suite EXAMPLE_KEY: example-value$/m);
  assert.ok(seen.slice(pulled).some((s) => s.endsWith(`/manifests/${digest}`)), seen.slice(pulled).join('\n'));
  assert.ok(!seen.slice(pulled).some((s) => /\/manifests\/rt-/.test(s) || /^(PUT|POST)/.test(s)), 'by digest, never by tag, and nothing written');
  assert.deepEqual(asked.slice(before), ['PUT run-2227/report-1.tgz'], 'the store sees the report alone');
});

// protects: [2227-ce6e22] a launcher with no oras pushing nothing and saying nothing of how to get it
test('[2227-ce6e22] a launcher without oras is refused with the pinned install line, nothing pushed', async () => {
  const { tgz, environment } = bundled();
  const [before, touched] = [asked.length, seen.length];
  await withPath(tmp('rt-2227-path-'), () =>
    assert.rejects(stageBundle({ source: tgz, run: 'run-2227-none', signer: SIGNER, environment, reports: 'folder:/nowhere', oci: { repository: REPOSITORY, secret: 'rt-bundle-read' } }), (e) => {
      assert.ok(e.message.startsWith(`RT_TEST_BUNDLE_REPOSITORY sends the source bundle with oras, and this launcher has none: install oras ${ORAS.version}`), e.message);
      assert.ok(e.message.includes(orasInstall()), e.message);
      return true;
    }),
  );
  assert.deepEqual([asked.length, seen.length], [before, touched]);
  assert.equal(orasInstall('linux', 'x64'), `curl -fsSLO https://github.com/oras-project/oras/releases/download/v${ORAS.version}/oras_${ORAS.version}_linux_amd64.tar.gz && echo '${ORAS.sha256['linux/amd64']}  oras_${ORAS.version}_linux_amd64.tar.gz' | sha256sum -c - && tar -xzf oras_${ORAS.version}_linux_amd64.tar.gz -C /usr/local/bin oras`);
  assert.match(orasInstall('darwin', 'arm64'), new RegExp(`darwin_arm64\\.tar\\.gz' \\| shasum -a 256 -c - `));
});

// protects: an image whose oras drifted from the pin, a Dockerfile and ORAS disagreeing, or a repository set with no login for the run
test('#2227 the pin holds in the image and the Dockerfile, and a repository needs its pull secret', async () => {
  const fake = tmp('rt-2227-oras-');
  fs.writeFileSync(path.join(fake, 'oras'), '#!/bin/sh\necho "Version:        1.3.9+Homebrew"\n', { mode: 0o755 });
  const drifted = await boot({ RUN_SOURCE_OCI: `${REPOSITORY}@sha256:${'0'.repeat(64)}`, RUN_SOURCE_REGISTRY_CONFIG: path.join(login(READER), 'config.json'), RUN_REPORT_PUT: 'http://127.0.0.1:9/r', PATH: `${fake}:${process.env.PATH}` }, 'run-2227-drift');
  assert.equal(drifted.status, 64, drifted.out);
  assert.match(drifted.out, new RegExp(`!! the run pulls its source with oras ${ORAS.version.replaceAll('.', '\\.')}, and this image has 1\\.3\\.9: rebuild the runner image`));
  const nothing = await boot({ RUN_REPORT_PUT: 'http://127.0.0.1:9/r' }, 'run-2227-nothing');
  assert.equal(nothing.status, 64, nothing.out);
  assert.match(nothing.out, /!! the run names no source, RUN_SOURCE_GET or RUN_SOURCE_OCI: no test ran/);

  const dockerfile = fs.readFileSync(path.join(systemRoot(), 'ci/test-runner.Dockerfile'), 'utf8');
  assert.deepEqual(runnerPinProblems(dockerfile), []);
  assert.deepEqual(runnerPinProblems(dockerfile.replace(/^ARG ORAS_SHA256_AMD64=\S+$/m, 'ARG ORAS_SHA256_AMD64=abc')), [`ci/test-runner.Dockerfile: ARG ORAS_SHA256_AMD64 is abc, and image-pins.mjs's ORAS pins ${ORAS.sha256['linux/amd64']}`]);

  const settings = (values) => ({ get: (key) => values[key] ?? null });
  assert.equal(ociOf(settings({})), null);
  assert.equal(ociOf(settings({ testBundleRepository: 'none' })), null);
  assert.throws(() => ociOf(settings({ testBundleRepository: REPOSITORY })), /RT_TEST_BUNDLE_PULL_SECRET is not: the run pulls its source with a read-only registry login mounted into its container/);
  assert.deepEqual(ociOf(settings({ testBundleRepository: REPOSITORY, testBundlePullSecret: 'rt-bundle-read' })), { repository: REPOSITORY, secret: 'rt-bundle-read' });
});
