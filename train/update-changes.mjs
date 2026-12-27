#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/update-changes.mjs [--to v<version>] [--from v<version>] [--source <owner/repo>] [--all | --hop [--json]] [--root DIR]
// Prints where a product's copy of the system stands (at the system's own root, this machine's deployment of it): installed,
// latest, target and every change between, breaking first; --hop, the same as one hop: what you do, what the system does, what's new.
// 0 read, 1 not read (gh or the network), 2 usage or refused. It writes nothing.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../cloud-reviewer/lib/main.mjs';
import { changesBetween, compareVersions, FIRST_ARTIFACT, FLOOR, Refused, SOURCE, TAG } from '../ci/copy-refresh.mjs';
import { COPY_FILE, SYSTEM_DIR } from '../ci/copy-integrity.mjs';
import { systemFolderOf } from '../ci/system-smoke.mjs';
import { deploymentOf, dispatcherWorktree } from '../lib/files.mjs';
import { googleCloudOff, loadSettings, ownVersion, parseRemote, primaryCheckout, PRODUCT_FILE } from '../lib/settings.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { noProduct, productGiven, productRoot } from '../lib/system-root.mjs';
import { due, ledgerFile, movedSource, readLedger, sourceMoves } from '../lib/update-migrations.mjs';
import { ghText } from '../quality/gh.mjs';
import { changelogAt, copyOf, eligibleTarget, offerStep, publishLine, releasesOf, releaseSource } from './copy-offer.mjs';
import { isHealthHold } from './dispatch-pause.mjs';
import { copyText } from './ops/core/components.mjs';

export { releaseSource };

const USAGE = 'node rational-trains/train/update-changes.mjs [--to v<version>] [--from v<version>] [--source <owner/repo>] [--all | --hop [--json]] [--root DIR]';
export const MARKDOWN_CAP = 60_000;
/** #953: the bridge, the oldest release a rollback goes back to, whose controller prepares a candidate and reads the newer settings. */
export const ROLLBACK_FLOOR = '0.7.24';

/** @typedef {import('./copy-offer.mjs').Copy} Copy */
/** @typedef {import('./copy-offer.mjs').Gh} Gh */
/** @typedef {{ version: string, line: string }} Change */
/** @typedef {{ releases: string[], breaking: Change[], rest: Change[] }} Changes */
/** @typedef {{ state: 'own', version: string | null, read: string }} Own the system's own checkout: the release this machine runs of it, and where that was read */
/** @typedef {{ copy: Copy | Own, source: string, from: string, to: string, latest: string | null, current: boolean, down: boolean, changes: Changes, releases: string[], waiting?: import('./copy-offer.mjs').Waiting[] }} Stand  down: a rollback (#953); releases: the source's, oldest first; waiting: #2344 */

/** The system at the root, in no product's folder: the factory's own checkout, or a fixture of it (#949). @param {string} root */
export const ownRepository = (root) => systemFolderOf(root) === '' && ![PIN_FILE, COPY_FILE, PRODUCT_FILE].some((f) => fs.existsSync(path.join(path.dirname(path.resolve(root)), f)));

/** The product this code serves; refused where an installed release is given none (#2668). */
const ownProduct = () => {
  if (!productGiven()) throw new Refused(noProduct());
  return productRoot();
};

/**
 * `--root` for a tool that writes in the checkout: an installed release takes any product; every other copy only the one that
 * holds it, whose settings its modules have loaded (#2668). @param {string | undefined} given @returns {string}
 */
export function rootAsked(given) {
  if (given !== undefined && !fs.existsSync(given)) throw new Refused(`--root ${given}: no such folder`);
  const root = ownProduct();
  if (given !== undefined && fs.realpathSync(given) !== root) throw new Refused(`--root ${given} is not ${root}, the checkout this copy serves: run that product's own copy, or an installed release`);
  return root;
}

/** @param {string} root @returns {{ state: 'absent' } | { state: 'own' } | Copy} */
export function installedCopy(root) {
  if (ownRepository(root)) return { state: 'own' };
  return copyOf(root) ?? { state: 'absent' };
}

/**
 * The release the activation runs here, its dispatcher's worktree's, else the one the machine step last migrated to (#949).
 * @param {{ root: string, home: string, deployment: string | null, env: NodeJS.ProcessEnv }} o @returns {Own}
 */
function ownInstalled({ root, home, deployment, env }) {
  const wt = env.DISPATCH_WORKTREE || dispatcherWorktree(env.DISPATCH_CHECKOUT || (primaryCheckout(root) ?? root), deployment);
  const running = fs.existsSync(wt) ? ownVersion(path.join(wt, systemFolderOf(wt), 'VERSION')) : null;
  if (running) return { state: 'own', version: running, read: `run by ${wt}` };
  const migrated = readLedger(ledgerFile(home, deployment)).migrated ?? null;
  return { state: 'own', version: migrated, read: migrated ? 'migrated here, no dispatcher worktree' : 'no deployment on this machine' };
}

