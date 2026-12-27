import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { treeFiles } from '../../lib/boundary.mjs';
import { callLine, hookScript } from '../../train/push-guard.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** Every .sh file and every shell script, by the side it runs on: a user-side one is held to macOS's bash 3.2 and BSD tools. */
const SIDES = Object.freeze([
  { glob: 'train/*.sh', side: 'user', why: "the dispatcher, the gate, the push and the watchdog run on the person's machine" },
  { glob: 'train/watch/train-watch', side: 'user', why: "the person's view of a train" },
  { glob: 'train/watch/tw', side: 'user', why: "the person's dashboard of every deployment's train-watch (#732)" },
  { glob: 'ci/cloud-test.sh', side: 'user', why: "a lane's test run starts here" },
  { glob: 'ci/cloud-e2e.sh', side: 'user', why: "a car's flows start here" },
  { glob: 'ci/cloud-sweep.sh', side: 'user', why: "the close-out's sweep starts here" },
  { glob: 'ci/lib.sh', side: 'user', why: 'sourced by the three above' },
  { glob: 'ci/runner-build.sh', side: 'user', why: "ensure_runner builds RT_RUNNER_REGISTRY's image on the person's machine (#2231)" },
  { glob: 'ci/local-run.sh', side: 'user', why: 'the Cloud Build step on this machine, under RT_GCP_PROJECT=none (#213)' },
  { glob: 'ci/run-tests.sh', side: 'user', why: "the image's step, and a local run's too (ci/local-run.sh), so a Mac's" },
  { glob: 'ci/coverage-daily.sh', side: 'user', why: 'a person schedules the nightly builds from their machine' },
  { glob: 'ci/coverage-worktree.sh', side: 'user', why: "a conductor's close-out runs the coverage build here (#1188)" },
  { glob: 'cloud-reviewer/deploy.sh', side: 'user', why: "a person deploys the reviewer's job from their machine" },
  { glob: 'quality/setup.sh', side: 'user', why: "a person's setup of the journal" },
  { glob: 'quality/probe.sh', side: 'user', why: "a person deploys the probe's job from their machine" },
  { glob: 'quality/telemetry/deploy.sh', side: 'user', why: "a person deploys the telemetry receiver from their machine" },
  { glob: 'bin/install.sh', side: 'user', why: "a person's install, before anything else of ours is on their machine (#2669)" },
  { glob: 'bin/rt', side: 'user', why: "the launcher a person and every host call, before any Node of ours runs (#2670)" },
  { glob: 'bin/rt-node', side: 'user', why: "what a host starts the plugin's server, the session hook and the watchdog with (#2671)" },
  { glob: 'lib/code-host/github/release-source.sh', side: 'user', why: 'part of install.sh (#2669)' },
  { glob: 'ci/test/fixtures/stub.sh', side: 'user', why: "the tests' stand-in tools, on a Mac too" },
  { glob: 'ci/test/fixtures/rt-launcher-1.sh', side: 'user', why: 'bin/rt as 0.8.9 and 0.8.10 installed it, on a Mac too (#2750)' },
  { glob: 'ci/e2e-run.sh', side: 'image', why: 'runs in the Linux runner image' },
  { glob: 'ci/sweep-*.sh', side: 'image', why: 'runs in the Linux runner image' },
  { glob: 'cloud-reviewer/entrypoint.sh', side: 'image', why: 'runs in the Linux runner image' },
]);

const BASH4 = Object.freeze([
  ['declare -A or local -A', /\b(?:declare|local|typeset)\s+-[a-zA-Z]*A/],
  ['mapfile or readarray', /\b(?:mapfile|readarray)\b/],
  ['${x,,} or ${x^^}', /\$\{[A-Za-z_]\w*(?:\[[^\]]*\])?[,^]/],
  ['${x@Q}', /\$\{[^}]*@[QEPAa]\}/],
  ['|&', /\|&/],
  ['&>>', /&>>/],
  ['coproc', /\bcoproc\b/],
  ['declare -n or local -n', /\b(?:declare|local|typeset)\s+-[a-zA-Z]*n\b/],
  ['wait -n', /\bwait\s+-n\b/],
]);

