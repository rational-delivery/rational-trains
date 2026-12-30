import '../../lib/test-names.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checkPlugin, exportPlugin, pinnedCli } from '../plugin-check.mjs';
import { interfaceOf } from '../../lib/plugin-interface.mjs';
import { lanesOf } from '../../lib/seams/lanes.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const root = systemRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-check-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const CLI = pinnedCli(root);
before(() => assert.ok(CLI && fs.existsSync(CLI), 'the pinned Claude Code is installed (npm ci): nothing here passes without it'));

/** The real CLI with an empty HOME. @param {string[]} args */
const claude = (args) => spawnSync(String(CLI), args, { cwd: tmp, encoding: 'utf8', timeout: 120_000, env: { PATH: process.env.PATH, HOME: fs.mkdtempSync(path.join(tmp, 'home-')) } });

const ARROW = 'export const rows = ($, text) => $.ui.status(text);\n';
const MINI = {
  '.claude-plugin/plugin.json': '{ "name": "mini", "version": "0.8.7", "description": "A mini plugin for the check", "author": { "name": "t" } }\n',
  '.gitattributes': '**/test export-ignore\n',
  'skills/one/SKILL.md': '---\nname: one\ndescription: One skill.\n---\n\nOne.\n',
  'hooks/hooks.json': '{ "modules": ["./main.mjs"] }\n',
  'hooks/helper.mjs': 'export function rows($, text) {\n  $.ui.status(text);\n}\n',
  'hooks/main.mjs': "import { rows } from './helper.mjs';\n\nexport const register = (on) => {\n  on('session.start', async ($, e, next) => {\n    const started = await next(e);\n    rows($, 'here');\n    return started;\n  });\n};\n",
  'cloud-reviewer/test/plugin-ui/one.test.ts': "import { expect, test } from 'claude-code/testing'\n\ntest('one and one', () => {\n  expect(1 + 1).toBe(2)\n})\n",
  'cloud-reviewer/test/plugin-ui/install.test.mjs': "import { test } from 'node:test';\nimport fs from 'node:fs';\n\ntest('the plugin and the CLI it is told of are there', () => {\n  fs.accessSync(`${process.env.PLUGIN_CHECK_ROOT}/.claude-plugin/plugin.json`);\n  fs.accessSync(process.env.PLUGIN_CHECK_CLI);\n});\n",
};
const INSTALL = 'cloud-reviewer/test/plugin-ui/install.test.mjs';

/** A repository laid out as this one, `over` its files (null: without it), and its export. @param {string} name @param {Record<string, string | null>} [over] */
function plugin(name, over = {}) {
  const tree = path.join(tmp, name);
  for (const [file, text] of Object.entries({ ...MINI, ...over })) {
    if (text == null) continue;
    fs.mkdirSync(path.dirname(path.join(tree, file)), { recursive: true });
    fs.writeFileSync(path.join(tree, file), text);
  }
  const git = (...args) => execFileSync('git', ['-C', tree, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'base');
  const artifact = path.join(tmp, `${name}.tar`);
  exportPlugin(artifact, tree);
  return { tree, artifact, claude: CLI };
}

/** A CLI whose validate passes and whose `plugin test` is `body`. @param {string} name @param {string} body */
function standIn(name, body) {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, `#!${process.execPath}\nif (process.argv[3] === 'validate') console.log('  ❯ skills: mini:one\\n✔ Validation passed');\nelse { ${body} }\n`, { mode: 0o755 });
  return file;
}
const FILE = 'cloud-reviewer/test/plugin-ui/one.test.ts:';

// protects: [2547-d9c1ed] a plugin Claude Code refuses reaching main; its render tests are the plugin lane's own run
test("[2547-d9c1ed] the pinned Claude Code passes this tree's plugin under --strict", () => {
  const seen = interfaceOf(claude, root, { strict: true });
  assert.deepEqual([seen.state, seen.words], ['loads', null], seen.text);
});

// protects: [2547-5275fc] the 0.8.7 defect passing the check
test('[2547-5275fc] an imported arrow given $ fails the check with its file and line; the same helper declared passes', () => {
  const bad = plugin('arrow', { 'hooks/helper.mjs': ARROW });
  assert.match(String(checkPlugin(bad).why), /^claude plugin validate --strict refuses the plugin: .*: hooks\/main\.mjs:6: \$ is passed to "rows"/);
  const seen = interfaceOf(claude, bad.tree);
  assert.deepEqual([seen.state, seen.file, seen.line], ['refused', 'hooks/main.mjs', 6]);
  const good = checkPlugin(plugin('declared'));
  assert.deepEqual([good.why, good.tests, good.passed], [null, 2, 2], good.output);
});

