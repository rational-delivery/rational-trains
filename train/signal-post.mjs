import { execFileSync } from 'node:child_process';
import { ghText } from '../quality/gh.mjs';
import { trainBoard } from '../quality/train-board.mjs';
import { compare } from './versions.mjs';
import { config } from '../lib/config.mjs';
import { utcMinute } from '../lib/time.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { PUSH_OFF, STALL_MARK, stallsOf } from './arrival.mjs';

export const MARK = '<!-- train-signal -->';
export const IDLE_MARK = '<!-- train-signal:idle -->';

export const byVersion = (a, b) => (a.version && b.version ? compare(a.version, b.version) : a.version ? -1 : b.version ? 1 : 0) || a.number - b.number;
export { previousTrain } from './holds.mjs';

export const nameOf = (t) => [t.shortName, t.version].filter(Boolean).join(' ') || `train #${t.number}`;

export const label = (t) => `#${t.number}${t.shortName || t.version ? ` (${nameOf(t)})` : ''}`;

export const reason = (error) => String(error?.message ?? error).split('\n')[0].slice(0, 160);

/** While its `Train` value is missing only: a posted train is never relabelled or reposted. */
export function unposted(trains) {
  const ready = trains.filter((t) => t.state === 'ready').sort(byVersion);
  return [...new Set([ready[0], ...ready.filter((t) => t.kind === 'ambulance')])].filter((t) => t && !t.boardTrain);
}

export const POST_BUDGET_MS = 3 * 60_000;

// No wait on a rate limit: a board GitHub is limiting is left for the next tick.
const ghBoard = (args, input, opts = {}) => ghText(args, input, { ...opts, waits: [], run: (cmd, argv, o) => execFileSync(cmd, argv, { ...o, timeout: 30_000 }) });

function outcome(t, r) {
  const lead = `${label(t)}: it had no Train on the board, so Train Guard did not show it`;
  if (!r?.ok || r.full) return [`${lead}, and this tick could not put it there (${r?.full ? 'the Train field is full' : (r?.error ?? 'no answer')}); the next tick tries again`];
  const cars = r.numbers?.size ?? 0;
  return [`${lead}; this tick put it there${cars ? `, with its ${cars} car${cars > 1 ? 's' : ''}` : ''} (\`train-board.mjs --train ${t.number} --post\`, #904)`, ...(r.warning ? [r.warning] : [])];
}

/** Never throws, never outlasts `budgetMs`; the train's own item is written last, so a part-posted train is named again. */
export async function postUnposted(trains, { board = trainBoard, gh = ghBoard, budgetMs = POST_BUDGET_MS, clock = Date.now, timer = setTimeout, clear = clearTimeout } = {}) {
  const said = [];
  const until = clock() + budgetMs;
  const spent = `this tick's ${Math.round(budgetMs / 1000)} s for the board ran out`;
  const bounded = (args, input, opts) => {
    if (clock() >= until) throw new Error(spent);
    return gh(args, input, opts);
  };
  for (const t of trains) {
    const left = until - clock();
    let r;
    if (left <= 0) r = { ok: false, error: spent };
    else {
      let alarm;
      const late = new Promise((resolve) => {
        alarm = timer(() => resolve({ ok: false, error: spent }), left);
      });
      try {
        r = await Promise.race([Promise.resolve().then(() => board(t.number, { post: true, trainLast: true, gh: bounded, json: (args, input, opts) => JSON.parse(bounded(args, input, opts)) })), late]);
      } catch (error) {
        r = { ok: false, error: reason(error) };
      } finally {
        clear(alarm);
      }
    }
    said.push(...outcome(t, r));
  }
  return said;
}

export const FOOTER = 'Kept by `' + systemPrefix() + 'train/signal.mjs --post` (#705), edited in place when the signal changes; `docs/designs/train-dispatcher.md` has the rules.';

