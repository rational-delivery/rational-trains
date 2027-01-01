// A product on a pin, its machine and its forge, over releases of this very system from 0.8.10 on, which bin/install.sh takes from
// a folder that stands for GitHub: what the updater itself runs is real, a tool that is slow or reaches outside is stood in (#2825).
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { contentsOf, difference, laidCheck, sha256 } from '../../../lib/laid.mjs';
import { lay } from '../../../lib/lay.mjs';
import { IGNORE_LINE, PIN_FILE, pinText, readPin } from '../../../lib/pin.mjs';
import { installInTurn, LAY_MS } from '../../../lib/release-install.mjs';
import { COPY_FILE, PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../../../lib/system-root.mjs';
import { PRODUCT_FACTS_ENV, VERSION_LINE_ENV } from '../../../lib/test-names.mjs';
import { check } from '../../copy-integrity.mjs';
import { refresh } from '../../copy-refresh.mjs';
import { buildArtifact } from '../../../train/release-artifact.mjs';
import { runCommand, trialFolder } from '../../../train/update-trial.mjs';
import { update } from '../../../train/update.mjs';
import { OWN_PR } from './gh-answers.mjs';
import { putAll } from './laid-release.mjs';
import { runtimeOf } from './pinned-releases.mjs';
import { copySystem } from './product.mjs';

export const [OLD, R1, R2, R3] = ['0.8.10', '0.8.11', '0.8.12', '0.8.13'];
const CONF = 'rational-trains.product.conf';
export const SKILL = 'skills/train-depot/SKILL.md';
/** One setting of the machine, by the name each release reads it under: only both renames, in order, end at the last. */
const NAMES = Object.freeze({ [R1]: 'RT_CODEX_PLAN_USD', [R2]: 'RT_CODEX_PLAN_DOLLARS', [R3]: 'RT_CODEX_PLAN_MONEY' });
export const envText = (/** @type {string} */ version) => `# this machine runs this deployment\n${NAMES[version] ?? NAMES[R1]}=100\n`;

export const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-updates-')));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });
// The trial's children read the product's own file, never the lanes' pinned facts.
for (const k of Object.keys({ ...PRODUCT_FACTS_ENV, ...VERSION_LINE_ENV })) delete process.env[k];

const [BIN, PUBLISHED] = ['bin', 'published'].map((n) => path.join(dir, n));
const CURL = `#!/bin/sh
out='' url=''
while [ $# -gt 0 ]; do case $1 in -o) out=$2; shift ;; https://*) url=$1 ;; esac; shift; done
echo "$url" >> '${dir}/curl.log'
from='${PUBLISHED}'/\${url#https://github.com/${PUBLIC_SOURCE}/releases/download/}
[ -f "$from" ] || { echo "curl: (22) 404: $url" >&2; exit 22; }
if [ -n "$out" ]; then exec cp "$from" "$out"; fi
exec cat "$from"
`;
fs.mkdirSync(BIN);
for (const tool of ['systemctl', 'systemd-run', 'loginctl', 'launchctl', 'crontab']) fs.writeFileSync(path.join(BIN, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
fs.writeFileSync(path.join(BIN, 'curl'), CURL, { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

export const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export const read = (/** @type {string} */ file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const edit = (/** @type {string} */ file, /** @type {(text: string) => string} */ change) => fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')));

const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
fs.rmSync(path.join(SYSTEM, 'changelog.d'), { recursive: true, force: true });
putAll(SYSTEM, { 'changelog.d/86.md': '**Change:** fix\n\n- **A note of the system** (#86).\n' });
git(SYSTEM, 'init', '-q', '-b', 'main');
/** @type {object[]} */
const migrations = [];
for (const [i, version] of [OLD, R1, R2, R3].entries()) {
  const [was, now] = [NAMES[[OLD, R1, R2, R3][i - 1]], NAMES[version]];
  if (was) {
    migrations.push({ version, settings: { renamed: [[was, now]], removed: [] }, machine: [] });
    edit(path.join(SYSTEM, 'lib/settings.mjs'), (t) => t.replace(new RegExp(`variable: '${was}',(?: was: '\\w+',)?`), `variable: '${now}', was: '${was}',`));
  }
  edit(path.join(SYSTEM, 'lib/update-migrations.mjs'), (t) => t.replace(/^export const MIGRATIONS = .*$/m, `export const MIGRATIONS = Object.freeze(${JSON.stringify(migrations)});`));
  if (i) fs.rmSync(path.join(SYSTEM, `lib/only-${[OLD, R1, R2, R3][i - 1]}.mjs`));
  fs.appendFileSync(path.join(SYSTEM, SKILL), `\nAs ${version} has it.\n`);
  putAll(SYSTEM, { VERSION: `${version}\n`, [`lib/only-${version}.mjs`]: 'export {};\n', 'CHANGELOG.md': `# Changelog\n\n## ${version} — 2026-12-28\n\n- **Release ${version}** (#2825).\n` });
  git(SYSTEM, 'add', '-A');
  git(SYSTEM, 'commit', '-qm', version);
  git(SYSTEM, 'tag', '-a', `v${version}`, '-m', version);
  buildArtifact({ tag: `v${version}`, out: path.join(PUBLISHED, `v${version}`), from: SYSTEM });
}
const digestOf = (/** @type {string} */ version) => sha256(fs.readFileSync(path.join(PUBLISHED, `v${version}`, 'manifest.json')));

const PRODUCT_URL = 'https://github.com/example-owner/example-product.git';
const LINES = ['RT_VERSION_FILE=VERSION', 'RT_VERSION_LINE=1.0', 'RT_VERSION_MANIFEST=none', 'RT_NOTES_CHANGELOG=CHANGELOG.md', 'RT_NOTES_CLIENT=none', 'RT_NOTES_GENERATE=none', 'RT_STATIC_BASELINES=none', 'RT_AUTOPILOT_DECIDED=full 2026-12-01', 'RT_TEST_ONE=none'];

/** The release `version` under `home`, by the installer. @param {string} home @param {string} version */
export function installed(home, version) {
  const { why } = installInTurn(['--release-only'], LAY_MS, { home, env: process.env, version });
  assert.equal(why, null);
}

/** What the product holds on main: a pin of `version`, or the copy a refresh lays, and its skills as setup syncs them. @param {string} root @param {string} home @param {{ version: string, pin: boolean, source?: string }} o */
function hold(root, home, { version, pin, source = PUBLIC_SOURCE }) {
  for (const rel of [SYSTEM_FOLDER, COPY_FILE, PIN_FILE]) fs.rmSync(path.join(root, rel), { recursive: true, force: true });
  git(root, 'add', '-A');
  if (pin) {
    putAll(root, { [PIN_FILE]: pinText({ release: version, manifest: digestOf(version), source }), '.gitignore': `${IGNORE_LINE}\n` });
    lay(root, undefined, { home });
  } else {
    putAll(root, { '.gitignore': 'node_modules/\n' });
    refresh({ root, tag: `v${version}`, source, from: SYSTEM, log: () => {} });
  }
  execFileSync(process.execPath, [path.join(root, SYSTEM_FOLDER, 'lib/skills.mjs'), '--sync', root], { cwd: root, env: { ...process.env, HOME: home, RT_PRODUCT_ROOT: root }, stdio: 'pipe' });
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', `${pin ? 'the pin' : 'the copy'}: ${version}`);
  git(root, 'push', '-q', 'origin', 'HEAD:main');
}

let cases = 0;
/** @typedef {ReturnType<typeof deployment>} Deployment */
/**
 * A deployment of the product at `version`, its dispatcher's worktree on it. @param {{ version?: string, pin?: boolean, source?: string }} [o] source: the pin's, a release of it laid here by hand
 */
export function deployment({ version = R1, pin = true, source } = {}) {
  const base = path.join(dir, `case-${++cases}`);
  const [origin, repo, home, wt] = ['origin.git', 'product', 'home', 'dispatcher'].map((n) => path.join(base, n));
  const node = runtimeOf(home);
  fs.mkdirSync(path.dirname(node), { recursive: true });
  fs.symlinkSync(process.execPath, node);
  process.env.HOME = home;
  if (pin) installed(home, version);

  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  fs.cpSync(fileURLToPath(new URL('blank-product', import.meta.url)), repo, { recursive: true });
  fs.appendFileSync(path.join(repo, CONF), `${LINES.join('\n')}\n`);
  putAll(repo, { VERSION: '1.0.0.0\n', 'CHANGELOG.md': '# Changelog\n\n<!-- new entries go directly below this line -->\n\n## 1.0.0.0 — 2026-12-01\n\n- The first release.\n' });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', PRODUCT_URL);
  git(repo, 'config', `url.${origin}.insteadOf`, PRODUCT_URL);
  hold(repo, home, { version, pin, source });
  git(repo, 'fetch', '-q', 'origin');
  putAll(repo, { 'rational-trains.env': envText(version) });
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  git(repo, 'worktree', 'add', '-q', '--detach', wt, 'origin/main');
  if (pin) lay(wt, undefined, { home });

  const env = { ...process.env, HOME: home, DISPATCH_CHECKOUT: repo, DISPATCH_WORKTREE: wt, DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT']) delete env[k];
  return { base, origin, repo, home, wt, env, envFile: path.join(repo, 'rational-trains.env'), trial: path.join(base, trialFolder(repo)) };
}

/** main holds `o` now, by a pull request of another machine. @param {Deployment} p @param {{ version: string, pin: boolean }} o */
export function mergedElsewhere(p, o) {
  const other = fs.mkdtempSync(path.join(p.base, 'other-'));
  const [home, desk] = ['home', 'desk'].map((n) => path.join(other, n));
  fs.mkdirSync(path.dirname(runtimeOf(home)), { recursive: true });
  fs.symlinkSync(process.execPath, runtimeOf(home));
  installed(home, o.version);
  git(dir, 'clone', '-q', p.origin, desk);
  hold(desk, home, o);
}

/** A commit on main by a person in a clone of their own. @param {Deployment} p @param {(at: string) => void} change */
export function committed(p, change) {
  const at = fs.mkdtempSync(path.join(p.base, 'person-'));
  git(dir, 'clone', '-q', p.origin, at);
  change(at);
  git(at, 'add', '-A');
  git(at, 'commit', '-qm', 'a change');
  git(at, 'push', '-q', 'origin', 'HEAD:main');
}

/** This checkout follows main, its release laid as a session start lays it. @param {Deployment} p */
export function pulled(p) {
  git(p.repo, 'pull', '-q', '--ff-only', 'origin', 'main');
  if (readPin(p.repo)) lay(p.repo, undefined, { home: p.home });
}

/** Every installed release against its own manifest and the published one. @param {Deployment} p */
export function releasesWhole({ home }) {
  const versions = fs.existsSync(releasesDir(home)) ? fs.readdirSync(releasesDir(home)) : [];
  for (const version of versions) {
    const at = path.join(releasesDir(home), version);
    const manifest = fs.readFileSync(path.join(at, 'manifest.json'));
    assert.equal(sha256(manifest), digestOf(version), version);
    assert.deepEqual(difference(JSON.parse(String(manifest)).files, contentsOf(at)), { changed: [], added: [], missing: [] }, version);
  }
  return versions;
}

/** What no refused or failed run may change: main, its branches, the worktrees, the dispatcher's commit and the settings. @param {Deployment} p */
export const unmoved = ({ origin, repo, wt, envFile }) => [git(origin, 'for-each-ref'), git(repo, 'branch', '--list'), git(repo, 'worktree', 'list'), git(repo, 'status', '--porcelain'), git(wt, 'rev-parse', 'HEAD'), git(wt, 'status', '--porcelain'), read(envFile)];

/** The release each side names and whether the dispatcher's folder is that release whole. @param {Deployment} p */
export function standing({ origin, wt }) {
  const pin = readPin(wt);
  return { main: readPin(origin, { ref: 'main' })?.release ?? null, runs: read(path.join(wt, SYSTEM_FOLDER, 'VERSION'))?.trim(), laid: pin && laidCheck(wt, pin).state };
}

const PULL = 'https://github.com/example-owner/example-product/pull/7';

/** The forge: one pull request of the product, and the system's releases. @param {Deployment} p */
export function forge(p) {
  const g = { merged: false, head: '', title: '', /** @type {string[]} */ files: [], gh: (/** @type {string[]} */ _args) => '', merge: () => {} };
  g.merge = () => {
    const tmp = fs.mkdtempSync(path.join(p.base, 'merge-'));
    git(dir, 'clone', '-q', p.origin, tmp);
    git(tmp, 'merge', '-q', '--no-ff', '-m', 'Merge', `origin/${g.head}`);
    git(tmp, 'push', '-q', 'origin', 'main');
    g.merged = true;
  };
  const view = (/** @type {string[]} */ args) => {
    if (!g.head) throw new Error('no pull requests found for branch');
    const state = g.merged ? 'MERGED' : 'OPEN';
    if (args.includes('number,state,url,headRefOid') || args.includes(OWN_PR)) return JSON.stringify({ number: 7, state, url: PULL, headRefOid: git(p.origin, 'rev-parse', g.head) });
    if (args.includes('state')) return `${state}\n`;
    return args.includes('title') ? 'v1.0.0.1 Rational Trains\n' : '';
  };
  g.gh = (args) => {
    const url = args.find((a) => a.startsWith('repos/')) ?? '';
    if (url.endsWith('/git/matching-refs/tags/v')) return [OLD, R1, R2, R3].map((v) => `refs/tags/v${v}`).join('\n');
    const at = /contents\/CHANGELOG\.md\?ref=(v[\d.]+)$/.exec(url)?.[1];
    if (at) return git(SYSTEM, 'show', `${at}:CHANGELOG.md`);
    if (args[1] === 'create') {
      [g.head, g.title] = ['--head', '--title'].map((f) => args[args.indexOf(f) + 1]);
      g.files = git(p.origin, 'diff', '--name-only', `main...${g.head}`).split('\n');
      return `${PULL}\n`;
    }
    if (args[1] === 'view') return view(args);
    throw new Error(`gh: unexpected ${args.join(' ')}`);
  };
  return g;
}

const SMOKE = { ok: { status: 0, stdout: 'system smoke: ok, 7 checks\n', stderr: '' }, bad: { status: 1, stdout: 'FAILED  imports rational-trains/train/dispatch.mjs (exit 1)\n', stderr: '' } };
/** The deployment check is each checkout's own loader; `broken`: the checkouts whose release does not start. @param {(root: string) => boolean} broken @returns {import('../../../train/update-trial.mjs').Run} */
export const tools = (broken) => (cmd, args, options = {}) => {
  const [tool, root] = [String(args[0] ?? ''), String(args.at(-1))];
  if (tool.endsWith('train/deployment.mjs')) {
    const r = runCommand(process.execPath, [path.join(root, SYSTEM_FOLDER, 'lib/settings.mjs'), '--show'], options);
    return { status: r.status === 0 ? 0 : 1, stdout: `  ${r.status === 0 ? '✅ the settings load' : `❌ the settings load: ${r.stderr.trim().split('\n')[0]}`}\n`, stderr: '' };
  }
  if (tool.endsWith('ci/system-smoke.mjs')) return broken(root) ? SMOKE.bad : SMOKE.ok;
  if (tool.endsWith('train/update-health.mjs')) return { status: 0, stdout: `${JSON.stringify({ verdict: 'health_passed', line: 'health: passed', paused: null })}\n`, stderr: '' };
  return runCommand(cmd, args, options);
};

/** One run of this release's updater on the deployment, which leaves every installed release whole. @param {Deployment} p @param {ReturnType<typeof forge>} g @param {{ broken?: (root: string) => boolean } & Record<string, any>} [o] */
export async function go(p, g, { broken = () => false, ...o } = {}) {
  /** @type {string[]} */
  const out = [];
  process.env.HOME = p.home;
  const laid = (/** @type {string} */ root) => {
    const pin = readPin(root);
    return pin ? laidCheck(root, pin).state : check(root).state;
  };
  /** @type {string[]} */
  const smoked = [];
  const code = await update({ root: p.repo, gh: g.gh, run: tools((root) => (smoked.push(laid(root)), broken(root))), env: p.env, home: p.home, deployment: null, from: SYSTEM, sync: () => null, yes: true, queue: () => (g.merge(), { status: 0 }), log: (l) => out.push(l), ...o });
  releasesWhole(p);
  assert.ok(smoked.every((state) => state === 'ok'), `every smoke judges the release its pin names, or a copy as its record has it: ${smoked.join()}`);
  return { code, out, text: out.join('\n') };
}
