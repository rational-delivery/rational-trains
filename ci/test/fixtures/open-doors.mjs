// The opening's world (#1984): a factory checkout that tags the system's releases, the public source as a bare repository
// in a hub with its release service (seamless/fakes.mjs, gh over the hub), and a fresh product installed from it.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { PUBLIC_SOURCE } from '../../../lib/system-root.mjs';
import { copySystem } from './product.mjs';

const OWNER = 'example-owner';
export const PRODUCT = `${OWNER}/shop`;
const AUTHOR = `1234567+${OWNER}@users.noreply.github.com`;
/** The fixture factory's own fence list: a made-up name its README carries, which the public README overlays. */
const FENCED = 'ZORBLAX';
const PATTERNS = 'ci/test/fixtures/taboo/patterns.json';
const TOOLS = ['gh', 'claude', 'gcloud', 'systemctl', 'launchctl', 'crontab', 'curl'];
const FAKES = fileURLToPath(new URL('seamless/fakes.mjs', import.meta.url));
const GATES = fileURLToPath(new URL('open-doors-gates.mjs', import.meta.url));
const SETUP = 'const [copy, root] = process.argv.slice(1); const { step } = await import(`${copy}/train/setup/steps/45-plugin.mjs`); const { spawnSync } = await import("node:child_process");'
  + ' const io = { root, dryRun: false, run: (f, a) => spawnSync(f, a, { encoding: "utf8" }) }; console.log(JSON.stringify(step.apply(step.detect(io), { register: "yes" }, io)));';