/** Only issue numbers and the tool's own words go in. */
export function commentBody(result, { trains = [], now = new Date() } = {}) {
  const t = trains.find((x) => x.number === result.train) ?? { number: result.train };
  const title = { green: '🟢 green: it may start', red: '🔴 red: it waits', ambulance: '🚑 ambulance: it may start' }[result.outcome];
  const passed = result.passed ? trains.find((x) => x.number === result.passed) ?? { number: result.passed } : null;
  const list = (conditions) => conditions.map((x) => `- ${x.ok ? '✅' : '❌'} **${x.id}.** ${x.text}`);
  const out = [MARK, `### 🚦 Train signal: ${title}`, '', passed ? `**${label(t)}** is an Ambulance, and goes past the red of ${label(passed)} (${result.passedReasons}).` : `**${label(t)}** is the next \`ready\` train${t.kind === 'ambulance' ? ", an Ambulance: it needs only the owner's go, 1 and 6, and its guards" : ''}.`, '', ...list(result.conditions)];
  if (result.saw) out.push('', `Seen: ${result.saw}.`);
  if (result.upgrade) out.push('', `**The upgrade (#2213):** ${result.upgrade}.`);
  // train-release.mjs takes only the next train version, and refuses at the end, hours later.
  if (passed) out.push('', `It releases before ${label(passed)}, so its **Version:** line must be the next train release when it starts (\`node ${systemPrefix()}train/versions.mjs next --train\`); the trains it passes take theirs after it.`);
  if (result.blockers?.length) out.push('', `Its step 0 decides the open \`blocks-trains\` first: ${result.blockers.map((n) => `#${n}`).join(', ')} (each one fixed in this train, or the owner says why the line may stay red).`);
  if (result.also) {
    const a = trains.find((x) => x.number === result.also.train) ?? { number: result.also.train };
    out.push('', `The Ambulance ${label(a)} is red too:`, '', ...list(result.also.conditions));
  }
  out.push('', `<sub>${FOOTER} Changed ${utcMinute(now)}.</sub>`);
  return out.join('\n');
}

export const sameComment = (a, b) => String(a ?? '').replace(/\r\n/g, '\n').split('\n<sub>')[0] === String(b ?? '').replace(/\r\n/g, '\n').split('\n<sub>')[0];

/** A notice no channel delivered is not remembered, so the next tick tries again. */
export function idleNotice(saved, result) {
  if (result.outcome !== 'idle') return null;
  if (saved?.idle?.key === result.idleKey && saved.idle.notifiedAt) return null;
  if (result.busy) return { key: result.idleKey, message: `Train dispatcher: the check passed; ${result.line}` };
  return { key: result.idleKey, message: `Train dispatcher: ${result.line}. Nothing starts until a train's **State:** line says ready.` };
}

export function nextSaved(saved, result, { notice = null, delivered = false, now = new Date() } = {}) {
  if (result.outcome !== 'idle') return { ...(saved ?? {}), idle: null };
  if (notice && delivered) return { ...(saved ?? {}), idle: { key: notice.key, notifiedAt: new Date(now).toISOString() } };
  return saved ?? { idle: null };
}

export function upsertComment(issue, mark, body, { gh = ghText } = {}) {
  const me = gh(['api', 'user', '--jq', '.login']);
  const lines = gh(['api', '--paginate', `repos/${config().repo}/issues/${Number(issue)}/comments?per_page=100`, '--jq', '.[] | {id, body, login: .user.login}']);
  const mine = lines
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .find((c) => c.login === me && String(c.body ?? '').startsWith(mark));
  if (mine && sameComment(mine.body, body)) return 'unchanged';
  if (mine) {
    gh(['api', '-X', 'PATCH', `repos/${config().repo}/issues/comments/${mine.id}`, '-f', `body=${body}`]);
    return 'edited';
  }
  gh(['issue', 'comment', String(issue), '--repo', config().repo, '--body-file', '-'], body);
  return 'posted';
}

/** Remembered only when a channel took it; never throws. */
export function stallStep(result, { saved, post, gh, notify, conductor, now, warnings }) {
  let s;
  try {
    s = stallsOf(result.unarrived ?? [], { saved, conductor, now });
  } catch (error) {
    warnings.push(`no stall check (${reason(error)})`);
    return { released: saved?.released ?? {}, stalls: saved?.stalls ?? {} };
  }
  warnings.push(...s.said);
  const delivered = new Set();
  for (const x of s.notices) {
    if (!post) {
      warnings.push(`#${x.number} is stalled (--post says it once, on the issue and by push): ${x.push}`);
      continue;
    }
    const took = [];
    try {
      upsertComment(x.number, STALL_MARK, x.comment, { gh });
      took.push('a comment');
    } catch (error) {
      warnings.push(`#${x.number}: the stall notice was not posted on the issue (${reason(error)})`);
    }
    // #1651: no conductor is alive and every train behind it waits: action, as lane-watch's stall is.
    const pushed = notify(x.push, { kind: 'stall', severity: 'action' });
    if (pushed) took.push('the push');
    if (took.length) delivered.add(x.number);
    const off = pushed === null ? `; ${PUSH_OFF}` : '';
    warnings.push(took.length ? `#${x.number} is stalled, said once (${took.join(' and ')}${off}): ${x.push}` : `#${x.number} is stalled, and the notice reached no channel${off}; the next tick tries again`);
  }
  return s.next(delivered);
}
