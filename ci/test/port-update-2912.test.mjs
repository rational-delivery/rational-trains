// @ts-check
// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { fakeCi, fakeHost, fakeTracker } from '../../lib/code-host/fake.mjs';
import { chosenHost, valueOf } from '../../lib/code-host/hosts.mjs';
import { listed, placesIn } from '../../lib/code-host/outside.mjs';
import { repoAt, sourceCode } from '../../lib/code-host/source.mjs';
import { wordsOf } from '../../lib/code-host/words.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { artifactOf } from '../../train/copy-offer.mjs';
import { prOf, stateOf } from '../../train/update-pr.mjs';
import { BRANCH, git, go, PRODUCT, product } from './fixtures/updated-product.mjs';

/** @typedef {import('../../lib/code-host/source.mjs').Host} Host */

const ROOT = systemRoot();
const GITHUB = chosenHost();
const SOURCE = 'example-owner/example-system';
const HERE = 'https://code.example/example-owner/example-product.git';

/** A host of another address, its pull requests in the fake. @param {import('../../lib/code-host/fake/code-host.mjs').World} [world] */
function second(world = {}) {
  const codeHost = fakeHost(world);
  /** @type {string[]} */
  const asked = [];
  /** @type {Host} */
  const host = {
    ...GITHUB,
    host: 'code.example',
    words: { ...wordsOf(GITHUB), newPr: 'ce pull open', mergePr: (n, repo) => `ce pull merge ${n} of ${repo}` },
    ownPr: (_gh, branch, repo) => {
      assert.equal(repo, PRODUCT);
      if (branch !== 'b') throw new Error(`no pull requests found for branch "${branch}"`);
      return { number: 1, state: 'CLOSED', base: 'main', head: '1'.repeat(40), body: '' };
    },
    ports: (ref) => (asked.push(`${ref.host}/${ref.owner}/${ref.name}`), { codeHost, ci: fakeCi({}), tracker: fakeTracker({}) }),
  };
  return { host, codeHost, asked };
}

/** The system's source on GitHub, whose gh answers for that repository alone. */
function source() {
  /** @type {string[][]} */
  const calls = [];
  const gh = (/** @type {string[]} */ args) => {
    calls.push(args);
    const url = args.find((a) => a.startsWith(`repos/${SOURCE}/`)) ?? assert.fail(`not of the source: ${args.join(' ')}`);
    return url.includes('/git/matching-refs/') ? 'refs/tags/v0.1.0\nrefs/tags/v0.3.0' : '# Changelog\n\n## 0.3.0 — 2026-11-03\n\n- **Release 0.3.0** (#1).\n';
  };
  return { calls, gh };
}

// protects: the product's pull request opened on the host of the system's source, or a release read from the product's (integration)
test("[2912-36f7a1] with the product on a second host, the release is read from the system's source and the pull request opened at the product's host", async () => {
  const p = product(['RT_COPY_UPDATE_RELEASE=none']);
  git(p.repo, 'remote', 'set-url', 'origin', HERE);
  git(p.repo, 'config', `url.${p.origin}.insteadOf`, HERE);
  const { host, codeHost, asked } = second();
  const { calls, gh } = source();
  const r = await go(p, { gh, merge: () => assert.fail('nothing merges it') }, { hosts: [GITHUB, host], unattended: true });
  assert.deepEqual([r.code, r.outcome.state, r.outcome.pr, r.ran.queued], [0, 'waiting', 1, 0], r.text);
  const [pr] = codeHost.world.prs ?? [];
  assert.deepEqual([pr.branch, pr.base, pr.state], [BRANCH, 'main', 'OPEN']);
  assert.match(String(pr.body), /Release 0\.3\.0/, "the change log is the source's");
  assert.deepEqual(new Set(asked), new Set(['code.example/example-owner/example-product']));
  assert.ok(calls.length > 1, 'the source was asked for its tags and its change log');
  assert.ok(r.text.includes('https://code.example/owner/name/pull/1'), r.text);
});