export async function world() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'open-doors-')));
  const [hub, bin, factory, home] = ['hub', 'bin', 'factory', 'home'].map((n) => path.join(dir, n));
  for (const d of [hub, bin, path.join(home, '.config', 'rt-train'), path.join(home, '.claude', 'plugins')]) fs.mkdirSync(d, { recursive: true });
  for (const tool of TOOLS) fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\nexec '${process.execPath}' '${FAKES}' ${tool} "$@"\n`, { mode: 0o755 });
  const config = (/** @type {string} */ name, more = '') => {
    fs.writeFileSync(path.join(dir, name), `[user]\n\tname = t\n\temail = t@t\n[protocol "file"]\n\tallow = always\n${more}`);
    return path.join(dir, name);
  };
  fs.writeFileSync(path.join(dir, 'notify.env'), 'NTFY_TOPIC=open-doors\nNTFY_SERVER=http://ntfy.invalid\n');
  fs.writeFileSync(path.join(home, '.config', 'rt-train', 'dispatch.env'), "# the machine's own\n");
  const kept = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|ANTHROPIC|RT_|DISPATCH_|GIT_)/.test(k)));
  const base = { ...kept, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GIT_CONFIG_GLOBAL: config('gitconfig', `[url "file://${hub}/"]\n\tinsteadOf = https://github.com/\n`), GIT_CONFIG_NOSYSTEM: '1', SEAMLESS_HUB: hub, DISPATCH_CRONTAB: path.join(bin, 'crontab'), RT_NOTIFY_ENV: path.join(dir, 'notify.env') };
  // A person's git reads the product's origin as GitHub's, which bootstrap checks: git remote get-url expands insteadOf.
  const plain = { ...base, GIT_CONFIG_GLOBAL: config('plain-gitconfig') };
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, env: base, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const node = (/** @type {string} */ cwd, /** @type {string[]} */ args, env = base) => {
    const r = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 300_000 });
    return { code: r.status, text: `${r.stdout}${r.stderr}`, out: r.stdout };
  };

  copySystem(factory, { tests: false });
  fs.mkdirSync(path.join(factory, path.dirname(PATTERNS)), { recursive: true });
  fs.writeFileSync(path.join(factory, PATTERNS), `${JSON.stringify({ patterns: [{ id: 'fixture', regex: `\\b${FENCED}\\b` }] })}\n`);
  fs.appendFileSync(path.join(factory, 'README.md'), `\nThe factory's own words: ${FENCED}.\n`);
  git(factory, 'init', '-q', '-b', 'main');
  const manifest = path.join(factory, '.claude-plugin', 'plugin.json');
  /** @type {string[]} */
  const tagged = [];
  /** The factory's release `version`: VERSION, the plugin's and the changelog's entry, one commit, its annotated tag. @param {string} version */
  const release = (version) => {
    tagged.unshift(version);
    fs.writeFileSync(path.join(factory, 'VERSION'), `${version}\n`);
    fs.writeFileSync(manifest, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), version }, null, 2)}\n`);
    fs.writeFileSync(path.join(factory, 'CHANGELOG.md'), `# Changelog\n\n${tagged.map((v) => `## ${v} — 2026-12-04\n\n- **Release ${v}** (#1984).\n`).join('\n')}`);
    git(factory, 'add', '-A');
    git(factory, 'commit', '-qm', version);
    git(factory, 'tag', '-a', `v${version}`, '-m', version);
  };

  /** A side commit whose AGENTS.md carries the fenced name, tagged `tag`; main and the tree stay as they were. @param {string} tag */
  const fenced = (tag) => {
    git(factory, 'checkout', '-q', '-b', tag);
    fs.appendFileSync(path.join(factory, 'AGENTS.md'), `\n${FENCED}\n`);
    git(factory, 'commit', '-qam', tag);
    git(factory, 'tag', '-a', tag, '-m', tag);
    git(factory, 'checkout', '-q', 'main');
  };

  const target = path.join(hub, `${PUBLIC_SOURCE}.git`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  git(dir, 'init', '-q', '--bare', '-b', 'main', target);
  const publisher = await import(pathToFileURL(path.join(factory, 'move/publish.mjs')).href);
  const gh = (/** @type {string[]} */ args) => {
    const r = spawnSync(path.join(bin, 'gh'), args, { env: base, encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  /** The factory's own move/publish.mjs, as the factory runs it: the dry run, then, unless `dryOnly`, the publish into the public source. @param {string} tag */
  const publish = (tag, dryOnly = false) => {
    /** @type {string[]} */
    const said = [];
    /** @type {string[]} */
    const scanned = [];
    const io = { log: (/** @type {string} */ l) => said.push(l), error: (/** @type {string} */ l) => said.push(l), gh, gitleaks: (/** @type {{ dir: string }} */ o) => (scanned.push(fs.readFileSync(path.join(o.dir, 'README.md'), 'utf8')), []) };
    const dry = publisher.main(['--dry-run', '--tag', tag, '--repo', factory], io);
    const code = dryOnly ? null : publisher.main(['--tag', tag, '--author', AUTHOR, '--target', target, '--repo', factory], io);
    return { dry, code, text: said.join('\n'), scanned };
  };

  const root = path.join(dir, 'shop');
  const wt = path.join(dir, 'dispatcher');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ name: 'shop', private: true }, null, 2)}\n`);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'the shop');
  git(root, 'remote', 'add', 'origin', `https://github.com/${PRODUCT}.git`);
  git(dir, 'init', '-q', '--bare', '-b', 'main', path.join(hub, `${PRODUCT}.git`));
  git(root, 'push', '-q', 'origin', 'main');
  const machine = { ...base, DISPATCH_CHECKOUT: root, DISPATCH_WORKTREE: wt };

  /** The plugin's folder, as its marketplace serves it: the public source's tag. @param {string} version */
  const plugin = (version) => {
    const at = path.join(dir, `plugin-v${version}`);
    git(dir, 'clone', '-q', '-c', 'advice.detachedHead=false', '--branch', `v${version}`, `https://github.com/${PUBLIC_SOURCE}.git`, at);
    return at;
  };
  /** rt-setup's step 0, the plugin's bootstrap, with no --source: a new installation reads the public source alone. @param {string} version */
  const bootstrap = (version) => {
    const at = plugin(version);
    return { ...node(root, [path.join(at, 'train/setup/bootstrap.mjs'), '--root', root], plain), origin: execFileSync('git', ['-C', at, 'remote', 'get-url', 'origin'], { env: plain, encoding: 'utf8' }).trim() };
  };

  /** What the wizard leaves: the install merged, the product's own lines, the plugin registered, this machine's names and its dispatcher. */
  const setup = (/** @type {string} */ branch) => {
    git(root, 'checkout', '-q', 'main');
    git(root, 'merge', '-q', '--ff-only', branch);
    fs.appendFileSync(path.join(root, 'rational-trains.product.conf'), `RT_VERSION_FILE=none\nRT_OWNERS=${OWNER}\nRT_AUTOPILOT_DECIDED=full 2026-12-01\nRT_TEST_ONE=none\n`);
    const registered = node(root, ['--input-type=module', '-e', SETUP, path.join(root, 'rational-trains'), root]);
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'the setup');
    git(root, 'push', '-q', 'origin', 'main');
    fs.writeFileSync(path.join(root, 'rational-trains.env'), `# this machine runs this deployment\nRT_GCP_PROJECT=none\nRT_PRIMARY_FOLLOWS_MAIN=yes\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=shop\n`);
    git(root, 'worktree', 'add', '-q', '--detach', wt, 'origin/main');
    const line = `const m = await import('${path.join(root, 'rational-trains/train/dispatch-cron.mjs')}'); console.log(m.cronLine((await import('${path.join(root, 'rational-trains/train/dispatch.mjs')}')).config(process.env)));`;
    fs.writeFileSync(path.join(home, 'crontab'), node(root, ['--input-type=module', '-e', line], machine).out);
    const applied = JSON.parse(registered.out);
    for (const next of applied.next) execFileSync(next.argv[0], next.argv.slice(1), { cwd: root, env: base });
    return applied;
  };

  /** The remedy a refused update names, run as printed up to /rt-setup: the clone, the uninstall and the bootstrap. @param {string} line */
  const follow = (line) =>
    line
      .replace(/^.*?reinstall, keeping the journal: /, '')
      .split(', then ')
      .filter((c) => !c.startsWith('/rt-setup'))
      .map((c) => {
        const [cmd, ...args] = c.split(' ');
        if (cmd === 'git') return { code: spawnSync('git', args, { cwd: dir, env: base }).status, text: c };
        return node(root, args, args[0].endsWith('uninstall.mjs') ? machine : plain);
      });

  return {
    dir,
    hub,
    home,
    root,
    wt,
    target,
    factory,
    release,
    fenced,
    publish,
    follow,
    bootstrap,
    setup,
    git,
    /** The installed copy's train/update.mjs, as the person runs it from the product. @param {string[]} args */
    update: (args) => node(root, [path.join(root, 'rational-trains/train/update.mjs'), ...args], machine),
    /** The gates a train meets, from the installed copy's own modules. */
    gates: () => JSON.parse(node(root, [GATES, path.join(root, 'rational-trains')], { ...base, RT_PRODUCT_ROOT: root }).out),
    calls: () => fs.readFileSync(path.join(hub, 'calls.log'), 'utf8'),
  };
}
