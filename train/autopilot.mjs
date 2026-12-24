// @ts-check
// How far a train runs on its own (RT_AUTOPILOT), in words (#2599): the mode in effect, the file it came from, the
// owner's recorded choice of it, and what it does.
import path from 'node:path';

import { systemPrefix } from '../lib/system-root.mjs';

/** @typedef {{ mode: 'soft' | 'full', level: string | null, file: string | null, line: number | null, factory: string | null, decided: string | null, valid: boolean, refused: string | null, effect: string }} AutopilotState  refused: why the mode could not be read, which is soft */

/** #2193: the mode a tripwire step was opened or passed under, said where the owner reads the steps. */
export const AUTOPILOT_SAID = Object.freeze({
  soft: "RT_AUTOPILOT=soft (#2193): a tripwire step waits for the owner's --done unless the go carried the car's **Tripwire:** expected line",
  full: 'RT_AUTOPILOT=full (#2193): a tripwire step opens only for a security change; any other trip is journalled done with its reason',
});

const EFFECT = Object.freeze({
  soft: "a fix car added after the go asks the owner's fresh go, and every trip is held unless the go expected it",
  full: 'a routine fix car added after the go rides with no fresh go while the cars added and moved out stay within half of those the go approved; a trip with no security change is journalled done; a security change still waits for the owner unless the go expected it; once the owner has recorded this choice, an update started with nobody at the terminal merges its own pull request',
});

/** How every autopilotLine opens. */
export const AUTOPILOT = 'autopilot: ';

/** @template T @param {() => T} read @returns {{ value: T | null, refused: string | null }} */
function attempt(read) {
  try {
    return { value: read(), refused: null };
  } catch (error) {
    return { value: null, refused: String(/** @type {any} */ (error)?.message ?? error).split('\n')[0].replace(/\.$/, '') };
  }
}

/**
 * A refused read is soft, as autopilotNow reads it; a recorded choice is valid only while it names the mode in effect.
 * @param {Pick<import('../lib/settings.mjs').Settings, 'resolve' | 'atLevel'>} settings @returns {AutopilotState}
 */
export function autopilotState(settings) {
  const { value: found, refused } = attempt(() => settings.resolve('autopilot'));
  const mode = found?.value === 'full' ? 'full' : 'soft';
  const decided = attempt(() => settings.atLevel('autopilotDecided', 'project')).value;
  const factory = attempt(() => settings.atLevel('autopilot', 'system')).value;
  return { mode, level: found?.level ?? null, file: found?.file ?? null, line: found?.line ?? null, factory, decided, valid: found != null && decided?.split(' ')[0] === mode, refused, effect: EFFECT[mode] };
}

/** @param {AutopilotState} s */
const sourceSaid = (s) => (s.refused ? `its setting cannot be read, so the stricter mode holds until it can: ${s.refused}` : s.file ? `the ${s.level} level, ${path.basename(s.file)}, line ${s.line}` : 'no file sets it');

/** @param {AutopilotState} s */
function decisionSaid(s) {
  if (s.refused) return 'no recorded decision counts until then';
  if (!s.decided) return 'no owner decision recorded';
  return s.valid ? `the owner chose it on ${s.decided.split(' ')[1]}` : `the recorded decision, ${s.decided}, names another mode`;
}

/** @param {AutopilotState} s */
export const autopilotLine = (s) => `${AUTOPILOT}${s.mode} (${sourceSaid(s)}; the factory's default is ${s.factory ?? 'not read'}; ${decisionSaid(s)}): ${s.effect}`;

/**
 * Whether an update merges its own pull request with nobody at the terminal, and why (#2673): only a full the owner's
 * recorded decision names allows it. @param {AutopilotState} s @returns {{ allowed: boolean, why: string }}
 */
export const unattendedMerge = (s) => ({ allowed: s.mode === 'full' && s.valid, why: `RT_AUTOPILOT=${s.mode} (${sourceSaid(s)}; ${decisionSaid(s)})` });

/** The line and, with no valid decision, the command that asks for one. @param {AutopilotState} s @param {string} [from] what leads to the system's folder, from the product's root by default */
export const autopilotSaid = (s, from = `node ${systemPrefix()}`) => `${autopilotLine(s)}${s.valid ? '' : `; ask the owner: \`${from}train/setup/wizard.mjs --only product\``}`;
