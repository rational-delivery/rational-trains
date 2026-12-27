// @ts-check
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { copyEdits } from '../../lib/boundary.mjs';
import { lay } from '../../lib/lay.mjs';
import { PIN_FILE, pinText } from '../../lib/pin.mjs';
import { pointerPlan } from '../../lib/skill-pointers.mjs';
import { COPY_FILE, releasesDir, SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { tagOf } from '../../train/dispatch-cron.mjs';
import { upgradeRuns } from '../../train/ops/node/posts.mjs';
import { main as serve } from '../../train/status/mcp-server.mjs';
import { main as uninstall } from '../../train/uninstall.mjs';
import { cumulativeChanges, hopOf } from '../../train/update-changes.mjs';
import { installRelease, pinned, putAll } from './fixtures/laid-release.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pin-readers-edges-2802-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(dir, `${name}-`));
/** @param {string} root @param {string[]} args */
const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const skill = (/** @type {string} */ name, body = 'The body.') => `---\nname: ${name}\ndescription: What ${name} does.\n---\n\n${body}\n`;
const HOST = '.claude/skills';

// protects: a car held for a file it makes in the product's own folder, or a committed copy's plan read as a pin's (unit)
test("#2802 a path that starts in a folder of the product's own, or that the lists place, is no name of a laid file", () => {
  const laid = [`${SYSTEM_FOLDER}/lib/pin.mjs`, `${SYSTEM_FOLDER}/docs/designs/lay.md`];
  const files = [PIN_FILE, ...laid, 'lib/own.mjs', 'docs/README.md'];
  assert.deepEqual(copyEdits(['lib/pin.mjs', 'docs/designs/lay.md', 'nowhere.mjs', '**'], files), []);
  assert.deepEqual(copyEdits(['pin.mjs', 'designs/lay.md', 'lib/*.mjs'], [PIN_FILE, ...laid]), ['pin.mjs', 'designs/lay.md', 'lib/*.mjs']);
  assert.deepEqual(copyEdits(['pin.mjs', laid[0]], [COPY_FILE, ...laid]), [laid[0]]);
});

/** A committed product whose pin names a release with two skills, its tracked copies there. @param {{ copied?: boolean }} [o] copied: it held a committed copy before */
function world({ copied = false } = {}) {
  const [home, root] = [tmp('home'), tmp('product')];
  const shipped = { 'skills/factory/SKILL.md': skill('factory', 'As the pin ships it.'), 'skills/new-one/SKILL.md': skill('new-one') };
  const pin = installRelease(home, '0.9.1', shipped);
  git(root, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 't'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(root, 'config', key, value);
  const commit = (/** @type {string} */ why) => (git(root, 'add', '-A'), git(root, 'commit', '-qm', why));
  if (copied) {
    putAll(root, { [`${SYSTEM_FOLDER}/skills/factory/SKILL.md`]: skill('factory'), [`${HOST}/factory/SKILL.md`]: skill('factory'), [COPY_FILE]: 'source a/b\n' });
    commit('a committed copy');
    git(root, 'rm', '-rq', SYSTEM_FOLDER, COPY_FILE);
  }
  putAll(root, { ...pinned(pin), ...Object.fromEntries(Object.entries(shipped).map(([rel, text]) => [`.claude/${rel}`, text])), [`${HOST}/own/SKILL.md`]: skill('own') });
  commit('the pin');
  const go = (/** @type {string[]} */ ...args) => {
    /** @type {string[]} */
    const lines = [];
    const code = uninstall(['--root', root, ...args], { env: { PATH: process.env.PATH, HOME: home }, home, system: path.join(root, SYSTEM_FOLDER), say: (l) => lines.push(l), list: () => /** @type {any} */ ({ status: 0, stdout: '[]' }) });
    return { code, said: lines.join('\n'), skills: fs.readdirSync(path.join(root, HOST)).sort() };
  };
  return { home, root, pin, commit, go };
}

// protects: a skill updated or added since the move from a copy kept as the product's change, or left with no word (integration)
test('#2802 a product moved from a copy loses the skills its pin ships, though its history holds other bytes of them', () => {
  const r = world({ copied: true }).go();
  assert.deepEqual([r.code, r.skills], [0, ['own']], r.said);
  assert.doesNotMatch(r.said, /kept on purpose/);
});

// protects: the skills of the pinned release left where another release, or half of one, lies in the folder (integration)
test('#2802 a folder that is not the whole release adds the names of the one the pin names, or the removal refuses', () => {
  const other = world();
  putAll(path.join(other.root, SYSTEM_FOLDER), { 'manifest.json': '{}', 'skills/factory/SKILL.md': '' });
  const gone = other.go('--drop-edits');
  assert.deepEqual([gone.code, gone.skills], [0, ['own']], gone.said);

  const half = world();
  lay(half.root, half.pin, { home: half.home, fetch: false });
  fs.rmSync(path.join(half.root, SYSTEM_FOLDER, 'skills'), { recursive: true });
  fs.rmSync(releasesDir(half.home), { recursive: true });
  const by = half.go('--drop-edits');
  assert.deepEqual([by.code, by.skills], [0, ['own']], by.said);

  const unread = world();
  putAll(unread.root, { [PIN_FILE]: 'RT_PIN_RELEASE=latest\n' });
  unread.commit('a pin nobody can read');
  const no = unread.go();
  assert.deepEqual([no.code, no.skills], [2, ['factory', 'new-one', 'own']], no.said);
  assert.match(no.said, /refused, nothing written: .*RT_PIN_RELEASE is not .*run `rt lay` there/);
});

// protects: a pointer to a release that is not installed yet, or one for a skill the pinned release does not have (integration)
test("#2802 the pointers follow the installed release's own skills, and the laid folder until that release is installed", () => {
  const [home, root] = [tmp('home'), tmp('product')];
  const laid = path.join(root, SYSTEM_FOLDER);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'remote', 'add', 'origin', 'https://github.com/example-owner/product.git');
  putAll(laid, { 'skills/factory/SKILL.md': skill('factory') });
  const main = (/** @type {import('../../lib/pin.mjs').Pin} */ pin) => {
    putAll(root, pinned(pin));
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', pin.release);
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  };
  const schedule = `4-59/20 * * * * '${path.join(laid, 'train/dispatch.sh')}' --tick >> /dev/null 2>&1  ${tagOf(null)}\n`;
  const texts = () => pointerPlan({ env: { ...process.env, HOME: home, RT_CLAUDE_ACCOUNTS: '' }, schedule }).texts;
  const reads = (/** @type {string} */ folder, /** @type {string} */ name) => `- example-owner/product: \`cat ${path.join(folder, 'skills', name, 'SKILL.md')}\``;

  main({ release: '0.9.2', manifest: 'a'.repeat(64), source: 'example-owner/example-system' });
  assert.deepEqual([...texts().keys()], ['factory']);
  assert.ok(texts().get('factory')?.includes(reads(laid, 'factory')), texts().get('factory'));

  main(installRelease(home, '0.9.1', { 'skills/factory/SKILL.md': skill('factory'), 'skills/new-one/SKILL.md': skill('new-one') }));
  assert.deepEqual([...texts().keys()], ['factory', 'new-one']);
  assert.ok(texts().get('new-one')?.includes(reads(path.join(releasesDir(home), '0.9.1', SYSTEM_FOLDER), 'new-one')), texts().get('new-one'));
});

// protects: a button on the pin's step, which the Factory Center would refuse to run (unit)
test("#2802 the pin's step is a command to copy, with no button, and the copy's keeps its own", () => {
  const changes = cumulativeChanges('# Changelog\n\n## 0.9.2 — 2026-12-27\n\n- **A fix** (#1).\n', '0.9.1', '0.9.2');
  const step = (/** @type {object} */ more) => hopOf(/** @type {any} */ ({ from: '0.9.1', to: '0.9.2', source: 'a/b', latest: '0.9.2', current: false, down: false, releases: ['0.9.1', '0.9.2'], changes, copy: { state: 'copy', version: '0.9.1', source: 'a/b', commit: null, ...more } }), { system: 'rational-trains/', cloud: false }).you[0];
  assert.deepEqual(step({ pinned: true }), { id: 'update', text: 'Move the pin to v0.9.2: run this first; it opens one pull request, which your queue releases', command: 'rt upgrade --to v0.9.2', button: false });
  assert.deepEqual([step({}).button, step({}).argv], [true, ['node', 'rational-trains/train/update.mjs', '--to', 'v0.9.2']]);
});

// protects: a pin's move asked for again after its pull request is merged and pulled (integration)
test("#2802 the pin's step leaves the upgrade screen once the primary checkout's pin names the release", async () => {
  const product = tmp('product');
  const hop = { to: '0.9.2', you: [{ id: 'update', text: 'Move the pin', command: 'rt upgrade --to v0.9.2', button: false }] };
  const steps = async (/** @type {string} */ text) => {
    putAll(product, { [PIN_FILE]: text });
    const side = upgradeRuns({ product, stateDir: () => path.join(dir, 'state'), hub: null, log: () => {}, run: async () => ({ code: 0, out: JSON.stringify(hop), err: '' }), prefix: () => `${SYSTEM_FOLDER}/`, release: () => null });
    return (await side.view(false)).hop.you.length;
  };
  const at = (/** @type {string} */ release) => pinText({ release, manifest: 'c'.repeat(64), source: 'a/b' });
  assert.deepEqual([await steps(at('0.9.1')), await steps('no pin\n'), await steps(at('0.9.2'))], [1, 1, 0]);
});

/** One call of `status` to a server handed over with `more`, its answer's text. @param {string} primary @param {object} more */
async function asked(primary, more) {
  const [input, output] = [new PassThrough(), new PassThrough()];
  const said = output.setEncoding('utf8').toArray();
  input.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'status', arguments: {} } })}\n`);
  assert.equal(await serve({ argv: ['--product', primary], env: { ...process.env }, cwd: primary, input, output, warn: () => {}, ...more }), 0);
  output.end();
  return JSON.parse((await said).join('')).result.content[0].text;
}

// protects: a session whose worktree was removed losing the status its primary checkout still serves (integration)
test('#2802 a server handed over looks in its worktree, and in the primary checkout once that worktree is gone', async () => {
  const [primary, worktree] = [tmp('primary'), tmp('worktree')];
  fs.mkdirSync(path.join(primary, '.git'));
  putAll(worktree, { [PIN_FILE]: pinText({ release: '0.9.1', manifest: 'b'.repeat(64), source: 'a/b' }) });
  assert.match(await asked(primary, { worktree }), new RegExp(`^${worktree} is pinned to release 0\\.9\\.1, which is not laid`));
  fs.rmSync(worktree, { recursive: true });
  assert.match(await asked(primary, { worktree }), new RegExp(`^${primary} holds no copy of Rational Trains yet`));
});
