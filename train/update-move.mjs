// @ts-check
// A product's move between a pin and a committed copy at one release: what it has of its own beside an update's run (update.mjs --move),
// which `rt upgrade --pin` and `--unpin` alone start (docs/designs/updating.md).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { check, ignoredFiles, integrityLines } from '../ci/copy-integrity.mjs';
import { compareVersions, refresh, Refused } from '../ci/copy-refresh.mjs';
import { firstLine } from '../lib/command-result.mjs';
import { LAY_RULE_SINCE, layRuleFilesAt, withoutLayPointer } from '../lib/instructions.mjs';
import { installed, lay } from '../lib/lay.mjs';
import { IGNORE_LINE, PIN_FILE, pinText } from '../lib/pin.mjs';
import { primaryCheckout } from '../lib/settings.mjs';
import { systemAt } from '../lib/system-at.mjs';
import { COPY_FILE, installationOf, sourceOf, SYSTEM_FOLDER } from '../lib/system-root.mjs';
import { readActivation } from './activate.mjs';
import { movedNote, MOVES } from './move-words.mjs';
import { FIRST } from './ops/hub-address.mjs';
import { otherRelease, OTHERS, startRefusals } from './pin-start.mjs';
import { dropLaid, pinnedAt, unignored } from './uninstall-pin.mjs';
import { installedCopy } from './update-changes.mjs';
import { layEntries, pointerSaid } from './update-migrate.mjs';
import { pinFor } from './update-pin.mjs';
import { end, machineStep, notDeployedHere, standing } from './update-run.mjs';
import { dropCommands, keptRun, trialOf, trialPlace } from './update-trial.mjs';

/**
 * @typedef {import('./update-run.mjs').Here} Here
 * @typedef {import('./upgrade-record.mjs').Move} Move
 * @typedef {(args: string[]) => { status: number | null, stdout: string, stderr: string }} Git  git in one checkout
 * @typedef {{ kind: Move, release: string, source: string }} Main  what origin/main holds of the system, and where that comes from
 * @typedef {{ root: string, tag: string, from?: string, gh?: import('../ci/copy-refresh.mjs').Gh, run: import('./update-trial.mjs').Run, env: NodeJS.ProcessEnv, log: (line: string) => void }} LayOf
 * @typedef {{ version: string, before: string | null, files: string[], left: string[] }} Laid  files: what the commit takes beside the system's own; left: what the summary leaves to a person
 */

/** The first release whose updater moves a product, and whose version and notes step has a move's words. */
export const MOVE_SINCE = '0.8.13';

/** The one command that starts a move and goes on with it. @param {Move} move @param {string} id the deployment's, as the hub names it */
export const moveCommand = (move, id) => `rt upgrade ${MOVES[move].flag} --deployment ${id}`;

/** A deployment's id in a command. @param {string | null} deployment */
export const idOf = (deployment) => deployment ?? FIRST;

/** What a trial, its branch and its record go by, so that a move and an update of one release never take each other's. @param {Pick<Here, 'move' | 'stand'>} u @returns {string} */
export const wordOf = ({ move, stand }) => (move ? `${stand.to}-${move}` : stand.to);

/** What a move leaves the product's other machines to see to; none but for a pin. @param {Move | null} move */
export const othersOf = (move) => (move === 'pin' ? OTHERS : []);

/** The start of the pull request's body: a pin's opens with the other machines and the way back. @param {Here} u */
export function movedMarkdown({ move, stand, deployment }) {
  const others = othersOf(move).map((line) => `- ${line}`).join('\n');
  const first = others && [others, `To go back to the committed copy: \`${moveCommand('copy', idOf(deployment))}\`.`];
  return [...(first || []), movedNote(/** @type {Move} */ (move), stand.to, stand.source), ...MOVES[/** @type {Move} */ (move)].after, ''].join('\n\n');
}

/** Whether the trial's own release step takes --move. @param {Here} u */
export const stepSaysMove = ({ move, stand }) => move !== null && compareVersions(stand.to, MOVE_SINCE) >= 0;

/** The notes that an older release's step wrote as an update from a release to itself, in a move's words. @param {Here} u @param {string[]} files */
export function movedNotes(u, files) {
  if (!u.move || stepSaysMove(u)) return;
  const { to, source } = u.stand;
  for (const file of files.map((rel) => path.join(u.t.worktree, rel))) {
    const text = fs.readFileSync(file, 'utf8');
    const next = text.replace(`**Rational Trains ${to} → ${to}** (\`${source}\`): the system's copy, updated.`, movedNote(u.move, to, source));
    if (next !== text) fs.writeFileSync(file, next);
  }
}

