import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { formatRecord, hashes } from '../../ci/copy-integrity.mjs';
import { TODO_RULE_SINCE, todoRuleFiles } from '../../lib/instructions.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { buildFailed, copyAt, firstLive, verifyCopyUpdate } from '../../quality/prod-verify.mjs';
import { copyAlone, copyPath, copyUpdateCheck, todoPointerAlone } from '../../train/copy-update.mjs';
import { stopHint } from '../../train/release-queue.mjs';
import { catalog, CLAUDE_SETTINGS } from '../../lib/plugin-settings.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';
import { updateRelease } from '../../train/update-release.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-update-599-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const PREFIX = 'rational-trains/';
const SHA = 'a'.repeat(40);
const RELEASE = { version: 'VERSION' };

const fakeSh = ({ tree, changed }) => {
  const calls = [];
  const sh = (cmd, args) => {
    calls.push(args.join(' '));
    if (args[0] === 'merge-base') return 'base\n';
    if (args[0] === 'diff') return `${changed.join('\n')}\n`;
    if (args[0] === 'show') {
      const [rev, file] = args[1].split(':');
      const text = tree[rev]?.[file];
      if (text == null) throw new Error(`fatal: path '${file}' does not exist in '${rev}'`);
      return text;
    }
    return '';
  };
  return { sh, calls };
};
const TREE = { base: { VERSION: '1.0.0.0', [`${PREFIX}VERSION`]: '0.1.0' }, head: { VERSION: '1.0.0.0', [`${PREFIX}VERSION`]: '0.3.0' }, 'origin/main': { 'rational-trains.product.conf': 'RT_COPY_UPDATE_RELEASE=none\n' } };
const check = (over = {}) => {
  const f = fakeSh({ tree: over.tree ?? TREE, changed: over.changed ?? [`${PREFIX}VERSION`, 'rational-trains.copy'] });
  const run = () => copyUpdateCheck({ sh: f.sh, target: 'main', head: 'head', release: RELEASE, none: over.none ?? true, copy: () => PREFIX });
  return { ...f, run };
};

// protects: #599 what counts as the copy's: the folder, its record, the shipped templates, the product file, the lowered baselines
test('#599 copyPath takes only what an update writes', () => {
  const o = { prefix: PREFIX, baselines: '.rational/baseline' };
  for (const f of [`${PREFIX}train/update.mjs`, 'rational-trains.copy', 'rational-trains.product.conf', '.github/ISSUE_TEMPLATE/autopilot-train.md', '.rational/baseline/eslint.json']) assert.ok(copyPath(f, o), f);
  for (const f of ['src/app.js', 'VERSION', 'CHANGELOG.md', '.github/ISSUE_TEMPLATE/holdings.md', '.rational/hot-files.json', 'rational-trains-other/x.mjs']) assert.ok(!copyPath(f, o), f);
  assert.ok(!copyPath(`${PREFIX}VERSION`, { prefix: null }), 'no copy, no copy update');
});

