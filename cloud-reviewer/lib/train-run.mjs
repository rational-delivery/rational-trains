import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { listFiles } from './diff.mjs';
import { NET, refuseLinksOut, viewOf, withoutAgentInstructions } from './pr-checkout.mjs';
import { inlineCode, codeBlock } from './comment.mjs';
import { scrubPosted } from './scrub.mjs';
import { productPorts, valueOf } from '../../lib/code-host/hosts.mjs';
import { prompt } from '../../lib/prompts.mjs';
import { closeoutReviewerList } from '../../lib/settings.mjs';
import { billingNote, byBilling, LETTERS } from '../../lib/reviewers.mjs';
import { utcMinute } from '../../lib/time.mjs';
import { reviewerSetting } from './reviewer-settings.mjs';
import { failureOf } from './ladder.mjs';

export { NET };
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 300_000 }).trim();
const parents = (repo, sha) => git(repo, 'rev-list', '--parents', '-n', '1', sha).split(' ').length - 1;

/**
 * Called first, before any argument is read: an off reviewer makes no worktree, no request and no post.
 * @param {'codex' | 'deepseek' | 'claude'} reviewer
 * @param {{ value?: string }} [options]  tests pass the setting's value
 * @returns {string | null}
 */
export function closeoutOff(reviewer, { value = reviewerSetting('RT_CLOSEOUT_REVIEWERS') } = {}) {
  const on = closeoutReviewerList(value);
  if (!on) throw new Error(`RT_CLOSEOUT_REVIEWERS is not a list of the close-out's reviewers: ${JSON.stringify(String(value).slice(0, 80))}`);
  return on.includes(reviewer) ? null : `== ${reviewer} at the close-out: off by RT_CLOSEOUT_REVIEWERS (${on.join(',')})`;
}

