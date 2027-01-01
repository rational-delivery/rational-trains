// @ts-check
// The annotation in which a check says its needs were refused (#2169): ci/needs-preflight.mjs writes it, ci.mjs reads it. It
// imports nothing, since the preflight runs before a check's own setup.

export const TITLE = 'needs refused';
const MARK = 'rt-refusal ';

/** @typedef {{ needs: string[], why: string, sha: string, run: number, attempt: number }} Refusal */

/** GitHub's workflow command escapes. @param {string} s */
const escaped = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

/** The refusal's line: GitHub keeps it as an annotation of the job's check run, the marker binding it to one commit, run and attempt. @param {Refusal} r */
export const refusalLine = (r) => `::error title=${TITLE}::${escaped(`${r.why} ${MARK}${JSON.stringify(r)}`)}`;

/**
 * The refusal an annotation carries, or null: only a failure annotation under the refusal's title whose marker parses whole.
 * @param {{ annotation_level?: string, title?: string | null, message?: string | null }} a @returns {Refusal | null}
 */
export function refusalOf(a) {
  if (a?.annotation_level !== 'failure' || a.title !== TITLE) return null;
  const at = String(a.message ?? '').lastIndexOf(MARK);
  if (at < 0) return null;
  try {
    const r = JSON.parse(String(a.message).slice(at + MARK.length));
    const whole = Array.isArray(r?.needs) && r.needs.length && typeof r.why === 'string' && typeof r.sha === 'string' && Number.isInteger(r.run) && Number.isInteger(r.attempt);
    return whole ? r : null;
  } catch {
    return null;
  }
}