// protects: #599 the queue's decision: version (or unset) changes nothing, a bumped PR is a release, a version-less one is the copy alone
test('#599 copyUpdateCheck: null for version or a bump, the copy for a clean update, a refusal that names what is not the copy', () => {
  const off = check({ none: false });
  assert.equal(off.run(), null);
  assert.deepEqual(off.calls, [], 'with version the queue asks nothing more than before');
  assert.equal(check({ tree: { ...TREE, head: { ...TREE.head, VERSION: '1.0.0.1' } } }).run(), null);
  assert.deepEqual(check().run(), { version: '0.3.0', files: [`${PREFIX}VERSION`, 'rational-trains.copy'], prefix: PREFIX });
  assert.throws(check({ changed: [`${PREFIX}VERSION`, 'src/feature.js', 'VERSION'] }).run, (e) => e.step === 'start' && /changes 2 file\(s\) outside the copy: src\/feature\.js, VERSION: bump the version/.test(e.message));
  assert.throws(check({ tree: { ...TREE, head: { ...TREE.head, [`${PREFIX}VERSION`]: '0.1.0' } } }).run, /leaves rational-trains\/VERSION at 0\.1\.0/);
  assert.throws(check({ tree: { ...TREE, 'origin/main': { 'rational-trains.product.conf': 'RT_APP_DIR=.\n' } } }).run, /origin\/main's rational-trains\.product\.conf reads no RT_COPY_UPDATE_RELEASE, so this PR cannot make itself one/);
});

// protects: #599 a merged copy update that failed its verify is finished by the copy's own command, never --version
test('#599 stopHint of a merged copy update names the copy verification at the merge commit', () => {
  const hint = stopHint({ error: { merged: true, version: null, copy: { version: '0.3.0', sha: SHA } }, pr: 7, target: 'main' });
  assert.match(hint, new RegExp(`quality/prod-verify\\.mjs --copy-update 0\\.3\\.0 --sha ${SHA} --pr 7\``));
  assert.ok(!hint.includes('--version'), hint);
  const unread = stopHint({ error: { merged: true, version: null, sha: null, copy: { version: '0.3.0', sha: null } }, pr: 7, target: 'main' });
  assert.ok(unread.includes('--copy-update 0.3.0 --sha "$(gh pr view 7 --json mergeCommit --jq .mergeCommit.oid)" --pr 7`'), unread);
});

// protects: #755 an update's synced .claude/skills/ copies refused as product files at the start or at the merge
test("#755 a copy update carries the skill copies its sync wrote or removed, at the start and as it merges, and nothing else of .claude/", () => {
  const SKILL = `${PREFIX}skills/rt-setup/SKILL.md`;
  const tree = { ...TREE, base: { ...TREE.base, [SKILL]: 'old', [`${PREFIX}skills/rt-setup/gone.md`]: 'x' }, head: { ...TREE.head, [SKILL]: 'new', '.claude/skills/rt-setup/SKILL.md': 'new', '.claude/skills/mine/SKILL.md': 'own', '.claude/skills/rt-setup/stale.md': 'drift' } };
  const synced = [`${PREFIX}VERSION`, '.claude/skills/rt-setup/SKILL.md', '.claude/skills/rt-setup/gone.md'];
  assert.deepEqual(check({ tree, changed: synced }).run()?.files, synced);
  for (const stray of ['.claude/skills/mine/SKILL.md', '.claude/skills/rt-setup/stale.md', '.claude/skills/rt-setup/never.md', '.claude/settings.json']) {
    assert.throws(check({ tree, changed: [...synced, stray] }).run, (e) => e.step === 'start' && e.message.includes(`outside the copy: ${stray}`), stray);
  }
  const merged = fakeSh({ tree: { ...tree, HEAD: tree.head, 'origin/main': { ...tree.base, ...tree['origin/main'] } }, changed: [] }).sh;
  copyAlone(synced, { version: '0.3.0', files: synced, prefix: PREFIX }, { sh: merged, target: 'main' });
  assert.throws(() => copyAlone([...synced, '.claude/skills/mine/SKILL.md'], { version: '0.3.0', files: [], prefix: PREFIX }, { sh: merged, target: 'main' }), /outside the copy: \.claude\/skills\/mine\/SKILL\.md, as it would merge/);
  assert.throws(() => copyAlone(synced, { version: '0.3.0', files: [], prefix: PREFIX }), /outside the copy/, 'without a reader of the tree, a skill copy is not the copy');
});

// protects: #827 L3 the update's own settings write, a new skill's overrides, refused as a product file at the start and as it merges
test("#827 L3 a copy update carries the settings when the plugin's overrides are their only change; a change of the person's stays outside", () => {
  const { plugin, key } = catalog();
  const was = { model: 'opus', enabledPlugins: { [key]: true }, skillOverrides: { 'rt-setup': 'off', [`${plugin}:rt-setup`]: 'on' } };
  const now = { ...was, skillOverrides: { ...was.skillOverrides, 'brand-new': 'off', [`${plugin}:brand-new`]: 'on' } };
  const at = (/** @type {object} */ head) => ({ ...TREE, base: { ...TREE.base, [CLAUDE_SETTINGS]: JSON.stringify(was) }, head: { ...TREE.head, [CLAUDE_SETTINGS]: JSON.stringify(head) } });
  const changed = [`${PREFIX}VERSION`, CLAUDE_SETTINGS];
  assert.deepEqual(check({ tree: at(now), changed }).run()?.files, changed);
  assert.throws(check({ tree: at({ ...now, model: 'sonnet' }), changed }).run, (e) => e.step === 'start' && e.message.includes(`outside the copy: ${CLAUDE_SETTINGS}`));
  const merging = (/** @type {object} */ head) => fakeSh({ tree: { HEAD: at(head).head, 'origin/main': at(head).base }, changed: [] }).sh;
  copyAlone(changed, { version: '0.3.0', files: changed, prefix: PREFIX }, { sh: merging(now), target: 'main' });
  assert.throws(() => copyAlone(changed, { version: '0.3.0', files: [], prefix: PREFIX }, { sh: merging({ ...now, model: 'sonnet' }), target: 'main' }), /outside the copy: \.claude\/settings\.json, as it would merge/);
});

// protects: #1432 the update laying the to-do pointer refused at the start or as it merges, or a hand edit beside the pointer carried in
test('#1432 a copy update carries AGENTS.md and CLAUDE.md only as the update crossing the rule lays the pointer in them', () => {
  const entry = { 'AGENTS.md': '# Our rules\n', 'CLAUDE.md': '# Claude\n' };
  const laid = todoRuleFiles((rel) => entry[rel] ?? null);
  const at = (/** @type {Record<string, string>} */ head, [from, to] = ['0.7.32', TODO_RULE_SINCE]) => ({ ...TREE, base: { ...TREE.base, ...entry, [`${PREFIX}VERSION`]: from }, head: { ...TREE.head, ...head, [`${PREFIX}VERSION`]: to } });
  const changed = [`${PREFIX}VERSION`, 'AGENTS.md', 'CLAUDE.md'];
  assert.deepEqual(check({ tree: at(laid), changed }).run()?.files, changed);
  const edited = at({ ...laid, 'AGENTS.md': `${laid['AGENTS.md']}A hand line.\n` });
  assert.throws(check({ tree: edited, changed }).run, (e) => e.step === 'start' && e.message.includes('changes 1 file(s) outside the copy: AGENTS.md:'));
  assert.throws(check({ tree: at(laid, [TODO_RULE_SINCE, '0.7.34']), changed }).run, /outside the copy: AGENTS\.md, CLAUDE\.md:/, 'an update that does not cross the rule lays nothing');
  const merging = (/** @type {ReturnType<typeof at>} */ tree) => fakeSh({ tree: { HEAD: tree.head, 'origin/main': tree.base }, changed: [] }).sh;
  copyAlone(changed, { version: TODO_RULE_SINCE, files: changed, prefix: PREFIX }, { sh: merging(at(laid)), target: 'main' });
  assert.throws(() => copyAlone(changed, { version: TODO_RULE_SINCE, files: [], prefix: PREFIX }, { sh: merging(edited), target: 'main' }), /outside the copy: AGENTS\.md, as it would merge/);
});

// protects: #1432 the file the update's migration writes the pointer in, through a root link, refused as a product file
test('#1432 the entry files the migration writes, through either link or none, are the copy update; one more line is not', () => {
  const both = ['AGENTS.md', 'CLAUDE.md'];
  for (const [name, link, own, real] of [['no entry file', null, [], both], ['plain files', null, both, both], ['CLAUDE.md -> AGENTS.md', 'CLAUDE.md', ['AGENTS.md'], ['AGENTS.md']], ['AGENTS.md -> CLAUDE.md', 'AGENTS.md', ['CLAUDE.md'], ['CLAUDE.md']]]) {
    const repo = fs.mkdtempSync(path.join(dir, 'pointer-'));
    const home = fs.mkdtempSync(path.join(dir, 'home-'));
    const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args) => execFileSync(cmd, args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const commit = (/** @type {string} */ m) => (git(repo, 'add', '-A'), git(repo, 'commit', '-qm', m), git(repo, 'rev-parse', 'HEAD'));
    git(repo, 'init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(repo, 'rational-trains'));
    fs.writeFileSync(path.join(repo, `${PREFIX}VERSION`), '0.7.32\n');
    if (link) fs.symlinkSync(own[0], path.join(repo, link));
    for (const rel of own) fs.writeFileSync(path.join(repo, rel), `# ${rel}\n`);
    const base = commit('base');
    const written = migrateSettings({ root: repo, from: '0.7.32', to: TODO_RULE_SINCE, env: { HOME: home } }).files.filter((f) => f.endsWith('.md'));
    assert.deepEqual(written.toSorted(), real, name);
    fs.writeFileSync(path.join(repo, `${PREFIX}VERSION`), `${TODO_RULE_SINCE}\n`);
    commit('the update');
    assert.ok(written.every(todoPointerAlone(sh, { base, head: 'HEAD' })), name);
    fs.appendFileSync(path.join(repo, written[0]), 'A hand line.\n');
    commit('a hand edit');
    assert.ok(!todoPointerAlone(sh, { base, head: 'HEAD' })(written[0]), `${name}: a hand line beside the pointer`);
  }
});

// protects: #755 a product with one Pages project, whose run is named plain `Cloudflare Pages`, never verified
test('#755 a one-project run named `Cloudflare Pages` is read by its link; a named run keeps its name', () => {
  const one = (over) => CHECK({ name: 'Cloudflare Pages', details_url: 'https://dash.cloudflare.com/?to=/0123/pages/view/rational-delivery/1062a30e-aa', ...over });
  const named = [CHECK({ name: 'Cloudflare Pages: acme-app', details_url: 'https://dash.cloudflare.com/?to=/0123/pages/view/other/1' }), CHECK({ name: 'Cloudflare Pages: acme-site-github-io', conclusion: 'failure' })];
  assert.deepEqual(firstLive([one(), ...named], SHA).map((l) => l.project), ['rational-delivery', 'acme-app']);
  assert.deepEqual(buildFailed([one({ conclusion: 'failure' })], 'rational-delivery'), { link: one().details_url, conclusion: 'failure' });
  assert.equal(buildFailed(named, 'acme-site-github-io')?.conclusion, 'failure');
  assert.equal(buildFailed(named, 'other'), null, "a named run's link never renames it");
  assert.deepEqual(firstLive([one({ details_url: null })]).map((l) => l.project), ['Cloudflare Pages'], 'no link, no project to read');
});

// protects: #599 under none the update's release step writes no version, no manifest, no notes
test('#599 updateRelease with none writes nothing of a release and says so', async () => {
  const writes = [];
  const root = fs.mkdtempSync(path.join(dir, 'product-'));
  const release = { version: 'VERSION', manifest: null, changelog: 'CHANGELOG.md', client: 'release-notes.md', generate: null, generated: null, list: ['VERSION', 'CHANGELOG.md', 'release-notes.md'] };
  fs.writeFileSync(path.join(root, 'VERSION'), '1.0.0.0\n');
  const r = await updateRelease({ from: '0.1.0', to: '0.3.0', source: 'o/s', root, release, none: true, writeFile: (f) => writes.push(f) });
  assert.deepEqual([r.version, r.shown, r.copyUpdate, writes], [null, null, 'none', []]);
});

const CHECK = (over = {}) => ({ app: { slug: 'cloudflare-workers-and-pages' }, name: 'Cloudflare Pages: example-app', status: 'completed', conclusion: 'success', completed_at: '2026-11-07T10:00:00Z', details_url: 'https://dash.cloudflare.com/deploy', ...over });
const OK_COPY = () => ({ version: '0.3.0', integrity: { state: 'ok', files: 12, source: 'o/s', commit: 'c0ffee0' } });
const verify = async (over = {}) => {
  let t = 0;
  const lines = [];
  const rows = [];
  const fetched = [];
  const code = await verifyCopyUpdate(
    { version: '0.3.0', sha: SHA, pr: 7, timeoutMs: 60_000 },
    {
      copy: OK_COPY,
      target: { url: 'https://app.example.test/', proof: 'bundle' },
      project: 'example-app',
      runs: () => [CHECK()],
      fetchImpl: async (url) => (fetched.push(url), { ok: true, status: 200 }),
      sleep: async () => {
        t += 30_000;
      },
      now: () => t,
      recordImpl: async (r) => (rows.push(...r.car_events), { ok: true }),
      log: (l) => lines.push(l),
      ...over,
    },
  );
  return { code, text: lines.join('\n'), rows, fetched };
};

// protects: #599 with production: the copy at the merge, its own deployment of that commit, the page up; never the bundle, never a release row
test('#599 verifyCopyUpdate with production: copy, deployment of the merge and the page; a distinct row', async () => {
  const r = await verify();
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(r.fetched, ['https://app.example.test/'], 'the page is asked once, never its bundle');
  assert.deepEqual(r.rows.map((x) => [x.event_id, x.stage, x.detail, x.head]), [[`7:copy_update_verified:${SHA}`, 'copy_update_verified', 'copy 0.3.0', SHA]]);
  assert.match(r.text, /COPY 0\.3\.0 at aaaaaaaa: 12 files from o\/s at c0ffee0[\s\S]*DEPLOYED aaaaaaaa: example-app[\s\S]*COPY UPDATE VERIFIED/);
  const one = await verify({ runs: () => [CHECK({ name: 'Cloudflare Pages', details_url: 'https://dash.cloudflare.com/?to=/a/pages/view/example-app/1062a30e' })] });
  assert.equal(one.code, 0, `#755 one Pages project: ${one.text}`);
});

// protects: #599 no positive deployment of this commit is no verification: a build still running, another project, a failure, a page down
test('#599 verifyCopyUpdate fails without the deployment of the merge, each with the command to run again', async () => {
  const retry = `RETRY: node ${systemPrefix()}quality/prod-verify.mjs --copy-update 0.3.0 --sha ${SHA} --pr 7`;
  for (const [runs, said] of [
    [() => [CHECK({ status: 'in_progress', conclusion: null })], /NOT DEPLOYED: no example-app deployment of aaaaaaaa succeeded in 60 s/],
    [() => [CHECK({ name: 'Cloudflare Pages: another-app' })], /NOT DEPLOYED/],
    [() => [CHECK({ conclusion: 'failure' })], /DEPLOY FAILED: Cloudflare's example-app deployment of aaaaaaaa ended failure/],
    [() => [CHECK({ name: 'Cloudflare Pages', details_url: 'https://dash.cloudflare.com/?to=/a/pages/view/another-app/1' })], /NOT DEPLOYED/],
  ]) {
    const r = await verify({ runs });
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, said);
    assert.ok(r.text.includes(retry), r.text);
    assert.deepEqual(r.rows, []);
  }
  const down = await verify({ fetchImpl: async () => ({ ok: false, status: 503 }) });
  assert.equal(down.code, 1);
  assert.match(down.text, /NOT SERVED: example-app deployed aaaaaaaa .*answers 503/);
});

// protects: #599 a product with no production verifies the copy alone and reads no deployment
test('#599 verifyCopyUpdate with RT_PRODUCTION_URL=none: the copy alone, no deployment read, marked no production', async () => {
  const r = await verify({ target: null, runs: () => assert.fail('no deployment to read'), fetchImpl: async () => assert.fail('no page to load') });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /NO PRODUCTION: nothing is deployed to wait for/);
  assert.equal(r.rows[0].detail, 'copy 0.3.0: no production');
});

// protects: #599 a copy that is not the one merged, or not as recorded, is never verified
test('#599 verifyCopyUpdate refuses another version or a copy that differs from its record', async () => {
  const other = await verify({ copy: () => ({ ...OK_COPY(), version: '0.2.0' }) });
  assert.equal(other.code, 1);
  assert.match(other.text, /COPY NOT VERIFIED at aaaaaaaa: rational-trains\/VERSION reads 0\.2\.0, not 0\.3\.0/);
  const edited = await verify({ copy: () => ({ version: '0.3.0', integrity: { state: 'failed', reason: 'rational-trains.copy records no file' } }) });
  assert.equal(edited.code, 1);
  assert.match(edited.text, /COPY NOT VERIFIED at aaaaaaaa: copy integrity: FAILED, rational-trains\.copy records no file/);
});

// protects: #599 the copy is read at the exact commit from git, its record checked against that tree, not the checkout
test('#599 copyAt reads the copy at the commit and checks it against its record', () => {
  const repo = fs.mkdtempSync(path.join(dir, 'repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(repo, 'rational-trains'));
  fs.writeFileSync(path.join(repo, 'rational-trains/VERSION'), '0.3.0\n');
  fs.writeFileSync(path.join(repo, 'rational-trains/tool.mjs'), 'export {};\n');
  fs.writeFileSync(path.join(repo, 'rational-trains.copy'), formatRecord({ source: 'o/s', commit: 'c0ffee0', files: hashes(repo) }));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'copy 0.3.0');
  const good = git(repo, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'rational-trains/tool.mjs'), 'export const edited = 1;\n');
  git(repo, 'commit', '-qam', 'an edit inside the copy');
  const bad = git(repo, 'rev-parse', 'HEAD');
  const ok = copyAt(good, { root: repo });
  assert.deepEqual([ok.version, ok.integrity.state, ok.integrity.source, ok.integrity.commit], ['0.3.0', 'ok', 'o/s', 'c0ffee0']);
  const differs = copyAt(bad, { root: repo });
  assert.deepEqual([differs.integrity.state, differs.integrity.changed], ['failed', ['rational-trains/tool.mjs']]);
});
