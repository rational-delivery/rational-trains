import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { copySystem } from './fixtures/product.mjs';

// Match update-pin-claim-2418: this sandbox needs synchronous TAP writes.
process.stdout._write = (chunk, encoding, callback) => { fs.writeSync(1, chunk); callback(); };
process.stdout._writev = (chunks, callback) => { for (const { chunk } of chunks) fs.writeSync(1, chunk); callback(); };

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'update-push-2546-')));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const SOURCE = 'example-owner/example-system';
const PRODUCT = 'https://github.com/example-owner/example-product.git';
const BEFORE = '0.8.6';
const TARGET = '0.8.7';
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0',
};
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], {
  env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000,
}).trim();
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

// Run the actual updater in the installed copy in a child with the page's
// RT_PRODUCT_ROOT and closed stdin. Only account, machine, cloud and forge
// operations use the updater's existing seams. Git, refresh, worktrees, the
// installed pre-push hook and the guard in the new copy all run for real.
const PRELOAD = `
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// Match the existing hook-skew fixture's stdin transport accommodation:
// Git still evaluates the real ignore rules, with its input in a file.
const originalSpawn = cp.spawnSync;
cp.spawnSync = (cmd, args, options) => {
  if (cmd !== 'git' || !args.includes('check-ignore') || options?.input == null)
    return originalSpawn(cmd, args, options);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-guard-stdin-'));
  const file = path.join(dir, 'input');
  fs.writeFileSync(file, options.input);
  const fd = fs.openSync(file, 'r');
  try { return originalSpawn(cmd, args, { ...options, input: undefined, stdio: [fd, 'pipe', 'pipe'] }); }
  finally { fs.closeSync(fd); fs.rmSync(dir, { recursive: true, force: true }); }
};
syncBuiltinESMExports();
`;
const DRIVER = `
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const o = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const load = file => import(pathToFileURL(file).href);
if (o.seed) {
  const { refresh } = await load(path.join(o.source, 'ci/copy-refresh.mjs'));
  refresh({ root: o.root, source: o.sourceName, from: o.source, tag: 'v' + o.seed, log: () => {} });
} else {
  const system = path.join(o.root, 'rational-trains');
  const { update } = await load(path.join(system, 'train/update.mjs'));
  const { runCommand } = await load(path.join(system, 'train/update-trial.mjs'));
  const calls = [], lines = [];
  const ok = stdout => ({ status: 0, stdout, stderr: '' });
  const run = (cmd, args, options) => {
    if (cmd === 'git') {
      const r = runCommand(cmd, args, options);
      calls.push({ dir: args[1], args: args.slice(2), root: options?.env?.RT_PRODUCT_ROOT ?? process.env.RT_PRODUCT_ROOT, ...r });
      return r;
    }
    const tool = String(args[0]);
    if (tool.endsWith('/train/deployment.mjs')) return ok('  ✅ fixture deployment healthy\\n');
    if (tool.endsWith('/lib/skills.mjs')) return ok('');
    if (tool.endsWith('/train/update-migrate.mjs')) return ok(JSON.stringify({ ok: true, files: [], steps: [], localDir: null, machine: { ok: true, lines: [] } }));
    if (tool.endsWith('/ci/system-smoke.mjs')) return ok('system smoke: ok\\n');
    if (tool.endsWith('/train/update-release.mjs')) {
      if (args.includes('--lower')) {
        const file = 'fixture-baseline.json';
        fs.writeFileSync(path.join(options.cwd, file), '{"remaining":0}\\n');
        return ok(JSON.stringify({ files: [file], lines: ['fixture baseline lowered'] }));
      }
      return ok(JSON.stringify(o.mode === 'lower' ? { files: [], copyUpdate: 'none', baselines: true } : { files: [] }));
    }
    throw new Error('unexpected child: ' + cmd + ' ' + args.join(' '));
  };
  const gh = args => {
    const api = args.find(a => a.startsWith('repos/'));
    if (api === 'repos/' + o.sourceName + '/git/matching-refs/tags/v')
      return [o.before, o.target].map(v => 'refs/tags/v' + v).join('\\n');
    const tag = api && /contents\\/CHANGELOG\\.md\\?ref=(v[\\d.]+)$/.exec(api)?.[1];
    if (tag) return cp.execFileSync('git', ['-C', o.source, 'show', tag + ':CHANGELOG.md'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (args[0] === 'pr' && args[1] === 'create') {
      if (o.mode === 'delete') throw new Error('fixture forge unavailable after push');
      return 'https://github.com/example-owner/example-product/pull/7\\n';
    }
    if (args[0] === 'pr' && args[1] === 'view') return 'OPEN\\n';
    throw new Error('unexpected gh: ' + args.join(' '));
  };
  const code = await update({ root: o.root, home: process.env.HOME, deployment: null,
    from: o.source, source: o.sourceName, to: 'v' + (o.mode === 'allow' ? o.before : o.target),
    run, gh, ask: async () => false, log: line => lines.push(line),
    tests: () => ({ status: 0 }), queue: () => ({ status: 1 }),
  });
  fs.writeFileSync(o.result, JSON.stringify({ code, lines, calls, stdinTTY: Boolean(process.stdin.isTTY), stdin: fs.readFileSync(0, 'utf8') }));
  process.exitCode = code;
}
`;