// protects: a pull request of a number that is not there read as none, so a second is opened; or another host's or a fork's read as the update's (unit)
test("[2912-36f7a1] an update's pull request is read by its number or its own branch at the product's host", () => {
  const pr = (/** @type {number} */ number, /** @type {string} */ state) => ({ number, state, head: `${number}`.repeat(40), title: 't', branch: 'b', url: `u${number}` });
  const { host, codeHost } = second({ prs: [pr(1, 'CLOSED'), pr(2, 'OPEN')] });
  const u = /** @type {any} */ ({ repo: PRODUCT, host });
  assert.deepEqual(prOf(u, 'b'), { number: 1, state: 'CLOSED', url: 'u1', headRefOid: '1'.repeat(40) }, "the host's own read of the branch, which gives no fork's: here #2");
  assert.deepEqual([stateOf(u, 'b'), stateOf(u, '2'), prOf(u, '2')?.number, prOf(u, 'none')], ['CLOSED', 'OPEN', 2, null]);
  assert.deepEqual([stateOf(u, 'none'), prOf(u, '9')?.state], ['not read (no pull requests found for branch "none")', `not read (${PRODUCT} has no pull request #9)`]);
  for (const ref of ['3', 'b']) assert.match(stateOf({ ...u, host: null }, ref), /^not read \(the checkout's origin names no/);
  codeHost.world.prs?.splice(0);
  assert.equal(prOf(u, 'b')?.state, `not read (${PRODUCT} has no pull request #1)`, 'gone between two reads is not none');
  assert.deepEqual([repoAt(HERE, [GITHUB, host])?.host, repoAt(HERE), repoAt('/a/folder')], [host, null, null], 'a host this release does not know has no repository');
});

// protects: a copy that no longer installs with a gh from before immutable releases, or a release read of another repository (unit)
test('a release is read with a gh that does not know immutable releases, and each state it may be in is told apart', () => {
  const files = ['rational-trains-0.8.0-copy.tar.gz', 'SHA256SUMS', 'manifest.json'];
  const view = (/** @type {object | string} */ answer) => (/** @type {string[]} */ args) => {
    assert.ok(args.includes(SOURCE) || args[1] === `repos/${SOURCE}`, args.join(' '));
    if (args[0] === 'api') return SOURCE;
    if (String(args.at(-1)).includes('isImmutable')) throw Object.assign(new Error('gh'), { stderr: 'Unknown JSON field: "isImmutable"\nAvailable fields:\n  assets\n' });
    if (typeof answer === 'string') throw Object.assign(new Error('gh'), { stderr: answer });
    return JSON.stringify({ isDraft: false, url: 'u', publishedAt: null, assets: files.map((name) => ({ name })), ...answer });
  };
  assert.deepEqual(valueOf(sourceCode(SOURCE, view({})).release('v0.8.0')), { tag: 'v0.8.0', draft: false, url: 'u', publishedAt: null, immutable: false, assets: files });
  const states = [{}, { isDraft: true }, { assets: [{ name: files[1] }] }, 'release not found', 'HTTP 502'].map((a) => artifactOf(view(a), SOURCE, '0.8.0'));
  assert.deepEqual(states.map((s) => s.state), ['complete', 'draft', 'incomplete', 'missing', 'unread']);
  assert.match(/** @type {any} */ (states[4]).why, /was not read \(HTTP 502\)$/);
});

// protects: a host's own command or login shape put into GitHub's words, or no words taken for some (unit)
test('a host has its own words, and one with none is refused', () => {
  const words = wordsOf(GITHUB);
  assert.equal(words.mergeCommit(7), '"$(gh pr view 7 --json mergeCommit --jq .mergeCommit.oid)"');
  assert.equal(words.mergeCommit(7, 'o/r'), '"$(gh pr view 7 -R o/r --json mergeCommit --jq .mergeCommit.oid)"');
  assert.deepEqual([words.viewPr(7, 'o/r'), words.mergePr(7, 'o/r')], ['gh pr view 7 -R o/r', 'gh pr merge 7 --merge -R o/r']);
  assert.equal(wordsOf(second().host).newPr, 'ce pull open');
  assert.throws(() => wordsOf({ host: 'code.example' }), /no words for the code host at code\.example/);
});

const TOUCHES = ['ci/copy-refresh.mjs', 'lib/reinstall.mjs', 'lib/release-names.mjs', 'lib/version.mjs', 'train/copy-offer.mjs', 'train/copy-update.mjs', 'train/ops/core/star.mjs', 'train/ops/node/star-source.mjs', 'train/setup/bootstrap-pin.mjs', 'train/source-release.mjs', 'train/uninstall.mjs', 'train/update-allow.mjs', 'train/update-changes.mjs', 'train/update-migrate.mjs', 'train/update-pr.mjs', 'train/update-run.mjs', 'train/update.mjs', 'train/watch/release-check.mjs'];

// protects: a call of an update, a copy or a pin put back past the ports (unit)
test("[2912-9b6f8c] none of an update's, a copy's or a pin's places is outside the ports, and their list is gone", () => {
  const places = placesIn(TOUCHES.map((file) => ({ file, rel: file })), (file) => fs.readFileSync(path.join(ROOT, file), 'utf8'));
  assert.deepEqual(places.map((p) => `${p.file}:${p.at}: ${p.text}`), []);
  assert.ok(!fs.existsSync(path.join(ROOT, 'lib/code-host/outside/update.txt')));
  assert.deepEqual(listed().filter((e) => TOUCHES.includes(e.file)), []);
});
