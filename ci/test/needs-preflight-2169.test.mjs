// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { main, parseNeeds, REFUSED, refusalOf, TITLE } from '../needs-preflight.mjs';
import { triggersOf } from '../../lib/code-host/github/workflows.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const SHA = 'c'.repeat(40);
const NEEDS = '{"platform": "darwin", "arch": "arm64", "tools": ["tmux"], "session": "gui"}';
const WORKFLOWS = path.join(systemRoot(), '.github', 'workflows');
const noWorkflows = !fs.existsSync(WORKFLOWS) && 'skip: no .github/workflows, which the published tree leaves out (#2200)';
const FLOW = noWorkflows ? '' : fs.readFileSync(path.join(WORKFLOWS, 'macos-smoke.yml'), 'utf8');

/** A Mac as the preflight sees it, recording what it runs. @param {{ tools?: string[], gui?: boolean, platform?: string, arch?: string, installs?: boolean }} [o] */
function mac({ tools = ['tmux'], gui = true, platform = 'darwin', arch = 'arm64', installs = true } = {}) {
  const have = new Set(tools);
  const ran = /** @type {string[][]} */ ([]);
  const machine = {
    platform: () => platform,
    arch,
    has: (/** @type {string} */ t) => have.has(t),
    run: (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
      ran.push([cmd, ...args]);
      if (installs) have.add(args[args.length - 1]);
      return { status: installs ? 0 : 1 };
    },
    guiSession: () => gui,
  };
  return { machine, ran };
}

/** @param {string} runner @param {ReturnType<typeof mac>} m @param {string} [needs] */
function preflight(runner, m, needs = NEEDS) {
  const out = /** @type {string[]} */ ([]);
  const err = /** @type {string[]} */ ([]);
  const code = main(['--needs', needs, '--runner', runner, '--sha', SHA, '--run', '77', '--attempt', '2'], { machine: m.machine, print: (s) => out.push(s), warn: (s) => err.push(s) });
  return { code, out, err };
}

/** The annotation GitHub makes of an ::error line. @param {string} line */
const annotationOf = (line) => {
  const m = /^::error title=([^:]*)::(.*)$/.exec(line);
  return m && { annotation_level: 'failure', title: m[1], message: decodeURIComponent(m[2]) };
};

// protects: [2169-92e582] a runner that has the declared tool refused, or a self-hosted one given an install
test('[2169-92e582] a tool present: every need met, nothing installed, exit 0, on a self-hosted runner and a hosted one', () => {
  for (const runner of ['self-hosted', 'github-hosted']) {
    const m = mac();
    const r = preflight(runner, m);
    assert.equal(r.code, 0);
    assert.deepEqual(m.ran, []);
    assert.match(r.out.join('\n'), /^needs: met on this (?:self-)?hosted runner \(darwin, arm64, tmux, gui session\)$/);
  }
});

// protects: [2169-92e582] a self-hosted runner without tmux sent into the tests (a red test), or given a brew install it may not run
test('[2169-92e582] a tool missing on a self-hosted runner: refused with the need named, a distinct exit, nothing installed', () => {
  const m = mac({ tools: [] });
  const r = preflight('self-hosted', m);
  assert.equal(r.code, REFUSED);
  assert.notEqual(REFUSED, 1, 'a refusal is never the exit of a failed step');
  assert.deepEqual(m.ran, []);
  assert.equal(r.out.length, 1);
  assert.ok(r.out[0].startsWith(`::error title=${TITLE}::refused: this self-hosted runner lacks tmux (not installed, and a check installs nothing on a self-hosted runner) `));
  assert.deepEqual(refusalOf(annotationOf(r.out[0]) ?? {}), { needs: ['tmux'], why: 'refused: this self-hosted runner lacks tmux (not installed, and a check installs nothing on a self-hosted runner)', sha: SHA, run: 77, attempt: 2 });
  const unknown = preflight('', mac({ tools: [] }));
  assert.equal(unknown.code, REFUSED, 'a runner that does not say it is hosted is treated as self-hosted');
});

