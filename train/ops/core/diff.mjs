
/**
 * @param {{ id: string, md?: string, text?: string, train?: number | null }[] | null} before what was seen last time (null: never)
 * @param {{ id: string, md: string, train?: number | null }[]} now the items now
 * @returns {{ fresh: string[], gone: { id: string, text: string, train: number | null }[], seen: { id: string, text: string, train: number | null }[] }}
 */
export function diffItems(before, now) {
  const seen = now.map((i) => ({ id: i.id, text: String(i.md ?? '').replace(/\*\*/g, '').slice(0, 220), train: i.train ?? null }));
  if (!before) return { fresh: [], gone: [], seen };
  const had = new Map(before.map((s) => [s.id, s]));
  const has = new Set(now.map((i) => i.id));
  return { fresh: now.filter((i) => !had.has(i.id)).map((i) => i.id), gone: before.filter((s) => !has.has(s.id)).map((s) => ({ id: s.id, text: s.text ?? '', train: s.train ?? null })), seen };
}

/**
 * @returns {string[]} keys like "t:1192" (a train's state, car count or, read head-only, its cars changed) and "c:1192:1176" (a car's state changed)
 */
export function movedKeys(beforeDetails, nowDetails) {
  if (!beforeDetails) return [];
  const keys = [];
  for (const [n, d] of Object.entries(nowDetails ?? {})) {
    const b = beforeDetails[n];
    if (!b || !d) continue;
    // #2264: two head-only reads compare by their change identity, their car states unread.
    const changed = b.cars_unread && d.cars_unread && b.change !== d.change;
    if (changed || b.state !== d.state || b.cars_done !== d.cars_done || b.tail !== d.tail) keys.push(`t:${n}`);
    const was = new Map((b.cars ?? []).map((c) => [c.n, c.state]));
    for (const c of d.cars ?? []) if (was.has(c.n) && was.get(c.n) !== c.state) keys.push(`c:${n}:${c.n}`);
  }
  return keys;
}
