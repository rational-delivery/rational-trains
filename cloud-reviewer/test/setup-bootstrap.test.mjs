import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { copySystem, limitTools, runNode, withPath } from '../../ci/test/fixtures/product.mjs';
import { OLD_PRODUCT_LABEL } from '../../lib/product.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { isProductLabel, loadSettings, parseEnvFile } from '../../lib/settings.mjs';
import { step as productStep } from '../../train/setup/steps/40-product.mjs';
import { argvOf, CHANGELOG_START, fetchFailure, labelled, main, NO_IDENTITY, PRIVATE, productVersion, proposedLabel, sideLabel, STARTER_CONF, withoutUserinfo } from '../../train/setup/bootstrap.mjs';
import { TEMPLATE_DIR, TEMPLATES } from '../../lib/issue-templates.mjs';
import { catalog, CLAUDE_SETTINGS, readClaudeSettings, skillsIn, unruled } from '../../lib/plugin-settings.mjs';
import { fingerprint, MANIFEST, readManifest } from '../../train/setup/templates.mjs';

const SOURCE = 'example-owner/example-system';
const PRODUCT_REPO = 'example-owner/example-product';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-bootstrap-'));
const limits = limitTools(path.join(dir, 'bin'));
process.env.PATH = limits.PATH;
after(() => {
  const reached = limits.reached();
  fs.rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(reached, []);
});

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
};

const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
write(SYSTEM, { VERSION: '0.1.0\n', 'CHANGELOG.md': `${CHANGELOG_START}\n## 0.1.0 — 2026-11-01\n\n- **First** (#1).\n` });
const OLD = `labels: ${OLD_PRODUCT_LABEL}\nan old train\n`;
const manifest = readManifest(SYSTEM);
for (const t of TEMPLATES) manifest[t].released[fingerprint(OLD)] = '0.7.8';
write(SYSTEM, { [MANIFEST]: JSON.stringify(Object.fromEntries(TEMPLATES.map((t) => [t, { released: manifest[t].released }]))) });
git(SYSTEM, 'init', '-q', '-b', 'main');
git(SYSTEM, 'add', '-A');
git(SYSTEM, 'commit', '-qm', '0.1.0');
git(SYSTEM, 'tag', '-a', 'v0.1.0', '-m', '0.1.0');

function product(files = {}, origin = `https://github.com/${PRODUCT_REPO}.git`) {
  const root = fs.mkdtempSync(path.join(dir, 'product-'));
  write(root, { 'app.js': 'product\n', ...files });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@t');
  if (origin) git(root, 'remote', 'add', 'origin', origin);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'the product');
  return root;
}

function fakeIo({ labels = '[{"name":"P1"}]', milestones = '0' } = {}) {
  const said = [];
  const gh = [];
  const ran = [];
  const io = {
    say: (line) => said.push(line),
    gh: (args) => (gh.push(args), args[0] === 'label' ? labels : args.some((x) => String(x).includes('milestones')) ? milestones : ''),
    tty: false,
    ask: async () => assert.fail('asked without a terminal'),
    run: (file, args) => (ran.push([file, ...args]), { status: 0 }),
  };
  return { io, said, gh, ran, text: () => said.join('\n') };
}

const bootstrap = (root, fake, ...args) => main(['--root', root, '--source', SOURCE, '--from', SYSTEM, '--to', 'v0.1.0', ...args], { io: fake.io });

const snapshot = (root) => ({
  files: Object.fromEntries(
    fs
      .readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && !path.relative(root, e.parentPath).split(path.sep).includes('.git'))
      .map((e) => [path.relative(root, path.join(e.parentPath, e.name)), fs.readFileSync(path.join(e.parentPath, e.name), 'utf8')]),
  ),
  refs: git(root, 'for-each-ref'),
  head: git(root, 'rev-parse', '--symbolic-full-name', 'HEAD'),
  commit: git(root, 'rev-parse', 'HEAD'),
  status: git(root, 'status', '--porcelain'),
});

