#!/usr/bin/env node
// @ts-check
//   node rational-trains/quality/rates/index.mjs --coverage     one row per model: provider, roles, price, source, day checked, state
// What a model costs, for every reader (#2594): the shipped catalog.json, and over it the operator's own rates file.
// The Gemini job's image loads this file: models.mjs, which reads the templates, is loaded by the command alone.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isMain } from '../../cloud-reviewer/lib/main.mjs';
import { undated } from '../../lib/model-label.mjs';
import { isClaudeName } from '../../lib/settings.mjs';

/** @typedef {{ input: number, output: number, cache_read: number, cache_write?: Record<string, number> }} Prices  a write with no price of its own is input */
/** @typedef {Prices & { fast?: number, long?: Prices & { over: number }, peak?: Prices & { days: number[], utc: string[][] } }} Card */
/** @typedef {{ provider: string, source: string, checked: string, aliases?: string[], effective?: string, note?: string, skus?: string }} Origin */
/** @typedef {Origin & (Card | { status: 'unknown', reason: string })} Entry */
/** @typedef {{ schema: number, version: string, cadence_days: number, models: Record<string, any> }} Catalog  each model an Entry */
/** @typedef {{ input: number, output: number, cache_read: number, cache_write?: Record<string, number> }} Tokens  input: the uncached part alone */
/** @typedef {{ card: Card, from: 'catalog' | 'local', source: string | null, checked: string | null }} Rate */
/** @typedef {{ file: string, rates: Record<string, any> }} Local  an operator's file, as its setting names it, and its content */

const CATALOG_FILE = 'quality/rates/catalog.json';
/** @type {Catalog} */
export const CATALOG = JSON.parse(fs.readFileSync(new URL('catalog.json', import.meta.url), 'utf8'));
export const CODEX_RATES_FILE = '~/.config/codex-rates.json';

/** @param {unknown} v @returns {v is number} */
const num = (v) => typeof v === 'number' && Number.isFinite(v);
/** @param {Partial<Prices> | null | undefined} p */
const priced = (p) => num(p?.input) && num(p?.output) && num(p?.cache_read);
/** @param {Record<string, any> | null | undefined} models @param {string} model */
const own = (models, model) => (models && Object.hasOwn(models, model) && models[model] && typeof models[model] === 'object' ? models[model] : null);