// protects: [2169-92e582] a runner started as a system service sent into the launchd test (launchctl bootout exited 125)
test('[2169-92e582] no GUI login session: refused with the need named, before any test', () => {
  const r = preflight('self-hosted', mac({ gui: false }));
  assert.equal(r.code, REFUSED);
  assert.deepEqual(refusalOf(annotationOf(r.out[0]) ?? {})?.needs, ['gui session']);
  assert.match(r.out[0], /lacks gui session \(no gui\/<uid> domain: a runner started as a system service has none\)/);
  const linux = preflight('self-hosted', mac({ platform: 'linux', arch: 'x64', tools: [] }));
  assert.deepEqual(refusalOf(annotationOf(linux.out[0]) ?? {})?.needs, ['darwin', 'arm64', 'tmux', 'gui session'], 'every unmet need is named at once');
});

// protects: the hosted runner losing today's brew install, or a failed install read as a refusal
test('a tool missing on a hosted runner is installed as today; an install that fails is a red step (exit 1), never a refusal', () => {
  const m = mac({ tools: [] });
  const r = preflight('github-hosted', m);
  assert.deepEqual([r.code, m.ran], [0, [['brew', 'install', 'tmux']]]);
  const broken = preflight('github-hosted', mac({ tools: [], installs: false }));
  assert.deepEqual([broken.code, broken.out.some((l) => l.startsWith('::error')), broken.err], [1, false, ['needs-preflight: brew install tmux failed on a hosted runner']]);
});

test('a declaration it cannot read whole is a usage error, never a pass; a refusal marker is read only whole and under its title', () => {
  for (const needs of ['{"tools": ["tmux"], "gpu": true}', '{"tools": "tmux"}', '{"tools": ["tmux; rm -rf /"]}', '{"session": "tty"}', 'not json']) assert.equal(preflight('self-hosted', mac(), needs).code, 64, needs);
  assert.equal(main(['--needs', NEEDS, '--sha', SHA], { machine: mac().machine, print: () => {}, warn: () => {} }), 64);
  const line = preflight('self-hosted', mac({ tools: [] })).out[0];
  const a = /** @type {{ annotation_level: string, title: string, message: string }} */ (annotationOf(line));
  assert.equal(refusalOf({ ...a, annotation_level: 'warning' }), null);
  assert.equal(refusalOf({ ...a, title: 'Error' }), null);
  assert.equal(refusalOf({ ...a, message: a.message.replace(/"attempt":2/, '"attempt":"2"') }), null);
  assert.equal(refusalOf({ ...a, message: 'refused, with no marker' }), null);
});

// protects: [2169-92e582] the workflow's needs block or runner expression drifting from what the preflight and the settings page read
// protects: [2955-9c6f81] a change to what the preflight's refusal reads merged with no macOS proof
// protects: [2476-c546e1] a tree without .github/workflows failing here on the missing file instead of skipping
test("[2169-92e582] macos-smoke declares its needs at its top, takes its runner from RT_RUNNER_MACOS_ARM64 with macos-latest as the default, and runs the preflight before its tests", { skip: noWorkflows }, () => {
  const declared = /^env:\n {2}RT_NEEDS: '([^']+)'$/m.exec(FLOW);
  assert.ok(declared, 'a top-level env: block holds RT_NEEDS');
  assert.deepEqual(parseNeeds(declared[1]), { platform: 'darwin', arch: 'arm64', tools: ['tmux'], session: 'gui' });
  assert.ok(FLOW.indexOf('\nenv:\n') < FLOW.indexOf('\njobs:\n'));
  assert.match(FLOW, /^ {4}runs-on: \$\{\{ vars\.RT_RUNNER_MACOS_ARM64 && fromJSON\(vars\.RT_RUNNER_MACOS_ARM64\) \|\| 'macos-latest' \}\}$/m);
  const steps = FLOW.slice(FLOW.indexOf('    steps:'));
  const pre = steps.indexOf('node ci/needs-preflight.mjs --needs "$RT_NEEDS" --runner "$RUNNER_ENVIRONMENT"');
  assert.ok(pre > 0 && pre < steps.indexOf('--test'), 'the preflight runs before any test');
  assert.match(steps, /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/, "the refusal is bound to the PR head, the commit its check run reports");
  const paths = triggersOf(FLOW).pull_request?.paths ?? [];
  for (const file of ['ci/needs-preflight.mjs', 'lib/code-host/hosts.mjs', 'lib/code-host/github/needs-refusal.mjs', 'ci/test/needs-preflight-2169.test.mjs', 'ci/test/needs-refusal-2169.test.mjs']) assert.ok(paths.includes(file), `${file} starts macos-smoke`);
});
