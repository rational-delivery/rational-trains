import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadSettings, PRODUCT_FILE, SYSTEM_FILE } from '../../lib/settings.mjs';
import { briefText } from '../../train/brief-check.mjs';
import { autopilotNow } from '../../train/plan-digest.mjs';
import { tripwireItems } from '../../train/plan-lint.mjs';
import { autopilotAt } from '../../train/tripwire.mjs';
import { keysChanged } from '../../train/tripwire-scope.mjs';

const DEFAULTS = fs.readFileSync(SYSTEM_FILE, 'utf8');

/** A folder with `files`, removed after the test. @param {import('node:test').TestContext} t @param {Record<string, string>} [files] */
function folder(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autopilot-2373-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  return dir;
}

/** Settings of a product holding `product`, over a copy of the shipped defaults outside this checkout. @param {import('node:test').TestContext} t @param {string | null} product */
function settingsOf(t, product) {
  const repoRoot = folder(t, product == null ? {} : { [PRODUCT_FILE]: product });
  const systemFile = path.join(folder(t, { 'settings.defaults.conf': DEFAULTS }), 'settings.defaults.conf');
  return loadSettings({ env: {}, root: null, localDir: null, repoRoot, systemFile });
}

/** A repository with one commit holding `files`, and `refs` pointing at further commits. @param {import('node:test').TestContext} t @param {Record<string, string>} files @param {Record<string, Record<string, string>>} [refs] */
function repo(t, files, refs = {}) {
  const dir = folder(t);
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (/** @type {Record<string, string>} */ tree) => {
    for (const [f, text] of Object.entries(tree)) fs.writeFileSync(path.join(dir, f), text);
    sh('git', ['add', '-A']);
    sh('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x', '--allow-empty']);
    return sh('git', ['rev-parse', 'HEAD']).trim();
  };
  sh('git', ['init', '-q', '-b', 'main']);
  const main = commit(files);
  for (const [ref, tree] of Object.entries(refs)) {
    sh('git', ['update-ref', ref, commit(tree)]);
    sh('git', ['reset', '-q', '--hard', main]);
  }
  return { main, sh };
}

// protects: a new installation left in soft by the shipped default, or a team's soft line overridden by the update
test('[2373-a8d7d3] with no RT_AUTOPILOT line in the product file the settings read full; with soft written there, soft', (t) => {
  const none = settingsOf(t, null);
  assert.deepEqual([none.get('autopilot'), none.resolve('autopilot')?.level, autopilotNow(() => none)], ['full', 'system', 'full']);
  const other = settingsOf(t, 'RT_OWNERS=example-owner\n');
  assert.deepEqual([other.get('autopilot'), autopilotNow(() => other)], ['full', 'full'], 'a product file with no line takes the default');
  const soft = settingsOf(t, 'RT_AUTOPILOT=soft\n');
  assert.deepEqual([soft.get('autopilot'), soft.resolve('autopilot')?.level, autopilotNow(() => soft)], ['soft', 'project', 'soft']);
});

