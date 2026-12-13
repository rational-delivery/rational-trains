import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ignoredFiles } from '../../ci/copy-integrity.mjs';
import { loadInstructions, SESSIONS_POINTER, SESSIONS_RULE_SINCE, sessionsOutFiles, sessionsRuleFiles, TODO_POINTER, todoRuleFilesAt } from '../../lib/instructions.mjs';
import { sessionsBack } from '../../lib/update-migrations.mjs';
import { copyAlone, copyUpdateCheck, todoPointerAlone } from '../../train/copy-update.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-rule-2139-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const PREFIX = 'rational-trains/';
const SESSIONS = `${PREFIX}instructions/sessions.md`;
const BEFORE = '0.8.3';
const OWN = '# Our rules\n\nKeep the tests green.\n';

const LAYOUTS = /** @type {[string, string | null, string[], string][]} */ ([
  ['plain files', null, ['AGENTS.md', 'CLAUDE.md'], 'AGENTS.md'],
  ['CLAUDE.md -> AGENTS.md', 'CLAUDE.md', ['AGENTS.md'], 'AGENTS.md'],
  ['AGENTS.md -> CLAUDE.md', 'AGENTS.md', ['CLAUDE.md'], 'CLAUDE.md'],
]);

/** A product at BEFORE, its entry files as the to-do rule's update left them, committed on main. @param {string | null} link @param {string[]} own */
function product(link, own) {
  const repo = fs.mkdtempSync(path.join(dir, 'product-'));
  const home = fs.mkdtempSync(path.join(dir, 'home-'));
  git(repo, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(repo, PREFIX), { recursive: true });
  fs.writeFileSync(path.join(repo, `${PREFIX}VERSION`), `${BEFORE}\n`);
  for (const rel of own) fs.writeFileSync(path.join(repo, rel), rel === 'CLAUDE.md' && !link ? '@AGENTS.md\n' : OWN);
  if (link) fs.symlinkSync(own[0], path.join(repo, link));
  for (const [rel, text] of Object.entries(todoRuleFilesAt(repo))) fs.writeFileSync(path.join(repo, rel), text);
  const commit = (/** @type {string} */ m, /** @type {string} */ version) => {
    fs.writeFileSync(path.join(repo, `${PREFIX}VERSION`), `${version}\n`);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', m);
    return git(repo, 'rev-parse', 'HEAD');
  };
  const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const text = (/** @type {string} */ rel) => fs.readFileSync(path.join(repo, rel), 'utf8');
  return { repo, home, commit, sh, text, update: (/** @type {string} */ from, /** @type {string} */ to) => migrateSettings({ root: repo, from, to, env: { HOME: home } }) };
}

const back = (/** @type {string} */ repo, /** @type {string} */ from, /** @type {string} */ to) => sessionsBack(repo, { from, to, ignores: (paths) => ignoredFiles(repo, paths) });

// protects: a rollback below 0.8.4 leaving a pointer to a rule its copy lacks, losing a product line, turning a link into a file, or an update back laying a second pointer
test('[2139-9918c2] a rollback below 0.8.4 takes out exactly the pointer it laid, and the update back lays one reachable pointer again', () => {
  for (const [name, link, own, real] of LAYOUTS) {
    const p = product(link, own);
    const was = p.text(real);
    p.commit('the product at 0.8.3', BEFORE);
    assert.deepEqual(p.update(BEFORE, SESSIONS_RULE_SINCE).files.filter((f) => f.endsWith('.md')), [real], `${name}: the forward update`);
    const base = p.commit('the update', SESSIONS_RULE_SINCE);
    assert.ok(todoPointerAlone(p.sh, { base: `${base}~1`, head: base })(real), `${name}: the forward update is the copy's`);
    assert.deepEqual(back(p.repo, '0.8.5', SESSIONS_RULE_SINCE), { files: [], steps: [] }, `${name}: a rollback that stays on 0.8.4 keeps it`);
    const out = back(p.repo, SESSIONS_RULE_SINCE, BEFORE);
    assert.deepEqual(out.files, [real], name);
    assert.match(out.steps[0], new RegExp(`^${real}: the session rules' pointer taken out`));
    assert.equal(p.text(real), was, `${name}: the product's text as it was`);
    if (link) assert.ok(fs.lstatSync(path.join(p.repo, link)).isSymbolicLink(), `${name}: the link stays a link`);
    p.commit('the rollback', BEFORE);
    assert.ok(todoPointerAlone(p.sh, { base, head: 'HEAD' })(real), `${name}: the rollback's removal is the copy's`);
    assert.deepEqual(back(p.repo, SESSIONS_RULE_SINCE, BEFORE).files, [], `${name}: again, nothing`);
    p.update(BEFORE, SESSIONS_RULE_SINCE);
    const loaded = loadInstructions(p.repo);
    assert.ok(loaded.links.includes(SESSIONS), `${name}: the update back makes the rule reachable`);
    assert.equal(loaded.text.split(SESSIONS_POINTER).length - 1, 1, `${name}: one pointer`);
  }
});

