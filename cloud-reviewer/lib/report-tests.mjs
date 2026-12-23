// @ts-check
import { testStep } from '../../ci/car-evidence.mjs';
import { runnerText, scopeText } from '../../ci/run-scope.mjs';
import { NOT_MEASURED } from '../../ci/static/ratchet.mjs';
import { minSec } from '../../lib/time.mjs';
import { inlineCode } from './comment.mjs';

/** @param {number | null | undefined} n */
export const money = (n) => (n == null ? '–' : `$${n.toFixed(2)}`);
/** @param {{ localStatic?: { seconds?: number } | null, staticAnalysis?: { tools?: { seconds?: number | null }[] } | null }} tests */
export const staticTimes = (tests) => {
  const here = tests?.localStatic?.seconds;
  if (!Number.isFinite(here)) return '';
  const cloud = (tests.staticAnalysis?.tools ?? []).map((t) => t.seconds).filter(Number.isFinite);
  return ` · static ${here} s here, ${cloud.length ? `${Math.max(...cloud)} s` : '–'} in the cloud`;
};

/** Why a run's static analysis measured nothing; null for one that did. @param {{ staticAnalysis?: { verdict?: string, line?: string } | null } | null} tests */
export const staticNotMeasured = (tests) => (tests?.staticAnalysis?.verdict === NOT_MEASURED ? tests.staticAnalysis.line ?? 'no reason recorded' : null);

/** An image run is on this machine too (#2168). */
const ON_THIS_MACHINE = Object.freeze(['local', 'image']);
/** @param {{ source?: string, runner?: string } | null} tests */
const testsWhere = (tests) => (tests?.source === 'ci' ? '**Tests in CI:**' : ON_THIS_MACHINE.includes(String(tests?.runner)) ? '**Tests on this machine:**' : '**Tests in the cloud:**');
/** @param {{ verdict: string, report?: string | null, ci?: { checks?: { name: string, required: boolean, conclusion: string }[] } }} t */
const ciText = (t) => `${t.verdict} · ${(t.ci?.checks ?? []).filter((c) => c.required).map((c) => `${c.name} ${c.conclusion}`).join(', ')} · ${t.report ? `[report](${t.report})` : 'no check linked'}`;
/** @param {any} t */
const verdictText = (t) => t.verdict ?? (t.exit === 0 ? 'PASSED' : t.exit != null ? 'FAILED' : 'UNKNOWN');
/** A suite that wrote no report and whose counts came from no summary counted nothing: its 0s are not a count (#1635). @param {any} t */
const uncounted = (t) => t.tests?.counted === false || (t.vitest?.wroteReport === false && !t.tests?.from);
/** @param {any} t */
const countText = (t) => (uncounted(t) ? 'test count unknown' : `${t.tests?.passed ?? '?'}/${t.tests?.total ?? '?'} tests`);
/** @param {any} t */
const countsText = (t) => `${verdictText(t)}${runnerText(t) ? ` · ${runnerText(t)}` : ''}${scopeText(t) ? ` · tests ${scopeText(t)}` : ''} · ${countText(t)}${t.retried > 0 ? `, ${t.retried} retried` : ''} · ${t.files?.failed ?? '?'} of ${t.files?.total ?? '?'} files failed`;
/** @param {any} t */
const lanesText = (t) => `lint ${t.lint?.errors ?? '?'} errors, ${t.lint?.warnings ?? '?'} warnings · reviewer lane ${t.reviewer?.pass ?? '–'} pass, runner lane ${t.ci?.pass ?? '–'} pass`;
/** @param {any} t */
const runText = (t) => `${countsText(t)} · ${lanesText(t)} · ${minSec(t.seconds)} of tests, ${minSec(t.wallSeconds)} end to end${staticTimes(t)}${staticNotMeasured(t) ? ` · static analysis not measured: ${staticNotMeasured(t)}` : ''} · ${money(t.costUsd)} · ${t.report ? `[report](${t.report})` : 'no report (its upload failed)'}`;

/** One line per class at the policy `recommend` whose count rose on the run (#2603): advice, never a failure. @param {any} t */
export function recommendationLines(t) {
  /** @type {{ class: string, said: string }[]} */
  const rose = (t?.staticAnalysis?.tools ?? []).flatMap((/** @type {any} */ tool) => (tool.recommended ?? []).flatMap((/** @type {any} */ r) => r.classes.map((/** @type {string} */ id) => ({ class: id, said: `${inlineCode(`${tool.tool} · ${r.rule}`)} ${r.baseline} → ${r.count}` }))));
  return [...new Set(rose.map((r) => r.class))].map((id) => `**Recommendation:** ${id} rose on this run: ${rose.filter((r) => r.class === id).map((r) => r.said).join(', ')}. Its policy is \`recommend\`: nothing fails on it.`);
}

/** @param {{ tests: any, stale: string | null, head: string, source?: string | null }} o `source`: RT_TEST_SOURCE */
export function testsLine({ tests, stale, head, source }) {
  const where = testsWhere(tests ?? (source?.startsWith('ci:') ? { source: 'ci' } : null));
  const step = testStep(source);
  if (!tests) return `${where} no run found for this branch (\`${step}\`).`;
  if (stale) return `${where} stale, ${stale}; the PR is at \`${head.slice(0, 7)}\`. Run \`${step}\` on it.`;
  return [`${where} ${tests.source === 'ci' ? ciText(tests) : runText(tests)}`, ...recommendationLines(tests)].join('\n\n');
}
