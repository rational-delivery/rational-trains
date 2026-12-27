// @ts-check
import path from 'node:path';

import { API_KEY, ConfigError, ENV_FILE } from '../../../lib/settings.mjs';
import { MARK } from '../../deployment.mjs';
import { applyFile, planFile } from '../../../lib/settings-file.mjs';
import { API_KEY_VARIABLE } from './20-keys.mjs';
import { AGAIN, NO_PRODUCT, readBackWrong, settingsRefused } from './40-product.mjs';

const VARIABLE = 'RT_CLAUDE_ACCESS';

/** @typedef {{ refused?: string, keys?: 'subscription' | 'key' | 'none' | null, set?: string | null, inFile?: boolean }} Facts */

/** The keys step's facts alone: the key counts only where it found no subscription. @param {import('../wizard.mjs').Io} io @param {import('../wizard.mjs').Ctx} ctx @returns {Facts} */
function detect(io, ctx) {
  const keys = /** @type {any} */ (ctx.facts.keys);
  let set;
  let inFile;
  try {
    const settings = io.settings();
    set = settings.get('claudeAccess');
    inFile = settings.atLevel('anthropicApiKey', 'local') != null;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { refused: settingsRefused(error) };
  }
  const found = keys?.claude === 'found' ? (keys.via?.claude === API_KEY_VARIABLE ? 'key' : 'subscription') : 'none';
  return { keys: keys ? found : null, set, inFile };
}

/** @param {Facts} f @param {import('../wizard.mjs').Io} io @returns {import('../wizard.mjs').Applied} */
function apply(f, io) {
  /** @type {{ mark: string, text: string }[]} */
  const lines = [];
  const say = (/** @type {string} */ text, mark = '') => lines.push({ mark, text });
  const done = () => ({ lines, status: lines.some((l) => l.mark === MARK.bad) ? 1 : 0, commands: [] });
  if (f.refused) return say(f.refused, MARK.bad), done();
  if (f.keys == null) return say('the keys step did not run: nothing written', MARK.notMine), done();
  if (f.keys === 'none') return say('the keys step found no Claude: nothing written', MARK.notMine), done();
  if (f.keys === 'subscription') {
    if (f.set === API_KEY) say(`your settings run Claude on the API key, though your subscription is there: take the line \`${VARIABLE}=${API_KEY}\` out of ${ENV_FILE}, so the key is never used, ${AGAIN}`, MARK.bad);
    else say('Claude: the subscription runs; nothing written');
    return done();
  }
  if (!f.inFile) return say(`${API_KEY_VARIABLE} is in your shell's environment alone, where the trains cannot read it: put it in ${ENV_FILE} yourself, ${AGAIN}`, MARK.bad), done();
  if (f.set === API_KEY) return say('Claude: runs on the API key, as your settings already say; nothing written'), done();
  if (!io.root) return say(NO_PRODUCT, MARK.bad), done();
  let plan;
  try {
    plan = planFile({ file: path.join(io.root, ENV_FILE), level: 'local', entries: [{ variable: VARIABLE, value: API_KEY }] });
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return say(settingsRefused(error), MARK.bad), done();
  }
  say(`${io.dryRun ? 'would write' : 'writes'} ${ENV_FILE}: no subscription, so Claude runs on ${API_KEY_VARIABLE}, billed per token`);
  for (const d of plan.diff) say(`  ${d}`);
  if (io.dryRun) return done();
  try {
    applyFile(plan);
    const read = io.settings().resolve(VARIABLE);
    if (read?.value === API_KEY) say('read back: Claude runs on the API key', MARK.ok);
    else say(readBackWrong(VARIABLE, API_KEY, read), MARK.bad);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    say(settingsRefused(error), MARK.bad);
  }
  return done();
}

/** @type {import('../wizard.mjs').Step} */
export const step = {
  id: 'claude-access',
  title: 'Claude: your subscription runs it, or the API key where you have none',
  detect,
  questions: () => [],
  apply: (f, _answers, io) => apply(f, io),
};