// protects: a pointer the product edited, or a line of its own beside it, taken out or carried as the copy's by a rollback
test("[2139-9918c2] a rollback leaves a pointer the product edited, and the guard refuses a hand line beside the removal", () => {
  const p = product(null, ['AGENTS.md', 'CLAUDE.md']);
  p.commit('the product at 0.8.3', BEFORE);
  p.update(BEFORE, SESSIONS_RULE_SINCE);
  const base = p.commit('the update', SESSIONS_RULE_SINCE);
  fs.writeFileSync(path.join(p.repo, 'AGENTS.md'), p.text('AGENTS.md').replace(SESSIONS_POINTER, `${SESSIONS_POINTER} Ours too.`));
  assert.deepEqual(back(p.repo, SESSIONS_RULE_SINCE, BEFORE).files, [], 'an edited pointer is the product\'s');
  git(p.repo, 'checkout', '-q', '--', 'AGENTS.md');
  back(p.repo, SESSIONS_RULE_SINCE, BEFORE);
  fs.appendFileSync(path.join(p.repo, 'AGENTS.md'), 'A hand line.\n');
  p.commit('the rollback, and a hand line', BEFORE);
  assert.ok(!todoPointerAlone(p.sh, { base, head: 'HEAD' })('AGENTS.md'));
});

// protects: a rollback under RT_COPY_UPDATE_RELEASE=none whose PR the older release's queue refuses for an entry file it does not know
test('[2139-9918c2] under none the rollback keeps the pointer, says so, and its PR carries no entry file', () => {
  const p = product(null, ['AGENTS.md', 'CLAUDE.md']);
  p.commit('the product at 0.8.3', BEFORE);
  p.update(BEFORE, SESSIONS_RULE_SINCE);
  const laid = p.text('AGENTS.md');
  const out = sessionsBack(p.repo, { from: SESSIONS_RULE_SINCE, to: BEFORE, ignores: () => [], copyOnly: () => true });
  assert.deepEqual(out.files, []);
  assert.match(out.steps.join('\n'), /^AGENTS\.md: the session rules' pointer kept, .*RT_COPY_UPDATE_RELEASE=none: take the line out by hand/);
  assert.equal(p.text('AGENTS.md'), laid);
});

// protects: a rollback's PR refused by this release's queue under either RT_COPY_UPDATE_RELEASE, or one carrying more than the removal as the copy's
test('[2139-9918c2] the copy-only guard takes exactly the removal under none, and version takes the PR as a release, as the queue starts and as it merges', () => {
  const laid = `${OWN}\n${TODO_POINTER}\n\n${SESSIONS_POINTER}\n`;
  const removed = sessionsOutFiles(() => laid)['AGENTS.md'];
  assert.equal(removed, `${OWN}\n${TODO_POINTER}\n`);
  const tree = (/** @type {string} */ agents, [from, to] = [SESSIONS_RULE_SINCE, BEFORE]) => ({
    base: { VERSION: '1.0.0.0', [`${PREFIX}VERSION`]: from, 'AGENTS.md': laid },
    head: { VERSION: '1.0.0.0', [`${PREFIX}VERSION`]: to, 'AGENTS.md': agents },
    'origin/main': { 'rational-trains.product.conf': 'RT_COPY_UPDATE_RELEASE=none\n' },
  });
  const changed = [`${PREFIX}VERSION`, 'AGENTS.md'];
  const shOf = (/** @type {Record<string, Record<string, string>>} */ t) => (/** @type {string} */ _cmd, /** @type {string[]} */ args) => {
    if (args[0] === 'merge-base') return 'base\n';
    if (args[0] === 'diff') return `${changed.join('\n')}\n`;
    if (args[0] !== 'show') return '';
    const [rev, file] = args[1].split(':');
    const text = t[rev]?.[file];
    if (text == null) throw new Error(`fatal: path '${file}' does not exist in '${rev}'`);
    return text;
  };
  const check = (/** @type {Record<string, Record<string, string>>} */ t, none = true) => () => copyUpdateCheck({ sh: shOf(t), target: 'main', head: 'head', release: { version: 'VERSION' }, none, copy: () => PREFIX });
  assert.equal(check(tree(removed), false)(), null, 'under version the rollback is a release of the product, its PR carrying the removal');
  assert.deepEqual(check(tree(removed))(), { version: BEFORE, files: changed, prefix: PREFIX }, 'under none the removal is the copy update');
  assert.throws(check(tree(`${removed}A hand line.\n`)), (/** @type {any} */ e) => e.step === 'start' && e.message.includes('changes 1 file(s) outside the copy: AGENTS.md:'));
  assert.throws(check(tree(removed, ['0.8.5', SESSIONS_RULE_SINCE])), /outside the copy: AGENTS\.md:/, 'a rollback that stays on 0.8.4 removes nothing');
  const merging = (/** @type {string} */ agents) => { const t = tree(agents); return shOf({ HEAD: t.head, 'origin/main': t.base }); };
  copyAlone(changed, { version: BEFORE, files: changed, prefix: PREFIX }, { sh: merging(removed), target: 'main' });
  assert.throws(() => copyAlone(changed, { version: BEFORE, files: [], prefix: PREFIX }, { sh: merging(`${removed}A hand line.\n`), target: 'main' }), /outside the copy: AGENTS\.md, as it would merge/);
  const forward = tree(sessionsRuleFiles(() => removed)['AGENTS.md'], [BEFORE, SESSIONS_RULE_SINCE]);
  assert.deepEqual(check({ ...forward, base: { ...forward.base, 'AGENTS.md': removed } })()?.files, changed, 'the forward update laying it is the copy update too');
});