test('a first copy is one commit on its own branch, with the copy, the skills, the templates and the product files', async () => {
  const root = product();
  const fake = fakeIo();
  assert.equal(await bootstrap(root, fake), 0, fake.text());
  assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD'), 'rational-trains/install-v0.1.0');
  assert.equal(git(root, 'rev-list', '--count', 'main..HEAD'), '1');
  assert.equal(git(root, 'status', '--porcelain'), '');
  const committed = git(root, 'diff', '--name-only', 'main', 'HEAD').split('\n');
  for (const rel of ['rational-trains/VERSION', 'rational-trains.copy', '.claude/skills/rt-setup/SKILL.md', '.gitignore', '.prettierignore', 'rational-trains.product.conf', 'VERSION', 'CHANGELOG.md', ...TEMPLATES.map((t) => `${TEMPLATE_DIR}/${t}`)]) assert.ok(committed.includes(rel), rel);
  assert.ok(!committed.includes('app.js'));
  for (const t of TEMPLATES.filter((t) => t !== 'train-close-out.md')) assert.ok(fs.readFileSync(path.join(root, TEMPLATE_DIR, t)).equals(fs.readFileSync(path.join(systemRoot(), TEMPLATE_DIR, t))));
  const closeOut = fs.readFileSync(path.join(root, TEMPLATE_DIR, 'train-close-out.md'), 'utf8');
  assert.match(closeOut, /^labels: example-product$/m);
  assert.match(closeOut, /--label <P1\|P2\|P3> --label example-product`/);
  assert.equal(closeOut, labelled(fs.readFileSync(path.join(systemRoot(), TEMPLATE_DIR, 'train-close-out.md'), 'utf8'), 'example-product'), "its side label and 2c differ");
  assert.doesNotMatch(closeOut, /--release-check/, '#1100: a product files no system release check');
  assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), 'rational-trains.env\n.claude/worktrees/\n');
  // protects: the printed gh pr create carries --title and --body, so it runs without a TTY (#652)
  assert.match(fake.text(), /^  gh pr create --repo \S+ --head rational-trains\/install-v0\.1\.0 --title "Rational Trains v0\.1\.0" --body "[^"]+"$/m);
  assert.equal(fs.readFileSync(path.join(root, '.prettierignore'), 'utf8'), 'rational-trains/\n', "the product's Prettier never formats the copy (#404)");
  assert.equal(fs.readFileSync(path.join(root, 'rational-trains.product.conf'), 'utf8'), `${STARTER_CONF}RT_PRODUCT_LABEL=example-product\n`, "the repository's name is its side label (rt#70)");
  assert.equal(fs.readFileSync(path.join(root, 'VERSION'), 'utf8'), '0.0.0\n');
  assert.match(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), /^# Changelog\n\n<!-- new entries go directly below this line -->\n$/);
  const checked = runNode([path.join(root, 'rational-trains/ci/copy-integrity.mjs'), '--check', '--root', root]);
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.match(fake.text(), /git -C .* push -u origin rational-trains\/install-v0\.1\.0/);
  assert.match(fake.text(), /run \/rt-setup/);
  // protects: a checkout left on the merged install branch, where the wizard's commit needs a second pull request (#656)
  assert.match(fake.text(), /--body "[^"]+"\n {2}merge it into main [^\n]+\n {2}git -C \S+ checkout main\n {2}git -C \S+ pull --ff-only origin main\n {2}then open claude/);
});

// protects: a product whose settings enable the plugin before its first copy lists each skill once from that commit on
test('#763 a product that enables the plugin before bootstrap gets the overrides in the first copy, its own keys kept', async () => {
  const cat = catalog(SYSTEM);
  const root = product({ [CLAUDE_SETTINGS]: JSON.stringify({ enabledPlugins: { [cat.key]: true }, model: 'opus' }) });
  const fake = fakeIo();
  assert.equal(await bootstrap(root, fake), 0, fake.text());
  assert.ok(git(root, 'diff', '--name-only', 'main', 'HEAD').split('\n').includes(CLAUDE_SETTINGS));
  const value = readClaudeSettings(root);
  assert.equal(value?.model, 'opus');
  assert.deepEqual(unruled(value, skillsIn(SYSTEM), cat), []);
});

test('no label is made without a yes, and the commands name the product, never the system', async () => {
  const root = product();
  const fake = fakeIo();
  assert.equal(await bootstrap(root, fake), 0, fake.text());
  assert.deepEqual(fake.ran, []);
  const lines = fake.said.filter((l) => l.startsWith('gh '));
  assert.ok(lines.length >= 2 && lines.every((l) => l.includes(`--repo ${PRODUCT_REPO}`) || l.includes(`repos/${PRODUCT_REPO}/milestones`)), lines.join('\n'));
  assert.ok(!lines.some((l) => l.includes('"P1"')));
  assert.ok(lines.some((l) => l.endsWith('/milestones -f title="Phase 1" --silent')), lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('gh label create "example-product" ')) && !lines.some((l) => l.includes(`"${OLD_PRODUCT_LABEL}"`)), lines.join('\n'));
  assert.ok(fake.gh.every((args) => args.join(' ').includes(PRODUCT_REPO)));
  assert.match(fake.text(), /Not run: they wait for your yes/);
});

// protects: an older release's templates replaced, labelled, from the fetched release; a hand-edited one kept and named
test("a template an older release laid is replaced by the release's, a hand-edited one is kept", async () => {
  const root = product({ 'rational-trains.product.conf': 'RT_PRODUCT_LABEL=shop\n', [`${TEMPLATE_DIR}/autopilot-train.md`]: OLD.replace(OLD_PRODUCT_LABEL, 'shop'), [`${TEMPLATE_DIR}/ambulance-train.md`]: OLD, [`${TEMPLATE_DIR}/train-close-out.md`]: 'ours\n' });
  const fake = fakeIo();
  assert.equal(await bootstrap(root, fake), 0, fake.text());
  for (const t of ['autopilot-train.md', 'ambulance-train.md']) {
    assert.equal(fs.readFileSync(path.join(root, TEMPLATE_DIR, t), 'utf8'), labelled(manifest[t].text, 'shop'), t);
    assert.match(fake.text(), new RegExp(`\\+ \\.github/ISSUE_TEMPLATE/${t}: v0\\.7\\.8's template, replaced`));
  }
  assert.equal(fs.readFileSync(path.join(root, TEMPLATE_DIR, 'train-close-out.md'), 'utf8'), 'ours\n');
  assert.match(fake.text(), /! \.github\/ISSUE_TEMPLATE\/train-close-out\.md: the product's own/);
});

test("the product's own VERSION, CHANGELOG.md and a differing template are kept byte for byte; --yes labels makes them", async () => {
  const own = { VERSION: '4.5.6.7\n', 'CHANGELOG.md': 'mine\r\n', [`${TEMPLATE_DIR}/autopilot-train.md`]: 'our own train\n', '.gitignore': 'node_modules', '.prettierignore': 'dist\n/rational-trains/\n' };
  const root = product(own);
  const fake = fakeIo();
  assert.equal(await bootstrap(root, fake, '--yes', 'labels'), 0, fake.text());
  for (const [rel, text] of Object.entries(own).filter(([rel]) => rel !== '.gitignore')) assert.equal(fs.readFileSync(path.join(root, rel), 'utf8'), text, rel);
  assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), 'node_modules\nrational-trains.env\n.claude/worktrees/\n');
  assert.doesNotMatch(fake.text(), /\.prettierignore/, 'one that leaves the folder out already is kept as it is');
  assert.match(fake.text(), /! \.github\/ISSUE_TEMPLATE\/autopilot-train\.md: the product's own \(no release has it\): kept, never overwritten; its diff: node rational-trains\/train\/setup\/templates\.mjs --show autopilot-train\.md/);
  assert.ok(fake.ran.length >= 2 && fake.ran.every(([file, ...args]) => file === 'gh' && args.join(' ').includes(PRODUCT_REPO)));
  assert.deepEqual(fake.ran.at(-1), ['gh', 'api', `repos/${PRODUCT_REPO}/milestones`, '-f', 'title=Phase 1', '--silent']);
  assert.equal(fake.said.filter((l) => l.startsWith('made: ')).length, fake.ran.length, fake.text());
});

