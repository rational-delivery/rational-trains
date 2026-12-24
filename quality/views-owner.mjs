// @ts-check
// Whose a shared journal's views are (#2681): one rule for the installer, the deployment check and the setup wizard.
import { SYSTEM_FOLDER } from '../lib/system-root.mjs';

export const IDENTITY = 'journal_identity';
export const LEGACY_KEY = 'legacy_repo';
export const OWNER_NAME = /^[\w.-]+\/[\w.-]+$/;

/** The oldest row's value is the key's. @param {string} [at] <project>.<dataset> */
export const identitySql = (at = '{{project}}.{{dataset}}') => `SELECT value FROM \`${at}.${IDENTITY}\` WHERE key = '${LEGACY_KEY}' ORDER BY recorded_at LIMIT 1`;

/** The recorded repository where it is not `own`, or null. @param {string | null} legacy @param {string} own */
export const otherOwner = (legacy, own) => (legacy != null && legacy.toLowerCase() !== own.toLowerCase() ? legacy : null);

/** `otherOwner` of identitySql's answer. @param {Array<Record<string, unknown>> | null | undefined} rows @param {string} own @returns {string | null} */
export const ownerIn = (rows, own) => {
  const value = rows?.[0]?.value;
  return typeof value === 'string' && OWNER_NAME.test(value) ? otherOwner(value, own) : null;
};

/** @param {string} owner */
export const ownersViews = (owner) => `${owner}'s, this journal's first deployment, which alone replaces them: its next activation, or bash ${SYSTEM_FOLDER}/quality/setup.sh --views in its checkout`;
