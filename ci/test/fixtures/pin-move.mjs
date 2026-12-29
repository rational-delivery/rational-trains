// @ts-check
// A product on a committed copy whose machine is ready to move it to a pin: its release installed with the launcher, the schedule a
// file, a tick's own record, and a GitHub of folders for the commands that a person types (#2829).
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { check } from '../../copy-integrity.mjs';
import { activationFile } from '../../../lib/files.mjs';
import { SCHEDULE } from '../../../lib/schedule.mjs';
import { MACHINE_NAMES } from '../../../lib/settings.mjs';
import { PUBLIC_SOURCE, releasesDir, SYSTEM_FOLDER } from '../../../lib/system-root.mjs';
import { buildArtifact } from '../../../train/release-artifact.mjs';
import { scheduleLine } from '../../../train/watch/schedule-line.mjs';
import { putAll } from './laid-release.mjs';
import { committed, deployment, dir, forge, git, go, installed, pulled, R3, read, unmoved } from './pinned-updates.mjs';
import { stubbedPath } from './stubs.mjs';

/** @typedef {ReturnType<typeof mover>} Mover */

export const PIN = 'rt upgrade --pin --deployment first';
export const UNPIN = 'rt upgrade --unpin --deployment first';
/** Lines a person wrote, a Windows line end and a byte that is no UTF-8 among them, the last with no line end. */
export const IGNORED = Buffer.from('dist/\r\n\n# caf\xe9\nnode_modules/', 'latin1');
export const AGENTS = '# Mine\n\nA rule.\n';
const [SYSTEM, PUBLISHED] = ['system', 'published'].map((n) => path.join(dir, n));
const REPO = 'example-owner/example-product';
const FAKES = fileURLToPath(new URL('seamless/fakes.mjs', import.meta.url));
/** What a command is started with where a test's input is what a person types at a terminal. */
export const TERMINAL = Object.freeze({ NODE_OPTIONS: `--import=${new URL('terminal.mjs', import.meta.url).href}` });
const NODES = `${path.dirname(process.execPath)}:/usr/bin:/bin`;

/** The setting under which a pull request is a person's to merge. */
export const SOFT = 'RT_AUTOPILOT=soft\n';
/** @param {{ conf?: string }} [o] conf: the product file's lines beside the fixture's own */
export function mover({ conf = '' } = {}) {
  const p = deployment({ version: R3, pin: false });
  const wt = path.join(p.base, MACHINE_NAMES.dispatcher);
  git(p.repo, 'worktree', 'move', p.wt, wt);
  Object.assign(p.env, { DISPATCH_WORKTREE: wt });
  p.wt = wt;
  committed(p, (at) => {
    fs.writeFileSync(path.join(at, '.gitignore'), IGNORED);
    putAll(at, { 'AGENTS.md': AGENTS });
    fs.appendFileSync(path.join(at, 'rational-trains.product.conf'), conf);
  });
  pulled(p);
  git(p.wt, 'checkout', '-q', '--detach', 'origin/main');
  fs.appendFileSync(p.envFile, 'RT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-product\nRT_GCP_PROJECT=none\nRT_RELEASE_FETCH=off\n');
  installed(p.home, R3);
  const [hub, schedule] = ['hub', 'schedule'].map((n) => path.join(p.base, n));
  const [bin, log] = ['.local/bin', '.claude/logs/dispatcher.cron.log'].map((n) => path.join(p.home, n));
  fs.writeFileSync(schedule, `${scheduleLine({ schedule: SCHEDULE, env: `PATH=${NODES}`, script: path.join(p.wt, SYSTEM_FOLDER, 'train/dispatch.sh'), log, deployment: null })}\n`);
  for (const [name, to] of [[`${REPO}.git`, p.origin], [`${PUBLIC_SOURCE}.git`, path.join(SYSTEM, '.git')], [`${PUBLIC_SOURCE}.releases`, PUBLISHED]]) {
    fs.mkdirSync(path.dirname(path.join(hub, name)), { recursive: true });
    fs.symlinkSync(to, path.join(hub, name));
  }
  /** @type {Record<string, string>} */
  const tools = {
    crontab: `if [ "$1" = - ]; then exec cat >'${schedule}'; fi\nexec cat '${schedule}'`,
    gh: `[ "$1 $2" != 'project view' ] || { echo PVT_1; exit; }\n[ "$1 $2" != 'auth status' ] || { echo "  - Token scopes: 'project', 'repo'"; exit; }\nexec '${process.execPath}' '${FAKES}' gh "$@"`,
    claude: `[ "$1" != --version ] || { echo '2.1.333 (Claude Code)'; exit; }\nexec '${process.execPath}' '${FAKES}' claude "$@"`,
    tmux: 'echo "no server running" >&2; exit 1',
    curl: `case "$*" in */releases/latest) printf 'https://github.com/${PUBLIC_SOURCE}/releases/tag/%s' "$(ls '${PUBLISHED}' | tail -1)"; exit ;; esac\nexec '${path.join(dir, 'bin/curl')}' "$@"`,
  };
  putAll(bin, { rt: String(read(path.join(releasesDir(p.home), R3, SYSTEM_FOLDER, 'bin/rt'))), ...Object.fromEntries(Object.entries(tools).map(([tool, text]) => [tool, `#!/bin/sh\n${text}\n`])) });
  for (const tool of fs.readdirSync(bin)) fs.chmodSync(path.join(bin, tool), 0o755);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  Object.assign(p.env, { RT_PLATFORM_STANDIN: 'linux', DISPATCH_CRONTAB: path.join(bin, 'crontab'), SEAMLESS_HUB: hub, PATH: [bin, p.env.PATH].join(path.delimiter) });
  putAll('/', { [activationFile(p.home, null)]: `${JSON.stringify({ version: R3, sha: git(p.origin, 'rev-parse', 'main'), at: '2026-12-28T00:00:00.000Z', caller: 'tick' })}\n` });
  return { ...p, hub, schedule, log, launcher: path.join(bin, 'rt') };
}

