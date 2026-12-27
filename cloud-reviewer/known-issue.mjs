#!/usr/bin/env node
//   node rational-trains/cloud-reviewer/known-issue.mjs --train 616 --pr 625 --id SK1 [--id R1GK2] [--dry-run | --fixed]
// Files a car's items the triage marked `real` into its train's ONE known-issues issue (created the first time);
// --fixed records an item fixed in the car instead. Filing an item twice files it once.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { scrubPosted } from './codex-train.mjs';
import { inlineCode } from './lib/comment.mjs';
import { ladderNumbers } from './car-report.mjs';
import { MAX_ROUNDS, p2KindOf, roundLabel } from './lib/ladder.mjs';
import { lastRoundOf } from '../train/settings.mjs';
import { reviewsDir } from './lib/pr-checkout.mjs';
import { cachedRounds, roundsOrRefuse } from './lib/round-loader.mjs';
import { ghText } from '../quality/gh.mjs';
import { boardOn, setStatusOf } from '../quality/board.mjs';
import { eventRow } from '../quality/reviews.mjs';
import { record } from '../quality/record.mjs';
import { isMain } from '../lib/main.mjs';
import { LETTERS, NAME_OF_LETTER } from '../lib/reviewers.mjs';
import { readJson } from '../lib/files.mjs';
import { itemPlace, SIDE_LABELS, treeFiles } from '../lib/boundary.mjs';
import { REPO_ROOT, systemRepo as systemRepoSetting } from '../lib/product.mjs';
import { config } from '../lib/config.mjs';
import { qualify } from '../move/issues.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { isSystemKnownList, knownIssuesOf } from '../lib/issue-refs.mjs';


export const issueTitle = (train) => `Known issues from train #${train} (P3)`;
const mark = (train) => `<!-- known-issues train=${Number(train)} -->`;

export function findItem(id, { rounds = [], store = {} }) {
  const m = String(id).match(/^R(\d+)(.+)$/);
  const index = m ? Number(m[1]) - 1 : rounds.length - 1;
  const bare = m ? m[2] : String(id);
  const round = rounds[index];
  // `slot` is its place in the saved rounds (R<n> addresses it); `round` its ladder place, skipping no-review commits.
  const place = { slot: index + 1, round: ladderNumbers(rounds)[index] ?? null };
  const saved = round && [...(round.findings ?? []), ...(round.known ?? [])].find((f) => f.id === bare);
  if (saved) return { ...saved, id: m ? String(id) : bare, bare, ...place, head: round.head };
  const s = store[id];
  if (m && s) {
    const kind = kindOfId(bare);
    return { id: String(id), bare: String(id), model: NAME_OF_LETTER[bare[0]] ?? '?', kind, severity: kind === 'known' ? 'P3' : s.severity ?? '?', title: s.title, where: s.where, verdict: s.verdict, note: s.note ?? '', ...(s.p2Kind ? { p2Kind: s.p2Kind } : {}), ...place, head: s.head };
  }
  return null;
}

export const kindOfId = (bare) => ({ D: 'dropped', S: 'stray', K: 'known' })[String(bare).match(new RegExp(`^[${LETTERS}]([DSK])\\d+$`))?.[1]] ?? 'kept';

export function refusal(id, item, last = MAX_ROUNDS) {
  if (!item) return `${id}: no such item in this car's report (run car-report.mjs first, so its round is saved)`;
  const address = /^R\d+/.test(String(id)) || !item.slot ? String(id) : `R${item.slot}${item.bare ?? id}`;
  if (item.verdict !== 'real') return `${id}: its verdict is "${item.verdict ?? 'pending'}", not "real". Verify it against the code first (car-report.mjs --verdict ${address}=real:<what you read>); a false one is not filed`;
  // A blocking finding is fixed, never filed: a P1 never, a P2 only from the car's last round.
  if (item.kind !== 'known') {
    const sev = String(item.severity ?? '?');
    if (sev === 'P0' || sev === 'P1' || sev === '?') return `${id}: a ${sev === '?' ? 'finding with no severity' : sev} is fixed, not filed as a known issue`;
    if (sev === 'P2' && (item.round == null || item.round < Math.min(last, MAX_ROUNDS))) return `${id}: a P2 ${item.round ? `in round ${item.round}` : 'outside the ladder (a late review)'} is fixed (or, after the merge, a follow-up issue), not filed as a known issue; only the last round's P2s are (round ${Math.min(last, MAX_ROUNDS)} of this car)`;
  }
  return ownP2(id, item);
}

