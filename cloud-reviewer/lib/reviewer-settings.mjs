#!/usr/bin/env node
// @ts-check
//   node rational-trains/cloud-reviewer/lib/reviewer-settings.mjs --image-env
//     each of IMAGE_VARIABLES, `NAME<TAB>value<TAB>level`, as deploy.sh reads them
import { fileURLToPath } from 'node:url';

/**
 * A module of the system's lib/, or null when this checkout of the reviewer has none (the image).
 * @param {string} name
 */
async function systemLib(name) {
  const url = new URL(`../../lib/${name}`, import.meta.url);
  try {
    return await import(url.href);
  } catch (error) {
    const e = /** @type {NodeJS.ErrnoException} */ (error);
    if (e?.code === 'ERR_MODULE_NOT_FOUND' && String(e.message).includes(fileURLToPath(url))) return null;
    throw error;
  }
}

/** @type {typeof import('../../lib/settings.mjs') | null} */
const loaderModule = await systemLib('settings.mjs');

/** @type {typeof import('../../lib/env-names.mjs') | null} */
const names = await systemLib('env-names.mjs');

export const loader = loaderModule ? loaderModule.loadSettings() : null;

/**
 * @param {string} variable
 * @param {{ env?: Record<string, string | undefined>, settings?: typeof loader }} [options]  tests pass their own
 * @returns {string}
 */
export function reviewerSetting(variable, { env = process.env, settings = loader } = {}) {
  if (settings) {
    const value = settings.get(variable);
    if (value != null) return value;
    const entry = settings.entry(variable);
    throw new Error(`${entry.what} (${variable}) is not set: not in the environment, nor at the ${entry.levels.join(' or ')} level (rational-trains/settings.defaults.conf holds the system's defaults)`);
  }
  // No loader (the image): a missing value is an error, never a default here, which would be a second home for it.
  const value = env[variable]?.trim();
  if (value) return value;
  throw new Error(`${variable} is not in this job's environment, and the image holds no settings loader: rational-trains/cloud-reviewer/deploy.sh puts it there. Deploy the job with it.`);
}

/**
 * A whole-number setting (seconds, tokens).
 * @param {string} variable
 * @param {Parameters<typeof reviewerSetting>[1]} [options]
 */
export function reviewerWhole(variable, options) {
  const value = reviewerSetting(variable, options);
  if (!/^[1-9][0-9]{0,8}$/.test(value)) throw new Error(`${variable} is not a whole number: ${JSON.stringify(value.slice(0, 40))}`);
  return Number(value);
}

// Never a default project: it would be this deployment's name in the repository.
/** @param {Record<string, string | undefined>} [env] @returns {Promise<string | null>} */
export async function vertexProject(env = process.env) {
  if (env.GOOGLE_CLOUD_PROJECT) return env.GOOGLE_CLOUD_PROJECT;
  /** @type {typeof import('../../lib/config.mjs') | null} */
  const configModule = loaderModule ? await systemLib('config.mjs') : null;
  if (!configModule) return env.RT_GCP_PROJECT || null;
  return configModule.config().project;
}

/**
 * IMAGE_VARIABLES as the loader resolves them here: what deploy.sh puts on the job.
 * @param {typeof loader} [settings]
 * @returns {{ variable: string, value: string, level: string }[]}
 */
export function imageEnv(settings = loader) {
  if (!settings || !names) throw new Error('no settings loader beside this checkout: deploy.sh runs from the repository');
  return names.IMAGE_VARIABLES.map((variable) => {
    const found = settings.resolve(variable);
    if (!found) throw new Error(`${variable} is not set at any level (rational-trains/settings.defaults.conf holds the system's defaults)`);
    if (/\s/.test(found.value) || (variable !== 'REVIEW_MODEL' && found.value.includes(','))) throw new Error(`${variable}=${JSON.stringify(found.value.slice(0, 80))}, from ${found.text}: a value with a comma or a space cannot go on the job (--set-env-vars splits it)`);
    return { variable, value: found.value, level: found.level };
  });
}

if (loaderModule?.isMainModule(import.meta.url)) {
  if (process.argv[2] !== '--image-env') {
    console.error('usage: node rational-trains/cloud-reviewer/lib/reviewer-settings.mjs --image-env');
    process.exitCode = 64;
  } else {
    try {
      for (const { variable, value, level } of imageEnv()) process.stdout.write(`${variable}\t${value}\t${level}\n`);
    } catch (error) {
      console.error(`reviewer-settings: ${/** @type {Error} */ (error).message}`);
      process.exitCode = 1;
    }
  }
}
