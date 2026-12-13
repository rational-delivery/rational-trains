import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { PUBLIC_SOURCE } from '../../lib/system-root.mjs';
import { publishPublic, publishReleases } from '../../train/queue-artifacts.mjs';

const TAG = 'v0.8.6';
const USER = JSON.stringify({ id: 4242, login: 'made-owner' });
const RED = { stdout: '== v0.8.5 at 0123456789ab\n!! lib/a.mjs:3: taboo G1\n!! red: 0 install file(s) missing, 1 finding(s); nothing is published until both are 0\n', stderr: '' };

/**
 * The queue's runner and its gh: the factory remote's tags, the public source's, the account; a step of a release fails where
 * `fails` names it (`<tag>:<step>`), every call kept. @param {{ fails?: string, user?: string, factory?: string[], open?: string[] }} [o]
 */
function world({ fails = '', user = USER, factory = ['v0.8.4', 'v0.8.5', TAG], open = ['v0.8.5'] } = {}) {
  const calls = [];
  const lines = [];
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'git' && args[0] === 'ls-remote') return factory.map((t) => `${'a'.repeat(40)}\trefs/tags/${t}`).join('\n');
    if (cmd === 'git') return '';
    const tag = args[args.indexOf('--tag') + 1];
    const step = args.includes('--dry-run') ? 'dry-run' : args.includes('--add') ? 'tail' : args.includes('--verify') ? 'verify' : 'publish';
    if (`${tag}:${step}` === fails) throw Object.assign(new Error('Command failed: node'), RED);
    return '';
  };
  const gh = (/** @type {string[]} */ args) => {
    calls.push(['gh', ...args]);
    const stdout = args.includes('user') ? user : open.map((t) => `refs/tags/${t}`).join('\n');
    return { status: 0, stdout, stderr: '' };
  };
  return { sh, gh, calls, lines, log: (/** @type {string} */ l) => lines.push(l), text: () => lines.join('\n') };
}

const published = (w) => w.calls.filter((c) => c.includes('--author')).map((c) => c[c.indexOf('--tag') + 1]);
const adds = (w) => w.calls.filter((c) => c.includes('--add'));
const owner = () => ['made-owner'];

test('[2344-35a3ce] a red dry run on a train\'s release puts the publish on that train\'s manual tail with the reason, and publishes nothing', () => {
  const w = world({ fails: `${TAG}:dry-run` });
  assert.equal(publishPublic({ tag: TAG, sh: w.sh, gh: w.gh, log: w.log, train: 2215, verified: true, owners: owner }), false);
  assert.deepEqual(published(w), []);
  const [add] = adds(w);
  assert.ok(add, w.text());
  assert.deepEqual(add.slice(1, 4), ['train/manual-step.mjs', '--train', '2215']);
  assert.match(add.at(-1), new RegExp(`^Publish ${TAG} on ${PUBLIC_SOURCE} .*red: 0 install file\\(s\\) missing, 1 finding`));
  assert.match(w.text(), /== the publish of v0\.8\.6 is on train #2215's manual tail/);
});

// protects: a later release published over one the public source lacks, which then can never be published (the publish keeps their order)
test('[2344-35a3ce] a release the public source lacks before this one is published first, in order, its tag fetched from the factory', () => {
  const w = world({ open: ['v0.8.4'] });
  assert.equal(publishPublic({ tag: TAG, sh: w.sh, gh: w.gh, log: w.log, from: '/factory.git', verified: true, owners: owner }), true, w.text());
  assert.deepEqual(published(w), ['v0.8.5', TAG]);
  const at = (/** @type {(c: string[]) => boolean} */ is) => w.calls.findIndex(is);
  const fetched = at((c) => c[0] === 'git' && c[1] === 'fetch');
  assert.deepEqual(w.calls[fetched], ['git', 'fetch', '-q', '--no-tags', '/factory.git', 'refs/tags/v0.8.5:refs/tags/v0.8.5']);
  assert.ok(fetched < at((c) => c.includes('--dry-run') && c.includes('v0.8.5')), 'the tag is here before its dry run reads it');
  assert.equal(w.calls.filter((c) => c[1] === 'fetch').length, 1, "this release's own tag is the queue's, never fetched");
});

test('[2344-35a3ce] an earlier missing release that stops holds this one too: both go on the tail, in their order', () => {
  const w = world({ open: ['v0.8.4'], fails: 'v0.8.5:dry-run' });
  assert.equal(publishPublic({ tag: TAG, sh: w.sh, gh: w.gh, log: w.log, train: 2215, verified: true, owners: owner }), false);
  assert.deepEqual(published(w), []);
  assert.match(adds(w)[0].at(-1), new RegExp(`^Publish v0\\.8\\.5, ${TAG} on ${PUBLIC_SOURCE} in this order .*v0\\.8\\.5: its dry run stopped: red:`));
});

test('[2344-d699ea] an RT_OWNERS left unset publishes nothing: the account is read, and no owner is guessed', () => {
  const w = world();
  assert.equal(publishPublic({ tag: TAG, sh: w.sh, gh: w.gh, log: w.log, verified: true, owners: () => null }), false);
  assert.deepEqual(w.calls, [['gh', 'api', 'user']]);
  assert.match(w.text(), /runs as @made-owner, and RT_OWNERS is unset/);
});

// protects: a public publish of a release whose own artifact the factory never verified
test('[2344-35a3ce] a factory artifact that is not verified sends nothing to the public source, and the tail says why', () => {
  const w = world();
  assert.equal(publishPublic({ tag: TAG, sh: w.sh, gh: w.gh, log: w.log, train: 2215, verified: false, owners: owner }), false);
  assert.deepEqual(w.calls.map((c) => c[1]), ['train/manual-step.mjs']);
  assert.match(w.text(), /the factory's own artifact of v0\.8\.6 is not verified/);
});

test('[2344-d699ea] an account the forge does not name publishes nothing', () => {
  const w = world({ user: JSON.stringify({ login: 'made-owner' }) });
  assert.equal(publishPublic({ tag: TAG, sh: w.sh, gh: w.gh, log: w.log, verified: true, owners: owner }), false);
  assert.match(w.text(), /was not read: the forge named no account id and login/);
});

// protects: another repository's release (a fork running the system at its root) sent to the factory's public source
test('[2344-35a3ce] a release of a repository other than the factory never reaches the public source', () => {
  const w = world();
  const host = { releases: () => ({ ok: true, value: [] }) };
  publishReleases({ tag: TAG, sh: (cmd, args) => (cmd === 'git' ? '' : w.sh(cmd, args)), log: w.log, repo: 'someone/fork', from: '/nowhere', gh: () => ({ status: 1, stdout: '', stderr: 'none here' }), host: /** @type {any} */ (host) });
  assert.ok(!w.calls.some((c) => c[0] === 'gh' || c.some((a) => String(a).includes('move/publish.mjs'))), JSON.stringify(w.calls));
});