/** As configured where an insteadOf rewrites the URL to a path, as update.mjs's productRepo reads it. @param {string} root @returns {string | null} owner/name */
function originOf(root) {
  for (const args of [['remote', 'get-url', 'origin'], ['config', '--get', 'remote.origin.url']]) {
    const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined } });
    const remote = r.status === 0 ? parseRemote(r.stdout) : null;
    if (remote) return `${remote.owner}/${remote.name}`;
  }
  return null;
}

/** @param {string} changelog @param {string} from @param {string} to @returns {Changes} */
export function cumulativeChanges(changelog, from, to) {
  const entries = changesBetween(changelog, from, to);
  /** @param {'breaking' | 'rest'} kind */
  const of = (kind) => entries.flatMap((e) => e[kind].map((line) => ({ version: e.version, line })));
  return { releases: entries.map((e) => e.version), breaking: of('breaking'), rest: of('rest') };
}

/**
 * #1969: a copy's source for a rollback below a source move, the one that move left, unless `given` names one; else it is kept.
 * @param {string} source @param {{ copy: Copy, to?: string, back: boolean, given?: string }} o
 */
function backAcross(source, { copy, to, back, given }) {
  if (given || !back || copy.state !== 'copy' || to === undefined || compareVersions(to, copy.version) >= 0) return source;
  return movedSource(source, sourceMoves(copy.version, to));
}

/**
 * At the system's own root (#949) the releases are its origin's tags, and what is installed is this machine's deployment.
 * `back`: a `to` below what is installed is a rollback (#953), else it reads as nothing to update; one below a source move goes
 * through the source the move left, unless `source` names one (#1969). `from` stands in for what is installed (#2208).
 * @param {{ root: string, gh: Gh, to?: string, from?: string, back?: boolean, source?: string, systemRepo?: () => string | null, home?: string, deployment?: string | null, env?: NodeJS.ProcessEnv }} o
 * @returns {Stand}
 */
export function whereItStands({ root, gh, to, from: given, back = true, source, systemRepo, home, deployment, env = process.env }) {
  const found = installedCopy(root);
  if (found.state === 'absent') throw new Refused(`no ${PIN_FILE} and no ${COPY_FILE} under ${root}: nothing is installed to update (a first copy is copy-refresh.mjs --to v<version> --source <owner/repo>)`);
  const copy = found.state === 'own' ? ownInstalled({ root, home: home ?? (env.HOME || os.homedir()), deployment: deployment === undefined ? deploymentOf(env, root) : deployment, env }) : found;
  const src = copy.state === 'own' ? (source ?? originOf(root)) : backAcross(releaseSource({ copy, given: source, ...(systemRepo ? { systemRepo } : {}) }), { copy, to, back, given: source });
  if (!src) throw new Refused(`${root}'s origin names no GitHub repository, whose release tags it moves to: give --source <owner/repo>`);
  const releases = releasesOf(gh, src);
  const latest = releases.at(-1) ?? null;
  const asked = to ?? latest;
  if (!asked) throw new Error(`${src} has no v<x.y.z> release tag`);
  const from = given ?? installedVersion(copy);
  const down = rollback(from, back ? to : undefined, releases);
  published(asked, from, releases, src);
  const pick = forward(copy, down, asked, from) ? targetOf({ gh, source: src, from, releases, to, asked }) : { to: asked, waiting: [] };
  const target = pick.to;
  const behind = compareVersions(target, from) > 0;
  return { copy, source: src, from, to: target, latest, current: !down && !behind, down, changes: cumulativeChanges(behind ? changelogAt(gh, src, target) : '', from, target), releases, waiting: pick.waiting };
}

/** A copy's update to a release ahead, the one whose target #2344 checks. @param {Copy | Own} copy @param {boolean} down @param {string} asked @param {string} from */
const forward = (copy, down, asked, from) => copy.state !== 'own' && !down && compareVersions(asked, from) > 0;

/** The copy stays where it is when no release ahead is published where it would read it. @param {Parameters<typeof eligibleTarget>[0] & { asked: string }} o */
function targetOf({ asked, ...o }) {
  const pick = eligibleTarget(o);
  if (o.to !== undefined && pick.to !== asked) throw new Refused(unpublished(asked, o.from, pick));
  return { to: pick.to ?? o.from, waiting: pick.waiting };
}

/** #2344: a `--to` the source the copy names after the update lacks. @param {string} to @param {string} from @param {ReturnType<typeof eligibleTarget>} pick */
function unpublished(to, from, pick) {
  const [missing] = pick.waiting;
  const instead = pick.to ? `the newest release it holds for this copy is v${pick.to} (node ${SYSTEM_DIR}/train/update.mjs --to v${pick.to})` : `it holds no release after ${from} for this copy yet`;
  return `v${to} is not published in ${missing.source}, the source the copy names after this update (${missing.why}): nothing was changed; ${instead}. To publish v${to} there: ${publishLine(to)}`;
}

/** @param {Copy | Own} copy */
const installedVersion = (copy) => (copy.state === 'before-releases' ? FLOOR : (copy.version ?? FLOOR));

/** #2208: a target ahead that the source never published is refused, never named to install. @param {string} target @param {string} from @param {string[]} releases @param {string} src */
function published(target, from, releases, src) {
  if (compareVersions(target, from) <= 0 || releases.includes(target)) return;
  const after = releases.filter((v) => compareVersions(v, from) > 0).map((v) => `v${v}`);
  throw new Refused(`v${target} is no release ${src} published, so nothing installs it: its releases after ${from} are ${after.join(', ') || 'none'}`);
}

