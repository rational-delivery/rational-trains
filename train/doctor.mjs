#!/usr/bin/env node
// @ts-check
// node rational-trains/train/doctor.mjs [--json] [--before-setup] [--root DIR] [--fresh]: one read-only line per check (ok, warn, FAIL), a fix: line
// under each problem; exit 1 on a required FAIL, 2 on a usage error. It writes nothing but a product check's own temporary
// folder, and prints no value; a product's declared check runs its own command (#1506). --fresh probes Codex's sandbox again (#2099).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { callersOf } from '../ci/pin-callers.mjs';
import { scrub } from '../cloud-reviewer/lib/scrub.mjs';
import { CHECKS as GITHUB } from '../lib/code-host/github/doctor.mjs';
import { checkSettings, defaultLogins } from '../lib/config.mjs';
import { isWsl, PlatformError, platformOf, standIn } from '../lib/platform.mjs';
import { checkoutRoot, ConfigError, isMainModule, loadSettings } from '../lib/settings.mjs';
import { installationOf, SYSTEM_FOLDER } from '../lib/system-root.mjs';
import { CORE } from './doctor/core.mjs';
import { productChecks } from './doctor/product.mjs';
import { TRAPS, trapCheck } from './doctor/traps.mjs';
import { gateAccounts } from './setup/claude-accounts.mjs';
import { defaultAccount } from './usage.mjs';

/** @typedef {import('./doctor/core.mjs').Io} Io @typedef {import('./doctor/core.mjs').Check} Check */
/** @typedef {{ id: string, label: string, level: import('./doctor/core.mjs').Level, required: boolean, found: string, fix: string | null, source: import('./doctor/core.mjs').Source }} Row */

const SYSTEM = fileURLToPath(new URL('../', import.meta.url));
const USAGE = 'usage: node train/doctor.mjs [--json] [--before-setup] [--root DIR] [--fresh]';
const WORD = Object.freeze({ ok: 'ok', warn: 'warn', fail: 'FAIL' });

/** The code hosts' adapters, one row each; the settings name none yet, so the one there is (#78). */
const CODE_HOSTS = Object.freeze({ github: GITHUB });
const CODE_HOST = 'github';

const NAMED = 5;

/** Said while the product still holds a committed copy, the time to add the step; nothing beside a pin, or in the system's own checkout (#2759). @type {Check} */
const CI_LAYS = {
  id: 'pin.ci-lays',
  label: `the product's CI lays ${SYSTEM_FOLDER}/ before it calls it`,
  required: false,
  platforms: ['any'],
  run: ({ root }) => {
    if (!root || installationOf(root)?.kind !== 'copy') return null;
    const { blockers, ready } = callersOf(root);
    if (!blockers.length) return ready.length ? { level: 'ok', found: `${ready.length} calls` } : null;
    const more = blockers.length > NAMED ? ` and ${blockers.length - NAMED} more` : '';
    return { level: 'warn', found: `not proven for ${blockers.slice(0, NAMED).map((b) => `${b.file}:${b.line}`).join(', ')}${more}; nothing breaks while the copy is committed`, fix: `node ${SYSTEM_FOLDER}/ci/pin-callers.mjs says why for each and prints the step to add, before the product moves to a pin; node ${SYSTEM_FOLDER}/train/pin-ready.mjs says whether the whole move can start` };
  },
};

/** The core list, then this platform's traps, the product's CI and the code host's checks; the product's follow them at run time (#1506). @type {readonly Check[]} */
export const CHECKS = Object.freeze([...CORE, ...TRAPS.map(trapCheck), CI_LAYS, ...CODE_HOSTS[CODE_HOST].map((c) => ({ ...c, source: /** @type {const} */ ('code-host') }))]);

/** The three sources in order: the core list and the traps, the code host's adapter, the product's declared checks. @param {Io} io */
export const checksOf = (io) => [...CHECKS, ...productChecks(io)];

/** @param {Record<string, string | undefined>} env @param {string | null} root */
function loaded(env, root) {
  try {
    // The target's own product file, never this checkout's: its RT_STATIC_ADAPTERS names the product's checks (#1506).
    const settings = loadSettings({ env, root, ...(root ? { repoRoot: root } : {}) });
    settings.check();
    return settings;
  } catch (error) {
    if (error instanceof ConfigError) return null;
    throw error;
  }
}

/**
 * Every read goes through here, so a test stands in the kernel release file, /etc/wsl.conf and the managed settings.
 * @param {{ env?: Record<string, string | undefined>, root?: string | null, beforeSetup?: boolean } & Partial<Io>} [o]
 * @returns {Io}
 */
