import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { reap, worktreesOf } from '../../../train/worktree-reaper.mjs';
import { runner } from '../../../lib/command-result.mjs';
import { OLD_WORKTREE_PREFIX } from '../../../lib/product.mjs';
import { OLD_MACHINE_NAMES } from '../../../lib/settings.mjs';
import { systemRoot } from '../../../lib/system-root.mjs';

export const REAPER = path.join(systemRoot(), 'train/worktree-reaper.mjs');
const HOUR = 3_600_000;
/** The free space every world reads unless a test stands another in: 31 GB. */
const FREE = 31e9;
export const NOW = Date.now();
export const ago = (/** @type {number} */ hours) => new Date(NOW - hours * HOUR).toISOString();

/** A primary checkout with its own bare origin, a dispatcher's worktree, a Claude account folder; nothing outside `top`. */
export function world() {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-325-')));
  const solution = path.join(top, 'solution');
  const primary = path.join(solution, 'primary');
  const origin = path.join(top, 'origin.git');
  const claude = path.join(top, 'claude');
  fs.mkdirSync(primary, { recursive: true });
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const touch = (/** @type {string} */ file, /** @type {number} */ hours) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}\n');
    const t = (NOW - hours * HOUR) / 1000;
    fs.utimesSync(file, t, t);
  };
  git(top, 'init', '-q', '--bare', '-b', 'main', origin);
  git(primary, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(primary, '.gitignore'), 'node_modules/\n.claude/\n');
  fs.writeFileSync(path.join(primary, 'a.txt'), 'a\n');
  git(primary, 'add', '-A');
  git(primary, 'commit', '-qm', 'base');
  git(primary, 'remote', 'add', 'origin', origin);
  git(primary, 'push', '-q', 'origin', 'main', 'main:train/1.0');
  const dispatcher = path.join(solution, OLD_MACHINE_NAMES.dispatcher);
  git(primary, 'worktree', 'add', '-q', '--detach', dispatcher, 'main');
  const w = {
    top, solution, primary, origin, claude, dispatcher, git,
    /** @type {Record<string, any>} */
    prs: {},
    /** @param {string} id @param {{ agent?: number, session?: number | null, transcript?: boolean, at?: string }} [o] */
    sandbox(id, { agent = 30, session = 30, transcript = true, at = 'main' } = {}) {
      const dir = path.join(primary, '.claude', 'worktrees', `agent-${id}`);
      git(primary, 'worktree', 'add', '-q', '-b', `worktree-agent-${id}`, dir, at);
      const s = path.join(claude, 'projects', '-x-primary', `s-${id}`);
      if (transcript) touch(path.join(s, 'subagents', `agent-${id}.jsonl`), agent);
      if (transcript && session != null) touch(`${s}.jsonl`, session);
      return dir;
    },
    /** A car worktree with one commit, merged into main and pushed unless `merge` is false. @param {number} n @param {{ merge?: boolean, closed?: number | null }} [o] */
    car(n, { merge = true, closed = 48 } = {}) {
      const dir = path.join(solution, `${OLD_WORKTREE_PREFIX}${n}`);
      const branch = `feat/${n}-x`;
      git(primary, 'worktree', 'add', '-q', '-b', branch, dir, 'main');
      fs.writeFileSync(path.join(dir, `car-${n}.txt`), `${n}\n`);
      git(dir, 'add', '-A');
      git(dir, 'commit', '-qm', `car ${n}`);
      if (merge) {
        git(primary, 'merge', '-q', '--no-ff', '-m', `merge ${n}`, branch);
        git(primary, 'push', '-q', 'origin', 'main');
      }
      if (closed != null) w.prs[branch] = [{ number: n, state: 'MERGED', closedAt: ago(closed), headRefOid: git(dir, 'rev-parse', 'HEAD') }];
      return dir;
    },
    /** @param {Partial<import('../../../train/worktree-reaper.mjs').Reader>} [over] */
    reader: (over = {}) => ({
      git: (/** @type {string[]} */ args, opts = {}) => runner('git', args, { timeout: 60_000, ...opts }),
      gh: (/** @type {string[]} */ args) => {
        const said = w.prs[args[args.indexOf('--head') + 1]];
        if (said === 'fails') throw new Error('HTTP 502: Bad Gateway');
        return JSON.stringify((said ?? []).map((/** @type {object} */ p) => ({ closedAt: null, headRefOid: '', ...p })));
      },
      cwds: () => [{ pid: process.pid, cwd: os.tmpdir() }],
      alive: () => true,
      accounts: () => [claude],
      repo: () => 'example-owner/example-repo',
      clock: () => NOW,
      free: () => FREE,
      ...over,
    }),
    /** @param {{ apply?: boolean, hours?: number, reader?: object, budgetMs?: number, onFloor?: boolean, floor?: number, off?: boolean, places?: { name: string, paths: string[] }[] }} [o] */
    reap: ({ apply = false, hours = 24, reader = {}, budgetMs, ...more } = {}) => reap({ checkout: primary, apply, hours, kept: new Map([[dispatcher, "the dispatcher's worktree"]]), prefix: OLD_WORKTREE_PREFIX, reader: w.reader(reader), ...(budgetMs == null ? {} : { budgetMs }), ...more }),
    branches: () => git(primary, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').sort(),
    listed: () => worktreesOf(git(primary, 'worktree', 'list', '--porcelain', '-z')).map((x) => x.path),
    done: () => fs.rmSync(top, { recursive: true, force: true }),
  };
  return w;
}

/** A summary with its worktrees' bytes as N: the file system's blocks decide them. @param {string} summary */
export const sized = (summary) => summary.replace(/; worktrees \d+(?:\.\d)? [kMG]B/, '; worktrees N');

export const lineOf = (/** @type {{ lines: string[] }} */ run, /** @type {string} */ dir) => run.lines.find((l) => l.split(': ')[0].endsWith(` ${dir}`)) ?? `no line for ${dir}`;

/** The CLI's environment for a world: its HOME, its account, the setting and its dispatcher. @param {ReturnType<typeof world>} w @param {Record<string, string>} more */
export const cliEnv = (w, more) => ({ ...process.env, HOME: w.top, RT_CLAUDE_ACCOUNTS: `main=${w.claude}`, DISPATCH_WORKTREE: w.dispatcher, ...more });