/**
 * #953: whether `to` rolls `from` back, refused before anything changes unless back one release, to one with an artifact
 * and the bridge's controller. @param {string} from @param {string | undefined} to @param {string[]} releases oldest first
 */
function rollback(from, to, releases) {
  if (to === undefined || compareVersions(to, from) >= 0) return false;
  const previous = releases.filter((v) => compareVersions(v, from) < 0).at(-1);
  const no = `a rollback goes back one release, the one before ${from}${previous ? `, v${previous}` : ''}, and no further than v${ROLLBACK_FLOOR}; nothing was changed`;
  if (compareVersions(to, FIRST_ARTIFACT) < 0) throw new Refused(`v${to} has no artifact to lay, as no release before v${FIRST_ARTIFACT} has: ${no}`);
  if (compareVersions(to, ROLLBACK_FLOOR) < 0) throw new Refused(`v${to} is older than the bridge, v${ROLLBACK_FLOOR}, whose controller a rollback hands the machine to: ${no}`);
  if (to !== previous) throw new Refused(`v${to} is not the release before ${from}: ${no}`);
  return true;
}

/** @param {Stand} s */
const installed = (s) => (s.copy.state === 'copy' ? s.copy.version : s.copy.state === 'own' ? `${s.copy.version ?? 'nothing'} (${s.copy.read})` : `before the system's releases (recorded from ${s.copy.source})`);

/** @param {Stand} s */
const headOf = (s) => `installed ${installed(s)}; latest ${s.latest ?? 'none'}; target ${s.to} (${s.source})`;

/** @param {Stand} s */
const rollbackLine = (s) => `A rollback to ${s.to}, the release before ${s.from}: ${s.from}'s changes leave with it, the settings its migrations rewrote are put back`;

/** @param {string[]} lines @param {string} none */
const orNone = (lines, none) => (lines.length ? lines : [none]);

/** @param {Copy | Own} copy */
const standing = (copy) => (copy.state === 'own' ? 'this deployment is' : copy.state === 'copy' && copy.pinned ? 'the pin is' : 'the copy is');

/** @param {Stand} stand @param {{ all?: boolean, ctx?: HopContext }} [o] @returns {string[]} */
export function standLines(stand, { all = false, ctx } = {}) {
  const { rest, releases } = stand.changes;
  const waiting = (stand.waiting ?? []).map((w) => `Not published yet where the copy would read it: v${w.version} (${w.why}); ${publishLine(w.version)}`);
  if (stand.current) return [headOf(stand), `Nothing to update: ${standing(stand.copy)} on ${stand.to} or later${waiting.length ? ' of the releases it can take' : ''}`, ...waiting];
  if (stand.down) return [headOf(stand), rollbackLine(stand)];
  const restLines = all
    ? rest.map((c) => `  ${c.version} ${c.line}`)
    : releases.flatMap((v) => {
        const n = rest.filter((c) => c.version === v).length;
        return n ? [`  ${v}: ${n} change${n === 1 ? '' : 's'}`] : [];
      });
  const { actions, changed } = breakingOf(stand, ctx);
  return [
    headOf(stand),
    ...waiting,
    'Needs your action first',
    ...orNone(actions.map((a) => `  ${a}`), '  none'),
    'What changed: breaking, oldest first',
    ...orNone(changed.map((c) => `  ${c.version} ${c.line}`), '  none'),
    `The rest, oldest first (${releases.length} release${releases.length === 1 ? '' : 's'})`,
    ...orNone(restLines, '  none'),
  ];
}

