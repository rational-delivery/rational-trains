import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';

import { refresh } from '../copy-refresh.mjs';
import { COPIED, entryCommand, promptCommand, withEntry } from '../../lib/session-hook-install.mjs';
import { copySystem } from './fixtures/product.mjs';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-skew-2410-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
// Some sandboxed Node runtimes leave spawnSync's stdin pipe open. Give Git's
// ignore query the same input through a file descriptor, also in copy-refresh's
// child processes. This changes only transport; Git still decides what it ignores.
const stdinPreload = path.join(scratch, 'git-stdin.mjs');
fs.writeFileSync(stdinPreload, `
  import cp from 'node:child_process';
  import { syncBuiltinESMExports } from 'node:module';
  import fs from 'node:fs';
  import os from 'node:os';
  import path from 'node:path';
  const original = cp.spawnSync;
  cp.spawnSync = (cmd, args, options) => {
    if (cmd !== 'git' || !args.includes('check-ignore') || options?.input == null)
      return original(cmd, args, options);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-skew-stdin-'));
    const file = path.join(dir, 'input');
    fs.writeFileSync(file, options.input);
    const fd = fs.openSync(file, 'r');
    try { return original(cmd, args, { ...options, input: undefined, stdio: [fd, 'pipe', 'pipe'] }); }
    finally { fs.closeSync(fd); fs.rmSync(dir, { recursive: true, force: true }); }
  };
  syncBuiltinESMExports();
`);
const SOURCE = 'example-owner/example-system';
const TARGET = '0.8.5';
const LABEL = 'the session hook (the primary checkout follows main, omicron-soft/rational-trains#428)';
const NEW_FILE = 'train/status/mcp-sessions.mjs';
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const load = (file) => import(pathToFileURL(file).href);
let candidate;
const releases = new Map();

function candidateRelease() {
  if (candidate) return candidate;
  candidate = copySystem(path.join(scratch, 'candidate'), { tests: false, skip: (rel) => ['.aws', '.agents', '.codex'].includes(rel.split('/')[0]) });
  write(path.join(candidate, 'VERSION'), `${TARGET}\n`);
  write(path.join(candidate, 'CHANGELOG.md'), `# Changelog\n\n## ${TARGET} — 2026-12-13\n\n- Candidate hook regression fixture.\n`);
  git(candidate, 'init', '-q', '-b', 'main');
  git(candidate, 'add', '.');
  git(candidate, 'commit', '-qm', 'candidate fixture');
  git(candidate, 'tag', `v${TARGET}`);
  return candidate;
}

async function installedRelease(version) {
  if (!releases.has(version)) {
    // Cloud Build's upload has neither .git nor release tags. Materialize the
    // frozen release modules instead of fetching from the checkout under test.
    // A unique directory also leaves a setup failure's original error visible
    // on retry, instead of hiding it behind EEXIST.
    const tree = fs.mkdtempSync(path.join(scratch, `installed-${version}-`));
    const { releases: snapshots, blobs } = releasedSources();
    const snapshot = snapshots[version];
    assert.ok(snapshot, `a frozen source for released updater ${version}`);
    for (const [file, blob] of Object.entries(snapshot.files)) {
      const bytes = Buffer.from(blobs[blob]);
      const actual = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      assert.equal(actual, blob, `${version}:${file} must match its released Git blob`);
      write(path.join(tree, file), bytes);
    }
    assert.equal(fs.readFileSync(path.join(tree, 'VERSION'), 'utf8').trim(), version);
    // Only the release notes are synthetic; every module and its defaults are
    // byte-for-byte from the release. A local tag supplies refresh's real seam.
    write(path.join(tree, 'CHANGELOG.md'), `# Changelog\n\n## ${version} — 2026-12-13\n\n- Installed release fixture.\n`);
    git(tree, 'init', '-q', '-b', 'main');
    git(tree, 'add', '.');
    git(tree, 'commit', '-qm', `released updater ${version} from ${snapshot.commit}`);
    git(tree, 'tag', `v${version}`);
    releases.set(version, { tree, hook: await load(path.join(tree, 'lib/session-hook-install.mjs')) });
  }
  return releases.get(version);
}

// The trial's deployment-command seam runs the real hook verdict in a child of
// the tree being checked. Unrelated account checks, migration and smoke are
// isolated; neither the verdict's words nor the installed reader are stubbed.
const PROBE = `
  import { pathToFileURL } from 'node:url';
  import { execFileSync } from 'node:child_process';
  import fs from 'node:fs';
  const [file, repo, action, out] = process.argv.slice(2);
  const { hookVerdict, hookPlan, applyHook } = await import(pathToFileURL(file).href);
  if (action === 'install') applyHook(hookPlan({ env: process.env,
    home: process.env.HOME, schedule: '', repo: { checkout: repo, follows: true } }));
  const v = hookVerdict({ env: process.env, home: process.env.HOME,
    checkout: repo, git: args => {
      try { return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
      catch { return null; }
    } });
  fs.writeFileSync(out, JSON.stringify(v));
`;
const probeFile = path.join(scratch, 'hook-check.mjs');
fs.writeFileSync(probeFile, PROBE);
let probes = 0;
let cases = 0;