/** One run of this release's updater on the move, as `rt upgrade --pin` starts it. @param {Mover} p @param {ReturnType<typeof forge>} g @param {Record<string, any>} [o] */
export const pin = (p, g, o = {}) => go(p, g, { move: 'pin', yes: undefined, unattended: true, json: true, ...o });

/** `rt` as a person types it on that machine, by its launcher; `answers`: what they say at the terminal, none being no terminal. @param {Mover} p @param {string} command @param {{ answers?: string, env?: NodeJS.ProcessEnv }} [o] */
export function typed(p, command, { answers, env = {} } = {}) {
  return spawnSync(p.launcher, command.split(' ').slice(1), { cwd: p.home, env: { ...p.env, ...(answers === undefined ? {} : TERMINAL), ...env }, input: answers ?? '', encoding: 'utf8', timeout: 300_000 });
}

/** The schedule's own line as cron starts it, and what it wrote. @param {Mover} p */
export function tick(p) {
  const line = String(read(p.schedule)).split('\n')[0].replace(/^(?:\S+ ){5}/, '');
  const was = read(p.log)?.length ?? 0;
  const { status } = spawnSync('sh', ['-c', line], { cwd: p.home, env: { ...p.env, PATH: stubbedPath('/usr/bin:/bin') }, encoding: 'utf8', timeout: 120_000 });
  return { status, line, said: String(read(p.log)).slice(was) };
}

/** The open pull request `n` merged by a person, on GitHub. @param {Mover} p @param {number} n */
export const merge = (p, n) => execFileSync('gh', ['pr', 'merge', String(n), '--merge', '-R', REPO], { env: p.env });

/** One more release of the system, published. @param {string} version */
export function publish(version) {
  putAll(SYSTEM, { VERSION: `${version}\n`, 'CHANGELOG.md': `# Changelog\n\n## ${version} — 2026-12-28\n\n- **Release ${version}** (#2829).\n` });
  git(SYSTEM, 'commit', '-qam', version);
  git(SYSTEM, 'tag', '-a', `v${version}`, '-m', version);
  buildArtifact({ tag: `v${version}`, out: path.join(PUBLISHED, `v${version}`), from: SYSTEM });
}

/** What a refused or failed move leaves byte for byte: main and its branches, both checkouts and the schedule. @param {Mover} p */
export const states = (p) => [unmoved(p), read(p.schedule), check(p.wt), check(p.repo), fs.existsSync(p.trial)];

/** @param {Mover} p @param {string} file */
export const onMain = (p, file) => spawnSync('git', ['-C', p.origin, 'show', `main:${file}`]);
