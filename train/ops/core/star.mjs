// @ts-check
/** The ⭐ pill beside Refresh (#1540, Discussion #1440): never while private, never on red, never unread, never a nag. No DOM. */

/** One key on the hub's one origin, for every project it shows: not a project's own state (#1424). */
export const STAR_HIDDEN_KEY = 'rt-factory-center-star-hidden';

/** A record the server has not read the star into yet is `unknown`, so hidden. @param {any} raw @returns {{ state: string, error: string | null, read_at: string | null, repo: string | null, url: string | null, red: boolean }} */
export function starView(raw) {
  const s = raw?.star ?? { state: 'unknown', error: 'not read yet' };
  const h = raw?.calls?.health;
  const red = !!(h?.ok && (h.data?.findings ?? []).some((/** @type {any} */ f) => f.severity === 'red'));
  return { state: s.state ?? 'unknown', error: s.error ?? null, read_at: s.read_at ?? null, repo: s.repo ?? null, url: s.url ?? null, red };
}

/** What the pill shows: null for hidden, else 'star' (no Hide) or 'starred' (with Hide). @param {ReturnType<typeof starView> | null | undefined} v @param {boolean} hidden */
export function starPill(v, hidden) {
  if (!v || hidden || v.red || !v.url) return null;
  if (v.state === 'none') return 'star';
  return v.state === 'starred' ? 'starred' : null;
}