export function defaultIo({ env = process.env, root = checkoutRoot(), beforeSetup = false, fresh = false, ...over } = {}) {
  const home = env.HOME || os.homedir();
  /** @type {Io['read']} */
  const read = over.read ?? ((file) => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  });
  let platform = null;
  let platformError = null;
  try {
    platform = platformOf(standIn(env));
  } catch (error) {
    if (!(error instanceof PlatformError)) throw error;
    platformError = error.message;
  }
  /** @type {ReturnType<typeof loaded> | undefined} */
  let settings;
  const settingsOf = () => (settings === undefined ? (settings = loaded(env, root)) : settings);
  return {
    env,
    home,
    root,
    system: SYSTEM,
    checkout: root ?? path.resolve(SYSTEM),
    platform,
    platformError,
    wsl: platform === 'linux' && isWsl({ read: (file) => read(file) ?? '' }),
    beforeSetup,
    fresh,
    node: process.versions.node,
    user: env.USER || os.userInfo().username,
    run: (cmd, args, o = {}) => {
      const r = spawnSync(cmd, args, { encoding: 'utf8', env, cwd: o.cwd, timeout: o.timeoutMs ?? 30_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...(r.error ? { error: r.error } : {}) };
    },
    read,
    exists: (file) => fs.existsSync(file),
    list: (dir) => {
      try {
        return fs.readdirSync(dir);
      } catch {
        return [];
      }
    },
    settings: settingsOf,
    accounts: () => {
      const s = settingsOf();
      try {
        return s ? gateAccounts(s, env) : [defaultAccount(env)];
      } catch (error) {
        if (error instanceof ConfigError) return [defaultAccount(env)];
        throw error;
      }
    },
    login: () => Boolean(defaultLogins(/** @type {any} */ (settingsOf()), env, root).claude()),
    checkSettings: () => checkSettings({ env, root }),
    ...over,
  };
}

/** @param {Check} check @param {Io} io */
const applies = (check, io) => check.platforms.some((p) => p === 'any' || p === io.platform || (p === 'wsl' && io.wsl));

/**
 * A check that throws is a FAIL with its message; a check the wizard supplies is a warning before the setup.
 * @param {Io} io @param {readonly Check[]} [checks] @returns {{ checks: Row[], status: number }}
 */
export function runChecks(io, checks = CHECKS) {
  const list = io.platform ? checks.filter((c) => applies(c, io)) : checks.filter((c) => c.id === 'platform');
  const rows = list.flatMap((c) => {
    /** @type {import('./doctor/core.mjs').Result | import('./doctor/core.mjs').Result[] | null} */
    let r;
    try {
      r = c.run(io);
    } catch (error) {
      r = { level: 'fail', found: `the check failed: ${String(/** @type {Error} */ (error)?.message ?? error)}`, fix: 'report this line as a bug of the doctor' };
    }
    return (Array.isArray(r) ? r : r ? [r] : []).map((x) => {
      const required = (x.required ?? c.required) && !(io.beforeSetup && c.setup);
      const level = x.level === 'fail' && !required ? 'warn' : x.level;
      return { id: c.id, label: c.label, level, required, found: scrub(x.found), fix: level === 'ok' ? null : scrub(x.fix ?? '') || null, source: c.source ?? 'core' };
    });
  });
  return { checks: rows, status: rows.some((r) => r.level === 'fail') ? 1 : 0 };
}

/**
 * The doctor as --json prints it, in `root` and `env`: the wizard's check step runs it in its target's (#1506).
 * @param {{ env?: Record<string, string | undefined>, root?: string | null, beforeSetup?: boolean, fresh?: boolean }} [o]
 */
export function doctor(o = {}) {
  const io = defaultIo(o);
  return runChecks(io, checksOf(io));
}

/** @param {Row[]} rows @returns {string[]} */
export function render(rows) {
  const count = (/** @type {Row['level']} */ level) => rows.filter((r) => r.level === level).length;
  return [
    ...rows.flatMap((r) => [`${WORD[r.level].padEnd(5)}${r.label}${r.found ? ` (${r.found})` : ''}`, ...(r.fix ? [`     fix: ${r.fix}`] : [])]),
    `${count('ok')} ok, ${count('warn')} warn, ${count('fail')} FAIL`,
  ];
}

/** @param {string[]} argv */
function main(argv) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { json: { type: 'boolean' }, 'before-setup': { type: 'boolean' }, root: { type: 'string' }, fresh: { type: 'boolean' } } }));
  } catch {
    console.error(USAGE);
    return 2;
  }
  const result = doctor({ beforeSetup: Boolean(values['before-setup']), fresh: Boolean(values.fresh), ...(values.root ? { root: path.resolve(values.root) } : {}) });
  console.log(values.json ? JSON.stringify(result) : render(result.checks).join('\n'));
  return result.status;
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
