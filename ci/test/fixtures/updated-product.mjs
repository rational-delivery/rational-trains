// A product one release behind, with its origin, its forge and a stand-in for each slow or outside tool of the updater (#2673, #2678).
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { SYSTEM_FOLDER, systemRoot } from '../../../lib/system-root.mjs';
import { catalog, CLAUDE_SETTINGS } from '../../../lib/plugin-settings.mjs';
import { runCommand, trialFolder } from '../../../train/update-trial.mjs';
import { update } from '../../../train/update.mjs';
import { OWN_PR } from './gh-answers.mjs';
import { copySystem } from './product.mjs';
import { endTmux } from './session-tmux.mjs';

const BLANK = fileURLToPath(new URL('blank-product', import.meta.url));
const SOURCE = 'example-owner/example-system';
export const PRODUCT = 'example-owner/example-product';
const PRODUCT_URL = `https://github.com/${PRODUCT}.git`;
export const CONF = 'rational-trains.product.conf';
export const DECIDED = 'RT_AUTOPILOT_DECIDED=full 2026-12-01';
export const BRANCH = 'rational-trains/v0.3.0';
export const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'updated-product-'));
after(() => (endTmux(dir), fs.rmSync(dir, { recursive: true, force: true })));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });

const BIN = path.join(dir, 'bin');
fs.mkdirSync(BIN);
for (const tool of ['systemctl', 'launchctl', 'crontab']) fs.writeFileSync(path.join(BIN, tool), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
process.env.PATH = `${BIN}${path.delimiter}${process.env.PATH}`;

export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
git(SYSTEM, 'init', '-q', '-b', 'main');
for (const v of ['0.1.0', '0.3.0']) {
  fs.writeFileSync(path.join(SYSTEM, 'VERSION'), `${v}\n`);
  fs.writeFileSync(path.join(SYSTEM, 'CHANGELOG.md'), `# Changelog\n\n## ${v} — 2026-11-03\n\n- **Release ${v}** (#1).\n`);
  git(SYSTEM, 'add', '-A');
  git(SYSTEM, 'commit', '-qm', v);
  git(SYSTEM, 'tag', '-a', `v${v}`, '-m', v);
}

const ORIGIN = path.join(dir, 'origin.git');
const seed = path.join(dir, 'seed');
fs.cpSync(BLANK, seed, { recursive: true });
git(seed, 'init', '-q', '-b', 'main');
const laid = spawnSync(process.execPath, [path.join(systemRoot(), 'ci/copy-refresh.mjs'), '--root', seed, '--to', 'v0.1.0', '--source', SOURCE, '--from', SYSTEM], { encoding: 'utf8' });
assert.equal(laid.status, 0, laid.stderr);
git(seed, 'add', '-A');
git(seed, 'commit', '-qm', 'the copy at 0.1.0');
git(dir, 'init', '-q', '--bare', '-b', 'main', ORIGIN);
git(seed, 'push', '-q', ORIGIN, 'main');

export const QUEUED = 'RT_COPY_UPDATE_RELEASE=none';
const PLUGIN = catalog();
const REGISTERED = { extraKnownMarketplaces: { [PLUGIN.marketplace]: { source: { source: 'github', repo: SOURCE, ref: 'v0.1.0' } } }, enabledPlugins: { [PLUGIN.key]: true } };
let cases = 0;
/** A deployment of the product on 0.1.0, `conf` in its product file on main and the plugin registered. @param {string[]} conf */
export const product = (conf) => {
  const base = path.join(dir, `case-${++cases}`);
  const [origin, repo, home, wt] = ['origin.git', 'product', 'home', 'dispatcher'].map((n) => path.join(base, n));
  git(dir, 'clone', '-q', '--bare', ORIGIN, origin);
  git(dir, 'clone', '-q', origin, repo);
  git(repo, 'remote', 'set-url', 'origin', PRODUCT_URL);
  git(repo, 'config', `url.${origin}.insteadOf`, PRODUCT_URL);
  fs.appendFileSync(path.join(repo, CONF), `${['RT_TEST_ONE=none', ...conf].join('\n')}\n`);
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(repo, CLAUDE_SETTINGS), `${JSON.stringify(REGISTERED, null, 2)}\n`);
  git(repo, 'add', CONF, CLAUDE_SETTINGS);
  git(repo, 'commit', '-qm', 'the product file says more');
  git(repo, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(repo, 'rational-trains.env'), '# this machine runs this deployment\n');
  fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'rational-trains.env\n');
  fs.mkdirSync(home);
  git(repo, 'worktree', 'add', '-q', '--detach', wt, 'origin/main');
  const env = { ...process.env, HOME: home, DISPATCH_CHECKOUT: repo, DISPATCH_WORKTREE: wt, DISPATCH_CRONTAB: path.join(BIN, 'crontab') };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT']) delete env[k];
  return { base, origin, repo, home, wt, env, trial: path.join(base, trialFolder(repo)) };
};