// protects: a label that failed after the commit read as "nothing kept", the branch and its Next lines dropped (#822 C17)
test('#822 C17 a label not made after the commit exits 3: the commit kept, its Next lines said', async () => {
  const root = product();
  const fake = fakeIo();
  fake.io.run = (file, args) => (fake.ran.push([file, ...args]), { status: 1 });
  assert.equal(await bootstrap(root, fake, '--yes', 'labels'), 3, fake.text());
  assert.match(fake.text(), /^committed on rational-trains\/install-v0\.1\.0: [0-9a-f]+$/m);
  assert.match(fake.text(), /^❌ failed: gh /m);
  assert.match(fake.text(), /^Next:\n {2}git -C \S+ push -u origin rational-trains\/install-v0\.1\.0$/m);
  assert.equal(git(root, 'rev-list', '--count', 'main..rational-trains/install-v0.1.0'), '1');
  const skill = fs.readFileSync(path.join(systemRoot(), 'skills/rt-setup/SKILL.md'), 'utf8');
  assert.match(skill, /Exit 1 kept nothing: [^\n]*Exit 3 kept the commit/);
});

test('a dirty tree, an old copy, a non-GitHub origin, the system itself and a folder that is no checkout are refused, nothing written', async () => {
  const cases = {
    dirty: () => {
      const root = product();
      write(root, { 'app.js': 'edited\n' });
      return root;
    },
    installed: () => product({ 'rational-trains/VERSION': '0.0.1\n' }),
    'not GitHub': () => product({}, 'https://gitlab.com/example-owner/example-product.git'),
    'no origin': () => product({}, null),
    'the system': () => product({}, `git@github.com:${SOURCE}.git`),
    'an untracked file git status hides': () => {
      const root = product();
      git(root, 'config', 'status.showUntrackedFiles', 'no');
      write(root, { 'notes/today.txt': 'mine\n' });
      return root;
    },
    'no checkout': () => fs.mkdtempSync(path.join(dir, 'plain-')),
    'a subfolder': () => {
      const root = product({ 'sub/x.js': 'x\n' });
      return path.join(root, 'sub');
    },
    'a .prettierignore its git ignores': () => product({ '.gitignore': '.prettierignore\n' }),
  };
  for (const [name, make] of Object.entries(cases)) {
    const root = make();
    const before = fs.existsSync(path.join(root, '.git')) ? snapshot(root) : fs.readdirSync(root);
    const fake = fakeIo();
    assert.equal(await bootstrap(root, fake), 2, `${name}: ${fake.text()}`);
    assert.match(fake.text(), /refused, nothing written/, name);
    assert.deepEqual(fs.existsSync(path.join(root, '.git')) ? snapshot(root) : fs.readdirSync(root), before, name);
    assert.deepEqual(fake.gh, [], name);
  }
});

