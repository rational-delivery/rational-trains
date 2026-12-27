#!/usr/bin/env node
// @ts-check
//   node rational-trains/quality/plan-share.mjs --week 2026-W45 --rows <query 26's rows, bq --format=json>
// The week's Codex Cash: every platform key dollar, plus the plan's price × 12 / 52 in a week the plan is active.
import fs from 'node:fs';
import { parseArgs } from 'node:util';

import { isMain } from '../lib/main.mjs';
import { loadSettings } from '../lib/settings.mjs';

const DAY_MS = 86_400_000;
const cents = (/** @type {number} */ usd) => Math.round(usd * 100) / 100;

/** @param {string} week an ISO week, 2026-W45 @returns {{ monday: string, sunday: string }} */
export function weekDays(week) {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 53) throw new Error(`a week is written 2026-W45, not "${week}"`);
  const jan4 = Date.UTC(Number(m[1]), 0, 4);
  const monday = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY_MS + (Number(m[2]) - 1) * 7 * DAY_MS;
  const day = (/** @type {number} */ t) => new Date(t).toISOString().slice(0, 10);
  return { monday: day(monday), sunday: day(monday + 6 * DAY_MS) };
}

/** @typedef {{ usd: number, since: string, until: string | null }} Plan */

/** @param {{ get: (key: string) => string | null }} settings @returns {Plan | null} */
export function planOf(settings) {
  const [usd, since, until] = ['codexPlanUsd', 'codexPlanSince', 'codexPlanUntil'].map((k) => settings.get(k));
  if (usd == null) return null;
  if (since == null) throw new Error('RT_CODEX_PLAN_USD is set and RT_CODEX_PLAN_SINCE is not: the plan\'s first day is never read from the rows');
  if (until != null && until < since) throw new Error(`RT_CODEX_PLAN_UNTIL (${until}) is before RT_CODEX_PLAN_SINCE (${since})`);
  return { usd: Number(usd), since, until };
}

/** The full share in any week the plan touches, a partial one too, as the Claude subscription's. @param {string} week @param {Plan | null} plan */
export function planShare(week, plan) {
  const { monday, sunday } = weekDays(week);
  const active = plan != null && plan.since <= sunday && (plan.until == null || plan.until >= monday);
  return { active, usd: active && plan ? cents((plan.usd * 12) / 52) : 0 };
}

/** @param {string} week @param {ReadonlyArray<Record<string, unknown>>} rows query 26's @param {Plan | null} plan */
export function codexCash(week, rows, plan) {
  const mine = rows.filter((r) => r.wk === week);
  const key = mine.reduce((s, r) => s + Number(r.key_usd ?? 0), 0);
  const share = planShare(week, plan);
  return { week, key_usd: cents(key), key_unknown: mine.reduce((s, r) => s + Number(r.key_unknown ?? 0), 0), plan_active: share.active, plan_share_usd: share.usd, cash_usd: cents(key + share.usd) };
}

function main() {
  const { values: a } = parseArgs({ options: { week: { type: 'string' }, rows: { type: 'string' } } });
  if (!a.week || !a.rows) throw new Error('usage: plan-share.mjs --week 2026-W45 --rows <query 26 as bq --format=json wrote it>');
  const rows = JSON.parse(fs.readFileSync(a.rows, 'utf8'));
  process.stdout.write(`${JSON.stringify(codexCash(a.week, rows, planOf(loadSettings())))}\n`);
}

if (isMain(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`plan-share: ${/** @type {Error} */ (error).message}\n`);
    process.exit(1);
  }
}
