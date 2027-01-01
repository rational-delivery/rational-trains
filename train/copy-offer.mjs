#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/copy-offer.mjs [--root DIR]
// Prints the copy refresh proposed for the next train when the system has a newer release than the product's copy.
// 0 read (a proposal or none), 1 not read, 2 usage.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { changesBetween, compareVersions, FIRST_ARTIFACT, FLOOR, Refused, versionAt } from '../ci/copy-refresh.mjs';
import { COPY_FILE, parseRecord, SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { valueOf } from '../lib/code-host/hosts.mjs';
import { sourceCode, sourceWords } from '../lib/code-host/source.mjs';
import { repoCodes, systemRepo as systemRepoSetting } from '../lib/product.mjs';
import { movedSource, sourceMoves } from '../lib/update-migrations.mjs';
import { config as deployment } from '../lib/config.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { installationOf, productRoot } from '../lib/system-root.mjs';
import { compareReleases, RELEASE_TAG } from '../lib/release.mjs';
import { artifactFiles } from '../lib/release-names.mjs';
import { CHECK_EVERY_MS, readObject as readState } from './watch/release-check.mjs';
import { activationStop } from './ops/core/components.mjs';
import { addressFile, FIRST } from './ops/hub-address.mjs';
import { activationFile, readJson } from '../lib/files.mjs';

/** @typedef {import('./ops/core/components.mjs').Stop} Stop */

export { CHECK_EVERY_MS };
const UPDATE = 'train/update.mjs';
export const COPY_VERSION = `${SYSTEM_DIR}/VERSION`;

/** @typedef {import('../lib/code-host/source.mjs').Gh} Gh */
/** @typedef {{ state: 'complete' } | { state: 'missing' | 'draft' | 'incomplete' | 'unread', why: string }} Artifact */
/** @typedef {{ state: 'absent' } | { state: 'unsourced' } | { state: 'current', version: string, pinned?: true } | { state: 'behind', product: string, before: string, version: string, changes: number | null, breaking: number | null, source?: string, update?: true, pinned?: true }} Offer */
/** @typedef {{ state: 'copy', version: string, source: string, commit: string | null, pinned?: true } | { state: 'before-releases', source: string, commit: string }} Copy */

/** What the pin names, laid or not, else the recorded copy. A record with no x.y.z rational-trains/VERSION is a copy from before the system's own releases: rt#178 @param {string} root @returns {Copy | null} */
export function copyOf(root) {
  const held = installationOf(root);
  if (held?.kind === 'pin') return { state: 'copy', version: held.release, source: held.pin.source, commit: null, pinned: true };
  const file = path.join(root, COPY_FILE);
  if (!fs.existsSync(file)) return null;
  const { source, commit } = parseRecord(fs.readFileSync(file, 'utf8'));
  const version = versionAt(path.join(root, COPY_VERSION));
  return version ? { state: 'copy', version, source, commit } : { state: 'before-releases', source, commit };
}

/**
 * The repository whose v<x.y.z> tags are the releases; never an era record's source, whose tags are not the system's: rt#178
 * @param {{ copy: Copy, given?: string | null, systemRepo?: () => string | null }} o @returns {string}
 */
export function releaseSource({ copy, given, systemRepo = systemRepoSetting }) {
  if (given) return given;
  if (copy.state === 'copy') return copy.source;
  const own = systemRepo();
  if (own) return own;
  throw new Refused(`this copy was recorded from ${copy.source} before the system had its own releases: give --source <owner/repo>, or RT_SYSTEM_REPO in rational-trains.product.conf`);
}

/** @param {Gh} gh @param {string} source @param {string} version @returns {string} */
export function changelogAt(gh, source, version) {
  const text = valueOf(sourceCode(source, gh).fileAt('CHANGELOG.md', `v${version}`));
  if (text === null) throw new Error(`${source} has no CHANGELOG.md at v${version}`);
  return text;
}

/** The source's release versions, oldest first. @param {Gh} gh @param {string} source @returns {string[]} */
export const releasesOf = (gh, source) => valueOf(sourceCode(source, gh).tags('v')).flatMap((tag) => RELEASE_TAG.exec(tag)?.[1] ?? []).sort(compareReleases);

/** @param {Gh} gh @param {string} source @returns {string | null} */
export const latestRelease = (gh, source) => releasesOf(gh, source).at(-1) ?? null;

/** The call's own words before its message, which repeats a command's arguments. @param {unknown} error */
const saidBy = (error) => `${/** @type {any} */ (error)?.stderr ?? ''}\n${/** @type {any} */ (error)?.message ?? error}`.split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 200) ?? 'no reason given';