// protects: [2547-3aee98] a check that could not run read as a pass
test('[2547-3aee98] no CLI, no export, no hooks module, no test file, no test run and a timeout each fail with the reason', () => {
  const good = plugin('closed');
  const why = (over, of = good) => String(checkPlugin({ ...of, ...over }).why);
  assert.match(why({ claude: null }), /^no Claude Code to check with: @anthropic-ai\/claude-code is not installed here/);
  assert.match(why({ claude: path.join(tmp, 'gone') }), /^no Claude Code to check with: .*gone is not installed here/);
  assert.match(why({ artifact: path.join(tmp, 'gone.tar') }), /^no exported plugin at .*gone\.tar/);
  assert.match(why({}, plugin('no-module', { 'hooks/hooks.json': '{ "hooks": {} }\n' })), /refuses the plugin: hooks\/hooks\.json names no hooks module/);
  assert.match(why({}, plugin('no-hooks', { 'hooks/hooks.json': null })), /refuses the plugin: hooks\/hooks\.json names no hooks module/);
  assert.match(why({}, plugin('no-tests', { 'cloud-reviewer/test/plugin-ui/one.test.ts': null })), /^no render test in cloud-reviewer\/test\/plugin-ui$/);
  assert.match(why({}, plugin('no-test-in-it', { 'cloud-reviewer/test/plugin-ui/one.test.ts': 'export {}\n' })), /^1 of 1 render tests fail \(exit 1\)$/);
  assert.match(why({ claude: standIn('zero', `console.log('${FILE}\\n 0 pass\\nRan 0 tests across 1 files.')`) }), /ran no test \(exit 0\)/);
  assert.match(why({ claude: standIn('silent', '') }), /ran no test \(exit 0\): it printed nothing/);
  assert.match(why({ claude: standIn('other', "console.log('other.test.ts:\\n 1 pass\\nRan 1 test across 1 file.')") }), /did not run cloud-reviewer\/test\/plugin-ui\/one\.test\.ts$/);
  assert.match(why({ claude: standIn('red', `console.log('${FILE}\\n 2 pass\\n 1 fail\\nRan 3 tests across 1 file.'); process.exitCode = 1;`) }), /^1 of 3 render tests fail \(exit 1\)$/);
  assert.match(why({ claude: standIn('slow', 'setTimeout(() => {}, 60_000);'), timeoutMs: 5000 }), /^claude plugin test gave no verdict: timed out after 5 s$/);
  assert.match(why({ claude: standIn('slow-validate', ''), timeoutMs: 1 }), /^claude plugin validate --strict gave no verdict: timed out after 0\.001 s$/);
});

// protects: #2866 a plugin whose installation was not walked, or failed its walk, read as a pass
test('#2866 no install test, one that exits before its tests and a red one each fail with the reason, after the render tests', () => {
  const why = (name, text) => String(checkPlugin(plugin(name, { [INSTALL]: text })).why);
  assert.equal(why('no-install', null), 'no install test in cloud-reviewer/test/plugin-ui');
  assert.match(why('empty-install', "process.exitCode = 3;\n"), /^1 of 1 install tests fail \(exit 1\)$/);
  assert.match(why('red-install', "import { test } from 'node:test';\ntest('green', () => {});\ntest('red', () => { throw new Error('two listings'); });\n"), /^1 of 2 install tests fail \(exit 1\)$/);
});

// protects: [2547-3aee98] an export of other files than the tree's, whose verdict would be another plugin's
test("[2547-3aee98] an export that is not this tree's, and a skill Claude Code does not read, fail", () => {
  const t = plugin('stale');
  fs.appendFileSync(path.join(t.tree, 'hooks/main.mjs'), '// later\n');
  assert.match(String(checkPlugin(t).why), /is not this tree's export: hooks\/main\.mjs differs$/);
  const two = plugin('two-skills', { 'skills/two/SKILL.md': '---\nname: two\ndescription: Two.\n---\n\nTwo.\n' });
  assert.equal(checkPlugin({ ...two, claude: standIn('one-skill', '') }).why, 'this tree has the skills one, two, and Claude Code reads one in the plugin');
});

// protects: #765 a broken manifest Claude Code refuses, and an answer that is no verdict read as one
test('the interface: the words of a broken manifest; no CLI, or an answer not known here, is no verdict', () => {
  const broken = interfaceOf(claude, path.join(root, 'ci/test/fixtures/plugin-broken-manifest'), { strict: true });
  assert.deepEqual([broken.state, broken.file, broken.line], ['refused', null, null]);
  assert.match(String(broken.words), /^name: Plugin name cannot contain spaces/);
  assert.match(broken.text, /version: Invalid input: expected string, received number/);
  const { tree } = plugin('words');
  const said = (r) => interfaceOf(() => r, tree);
  const gone = interfaceOf((args) => spawnSync(path.join(tmp, 'gone'), args, { encoding: 'utf8' }), tree);
  assert.deepEqual([gone.state, /ENOENT/.test(String(gone.words))], ['unread', true]);
  assert.deepEqual([said({ status: 0, stdout: 'all good\n' }).state, said({ status: 0, stdout: 'all good\n' }).words], ['unread', 'exit 0: all good']);
  assert.deepEqual([said({ status: 1, stderr: "unknown command 'validate'\n" }).state, said({ status: null }).words], ['unread', 'exit null: it printed nothing']);
  assert.equal(said({ status: 1, stdout: '⚠ Found 1 warning:\n\n  ❯ author: No author\n\n✘ Validation failed\n' }).words, 'author: No author');
});

// protects: [2547-16d85b] the lane in a product's run, or a red check that leaves this repository's run green
test("[2547-16d85b] the lane is this repository's own, and its gate is on", () => {
  const conf = read('rational-trains.product.conf');
  const named = String(/^RT_TEST_LANES=(.*)$/m.exec(conf)?.[1]);
  assert.deepEqual(lanesOf(named, root).map((l) => [l.name, l.script]), [['plugin', 'cmd:node ci/plugin-check.mjs --artifact ci/plugin-export.tar']]);
  assert.match(conf, /^RT_GATES=.*\blanes\b/m);
  assert.doesNotMatch(read('settings.defaults.conf'), /factory-lanes|claude-code/);
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.devDependencies['@anthropic-ai/claude-code'], /^\d+\.\d+\.\d+$/, 'pinned exactly, for this repository alone');
  assert.equal(pkg.dependencies, undefined);
});

