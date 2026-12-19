// @ts-check
// The producing process's provenance (#939): its Node, its plugin where one runs it, and its settings' digest. A row
// carries the values of the process that did the work: a station or a collector passes the producer's, never its own.
import fs from 'node:fs';
import path from 'node:path';

import { settingsContext, settingsDigest } from './settings-digest.mjs';
import { ownSettings } from './settings.mjs';
import { isRelease } from './release.mjs';

/** @import { Setting } from './settings-digest.mjs' */
/** @typedef {{ plugin_version: string | null, node_version: string | null, settings_digest: string | null }} Provenance */

const PROVENANCE_FIELDS = Object.freeze(/** @type {const} */ (['plugin_version', 'node_version', 'settings_digest']));
const HEX = /^[0-9a-f]+$/i;
const MANIFEST = '.claude-plugin/plugin.json';

/** @param {unknown} v */
const semver = (v) => (isRelease(v) ? v : null);
/** @param {unknown} v */
const hex = (v) => (typeof v === 'string' && HEX.test(v) ? v : null);

/**
 * plugin-version.mjs's pluginVersion(givenRoot()), read here: that module imports train/, which the reviewer's image lacks.
 * @param {string | undefined} given CLAUDE_PLUGIN_ROOT
 */
function manifestVersion(given) {
  if (!given?.trim() || given.includes('$')) return null;
  try {
    return semver(JSON.parse(fs.readFileSync(path.join(path.resolve(given.trim()), MANIFEST), 'utf8'))?.version);
  } catch {
    return null;
  }
}

/** @param {() => Setting[]} make @returns {Setting[] | null} */
function contextOr(make) {
  try {
    return make();
  } catch {
    return null;
  }
}

/** @type {{ provenance: Provenance, context: Setting[] | null } | undefined} */
let own;

/**
 * This process's three values, and its settings context with `withContext`; a value it cannot read is null. Read once
 * per process unless `env` or `settings` is given. The plugin's version is its manifest's, never `claude plugin list`'s.
 * @param {{ env?: Record<string, string | undefined>, settings?: import('./settings.mjs').Settings, withContext?: boolean }} [o]
 * @returns {Provenance & { settings?: Setting[] }}
 */
export function ownProvenance({ env, settings, withContext = false } = {}) {
  const fresh = env !== undefined || settings !== undefined;
  const read = fresh || !own ? readOwn(env ?? process.env, settings) : own;
  if (!fresh) own = read;
  return withContext && read.context ? { ...read.provenance, settings: read.context } : { ...read.provenance };
}

/** @param {Record<string, string | undefined>} env @param {import('./settings.mjs').Settings | undefined} settings */
function readOwn(env, settings) {
  const context = contextOr(() => settingsContext(settings ?? ownSettings()));
  return {
    provenance: { plugin_version: manifestVersion(env.CLAUDE_PLUGIN_ROOT), node_version: semver(process.versions.node), settings_digest: context ? settingsDigest(context) : null },
    context,
  };
}

/** A producer's three values as its file or payload carries them, null where it has none or one not of its shape. @param {Record<string, unknown> | null | undefined} carrier @returns {Provenance} */
export const provenanceOf = (carrier) => ({ plugin_version: semver(carrier?.plugin_version), node_version: semver(carrier?.node_version), settings_digest: hex(carrier?.settings_digest) });

/**
 * What a producer's result carries of its provenance, its settings context too; null where it carries none (#940).
 * @param {Record<string, unknown> | null | undefined} carrier
 * @returns {(Provenance & { settings?: Setting[] }) | null}
 */
export function carriedBy(carrier) {
  const provenance = provenanceOf(carrier);
  if (Object.values(provenance).every((v) => v == null)) return null;
  return Array.isArray(carrier?.settings) ? { ...provenance, settings: /** @type {Setting[]} */ (carrier.settings) } : provenance;
}

/** Rows and payloads group by it: one write per producer context. @param {string | null} version @param {Provenance} provenance */
export const contextKey = (version, provenance) => JSON.stringify([version, ...PROVENANCE_FIELDS.map((f) => provenance[f])]);