/**
 * The release of v`version` in `source` as an install reads it (copy-refresh.mjs's fetchRelease): published, not a draft, with
 * the files of its artifact an install checks. @param {Gh} gh @param {string} source @param {string} version @returns {Artifact}
 */
export function artifactOf(gh, source, version) {
  const tag = `v${version}`;
  const read = sourceCode(source, gh).release(tag);
  if (!read.ok) return { state: 'unread', why: `${source}'s release ${tag} was not read (${saidBy(/** @type {import('../lib/code-host/port.mjs').Refusal} */ (read).cause)})` };
  const release = read.value;
  if (!release) return { state: 'missing', why: `${source} has no release ${tag}` };
  if (release.draft) return { state: 'draft', why: `${source}'s release ${tag} is a draft` };
  const lacking = artifactFiles(version).filter((name) => !release.assets.includes(name));
  return lacking.length ? { state: 'incomplete', why: `${source}'s release ${tag} lacks its artifact's ${lacking.join(', ')}` } : { state: 'complete' };
}

/** @typedef {{ version: string, source: string, why: string }} Waiting a release the copy cannot take yet, and the source that lacks it */

/**
 * #2344: the release an update of a copy on `from` takes, `to` or else the newest of `releases`, its source's (oldest first): one
 * whose tag and artifact the source the copy names after the update (#1969's moves) holds, as the machine step and the plugin
 * read it there. Where the source stays, an artifact not read refuses nothing: the trial's fetch checks it there. `waiting`:
 * each newer release passed over, newest first. Throws where a source the update moves to is not read.
 * @param {{ gh: Gh, source: string, from: string, releases: string[], to?: string }} o @returns {{ to: string | null, waiting: Waiting[] }}
 */
export function eligibleTarget({ gh, source, from, releases, to }) {
  /** @type {Map<string, string[]>} */
  const tags = new Map([[source.toLowerCase(), releases]]);
  /** @type {Waiting[]} */
  const waiting = [];
  for (const version of releases.filter((v) => compareVersions(v, from) > 0 && (to === undefined || compareVersions(v, to) <= 0)).reverse()) {
    const after = movedSource(source, sourceMoves(from, version));
    const stays = after.toLowerCase() === source.toLowerCase();
    if (!tags.has(after.toLowerCase())) tags.set(after.toLowerCase(), releasesOf(gh, after));
    const held = !tags.get(after.toLowerCase())?.includes(version) ? { state: 'missing', why: `${after} holds no v${version}` } : compareVersions(version, FIRST_ARTIFACT) < 0 ? { state: 'complete' } : artifactOf(gh, after, version);
    if (held.state === 'complete' || (held.state === 'unread' && stays)) return { to: version, waiting };
    if (held.state === 'unread') throw new Error(/** @type {{ why: string }} */ (held).why);
    waiting.push({ version, source: after, why: /** @type {{ why: string }} */ (held).why });
  }
  return { to: null, waiting };
}

/** #2344: the factory's command that publishes a release on the public source, its author the owner's noreply address. @param {string} version */
// nosemgrep: javascript.lang.security.html-in-template-string -- plain command text for a terminal or a push, never HTML: <ID+login@…> is a placeholder
export const publishLine = (version) => `node move/publish.mjs --dry-run --tag v${version}, then node move/publish.mjs --tag v${version} --author ${sourceWords.noreply}, from the factory's checkout`;

/** @param {{ root: string, gh?: Gh, product: () => string, systemRepo?: () => string | null }} o @returns {Offer} */
export function offerOf({ root, gh, product, systemRepo = systemRepoSetting }) {
  const copy = copyOf(root);
  if (!copy) return { state: 'absent' };
  if (copy.state === 'before-releases' && !systemRepo()) return { state: 'unsourced' };
  const source = releaseSource({ copy, systemRepo });
  const before = copy.state === 'copy' ? copy.version : FLOOR;
  const latest = eligibleTarget({ gh, source, from: before, releases: releasesOf(gh, source) }).to;
  const pinned = copy.state === 'copy' && copy.pinned ? { pinned: copy.pinned } : null;
  if (!latest || compareVersions(latest, before) <= 0) return { state: 'current', version: before, ...pinned };
  const update = pinned ?? (fs.existsSync(path.join(root, SYSTEM_DIR, UPDATE)) ? { update: /** @type {const} */ (true) } : {});
  return { state: 'behind', product: product(), before, version: latest, ...countsOf(gh, source, before, latest), ...(copy.state === 'copy' ? {} : { source }), ...update };
}