/** #2164: a last round's P2 is filed only once a verifier called it `other`; the car's own is fixed by the car. */
function ownP2(id, item) {
  const kind = item.kind !== 'known' && item.severity === 'P2' ? p2KindOf(item) : 'other';
  if (kind === 'other') return null;
  if (kind === 'unknown') return `${id}: a last round's P2 with no kind recorded is not filed until a session that did not write the car gives it one (verify-findings.mjs, #2164)`;
  return `${id}: a last round's P2 that is the car's ${kind === 'regression' ? 'own regression' : 'subject'} is fixed by the car at its head, not filed as a known issue (#2164)`;
}

// What the item is, not how it was typed: SK1 and R1SK1 of one round are one key.
const itemKey = (pr, item) => `PR #${Number(pr)} · ${item.model} ${item.bare ?? item.id} at ${String(item.head ?? '').slice(0, 12)}`;

// The model's words and the note are code, never markdown: no mention, link or closing keyword goes live.
export function itemLine(pr, item, last = MAX_ROUNDS) {
  return `- [ ] **${itemKey(pr, item)}** · ${item.round ? `round ${roundLabel(item.round, last)}` : 'no round (a commit with no gating review)'} · ${kindText(item)} · ${inlineCode(scrubPosted(item.where))}: ${inlineCode(scrubPosted(item.title))}${item.note ? ` · verified: ${inlineCode(scrubPosted(item.note), NOTE_MAX)}` : ''}`;
}

export const NOTE_MAX = 1000;

export function kindText(item) {
  if (item.kind === 'known') return 'a "Known issues" line';
  if (item.kind === 'dropped') return `a ${item.severity} claim the quote gate could not check`;
  if (item.kind === 'stray') return `a ${item.severity} tag outside a finding`;
  return `a kept ${item.severity} finding`;
}

export function newIssueBody(train, lines = []) {
  return [
    mark(train),
    `The known issues of train #${Number(train)}: what its reviewers found below P2, and the P2s a third review round moved here (#600). None is fixed in the train (#529). Each was verified against the code before it was filed; a false one was named in its car report and not filed.`,
    '',
    `Filed by \`${systemPrefix()}cloud-reviewer/known-issue.mjs\`.`,
    '',
    '## Items',
    '',
    ...lines,
  ].join('\n');
}