let source;
let cases = 0;
function releases() {
  if (source) return source;
  source = copySystem(path.join(scratch, 'source'), {
    tests: false, skip: rel => ['.aws', '.agents', '.codex'].includes(rel.split('/')[0]),
  });
  git(source, 'init', '-q', '-b', 'main');
  for (const version of [BEFORE, TARGET]) {
    write(path.join(source, 'VERSION'), version + '\n');
    write(path.join(source, 'CHANGELOG.md'), `# Changelog\n\n## ${version} — 2026-12-18\n\n- Fixture update.\n`);
    git(source, 'add', '.');
    git(source, 'commit', '-qm', version);
    git(source, 'tag', `v${version}`);
  }
  return source;
}

function child(o, seed = null) {
  const input = path.join(o.base, 'input.json');
  write(input, JSON.stringify({ ...o, seed }));
  return spawnSync(process.execPath, [path.join(o.base, 'driver.mjs'), input], {
    cwd: o.root, env: { ...env, HOME: o.home, RT_PRODUCT_ROOT: seed ? o.source : o.root, RT_DEPLOYMENT: '',
      NODE_OPTIONS: [env.NODE_OPTIONS, '--import=' + pathToFileURL(path.join(o.base, 'stdin.mjs')).href].filter(Boolean).join(' '),
    },
    stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 60_000,
  });
}