export function trainFromLog(log) {
  return log
    .split('\x1e')
    .map((record) => record.replace(/^\n+/, '').split('\0'))
    .map(([merge, subject, body]) => ({ merge, pr: Number((subject ?? '').match(/^Merge pull request #(\d+) /)?.[1]), title: (body ?? '').trim().split('\n')[0] || '' }))
    .filter((t) => t.merge && t.pr)
    .reverse();
}

function isAncestor(repo, a, b) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: repo, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function checkTrainArgs({ train, from, to, prs }) {
  const issue = train == null ? null : Number(train);
  if (issue != null && !(Number.isInteger(issue) && issue > 0)) throw new Error(`--train is the train issue the review is recorded against (#986), not "${train}"`);
  if (!from && !prs) throw new Error('give --from <sha> --to <sha> (the train: the main commit before it, its last merge), or --prs 459,460');
  if (from && !to) throw new Error('--to is required with --from: the train\'s last merge, not a moving origin/main the next train may already have changed');
  return issue;
}

export async function trainIssueOf(named, train) {
  if (named != null) return named;
  const { trainOfPrs } = await import('../../quality/train-reviews.mjs');
  const issue = trainOfPrs(train.map((t) => t.pr));
  process.stderr.write(`== recorded against train #${issue}, the train the PRs' car issues belong to (--train to name it)\n`);
  return issue;
}

// --to is required with --from: main moves on, and the next train's cars must not slip in. Merge-commit PRs only:
// a squash or rebase merge has no merge^1..merge that is the PR, so a range holding one is refused.
export function resolveTrain({ from, to: toArg, prs }, repo, hostOfPrs = null) {
  let train;
  let to;
  if (prs) {
    const host = hostOfPrs ?? productPorts(NET).codeHost;
    train = prs
      .split(',')
      .map((n) => Number(n.trim()))
      .filter(Boolean)
      .map((pr) => {
        const view = viewOf(pr, ['number', 'title', 'mergeCommit', 'state'], host);
        if (view.state !== 'MERGED' || !view.mergeCommit) throw new Error(`PR #${pr} is not merged`);
        if (parents(repo, view.mergeCommit) !== 2) throw new Error(`PR #${pr} was not merged with a merge commit (squash or rebase): its diff is not merge^1..merge, so review it by hand`);
        return { pr, merge: view.mergeCommit, title: view.title };
      });
    to = toArg ? git(repo, 'rev-parse', '--verify', `${toArg}^{commit}`) : null;
    if (!to) {
      to = train.map((t) => t.merge).find((m) => train.every((t) => t.merge === m || isAncestor(repo, t.merge, m)));
      if (!to) throw new Error('these PRs do not end in one merge every other one precedes: give --to');
    }
    for (const t of train) if (!isAncestor(repo, t.merge, to)) throw new Error(`PR #${t.pr}'s merge is not in --to's history`);
  } else {
    const fromSha = git(repo, 'rev-parse', '--verify', `${from}^{commit}`);
    to = git(repo, 'rev-parse', '--verify', `${toArg}^{commit}`);
    if (!isAncestor(repo, fromSha, to)) throw new Error('--from is not an ancestor of --to');
    const plain = git(repo, 'rev-list', '--first-parent', '--no-merges', `${fromSha}..${to}`).split('\n').filter(Boolean);
    if (plain.length) throw new Error(`${plain.length} commit(s) on main in this range are not PR merge commits (a squash or rebase merge, or a direct push): list the merge-commit PRs with --prs and review the rest by hand`);
    train = trainFromLog(git(repo, 'log', '--first-parent', '--merges', '--format=%H%x00%s%x00%b%x1e', `${fromSha}..${to}`));
  }
  if (!train.length) throw new Error('no merged PRs in that range');
  return { train, to };
}

export const trainFocus = (to) => prompt('train/focus', { to: to.slice(0, 7) });

// One brief per PR, never the train in one prompt: no context window holds it. A fresh worktree of the train's end,
// nothing gitignored in it (no .env, no token), removed whatever happens.
export async function runTrain({ repo, to, train, out, parallel = 3, review, extra = {} }) {
  const checkout = path.join(out, 'checkout');
  const results = [];
  let made = false;
  try {
    git(repo, 'worktree', 'add', '--quiet', '--detach', checkout, to);
    made = true;
    const allFiles = withoutAgentInstructions(checkout, listFiles(checkout));
    refuseLinksOut(checkout, allFiles);
    const ctx = { ...extra, repo, checkout, to, out, allFiles };
    const queue = [...train];
    const workers = Array.from({ length: Math.max(1, Math.min(Number(parallel) || 3, queue.length)) }, async () => {
      while (queue.length) results.push(await review(queue.shift(), ctx));
    });
    await Promise.all(workers);
  } finally {
    if (made) execFileSync('git', ['worktree', 'remove', '--force', checkout], { cwd: repo });
  }
  return results.sort((x, y) => x.pr - y.pr);
}

const sev = (s) => (/^P[0-3]$/.test(s) ? s : '?');

const notesText = (notes) => (notes.some(Boolean) ? ` (${notes.filter(Boolean).join(', ')})` : '');
const planNote = (r) => (r.planLimitHit ? `the plan's limit${r.resetsAt ? `, it resets ${utcMinute(r.resetsAt)}` : ''}${r.fallback ? `, retried on the Platform key${r.planCostUsd != null ? `; the plan's attempt ~$${r.planCostUsd} at API prices` : ''}` : ''}` : null);

export function renderPr(r) {
  const lines = [`#### PR #${r.pr}: ${inlineCode(r.title)} · ${inlineCode(r.gate)}`, '', `${r.kept.length} kept · ${r.dropped.length} dropped by the quote gate · ${r.changedRead}/${r.readable} changed files read · ${r.seconds}s${r.costUsd != null ? ` · ~$${r.costUsd}` : ''}${notesText([r.costUsd != null ? r.billing : null, r.pricedAt, planNote(r)])}`];
  for (const k of r.kept) lines.push('', `${k.id ? `**${k.id}** ` : ''}**[${sev(k.severity)}]** ${inlineCode(k.title)} at ${inlineCode(k.where)}`, '', codeBlock(k.text, 6000));
  if (r.dropped.length) lines.push('', '<details><summary>Dropped</summary>', '', ...r.dropped.map((d) => `- [${sev(d.severity)}] ${inlineCode(d.title)} · ${inlineCode(d.verdict)}`), '', '</details>');
  return lines.join('\n');
}

const KEPT_ID = new RegExp(`^[${LETTERS}]\\d+$`);

// As POSTED: severity, title and place only. The texts stay local for the triage.
export function renderPrPosted(r) {
  const lines = [`#### PR #${r.pr}: ${inlineCode(scrubPosted(r.title))} · ${inlineCode(scrubPosted(r.gate))}`, '', `${r.kept.length} kept · ${r.dropped.length} dropped by the quote gate · ${r.changedRead}/${r.readable} changed files read`];
  for (const k of r.kept.slice(0, 40)) lines.push(`- ${KEPT_ID.test(k.id ?? '') ? `**${k.id}** ` : ''}**[${sev(k.severity)}]** ${inlineCode(scrubPosted(k.title))} at ${inlineCode(scrubPosted(k.where))}`);
  if (r.kept.length > 40) lines.push(`- … ${r.kept.length - 40} more in the local report`);
  return lines.join('\n');
}

export function withIds(results, run) {
  for (const r of results) {
    const ids = (run?.findings ?? []).filter((f) => f.pr === r.pr && f.kind === 'kept').map((f) => f.id);
    r.kept = (r.kept ?? []).map((k, i) => (ids[i] ? { ...k, id: ids[i] } : k));
  }
  return results;
}

function totalTokens(results) {
  return results.reduce((s, r) => ({ input: s.input + (r.usage?.input ?? 0), cached: s.cached + (r.usage?.cached ?? 0), output: s.output + (r.usage?.output ?? 0), unreported: s.unreported + (r.usage ? 0 : 1) }), { input: 0, cached: 0, output: 0, unreported: 0 });
}

// The known part and how many have none, never a part shown as the whole.
export function totalCost(results) {
  const known = results.filter((r) => r.costUsd != null);
  const usd = Math.round(known.reduce((s, r) => s + r.costUsd, 0) * 1000) / 1000;
  return { usd: known.length === results.length ? usd : null, known: usd, unknown: results.length - known.length };
}

export function pricedAtText(results) {
  const seen = new Map();
  for (const r of results) if (r.pricedAt) seen.set(r.pricedAt, (seen.get(r.pricedAt) ?? 0) + 1);
  if (!seen.size) return null;
  if (seen.size === 1 && [...seen.values()][0] === results.length) return [...seen.keys()][0];
  return [...seen].map(([w, n]) => `${w} ×${n}`).join(', ') + (results.some((r) => !r.pricedAt) ? `, unpriced ×${results.filter((r) => !r.pricedAt).length}` : '');
}

/** #1108: a run's key, the reviewer and the train's end; at the summary's end, so readers matching its head still match. */
export const postMark = (reviewer, to, tag = null) => `<!-- train-review ${reviewer} ${to}${tag ? ` ${tag}` : ''} -->`;

export const RELEASE_SOURCE = 'codex-release';
// #2117: a failed release review is posted under a mark its retry at that head never matches, so the retry is recorded.
const markOf = ({ reviewer, to, source }, failed = false) => postMark(reviewer, to, source !== RELEASE_SOURCE ? null : failed ? 'release failed' : 'release');

/** `ghPost` a caller's own runner. @param {{ tracker?: import('../../lib/code-host/port.mjs').IssueTracker, ghPost?: import('../../lib/code-host/hosts.mjs').Runners['gh'] }} o */
const trackerOf = ({ tracker, ghPost }) => tracker ?? productPorts(NET, ghPost).tracker;

/** The url of the summary an earlier start of this run posted on the issue, or null. @param {number | string} issue @param {string} mark @param {Parameters<typeof trackerOf>[0]} [o] */
export function postedBefore(issue, mark, o = {}) {
  return valueOf(trackerOf(o).comments(Number(issue))).find((c) => c.body.includes(mark))?.url ?? null;
}

/** Whether this machine's record holds a passing release review at `to`; an unreadable record holds none. */
async function releaseRecorded({ trainIssue, to, readStore = null }) {
  try {
    const store = readStore ? readStore(trainIssue) : (await import('../../quality/train-reviews.mjs')).readTrainReviews(trainIssue);
    return (store.runs ?? []).some((r) => r.source === RELEASE_SOURCE && (r.prs ?? []).some((p) => p.head === to && !failureOf(p.gate, p)));
  } catch {
    return false;
  }
}

export async function finishTrain(o) {
  let earlier = null;
  try {
    earlier = o.post ? postedBefore(o.post, markOf(o), o) : null;
  } catch (error) {
    // #1144: the review ran, so a failed check never loses its record or report.md.
    const unchecked = String(error?.message ?? error).slice(0, 300);
    const done = await finishFresh(o);
    process.stderr.write(`== ${o.reviewer} at ${o.to.slice(0, 7)}: the check for an earlier post failed (${unchecked}); recorded, report.md written and posted all the same, the post not checked for a duplicate (#1144)\n`);
    return { ...done, postUnchecked: unchecked };
  }
  if (!earlier) return finishFresh(o);
  if (o.source === RELEASE_SOURCE && !(await releaseRecorded(o))) {
    process.stderr.write(`== codex release review at ${o.to.slice(0, 7)}: posted already (${earlier}), but this machine has no passing record of it, which the queue reads: recorded now, not posted again (#2117)\n`);
    return { ...(await finishFresh({ ...o, post: null })), skipped: earlier };
  }
  process.stderr.write(`== ${o.reviewer} at ${o.to.slice(0, 7)}: posted already by an earlier start of this run (${earlier}); nothing recorded or posted again (#1108)\n`);
  return { train: o.trainIssue, to: o.to, prs: o.results.map((r) => r.pr), skipped: earlier, out: o.out };
}

async function finishFresh({ results, to, trainIssue, reviewer, source, model, effort, title, letter, harnessLine, out, post = null, started, record = null, tracker, ghPost }) {
  const mark = markOf({ reviewer, to, source }, results.some((r) => failureOf(r.gate, r)));
  const total = totalTokens(results);
  const cost = totalCost(results);
  const window = pricedAtText(results);
  const criticals = results.flatMap((r) => r.kept.filter((k) => k.severity === 'P0' || k.severity === 'P1').map((k) => ({ pr: r.pr, ...k })));
  const costText = cost.usd != null ? ` · ~$${cost.usd}` : cost.known ? ` · ~$${cost.known} + ${cost.unknown} PR${cost.unknown > 1 ? 's' : ''} unpriced` : ` · cost unknown`;
  const bills = byBilling(results.filter((r) => r.billing).map((r) => ({ billing: r.billing, usd: r.costUsd })));
  // The total stays first: train-status-brief.mjs reads the first ~$N after "Kept findings:" as the total.
  const billText = bills.length ? ` (${billingNote(bills, (usd) => `$${Math.round(usd * 1000) / 1000}`)})` : '';
  const head = [
    `### ${title}: ${results.length} PRs, ${to.slice(0, 7)}`,
    '',
    `Kept findings: ${results.reduce((s, r) => s + r.kept.length, 0)} (critical: ${criticals.length}) · dropped by the quote gate: ${results.reduce((s, r) => s + r.dropped.length, 0)} · ${Math.round((Date.now() - started) / 1000)}s · tokens ${total.input.toLocaleString('en')} in (${total.cached.toLocaleString('en')} cached), ${total.output.toLocaleString('en')} out${total.unreported ? ` (${total.unreported} PR${total.unreported > 1 ? 's' : ''} reported none)` : ''}${costText}${billText}${window ? ` · priced at ${window}` : ''}`,
    ...(harnessLine ? ['', harnessLine] : []),
    '',
    '| PR | gate | kept | dropped |',
    '|---|---|---|---|',
    ...results.map((r) => `| #${r.pr} | ${inlineCode(scrubPosted(r.gate))} | ${r.kept.length} | ${r.dropped.length} |`),
    '',
    '_Titles and places only: the full texts stay with whoever runs the close-out, who verifies each against the code before anything is fixed or written here (#463, #467)._',
  ].join('\n');
  // Recording never stops the review: a failure warns, and the review is posted with no ids.
  let recorded = { run: null, file: null };
  try {
    const recordTrainReview = record ?? (await import('../../quality/train-reviews.mjs')).recordTrainReview;
    recorded = await recordTrainReview({ train: trainIssue, reviewer, results: results.map((r) => ({ ...r, model: r.model ?? model, effort: r.effort ?? effort })), model, effort, to, source });
  } catch (error) {
    process.stderr.write(`== train-level review: not recorded (${String(error?.message ?? error).slice(0, 300)}); the review is posted all the same, with no ids\n`);
  }
  withIds(results, recorded.run);
  const summary = recorded.run ? `${head}\n\n_Recorded against train #${trainIssue} (#986). Each finding's id (${letter}1, ${letter}2...) is what its verdict names: \`node rational-trains/quality/train-reviews.mjs --train ${trainIssue} --verdict ${letter}1=real:what was done\`._` : head;
  fs.writeFileSync(path.join(out, 'report.md'), [summary, ...results.map(renderPr)].join('\n\n---\n\n'));
  if (post) {
    const issues = trackerOf({ tracker, ghPost });
    const comment = (body) => valueOf(issues.comment(Number(post), body));
    comment(`${summary}\n\n${mark}`);
    for (const r of results) if (r.kept.length || r.gate.startsWith('FAIL')) comment(renderPrPosted(r));
  }
  return { train: trainIssue, to, prs: results.map((r) => r.pr), kept: results.reduce((s, r) => s + r.kept.length, 0), criticals: criticals.length, tokens: total, costUsd: cost.usd, pricedAt: window, out, report: path.join(out, 'report.md'), record: recorded.file };
}
