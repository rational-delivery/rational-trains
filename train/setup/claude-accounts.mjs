// @ts-check
import os from 'node:os';
import path from 'node:path';

import { claudeCli, PROVIDER_ENV } from '../../lib/config.mjs';
import { claudeAccountList } from '../../lib/settings.mjs';
import { defaultAccount } from '../usage.mjs';

/**
 * The gate's accounts, as `accountsOf` (train/usage.mjs) reads them, but from the settings being set up.
 * @param {import('../../lib/settings.mjs').Settings} settings @param {NodeJS.ProcessEnv} env
 */
export function gateAccounts(settings, env) {
  const home = env.HOME || os.homedir();
  const list = claudeAccountList(settings.get('claudeAccounts'));
  return list ? list.map((a) => ({ name: a.name, dir: path.resolve(a.dir.startsWith('~/') ? path.join(home, a.dir.slice(2)) : a.dir) })) : [defaultAccount(env)];
}

/**
 * `defaultLogins().claude`'s check for a folder other than ~/.claude: `claude auth status` there, the PATH's claude or Claude Desktop's (#2305), without the provider variables.
 * @param {import('./wizard.mjs').Io} io @param {string} dir
 */
export function subscriptionAt(io, dir) {
  const unset = Object.keys(io.env).filter((name) => PROVIDER_ENV.test(name)).flatMap((name) => ['-u', name]);
  const claude = claudeCli({ env: io.env, home: io.home, onPath: () => io.run('sh', ['-c', 'command -v "$1"', 'sh', 'claude']).stdout.trim() })?.path ?? 'claude';
  const r = io.run('env', [...unset, `CLAUDE_CONFIG_DIR=${dir}`, claude, 'auth', 'status', '--json'], { timeoutMs: 30_000 });
  try {
    const status = JSON.parse(r.stdout);
    return r.status === 0 && status?.loggedIn === true && status.authMethod === 'claude.ai';
  } catch {
    return false;
  }
}

/** A gate account other than ~/.claude that `claude auth status` reads as subscribed (#363). @param {import('./wizard.mjs').Io} io @param {import('../../lib/settings.mjs').Settings} settings */
export function otherSubscription(io, settings) {
  const home = path.resolve(defaultAccount(io.env).dir);
  const account = gateAccounts(settings, io.env).find((a) => a.dir !== home && subscriptionAt(io, a.dir));
  return account ? `RT_CLAUDE_ACCOUNTS: the subscription of ${account.name}` : null;
}