/** @param {Gh} gh @param {string} source @param {string} from @param {string} to @returns {{ changes: number | null, breaking: number | null }} */
function countsOf(gh, source, from, to) {
  try {
    const entries = changesBetween(changelogAt(gh, source, to), from, to);
    return { changes: entries.reduce((n, e) => n + e.breaking.length + e.rest.length, 0), breaking: entries.reduce((n, e) => n + e.breaking.length, 0) };
  } catch {
    return { changes: null, breaking: null };
  }
}

/** @param {string} version */
const onText = (version) => (version === FLOOR ? "a copy from before the system's releases" : version);

const UNSOURCED = "a copy from before the system's releases: set RT_SYSTEM_REPO=<owner/name>";

/** What takes the release up: rt upgrade lays a pinned one by itself. @param {Extract<Offer, { state: 'behind' }>} o */
function commandOf(o) {
  if (o.pinned) return 'To update: rt upgrade';
  return o.update ? `To update: node ${SYSTEM_DIR}/${UPDATE}` : `Proposed for the next train: a copy refresh, node ${SYSTEM_DIR}/ci/copy-refresh.mjs`;
}

/** @param {{ pinned?: true }} o */
const heldAs = (o) => (o.pinned ? 'the pin' : 'the copy');

/** @param {Extract<Offer, { state: 'behind' }>} o */
export const offerText = (o) =>
  `Rational Trains ${o.version} is out; ${o.product} is on ${onText(o.before)}: ${o.changes == null ? 'its changes could not be read' : `${o.changes} change${o.changes === 1 ? '' : 's'}, ${o.breaking} breaking`}. ${commandOf(o)} --to v${o.version}${o.source ? ` --source ${o.source}` : ''}`;

/** @returns {string} the product's own repository code, else its repository's name */
function productName() {
  try {
    const own = [...repoCodes()].find(([, repo]) => repo === '.')?.[0];
    return own ? own.toUpperCase() : deployment().repoName;
  } catch {
    return 'the product';
  }
}

/** @typedef {(message: string, about?: { kind?: string, severity?: 'info' | 'warn' | 'action' }) => boolean | null} Notify */
/** @typedef {{ from: string | null, to: string | null }} HopAsk */
/** @typedef {Pick<import('./update-changes.mjs').Hop, 'from' | 'to' | 'current' | 'you'>} HopRead */

/** @param {unknown} error */
const firstOf = (error) => String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160);

/**
 * #2210: the notice of a failed activation: its reason whole and each command on a line, then the hop's other steps, then the
 * upgrade screen. @param {Stop} stop @param {HopRead | string | null} hop a hop, or why it was not read @param {string | null} screen
 */
function activationText(stop, hop, screen) {
  const rest = typeof hop === 'object' && hop ? hop.you.filter((s) => !s.command || !stop.commands.includes(s.command)) : [];
  const then =
    typeof hop === 'string'
      ? [`The rest of the upgrade could not be read: ${hop}`]
      : hop && rest.length
        ? [`Then the rest of the upgrade ${hop.from} → ${hop.to}:`, ...rest.map((s) => `- ${s.text}${s.command ? `: ${s.command}` : ''}`)]
        : hop
          ? [`Nothing else of the upgrade ${hop.from} → ${hop.to} waits on you.`]
          : [];
  return [
    `Rational Trains ${stop.version ?? 'the new release'}: its activation failed at its step ${stop.step ?? 'unknown'}; ${stop.unfinished ? 'this machine is between two releases' : 'the release before it stays installed'}, and each tick tries again.`,
    ...stop.lines,
    ...(stop.commands.length ? ['Run:', ...stop.commands] : []),
    ...then,
    screen ? `The upgrade screen: ${screen}` : 'The upgrade screen is in the Factory Center, whose hub does not answer here.',
  ].join('\n');
}

/**
 * #2210: a failed activation is told once per incident (Stop's key), on the system's own deployment as on a copy, whatever the
 * release offer said; a success forgets it, so the next failure is told. Every tick, never a throw.
 * @param {{ activation: any, state: string, notify: Notify, now: Date, dry: boolean, hop?: ((ask: HopAsk) => HopRead) | null, screen?: string | null }} o
 * @returns {string | null}
 */
function activationStep({ activation, state, notify, now, dry, hop = null, screen = null }) {
  const stop = activationStop(activation);
  const told = readState(state).activationNotice ?? null;
  if (!stop || told?.key === stop.key) {
    if (!stop && told && !dry) remember(state, { activationNotice: null });
    return null;
  }
  const v = stop.version ?? 'the new release';
  if (dry) return `would tell the failed activation of ${v}: one push`;
  /** @type {HopRead | string | null} */
  let read = null;
  try {
    read = hop ? hop({ from: typeof activation?.version === 'string' ? activation.version : null, to: stop.version }) : null;
  } catch (error) {
    read = firstOf(error);
  }
  const sent = notify(activationText(stop, read, screen), { kind: 'activation', severity: 'action' });
  if (sent === false) return `the failed activation of ${v} reached no push channel; the next tick tries again`;
  remember(state, { activationNotice: { key: stop.key, at: now.toISOString() } });
  return sent === null ? `the failed activation of ${v} not pushed: push is turned off` : `TOLD the failed activation of ${v}: one push`;
}