function probe(system, repo, env, install = false) {
  const out = path.join(scratch, `verdict-${++probes}.json`);
  const r = spawnSync(process.execPath, [probeFile, path.join(system, 'lib/session-hook-install.mjs'), repo, install ? 'install' : 'check', out], { cwd: repo, env: { ...env, RT_PRODUCT_ROOT: repo }, encoding: 'utf8' });
  assert.equal(r.status, 0, `the real hook check must load and run: ${r.stderr}`);
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

async function exercise(t, version, via, breakHook = null) {
  const originalSpawn = childProcess.spawnSync;
  const originalOptions = process.env.NODE_OPTIONS;
  await import(`${pathToFileURL(stdinPreload).href}?case=${++cases}`);
  process.env.NODE_OPTIONS = `${originalOptions ?? ''} --import=${pathToFileURL(stdinPreload).href}`.trim();
  t.after(() => {
    childProcess.spawnSync = originalSpawn;
    syncBuiltinESMExports();
    if (originalOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = originalOptions;
  });
  const installed = await installedRelease(version);
  const dir = fs.mkdtempSync(path.join(scratch, 'deployment-'));
  const repo = path.join(dir, 'product');
  const home = path.join(dir, 'home');
  fs.mkdirSync(repo);
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const env = { ...process.env, HOME: home, RT_PRIMARY_FOLLOWS_MAIN: 'yes', RT_CLAUDE_ACCOUNTS: 'main=~/.claude', RT_DEPLOYMENT: '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  write(path.join(repo, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\n');
  git(repo, 'init', '-q', '-b', 'main');
  refresh({ root: repo, tag: `v${version}`, source: SOURCE, from: installed.tree, log: () => {} });
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'installed product fixture');
  const origin = path.join(dir, 'origin.git');
  git(repo, 'clone', '-q', '--bare', repo, origin);
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'fetch', '-q', 'origin');

  const hookDir = installed.hook.copyDir(home);
  for (const file of installed.hook.COPIED) {
    write(path.join(hookDir, file), fs.readFileSync(path.join(installed.tree, file)));
  }
  const settings = path.join(home, '.claude/settings.json');
  write(settings, JSON.stringify(installed.hook.withEntry({}, installed.hook.entryCommand(hookDir))));
  assert.equal(fs.existsSync(path.join(hookDir, NEW_FILE)), false, 'the released hook lacks the new copied file');
  assert.equal(JSON.parse(fs.readFileSync(settings, 'utf8')).hooks.UserPromptSubmit, undefined);
  const originalSettings = fs.readFileSync(settings, 'utf8');
  const originalHook = fs.readFileSync(path.join(hookDir, 'lib/session-hook.mjs'), 'utf8');

  const updater = via === 'checkout' ? path.join(repo, 'rational-trains') : installed.tree;
  const { trial, discard, runCommand } = await load(path.join(updater, 'train/update-trial.mjs'));
  const checks = [];
  let smokeRan = false;
  const run = (cmd, args, options) => {
    if (args[0]?.endsWith('train/deployment.mjs')) {
      const root = args.at(-1);
      const system = path.join(root, 'rational-trains');
      const at = fs.readFileSync(path.join(system, 'VERSION'), 'utf8').trim();
      if (at === TARGET && breakHook) breakHook({ hookDir, settings, candidate: candidateRelease() });
      const verdict = probe(system, root, { ...env, ...options?.env });
      checks.push({ version: at, verdict });
      return { status: verdict.ok === false ? 1 : 0, stdout: `  ${verdict.ok === false ? '❌' : '✅'} ${LABEL}: ${verdict.note}\n`, stderr: '' };
    }
    if (args[0]?.endsWith('train/update-migrate.mjs')) return { status: 0, stdout: JSON.stringify({ ok: true, files: [], steps: [], localDir: null, machine: { ok: true, lines: ['nothing written in the fixture'] } }), stderr: '' };
    if (args[0]?.endsWith('ci/system-smoke.mjs')) {
      smokeRan = true;
      return { status: 0, stdout: 'system smoke: ok\n', stderr: '' };
    }
    return runCommand(cmd, args, options);
  };
  const result = trial({ repo, tag: `v${TARGET}`, source: SOURCE, from: candidateRelease(), run, env });
  t.after(() => discard({ repo, worktree: result.worktree, branch: result.branch }));
  assert.deepEqual(checks.map((c) => c.version), [version, TARGET], result.lines.join('\n'));
  assert.equal(checks[0].verdict.ok, true, 'the installed hook is healthy before the update');
  return { result, checks, smokeRan, repo, home, env, hookDir, settings, originalSettings, originalHook };
}