export function appendItems(body, lines) {
  const text = String(body ?? '');
  const keys = new Set(text.split('\n').map((l) => l.match(/^- \[[ xX]\] \*\*(PR (?:[\w.-]+\/[\w.-]+)?#[^*]+)\*\*/)?.[1]).filter(Boolean));
  const added = lines.filter((line) => {
    const key = line.match(/^- \[ \] \*\*(PR (?:[\w.-]+\/[\w.-]+)?#[^*]+)\*\*/)[1];
    if (keys.has(key)) return false;
    keys.add(key);
    return true;
  });
  return { body: added.length ? `${text.replace(/\s+$/, '')}\n${added.join('\n')}\n` : text, added };
}

// From the open P3 list, not a search: the index lags, and an issue filed a minute ago must be found.
export function findIssue(train, { gh = ghText } = {}) {
  const list = JSON.parse(gh(['issue', 'list', '--state', 'open', '--label', 'P3', '--json', 'number,title,body', '--limit', '500']));
  const ours = list.filter((i) => /known issues/i.test(i.title) && new RegExp(`#${Number(train)}\\b`).test(i.title));
  return ours.find((i) => String(i.body ?? '').includes(mark(train))) ?? ours[0] ?? null;
}

// A train's record, so the product's side, whichever side the findings are on.
export function createIssue(train, lines, { gh = ghText } = {}) {
  const t = JSON.parse(gh(['issue', 'view', String(train), '--json', 'milestone']));
  const url = gh(['issue', 'create', '--title', issueTitle(train), '--label', 'P3', '--label', SIDE_LABELS.product, ...(t.milestone?.title ? ['--milestone', t.milestone.title] : []), '--body-file', '-'], newIssueBody(train, lines)).trim();
  const number = Number(url.match(/\/issues\/(\d+)/)?.[1]);
  if (!number) throw new Error(`could not read the new issue's number from "${url}"`);
  if (!boardOn()) return number;
  try {
    setStatusOf(number, 'Todo', { gh });
  } catch (error) {
    process.stderr.write(`== #${number} is filed but not on the board (${String(error?.message ?? error).split('\n')[0]}): add it by hand, Status Todo\n`);
  }
  return number;
}

const systemListTitle = (from) => `Known issues reported from ${from}`;

/** Into the system's one open list, references in full: rt#122 @param {string[]} lines @param {{ repo: string, from: string, gh?: (args: string[], input?: string) => string }} o */
export function fileInSystem(lines, { repo, from, gh = ghText }) {
  const title = systemListTitle(from);
  const full = lines.map((l) => qualify(l, from).text);
  const found = JSON.parse(gh(['issue', 'list', '--repo', repo, '--state', 'open', '--label', SIDE_LABELS.system, '--json', 'number,title,body', '--limit', '500'])).find((i) => i.title === title);
  if (found) {
    const { body, added } = appendItems(found.body, full);
    if (added.length) gh(['issue', 'edit', String(found.number), '--repo', repo, '--body-file', '-'], body);
    return { issue: found.number, added };
  }
  const body = [`The known issues ${from}'s train reviews found in the system's own files, each verified against the code there before it was filed (#122).`, '', `Filed by \`${systemPrefix()}cloud-reviewer/known-issue.mjs\`.`, '', '## Items', '', ...full, ''].join('\n');
  const url = gh(['issue', 'create', '--repo', repo, '--title', title, '--label', 'P3', '--label', SIDE_LABELS.system, '--body-file', '-'], body).trim();
  const number = Number(url.match(/\/issues\/(\d+)/)?.[1]);
  if (!number) throw new Error(`could not read the new issue's number from "${url}"`);
  return { issue: number, added: full, created: true };
}

/**
 * An issue's state, and the known-issues list it is, by the mark or the title written above; null for any other (#2333).
 * @param {number} number @param {Function} json @returns {{ state: string | undefined, list: string | null }}
 */
export function issueAsList(number, json) {
  const { state, body, title } = json(['issue', 'view', String(number), '--repo', config().repo, '--json', 'state,body,title']) ?? {};
  const train = knownIssuesOf(body, title);
  if (train != null) return { state, list: `a known-issues list (train #${train})` };
  return { state, list: isSystemKnownList(title) ? 'a known-issues list' : null };
}

export function knownIssueEvents({ train, pr, items, stage, issue = null, at = new Date(), repoUrl = null }) {
  return items
    .map((item) =>
      eventRow({
        id: `${Number(pr)}:${stage}:${itemKey(pr, item)}`,
        stage,
        ts: at,
        pr,
        reviewer: String(item.model ?? '').toLowerCase().replace(/\s+/g, '_'),
        head: item.head,
        detail: `train #${Number(train)} · ${item.bare ?? item.id} · ${item.severity ?? '?'}${issue ? ` · #${issue}` : ''}`,
        link: issue && repoUrl ? `${repoUrl}/issues/${issue}` : null,
        source: 'known-issue',
      }),
    )
    .filter(Boolean);
}

/** `rounds` the loader's (#1597); left out, this host's cache. */
export function fileItems({ train, pr, ids, dryRun = false, fixed = false, gh = ghText, dir = reviewsDir(), last = MAX_ROUNDS, systemRepo = systemRepoSetting(), files = null, rounds = cachedRounds(pr, dir) }) {
  const store = readJson(path.join(dir, `verdicts-${pr}.json`)) ?? {};
  const asked = ids.map((id) => [id, findItem(id, { rounds, store })]);
  const refused = asked.map(([id, item]) => refusal(id, item, last)).filter(Boolean);
  if (refused.length) throw new Error(`nothing filed:\n${refused.join('\n')}`);
  const all = asked.filter(([, item], i) => asked.findIndex(([, other]) => itemKey(pr, other) === itemKey(pr, item)) === i);
  const tree = systemRepo && !fixed ? files ?? treeFiles(REPO_ROOT) : [];
  const away = systemRepo && !fixed ? all.filter(([, item]) => itemPlace([`${item.where ?? ''}\n${item.title ?? ''}`], { files: tree, systemRepo }).repo) : [];
  const items = all.filter((x) => !away.includes(x));
  const lines = items.map(([, item]) => itemLine(pr, item, last));
  const system = away.length ? { repo: systemRepo, lines: away.map(([, item]) => itemLine(pr, item, last)), filed: away.map(([, item]) => item) } : null;
  if (dryRun) return { issue: null, added: lines, dryRun: true, system };
  if (fixed) return { issue: null, added: [], fixed: items.map(([, item]) => item) };
  if (system) Object.assign(system, fileInSystem(system.lines, { repo: system.repo, from: config().repo, gh }));
  if (!items.length) return { issue: null, added: [], filed: [], system };
  const found = findIssue(train, { gh });
  if (!found) return { issue: createIssue(train, lines, { gh }), added: lines, created: true, filed: items.map(([, item]) => item), system };
  const { body, added } = appendItems(found.body, lines);
  if (added.length) gh(['issue', 'edit', String(found.number), '--body-file', '-'], body);
  // Every item asked for gets its row, ones already in the issue too: running the command again repairs a failed write.
  return { issue: found.number, added, filed: items.map(([, item]) => item), system };
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { train: { type: 'string' }, pr: { type: 'string' }, id: { type: 'string', multiple: true, default: [] }, 'dry-run': { type: 'boolean', default: false }, fixed: { type: 'boolean', default: false } } });
  if (!a.train || !a.pr || !a.id.length) {
    process.stderr.write('usage: known-issue.mjs --train <train issue> --pr <PR> --id SK1 [--id S3 ...] [--fixed] [--dry-run]\n');
    process.exit(2);
  }
  try {
    const [train, pr] = [Number(a.train), Number(a.pr)];
    const { rounds } = await roundsOrRefuse(pr, { keep: false });
    const r = fileItems({ train, pr, ids: a.id, dryRun: a['dry-run'], fixed: a.fixed, last: lastRoundOf(pr), rounds: rounds ?? [] });
    const sys = r.system;
    const asked = r.filed?.length ?? 0;
    const named = asked + (sys?.filed.length ?? 0);
    if (r.dryRun) process.stdout.write(`== would ${a.fixed ? 'record as fixed in the car' : 'file'} ${r.added.length}:\n${r.added.join('\n')}\n${sys ? `== would file ${sys.lines.length} in ${sys.repo}, the system's:\n${sys.lines.join('\n')}\n` : ''}`);
    else if (r.fixed) process.stdout.write(`== ${r.fixed.length} recorded as fixed in the car, nothing filed\n`);
    else if (r.issue) process.stdout.write(`== #${r.issue}${r.created ? ' (new)' : ''}: ${r.added.length} filed${r.added.length < asked ? `, ${asked - r.added.length} already there` : ''}${named < a.id.length ? ` (${a.id.length - named} id${a.id.length - named > 1 ? 's' : ''} named an item already in this call)` : ''}\n`);
    if (sys?.issue) process.stdout.write(`== ${sys.repo}#${sys.issue}${sys.created ? ' (new)' : ''}: ${sys.added.length} of the system's filed${sys.added.length < sys.filed.length ? `, ${sys.filed.length - sys.added.length} already there` : ''}\n`);
    if (!r.dryRun) {
      const stage = r.fixed ? 'known_issue_fixed' : 'known_issue_filed';
      const rows = [...knownIssueEvents({ train, pr, items: r.fixed ?? r.filed ?? [], stage, issue: r.issue, repoUrl: config().repoUrl }), ...(sys?.issue ? knownIssueEvents({ train, pr, items: sys.filed, stage, issue: sys.issue, repoUrl: `https://github.com/${sys.repo}` }) : [])];
      if (rows.length) await record({ car_events: rows });
    }
  } catch (error) {
    process.stderr.write(`known-issue: ${error.message}\n`);
    process.exit(1);
  }
}