function exercise(mode = 'open') {
  const base = path.join(scratch, `case-${++cases}`);
  const root = path.join(base, 'product');
  const home = path.join(base, 'home');
  const origin = path.join(base, 'origin.git');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(home);
  write(path.join(base, 'driver.mjs'), DRIVER);
  write(path.join(base, 'stdin.mjs'), PRELOAD);
  const o = { base, root, home, origin, mode, source: releases(), sourceName: SOURCE, before: BEFORE, target: TARGET, result: path.join(base, 'result.json') };
  git(root, 'init', '-q', '-b', 'main');
  write(path.join(root, 'rational-trains.product.conf'), 'RT_APP_DIR=.\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_COPY_UPDATE_RELEASE=none\n');
  const seed = child(o, BEFORE);
  assert.equal(seed.status, 0, `the installed copy is laid: ${seed.stderr}`);
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'installed product');
  if (mode === 'allow') {
    const newer = child(o, TARGET);
    assert.equal(newer.status, 0, newer.stderr);
    const rules = JSON.parse(fs.readFileSync(path.join(root, 'rational-trains/train/setup/templates/claude-allow.json'), 'utf8'));
    write(path.join(root, '.claude/settings.json'), JSON.stringify(rules));
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'Rational Trains update with its allow rules');
  }
  git(base, 'clone', '-q', '--bare', root, origin);
  git(root, 'remote', 'add', 'origin', PRODUCT);
  git(root, 'config', `url.${origin}.insteadOf`, PRODUCT);
  git(root, 'fetch', '-q', 'origin');
  const installed = spawnSync(process.execPath, [path.join(root, 'rational-trains/train/push-guard.mjs'), '--install'], {
    cwd: root, env: { ...env, HOME: home, RT_PRODUCT_ROOT: root }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000,
  });
  assert.equal(installed.status, 0, `the real guard installs: ${installed.stderr}`);
  assert.match(fs.readFileSync(path.join(root, '.git/hooks/pre-push'), 'utf8'), /push-guard\.mjs/);
  const ran = child(o);
  assert.ok(fs.existsSync(o.result), `the updater must load and return, not die or time out: ${ran.stderr || ran.error}`);
  const result = JSON.parse(fs.readFileSync(o.result, 'utf8'));
  const pushes = result.calls.filter(c => c.args[0] === 'push');
  const diagnostic = [...result.lines, ...pushes.map(p => p.stderr)].join('\n');
  return { ...o, ...result, pushes, diagnostic };
}

test('[2546-174e4a] the page-root update pushes its branch through the installed guard with closed stdin', () => {
  const r = exercise();
  assert.equal(r.stdinTTY, false);
  assert.equal(r.stdin, '');
  assert.match(r.diagnostic, /the trial: passed in /, r.diagnostic);
  assert.equal(r.pushes.length, 1, r.diagnostic);
  assert.equal(r.code, 0, r.diagnostic);
  assert.doesNotMatch(r.diagnostic, /git push failed/);
  assert.equal(git(r.origin, 'show', `refs/heads/rational-trains/v${TARGET}:rational-trains/VERSION`), TARGET);
  assert.match(r.diagnostic, /PR #7 opened/);
  assert.equal(fs.readFileSync(path.join(r.root, 'rational-trains/VERSION'), 'utf8').trim(), BEFORE);
});

for (const [mode, label] of [['lower', 'the copy and lowered baselines'], ['allow', "the rollback's allow-rules branch"], ['delete', 'remote branch removal from the primary checkout']]) {
  test(`[2546-ffaf76] ${label} use the git folder as RT_PRODUCT_ROOT`, () => {
    const r = exercise(mode);
    assert.ok(r.pushes.length, r.diagnostic);
    // Check actual child environments rather than the spelling of a helper or
    // a new export: every call through u.git must establish its own root.
    for (const call of r.pushes) {
      assert.equal(call.root, call.dir, `git ${call.args.join(' ')}\n${r.diagnostic}`);
      assert.equal(call.status, 0, r.diagnostic);
    }
    if (mode === 'lower') {
      assert.equal(r.pushes.length, 2, r.diagnostic);
      assert.equal(git(r.origin, 'show', `rational-trains/v${TARGET}:fixture-baseline.json`), '{"remaining":0}');
    } else if (mode === 'allow') {
      assert.ok(r.pushes[0].args.includes(`rational-trains/v${BEFORE}-allow`), r.diagnostic);
      assert.equal(git(r.origin, 'ls-tree', '--name-only', `rational-trains/v${BEFORE}-allow`, '--', '.claude/settings.json'), '', 'the file containing only factory rules is removed');
    } else {
      assert.equal(r.pushes.length, 2, r.diagnostic);
      assert.equal(r.pushes[1].dir, r.root);
      assert.ok(r.pushes[1].args.includes('--delete'), r.diagnostic);
      assert.equal(git(r.origin, 'branch', '--list', `rational-trains/v${TARGET}`), '');
    }
  });
}
