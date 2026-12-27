import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { systemRoot } from '../../../../lib/system-root.mjs';
import { buildArtifact } from '../../../../train/release-artifact.mjs';
import { catalog, CLAUDE_SETTINGS } from '../../../../train/setup/plugin-settings.mjs';
import { copySystem } from '../product.mjs';

const OWNER = 'example-owner';
export const SOURCE = `${OWNER}/example-system`;
export const [N, N1] = ['0.9.0', '0.9.1'];
const GONE = 'POSTHOG_HOST';
/** @param {string} name */
export const migrated = (name) => `# this machine runs this deployment\nRT_GCP_PROJECT=none\nRT_PRIMARY_FOLLOWS_MAIN=yes\nRT_REPO_OWNER=${OWNER}\nRT_REPO_NAME=${name}\n`;
/** #1052: launchd is per uid, not per HOME, so on macOS a real launchctl would swap the developer's own watchdog for this one. */
const TOOLS = ['gh', 'claude', 'gcloud', 'systemctl', 'launchctl', 'crontab', 'curl'];
const FAKES = fileURLToPath(new URL('fakes.mjs', import.meta.url));
const BLANK = fileURLToPath(new URL('../blank-product', import.meta.url));
const edit = (/** @type {string} */ file, /** @type {(t: string) => string} */ change) => fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')));

/** #2073: N's project setting that N+1 renames, and the one N+1 adds and its migration writes; neither is the system's. */
export const STAND_IN = Object.freeze({ old: 'RT_STAND_IN_OLD', renamed: 'RT_STAND_IN_NEW', added: 'RT_STAND_IN_ADDED', value: 'kept' });
const REGISTERED = "{ key: 'repoCodes',";
/** @param {string} key @param {string} variable @param {string} [was] */
const standIn = (key, variable, was) => `{ key: '${key}', variable: '${variable}',${was ? ` was: '${was}',` : ''} levels: PROJECT, valid: /^\\S+$/, invalid: 'is not one word', what: 'a stand-in (#2073)', readers: [...PRODUCT] }, `;
/** #2599: the owner's choice of the mode, already made, so an update leaves nothing. */
const DECIDED = 'RT_AUTOPILOT_DECIDED=full 2026-12-01\nRT_TEST_ONE=none\n';
const next = (/** @type {string} */ v) => v.replace(/\d+$/, (d) => String(Number(d) + 1));

/**
 * #929: N+1 retires GONE through RETIRED, as a release does; #2073: with stand-ins, N+1 also renames STAND_IN.old and adds
 * STAND_IN.added. @param {string} at @param {(cwd: string, ...args: string[]) => string} git @param {{ versions: string[], standIns: boolean, each?: (at: string, version: string) => void }} o
 */