/** @param {Git} git @returns {import('../lib/system-at.mjs').Show} */
const showBy = (git) => (rev, file) => {
  const r = git(['show', `${rev}:${file}`]);
  return r.status === 0 ? r.stdout : null;
};

/** What `git`'s checkout has of origin/main, as last fetched; null for no release of the system there. @param {Git} git @returns {Main | null} */
function mainHere(git) {
  const show = showBy(git);
  const at = systemAt(show, 'origin/main');
  if (!at?.release || at.kind === 'own') return null;
  return { kind: at.kind, release: at.release, source: at.pin?.source ?? /^source (\S+)$/m.exec(show('origin/main', COPY_FILE) ?? '')?.[1] ?? '' };
}

/** origin/main once fetched: a move goes by it and never by the checkout, which may be behind. @param {Git} git @returns {Main} */
export function mainNow(git) {
  const r = git(['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
  if (r.status !== 0) throw new Error(`origin/main is not fetched: ${firstLine(r)}`);
  const main = mainHere(git);
  if (!main) throw new Refused(`origin/main holds no release of the system, by ${PIN_FILE} or by ${COPY_FILE}: there is nothing to move`);
  return main;
}

/** Where a move stands, in place of whereItStands: one release on both sides, so no change and no range. @param {Here} u */
export function moveStand(u) {
  const main = mainNow((args) => u.git(u.base, args));
  u.mainKind = main.kind;
  const { release, source } = main;
  return { copy: installedCopy(u.root), source, from: release, to: release, latest: null, current: true, down: false, changes: { releases: [], breaking: [], rest: [] }, releases: [] };
}

/** @param {Here} u */
export const moveStands = (u) => `origin/main holds ${MOVES[/** @type {Move} */ (u.mainKind)].holds} of ${u.stand.to}, from ${u.stand.source}`;

/** Whether this machine's activation has taken origin/main's commit. @param {Here} u */
const activatedMain = (u) => readActivation(u.home, u.deployment)?.sha === u.git(u.base, ['rev-parse', '-q', '--verify', 'origin/main^{commit}']).stdout.trim();

/**
 * What a move does where origin/main is of its kind already: the machine step where this machine has not activated that commit, else
 * nothing. Null where there is a trial to make. @param {Here} u @returns {number | null}
 */
export function movedAlready(u) {
  if (!u.move || u.mainKind !== u.move) return null;
  const there = moveStands(u);
  if (u.o.check || notDeployedHere(u) || activatedMain(u)) {
    u.s.did.push(`nothing to move: ${there} already`);
    standing(u);
    return end(u, 0);
  }
  u.s.did.push(`${there} already, and this machine has not activated it: the machine step is what is left of the move`);
  return end(u, machineStep(u, null));
}

/** The line that names `rt lay`, out of the entry file it stands in, which a link may name; an older release's queue refuses that change. @param {string} root @param {string} version @returns {Pick<Laid, 'files' | 'left'>} */
function layLineOut(root, version) {
  const file = path.join(root, 'AGENTS.md');
  const text = fs.existsSync(file) ? withoutLayPointer(fs.readFileSync(file, 'utf8')) : null;
  if (text === null) return { files: [], left: [] };
  const written = path.relative(fs.realpathSync(root), fs.realpathSync(file)).split(path.sep).join('/');
  if (written.startsWith('../') || ignoredFiles(root, [written]).length) return { files: [], left: [] };
  if (compareVersions(version, LAY_RULE_SINCE) < 0) return { files: [], left: [`${written} keeps its line on \`rt lay\`, since ${version}'s queue takes no change to it: take the line out by hand once the move has merged`] };
  fs.writeFileSync(file, text);
  return { files: [written], left: [] };
}

/**
 * The trial's lay of a move back to a copy, in a worktree of origin/main: the pin, the ignore line and the laid folder out, then the
 * release's committed copy with its record from the pin's source. @param {LayOf} o @returns {Laid}
 */
function backToCopy({ root, tag, from, gh, log }) {
  const version = tag.slice(1);
  const at = pinnedAt(root);
  if (at?.pin?.release !== version) throw new Refused(`origin/main ${at?.pin ? `pins ${at.pin.release}` : 'holds no pin that can be read'} now, not ${version}: nothing is moved; run this again`);
  // A record of the copy from before the pin may still be beside it, and is of another release.
  for (const file of [PIN_FILE, COPY_FILE]) fs.rmSync(path.join(root, file), { force: true });
  const ignored = unignored(root, at).map((args) => String(args.at(-1)));
  if (!dropLaid(root, at, { dropEdits: true, say: (line) => log(line.trim()) })) throw new Error(`the laid ${SYSTEM_FOLDER}/ is not out of the way`);
  const { before } = refresh({ root, tag, source: at.pin.source, from, gh, log });
  const line = layLineOut(root, version);
  return { version, before, files: [PIN_FILE, ...ignored, ...line.files], left: line.left };
}

/** @param {import('./pin-start.mjs').Refusal[]} refusals */
function refuseAny(refusals) {
  if (refusals.length) throw new Refused(refusals.map(({ why, cure }) => (cure ? `${why}\n  to clear it: ${cure}` : why)).join('\n'));
}

/** Refused where origin/main holds anything but a copy of `version` by now; one with no record has its own refusal. @param {string} root @param {string} version */
function refuseMovedOn(root, version) {
  const here = installationOf(root);
  if (!here || (here.kind === 'copy' && here.release === version)) return;
  throw new Refused(`origin/main holds ${here.kind === 'pin' ? MOVES.pin.holds : MOVES.copy.holds} of ${here.release} now, not the committed copy of ${version}: nothing is moved; run this again`);
}

/** The copy's source, its release installed here, once the commit the trial starts from passes what its readiness was asked: an edit that reached main since then is refused here, before anything is written over it. @param {string} root @param {string} version @param {Omit<Parameters<typeof installed>[1], 'fetch'>} at */
function copyToMove(root, version, at) {
  refuseMovedOn(root, version);
  refuseAny(startRefusals({ main: root, primary: primaryCheckout(root) ?? root, home: at.home, release: version }).refusals);
  const source = String(sourceOf(root));
  installed({ release: version, source }, { ...at, fetch: true });
  refuseAny(otherRelease({ main: root, home: at.home, release: version }));
  return source;
}

/** The bytes of origin/main's .gitignore as text, empty for none; refused where git would read no file there. @param {string} file */
function ignoreText(file) {
  const there = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!there) return '';
  if (there.isFile()) return fs.readFileSync(file, 'latin1');
  throw new Refused(`.gitignore on origin/main is ${there.isSymbolicLink() ? 'a link, which git does not read' : 'no file'}, so ${SYSTEM_FOLDER}/ cannot be ignored there: make it a file by a pull request, then run this again`);
}

/** The laid folder's line at the end of .gitignore, every other byte kept. @param {string} root @returns {string[]} the file, none where the line was there */
function ignoreLaid(root) {
  const file = path.join(root, '.gitignore');
  const text = ignoreText(file);
  if (text.split('\n').some((line) => line.replace(/\r$/, '') === IGNORE_LINE)) return [];
  fs.appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}${IGNORE_LINE}\n`);
  return ['.gitignore'];
}

/** What the commit has to show: the folder ignored and no file of it in git, and the laid release whole. @param {string} root @param {Git} git */
function provePinned(root, git) {
  if (git(['check-ignore', '-q', '--', SYSTEM_FOLDER]).status !== 0) throw new Error(`git does not ignore ${SYSTEM_FOLDER}/ in the trial`);
  const tracked = git(['ls-files', '--', SYSTEM_FOLDER]);
  if (tracked.status !== 0 || tracked.stdout) throw new Error(`git still tracks ${SYSTEM_FOLDER}/ in the trial: ${firstLine(tracked)}`);
  const laid = check(root);
  if (laid.state !== 'ok') throw new Error(integrityLines(laid).join('\n'));
}

/**
 * The trial's lay of a move to a pin, in a worktree of origin/main: its commit judged first, then the pin and the ignore line, the
 * release laid over the copy, and the copy and its record out of git. @param {LayOf} o @returns {Laid}
 */
function toPin({ root, tag, run, env, log }) {
  const version = tag.slice(1);
  const at = { home: env.HOME || os.homedir(), env: { ...process.env, ...env }, log };
  /** @type {Git} */
  const git = (args) => run('git', ['-C', root, ...args]);
  const source = copyToMove(root, version, at);
  fs.writeFileSync(path.join(root, PIN_FILE), pinText(pinFor(version, source, at.home)));
  const ignored = ignoreLaid(root);
  lay(root, undefined, { ...at, overCopy: true });
  const out = git(['rm', '-r', '-q', '--cached', '--', SYSTEM_FOLDER]);
  if (out.status !== 0) throw new Error(`git rm --cached ${SYSTEM_FOLDER} failed: ${firstLine(out)}`);
  fs.rmSync(path.join(root, COPY_FILE));
  const entries = layEntries(root, layRuleFilesAt(root), pointerSaid(root, 'the line on `rt lay`'));
  entries.steps.forEach(log);
  provePinned(root, git);
  return { version, before: version, files: [COPY_FILE, ...ignored, ...entries.files], left: [] };
}

/** @type {Readonly<Record<Move, (o: LayOf) => Laid>>} */
const LAYS = Object.freeze({ copy: backToCopy, pin: toPin });

/** What a trial takes from a move: its word, and the lay in place of the release's; undefined for an update. @param {Here} u */
export const trialMove = (u) => (u.move ? { word: wordOf(u), lay: LAYS[u.move] } : undefined);

/** @typedef {{ root: string, copy: string, deployment: string | null }} Places  a deployment's primary checkout, and its dispatcher's worktree */

/** What a checkout holds the system as; null for none, or a pin that is not read. @param {string} dir */
export const kindAt = (dir) => {
  try {
    return installationOf(dir)?.kind ?? null;
  } catch {
    return null;
  }
};

/** Whether both of a deployment's checkouts are at origin/main's commit, as last fetched, and of the kind a move ends at. @param {Places} d @param {Git} git @param {Move} move */
export function holdBoth(d, git, move) {
  const main = git(['rev-parse', '-q', '--verify', 'origin/main^{commit}']).stdout.trim();
  return [d.copy, d.root].every((dir) => kindAt(dir) === move && git(['-C', dir, 'rev-parse', 'HEAD']).stdout.trim() === main);
}

/** Whether origin/main, as last fetched, is of the kind a move ends at. @param {Git} git @param {Move} move */
function mainMoved(git, move) {
  try {
    return mainHere(git)?.kind === move;
  } catch {
    return false;
  }
}

/** Whether the trial of a move at `release` is there, its branch with it. @param {Places} d @param {Git} git @param {Move} move @param {string} release */
function trialThere(d, git, move, release) {
  const place = trialPlace({ repo: d.root, version: `${release}-${move}`, deployment: d.deployment });
  return git(['rev-parse', '--verify', '--quiet', `refs/heads/${place.branch}`]).status === 0 && trialOf(place) !== null;
}

/** The move an earlier run began and did not end: its trial is there, or its commit is on main. Null for none, one whose trial was dropped too. @param {Places} d @param {Git} git @param {import('./upgrade-record.mjs').Shown | undefined} was @returns {Move | null} */
export function moveBegun(d, git, was) {
  if (!was?.move || was.state === 'updated') return null;
  return trialThere(d, git, was.move, was.to) || mainMoved(git, was.move) ? was.move : null;
}

/** Where the updater goes on with a move, by origin/main as last fetched and by what is here, whatever the record holds: `trial` is a fresh one, which alone is asked whether it is ready. @param {Places} d @param {Git} git @param {import('./upgrade-record.mjs').Shown | undefined} was @param {{ move: Move, to: string }} o @returns {'trial' | 'checks' | 'activation'} */
export function moveStage(d, git, was, { move, to }) {
  if (mainMoved(git, move)) return 'activation';
  return trialThere(d, git, move, to) || moveBegun(d, git, was) === move ? 'checks' : 'trial';
}

/** The trial in the one folder a deployment's updates and moves share, whichever run left it there. Null for none. @param {Places} d @param {Git} git */
function sharedTrial(d, git) {
  const place = trialPlace({ repo: d.root, version: '', deployment: d.deployment });
  const worktree = trialOf(place);
  const branch = worktree && git(['-C', worktree, 'symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim();
  return worktree && branch ? { branch, worktree, isMoves: Object.keys(MOVES).some((move) => branch.endsWith(`-${move}`)), drop: () => dropCommands(place.primary, worktree, branch).join(' && ') } : null;
}

/** An update's trial: its branch, and the commands that drop it. Null for none, a move's own too. @param {Places} d @param {Git} git */
export function updateTrial(d, git) {
  const at = sharedTrial(d, git);
  return at && !at.isMoves ? { ...at, drop: at.drop() } : null;
}

/** A move's trial whose run was cut short before it recorded a pull request, which the updater then refuses: its branch, and the commands that drop it. @param {Places} d @param {Git} git */
export function strandedTrial(d, git) {
  const at = sharedTrial(d, git);
  return at?.isMoves && !keptRun(at.worktree) ? { ...at, drop: at.drop() } : null;
}

/** Once main is of the move's kind: which of the deployment's two checkouts hold it, with the command for one that does not. @param {Places} d @param {Git} git @param {Move} move @param {string} command @returns {string[]} */
export function heldLines(d, git, move, command) {
  if (!mainMoved(git, move)) return [];
  const back = move === 'pin' && [d.copy, d.root].some((dir) => kindAt(dir) !== move) ? [`to go back to the committed copy instead: ${moveCommand('copy', idOf(d.deployment))}`] : [];
  return [...[["the dispatcher's worktree", d.copy], ['the primary checkout', d.root]].map(([what, dir]) => (kindAt(dir) === move ? `${what} ${dir} holds ${MOVES[move].holds}` : `${what} ${dir} does not hold ${MOVES[move].holds} yet: ${command} moves it`)), ...back];
}
