// @ts-check
// What the tripwire trips on (#1980), and the trips a car's plan predicts, which the go approves as its scope (#2167).
import { portsOf, productRepo, valueOf } from '../lib/code-host/hosts.mjs';
import { globRe } from '../lib/glob.mjs';
import { isTestPath } from '../lib/paths-of-tests.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { loadSettings, NONE, PRODUCT_FILE, testGlobList } from '../lib/settings.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { migrationsDir } from '../quality/migration-ledger.mjs';

/** @typedef {{ kind: keyof typeof KINDS, path: string, line?: number }} Trip */

/** #2193: the system's defaults, whose RT_AUTOPILOT a base without the product's own sets the mode by. */
export const DEFAULTS = 'settings.defaults.conf';
/** What decides a merge: the queue and its checks, the tripwire, its matcher and the ports' part in them (#2911), the go's grant, Authority, the review policy; from the system's root. */
const POLICY = Object.freeze(['instructions/release.md', 'instructions/reviews.md', 'lib/reviewers.mjs', 'lib/glob.mjs', 'train/release-queue.mjs', 'train/release-lock.mjs', 'train/queue-*.mjs', 'train/locked-reports.mjs', 'lib/car-issue.mjs', 'lib/paths-of-tests.mjs', 'train/tripwire.mjs', 'train/tripwire-scope.mjs', 'lib/code-host/hosts.mjs', 'lib/code-host/port.mjs', 'lib/code-host/*/adapter.mjs', 'lib/code-host/*/ports.mjs', 'lib/code-host/*/ci*.mjs', 'lib/code-host/*/workflows.mjs', 'lib/code-host/*/gh/calls.mjs', 'ci/static/comment-only.mjs', 'lib/strip-types.mjs', 'train/plan-digest.mjs', 'train/authority.mjs', 'train/signal.mjs', 'train/ingest.mjs', DEFAULTS]);
export const KINDS = Object.freeze({ workflow: 'a CI workflow', migration: 'a migration', policy: 'the merge and review policy', product: "the product's own paths (RT_TRIPWIRE_PATHS)", skip: 'a skip marker added to a test' });
export const SKIP = /\.(?:skip|skipIf|skipif|todo|fixme)\b(?:\s*\(|\.\w)|\bx(?:it|describe|test)\s*\(|\b(?:skip|todo)\s*:|\bmark\.skip\b/;
/** #2167: an issue that says its tests will skip, in a marker or in words. */
const SAYS_SKIP = /\bskip(?:s|ped|ping)?\b|\btodo\s*:/i;
/** #2193: the settings keys whose change holds a car in either mode: a gate dropped from RT_GATES, the others changed. */
export const SECURITY_KEYS = Object.freeze(['RT_GATES', 'RT_OWNERS', 'RT_AUTOPILOT', 'RT_AUTOPILOT_DECIDED', 'RT_TRIPWIRE_PATHS', 'RT_CHECK_DECISIONS']);
const CHANGE_WORD = /(?<!\b(?:is|are|was|were|be|been|being|stays?|remains?|left)\s+)\b(?:chang(?:e|es|ed|ing)|(?:un)?sets?|drop(?:s|ped|ping)?|add(?:s|ed|ing)?|remov(?:e|es|ed|ing)|delet(?:e|es|ed|ing)|replac(?:e|es|ed|ing)|switch(?:es|ed|ing)?|turn(?:s|ed|ing)?|writ(?:e|es|ing|ten)|wrote|edit(?:s|ed|ing)?|flip(?:s|ped|ping)?|rais(?:e|es|ed|ing)|lower(?:s|ed|ing)?|widen(?:s|ed|ing)?)\b/i;

/** RT_TRIPWIRE_PATHS's globs; none where it is unset or `none`. @param {string | null} [value] */
export const productPaths = (value = loadSettings().get('tripwirePaths')) => (value == null || value === NONE ? [] : (testGlobList(value) ?? []));

/** The file RT_CHECK_DECISIONS names (#2602), its value from the settings or a base's product file; null for none. @param {string | null} [value] */
export const decisionRecord = (value = loadSettings().get('checkDecisions')) => (value && value !== NONE ? value : null);

/** Where the product's CI keeps its workflow files; throws where that cannot be read (#2911). */
const workflowFolders = () => valueOf(portsOf(productRepo()).ci.workflowFolders());

/** @typedef {{ prefix?: string, migrations?: string | null, extra?: string[], folders?: readonly string[] }} Where `folders` the CI port's `workflowFolders`, an entry a folder or one file */

/** @param {Where} o */
const placesOf = ({ prefix = systemPrefix(), migrations = migrationsDir(), extra = productPaths(), folders = workflowFolders() } = {}) => ({ dir: migrations?.replace(/\/+$/, '') || null, flows: folders.map((f) => f.replace(/\/+$/, '')), policy: [PRODUCT_FILE, PIN_FILE, ...POLICY.map((p) => `${prefix}${p}`)], extra });

/**
 * The kind a changed path trips, its path from the product's root; null for one that trips nothing.
 * @param {Where} [o] @returns {(file: string) => Trip['kind'] | null}
 */
export function pathTrips(o = {}) {
  const { dir, flows, policy, extra } = placesOf(o);
  // #2060: the product file sets RT_TRIPWIRE_PATHS and the queue reads the car's own, so it is policy at the product's root in either layout.
  // #2761: a changed pin replaces every file of POLICY at once, with none of them in the diff.
  const [mine, product] = [policy.map(globRe), extra.map(globRe)];
  const matches = (/** @type {string} */ file, /** @type {RegExp[]} */ res) => res.some((re) => re.test(file));
  const under = (/** @type {string} */ file, /** @type {string | null} */ place) => place != null && (file === place || file.startsWith(`${place}/`));
  return (file) => (flows.some((f) => under(file, f)) ? 'workflow' : under(file, dir) ? 'migration' : matches(file, mine) ? 'policy' : matches(file, product) ? 'product' : null);
}

const isGlob = (/** @type {string} */ t) => /[*?]/.test(t);

/**
 * A planned touch holds `file` as the queue's `inTouch` reads it: a name or a one-part glob at any depth, a folder, a
 * path and what lies under it, a glob and what lies under its match.
 * @param {string} touch @param {string} file
 */
function touchHolds(touch, file) {
  const trimmed = touch.replace(/\/+$/, '');
  const bare = !trimmed.includes('/');
  const name = file.slice(file.lastIndexOf('/') + 1);
  if (isGlob(touch)) return bare ? globRe(trimmed).test(name) : [trimmed, `${trimmed}/**`].some((g) => globRe(g).test(file));
  if (touch.endsWith('/')) return file.startsWith(touch);
  return bare ? name === touch : file === touch || file.startsWith(`${touch}/`);
}

/**
 * #2167: the trips a car's planned touches and its issue predict, each with the touch that holds it: a touch that is
 * such a path, or a folder or glob holding one; a skip in a test touch where the issue says its tests will skip.
 * `decisions` is the record of check decisions as the settings name it now; a car's diff is held on the one its base names (#2602).
 * @param {{ touches: string[], body?: string | null, decisions?: string | null } & Where} o @returns {Trip[]}
 */
export function predictTrips({ touches, body = '', decisions = decisionRecord(), ...where }) {
  const { dir, flows, policy, extra } = placesOf(where);
  const kindOf = pathTrips({ ...where, folders: flows });
  const places = /** @type {[Trip['kind'], string][]} */ ([...flows.map((f) => ['workflow', /\.ya?ml$/.test(f) ? f : `${f}/x`]), ...(dir ? [['migration', `${dir}/x`]] : []), ...[...policy, ...(decisions ? [decisions] : [])].map((p) => ['policy', p]), ...extra.map((p) => ['product', p])]);
  const said = SAYS_SKIP.test(String(body ?? ''));
  return touches.flatMap((touch) => {
    const kinds = new Set([kindOf(touch), ...places.filter(([, p]) => touchHolds(touch, p)).map(([k]) => k)]);
    if (said && isTestPath(touch.endsWith('/') ? `${touch}x.test.mjs` : touch)) kinds.add('skip');
    return [...kinds].filter((k) => k != null).map((kind) => /** @type {Trip} */ ({ kind, path: touch }));
  });
}

/**
 * #2373: the security keys a car's issue says it changes: a sentence naming the key beside a verb of change, in any
 * form (`Set`, `drops`, `changed`); a value written beside the key (`RT_AUTOPILOT=soft`) or a state (`is unset`) is no change.
 * @param {string | null | undefined} body @returns {string[]}
 */
export function keysChanged(body) {
  const sentences = String(body ?? '').split(/(?<=[.;!?])\s+|\n+/);
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp -- each key is a literal of SECURITY_KEYS
  return SECURITY_KEYS.filter((key) => sentences.some((s) => new RegExp(`\\b${key}\\b`).test(s) && CHANGE_WORD.test(s)));
}

/** #2373: whether a car's planned touches hold the product file, the system's defaults or the pin that names their release. @param {string[]} touches @param {Where} [where] */
export const holdsSettings = (touches, { prefix = systemPrefix() } = {}) => touches.some((t) => [PRODUCT_FILE, PIN_FILE, `${prefix}${DEFAULTS}`].some((f) => touchHolds(t, f)));

/** #2602: the record of check decisions a car's planned touches hold, a security change as the settings above are; null for none. @param {string[]} touches @param {{ decisions?: string | null }} [where] */
export const recordHeld = (touches, { decisions = decisionRecord() } = {}) => (decisions && touches.some((t) => touchHolds(t, decisions)) ? decisions : null);

/** #2360: a scope that predicts no trip, a value the go's plan keeps, where `none` is a row cleared. */
const NO_TRIPS = 'nothing';

/** The row's value: `kind:touch`, sorted, space-separated; `nothing` for no trip. @param {Trip[]} trips */
export const scopeValue = (trips) => [...new Set(trips.map((t) => `${t.kind}:${t.path}`))].sort().join(' ') || NO_TRIPS;

/** @param {string | null | undefined} value @returns {Trip[]} */
const scopeOf = (value) => (!value || value === NONE || value === NO_TRIPS ? [] : value.split(' ').map((e) => /** @type {Trip} */ ({ kind: /** @type {Trip['kind']} */ (e.slice(0, e.indexOf(':'))), path: e.slice(e.indexOf(':') + 1) })));

/**
 * #2167: the trips no approved prediction holds; a missing scope approves none (#2360).
 * @param {Trip[]} trips @param {{ scope: string | null | undefined }} approved
 */
export function uncovered(trips, { scope }) {
  const by = scopeOf(scope);
  return trips.filter((t) => !by.some((e) => e.kind === t.kind && touchHolds(e.path, t.path)));
}