function system(at, git, { versions, standIns, each }) {
  copySystem(at, { tests: false });
  fs.copyFileSync(path.join(BLANK, 'rational-trains.product.conf'), path.join(at, 'rational-trains.product.conf'));
  fs.appendFileSync(path.join(at, 'rational-trains.product.conf'), DECIDED);
  git(at, 'init', '-q', '-b', 'main');
  const [n, n1, ...later] = versions;
  const stood = { renamed: standIns ? [[STAND_IN.old, STAND_IN.renamed]] : [], ...(standIns ? { kept: [[STAND_IN.added, STAND_IN.value]] } : {}) };
  const migration = [{ version: n1, settings: { removed: [GONE], ...stood }, machine: [] }];
  for (const [version, entries] of /** @type {const} */ ([[n, []], [n1, migration], ...later.map((v) => [v, migration])])) {
    const retired = JSON.stringify([{ variable: GONE, removedIn: n1, until: next(n1), what: 'the PostHog host' }]);
    const own = entries.length ? standIn('standInOld', STAND_IN.renamed, STAND_IN.old) + standIn('standInAdded', STAND_IN.added) : standIn('standInOld', STAND_IN.old);
    if (standIns) edit(path.join(at, 'lib/settings.mjs'), (t) => t.replace(/\{ key: 'standInOld'.*?\{ key: 'repoCodes',|\{ key: 'repoCodes',/, `${own}${REGISTERED}`));
    if (entries.length) edit(path.join(at, 'lib/settings.mjs'), (t) => t.replace('export const RETIRED = Object.freeze([]);', `export const RETIRED = Object.freeze(${retired});`).split('\n').filter((l) => !l.includes(`variable: '${GONE}'`)).join('\n'));
    edit(path.join(at, 'lib/update-migrations.mjs'), (t) => t.replace(/^export const MIGRATIONS = .*$/m, `export const MIGRATIONS = Object.freeze(${JSON.stringify(entries)});`));
    fs.writeFileSync(path.join(at, 'VERSION'), `${version}\n`);
    fs.writeFileSync(path.join(at, 'CHANGELOG.md'), `# Changelog\n\n## ${version} — 2026-11-12\n\n- **Release ${version}** (#960).\n`);
    each?.(at, version);
    git(at, 'add', '-A');
    git(at, 'commit', '-qm', version);
    git(at, 'tag', '-a', `v${version}`, '-m', version);
  }
}

/** @param {{ versions?: string[], standIns?: boolean, each?: (at: string, version: string) => void }} [o] versions: N's, N+1's and any later ones; standIns: #2073's; each: a version's tree just before its commit */
export function world({ versions = [N, N1], standIns = false, each } = {}) {
  const [n, n1] = versions;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'seamless-')));
  const [hub, bin] = ['hub', 'bin'].map((n) => path.join(dir, n));
  for (const d of [hub, bin]) fs.mkdirSync(d);
  for (const tool of TOOLS) fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\nexec '${process.execPath}' '${FAKES}' ${tool} "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'gitconfig'), `[user]\n\tname = t\n\temail = t@t\n[protocol "file"]\n\tallow = always\n[url "file://${hub}/"]\n\tinsteadOf = https://github.com/\n`);
  fs.writeFileSync(path.join(dir, 'notify.env'), 'NTFY_TOPIC=seamless-smoke\nNTFY_SERVER=http://ntfy.invalid\n');
  const kept = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|ANTHROPIC|RT_|DISPATCH_|GIT_)/.test(k)));
  const base = { ...kept, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GIT_CONFIG_GLOBAL: path.join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', SEAMLESS_HUB: hub, DISPATCH_CRONTAB: path.join(bin, 'crontab'), RT_NOTIFY_ENV: path.join(dir, 'notify.env') };
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, env: base, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const sys = path.join(dir, 'system');
  system(sys, git, { versions, standIns, each });
  git(dir, 'clone', '-q', '--bare', sys, path.join(hub, `${SOURCE}.git`));
  for (const v of versions) buildArtifact({ tag: `v${v}`, out: path.join(hub, `${SOURCE}.releases`, `v${v}`), from: sys });
  const cat = catalog();
  const pin = { [cat.marketplace]: { source: { source: 'github', repo: SOURCE, ref: `v${n}` } } };

  /** @param {string} name @param {string} repo @param {string} text @param {string} at @param {string} folder */
  const deployed = (name, repo, text, at, folder) => {
    const [checkout, home, wt] = ['checkout', 'home', 'dispatcher'].map((n) => path.join(dir, name, n));
    const env = { ...base, HOME: home, DISPATCH_CHECKOUT: checkout, DISPATCH_WORKTREE: wt };
    git(dir, 'clone', '-q', `https://github.com/${repo}.git`, checkout);
    fs.writeFileSync(path.join(checkout, 'rational-trains.env'), text);
    fs.appendFileSync(path.join(checkout, '.git', 'info', 'exclude'), 'rational-trains.env\n');
    fs.mkdirSync(path.join(home, '.config', 'rt-train'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'rt-train', 'dispatch.env'), "# the machine's own\n");
    git(checkout, 'worktree', 'add', '-q', '--detach', wt, at);
    const line = `const m = await import('${path.join(checkout, folder, 'train/dispatch-cron.mjs')}'); console.log(m.cronLine((await import('${path.join(checkout, folder, 'train/dispatch.mjs')}')).config(process.env)));`;
    fs.writeFileSync(path.join(home, 'crontab'), execFileSync(process.execPath, ['--input-type=module', '-e', line], { env, encoding: 'utf8' }));
    return { checkout, home, wt, env, git, envFile: path.join(checkout, 'rational-trains.env') };
  };

  /**
   * @param {string} name @param {{ named?: boolean, synced?: boolean }} [o] named: RT_DEPLOYMENT in its rational-trains.env alone;
   *   synced: the skills as setup lays them (#2073)
   */
  const product = (name, { named = false, synced = false } = {}) => {
    const seed = path.join(dir, name, 'seed');
    fs.cpSync(BLANK, seed, { recursive: true });
    fs.appendFileSync(path.join(seed, 'rational-trains.product.conf'), `${DECIDED}${standIns ? `${STAND_IN.old}=${STAND_IN.value}\n` : ''}`);
    git(seed, 'init', '-q', '-b', 'main');
    execFileSync(process.execPath, [path.join(systemRoot(), 'ci/copy-refresh.mjs'), '--root', seed, '--to', `v${n}`, '--source', SOURCE], { env: base, stdio: 'pipe' });
    fs.mkdirSync(path.join(seed, '.claude'));
    fs.writeFileSync(path.join(seed, CLAUDE_SETTINGS), `${JSON.stringify({ extraKnownMarketplaces: pin, enabledPlugins: { [cat.key]: true } }, null, 2)}\n`);
    if (synced) execFileSync(process.execPath, [path.join(seed, 'rational-trains', 'lib/skills.mjs'), '--sync', seed], { cwd: seed, env: { ...base, RT_PRODUCT_ROOT: seed }, stdio: 'pipe' });
    git(seed, 'add', '-A');
    git(seed, 'commit', '-qm', `the copy at ${n}, the plugin pinned`);
    git(dir, 'init', '-q', '--bare', '-b', 'main', path.join(hub, OWNER, `${name}.git`));
    git(seed, 'push', '-q', `https://github.com/${OWNER}/${name}.git`, 'main');
    const text = `${migrated(name)}${GONE}=https://eu.posthog.com   # retired by ${n1}\n`;
    const p = deployed(name, `${OWNER}/${name}`, named ? text.replace('\n', `\nRT_DEPLOYMENT=${name}\n`) : text, 'origin/main', 'rational-trains');
    const plugins = path.join(p.home, '.claude', 'plugins');
    fs.mkdirSync(plugins, { recursive: true });
    fs.writeFileSync(path.join(plugins, 'known_marketplaces.json'), JSON.stringify(pin));
    fs.writeFileSync(path.join(plugins, 'installed.json'), JSON.stringify({ version: n }));
    return p;
  };

  const factory = () => deployed('factory', SOURCE, migrated('example-system'), `v${n}`, '');

  return { dir, hub, product, factory };
}