/** A commit of someone else's on `branch` of the origin, from another clone. @param {ReturnType<typeof product>} p @param {string} branch @param {string} text */
export const elsewhere = (p, branch, text) => {
  const tmp = fs.mkdtempSync(path.join(p.base, 'elsewhere-'));
  git(dir, 'clone', '-q', '-b', branch, p.origin, tmp);
  fs.appendFileSync(path.join(tmp, CONF), `${text}\n`);
  git(tmp, 'commit', '-qam', 'a line in the product file');
  git(tmp, 'push', '-q', 'origin', branch);
};

/** The forge: one pull request of the product, and every `gh pr` call made of it. @param {ReturnType<typeof product>} p */
export const forge = (p) => {
  const g = { calls: [], opened: 0, state: 'NONE', mergedAt: null, down: false };
  g.merge = () => {
    const tmp = fs.mkdtempSync(path.join(p.base, 'merge-'));
    git(dir, 'clone', '-q', p.origin, tmp);
    git(tmp, 'merge', '-q', '--no-ff', '-m', 'Merge', `origin/${BRANCH}`);
    git(tmp, 'push', '-q', 'origin', 'main');
    g.state = 'MERGED';
  };
  g.gh = (args) => {
    const url = args.find((a) => a.startsWith('repos/'));
    if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) return 'refs/tags/v0.1.0\nrefs/tags/v0.3.0';
    if (url) return git(SYSTEM, 'show', `${/ref=(v[\d.]+)$/.exec(url)?.[1]}:CHANGELOG.md`);
    g.calls.push(args[1]);
    if (g.down) throw new Error('HTTP 502');
    if (args[1] === 'view' && g.state === 'NONE') throw new Error(`no pull requests found for branch "${args[2]}"`);
    if (args[1] === 'create') return ((g.opened += 1), (g.state = 'OPEN'), `https://github.com/${PRODUCT}/pull/7\n`);
    if (args[1] === 'merge') return ((g.mergedAt = args[args.indexOf('--match-head-commit') + 1]), g.merge(), '');
    if (args.includes('number,state,url,headRefOid') || args.includes(OWN_PR)) return JSON.stringify({ number: 7, state: g.state, url: `https://github.com/${PRODUCT}/pull/7`, headRefOid: git(p.origin, 'rev-parse', `refs/heads/${BRANCH}`) });
    if (args.includes('state')) return `${g.state}\n`;
    throw new Error(`gh: unexpected ${args.join(' ')}`);
  };
  return g;
};

const SMOKE_OK = { status: 0, stdout: 'system smoke: ok, 7 checks\n', stderr: '' };
export const HEALTH = { passed: { verdict: 'health_passed', line: 'health: passed after v0.3.0', paused: null }, failed: { verdict: 'health_failed', line: 'health: FAILED at the smoke after v0.3.0', paused: 'held' } };
/** The slow or outside tools stood in. @param {{ candidate?: object, health?: object, lowers?: string[], over?: (cmd: string, args: string[]) => any }} [o] `lowers`: the baselines its release step writes */
export const tools = ({ candidate = SMOKE_OK, health = HEALTH.passed, lowers = [], over = () => null } = {}) => (cmd, args, options) => {
  const tool = String(args[0]);
  if (tool.endsWith('train/deployment.mjs')) return { status: 0, stdout: '  ✅ gh logged in\n', stderr: '' };
  if (tool.endsWith('ci/system-smoke.mjs')) return String(args.at(-1)).endsWith(`${path.sep}candidate`) ? candidate : SMOKE_OK;
  if (tool.endsWith('train/update-health.mjs')) return { status: 0, stdout: `${JSON.stringify(health)}\n`, stderr: '' };
  if (tool.endsWith('train/update-release.mjs') && args.includes('--lower')) {
    for (const file of lowers) fs.writeFileSync(path.join(options.cwd, file), '{}\n');
    return { status: 0, stdout: `${JSON.stringify({ files: lowers, lines: ['the baselines'] })}\n`, stderr: '' };
  }
  return over(cmd, args) ?? runCommand(cmd, args, options);
};

/** One run with nobody at the terminal, its last line the outcome. @param {ReturnType<typeof product>} p @param {ReturnType<typeof forge>} g @param {Record<string, any>} [over] */
export const go = async (p, g, over = {}) => {
  const out = [];
  const ran = { queued: 0, tested: 0 };
  const { queue = () => (g.merge(), { status: 0 }), tests = () => ({ status: 0 }), ...rest } = over;
  const code = await update({
    root: p.repo, gh: g.gh, run: tools(), env: p.env, home: p.home, deployment: null, from: SYSTEM, unattended: true, json: true, sync: () => null, log: (l) => out.push(l),
    ask: () => assert.fail('--unattended asked a question'),
    queue: (o) => ((ran.queued += 1), queue(o)),
    tests: (o) => ((ran.tested += 1), tests(o)),
    ...rest,
  });
  const outcome = JSON.parse(out.at(-1));
  assert.deepEqual(Object.keys(outcome), ['state', 'stage', 'pr', 'why', 'command'], out.join('\n'));
  return { code, outcome, ran, text: out.join('\n'), stages: out.flatMap((l) => /^stage: (.+)$/.exec(l)?.[1] ?? []) };
};
export const copyOn = (p, ref) => git(p.origin, 'show', `${ref}:${SYSTEM_FOLDER}/VERSION`);