test('--dry-run prints the plan and writes nothing', async () => {
  const root = product({ 'package.json': '{"version":"2.3.4-beta.1"}\n' });
  const before = snapshot(root);
  const fake = fakeIo();
  assert.equal(await bootstrap(root, fake, '--dry-run'), 0, fake.text());
  assert.deepEqual(snapshot(root), before);
  assert.match(fake.text(), /one commit on rational-trains\/install-v0\.1\.0/);
  assert.match(fake.text(), /\+ VERSION: 2\.3\.4\n/);
  assert.match(fake.text(), /\+ \.gitignore: \+ rational-trains\.env/);
  assert.match(fake.text(), /\+ \.gitignore: \+ \.claude\/worktrees\//);
  assert.match(fake.text(), /\+ \.prettierignore: \+ rational-trains\//);
  assert.match(fake.text(), /a dry run: nothing written/);
  assert.deepEqual(fake.gh, []);
});

test('a copy that fails leaves the tree, the branch or a detached HEAD, and the refs as they were', async () => {
  for (const detached of [false, true]) {
    const root = product();
    if (detached) git(root, 'switch', '-q', '--detach', 'HEAD');
    const before = snapshot(root);
    const fake = fakeIo();
    assert.equal(await main(['--root', root, '--source', SOURCE, '--from', SYSTEM, '--to', 'v9.9.9'], { io: fake.io }), 1, fake.text());
    assert.deepEqual(snapshot(root), before, `detached: ${detached}`);
    assert.match(fake.text(), /Nothing was kept/);
  }
});

const hook = (root, script) => {
  const file = path.join(root, '.git/hooks/pre-commit');
  fs.writeFileSync(file, `#!/bin/sh\n${script}\n`);
  fs.chmodSync(file, 0o755);
  return file;
};

const installed = (key, own = {}) => `${JSON.stringify({ ...own, enabledPlugins: { [key]: true } }, null, 2)}\n`;
const SETTINGS_CASES = {
  untracked: () => product(),
  'tracked and changed': (key) => {
    const root = product({ [CLAUDE_SETTINGS]: '{ "model": "opus" }\n' });
    write(root, { [CLAUDE_SETTINGS]: installed(key, { model: 'opus' }) });
    return root;
  },
  staged: (key) => {
    const root = product();
    write(root, { [CLAUDE_SETTINGS]: installed(key) });
    git(root, 'add', CLAUDE_SETTINGS);
    return root;
  },
};
const withInstall = (name, key) => {
  const root = SETTINGS_CASES[name](key);
  if (!fs.existsSync(path.join(root, CLAUDE_SETTINGS))) write(root, { [CLAUDE_SETTINGS]: installed(key) });
  return root;
};

// protects: the README's first install (project scope) goes through bootstrap with no stop (#1099)
test('#1099 the project-scope install\'s settings alone: bootstrap commits them with the copy, untracked, changed or staged', async () => {
  const { key } = catalog();
  for (const name of Object.keys(SETTINGS_CASES)) {
    const root = withInstall(name, key);
    const fake = fakeIo();
    assert.equal(await bootstrap(root, fake, '--dry-run'), 0, `${name}: ${fake.text()}`);
    assert.match(fake.text(), /\+ \.claude\/settings\.json: the plugin's own entries/, name);
    assert.equal(await bootstrap(root, fakeIo()), 0, name);
    assert.equal(git(root, 'status', '--porcelain'), '', name);
    assert.ok(git(root, 'diff', '--name-only', 'main', 'HEAD').split('\n').includes(CLAUDE_SETTINGS), name);
    assert.equal(readClaudeSettings(root)?.enabledPlugins?.[key], true, name);
  }
});

test('#1099 settings with a change of the person\'s, or beside another change, are still refused, nothing written', async () => {
  const { key } = catalog();
  const cases = {
    'a key of their own': { [CLAUDE_SETTINGS]: installed(key, { model: 'opus' }) },
    'no plugin entry': { [CLAUDE_SETTINGS]: '{ "model": "opus" }\n' },
    'another file too': { [CLAUDE_SETTINGS]: installed(key), 'notes.txt': 'mine\n' },
  };
  for (const [name, files] of Object.entries(cases)) {
    const root = product();
    write(root, files);
    const before = snapshot(root);
    const fake = fakeIo();
    assert.equal(await bootstrap(root, fake), 2, `${name}: ${fake.text()}`);
    assert.match(fake.text(), /refused, nothing written: its tree has uncommitted changes/, name);
    assert.deepEqual(snapshot(root), before, name);
  }
});

// protects: a rollback after bootstrap staged its changes keeps the person's settings, bytes and index entry (#1099 G2)
test('#1099 a commit that fails after the staging puts the settings back as they were, untracked, changed or staged', async () => {
  const { key } = catalog();
  for (const name of Object.keys(SETTINGS_CASES)) {
    const root = withInstall(name, key);
    hook(root, 'exit 1');
    const before = { ...snapshot(root), index: git(root, 'ls-files', '--stage'), bytes: fs.readFileSync(path.join(root, CLAUDE_SETTINGS)) };
    const fake = fakeIo();
    assert.equal(await bootstrap(root, fake), 1, `${name}: ${fake.text()}`);
    assert.match(fake.text(), /git commit failed[\s\S]*Nothing was kept/, name);
    assert.deepEqual({ ...snapshot(root), index: git(root, 'ls-files', '--stage'), bytes: fs.readFileSync(path.join(root, CLAUDE_SETTINGS)) }, before, name);
  }
});

test('a commit that fails takes back only the paths bootstrap wrote: files that appeared meanwhile and ignored files stay', async () => {
  const root = product({ '.gitignore': '.env\n', '.env': 'KEY=1\n' });
  hook(root, 'echo late > notes.txt\nmkdir -p .claude && echo "{}" > .claude/settings.local.json\nexit 1');
  const before = snapshot(root);
  const fake = fakeIo();
  assert.equal(await bootstrap(root, fake), 1, fake.text());
  const after = snapshot(root);
  assert.deepEqual(after.files, { ...before.files, 'notes.txt': 'late\n', '.claude/settings.local.json': '{}\n' });
  assert.deepEqual([after.refs, after.head, after.commit], [before.refs, before.head, before.commit]);
  assert.match(fake.text(), /git commit failed[\s\S]*Nothing was kept/);
});

test('a commit hook that rewrites the copy fails the run, names the hook and leaves nothing', async () => {
  const root = product();
  const file = hook(root, 'echo formatted >> rational-trains/VERSION\ngit add rational-trains/VERSION');
  const before = snapshot(root);
  const fake = fakeIo();
  assert.equal(await bootstrap(root, fake), 1, fake.text());
  assert.deepEqual(snapshot(root), before);
  assert.ok(fake.text().includes(`a commit hook rewrote it (${file})`), fake.text());
  assert.match(fake.text(), /changed rational-trains\/VERSION/);
  assert.deepEqual(fake.gh, []);
});

test("a URL's user and password are never printed", async () => {
  assert.equal(withoutUserinfo('from https://me:t0ken@example.com/o/r.git and ssh://git@host/x, https://host?to=a@b'), 'from https://example.com/o/r.git and ssh://host/x, https://host?to=a@b');
  const fake = fakeIo();
  assert.equal(await main(['--root', product(), '--source', SOURCE, '--from', 'https://me:t0ken@example.com/o/r.git', '--to', 'v0.1.0', '--dry-run'], { io: fake.io }), 0, fake.text());
  assert.match(fake.text(), /from https:\/\/example\.com\/o\/r\.git/);
  assert.doesNotMatch(fake.text(), /t0ken|me:/);
});

test("[1814-212adf] a password holding an unencoded @ is stripped whole, in the plan and in an error", async () => {
  assert.equal(withoutUserinfo('from https://u:p@ss@host/o/r.git and https://u:p@ss@host?to=a@b'), 'from https://host/o/r.git and https://host?to=a@b');
  const fake = fakeIo();
  assert.equal(await main(['--root', product(), '--source', SOURCE, '--from', 'https://u:p@ss@example.com/o/r.git', '--to', 'v0.1.0', '--dry-run'], { io: fake.io }), 0, fake.text());
  assert.match(fake.text(), /from https:\/\/example\.com\/o\/r\.git/);
  assert.doesNotMatch(fake.text(), /ss@|u:p/);
});

// protects: an existing product file keeps the label it reads; a repository name no label can be never reaches the file
test('the side label: the repository name for a new product file, else what the file says', () => {
  const root = product();
  assert.equal(sideLabel(root, 'example-product'), 'example-product');
  assert.equal(sideLabel(root, '.hidden'), 'hidden-product');
  assert.equal(sideLabel(root, 'rational-trains'), 'rational-trains-product');
  for (const reserved of ['none', 'NONE', 'ops', 'P1', 'p3', 'Blocks-Trains', 'quality-history']) assert.equal(sideLabel(root, reserved), `${reserved}-product`, `#505 ${reserved}`);
  assert.equal(sideLabel(root), OLD_PRODUCT_LABEL, 'no file and no repository: the fallback, as an update reads it');
  write(root, { 'rational-trains.product.conf': 'RT_APP_DIR=.\n' });
  assert.equal(sideLabel(root, 'example-product'), OLD_PRODUCT_LABEL, 'unset reads the old label, as every tool does');
  write(root, { 'rational-trains.product.conf': 'RT_APP_DIR=.\nRT_PRODUCT_LABEL=ours\n' });
  assert.equal(sideLabel(root, 'example-product'), 'ours');
});

test('the version comes from package.json, else the newest v* tag, else 0.0.0', () => {
  const root = product();
  assert.equal(productVersion(root), '0.0.0');
  git(root, 'tag', 'v1.2.3');
  git(root, 'tag', 'v1.10.0.4');
  git(root, 'tag', 'vnext');
  assert.equal(productVersion(root), '1.10.0');
  write(root, { 'package.json': '{"version":"3.0.1"}' });
  assert.equal(productVersion(root), '3.0.1');
});

test('a fetch refused for credentials names the private repository; a printed command reads back as its argv', () => {
  assert.equal(fetchFailure("git -C fetch -q --depth failed: fatal: could not read Username for 'https://github.com': terminal prompts disabled"), PRIVATE);
  assert.equal(fetchFailure('git -C fetch -q --depth failed: remote: Repository not found.'), PRIVATE);
  assert.equal(fetchFailure("fatal: couldn't find remote ref refs/tags/v9.9.9"), "fatal: couldn't find remote ref refs/tags/v9.9.9");
  assert.deepEqual(argvOf('gh label create "blocks-trains" --repo o/n --description "A manual tail: \\"x\\""'), ['gh', 'label', 'create', 'blocks-trains', '--repo', 'o/n', '--description', 'A manual tail: "x"']);
  assert.deepEqual(argvOf('gh api repos/o/n/milestones -f title="Phase 1"'), ['gh', 'api', 'repos/o/n/milestones', '-f', 'title=Phase 1']);
});

// protects: a product reached through a symlinked folder (macOS /var → /private/var) getting its one commit, not a rollback
test('#380 a product reached through a symlinked folder gets its one commit', async () => {
  const root = product();
  const via = path.join(dir, 'var');
  if (!fs.existsSync(via)) fs.symlinkSync(dir, via);
  const fake = fakeIo();
  assert.equal(await bootstrap(path.join(via, path.basename(root)), fake), 0, fake.text());
  assert.equal(git(root, 'rev-list', '--count', 'main..rational-trains/install-v0.1.0'), '1');
  assert.ok(fs.existsSync(path.join(root, '.claude/skills/rt-setup/SKILL.md')));
});

const IDENT_NAMES = ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_COUNT'];

async function withIdentity(vars, fn) {
  const saved = Object.fromEntries(IDENT_NAMES.map((k) => [k, process.env[k]]));
  for (const k of IDENT_NAMES) delete process.env[k];
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, vars);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

function unconfigured() {
  const root = product();
  git(root, 'config', '--unset', 'user.name');
  git(root, 'config', '--unset', 'user.email');
  return root;
}

// protects: a newcomer with no git name and email refused up front, told the two commands, instead of a rolled-back commit
test('#380 no git name and email: refused before anything is written, naming git config user.name and user.email', async () => {
  const root = unconfigured();
  const before = snapshot(root);
  const fake = fakeIo();
  const code = await withIdentity({}, () => bootstrap(root, fake));
  assert.equal(code, 2, fake.text());
  assert.ok(fake.text().includes(`refused, nothing written: ${NO_IDENTITY}`), fake.text());
  assert.match(NO_IDENTITY, /git config --global user\.name .*git config --global user\.email /);
  assert.deepEqual(snapshot(root), before);
  assert.deepEqual(fake.gh, []);
});

// protects: a product file whose side label is now reserved refused before the install branch, not after its commit
test('#505 a product file with RT_PRODUCT_LABEL=none: refused, nothing written', async () => {
  const root = product({ 'rational-trains.product.conf': 'RT_APP_DIR=.\nRT_PRODUCT_LABEL=none\n' });
  const before = snapshot(root);
  const fake = fakeIo();
  assert.equal(await bootstrap(root, fake), 2, fake.text());
  assert.match(fake.text(), /refused, nothing written: rational-trains\.product\.conf says RT_PRODUCT_LABEL="none", which is no side label/);
  assert.deepEqual(snapshot(root), before);
  assert.deepEqual(fake.gh, []);
});

// protects: an identity git guesses (a Mac's account name and dotted host name) refused as no identity, as macos.md promises
test("#505 an identity git would guess is refused, the committer's too; GIT_AUTHOR_* with GIT_COMMITTER_* is accepted", async () => {
  const root = unconfigured();
  const guessed = { GIT_AUTHOR_NAME: 'Newcomer', EMAIL: 'newcomer@macbook.example' };
  const plain = await withIdentity(guessed, () => spawnSync('git', ['-C', root, 'var', 'GIT_AUTHOR_IDENT'], { encoding: 'utf8' }));
  assert.equal(plain.status, 0, `the guess the old check took: ${plain.stderr}`);
  const author = { GIT_AUTHOR_NAME: 'rtcheck', GIT_AUTHOR_EMAIL: 'rtcheck@localhost' };
  for (const vars of [guessed, { ...author, EMAIL: 'newcomer@macbook.example' }]) {
    const fake = fakeIo();
    assert.equal(await withIdentity(vars, () => bootstrap(root, fake)), 2, fake.text());
    assert.ok(fake.text().includes(`refused, nothing written: ${NO_IDENTITY}`), fake.text());
  }

  const named = fakeIo();
  const env = { ...author, GIT_COMMITTER_NAME: 'rtcheck', GIT_COMMITTER_EMAIL: 'rtcheck@localhost' };
  assert.equal(await withIdentity(env, () => bootstrap(root, named)), 0, named.text());
  assert.equal(git(root, 'rev-list', '--count', 'main..rational-trains/install-v0.1.0'), '1');
});

// protects: gh api's JSON answers kept off the screen, so each label and the milestone print one made: line
test("#380 a label command's own output is not shown; its errors and its exit status are", () => {
  const io = pathToFileURL(path.join(systemRoot(), 'train/setup/bootstrap.mjs')).href;
  const child = `console.log(JSON.stringify({ name: 'P1' })); console.error('gh: warned'); process.exit(3)`;
  const script = `import { bootstrapIo } from ${JSON.stringify(io)}; console.log('status', bootstrapIo().run(process.execPath, ['-e', ${JSON.stringify(child)}]).status);`;
  const r = runNode(['--input-type=module', '-e', script]);
  assert.equal(r.stdout, 'status 3\n');
  assert.match(r.stderr, /gh: warned/);
});

// protects: a product with no system folder installs from the plugin's folder alone, as the release rehearsal does, then the installed wizard reads it
test("#764 from the plugin alone: an empty product's first copy comes from the plugin's own bootstrap, and the installed wizard reads it", async () => {
  const plugin = copySystem(path.join(dir, 'plugins/cache/rational-delivery/rational-trains/0.1.0'), { tests: false });
  const skill = path.join(plugin, 'skills/rt-setup');
  const { main: fromPlugin } = await import(pathToFileURL(path.join(skill, '..', '..', 'train/setup/bootstrap.mjs')).href);

  const root = fs.mkdtempSync(path.join(dir, 'empty-'));
  fs.cpSync(path.join(systemRoot(), 'cloud-reviewer/test/fixtures/empty-product'), root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@t');
  git(root, 'remote', 'add', 'origin', `https://github.com/${PRODUCT_REPO}.git`);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'the product');
  assert.ok(!fs.existsSync(path.join(root, 'rational-trains')));

  const args = ['--root', root, '--source', SOURCE, '--from', SYSTEM, '--to', 'v0.1.0'];
  const before = snapshot(root);
  const dry = fakeIo();
  assert.equal(await fromPlugin([...args, '--dry-run'], { io: dry.io }), 0, dry.text());
  assert.deepEqual(snapshot(root), before, 'the dry run, shown before the yes, writes nothing');
  const made = fakeIo();
  assert.equal(await fromPlugin(args, { io: made.io }), 0, made.text());
  assert.deepEqual(made.ran, [], 'no label without its own yes');
  for (const rel of ['rational-trains/train/setup/wizard.mjs', '.claude/skills/rt-setup/SKILL.md']) assert.ok(fs.existsSync(path.join(root, rel)), rel);
  assert.equal(fs.readFileSync(path.join(root, 'VERSION'), 'utf8'), '1.2.3\n');

  const answers = fs.mkdtempSync(path.join(dir, 'answers-'));
  fs.writeFileSync(path.join(answers, 'gh.out'), '[]\n');
  const wizard = path.join(root, 'rational-trains/train/setup/wizard.mjs');
  const plan = runNode([wizard, '--plan', '--json', '--quick', '--only', 'product'], { cwd: root, env: { ...process.env, RT_STUB_ANSWERS: answers } });
  assert.equal(plan.status, 0, plan.stdout + plan.stderr);
  assert.deepEqual(JSON.parse(plan.stdout).steps.map((/** @type {{ id: string }} */ s) => s.id), ['product']);
});

// protects: a repository name no label can be (too long, reserved, no letter) making an invalid label or a bare product (#800)
test('#800 the proposed label: the repository name, else a valid one made from it, at most 50 characters', () => {
  assert.equal(proposedLabel('shop'), 'shop');
  const long = 'a'.repeat(60);
  assert.equal(proposedLabel(long), `${'a'.repeat(42)}-product`);
  assert.equal(proposedLabel(`${'b'.repeat(41)}--${'x'.repeat(20)}`), `${'b'.repeat(41)}-product`);
  assert.equal(proposedLabel('ops'), 'ops-product');
  assert.equal(proposedLabel('---'), 'product');
  for (const name of [long, 'ops', '.x', '---', `-${'c'.repeat(80)}`]) assert.ok(isProductLabel(proposedLabel(name)), name);
});

// protects: the label chosen before bootstrap differing from the product file, the templates and the labels it makes (#800)
test("#800 --label: the product file, the templates and the label commands carry the choice; a file's own label is never changed", async () => {
  const root = product();
  const fake = fakeIo();
  assert.equal(await bootstrap(root, fake, '--label', 'shop-trains'), 0, fake.text());
  assert.equal(fs.readFileSync(path.join(root, 'rational-trains.product.conf'), 'utf8'), `${STARTER_CONF}RT_PRODUCT_LABEL=shop-trains\n`);
  assert.match(fs.readFileSync(path.join(root, TEMPLATE_DIR, 'train-close-out.md'), 'utf8'), /^labels: shop-trains$/m);
  assert.ok(fake.said.some((l) => l.startsWith('gh label create "shop-trains" ')), fake.text());
  assert.match(fake.text(), /the side label shop-trains: yours/);
  const io = { root, home: '/nonexistent', env: {}, dryRun: false, tty: false, run: () => ({ status: 0, stdout: 'https://github.com/example-owner/example-product.git', stderr: '' }), settings: () => loadSettings({ env: {}, root: null, localDir: null, repoRoot: root }) };
  const f = productStep.detect(io);
  assert.equal(f.label, 'shop-trains');
  assert.deepEqual([productStep.questions(f).some((q) => q.id === 'RT_PRODUCT_LABEL'), productStep.settled(f).RT_PRODUCT_LABEL], [false, 'RT_PRODUCT_LABEL=shop-trains']);
  productStep.apply(f, {}, io);
  assert.equal(parseEnvFile(fs.readFileSync(path.join(root, 'rational-trains.product.conf'), 'utf8'), 'x').RT_PRODUCT_LABEL, 'shop-trains', 'the wizard after bootstrap keeps the choice');

  const bad = product();
  const refused = fakeIo();
  assert.equal(await bootstrap(bad, refused, '--label', 'P1'), 2, refused.text());
  assert.match(refused.text(), /refused, nothing written: --label "P1" is not a label's name/);

  const unset = product({ 'rational-trains.product.conf': 'RT_APP_DIR=.\n' });
  const dry = fakeIo();
  assert.equal(await bootstrap(unset, dry, '--dry-run'), 0, dry.text());
  assert.match(dry.text(), new RegExp(`the side label ${OLD_PRODUCT_LABEL}: rational-trains\\.product\\.conf names none, so the core's fallback, the label its issues carry; --label <name> chooses another, once\\n.*rational-trains\\.product\\.conf: RT_PRODUCT_LABEL=${OLD_PRODUCT_LABEL}, RT_SYSTEM_REPO=none`, 's'));
  assert.doesNotMatch(dry.text(), /no longer be found/);
  assert.equal(sideLabel(unset, 'example-product'), OLD_PRODUCT_LABEL, 'the wizard reads the same label');
  assert.equal(await bootstrap(unset, fakeIo()), 0);
  assert.equal(fs.readFileSync(path.join(unset, 'rational-trains.product.conf'), 'utf8'), `RT_APP_DIR=.\nRT_PRODUCT_LABEL=${OLD_PRODUCT_LABEL}\nRT_SYSTEM_REPO=none\n`);
  const moved = product({ 'rational-trains.product.conf': 'RT_APP_DIR=.\n' });
  const warned = fakeIo();
  assert.equal(await bootstrap(moved, warned, '--dry-run', '--label', 'shop-trains'), 0, warned.text());
  assert.match(warned.text(), new RegExp(`the side label shop-trains: yours\\n[\\s\\S]*! rational-trains\\.product\\.conf names no label, so its issues carry ${OLD_PRODUCT_LABEL}: under shop-trains they will no longer be found`));

  const named = product({ 'rational-trains.product.conf': 'RT_APP_DIR=.\nRT_PRODUCT_LABEL=ours\n' });
  const before = snapshot(named);
  const other = fakeIo();
  assert.equal(await bootstrap(named, other, '--label', 'theirs'), 2, other.text());
  assert.match(other.text(), /RT_PRODUCT_LABEL=ours, and --label theirs would change it/);
  assert.deepEqual(snapshot(named), before);
});

// protects: a child of this file that never ends holding the run until its limit, with nothing said (process)
test('[2854-2150a0] a child that never ends fails with its step: a git of the setup, a git and a node program of an inline bootstrap', async () => {
  const hangs = path.join(fs.mkdtempSync(path.join(dir, 'hangs-')), 'git');
  fs.writeFileSync(hangs, `#!/bin/sh\ncase " $* " in *" commit "*) echo "said before the limit"; while :; do sleep 1; done ;; esac\nexec '${limits.tools.git}' "$@"\n`, { mode: 0o755 });
  const hung = limitTools(path.join(dir, 'bin-hung'), { limitMs: 10_000, real: { git: hangs } });
  const root = product();
  const fake = fakeIo();
  await withPath(hung.PATH, async () => {
    assert.throws(() => git(root, 'commit', '-qm', 'the setup'), /git -c user\.name=t -c user\.email=t@t commit -qm the setup did not end within 10 s, so it was stopped; its output so far:\nsaid before the limit/);
    assert.equal(await bootstrap(root, fake), 1, fake.text());
  });
  assert.match(fake.text(), /git commit failed: git -C \S+ commit -q -m .* did not end within 10 s, so it was stopped/);
  assert.equal(hung.reached().length, 2, 'both limits are read at the end of the file, whatever the code made of them');

  git(SYSTEM, 'switch', '-q', '-c', 'hangs');
  write(SYSTEM, { VERSION: '0.1.1\n', 'ci/copy-integrity.mjs': '', 'lib/skills.mjs': 'setInterval(() => {}, 60_000);\n' });
  git(SYSTEM, 'commit', '-qam', '0.1.1');
  git(SYSTEM, 'tag', '-a', 'v0.1.1', '-m', '0.1.1');
  git(SYSTEM, 'switch', '-q', 'main');
  const skills = fakeIo();
  assert.equal(await main(['--root', product(), '--source', SOURCE, '--from', SYSTEM, '--to', 'v0.1.1'], { io: skills.io, timeout: 10_000 }), 1, skills.text());
  assert.match(skills.text(), /the skills were not synced: node \S+lib\/skills\.mjs --sync \S+ did not end within 10 s, so it was stopped/);
});