// protects: a failed read or a broken settings file inheriting this checkout's full and passing a trip it should hold
test('[2373-1426bf] an unreadable mode reads soft in autopilotNow and autopilotAt, even where this copy says full', (t) => {
  const systemFile = path.join(folder(t, { 'settings.defaults.conf': 'RT_AUTOPILOT=full\n' }), 'settings.defaults.conf');
  const at = (/** @type {import('../../train/tripwire.mjs').Sh} */ sh, more = {}) => autopilotAt({ base: 'origin/train/9.9.9', sh, prefix: '', systemFile, ...more });
  const fail = () => {
    throw new Error('fatal: not a valid object name');
  };
  assert.equal(at(fail), 'soft', 'the base cannot be read');
  assert.equal(at((cmd, args) => (args.includes('ls-tree') ? `${PRODUCT_FILE}\n` : fail())), 'soft', 'the product file is listed but cannot be shown');
  const malformed = repo(t, { [PRODUCT_FILE]: 'RT_AUTOPILOT full\n' });
  assert.equal(at(malformed.sh, { base: malformed.main }), 'soft', 'a product file that cannot be parsed');
  const badDefaults = repo(t, { 'settings.defaults.conf': 'RT_AUTOPILOT="full\n' });
  assert.equal(at(badDefaults.sh, { base: badDefaults.main }), 'soft', 'defaults at the base that cannot be parsed');
  const absent = repo(t, { 'a.txt': '1\n' });
  assert.equal(at(absent.sh, { base: absent.main }), 'full', "a confirmed absence takes this copy's default");
  assert.equal(at(absent.sh, { base: absent.main, systemFile: path.join(path.dirname(systemFile), 'gone.conf') }), 'soft', "this copy's defaults that cannot be read");
  const empty = repo(t, { [PRODUCT_FILE]: 'RT_AUTOPILOT=\n', 'settings.defaults.conf': 'RT_AUTOPILOT=full\n' });
  assert.equal(at(empty.sh, { base: empty.main }), 'full', 'an empty line is unset, as the settings read it');
  const noLine = repo(t, { [PRODUCT_FILE]: 'RT_OWNERS=a\n', 'settings.defaults.conf': 'RT_STEP_CEILING_MIN=45\n' });
  assert.equal(at(noLine.sh, { base: noLine.main }), 'soft', 'defaults at the base with no line: unset');

  assert.equal(autopilotNow(() => fail()), 'soft', 'settings that cannot be loaded');
  const broken = loadSettings({ env: {}, root: null, localDir: null, repoRoot: folder(t, { [PRODUCT_FILE]: 'RT_AUTOPILOT=yes\n' }), systemFile });
  assert.equal(autopilotNow(() => broken), 'soft', 'a product file whose mode is refused');
});

// protects: a lane told soft by a stale conductor checkout while the queue reads full at the train branch, or the reverse
test('[2373-3a05f7] the brief names the mode at the train branch, not the checkout main; with no branch there is no brief', (t) => {
  const { sh } = repo(t, { [PRODUCT_FILE]: 'RT_AUTOPILOT=soft\n' }, { 'refs/remotes/origin/train/9.9.9': { [PRODUCT_FILE]: 'RT_AUTOPILOT=full\n' }, 'refs/remotes/origin/train/9.9.8': { [PRODUCT_FILE]: 'RT_AUTOPILOT=soft\n' } });
  assert.equal(autopilotAt({ base: 'main', sh, prefix: '' }), 'soft', "the checkout's main says soft");
  const fetched = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (args[0] === 'fetch' ? '' : sh(cmd, args));
  const brief = (/** @type {string} */ version) => briefText({ car: '2373', title: 'T', branch: 'feat/2373-x', version, body: 'B', work: '/srv/lanes/work', primary: '/x/checkout', appDir: '.', manager: 'npm', sh: fetched });
  assert.ok(brief('9.9.9').includes('The mode (#2193): this train runs in RT_AUTOPILOT=full. In soft,'));
  assert.ok(brief('9.9.8').includes('this train runs in RT_AUTOPILOT=soft. In soft,'));
  assert.throws(() => brief('9.9.7'), /^Error: origin\/train\/9\.9\.7 cannot be fetched and read/, "never a mode from this checkout (#2340)");
});

const WHERE = { prefix: '', migrations: null, extra: [] };
const GATES = 'Turn the jscpd gate off: it changes RT_GATES in the product file.';