const AT = String.raw`(?:^|[\s;&|(!{])`;
const GNU = Object.freeze([
  ['flock', new RegExp(`${AT}flock\\s`)],
  ['timeout', new RegExp(`${AT}timeout\\s+[-"$\\d]`)],
  ['nproc', /(?:\$\(|`|^\s*|[;&|]\s*)nproc\b/],
  ['/proc/', /\/proc\//],
  ['free', new RegExp(`${AT}free\\s+-`)],
  ['date -d', /\bdate\s+(?:-[a-zA-Z]+\s+)*(?:-d\b|--date)/],
  ['readlink -f', /\breadlink\s+-[a-zA-Z]*f/],
  ['sha256sum', /\bsha256sum\b/],
  ['-printf', /\s-printf\b/],
  ['getent', /\bgetent\b/],
  ['install -D', /\binstall\s+-[a-zA-Z]*D/],
  ['systemctl', /\bsystemctl\b/],
  ['stat -c', /\bstat\s+-c\b/],
  ['sed -i with no suffix', /\bsed\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*i(?:\s|$)/],
  ['grep -P', /\bgrep\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*P/],
  ['xargs -r', /\bxargs\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*r\b/],
]);

const ALLOWED = Object.freeze([
  { file: 'train/dispatch.sh', pattern: /else flock "\$@"/, why: 'Linux keeps flock(1); darwin takes lib/lock.mjs' },
  { file: 'train/dispatch.sh', pattern: /getent/, why: 'only where getent is there and HOME is unset; macOS reads dscl' },
  { file: 'train/gate.sh', pattern: /then timeout "\$@"; else node/, why: "bounded's first try: GNU timeout, else lib/timeout.mjs" },
  { file: 'train/gate.sh', pattern: /nproc 2>\/dev\/null \|\| sysctl -n hw\.logicalcpu/, why: 'nproc first, sysctl hw.logicalcpu on macOS' },
  { file: 'train/gate.sh', pattern: /GATE_LOADAVG_FILE:-\/proc\/loadavg/, why: "read_load's first try: /proc/loadavg where it is readable, else sysctl vm.loadavg" },
  { file: 'train/watch/train-watch', pattern: /date -d .*\|\| date -[jr] /, why: 'GNU date first, then BSD date -j or -r' },
  { file: 'train/watch/train-watch', pattern: /\/proc\/loadavg|nproc|free -m/, why: "inside [ -r /proc/loadavg ]; macOS takes node's os.loadavg in its else branch" },
  { file: 'ci/cloud-test.sh', pattern: /command -v sha256sum .*shasum -a 256/, why: 'sha256sum where it is there, else shasum -a 256' },
  { file: 'bin/install.sh', pattern: /command -v sha256sum .*shasum -a 256|neither sha256sum nor shasum/, why: 'sha256sum where it is there, else shasum -a 256' },
  { file: 'ci/run-tests.sh', pattern: /timeout -k 10/, why: 'a local run defines timeout() as lib/timeout.mjs above it (rt#211)' },
]);

/** Node: who alone may read or spawn what differs between the platforms. */
const NODE_ONLY = Object.freeze([
  { what: 'process.platform is read', pattern: /\bprocess\.platform\b/, only: 'lib/platform.mjs' },
  { what: '.credentials.json is read', pattern: /['"`]\.credentials\.json['"`]/, only: 'lib/claude-login.mjs' },
  { what: 'flock is spawned', pattern: /\b(?:spawn|spawnSync|execFile|execFileSync)\(\s*['"`]flock['"`]|\[\s*['"`]flock['"`]\s*\]/, only: 'lib/lock.mjs' },
]);

const globRe = (/** @type {string} */ glob) => new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`);
const sideOf = (/** @type {string} */ file) => SIDES.find((s) => globRe(s.glob).test(file));

/** Each forbidden construct on a line that is not a comment, as `file:line: what`, with the allowed entries it met. */
function hitsOf(/** @type {string} */ file, /** @type {string} */ text, allowed = ALLOWED) {
  const hits = [];
  const used = new Set();
  text.split('\n').forEach((line, i) => {
    if (/^\s*#/.test(line)) return;
    for (const [what, re] of [...BASH4, ...GNU]) {
      if (!re.test(line)) continue;
      const entry = allowed.find((a) => a.file === file && a.pattern.test(line));
      if (entry) used.add(entry);
      else hits.push(`${file}:${i + 1}: ${what}`);
    }
  });
  return { hits, used };
}

const tracked = () => treeFiles(ROOT);

function firstLine(/** @type {string} */ file) {
  const fd = fs.openSync(path.join(ROOT, file), 'r');
  try {
    const buf = Buffer.alloc(64);
    return buf.subarray(0, fs.readSync(fd, buf, 0, 64, 0)).toString('utf8').split('\n')[0];
  } finally {
    fs.closeSync(fd);
  }
}

const SHEBANG = /^#!.*\b(?:ba)?sh\b/;
/** A test's one-line sh stand-ins are no script a person runs. */
const standIn = (/** @type {string} */ file) => file.startsWith('ci/test/fixtures/');
const scripts = () => tracked().filter((f) => f.endsWith('.sh') || (!standIn(f) && fs.lstatSync(path.join(ROOT, f)).isFile() && SHEBANG.test(firstLine(f))));
const read = (/** @type {string} */ file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('#193 every .sh file and every shell script is listed as user-side or image-side, and every entry names one', () => {
  const found = scripts();
  assert.deepEqual(found.filter((f) => !sideOf(f)), [], 'a script with no side: add it to SIDES with its reason');
  assert.deepEqual(SIDES.filter((s) => !found.some((f) => globRe(s.glob).test(f))).map((s) => s.glob), [], 'an entry that names no script');
});

test("#193 the user-side scripts use no bash 4 construct and no GNU or Linux-only tool outside an allowed line, and every allowed line is met", () => {
  const user = scripts().filter((f) => sideOf(f)?.side === 'user');
  assert.ok(user.includes('train/gate.sh') && user.includes('train/watch/train-watch'));
  const used = new Set();
  const hits = user.flatMap((f) => {
    const r = hitsOf(f, read(f));
    for (const e of r.used) used.add(e);
    return r.hits;
  });
  assert.deepEqual(hits, []);
  assert.deepEqual(ALLOWED.filter((a) => !used.has(a)).map((a) => `${a.file} ${a.pattern}`), [], 'an allowed entry that matches nothing: take it out');
});

test('#193 a planted nproc in gate.sh outside an allowed line fails, naming train/gate.sh and its line', () => {
  const lines = read('train/gate.sh').split('\n');
  lines.splice(20, 0, 'cores=$(nproc)');
  assert.deepEqual(hitsOf('train/gate.sh', lines.join('\n')).hits, ['train/gate.sh:21: nproc']);
  assert.deepEqual(hitsOf('x.sh', 'declare -A m\nv=${x,,}\nmapfile -t a < f\nsed -i "s/a/b/" f\n# readlink -f is a comment').hits, ['x.sh:1: declare -A or local -A', 'x.sh:2: ${x,,} or ${x^^}', 'x.sh:3: mapfile or readarray', 'x.sh:4: sed -i with no suffix']);
});

test('#193 Node reads process.platform only in lib/platform.mjs, .credentials.json only in lib/claude-login.mjs, and spawns flock only in lib/lock.mjs', () => {
  const code = tracked().filter((f) => /\.[cm]?js$/.test(f) && !/(?:^|\/)test\/|\.test\./.test(f));
  for (const rule of NODE_ONLY) {
    const at = code.filter((f) => rule.pattern.test(read(f)));
    assert.deepEqual(at, [rule.only], `${rule.what} only in ${rule.only}`);
  }
});

test('#1503 the pre-push hook push-guard.mjs --install writes, and the line it prints for another hook, are /bin/sh with no bash 4 construct and no GNU or Linux-only tool', () => {
  const script = hookScript({ node: '/usr/local/bin/node', installed: '/Users/x/repo/rational-trains/train/push-guard.mjs', relative: 'rational-trains/train/push-guard.mjs', kept: '/Users/x/repo/.git/hooks/pre-push.kept' });
  assert.equal(script.split('\n')[0], '#!/bin/sh');
  assert.deepEqual(hitsOf('train/push-guard.mjs', `${script}${callLine('/usr/local/bin/node', '/Users/x/repo/rational-trains/train/push-guard.mjs')}\n`, []).hits, []);
});