/** The operator's file, or null. @param {string} file @param {string} [home] @returns {Record<string, any> | null} */
export function readLocal(file, home = os.homedir()) {
  try {
    return JSON.parse(fs.readFileSync(file.startsWith('~/') ? path.join(home, file.slice(2)) : file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Every operator's file there is. @param {{ get: (key: string) => string | null | undefined, home?: string }} o @returns {Local[]}
 */
export const localRates = ({ get, home }) =>
  [CODEX_RATES_FILE, get('deepseekRatesFile'), get('kimiRatesFile')].flatMap((file) => {
    const rates = file ? readLocal(file, home) : null;
    return file && rates ? [{ file, rates }] : [];
  });

/**
 * An operator's file in its own shape: Codex's is its models at the top, DeepSeek's and Kimi's `{ peak, models }`, whose
 * keys end in _peak and _off_peak where the price has windows.
 * @param {Record<string, any> | null | undefined} local @param {string} model @returns {Card | null}
 */
function localCard(local, model) {
  const r = own(local?.models ?? local, model);
  if (!r) return null;
  if (!local?.models) return { input: r.input, output: r.output, cache_read: r.cached_input ?? r.input, cache_write: { '30m': r.cache_write ?? r.input } };
  const at = (/** @type {string} */ end) => ({ input: r[`input${end}`], output: r[`output${end}`], cache_read: r[`input_cache_hit${end}`], ...(num(r[`input_cache_write${end}`]) ? { cache_write: { '5m': r[`input_cache_write${end}`] } } : {}) });
  if (num(r.input) && num(r.output)) return at('');
  return { ...at('_off_peak'), peak: { ...local.peak, ...at('_peak') } };
}

/** The entry of an id, dated or `[1m]` alike; never a neighbour's. @param {Catalog} catalog @param {string} model @returns {Entry | null} */
const entryOf = (catalog, model) => own(catalog.models, model) ?? own(catalog.models, undated(model));

/**
 * A model's rate and where it came from, the operator's file first for the model it names; or why there is none.
 * @param {string | null | undefined} model @param {{ local?: Record<string, any> | null, catalog?: Catalog }} [o]
 * @returns {{ rate: Rate, why: null } | { rate: null, why: string }}
 */
export function rateOf(model, { local = null, catalog = CATALOG } = {}) {
  const id = String(model ?? '');
  const card = localCard(local, id);
  if (card) return priced(card) ? { rate: { card, from: 'local', source: local?.source ?? local?._source ?? null, checked: local?.read ?? null }, why: null } : { rate: null, why: 'the local rates file names it without its prices' };
  const entry = entryOf(catalog, id);
  if (!entry) return { rate: null, why: `no entry in ${CATALOG_FILE}` };
  if ('status' in entry) return { rate: null, why: entry.reason };
  return { rate: { card: entry, from: 'catalog', source: entry.source, checked: entry.checked }, why: null };
}

/** @param {string} hhmm */
const minuteOf = (hhmm) => {
  const m = String(hhmm).match(/^(\d{1,2}):(\d{2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * A holiday weekday is priced at peak: over-counts, never under. A window belongs to the day it starts on: an end of
 * "00:00" runs to midnight, an end before its start crosses it, an end equal to its start is the whole day.
 * @param {string | number | Date | null} at @param {{ days?: number[], utc?: string[][] } | null | undefined} peak @returns {boolean | null}
 */
export function isPeak(at, peak) {
  if (at == null || !Array.isArray(peak?.days) || !Array.isArray(peak?.utc)) return null;
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  const today = peak.days.includes(d.getUTCDay());
  const yesterday = peak.days.includes((d.getUTCDay() + 6) % 7);
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
  return peak.utc.some(([from, to]) => {
    const a = minuteOf(from);
    const b = minuteOf(to);
    if (a == null || b == null) return false;
    if (a === b) return today;
    const end = b === 0 ? 24 * 60 : b;
    if (a < end) return today && minute >= a && minute < end;
    return (today && minute >= a) || (yesterday && minute < end);
  });
}

const sum = (/** @type {number[]} */ list) => list.reduce((a, b) => a + b, 0);

/** Tokens at one card's prices, in dollars. @param {Tokens} t @param {Prices} p */
export const usdOf = (t, p) => (t.input * p.input + sum(Object.entries(t.cache_write ?? {}).map(([kept, n]) => n * (p.cache_write?.[kept] ?? p.input))) + t.cache_read * p.cache_read + t.output * p.output) / 1e6;

/** @param {Tokens} t */
const promptOf = (t) => t.input + t.cache_read + sum(Object.values(t.cache_write ?? {}));

/** What a card cannot say of a run, or null. @param {Card} card @param {{ total: number | null, inPeak: boolean | null, speed: string | null }} run total: the prompt of a run whose requests nobody knows */
function unsaid({ long, fast }, { total, inPeak, speed }) {
  if (inPeak == null) return { why: 'its peak hours, or when it started, are not known' };
  if (speed === 'fast' && !num(fast)) return { why: 'no fast-mode price is published for it' };
  if (long && total != null && total > long.over) return { why: `a request over ${long.over} input tokens has a price of its own, and the run's total of ${total} does not say whether one was`, split: true };
  return null;
}

/**
 * A run's price, or why it has none: never 0 for it, never another model's. `usage` is a list with one entry a request,
 * or one total whose requests nobody knows: a long-context price is each request's own, so a total that could hold such
 * a request has none (`split`: its requests would settle it).
 * @param {Tokens | Tokens[]} usage @param {string | null | undefined} model @param {string | number | Date | null} [at] the run's start, for a peak window
 * @param {{ local?: Record<string, any> | null, speed?: string | null, catalog?: Catalog }} [o]
 * @returns {{ usd: number, why: null, window: 'flat' | 'peak' | 'off-peak', rate: Rate } | { usd: null, why: string, split?: boolean, rate: Rate | null }}
 */
export function priceOf(usage, model, at = null, { local = null, speed = null, catalog = CATALOG } = {}) {
  const { rate, why } = rateOf(model, { local, catalog });
  if (!rate) return { usd: null, why, rate };
  const { long, peak, fast } = rate.card;
  const inPeak = peak ? isPeak(at, peak) : false;
  const none = unsaid(rate.card, { total: Array.isArray(usage) ? null : promptOf(usage), inPeak, speed });
  if (none) return { usd: null, ...none, rate };
  const base = inPeak && peak ? peak : rate.card;
  const usd = sum([usage].flat().map((t) => usdOf(t, long && promptOf(t) > long.over ? long : base))) * (speed === 'fast' ? Number(fast) : 1);
  if (!Number.isFinite(usd)) return { usd: null, why: 'the rates cannot price this run', rate };
  return { usd, why: null, window: peak ? (inPeak ? 'peak' : 'off-peak') : 'flat', rate };
}

/** Why a model has no rate, with the operator's file as its setting names it; null with one. @param {string} model @param {Record<string, any> | null} local @param {string} file */
export function noRateOf(model, local, file) {
  const { why } = rateOf(model, { local });
  if (why == null) return null;
  return `no rate for ${model} (${why}; ${localCard(local, model) ? file : `${file} ${local ? 'does not name it' : 'is missing or unreadable'}`})`;
}

/** Said before a run whose cost will read unknown, null for a model with a rate. @param {string} model @param {Record<string, any> | null} local @param {string} file */
export function rateWarning(model, local, file) {
  const none = noRateOf(model, local, file);
  return none && `== ${none}: this run's tokens are recorded, its cost is not. Add the model's prices to that file, with the source and the day read.`;
}

/** @typedef {{ model: string, provider: string | null, roles: string[], state: 'priced' | 'stale' | 'local' | 'alias' | 'unknown', price: string | null, source: string | null, checked: string | null, why: string | null }} Covered */

const DAY = 86_400_000;
/** @param {Prices} p */
const shown = (p) => [`$${p.input} in`, `$${p.cache_read} cached`, `$${p.output} out`].join(', ');

/** A Claude name that is no id. @param {string} model */
const isAlias = (model) => isClaudeName(model) && !/^claude-/i.test(model);
/** Where a model's rate is read, priced there or not. @param {Local | undefined} mine @param {Entry | null} entry @param {Rate | null} rate */
const originOf = (mine, entry, rate) => (mine ? { source: mine.file, checked: rate?.checked ?? null } : { source: entry?.source ?? null, checked: entry?.checked ?? null });

/**
 * A model's rate as a person reads it: priced, stale past the catalog's cadence, the operator's own, unknown and why, or an
 * alias (`opus`), whose model the CLI picks: its sessions are priced by the id each ran on.
 * @param {{ model: string, roles: string[] }} m @param {{ locals?: Local[], catalog?: Catalog, now?: Date }} [o] @returns {Covered}
 */
export function coverageOf({ model, roles }, { locals = [], catalog = CATALOG, now = new Date() } = {}) {
  const mine = locals.find((l) => localCard(l.rates, model));
  const entry = entryOf(catalog, model);
  const { rate, why } = rateOf(model, { local: mine?.rates, catalog });
  const of = { model, provider: entry?.provider ?? null, roles, ...originOf(mine, entry, rate) };
  if (!rate && isAlias(model)) return { ...of, state: 'alias', price: null, why: 'the CLI picks its model, and each session is priced by the id it ran on' };
  if (!rate) return { ...of, state: 'unknown', price: null, why };
  if (mine) return { ...of, state: 'local', price: shown(rate.card), why };
  const old = now.getTime() - Date.parse(String(rate.checked)) > catalog.cadence_days * DAY;
  return { ...of, state: old ? 'stale' : 'priced', price: shown(rate.card), why: old ? `not checked in ${catalog.cadence_days} days` : null };
}

/** @param {string[]} argv @param {{ say?: (line: string) => void, get?: (key: string) => string | null, home?: string }} [o] @returns {Promise<number>} */
export async function main(argv, { say = console.log, get, home } = {}) {
  if (argv.length !== 1 || argv[0] !== '--coverage') {
    say('usage: node rational-trains/quality/rates/index.mjs --coverage');
    return 64;
  }
  const { everyModel, settingsHere } = await import('./models.mjs');
  const settings = settingsHere();
  const locals = localRates({ get: get ?? ((key) => settings.get(key)), home });
  const listed = everyModel({ settings, more: Object.keys(CATALOG.models) });
  const rows = listed.map((m) => coverageOf(m, { locals })).map((r) => [r.model, r.provider ?? '?', r.roles.join(', ') || 'none here', r.price ?? 'unknown', r.source ?? 'none', r.checked ?? 'none', r.why ? `${r.state}: ${r.why}` : r.state]);
  say(`Rates per ${CATALOG_FILE} of ${CATALOG.version}, in dollars per million tokens; an operator's own file wins over it.`);
  for (const row of [['model', 'provider', 'roles', 'price', 'source', 'checked', 'state'], ['---', '---', '---', '---', '---', '---', '---'], ...rows]) say(`| ${row.join(' | ')} |`);
  return 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
