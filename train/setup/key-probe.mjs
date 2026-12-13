#!/usr/bin/env node
// @ts-check
// node rational-trains/train/setup/key-probe.mjs <claude|anthropic|codex|deepseek|kimi|gemini> [--root DIR]
//   one minimal call, 20 s, the key in a header; fixed words only. Exit 0 works, 1 refused, 2 another answer, 3 no answer, 4 no key, 64 usage
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { claudeBin, PROVIDER_ENV } from '../../lib/config.mjs';
import { checkoutRoot, ConfigError, isMainModule, loadSettings, REPO_ROOT } from '../../lib/settings.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

const TIMEOUT_MS = 20_000;
const USAGE = `usage: node ${systemPrefix()}train/setup/key-probe.mjs <claude|anthropic|codex|deepseek|kimi|gemini> [--root DIR]`;
const bearer = (/** @type {string} */ key) => ({ authorization: `Bearer ${key}` });

/**
 * Constants, never settings: a setting could send the key elsewhere.
 * @typedef {{ variable?: string, loader?: boolean, provider?: string, url: string, headers: (key: string) => Record<string, string> }} Call
 * @type {Readonly<Record<string, Call>>}
 */
export const CALLS = Object.freeze({
  anthropic: { variable: 'ANTHROPIC_API_KEY', loader: true, url: 'https://api.anthropic.com/v1/models', headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }) },
  codex: { variable: 'OPENAI_API_KEY', url: 'https://api.openai.com/v1/models', headers: bearer },
  deepseek: { provider: 'deepseek', url: 'https://api.deepseek.com/models', headers: bearer },
  kimi: { provider: 'kimi', url: 'https://api.moonshot.ai/v1/models', headers: bearer },
  gemini: { variable: 'GEMINI_API_KEY', url: 'https://generativelanguage.googleapis.com/v1beta/models', headers: (key) => ({ 'x-goog-api-key': key }) },
});
export const CLAUDE_ARGS = Object.freeze(['-p', '--max-turns', '1', '--strict-mcp-config', '--no-session-persistence', 'Answer with one word: ok']);

/** @typedef {{ code: number, said: string }} Verdict */

/** @param {Record<string, string | undefined>} env */
export const subscriptionEnv = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => name === 'CLAUDE_CODE_OAUTH_TOKEN' || !PROVIDER_ENV.test(name)));

/** @param {number | null} status @returns {Verdict} */
export function verdict(status) {
  if (status === 200) return { code: 0, said: 'answered 200: the key works' };
  if (status === 401 || status === 403) return { code: 1, said: `answered ${status}: the key was refused` };
  if (status == null) return { code: 3, said: 'no answer (network)' };
  return { code: 2, said: `answered ${status}: the key neither works nor was refused` };
}

/** @param {number | null} status @returns {Verdict} */
const subscriptionVerdict = (status) =>
  status === 0 ? { code: 0, said: 'answered: the subscription works' } : status == null ? { code: 3, said: 'no answer (a timeout, or no claude)' } : { code: 1, said: `claude -p failed (exit ${status}): the subscription did not answer` };

/** @param {string} file @param {readonly string[]} args @param {Record<string, string | undefined>} env @returns {number | null} */
const runClaude = (file, args, env) => spawnSync(file, args, { env, stdio: 'ignore', timeout: TIMEOUT_MS }).status;

/** @param {Call} call @param {{ env: Record<string, string | undefined>, root: string | null }} o */
async function keyOf(call, { env, root }) {
  if (call.variable && !call.loader) return env[call.variable]?.trim() || null;
  const { LoginError, PROVIDERS, readKey } = await import('../../cloud-reviewer/lib/deepseek.mjs');
  const settings = loadSettings({ env, root, repoRoot: root ?? REPO_ROOT });
  const home = env.HOME?.trim() || os.homedir();
  try {
    if (call.variable) return settings.get(call.variable);
    const oldPlace = () => {
      const file = settings.get(PROVIDERS[call.provider].keyFile) ?? '';
      return file.startsWith('~/') ? path.join(home, file.slice(2)) : file;
    };
    return readKey({ provider: call.provider, settings, oldPlace, say: () => {} });
  } catch (error) {
    if (error instanceof LoginError || error instanceof ConfigError) return null;
    throw error;
  }
}

/** Only the status is kept: a body or a header may quote the key. @param {string} url @param {Record<string, string>} headers */
async function statusOf(url, headers) {
  try {
    const res = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
    await res.body?.cancel().catch(() => {});
    return res.status;
  } catch {
    return null;
  }
}

/**
 * @param {string} model
 * @param {{ env?: Record<string, string | undefined>, root?: string | null, origin?: string | null, run?: typeof runClaude }} [o]  origin: a test's stand-in server
 * @returns {Promise<Verdict>}
 */
export async function probe(model, { env = process.env, root = null, origin = null, run = runClaude } = {}) {
  if (model === 'claude') return subscriptionVerdict(run(claudeBin(env), CLAUDE_ARGS, subscriptionEnv(env)));
  const call = CALLS[model];
  const key = await keyOf(call, { env, root });
  if (!key) return { code: 4, said: `no key: ${call.variable && !call.loader ? `${call.variable} is not in the environment` : `${model}'s reader found none`}` };
  return verdict(await statusOf(origin ? `${origin}${new URL(call.url).pathname}` : call.url, call.headers(key)));
}

/** @param {string[]} argv @param {{ say?: (line: string) => void } & Parameters<typeof probe>[1]} [o] */
export async function main(argv, { say = (line) => console.log(line), ...o } = {}) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: { root: { type: 'string' } }, allowPositionals: true });
  } catch {
    parsed = null;
  }
  const model = parsed?.positionals.length === 1 ? parsed.positionals[0] : '';
  if (!parsed || (model !== 'claude' && !Object.hasOwn(CALLS, model))) {
    console.error(USAGE);
    return 64;
  }
  const root = parsed.values.root ? path.resolve(parsed.values.root) : checkoutRoot();
  const { code, said } = await probe(model, { root, ...o });
  say(`${model}: ${said}`);
  return code;
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
