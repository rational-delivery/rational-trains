// @ts-check
import { systemPrefix } from '../lib/system-root.mjs';
import { record } from '../quality/record.mjs';
import { eventRow } from '../quality/reviews.mjs';
import { evidenceLine } from '../lib/command-result.mjs';
import { copyVerifyCommand, mergeCommitOf } from './copy-update.mjs';
import { display, written } from './versions.mjs';

/** @typedef {import('../lib/command-result.mjs').Evidence} Evidence */

/** The hand-finish is a command that runs as printed, never a placeholder to fill in. @param {{ error: any, pr: number | string, target: string }} o */
export function stopHint({ error, pr, target }) {
  if (error?.merged === true) {
    const finish = error.copy ? copyVerifyCommand({ ...error.copy, sha: error.copy.sha ?? error.sha, pr }) : target === 'main'
        ? `node ${systemPrefix()}quality/prod-verify.mjs --version ${error.version ? display(error.version) : '<v>'} --pr ${pr}`
        : `node ${systemPrefix()}train/preview-verify.mjs --branch ${target} --sha ${error.sha ?? mergeCommitOf(pr)} --pr ${pr}`;
    return `The PR **is merged**${error.version ? ` as v${written(error.version)}` : ''}; only this step failed. Finish it by hand (\`${finish}\`); do not run the queue again.`;
  }
  if (error?.merged === 'issued') return `**The merge was issued** but not confirmed. Look at PR #${pr} before anything else; do not run the queue again until it says it is open and unmerged.`;
  const kept = error?.candidate ? ` Its candidate ${error.candidate.sha.slice(0, 12)} stays published on ${error.candidate.ref}, the PR's head now: a fix goes on top of it, and the queue starts from it when run again.` : '';
  return `The car stays at Ready for Deployment; nothing was merged.${kept}`;
}

/** A fence no backtick run in the text closes. @param {string} text */
const fenced = (text) => {
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${fence}\n${text}\n${fence}`;
};

/**
 * The stop's comment on the train issue; status/go-wait.mjs stopOf reads its first sentence back (#1875), and a failed
 * check's output follows it, its local log left out (#2115).
 * @param {number | string} pr @param {string} message @param {string} after @param {Evidence | null} [evidence]
 */
export const stopComment = (pr, message, after, evidence = null) =>
  `**Release queue stopped (#614):** PR #${pr} at "${message}". ${after}${evidence ? `\n\nIts output: ${evidenceLine({ ...evidence, log: null })}\n\n${fenced(evidence.tail)}` : ''}`;

/** The step a queue stopped at, one closed word: fields.json's queue_<step> codes (#956 G13); a step not named here is other. */
export const QUEUE_STOPS = Object.freeze(/** @type {const} */ ([
  ['start', /^start$/],
  ['bring_in', /^(?:bring origin\/\S+ in|read the merged tree's settings)$/],
  ['version', /^take the next free version$/],
  ['generated', /^regenerate the generated files$/],
  ['copy', /^the copy update is the copy alone$/],
  ['tests', /^(?:cloud |CI )?tests on the tree being merged$/],
  ['crap', /^crapper on a coverage build of the tree being merged$/],
  ['merge', /^(?:push and merge|confirm the merge|read the merged target)$/],
  ['verify', /^(?:production serves the release|the copy update is verified at its merge|the train branch's preview serves the merge)$/],
]));

/** @param {unknown} step @returns {string} */
export const stopStep = (step) => QUEUE_STOPS.find(([, re]) => re.test(String(step ?? '')))?.[0] ?? 'other';

/**
 * The stop as a car event, its step and never its message; a row that cannot be built or written changes nothing, the stop
 * and its error stand (#1051).
 * @param {{ pr: number, error: unknown, now?: number, recordImpl?: typeof record }} o
 */
export async function recordStop({ pr, error, now = Date.now(), recordImpl = record }) {
  const ts = new Date(now);
  let row = null;
  try {
    const { step, evidence } = /** @type {{ step?: unknown, evidence?: Evidence | null }} */ (error) ?? {};
    row = eventRow({ id: `${pr}:queue_stopped:${ts.toISOString()}`, stage: 'queue_stopped', ts, pr, detail: stopStep(step), link: evidence?.report ?? null, source: 'release-queue' });
    await recordImpl({ car_events: [row].filter(Boolean) });
  } catch (failure) {
    // record() warns by itself; a row that could not be built is said here.
    if (row == null) process.stderr.write(`release-queue: the stop was not recorded (${failure instanceof Error ? failure.message.split('\n')[0] : failure})\n`);
  }
  return row;
}
