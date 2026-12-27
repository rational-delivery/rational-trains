import fs from 'node:fs';
import path from 'node:path';

import { heldAs, SIDE_LABELS } from '../lib/boundary.mjs';
import { githubHost } from '../lib/code-host/github/pr.mjs';
import { PIN_FILE } from '../lib/pin.mjs';
import { REPO_ROOT } from '../lib/product.mjs';
import { SYSTEM_FOLDER, systemPrefix } from '../lib/system-root.mjs';
import { COPY_FILE } from '../ci/copy-integrity.mjs';
import { isCopy } from '../ci/static/ratchet.mjs';
import { ofRepo } from '../quality/journal.mjs';
import { querySync } from '../quality/journal-sync.mjs';
import { qualityOff } from '../quality/record.mjs';
import { ingestFailure, ingestLine, ingestWith } from './queue-done-ids.mjs';
import { CHANGE_KINDS } from './version-words.mjs';

/** @typedef {'system' | 'product'} Side */
/** @typedef {import('./queue-done-ids.mjs').Ingest} Ingest */
/** @typedef {import('../lib/code-host/port.mjs').CodeHost} CodeHost */
/** @typedef {import('../lib/code-host/port.mjs').Refusal} Refusal */

export { CHANGE_KINDS };

/** @param {string} prefix */
const dirsOf = (prefix) => ({ system: `${prefix}changelog.d`, product: 'changelog.d' });

const NOTE_DIRS = Object.freeze(dirsOf(systemPrefix()));

const FRAGMENT = /^(?:rational-trains\/)?changelog\.d\/(\d+)\.md$/;
const KINDS = CHANGE_KINDS.map((k) => `\`${k}\``).join(', ').replace(/, (?=[^,]*$)/, ' or ');
const HEAD = `its first line \`**Change:** <kind>\`, the kind ${KINDS}`;

export const issueOfBranch = (/** @type {unknown} */ branch) => Number(String(branch ?? '').match(/(?:^|\/)(\d+)-/)?.[1]) || null;

