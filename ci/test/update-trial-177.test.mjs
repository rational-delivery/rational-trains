import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ENV_FILE, PRODUCT_FILE } from '../../lib/settings.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { NAME_BRIDGE } from '../../lib/update-migrations.mjs';
import { COPY_FILE } from '../copy-integrity.mjs';
import { Refused } from '../copy-refresh.mjs';
import { artifactFiles } from '../../lib/release-names.mjs';
import { buildArtifact } from '../../train/release-artifact.mjs';
import { CHECK_DIED, checkMarks, discard, LOCAL_SETTINGS, releaseRuntime, runCommand, settingsStep, skillsStep, smokeStep, trial, trialFolder, trialOf, trialPlace, trialWorktree } from '../../train/update-trial.mjs';
import { installVerdict, pluginVersionsVerdict, SYSTEM_ISSUES } from '../../train/deployment.mjs';
import { catalog, VERSIONS_ITEM } from '../../lib/plugin-settings.mjs';
import { MANIFEST, skewLine } from '../../lib/plugin-version.mjs';
import { copySystem } from './fixtures/product.mjs';
import { commitAnswer } from './fixtures/gh-answers.mjs';

const BLANK = fileURLToPath(new URL('fixtures/blank-product', import.meta.url));
const SOURCE = 'example-owner/example-system';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-trial-177-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const CHANGELOG = (versions) => `# Changelog\n\n${versions.map((v) => `## ${v} — 2026-11-03\n\n- **Release ${v}** (#1).\n`).join('\n')}`;

const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
fs.writeFileSync(path.join(SYSTEM, 'VERSION'), '0.1.0\n');
fs.writeFileSync(path.join(SYSTEM, 'CHANGELOG.md'), CHANGELOG(['0.1.0']));
git(SYSTEM, 'init', '-q', '-b', 'main');
git(SYSTEM, 'add', '-A');
git(SYSTEM, 'commit', '-qm', '0.1.0');
git(SYSTEM, 'tag', '-a', 'v0.1.0', '-m', '0.1.0');
fs.writeFileSync(path.join(SYSTEM, 'VERSION'), '0.2.0\n');
fs.writeFileSync(path.join(SYSTEM, 'CHANGELOG.md'), CHANGELOG(['0.2.0', '0.1.0']));
git(SYSTEM, 'commit', '-qam', '0.2.0');
git(SYSTEM, 'tag', '-a', 'v0.2.0', '-m', '0.2.0');

const ORIGIN = path.join(dir, 'origin.git');
const seed = path.join(dir, 'seed');
fs.cpSync(BLANK, seed, { recursive: true });
git(seed, 'init', '-q', '-b', 'main');
const first = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/copy-refresh.mjs'), '--root', seed, '--to', 'v0.1.0', '--source', SOURCE, '--from', SYSTEM], { encoding: 'utf8' });
assert.equal(first.status, 0, first.stderr);
git(seed, 'add', '-A');
git(seed, 'commit', '-qm', 'the copy at 0.1.0');
git(dir, 'init', '-q', '--bare', '-b', 'main', ORIGIN);
git(seed, 'push', '-q', ORIGIN, 'main');

let products = 0;
const product = () => {
  const repo = path.join(dir, `case-${++products}`, 'product');
  git(dir, 'clone', '-q', ORIGIN, repo);
  return repo;
};
const versionIn = (root) => fs.readFileSync(path.join(root, SYSTEM_FOLDER, 'VERSION'), 'utf8').trim();

const SMOKE_OK = { status: 0, stdout: 'ok      gate.sh parses\nsystem smoke: ok, 7 checks\n', stderr: '' };
const stub = ({ red = () => [], smoke = SMOKE_OK } = {}) => {
  const checked = [];
  const run = (cmd, args, options) => {
    if (args[0]?.endsWith('train/deployment.mjs')) {
      const version = versionIn(args.at(-1));
      checked.push(version);
      const marks = red(version);
      return { status: marks.length ? 1 : 0, stdout: ['Deployment check (#1643): the first deployment.', '  ✅ gh logged in', ...marks.map((m) => `  ❌ ${m}`), 'n ✅'].join('\n'), stderr: '' };
    }
    if (args[0]?.endsWith('ci/system-smoke.mjs')) return smoke;
    return runCommand(cmd, args, options);
  };
  return { run, checked };
};
const tryIt = (repo, run) => trial({ repo, tag: 'v0.2.0', from: SYSTEM, run });

