// @ts-check
import fs from 'node:fs';
import path from 'node:path';

import { ConfigError, ENV_FILE, googleCloudOff } from '../../../lib/settings.mjs';
import { systemPrefix } from '../../../lib/system-root.mjs';
import { register, sampleText, setupOf, tokenFile } from '../../../quality/telemetry.mjs';
import { MARK } from '../../deployment.mjs';
import { applyFile, planFile } from '../../../lib/settings-file.mjs';
import { AGAIN, NO_PRODUCT, readBackWrong, settingsRefused } from './40-product.mjs';

const VARIABLE = 'RT_TELEMETRY';

/** @typedef {{ refused?: string, set?: string | null, registered?: boolean, cloudOff?: boolean }} Facts */

/** @param {string} sample */
const questionText = (sample) =>
  [
    'Sync run data with Omicron Software P.S.A.? Omicron Software P.S.A., who make Rational Trains, would receive anonymous numbers about each car your trains finish:',
    "durations, verdicts, which models reviewed and at what effort, costs, and the system's version. Never your code, file names, repository name, issue titles or any other text.",
    `One car looks like this:\n${sample}To see exactly what would leave this machine at any time: \`node ${systemPrefix()}quality/telemetry.mjs --print\`.`,
    `You can turn it off later: \`node ${systemPrefix()}train/setup/wizard.mjs --only telemetry\` asks again.`,
  ].join(' ');

/** @param {import('../wizard.mjs').Io} io @returns {Facts} */
function detect(io) {
  try {
    const settings = io.settings();
    const registered = fs.existsSync(tokenFile({ home: io.home, deployment: settings.get('deployment') }));
    return { set: settings.atLevel('telemetry', 'local'), registered, cloudOff: googleCloudOff(settings) };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { refused: settingsRefused(error) };
  }
}

/** The answer is a setting: asked again only with --only telemetry. @param {Facts} f @param {import('../wizard.mjs').Ctx} ctx @returns {Record<string, string>} */
const settled = (f, ctx) => (!f.refused && f.set != null && ctx.steps.join() !== 'telemetry' ? { sync: `${VARIABLE}=${f.set}` } : {});

/** @param {Facts} f @param {import('../wizard.mjs').Ctx} ctx @returns {import('../wizard.mjs').Question[]} */
function questions(f, ctx) {
  if (f.refused || Object.keys(settled(f, ctx)).length) return [];
  // The owner's ruling: the default is yes: rt#205
  return [{ id: 'sync', text: questionText(sampleText(setupOf(Boolean(f.cloudOff)))), default: 'yes', ...(f.set == null ? {} : { current: f.set === 'on' ? 'yes' : 'no' }), why: `yes turns it on in ${ENV_FILE} and registers this machine with Omicron Software P.S.A.; no turns it off, and nothing leaves this machine`, valid: /^(?:yes|no)$/, consent: true }];
}

/** @param {Facts} f @param {Record<string, unknown>} answers @param {import('../wizard.mjs').Io} io @param {typeof fetch} fetchImpl @returns {Promise<import('../wizard.mjs').Applied>} */
async function apply(f, answers, io, fetchImpl) {
  /** @type {{ mark: string, text: string }[]} */
  const lines = [];
  const say = (/** @type {string} */ text, mark = '') => lines.push({ mark, text });
  const done = () => ({ lines, status: lines.some((l) => l.mark === MARK.bad) ? 1 : 0, commands: [] });
  if (f.refused) return say(f.refused, MARK.bad), done();
  const asked = Object.hasOwn(answers, 'sync');
  const again = `\`node ${systemPrefix()}train/setup/wizard.mjs --only telemetry\``;
  const value = asked ? ([true, 'yes'].includes(/** @type {any} */ (answers.sync)) ? 'on' : 'off') : f.set;
  if (value == null) return say(`telemetry: not answered yet, so nothing is written and nothing registered; the next run asks, or ${again} alone`, MARK.notMine), done();
  if (!asked || value === f.set) say(`telemetry: ${value}, as ${ENV_FILE} says; nothing written${asked ? '' : ` (${again} asks again)`}`);
  else {
    if (!io.root) return say(NO_PRODUCT, MARK.bad), done();
    try {
      const plan = planFile({ file: path.join(io.root, ENV_FILE), level: 'local', entries: [{ variable: VARIABLE, value: String(value) }] });
      say(`${io.dryRun ? 'would write' : 'writes'} ${ENV_FILE}: ${value === 'on' ? "each finished car's anonymous numbers go to Omicron Software P.S.A., once a day" : 'nothing leaves this machine'}`);
      for (const d of plan.diff) say(`  ${d}`);
      if (!io.dryRun) {
        applyFile(plan);
        const read = io.settings().resolve(VARIABLE);
        if (read?.value !== value) return say(readBackWrong(VARIABLE, String(value), read), MARK.bad), done();
        say(`read back: telemetry ${value}`, MARK.ok);
      }
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      return say(settingsRefused(error), MARK.bad), done();
    }
  }
  if (value !== 'on' || f.registered) return done();
  const env = io.settings().atLevel('telemetry', 'env');
  if (env != null && env !== 'on') return say(`telemetry is ${env} in your shell's environment, which wins over ${ENV_FILE}, so nothing is registered: \`unset ${VARIABLE}\` there, ${AGAIN}`, MARK.notMine), done();
  if (io.dryRun) return say('would register this machine with the receiver'), done();
  const r = await register({ settings: io.settings(), home: io.home, now: Date.now(), fetchImpl });
  if (r.outcome !== 'refused') say(r.line, r.outcome === 'registered' ? MARK.ok : MARK.notMine);
  else say(`${r.line.replace(/ \(RT_[A-Z_]+\)/, '')}: \`node ${systemPrefix()}quality/telemetry.mjs --register\` tries again`, MARK.bad);
  return done();
}

/** @param {{ fetchImpl?: typeof fetch }} [o] @returns {import('../wizard.mjs').Step} */
export const telemetryStep = ({ fetchImpl = fetch } = {}) => ({
  id: 'telemetry',
  title: 'Telemetry: anonymous run data to Omicron Software P.S.A., only on your yes',
  detect,
  questions,
  settled,
  apply: (f, answers, io) => apply(f, answers, io, fetchImpl),
});

export const step = telemetryStep();