/** A "(#N)" earlier in the title is a reference, not the car. */
export const issueOfTitle = (/** @type {unknown} */ title) => Number(String(title ?? '').match(/\(#(\d+)\)\s*$/)?.[1]) || null;

/** The queue's car alone also reads a leading `#N` (#752); the journal's `issueOfTitle` stays as it is. @param {{ branch: string, title: string, local?: string | null }} pr */
export const issueOfPr = ({ branch, title, local = null }) => issueOfBranch(branch) ?? issueOfTitle(title) ?? (Number(title.match(/^#(\d+)\b/)?.[1]) || null) ?? issueOfBranch(local);

export const PR_HEAD_FIELDS = 'headRefName,headRefOid,title';

const held = (/** @type {string} */ why) => Object.assign(new Error(why), { step: 'start' });

/**
 * liveSh tries a `gh pr view` three times; a read that still fails, names no commit, or names another than the checkout's, holds the car (#752).
 * @param {{ pr: number, sh: (cmd: string, args: string[]) => string, carHead: string, host?: CodeHost }} o
 */
export function prAtHead({ pr, sh, carHead, host = githubHost({ sh }) }) {
  const lookup = `gh pr view ${pr} --json ${PR_HEAD_FIELDS}`;
  const unread = (/** @type {string} */ why) => held(`PR #${pr} could not be read (${why}), so neither its head nor its car is known: nothing was released; run the queue again`);
  const view = host.view(pr);
  if (!view.ok) throw unread(`\`${lookup}\`: ${/** @type {Refusal} */ (view).reason.split('\n')[0].slice(0, 160)}`);
  const { head: oid, branch, title } = view.value;
  if (!/^[0-9a-f]{40}$/.test(oid)) throw unread(`\`${lookup}\` named no head commit`);
  const head = { branch, oid, title, local: sh('git', ['rev-parse', '--abbrev-ref', 'HEAD']).trim() };
  if (oid !== carHead) throw held(`this checkout is at ${carHead.slice(0, 12)} (${head.local}), and PR #${pr}'s head is ${oid.slice(0, 12)} (${head.branch}): run the queue from the car's worktree at the PR's head; nothing was released`);
  return head;
}

/** @param {{ branch: string, title: string, local: string }} head @param {{ pr?: number | null, train?: number | null }} [o] @returns {number} */
export function carIssue(head, { pr = null, train = null } = {}) {
  const issue = issueOfPr(head);
  if (issue && train && issue === Number(train)) throw held(`PR #${pr} names the train #${train} itself, not a car (branch ${head.branch || '(none)'}, title "${head.title.slice(0, 80)}"): a car's branch is \`fix/<car>-…\`; a record of the train's final commit is the release's, \`RT_RELEASE_RECORD\` (${systemPrefix()}instructions/release.md); nothing was released`);
  if (issue) return issue;
  const checkout = head.local !== head.branch ? `, checkout ${head.local}` : '';
  throw held(`the car's issue could not be resolved (branch ${head.branch || '(none)'}${checkout}, title "${head.title.slice(0, 80)}"), so its note cannot be named: name the car in the branch (\`fix/<N>-…\`) or the title (\`#<N> …\`, \`… (#<N>)\`), then run the queue again; nothing was released`);
}

/** #1873: a train's car known before any refusal, null where carIssue would refuse; that refusal stays in its place. @param {{ branch: string, title: string, local: string }} head @param {{ pr: number, train: number | null }} o */
export function knownCar(head, { pr, train }) {
  if (!train) return null;
  try {
    return carIssue(head, { pr, train });
  } catch {
    return null;
  }
}

const notePath =(side, issue, dirs = NOTE_DIRS) => `${dirs[side]}/${issue ?? '<issue>'}.md`;

export const noteWhere = (copy = isCopy()) => `${notePath('product')} (#605)${copy ? '' : `, a system car's in ${notePath('system')} (#1747)`}`;

/** Null unless the first non-blank line is exactly `**Change:** <kind>`. @param {string | null | undefined} text @returns {string | null} */
export function changeKind(text) {
  const head = String(text ?? '').split('\n').find((l) => l.trim()) ?? '';
  const kind = /^\*\*Change:\*\*\s+(\S+)$/.exec(head.trim())?.[1];
  return kind && CHANGE_KINDS.includes(kind) ? kind : null;
}

/** @param {string[] | null} labels @returns {Side | null} */
export function sideOfLabels(labels) {
  const sides = Object.entries(SIDE_LABELS).filter(([, label]) => (labels ?? []).includes(label)).map(([side]) => side);
  return sides.length === 1 ? /** @type {Side} */ (sides[0]) : null;
}

/** The record this checkout holds the system by, where `copy` says it does. */
const recordHere = () => (fs.existsSync(path.join(REPO_ROOT, PIN_FILE)) ? PIN_FILE : COPY_FILE);
const folderHere = (record = recordHere()) => (record === PIN_FILE ? `the folder laid from the release ${PIN_FILE} names` : `the product's copy of the system (${COPY_FILE})`);
const heldHere = (record = recordHere()) => heldAs(record);

/** Where the product holds a copy or a pin every car is its own, whatever its label, and its root note alone decides (#118); where the system is the root (`prefix` ''), every car is the system's: rt#308. @param {{ target: string, issue: number | null, side: Side | null, brought: string[], textOf: (file: string) => string, copy?: boolean, record?: string, prefix?: string }} o @returns {string | null} */
export function noteRefusal({ target, issue, side, brought, textOf, copy = false, record, prefix = systemPrefix() }) {
  if (issue == null) return `a car into ${target} whose issue could not be resolved: its note is never checked without it, nor named (#752)`;
  const mine = brought.filter((f) => Number(FRAGMENT.exec(f)?.[1]) === issue);
  if (copy) {
    const inCopy = mine.find((f) => f.startsWith(`${SYSTEM_FOLDER}/`));
    if (mine.some((f) => !f.startsWith(`${SYSTEM_FOLDER}/`))) return null;
    if (inCopy) return `${inCopy} is in ${folderHere(record)}, which makes no system release here: a car's note is the product's, ${notePath('product', issue)}, with no \`**Change:**\` line`;
    return `a car into ${target} brings its note as ${notePath('product', issue)}, and this one does not (#605); this product holds the system as ${heldHere(record)}, so every car's note is the product's`;
  }
  const dirs = dirsOf(prefix);
  const at = (/** @type {Side} */ s) => notePath(s, issue, dirs);
  if (!prefix && side === 'product') return `a car labelled ${SIDE_LABELS.product} into ${target}: this repository is the system, so every car is the system's, its note ${at('system')} with ${HEAD}: label it ${SIDE_LABELS.system}`;
  const as = prefix ? side : 'system';
  const isSystem = (f) => f.startsWith(`${dirs.system}/`);
  const label = side ? ` (label ${SIDE_LABELS[side]})` : '';
  if (as) {
    const other = mine.find((f) => isSystem(f) !== (as === 'system'));
    const there = as === 'system' ? `, ${HEAD}` : ', with no `**Change:**` line';
    if (other) return `a ${as} car${label} into ${target} brings its note as ${at(as)}, and this one brings ${other}, the other side's folder: move it to ${at(as)}${there} (#1747)`;
  }
  if (!mine.length) {
    if (as === 'system') return `a system car${label} into ${target} brings its note as ${at('system')}, and this one does not: add it, ${HEAD}, then flat bullets (#1747)`;
    const unread = side ? '' : `; no side label was read: a system car's (${SIDE_LABELS.system}) is ${at('system')}, ${HEAD} (#1747)`;
    return `a car into ${target} brings its note as ${at('product')}, and this one does not (#605)${unread}`;
  }
  for (const f of mine.filter(isSystem)) {
    let text = '';
    try {
      text = textOf(f);
    } catch {
      // Unreadable: no kind, refused below.
    }
    if (!changeKind(text)) return `${f} opens with no kind: ${HEAD} (#1747); its first line reads "${(text.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 80)}"`;
  }
  return null;
}

/** #1739: the newest reading of the car's **Bug fix:** line by any train's station; a car gone from a train is left out. @param {number} car */
export const bugFixSql = (car) =>
  `SELECT value FROM \`{{project}}.{{dataset}}.train_inputs\` WHERE input = 'car:${Math.trunc(Number(car))}:bug_fix' AND value != 'none' AND ${ofRepo(null, { raw: true })} ORDER BY said_at DESC LIMIT 1`;

/** Null where no station has said it; throws when the journal cannot be read. @param {number} car @returns {string | null} */
export function newestBugFix(car, { read = (/** @type {string} */ sql) => querySync(sql, { from: 'write' }) } = {}) {
  const [row] = read(bugFixSql(car));
  return row ? String(row.value) : null;
}

const AGAIN = 'let a tick ingest it, then run the queue again; nothing was released';

/** What the newest row says of the car: null where it may go on, or where no row is. @param {number} issue @param {string} kind @param {string | null} said @param {string} again */
function markWord(issue, kind, said, again) {
  if (said === 'refused') return `#${issue}'s **Bug fix:** line is refused (it takes yes or no): fix it on #${issue}, ${again}`;
  if (kind === 'fix' && said !== 'yes' && said != null) return `#${issue}'s note says \`**Change:** fix\`, and #${issue} has no \`**Bug fix:** yes\` line, so its test is never locked (docs/designs/locked-tests.md §1): add the line to #${issue}'s head lines, ${again}`;
  if (kind === 'feature' && said === 'yes') return `#${issue} says \`**Bug fix:** yes\`, and its note says \`**Change:** feature\`, which no defect's repair is: make the note \`fix\` or \`breaking\`, or drop the line from #${issue} if it mends nothing, ${again}`;
  return null;
}

/**
 * #1739: a `fix` note asks for `**Bug fix:** yes`, and a `feature` one refuses it, read from the newest row so the line
 * added at the hold counts; a breaking note takes either. Null where the car may go on. A row that refuses the car is
 * read again after one `ingest` of its `train`, where both are given (#1861); no row is not checked, as before.
 * @param {{ issue: number, kind: string | null, train?: number | null, ingest?: Ingest | null, bugFix?: (car: number) => string | null, env?: NodeJS.ProcessEnv, log?: (line: string) => void }} o
 * @returns {string | null}
 */
export function markRefusal({ issue, kind, train = null, ingest = null, bugFix = newestBugFix, env = process.env, log = (l) => process.stdout.write(`${l}\n`) }) {
  if (kind !== 'fix' && kind !== 'feature') return null;
  if (qualityOff(env)) {
    log('== the Bug fix line: not checked, the journal is off here (RT_QUALITY_OFF=1)');
    return null;
  }
  let said;
  let again = AGAIN;
  try {
    said = bugFix(issue);
    if (train && ingest && markWord(issue, kind, said, again)) {
      log(`== the Bug fix line: #${issue}'s newest row says ${said}: ingesting train #${train} once, then reading again`);
      const failed = ingestFailure(train, ingest);
      if (failed) return `#${issue}'s **Bug fix:** line could not be read again: ${failed}: run the queue again; nothing was released`;
      said = bugFix(issue);
      again = `then run the queue again, which ingests train #${train} first (\`${ingestLine(train)}\`); nothing was released`;
    }
  } catch (error) {
    return `#${issue}'s **Bug fix:** line could not be read from the journal (${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 160)}): run the queue again; nothing was released`;
  }
  if (said == null) log(`== the Bug fix line: no station has read #${issue}'s yet (one older than #1739 writes none): not checked`);
  return markWord(issue, kind, said, again);
}

/**
 * `sh` is the release queue's liveSh (gh through queueExec), which ingests `train` where its newest row refuses the car (#1861).
 * @param {{ sh: (cmd: string, args: string[]) => string, target: string, issue: number | null, status: string[][], head: string, train?: number | null, ingest?: Ingest | null, copy?: boolean, prefix?: string, bugFix?: (car: number) => string | null, env?: NodeJS.ProcessEnv, log?: (line: string) => void }} o
 * @returns {string | null}
 */
export function carNoteRefusal({ sh, target, issue, status, head, train = null, ingest = ingestWith(sh), copy = isCopy(), prefix = systemPrefix(), bugFix, env, log }) {
  const brought = status.filter(([s, ...paths]) => /^[AMR]/.test(s) && FRAGMENT.test(paths.at(-1))).map(([, ...paths]) => paths.at(-1));
  let labels = null;
  try {
    if (issue) labels = sh('gh', ['issue', 'view', String(issue), '--json', 'labels', '--jq', '.labels[].name']).split('\n').map((l) => l.trim());
  } catch {
    // Unreadable: the folder decides.
  }
  const textOf = (/** @type {string} */ f) => sh('git', ['show', `${head}:${f}`]);
  const refused = noteRefusal({ target, issue, side: sideOfLabels(labels), brought, textOf, copy, prefix });
  if (refused || copy || issue == null) return refused;
  const own = brought.find((f) => Number(FRAGMENT.exec(f)?.[1]) === issue && f.startsWith(`${dirsOf(prefix).system}/`));
  return own ? markRefusal({ issue, kind: changeKind(textOf(own)), train, ingest, bugFix, env, log }) : null;
}