// protects: [2547-16d85b] the handoff: cloud-test.sh's own lines export and pack, the lane's own command checks, with no .git there
test('[2547-16d85b] an unpacked cloud tree without .git is checked on the export packed with it, and fails without that export', () => {
  const code = ['ci/plugin-check.mjs', 'ci/factory-lanes.json', 'lib/plugin-interface.mjs', 'lib/main.mjs', 'cloud-reviewer/lib/scrub.mjs', 'package.json'];
  const { tree } = plugin('handed', Object.fromEntries(code.map((f) => [f, read(f)])));
  fs.writeFileSync(path.join(tree, 'hooks/new.mjs'), 'export {};\n');
  const block = /^if \[ "\$rt" = \. \]; then\n {2}node ci\/plugin-check\.mjs --export[\s\S]*?^fi$/m.exec(read('ci/cloud-test.sh'))?.[0];
  assert.ok(block, 'cloud-test.sh exports the plugin');
  const box = fs.mkdtempSync(path.join(tmp, 'box-'));
  fs.mkdirSync(path.join(box, 'extra/ci'), { recursive: true });
  const packed = spawnSync('bash', ['-c', `set -euo pipefail\nrt=. tmp=$1\n${block}\n. "$2/ci/lib.sh"\npack_source "$tmp" "$tmp/extra"`, 'pack', box, root], { cwd: tree, encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);

  const cloud = path.join(tmp, 'cloud');
  fs.mkdirSync(cloud);
  execFileSync('tar', ['-xzf', path.join(box, 'source.tgz'), '-C', cloud]);
  assert.ok(!fs.existsSync(path.join(cloud, '.git')) && fs.existsSync(path.join(cloud, 'hooks/new.mjs')));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(cloud, 'node_modules'));
  const lane = () => spawnSync('sh', ['-c', lanesOf('ci/factory-lanes.json', cloud)[0].script.slice('cmd:'.length)], { cwd: cloud, encoding: 'utf8' });
  const green = lane();
  assert.equal(green.status, 0, green.stdout + green.stderr);
  assert.match(green.stdout, /its 2 render and install tests pass\nℹ tests 2\nℹ pass 2\nℹ fail 0\n$/);
  fs.rmSync(path.join(cloud, 'ci/plugin-export.tar'));
  const red = lane();
  assert.equal(red.status, 1, red.stdout + red.stderr);
  assert.match(red.stdout, /✘ plugin: no exported plugin at ci\/plugin-export\.tar.*\nℹ tests 1\nℹ pass 0\nℹ fail 1\n$/);
});

// protects: a file the upload leaves out by its name going up inside the export, or a test folder shipped in it
test("the export holds the upload's files by git archive's rules, and leaves the index as it was", () => {
  const { tree, artifact } = plugin('export');
  fs.writeFileSync(path.join(tree, 'hooks/new.mjs'), 'export {};\n');
  fs.writeFileSync(path.join(tree, 'credentials.json'), '{}\n');
  fs.rmSync(path.join(tree, 'skills/one/SKILL.md'));
  exportPlugin(artifact, tree);
  const names = execFileSync('tar', ['-tf', artifact], { encoding: 'utf8' }).split('\n').filter((n) => n && !n.endsWith('/'));
  assert.deepEqual(names.sort(), ['.claude-plugin/plugin.json', '.gitattributes', 'hooks/helper.mjs', 'hooks/hooks.json', 'hooks/main.mjs', 'hooks/new.mjs']);
  assert.equal(execFileSync('git', ['-C', tree, 'status', '--porcelain'], { encoding: 'utf8' }), ' D skills/one/SKILL.md\n?? credentials.json\n?? hooks/new.mjs\n');
});

// protects: [2547-25569b] a test of the plugin that passes without having run claude
test('[2547-25569b] plugin-1081.test.mjs starts no tool it may be without', () => {
  assert.doesNotMatch(read('ci/test/plugin-1081.test.mjs'), /realTool|child_process|if \(run\)/);
});