// protects: a car that changes a security key with the settings file missing from its touches riding unpredicted into a hold
test('[2373-2a91a0] a car whose issue says it changes RT_GATES, with no settings file in its touches, is named with the line to propose; under full as a security change', () => {
  assert.deepEqual(keysChanged(`${GATES}\nIt sets RT_OWNERS=a,b.\nIt reads RT_AUTOPILOT. RT_TRIPWIRE_PATHS_X changes.`), ['RT_GATES', 'RT_OWNERS']);
  for (const said of ['The lint reads RT_GATES and RT_TRIPWIRE_PATHS.', 'Under RT_AUTOPILOT=soft the lint asks the owner.', 'RT_OWNERS is unset on a new install.', 'RT_GATES stays set as it is.']) assert.deepEqual(keysChanged(said), [], `a key named with no change is not predicted: ${said}`);
  for (const [said, keys] of /** @type {[string, string[]][]} */ ([['Set `RT_OWNERS` to alice,bob.', ['RT_OWNERS']], ['Unset RT_GATES.', ['RT_GATES']], ['Delete RT_TRIPWIRE_PATHS from the file.', ['RT_TRIPWIRE_PATHS']], ['Write RT_AUTOPILOT=soft there.', ['RT_AUTOPILOT']]])) assert.deepEqual(keysChanged(said), keys, said);
  const facts = (/** @type {string[]} */ touches, /** @type {'soft' | 'full'} */ autopilot) => ({ plan: { touches: { 21: touches } }, cars: { 21: { title: 'Lint', body: GATES } }, autopilot });
  const [soft, ...none] = tripwireItems(facts(['train/analysers.mjs'], 'soft'), [21], WHERE);
  assert.deepEqual(none, []);
  assert.equal(soft.level, 'warn');
  assert.match(soft.text, /^#21: its plan predicts trips \(`policy:rational-trains\.product\.conf`\); its issue says it changes `RT_GATES`, a setting of `rational-trains\.product\.conf` or the system's defaults, which its touches leave out: add the file to its touches, the scope the go approves: propose `\*\*Tripwire:\*\* expected` on #21/);
  assert.ok(!soft.text.includes('security change'), 'soft names no security change');
  const [full] = tripwireItems(facts(['train/analysers.mjs'], 'full'), [21], WHERE);
  assert.match(full.text, /add the file to its touches, the scope the go approves; under RT_AUTOPILOT=full it is a security change \(`RT_GATES`\), which the queue holds for the owner unless the go expected it: propose/);
  const [held] = tripwireItems(facts([PRODUCT_FILE], 'full'), [21], WHERE);
  assert.ok(!held.text.includes('add the file') && held.text.includes('a security change (`RT_GATES`)'), held.text);
  assert.deepEqual(tripwireItems({ plan: { touches: { 21: ['train/analysers.mjs'] } }, cars: { 21: { title: 'Lint', body: 'It reads RT_GATES.' } } }, [21], WHERE), []);
});

// protects: [2373-2a91a0] a full train told the queue holds a routine trip it passes, or a trip that can be a security change read as routine
test('[2373-2a91a0] under full the lint asks no line for a trip that cannot be a security change, and says when the others hold', () => {
  const lint = (/** @type {string[]} */ touches, /** @type {'soft' | 'full'} */ autopilot) => tripwireItems({ plan: { touches: { 22: touches } }, cars: { 22: { title: 'Queue', body: 'It reads the queue.' } }, autopilot }, [22], WHERE);
  const [routine] = lint(['train/release-queue.mjs'], 'full');
  assert.equal(routine.level, 'info');
  assert.match(routine.text, /^#22: its plan predicts trips \(`policy:train\/release-queue\.mjs`\), none of which can be a security change: under RT_AUTOPILOT=full the queue passes them and journals them, so no `\*\*Tripwire:\*\* expected` line is needed$/);
  const [soft] = lint(['train/release-queue.mjs'], 'soft');
  assert.deepEqual([soft.level, soft.text.endsWith('without it the queue holds the car for the owner mid-run (train-groom, step 7)')], ['warn', true], soft.text);
  for (const touch of ['.github/workflows/ci.yml', PRODUCT_FILE]) {
    const [maybe] = lint([touch], 'full');
    assert.deepEqual([maybe.level, maybe.text.endsWith('mid-run if its diff makes a security change (train-groom, step 7)')], ['warn', true], maybe.text);
  }
});