test('#181 a clean trial passes, its worktree on the second tag with its record, the checkouts untouched', () => {
  const repo = product();
  const s = stub();
  const r = tryIt(repo, s.run);
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.deepEqual([r.step, r.worktree, r.branch], [null, path.join(path.dirname(repo), trialFolder(repo)), 'rational-trains/v0.2.0']);
  assert.deepEqual(s.checked, ['0.1.0', '0.2.0'], 'the check runs before and after the copy is laid');
  assert.equal(versionIn(r.worktree), '0.2.0');
  assert.equal(fs.readFileSync(path.join(r.worktree, COPY_FILE), 'utf8').split('\n')[1], `commit ${git(SYSTEM, 'rev-parse', 'v0.2.0^{commit}')}`);
  assert.equal(r.refreshed?.version, '0.2.0');
  assert.match(r.lines.join('\n'), /the settings check: 0 newly ❌, 0 already ❌\n(?:the machine step, dry: .+\n)+the machine step, dry: nothing written: .+\nsystem smoke: ok, 7 checks$/);
  assert.equal(versionIn(repo), '0.1.0');
  assert.equal(git(repo, 'log', '-1', '--format=%s', 'rational-trains/v0.2.0'), 'the copy at 0.1.0', 'nothing is committed');
});

// protects: #755 an update leaving .claude/skills/ at the old copy's version beside the new copy
test("#755 the trial syncs the new copy's skills into .claude/skills/ and names each file it wrote", () => {
  const r = tryIt(product(), stub().run);
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.ok(r.skills.includes('.claude/skills/rt-setup/SKILL.md'), r.skills.join(', '));
  for (const f of r.skills) assert.equal(fs.readFileSync(path.join(r.worktree, f), 'utf8'), fs.readFileSync(path.join(r.worktree, SYSTEM_FOLDER, 'skills', f.slice('.claude/skills/'.length)), 'utf8'), f);
  assert.ok(r.lines.some((l) => l.startsWith(`the skills: ${r.skills.length} copies synced`)), r.lines.join('\n'));
  assert.deepEqual(skillsStep(dir), { ok: true, files: [], lines: [] }, 'a copy with no lib/skills.mjs syncs nothing');
});