for (const [version, via] of [['0.8.4', 'checkout'], ['0.8.4', 'plugin'], ['0.7.47', 'checkout']]) {
  test(`[2410-687eb8] installed ${version} updater via ${via} passes settings with its older hook missing the new file and prompt entry`, async (t) => {
    const w = await exercise(t, version, via);
    const lines = w.result.lines.join('\n');
    assert.equal(w.checks[1].verdict.ok, false, 'the candidate still reports the hook needing its machine step');
    assert.equal(fs.readFileSync(w.settings, 'utf8'), w.originalSettings, 'the trial must leave the live entries alone');
    assert.equal(fs.readFileSync(path.join(w.hookDir, 'lib/session-hook.mjs'), 'utf8'), w.originalHook);
    assert.equal(fs.existsSync(path.join(w.hookDir, NEW_FILE)), false, 'the trial must leave the live copy alone');
    assert.equal(fs.readFileSync(path.join(w.repo, 'rational-trains/VERSION'), 'utf8').trim(), version);
    assert.equal(probe(path.join(w.result.worktree, 'rational-trains'), w.result.worktree, w.env, true).ok, true, 'the candidate machine installer repairs precisely these gaps');
    assert.equal(w.result.ok, true, lines);
    assert.match(lines, /the settings check: 0 newly ❌, 0 already ❌/);
    assert.match(lines, /the update's own skew, not blocking:/);
    assert.equal(w.smokeRan, true, 'the installed updater must progress past settings');
  });
}

const currentCopy = ({ hookDir, candidate }) => {
  // The files installed by the candidate, rather than a version-only fiction.
  for (const file of COPIED) {
    write(path.join(hookDir, file), fs.readFileSync(path.join(candidate, file)));
  }
};
const currentHook = (w) => {
  currentCopy(w);
  write(w.settings, JSON.stringify(withEntry({}, entryCommand(w.hookDir), promptCommand(w.hookDir))));
};
const withoutEntry = (w, event) => {
  currentHook(w);
  const json = JSON.parse(fs.readFileSync(w.settings, 'utf8'));
  delete json.hooks[event];
  write(w.settings, JSON.stringify(json));
};
const brokenHooks = [
  ['copy absent', ({ hookDir }) => fs.rmSync(hookDir, { recursive: true, force: true })],
  ['new copied file absent at the current version', (w) => { currentHook(w); fs.rmSync(path.join(w.hookDir, NEW_FILE)); }],
  ['SessionStart entry absent at the current version', (w) => withoutEntry(w, 'SessionStart')],
  ['UserPromptSubmit entry absent at the current version', (w) => withoutEntry(w, 'UserPromptSubmit')],
];
for (const version of ['0.8.4', '0.7.47']) for (const [lack, breakHook] of brokenHooks) {
  test(`[2410-41b4d6] installed ${version} updater still blocks a newly broken hook: ${lack}`, async (t) => {
    const w = await exercise(t, version, 'checkout', breakHook);
    const lines = w.result.lines.join('\n');
    assert.equal(w.checks[1].verdict.ok, false, lines);
    assert.deepEqual([w.result.ok, w.result.step, w.smokeRan], [false, 'settings', false], lines);
    assert.match(lines, /the settings check: 1 newly ❌, 0 already ❌/);
    assert.doesNotMatch(lines, /the update's own skew, not blocking:/);
  });
}

// Frozen installed-updater sources from omicron-soft/rational-trains:
// v0.8.4: d21bfeadda05cbd68ac7845b42b457e274733dcf
// v0.7.47: 446ac8d4e5d33c8291fc5a0f3b1610d5337bb495
// fixtures/hook-skew-2410/released-updaters.json.br.base64.txt (#2410, the owner's
// ruling: out of this file for max-lines) is base64 of Brotli-compressed
// UTF-8 JSON: { releases: { version: { commit,
// files: { path: gitBlob } } }, blobs: { gitBlob: sourceText } }. Shared blobs
// are stored once. Rebuild from each tag's train/update-trial.mjs and
// lib/session-hook-install.mjs, following relative static imports/re-exports;
// also retain train/deployment.mjs (the check seam), VERSION, package.json,
// settings.defaults.conf, lib/seams/paths.schema.json, quality/claude-rates.json
// and lib/licenses/LICENSE where the release has it.
// No updater or hook module is patched, and no checkout, account or network is
// consulted at test runtime. Keep this data frozen when candidate code changes.
let sourceSnapshots;
function releasedSources() {
  const frozen = fs.readFileSync(new URL('fixtures/hook-skew-2410/released-updaters.json.br.base64.txt', import.meta.url), 'utf8');
  return sourceSnapshots ??= JSON.parse(brotliDecompressSync(Buffer.from(frozen, 'base64')).toString('utf8'));
}