/** A bare `#N`, not `ratio#N`, `owner/repo#N` or `&#N;`. */
const BARE_REF = /(^|[^\w/#&])#(\d+)\b/g;

/** The changes as a product's CHANGELOG bullets, breaking first; each bare `#N` is the system's, so it reads `<source>#N`. @param {Changes} changes @param {string} source @returns {string[]} */
export function changelogBullets(changes, source) {
  /** @param {Change} c @param {string} kind */
  const bullet = (c, kind) => `- **${c.version}${kind}** ${c.line.replace(/^- /, '').replace(BARE_REF, `$1${source}#$2`)}`;
  return [...changes.breaking.map((c) => bullet(c, ', breaking')), ...changes.rest.map((c) => bullet(c, ''))];
}

/** @param {Stand} stand @param {number} [cap] @param {HopContext} [ctx] @returns {string} */
export function changesMarkdown(stand, cap = MARKDOWN_CAP, ctx = undefined) {
  /** @param {Change} c */
  const bullet = (c) => `- **${c.version}** ${c.line.replace(/^- /, '')}`;
  const { rest } = stand.changes;
  const head = `**Installed:** ${installed(stand)} · **Latest:** ${stand.latest ?? 'none'} · **Target:** ${stand.to} (\`${stand.source}\`)`;
  if (stand.down) return `${head}\n\n${rollbackLine(stand)}.\n`;
  const { actions, changed } = breakingOf(stand, ctx);
  const lines = [
    head,
    '',
    '### Needs your action first',
    '',
    ...orNone(actions.map((a) => `- ${a}`), 'None.'),
    '',
    '### What changed: breaking, oldest first',
    '',
    ...orNone(changed.map(bullet), 'None.'),
    '',
    '### The rest, oldest first',
    '',
    ...orNone(rest.map(bullet), 'None.'),
  ];
  let out = '';
  for (const [i, line] of lines.entries()) {
    const more = lines.slice(i).filter((l) => l.startsWith('- ')).length;
    if (out.length + line.length + 1 > cap - 40) return `${out}\n… and ${more} more\n`;
    out += `${line}\n`;
  }
  return out;
}

/** @typedef {'you' | 'system' | 'new'} HopKind */
/** @typedef {'cloud' | 'local' | 'own' | 'copy'} Applies */
/**
 * @typedef {{ version: string, match: string, id: string, kind: HopKind, text?: string, handler?: string, applies?: readonly Applies[], replaces?: string[], removes?: string[] }} HopNote
 *   one reviewed changelog line: `match` a part of it in `version`'s entry; a later note of the same id takes its place
 * @typedef {{ system: string, cloud: boolean | null, source?: string }} HopContext  system: the system's folder, '' or 'rational-trains/'; cloud null: unread; source: the one --source gave
 * @typedef {{ id: string, version: string, kind: HopKind, text: string, breaking: boolean, handler?: string, applies?: readonly Applies[], replaces?: string[], removes?: string[] }} Fact
 * @typedef {{ id: string, text: string, command: string | null, button: boolean, argv?: string[] }} Step  argv: a button's words, which command quotes
 * @typedef {{ source: string, from: string, to: string, latest: string | null, current: boolean, releases: string[], unpublished: number, you: Step[], system: { id: string, text: string }[], new: { id: string, text: string, breaking: boolean }[], more: number, changelog: string }} Hop
 */

export const NEW_CAP = 15;

/**
 * The steps the hub may run as a button, by id, each its words in the primary checkout: never a changelog line's own words,
 * never words split from copy text (#2417). @type {Readonly<Record<string, (c: HopContext & { to: string }) => string[]>>}
 */
export const HOP_HANDLERS = Object.freeze({
  update: (c) => ['node', `${c.system}train/update.mjs`, '--to', `v${c.to}`, ...(c.source ? ['--source', c.source] : [])],
  upgrade: (c) => ['rt', 'upgrade', '--to', `v${c.to}`],
  'journal-tables': (c) => ['bash', `${c.system}quality/setup.sh`, '--tables'],
  'journal-views': (c) => ['bash', `${c.system}quality/setup.sh`, '--views'],
});

const TABLES = /** @type {const} */ ({ id: 'journal-tables', kind: 'you', handler: 'journal-tables', applies: ['cloud'], text: "Once Finish update has brought the release here, run this to add the journal's new tables and columns (BigQuery), before its views" });
const VIEWS = /** @type {const} */ ({ id: 'journal-views', kind: 'you', handler: 'journal-views', applies: ['cloud'], text: "Once Finish update has brought the release here, and after the tables step where there is one, run this to lay the journal's new and changed views (BigQuery)" });

/**
 * #2208, #2541: every breaking line from 0.8.0 on, and the later lines a hop folds into one of their steps. `you` only for a step every
 * deployment of its kind takes; a step only some take is `new`, its condition in its words. The release refuses a breaking line with none.
 * @type {readonly HopNote[]}
 */
export const HOP_NOTES = Object.freeze([
  { version: '0.8.0', match: 'Five new project settings, registered', id: 'settings-registered-2001', kind: 'new' },
  { version: '0.8.0', match: 'The 0.8.0 update writes them into the product file', id: 'settings', kind: 'system' },
  { version: '0.8.0', match: 'Two repositories, two names', id: 'two-repositories-1969', kind: 'new' },
  { version: '0.8.0', match: 'An installed copy moves by its update', id: 'source', kind: 'system', applies: ['copy'] },
  { version: '0.8.0', match: '`RT_SYSTEM_REPO` unset is the public source', id: 'system-repo-public-1969', kind: 'new' },
  { version: '0.8.0', match: "The new installation's first copy and its plugin", id: 'first-copy-public-1969', kind: 'new' },
  { version: '0.8.0', match: "The car's own issue beside `pr`", ...TABLES },
  { version: '0.8.0', match: 'The billing export is a setting', id: 'billing-export-1986', kind: 'new' },
  { version: '0.8.0', match: 'The installer always makes both views', id: 'both-views-1986', kind: 'new' },
  { version: '0.8.0', match: "The first product's policy dates are the deployment's rows", ...TABLES },
  { version: '0.8.0', match: "The views' self-check takes the deployment's time zone", id: 'views-zone-1986', kind: 'new' },
  { version: '0.8.0', match: "The owner's manual steps at the release", ...TABLES },
  { version: '0.8.0', match: "The owner's manual steps at the release", ...VIEWS },
  { version: '0.8.0', match: "The car's identity in the journal's views", ...VIEWS },
  { version: '0.8.1', match: "An owner's ruling on a locked test", id: 'locked-test-ruling-2090', kind: 'new' },
  { version: '0.8.1', match: 'A wait on something outside the train', id: 'wait-block-2106', kind: 'new' },
  { version: '0.8.1', match: 'the new journal table `read_refusals`', ...TABLES },
  { version: '0.8.1', match: 'the view goes out with `bash rational-trains/quality/setup.sh --views', ...VIEWS },
  { version: '0.8.3', match: 'Who ticks the go boxes', id: 'go-boxes-2141', kind: 'new' },
  { version: '0.8.3', match: 'A changed plan is grilled again', id: 'grill-again-2141', kind: 'new' },
  { version: '0.8.3', match: 'Over the cap is `large`', id: 'split-cap-2141', kind: 'new' },
  { version: '0.8.3', match: 'The Authority answers it', id: 'authority-fix-cars-2203', kind: 'new' },
  { version: '0.8.4', match: 'The update adds a pointer line to `AGENTS.md`', id: 'agents-pointer-2139', kind: 'system' },
  { version: '0.8.4', match: "The update adds the factory's allow rules", id: 'allow-rules-2156', kind: 'system' },
  { version: '0.8.5', match: 'A health finding the owner has read can be closed', id: 'finding-close-2207', kind: 'new' },
  { version: '0.8.5', match: 'A closed finding comes back when it changes', id: 'finding-back-2207', kind: 'new' },
  { version: '0.8.5', match: 'Show closed lists the closed findings', id: 'finding-list-2207', kind: 'new' },
  { version: '0.8.5', match: "the activation's machine step makes `finding_actions`", ...TABLES },
  { version: '0.8.5', match: "`full` is the autopilot's default", id: 'autopilot-full-2373', kind: 'new', text: "`full` is the autopilot's default (#2373): only to keep every tripwire trip held, write `RT_AUTOPILOT=soft` in `rational-trains.product.conf`" },
  { version: '0.8.5', match: 'A mode that cannot be read is `soft`', id: 'autopilot-unread-2373', kind: 'new' },
  { version: '0.8.5', match: 'The lane brief names the mode at the train branch', id: 'autopilot-brief-2373', kind: 'new' },
  { version: '0.8.5', match: 'The make-up lint predicts a security change', id: 'autopilot-lint-2373', kind: 'new' },
  { version: '0.8.6', match: "The run's record names where it ran", ...TABLES },
  { version: '0.8.6', match: "The run's record names where it ran", ...VIEWS },
  { version: '0.8.6', match: "An image run's `node_version` is the image's", id: 'image-node-2168', kind: 'new' },
  { version: '0.8.6', match: '`RT_LOCAL_RUNNER=image` with no docker or podman answering stops', id: 'image-stops-2168', kind: 'new' },
  { version: '0.8.6', match: 'A deployment that relied on the silent fallback', id: 'image-host-2168', kind: 'new', text: 'Only where `RT_LOCAL_RUNNER=image` relied on falling back to the host (#2168): write `RT_LOCAL_RUNNER=image,host` there to keep it' },
  { version: '0.8.6', match: "The car report's test line names the runner", id: 'report-runner-2168', kind: 'new' },
  { version: '0.8.6', match: 'A rollback below 0.8.6 bridges `image,host`', id: 'rollback-image-2168', kind: 'new' },
  { version: '0.8.6', match: 'The nightly runs go through the test executor', id: 'nightly-executor-2237', kind: 'new' },
  { version: '0.8.6', match: 'The mutation run reads the LCOV of its own commit', id: 'mutation-lcov-2237', kind: 'new' },
  { version: '0.8.6', match: "The update moves an installed nightly schedule to the executor's", id: 'machine:nightly-schedule', kind: 'system' },
  { version: '0.8.6', match: 'The nightly builds pull the runner from `RT_RUNNER_REGISTRY`', id: 'nightly-registry-2231', kind: 'new' },
  { version: '0.8.6', match: 'The update moves the nightly schedule by itself', id: 'machine:nightly-schedule', kind: 'system' },
  { version: '0.8.7', match: "The conductor's answer to the owner's message is read back", id: 'reply-read-2271', kind: 'new' },
  { version: '0.8.7', match: 'A reply has its own file and journal identity', id: 'reply-identity-2271', kind: 'new', text: "A reply to an owner's message has its own file and journal identity (#2271)" },
  { version: '0.8.7', match: 'The journal changes', ...TABLES },
  { version: '0.8.7', match: 'The journal changes', ...VIEWS },
  { version: '0.8.8.1', match: "`v_railgun` reads a Codex car's effort", ...VIEWS },
  { version: '0.8.8.1', match: 'A Codex developer is shown as Codex', id: 'codex-roles-2600', kind: 'new' },
  { version: '0.8.8.1', match: "`car_facts` keeps a car's turns", id: 'car-facts-turns-2600', kind: 'new' },
  { version: '0.8.8.1', match: 'The journal keeps why a car got no locked test', ...TABLES },
  { version: '0.8.8.1', match: 'The journal keeps why a car got no locked test', ...VIEWS },
  { version: '0.8.8.1', match: "An empty arm of the locked tests' A/B is said", id: 'empty-arm-2598', kind: 'new' },
  { version: '0.8.8.1', match: 'A train no longer starts with a check off and no owner decision', id: 'checks-off-hold-2602', kind: 'you', text: 'Once Finish update has brought the release here, run the deployment check (`node rational-trains/train/deployment.mjs --check`): a train no longer starts with a check off and no owner decision, so switch each check it lists on, or record your decision on it (#2602)' },
  { version: '0.8.8.1', match: 'The checks off are read from what runs', id: 'checks-off-list-2602', kind: 'new' },
  { version: '0.8.8.1', match: "The owner's decision to leave a check off is a record", id: 'check-decisions-2602', kind: 'new' },
  { version: '0.8.8.1', match: 'A Rational Trains release counts as in production once it is published', ...VIEWS },
]);

/** @type {Readonly<Record<string, string>>} */
const MACHINE_WORDS = Object.freeze({
  'machine-names': "the machine's folders take their rt-* names",
  'tw-refresh': "tw takes the release's copy",
  'journal-pull': "the journal's pull is laid at RT_JOURNAL_PULL_MIN's cadence",
  'history-redact': "the update ledger's old records are redacted",
  'push-guard': "the push guard is laid in the primary checkout's hooks",
  'factory-hub': "the Factory Center hub runs as the machine's service",
  'dispatcher-lock': "the dispatcher's worktree is locked against removal",
  'nightly-schedule': "the nightly schedule follows the test executor",
});

/** A changelog line in a few words: its bold title and first issue. @param {string} line */
export function shortOf(line) {
  const body = line.replace(/^- /, '');
  const m = /^\*\*(.+?)\*\*\s*(?:\((#\d+)[^)]*\))?/.exec(body);
  if (m) return m[2] ? `${m[1]} (${m[2]})` : m[1];
  const first = body.split(/(?<=[.:;])\s/)[0];
  return first.length > 140 ? `${first.slice(0, 139)}…` : first;
}

/** @param {string[]} names */
const named = (names) => (names.length > 6 ? `${names.length} settings` : names.join(', '));

/** The update's own steps over the hop, from its migrations' catalogue. @param {Stand} stand @returns {Fact[]} */
function migrationFacts(stand) {
  const list = due(stand.from, stand.to);
  const s = (/** @type {keyof import('../lib/update-migrations.mjs').SettingsChange} */ k) => [...new Set(list.flatMap((m) => /** @type {unknown[]} */ (m.settings[k] ?? [])))];
  const parts = [
    [s('renamed').map((p) => /** @type {string[]} */ (p).join(' → ')), 'renamed'],
    [[...s('kept'), ...s('wanted')].map((p) => /** @type {string[]} */ (p)[0]), 'written where unset'],
    [s('values').map((p) => /** @type {string[]} */ (p)[0]), 'rewritten'],
    [s('moved'), 'moved into the product file'],
    [s('dropped').map((p) => /** @type {string[]} */ (p)[0]), 'a repeated machine line taken out'],
    [s('removed'), 'removed'],
    [s('opened'), 'the product file may set'],
  ].flatMap(([names, what]) => (names.length ? [`${what}: ${named(/** @type {string[]} */ ([...new Set(names)]))}`] : []));
  /** @param {string} id @param {string} text @returns {Fact} */
  const fact = (id, text) => ({ id, version: stand.to, kind: 'system', text, breaking: false });
  const was = stand.copy.state === 'own' ? null : stand.copy.source;
  const now = was && movedSource(was, sourceMoves(stand.from, stand.to));
  return [
    ...(parts.length ? [fact('settings', `The update's settings step: ${parts.join('; ')}`)] : []),
    ...(was && now !== was ? [{ ...fact('source', `The copy's record and its plugin's marketplace move from ${was} to ${now}`), applies: /** @type {Applies[]} */ (['copy']) }] : []),
    ...[...new Set(list.flatMap((m) => m.machine))].map((step) => fact(`machine:${step}`, `The machine step: ${MACHINE_WORDS[step] ?? step}`)),
  ];
}

/** #2541: the reviewed notes of a changelog line, none where nobody classified it: the one reader of the hop, the update's summary and the release's check. @param {Change} change @param {readonly HopNote[]} [notes] */
export const notesOn = ({ version, line }, notes = HOP_NOTES) => notes.filter((n) => n.version === version && line.includes(n.match));

/** Each line of the hop, oldest release first and its breaking lines first, as its reviewed notes say, else as it reads. @param {Changes} changes @param {readonly HopNote[]} notes @returns {Fact[]} */
function changelogFacts(changes, notes) {
  const lines = [...changes.breaking.map((c) => ({ ...c, breaking: true })), ...changes.rest.map((c) => ({ ...c, breaking: false }))];
  return changes.releases.flatMap((version) =>
    lines
      .filter((c) => c.version === version)
      .flatMap(({ line, breaking }) => {
        const matched = notesOn({ version, line }, notes);
        if (matched.length) return matched.map((n) => ({ ...n, text: n.text ?? shortOf(line), breaking }));
        const id = `changelog:${createHash('sha1').update(line).digest('hex').slice(0, 10)}`;
        return [{ id, version, kind: /** @type {HopKind} */ ('new'), text: shortOf(line), breaking }];
      }),
  );
}

/** One fact per id, the latest's words in the first's place; a replaced one goes, a removed one takes its removal with it. @param {Fact[]} facts */
function merged(facts) {
  /** @type {Map<string, Fact>} */
  const by = new Map();
  for (const f of facts) {
    for (const id of f.replaces ?? []) by.delete(id);
    const gone = (f.removes ?? []).filter((id) => by.delete(id));
    if (!gone.length) by.set(f.id, f);
  }
  return [...by.values()];
}

/** The facts of the hop that hold for this deployment, after `first`. @param {Stand} stand @param {HopContext} ctx @param {readonly HopNote[]} notes @param {Fact[]} [first] */
function factsOf(stand, ctx, notes, first = []) {
  const own = stand.copy.state === 'own';
  const holds = { cloud: ctx.cloud !== false, local: ctx.cloud !== true, own, copy: !own };
  return merged([...first, ...changelogFacts(stand.changes, notes), ...migrationFacts(stand)]).filter((f) => (f.applies ?? []).every((a) => holds[a]));
}

/** @param {Fact} f @param {HopContext} ctx @param {string} to */
const argvOf = (f, ctx, to) => new Map(Object.entries(HOP_HANDLERS)).get(f.handler ?? '')?.({ ...ctx, to }) ?? null;

/**
 * #2541: the hop's breaking lines for a terminal, by the notes the screen reads: `actions`, each step a note asks of this deployment with
 * its command, the copy's update left out; `changed`, every breaking line that asks none, one with no note among them.
 * @param {Stand} stand @param {HopContext} [ctx] @param {readonly HopNote[]} [notes] @returns {{ actions: string[], changed: Change[] }}
 */
export function breakingOf(stand, ctx = { system: `${SYSTEM_DIR}/`, cloud: null }, notes = HOP_NOTES) {
  if (stand.current || stand.down) return { actions: [], changed: [] };
  const steps = factsOf(stand, ctx, notes).filter((f) => f.kind === 'you');
  const asked = new Set(steps.map((f) => f.id));
  return {
    actions: steps.map((f) => {
      const argv = argvOf(f, ctx, stand.to);
      return `${f.text}${argv ? `: ${copyText(argv)}` : ''}`;
    }),
    changed: stand.changes.breaking.filter((c) => !notesOn(c, notes).some((n) => asked.has(n.id))),
  };
}

/** The first `cap` news, a breaking one never cut, since its words may hold a step only some take (#2541): breaking first, then each release's first line, then its second, and so on, shown in their order. @param {Fact[]} news @param {number} cap */
function firstNews(news, cap) {
  /** @type {Map<string, number>} */
  const nth = new Map();
  const rank = news.map((f, i) => {
    const k = f.breaking ? -1 : (nth.get(f.version) ?? 0);
    if (!f.breaking) nth.set(f.version, k + 1);
    return { f, i, k };
  });
  return rank
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .slice(0, Math.max(cap, news.filter((f) => f.breaking).length))
    .sort((a, b) => a.i - b.i)
    .map(({ f }) => f);
}

/**
 * #2208: installed → target as one hop: every release between merged into one list, a change a later release in the hop
 * replaces or removes left out, the steps first, and the new kept to `cap` lines, or to the breaking ones where they are more, with the rest counted.
 * @param {Stand} stand @param {HopContext} ctx @param {{ notes?: readonly HopNote[], cap?: number }} [o] @returns {Hop}
 */
export function hopOf(stand, ctx, { notes = HOP_NOTES, cap = NEW_CAP } = {}) {
  const { from, to, source, latest, current } = stand;
  const own = stand.copy.state === 'own';
  const pinned = stand.copy.state === 'copy' && stand.copy.pinned;
  const head = { source, from, to, latest, current, releases: stand.releases.filter((v) => compareVersions(v, from) > 0 && compareVersions(v, to) <= 0), unpublished: stand.changes.releases.filter((v) => !stand.releases.includes(v)).length, changelog: `https://github.com/${source}/blob/v${to}/CHANGELOG.md` };
  if (current || stand.down) return { ...head, you: [], system: [], new: [], more: 0 };
  // One it runs already is past, not a plan: rt upgrade reads its steps after the activation, a newer release out or not (#2675).
  if (own && to !== latest && to !== /** @type {Own} */ (stand.copy).version) throw new Refused(`this deployment's dispatcher activates origin/main, v${latest}, never another release: its hop ends there, not at v${to}`);
  const activation = own ? `The dispatcher's next tick with no train on its way activates origin/main, v${to}, then runs the steps below` : `Once the update's pull request is merged, the dispatcher's next tick with no train on its way activates v${to} and runs the steps below`;
  /** @type {Fact[]} */
  const facts = [
    ...(own ? [] : [/** @type {Fact} */ ({ id: 'update', version: to, kind: 'you', text: `${pinned ? 'Move the pin' : 'Update the copy'} to v${to}: run this first; it opens one pull request, which your queue releases`, breaking: true, handler: pinned ? 'upgrade' : 'update' })]),
    { id: 'activation', version: to, kind: 'system', text: activation, breaking: false },
  ];
  const kept = factsOf(stand, ctx, notes, facts);
  const steps = kept.filter((f) => f.kind === 'you').map((f) => {
    const argv = argvOf(f, ctx, to);
    // The Factory Center's button runs node and bash alone, so rt's command is one to copy.
    const button = argv !== null && argv[0] !== 'rt';
    return { id: f.id, text: f.text, command: argv && copyText(argv), button, ...(button ? { argv } : {}) };
  });
  const news = kept.filter((f) => f.kind === 'new').sort((a, b) => Number(b.breaking) - Number(a.breaking));
  const shown = firstNews(news, cap);
  return {
    ...head,
    you: [...steps.filter((s) => s.command), ...steps.filter((s) => !s.command)],
    system: kept.filter((f) => f.kind === 'system').map(({ id, text }) => ({ id, text })),
    new: shown.map((f) => ({ id: f.id, text: f.text, breaking: f.breaking })),
    more: news.length - shown.length,
  };
}

/** Whether the journal of the deployment at `root` is BigQuery, read from its own files; null where they do not read. @param {string} root @param {NodeJS.ProcessEnv} [env] */
export function cloudOf(root, env = process.env) {
  try {
    return !googleCloudOff(loadSettings({ env, root, repoRoot: root }));
  } catch {
    return null;
  }
}

/** The hop's context at `root`: its system's folder and its journal's kind. @param {string} root @param {string} [source] @param {NodeJS.ProcessEnv} [env] @returns {HopContext} */
export function contextOf(root, source, env = process.env) {
  const folder = systemFolderOf(root);
  return { system: folder && `${folder}/`, cloud: cloudOf(root, env), ...(source ? { source } : {}) };
}

/**
 * #2210: the tick's update notice, copy-offer.mjs's offerStep, a failed activation told with the hop under it, from the
 * release still installed to the one that failed; that release is main's, so a copy's update is merged already.
 * @param {Parameters<typeof offerStep>[0]} o
 */
export function noticeStep(o) {
  /** @param {{ from: string | null, to: string | null }} ask */
  const hop = ({ from, to }) => {
    const h = hopOf(whereItStands({ root: o.root, gh: o.gh, from: from ?? undefined, to: to ?? undefined, back: false }), contextOf(o.root));
    return { ...h, you: h.you.filter((s) => s.id !== 'update') };
  };
  return offerStep({ ...o, hop });
}

/** #2210: a paused tick's notice: the failure alone under the health check's own hold, whose activation runs; none under an owner's pause. @param {unknown} paused @param {Parameters<typeof offerStep>[0]} o */
export const heldNotice = (paused, o) => (isHealthHold(paused) && !o.dry ? noticeStep({ ...o, offer: false }) : null);

/** @param {Hop} hop @returns {string[]} */
export function hopLines(hop) {
  const head = `${hop.from} → ${hop.to} (${hop.source})`;
  if (hop.current) return [head, 'Nothing to update'];
  return [
    head,
    'What you need to do',
    ...(hop.you.length ? hop.you.flatMap((s) => [`  - ${s.text}`, ...(s.command ? [`    ${s.command}`] : [])]) : ['  nothing']),
    'What the system does itself',
    ...hop.system.map((s) => `  - ${s.text}`),
    "What's new",
    ...hop.new.map((n) => `  - ${n.breaking ? 'Breaking: ' : ''}${n.text}`),
    ...(hop.more ? [`  and ${hop.more} smaller change${hop.more === 1 ? '' : 's'}: ${hop.changelog}`] : []),
  ];
}

if (isMain(import.meta.url)) {
  /** @type {{ to?: string, from?: string, source?: string, all?: boolean, hop?: boolean, json?: boolean, root?: string } | null} */
  let a;
  try {
    ({ values: a } = parseArgs({ options: { to: { type: 'string' }, from: { type: 'string' }, source: { type: 'string' }, all: { type: 'boolean' }, hop: { type: 'boolean' }, json: { type: 'boolean' }, root: { type: 'string' } } }));
  } catch {
    a = null;
  }
  if (!a || [a.to, a.from].some((v) => v !== undefined && !TAG.test(v)) || (a.json && !a.hop) || (a.source !== undefined && !SOURCE.test(a.source)) || (a.root !== undefined && !fs.existsSync(a.root))) {
    console.error(USAGE);
    process.exit(2);
  }
  try {
    const root = a.root ? path.resolve(a.root) : ownProduct();
    const tag = (/** @type {string | undefined} */ v) => (v ? TAG.exec(v)?.[1] : undefined);
    const stand = whereItStands({ root, gh: (args) => ghText(args), to: tag(a.to), from: tag(a.from), back: !a.hop, source: a.source });
    const ctx = contextOf(root, a.source);
    if (!a.hop) console.log(standLines(stand, { all: a.all, ctx }).join('\n'));
    else {
      const hop = hopOf(stand, ctx);
      console.log(a.json ? JSON.stringify(hop, null, 2) : hopLines(hop).join('\n'));
    }
  } catch (error) {
    console.error(`update-changes: ${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0]}`);
    process.exit(error instanceof Refused ? 2 : 1);
  }
}