// protects: #824 C3 a sync that died before its summary line letting the trial commit half-synced skills
test('#824 a skills sync that throws ends the trial at its skills step before the migration; out-of-step notes pass', () => {
  const root = path.join(dir, 'skills-step');
  fs.mkdirSync(path.join(root, SYSTEM_FOLDER, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(root, SYSTEM_FOLDER, 'lib', 'skills.mjs'), '');
  const died = { status: 1, stdout: '', stderr: 'file:///x/lib/skills.mjs:3\n  throw e;\n\nSyntaxError: Unexpected token } in JSON\n    at JSON.parse (<anonymous>)\n' };
  assert.deepEqual(skillsStep(root, () => died), { ok: false, files: [], lines: ['the skills sync: exit 1: SyntaxError: Unexpected token } in JSON'] });
  const notes = { status: 1, stdout: 'wrote .claude/skills/a/SKILL.md\n.claude/skills/own/SKILL.md: no source in rational-trains/skills\n1 thing out of step\n', stderr: '' };
  assert.deepEqual(skillsStep(root, () => notes), { ok: true, files: ['.claude/skills/a/SKILL.md'], lines: ['the skills: 1 copy synced to the new copy (.claude/skills/a/SKILL.md)', 'the skills (a note): .claude/skills/own/SKILL.md: no source in rational-trains/skills', 'the skills (a note): 1 thing out of step'] });
  const s = stub();
  const ran = [];
  const r = tryIt(product(), (cmd, args, options) => {
    ran.push(args[0]);
    return args[0]?.endsWith('lib/skills.mjs') ? died : s.run(cmd, args, options);
  });
  assert.deepEqual([r.ok, r.step, r.skills], [false, 'skills', []], r.lines.join('\n'));
  assert.ok(!ran.some((a) => a?.endsWith('train/update-migrate.mjs')) && !ran.some((a) => a?.endsWith('ci/system-smoke.mjs')), ran.join(', '));
});

test('#181 a check that turns ❌ stops at step 4 with its note, origin/main and the primary checkout unchanged', () => {
  const repo = product();
  const [main, head] = [git(ORIGIN, 'rev-parse', 'main'), git(repo, 'rev-parse', 'HEAD')];
  const note = 'the version line (RT_VERSION_LINE): not given: add RT_VERSION_LINE=<major>.<phase> to rational-trains.product.conf';
  const r = tryIt(repo, stub({ red: (v) => (v === '0.2.0' ? [note] : []) }).run);
  assert.deepEqual([r.ok, r.step], [false, 'settings']);
  assert.ok(r.lines.includes(`  ❌ ${note}`), r.lines.join('\n'));
  assert.deepEqual([git(ORIGIN, 'rev-parse', 'main'), git(repo, 'rev-parse', 'HEAD'), git(repo, 'status', '--porcelain'), versionIn(repo)], [main, head, '', '0.1.0']);
});

test('#181 an item ❌ before and after is listed and does not block; an unknown before blocks every ❌', () => {
  const repo = product();
  const r = tryIt(repo, stub({ red: () => ['gcloud logged in: gcloud auth login'] }).run);
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.ok(r.lines.includes('  already red, not blocking: ❌ gcloud logged in: gcloud auth login'), r.lines.join('\n'));
  const after = new Map([['gcloud logged in', 'gcloud auth login']]);
  assert.deepEqual([settingsStep(null, after).ok, settingsStep(null, after).blocking], [false, [{ label: 'gcloud logged in', note: 'gcloud auth login' }]]);
  assert.equal(settingsStep(new Map(), null).ok, false, 'a new copy with no check');
  assert.equal(checkMarks(dir), null, 'a copy with no deployment.mjs reads as unknown');
});

test('#181 a new check that dies blocks, even where the old one died too or printed a ❌ first', () => {
  const root = path.join(dir, 'dies');
  fs.mkdirSync(path.join(root, SYSTEM_FOLDER, 'train'), { recursive: true });
  fs.writeFileSync(path.join(root, SYSTEM_FOLDER, 'train/deployment.mjs'), '');
  const died = (stdout, stderr) => checkMarks(root, () => ({ status: 1, stdout, stderr }));
  const crashed = died('  ❌ gh logged in: gh auth login', 'TypeError: x\n    at f (/a/b.mjs:1:2)');
  assert.deepEqual([...crashed.keys()], ['gh logged in', CHECK_DIED]);
  const r = settingsStep(died('  ❌ gh logged in: gh auth login', 'SyntaxError: y\n    at g (/a/c.mjs:3:4)'), crashed);
  assert.deepEqual([r.ok, r.blocking.map((m) => m.label), r.already.map((m) => m.label)], [false, [CHECK_DIED], ['gh logged in']]);
});

// protects: #734 an item already ❌ whose label only had its issue citation qualified or dropped stays already red
test('#734 a renamed citation in a check label never makes an already red item newly red', () => {
  const was = ["the journal's tables carry repo (#1638)", 'the views key by repository (#1639)', 'the session hook (the primary checkout follows main, #428)', "the wizard's changes on origin/main, which the dispatcher's worktree reads (#592)"];
  const now = ["the journal's tables carry repo", 'the views key by repository', `the session hook (the primary checkout follows main, ${SYSTEM_ISSUES}#428)`, `the wizard's changes on origin/main, which the dispatcher's worktree reads (${SYSTEM_ISSUES}#592)`];
  const r = settingsStep(new Map(was.map((l) => [l, 'x'])), new Map([...now, 'gh logged in'].map((l) => [l, 'y'])));
  assert.deepEqual([r.blocking.map((m) => m.label), r.already.map((m) => m.label)], [['gh logged in'], now]);
  assert.equal(settingsStep(new Map([['the views key by repository (#1639)', 'x']]), new Map([['the views key by dataset', 'y']])).ok, false, 'another label still blocks');
});

// protects: #909 C7/L6 a user-scope plugin behind the copy the trial lays blocking every update, with no way round
test("#909 the update's own plugin skew never blocks the trial; any other newly red item still does", () => {
  const skewed = `${VERSIONS_ITEM}: ${skewLine('0.1.0', '0.2.0')}`;
  const r = tryIt(product(), stub({ red: (v) => (v === '0.2.0' ? [skewed] : []) }).run);
  assert.deepEqual([r.ok, r.step], [true, null], r.lines.join('\n'));
  assert.ok(r.lines.includes(`  the update's own skew, not blocking: ❌ ${skewed}`), r.lines.join('\n'));
  const blocked = tryIt(product(), stub({ red: (v) => (v === '0.2.0' ? [skewed, 'gh logged in: gh auth login'] : []) }).run);
  assert.deepEqual([blocked.ok, blocked.step], [false, 'settings'], blocked.lines.join('\n'));
  const step = (/** @type {string} */ note, before = new Map()) => settingsStep(before, new Map([[VERSIONS_ITEM, note]]));
  assert.deepEqual([step(skewLine('0.7.9', '0.7.10')).ok, step(skewLine('0.7.9', '0.7.10'), null).ok], [true, true], 'numbers, never text; an unknown before too');
  assert.equal(step(skewLine('0.7.23', '0.7.22')).ok, false, 'the plugin ahead of the new copy');
  const pin = (/** @type {string} */ plugin, /** @type {string} */ release) => `the plugin is ${plugin} and this product's pin ${release}: update the plugin to the pin`;
  assert.deepEqual([step(pin('0.7.9', '0.7.10')).ok, step(pin('0.7.23', '0.7.22')).ok], [true, false], "a pinned product's words, the same rule");
  assert.equal(settingsStep(new Map(), new Map([[VERSIONS_ITEM, pin('0.7.23', '0.7.22')]]), { down: true }).ok, true, "and a rollback's own skew");
  assert.equal(step("the plugin's version is not read (x is missing): reinstall the plugin (`/plugin`)").ok, false, 'a version not read');
  assert.equal(settingsStep(new Map(), new Map([['gh logged in', skewLine('0.1.0', '0.2.0')]])).ok, false, 'the same words under another item');
});

// protects: #936 every activation of a newer release refused where the session hook is on, its copy laid only by the machine step after the check
test("#936 the hook's copy one release behind the new copy never blocks; another lack beside it, or a copy ahead, still does", () => {
  const label = `the session hook (the primary checkout follows main, ${SYSTEM_ISSUES}#428)`;
  const step = (/** @type {string} */ lacks) => settingsStep(new Map(), new Map([[label, `not installed as it should be (${lacks}): node rational-trains/train/setup/wizard.mjs --only machine-install`]]));
  const r = step('its copy is 0.7.9, older than 0.7.10');
  assert.deepEqual([r.ok, r.skew.length], [true, 1], r.lines.join('\n'));
  assert.equal(step('no copy in /h/.rational-trains/session-hook; its copy is 0.7.9, older than 0.7.10').ok, false, 'no copy at all');
  assert.equal(step('its copy is 0.7.9, older than 0.7.10; no entry in /h/.claude/settings.json').ok, false, 'an entry missing');
  assert.equal(step('its copy is 0.7.10, older than 0.7.9').ok, false, 'numbers, never text');
});

// protects: #909 C7/L6 the new copy's check, run on the trial branch, reading the plugin behind it as red
test("#909 the check's plugin item on an update's trial: the copy ahead is not red, the plugin ahead still is, one listing", () => {
  const root = path.join(dir, 'skew-909');
  fs.mkdirSync(path.join(root, SYSTEM_FOLDER), { recursive: true });
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude/settings.json'), JSON.stringify({ enabledPlugins: { [catalog().key]: true } }));
  fs.writeFileSync(path.join(root, SYSTEM_FOLDER, 'VERSION'), '0.2.0\n');
  fs.writeFileSync(path.join(root, COPY_FILE), `source ${SOURCE}\n`);
  let listings = 0;
  const at = (/** @type {string} */ version) => {
    const plugin = path.join(dir, `plugin-${version}`);
    fs.mkdirSync(path.join(plugin, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(plugin, MANIFEST), JSON.stringify({ version }));
    return () => (listings++, { status: 0, stdout: JSON.stringify([{ id: catalog().key, scope: 'user', enabled: true, installPath: plugin }]), stderr: '' });
  };
  assert.deepEqual(pluginVersionsVerdict(root, { list: at('0.1.0'), trial: true }), { ok: null, note: "an update's trial: the copy is 0.2.0 and the plugin 0.1.0, which follows it once the update merges" });
  assert.equal(listings, 1);
  assert.deepEqual(pluginVersionsVerdict(root, { list: at('0.1.0') }), { ok: false, note: skewLine('0.1.0', '0.2.0') }, 'outside a trial it stays red');
  listings = 0;
  assert.deepEqual(pluginVersionsVerdict(root, { list: at('0.3.0'), trial: true }), { ok: false, note: skewLine('0.3.0', '0.2.0') });
  assert.equal(listings, 1, 'one listing read twice');
  assert.equal(pluginVersionsVerdict(root, { list: at('0.2.0'), trial: true }).ok, true);
});

test('#181 a failing smoke stops at step 5 with its FAILED lines', () => {
  const smoke = { status: 1, stdout: 'ok      gate.sh parses\nFAILED  imports rational-trains/train/dispatch.mjs (exit 1: boom)\nsystem smoke: FAILED, 1 of 7 checks\n', stderr: '' };
  const r = tryIt(product(), stub({ smoke }).run);
  assert.deepEqual([r.ok, r.step], [false, 'smoke']);
  assert.ok(r.lines.includes('FAILED  imports rational-trains/train/dispatch.mjs (exit 1: boom)'), r.lines.join('\n'));
});

// protects: a lockfile-free 0.7.17 product whose update stopped at the queue, after its PR (#663)
test("#663 each install refusal the new check brings stops the trial at step 4, before any PR, naming the line to add", () => {
  const roots = [BLANK, path.join(dir, 'both-locks')];
  fs.cpSync(BLANK, roots[1], { recursive: true });
  for (const f of ['pnpm-lock.yaml', 'package-lock.json']) fs.writeFileSync(path.join(roots[1], f), '');
  const refusals = [installVerdict(roots[0], null), installVerdict(roots[1], null), installVerdict(BLANK, 'make deps')];
  assert.match(refusals[0].note ?? '', /Set RT_INSTALL_COMMAND in rational-trains\.product\.conf \(or none.*wizard\.mjs --only product asks it$/);
  for (const v of refusals) {
    assert.equal(v.ok, false, v.note);
    const repo = product();
    const main = git(ORIGIN, 'rev-parse', 'main');
    const mark = `the product's install (RT_INSTALL_COMMAND): ${v.note}`;
    const r = tryIt(repo, stub({ red: (version) => (version === '0.2.0' ? [mark] : []) }).run);
    assert.deepEqual([r.ok, r.step], [false, 'settings'], r.lines.join('\n'));
    assert.ok(r.lines.includes(`  ❌ ${mark}`), r.lines.join('\n'));
    assert.deepEqual([git(ORIGIN, 'rev-parse', 'main'), git(ORIGIN, 'branch', '--list', 'rational-trains/*')], [main, ''], 'nothing pushed, so no PR');
  }
});

// protects: a release's renamed key turning the trial's check red, or a failed migration leaving a half-migrated trial
test("#561 the new copy's migration runs between the refresh and the check, which alone reads its folder; a failure is its own step", () => {
  const migrate = (said) => {
    const s = stub();
    const seen = [];
    const run = (cmd, args, options) => {
      if (args[0]?.endsWith('train/update-migrate.mjs')) return (seen.push(['migrate', args.slice(1), versionIn(options.cwd)]), { status: said.ok ? 0 : 1, stdout: `${JSON.stringify(said)}\n`, stderr: '' });
      if (args[0]?.endsWith('train/deployment.mjs')) seen.push(['check', options.env[LOCAL_SETTINGS] ?? null]);
      return s.run(cmd, args, options);
    };
    return { run, seen };
  };
  const view = path.join(dir, 'migrated-view');
  const ok = migrate({ ok: true, files: ['rational-trains.product.conf'], steps: ['rational-trains.product.conf: 0.2.0 RT_A → RT_B'], localDir: view });
  const r = trial({ repo: product(), tag: 'v0.2.0', from: SYSTEM, since: '0.0.5', run: ok.run });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.deepEqual(ok.seen, [['check', null], ['migrate', ['--settings', '--root', r.worktree, '--from', '0.0.5', '--to', '0.2.0'], '0.2.0'], ['check', view]]);
  assert.deepEqual(r.migrated, { files: ['rational-trains.product.conf'], localDir: view });
  assert.ok(r.lines.includes('the settings migration: rational-trains.product.conf: 0.2.0 RT_A → RT_B'), r.lines.join('\n'));
  assert.ok(r.lines.includes('the machine step, dry: skipped: the new copy has no dry machine step'), r.lines.join('\n'));

  const dry = { ok: false, files: [], steps: [], localDir: null, machine: { ok: false, lines: ['not a system folder, nothing installed: train/notify.sh missing'], why: 'the watchdog: not a system folder' } };
  const stopped = trial({ repo: product(), tag: 'v0.2.0', from: SYSTEM, run: migrate(dry).run });
  assert.deepEqual([stopped.ok, stopped.step], [false, 'machine'], stopped.lines.join('\n'));
  assert.ok(stopped.lines.includes('the machine step, dry: FAILED: the watchdog: not a system folder') && !stopped.lines.some((l) => l.startsWith('system smoke')), stopped.lines.join('\n'));

  const repo = product();
  const [main, head] = [git(ORIGIN, 'rev-parse', 'main'), git(repo, 'rev-parse', 'HEAD')];
  const failed = trial({ repo, tag: 'v0.2.0', from: SYSTEM, run: migrate({ ok: false, why: 'rational-trains.env, lines 2 and 1: RT_B and RT_A, its old name, are both set' }).run });
  assert.deepEqual([failed.ok, failed.step], [false, 'migrate']);
  assert.equal(failed.lines.at(-1), 'the settings migration: rational-trains.env, lines 2 and 1: RT_B and RT_A, its old name, are both set');
  assert.deepEqual([git(ORIGIN, 'rev-parse', 'main'), git(repo, 'rev-parse', 'HEAD'), git(repo, 'status', '--porcelain')], [main, head, '']);
});

// protects: #1415 G1 a rollback trial whose older loader meets the product file's RT_SYSTEM_NAME, or that writes over a name of the machine's own
test('#1415 a rollback trial below the bridge takes RT_SYSTEM_NAME out of the product file, for its PR, and into its own env file above the project part, unless a local file names one', () => {
  const origin = path.join(dir, 'named.git');
  git(dir, 'clone', '-q', '--bare', ORIGIN, origin);
  const tree = path.join(dir, 'named-seed');
  git(dir, 'clone', '-q', origin, tree);
  fs.appendFileSync(path.join(tree, PRODUCT_FILE), 'RT_SYSTEM_NAME=Shop trains\n');
  git(tree, 'commit', '-qam', 'the name');
  git(tree, 'push', '-q', 'origin', 'main');
  const home = fs.mkdtempSync(path.join(dir, 'named-home-'));
  const down = (/** @type {string} */ envText, local = '') => {
    const repo = path.join(dir, `case-${++products}`, 'product');
    git(dir, 'clone', '-q', origin, repo);
    fs.writeFileSync(path.join(repo, ENV_FILE), envText);
    fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), `${ENV_FILE}\n`);
    fs.mkdirSync(path.join(home, '.config', 'rt-train'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'rt-train', 'dispatch.env'), local);
    const r = trial({ repo, tag: 'v0.1.0', from: SYSTEM, since: NAME_BRIDGE, run: stub().run, env: { HOME: home } });
    const read = (/** @type {string} */ f) => (fs.existsSync(path.join(r.worktree, f)) ? fs.readFileSync(path.join(r.worktree, f), 'utf8') : null);
    const out = { ok: r.ok, files: r.migrated.files, conf: /RT_SYSTEM_NAME/.test(String(read(PRODUCT_FILE))), env: read(ENV_FILE), live: fs.readFileSync(path.join(repo, ENV_FILE), 'utf8'), lines: r.lines.join('\n') };
    discard({ repo, worktree: r.worktree, branch: r.branch });
    return out;
  };
  const project = 'RT_GCP_PROJECT=none\n# ---- project ----\nMY_APP_FLAG=on\n';
  const named = down(project);
  assert.deepEqual([named.ok, named.files, named.conf, named.env, named.live], [true, [PRODUCT_FILE], false, "RT_GCP_PROJECT=none\nRT_SYSTEM_NAME='Shop trains'\n# ---- project ----\nMY_APP_FLAG=on\n", project], named.lines);
  assert.match(named.lines, /^the rollback's bridge \(0\.7\.35\): RT_SYSTEM_NAME out of rational-trains\.product\.conf, whose line the release's loader refuses; the PR carries that$/m);
  for (const [envText, local] of [['RT_SYSTEM_NAME=Mine\n', ''], ['RT_GCP_PROJECT=none\n', 'RT_SYSTEM_NAME=Mine\n']]) {
    const own = down(envText, local);
    assert.deepEqual([own.ok, own.files, own.conf, own.env, own.live], [true, [PRODUCT_FILE], false, null, envText], `a name of the machine's own stays, and no env file is written: ${own.lines}`);
  }
});

test("#181 an earlier trial's folder or branch is refused with the commands that remove what is there, and kept", () => {
  const repo = product();
  const folder = path.join(path.dirname(repo), trialFolder(repo));
  fs.mkdirSync(folder);
  const r = tryIt(repo, stub().run);
  assert.deepEqual([r.ok, r.step], [false, 'worktree']);
  assert.equal(r.lines[0], `the folder ${folder} from an earlier trial: remove them, then run the trial again\n  git -C ${repo} worktree remove --force ${folder}`);
  assert.ok(fs.existsSync(folder));
  fs.rmdirSync(folder);
  git(repo, 'branch', 'rational-trains/v0.2.0');
  assert.equal(tryIt(repo, stub().run).lines[0], `the branch rational-trains/v0.2.0 from an earlier trial: remove them, then run the trial again\n  git -C ${repo} branch -D rational-trains/v0.2.0`);
  assert.equal(fs.existsSync(folder), false);
});

// protects: #683 a trial an older update left in the shared folder refused with commands that cannot run
test('#683 a trial left in the shared folder is refused with the commands that name it; another repository\'s is not ours', () => {
  const repo = product();
  const shared = path.join(path.dirname(repo), 'rational-trains-update');
  git(repo, 'worktree', 'add', '-q', '-b', 'rational-trains/v0.2.0', shared, 'origin/main');
  const r = tryIt(repo, stub().run);
  assert.equal(r.lines[0], `the folder ${shared} and the branch rational-trains/v0.2.0 from an earlier trial: remove them, then run the trial again\n  git -C ${repo} worktree remove --force ${shared}\n  git -C ${repo} branch -D rational-trains/v0.2.0`);
  const other = product();
  assert.equal(trialOf({ ...trialPlace({ repo: other, version: '0.2.0' }), was: [shared] }), null);
});

// protects: #727 a trial under a non-ASCII or spaced path is found, so update.mjs --machine still reads its PR's state
test('#727 a trial folder under a non-ASCII path with a space is found by its listing', () => {
  const repo = path.join(dir, 'Łukasz Ü', 'product');
  git(dir, 'clone', '-q', ORIGIN, repo);
  const place = trialPlace({ repo, version: '0.2.0' });
  git(repo, 'worktree', 'add', '-q', '-b', place.branch, place.worktree, 'origin/main');
  assert.equal(trialOf(place), place.worktree);
});

test('#252 a single-branch clone, whose fetch refspec leaves out main, still starts the trial from the latest origin/main', () => {
  const origin = path.join(dir, 'single-branch.git');
  git(dir, 'clone', '-q', '--bare', ORIGIN, origin);
  const repo = path.join(dir, 'single-branch');
  git(dir, 'clone', '-q', origin, repo);
  git(repo, 'config', 'remote.origin.fetch', '+refs/heads/other:refs/remotes/origin/other');
  const ahead = path.join(dir, 'single-branch-ahead');
  git(dir, 'clone', '-q', origin, ahead);
  git(ahead, 'commit', '-q', '--allow-empty', '-m', 'main moves on');
  git(ahead, 'push', '-q', 'origin', 'main');
  const place = trialWorktree({ repo, version: '0.2.0' });
  assert.equal(git(place.worktree, 'rev-parse', 'HEAD'), git(origin, 'rev-parse', 'main'));
});

test("#252 the trial's check and smoke run with RT_PRODUCT_ROOT on the trial copy, not on the product's checkout", (t) => {
  const root = path.join(dir, 'inherited-root');
  const prefixed = `import { systemPrefix } from '../lib/system-root.mjs';\nsystemPrefix();\nconsole.log('system smoke: ok, 1 check');\n`;
  const own = ['lib/release.mjs', 'lib/pin.mjs', 'lib/system-root.mjs'].map((rel) => [rel, fs.readFileSync(path.join(systemRoot(), rel), 'utf8')]);
  for (const [rel, text] of [...own, ['train/deployment.mjs', prefixed], ['ci/system-smoke.mjs', prefixed]]) {
    fs.mkdirSync(path.dirname(path.join(root, SYSTEM_FOLDER, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, SYSTEM_FOLDER, rel), text);
  }
  const was = process.env.RT_PRODUCT_ROOT;
  process.env.RT_PRODUCT_ROOT = systemRoot();
  t.after(() => (was === undefined ? delete process.env.RT_PRODUCT_ROOT : (process.env.RT_PRODUCT_ROOT = was)));
  assert.deepEqual([...(checkMarks(root) ?? [])], []);
  assert.deepEqual(smokeStep(root), { ok: true, lines: ['system smoke: ok, 1 check'] });
});

// protects: #683 two products beside each other sharing one trial folder
test("#683 each deployment's trial folder is its own: the first's by its checkout's name, a dotted one too", () => {
  assert.deepEqual([trialFolder('/x/example-org.github.io'), trialFolder('/x/rational-delivery'), trialFolder('/x/a', 'rt-mac')], ['rational-trains-update-example-org.github.io', 'rational-trains-update-rational-delivery', 'rational-trains-update-rt-mac']);
});

// protects: an update's runtime check or trial reading the tag through git where the release's artifact is there to check
test("#944 the update's runtime check and its trial install the release's artifact through gh; a tampered one stops both, nothing laid", () => {
  const store = path.join(dir, 'releases-944');
  const built = buildArtifact({ tag: 'v0.2.0', out: path.join(store, 'v0.2.0'), from: SYSTEM });
  const gh = (args) => {
    if (args[0] === 'api') return commitAnswer(git(SYSTEM, 'rev-parse', 'v0.2.0^{commit}'));
    const at = path.join(store, args[2]);
    if (args[1] === 'view') return JSON.stringify({ isDraft: false, assets: fs.readdirSync(at).map((name) => ({ name })) });
    for (const name of artifactFiles('0.2.0')) fs.copyFileSync(path.join(at, name), path.join(args[args.indexOf('--dir') + 1], name));
    return '';
  };
  assert.equal(releaseRuntime({ tag: 'v0.2.0', source: SOURCE, gh }).ok, true);
  const r = trial({ repo: product(), tag: 'v0.2.0', gh, run: stub().run });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.ok(r.lines.some((l) => l.includes(`(${SOURCE} v0.2.0 at `) && l.includes(`, artifact sha256:${built.digest}): `)), r.lines.join('\n'));
  assert.equal(versionIn(r.worktree), '0.2.0');

  fs.appendFileSync(path.join(store, 'v0.2.0', artifactFiles('0.2.0')[0]), 'x');
  assert.throws(() => releaseRuntime({ tag: 'v0.2.0', source: SOURCE, gh }), (e) => e instanceof Refused && /does not match its artifact/.test(e.message));
  const tampered = trial({ repo: product(), tag: 'v0.2.0', gh, run: stub().run });
  assert.deepEqual([tampered.ok, tampered.step, tampered.refused, versionIn(tampered.worktree)], [false, 'refresh', true, '0.1.0'], tampered.lines.join('\n'));
});

test('#181 discard leaves no worktree and no branch; a branch is refused', () => {
  const repo = product();
  const r = tryIt(repo, stub().run);
  const d = discard({ repo, worktree: r.worktree, branch: r.branch });
  assert.equal(d.ok, true, d.lines.join('\n'));
  assert.equal(fs.existsSync(r.worktree), false);
  assert.doesNotMatch(git(repo, 'worktree', 'list'), new RegExp(trialFolder(repo)));
  assert.equal(git(repo, 'branch', '--list', r.branch), '');
  assert.throws(() => trial({ repo, tag: 'main' }), Refused);
});