/** @param {string} state @param {Record<string, unknown>} part */
function remember(state, part) {
  try {
    fs.mkdirSync(path.dirname(state), { recursive: true });
    fs.writeFileSync(state, JSON.stringify({ ...readState(state), ...part }));
  } catch {
    // Unremembered: read again at the next tick, noisy and never silent.
  }
}

/** #2210: this deployment's upgrade screen on the hub the machine's address file names; null where it names none. @param {string} home @param {string | null} deployment */
function upgradeScreen(home, deployment) {
  const url = readJson(addressFile(home), null)?.url;
  return typeof url === 'string' ? `${url}d/${encodeURIComponent(deployment || FIRST)}/#upgrade` : null;
}

/**
 * The tick's step: a failed activation told (#2210), then the release offer, at most one read a day, one push per version;
 * never a throw. `home` and `deployment` find the activation's record and the hub; `activation` and `screen` stand in for them;
 * `offer` false: the failure alone, under the health check's hold.
 * @param {{ root: string, gh: Gh, notify: Notify, state: string, now: Date, dry: boolean, product?: () => string, home?: string, deployment?: string | null, offer?: boolean, activation?: any, hop?: ((ask: HopAsk) => HopRead) | null, screen?: string | null }} o
 * @returns {string | null}
 */
export function offerStep({ root, gh, notify, state, now, dry, product = productName, home, deployment = null, offer = true, activation = home ? readJson(activationFile(home, deployment), null) : null, hop = null, screen = home ? upgradeScreen(home, deployment) : null }) {
  const told = activationStep({ activation, state, notify, now, dry, hop, screen });
  const offered = offer ? releaseOffer({ root, gh, notify, state, now, dry, product }) : null;
  return [told, offered].filter(Boolean).join('; ') || null;
}

/** @param {{ root: string, gh: Gh, notify: Notify, state: string, now: Date, dry: boolean, product: () => string }} o @returns {string | null} */
function releaseOffer({ root, gh, notify, state, now, dry, product }) {
  const last = readState(state).copyOffer ?? {};
  if (now.getTime() - Date.parse(last.checkedAt) < CHECK_EVERY_MS) return null;
  let offered = last.offered ?? null;
  let line = null;
  try {
    const offer = offerOf({ root, gh, product });
    if (offer.state === 'absent') return null;
    if (offer.state === 'unsourced') line = `copy offer not read (${UNSOURCED})`;
    if (offer.state === 'behind' && !(offered && compareVersions(offer.version, offered) <= 0)) {
      if (dry) return `would propose Rational Trains ${offer.version} (${heldAs(offer)} is on ${onText(offer.before)}): one push`;
      const sent = notify(offerText(offer));
      if (sent === null) {
        offered = offer.version;
        line = `copy offer of ${offer.version} not pushed: push is turned off`;
      } else if (sent) {
        offered = offer.version;
        line = `PROPOSED Rational Trains ${offer.version} to ${offer.product} (on ${onText(offer.before)}): one push`;
      } else line = `copy offer of ${offer.version} reached no push channel; tomorrow's read tries again`;
    }
  } catch (error) {
    line = `copy offer not read (${firstOf(error)})`;
  }
  if (dry) return line;
  remember(state, { copyOffer: { checkedAt: now.toISOString(), offered } });
  return line;
}

if (isMain(import.meta.url)) {
  /** @type {{ root?: string }} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { root: { type: 'string' } } }));
  } catch {
    console.error('node rational-trains/train/copy-offer.mjs [--root DIR]');
    process.exit(2);
  }
  try {
    const offer = offerOf({ root: a.root ? path.resolve(a.root) : productRoot(), product: productName });
    if (offer.state === 'absent') console.log(`copy offer: none (no ${PIN_FILE} and no ${COPY_FILE}: the system is not a copy here)`);
    else if (offer.state === 'unsourced') console.log(`copy offer: not read (${UNSOURCED})`);
    else if (offer.state === 'current') console.log(`copy offer: none (${heldAs(offer)} is on ${offer.version}, the system's latest release)`);
    else console.log(`copy offer: ${offerText(offer)}`);
  } catch (error) {
    console.log(`copy offer: not read (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0]})`);
    process.exit(1);
  }
}
