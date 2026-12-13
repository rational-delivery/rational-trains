// @ts-check
// #1875: the queue's stop at the go, read into train_inputs, and the owner's wait the snapshot derives from it; #1981: a
// parked merge's wait, from its journal step.
import { authorityOf, MERGE_STEP } from '../authority.mjs';
import { digestOf, foldedOf, GO_EDIT, goVerdict, ownersNow, planNow } from '../plan-digest.mjs';

const STOP = 'queue_stop';
const STOP_URL = 'queue_stop_url';
const STOP_WHY = 'queue_stop_why';
const RELEASE_GO = 'release_go';

const STOPPED = /^\*\*Release queue stopped \(#614\):\*\* PR #(\d+) at "([\s\S]*?)"\. /;
const RELEASED = /^\*\*Released through the queue \(#614\):\*\* PR #(\d+)/;
const AT_GO = /^the go: /;
const VALUE_MAX = 120;

/**
 * The newest stop, unless a later stop or release comment supersedes it; null with none.
 * @param {{ body?: string, url?: string, createdAt?: string }[]} comments in the tracker's order
 */
export function stopOf(comments) {
  const said = comments.filter((c) => STOPPED.test(String(c?.body ?? '')) || RELEASED.test(String(c?.body ?? ''))).at(-1);
  const m = said ? STOPPED.exec(String(said.body)) : null;
  return m ? { pr: Number(m[1]), at: said?.createdAt ?? null, url: said?.url ?? null, why: m[2] } : null;
}

/** @param {ReturnType<typeof stopOf>} stop @returns {[string, string][]} */
export const stopValues = (stop) => [
  [STOP, stop ? `PR #${stop.pr} at ${stop.at ?? 'unknown'}` : 'none'],
  [STOP_URL, stop?.url ?? 'none'],
  [STOP_WHY, stop ? stop.why.replace(/\s+/g, ' ').trim().slice(0, VALUE_MAX) : 'none'],
];

/** @param {(input: string) => string | null} value */
export function stopFromInputs(value) {
  const m = /^PR #(\d+) at (\S+)$/.exec(value(STOP) ?? '');
  if (!m) return null;
  const url = value(STOP_URL);
  return { pr: Number(m[1]), at: m[2] === 'unknown' ? null : m[2], url: url && url !== 'none' ? url : null, why: value(STOP_WHY) ?? '' };
}

/**
 * The recorded go against the plan now, as the queue checks it; null for a train with no go recorded.
 * @param {Map<string, { value: string }>} mine @param {number} train @param {string[] | null} [owners]
 */
export function goCheckOf(mine, train, owners = ownersNow()) {
  const inputs = new Map([...mine].map(([k, v]) => [k, v.value]));
  if (!inputs.has(GO_EDIT)) return null;
  const v = goVerdict(inputs, { train, owners });
  return { ok: v.ok, digest: digestOf(planNow(inputs)), text: v.text, retick: !foldedOf(inputs) };
}

/** The verdicts the owner alone clears; one the station's next tick clears is no wait. */
const OWNER = /** @type {[RegExp, string][]} */ ([
  [/plan moved after the go/, 'the plan moved after the go'],
  [/go is withdrawn/, 'the go is withdrawn'],
  [/go is unestablished/, 'the go names no plan read now'],
]);

/** #1979: plan-digest.mjs's words for a go RT_OWNERS refuses: who ticked it, and the owners. */
const NOT_OWNER = /go was ticked by (@[^\s,]+|unknown)\b.*?, not one of RT_OWNERS \(([^)]*)\)/;
const FORMING = ['draft', 'ready'];

/**
 * A stop at the go is a wait only while the go's verdict now still asks the owner for a fresh one; a go RT_OWNERS
 * refuses waits before the start too, with no stop (#1979).
 * @param {{ train: number, state: string, queue_stop: ReturnType<typeof stopFromInputs>, go_check: ReturnType<typeof goCheckOf> }} t
 */
export function goWaitOf(t) {
  const { queue_stop: stop, go_check: check } = t;
  if (!check || check.ok) return null;
  const at = t.state === 'running' && stop && AT_GO.test(stop.why) ? stop : null;
  const owner = NOT_OWNER.exec(check.text);
  const who = owner && (owner[1] === 'unknown' ? 'its author was not read (unknown)' : `${owner[1]} ticked it, not one of RT_OWNERS`);
  const why = who ?? OWNER.find(([re]) => re.test(check.text))?.[1];
  if (!why || !(at || (owner && FORMING.includes(t.state)))) return null;
  return {
    kind: RELEASE_GO,
    train: t.train,
    car: null,
    what: `waits for your go: ${why}${owner ? '' : ` (digest ${check.digest})`}`,
    since: at?.at ?? null,
    link: at?.url ?? null,
    action: actionOf(check, owner),
  };
}

/**
 * What to tick; #2303: the Plan digest line alone where the edits cannot show a re-tick, which a snapshot written before
 * the field can. @param {NonNullable<ReturnType<typeof goCheckOf>>} check @param {RegExpExecArray | null} owner
 */
function actionOf(check, owner) {
  const digest = `tick \`Plan digest: ${check.digest}\` under Before the start`;
  const fresh = owner ? `a fresh go from one of RT_OWNERS (${owner[2]}): ` : '';
  if (check.retick === false) return `${fresh}${digest}; the train's edits cannot show a box ticked again`;
  return owner ? `${fresh}untick a box under Before the start and tick it again` : `${digest}, or untick and tick a box`;
}

/**
 * #1981: a running train's parked merges, one wait per PR from its open step, until the station reads Authority given or
 * the PR merged; neither needs a queue run.
 * @param {{ train: number, state: string, inputs: Map<string, string>, steps: { step_id: string, status: string, title: string | null, ts: string | null, kind: string | null }[],
 *   merged: (pr: number, car: number | null) => boolean, owners?: string[] | null }} t
 */
export function mergeWaitsOf({ train, state, inputs, steps, merged, owners = ownersNow() }) {
  if (state !== 'running' || authorityOf(inputs, { owners }).ok) return [];
  return steps.flatMap((s) => {
    const m = s.status === 'open' ? MERGE_STEP.exec(String(s.title ?? '')) : null;
    const [pr, car] = m ? [Number(m[1]), m[2] ? Number(m[2]) : null] : [0, null];
    if (!m || merged(pr, car)) return [];
    const what = `PR #${pr}${car ? ` of #${car}` : ', the release,'} waits for the owner's merge`;
    const action = `tick Authority under Before the start, and the queue merges it when run again; or merge it by hand and mark step ${s.step_id} done`;
    return [{ kind: 'merge', train, car, what, since: s.ts, step_id: s.step_id, step_kind: s.kind, title: s.title, action }];
  });
}
