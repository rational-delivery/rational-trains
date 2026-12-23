// The LIST price is every review's cost_usd, whoever pays, so reviewers compare; it is the shipped catalog's (#2594),
// which the Cloud Run image copies beside lib/. A DISCOUNT stays here with its days, never folded in.
import { reviewerSetting } from './reviewer-settings.mjs';
import { CATALOG, usdOf } from '../../quality/rates/index.mjs';

export const GEMINI_RATES = {
  /** @type {Record<string, any>} */
  models: Object.fromEntries(Object.entries(CATALOG.models).filter(([, m]) => m.provider === 'google' && m.status !== 'unknown')),
  // `factor` is what is left of list; `from`/`until` are RT_TIME_ZONE days, both inside. No `from`: NOT in force.
  // quality/views/reviewer_discounts.sql carries the same rows, and a test holds the two equal.
  discounts: [
    {
      name: 'gemini-3.1-pro-50-off-2026',
      reviewer: 'gemini',
      model: 'gemini-3.1-pro-preview',
      factor: 0.5,
      from: null,
      until: '2026-12-31',
      source: 'the owner, 2026-10-13, issue #896: "Gemini 3.1 Pro carries a 50% discount to the end of 2026". Stated by the owner, not read off a price page by a session.',
      read: '2026-10-13',
      // No `from`: the bill shows Pro at full list; set it to the first day the bill shows the 50% on the Pro SKUs.
      billChecked: '2026-10-14',
      onTheBill: false,
    },
    {
      name: 'gemini-4-argon-50-off-launch',
      reviewer: 'gemini',
      model: 'gemini-4-argon',
      factor: 0.5,
      from: '2026-10-14',
      until: '2026-11-30',
      source: 'Vertex AI pricing, Gemini 4 Argon launch price "$2 / $0.10 cached / $10 per 1M through 2026-11-30, then $4 / $0.20 / $20" (read 2026-10-14, issue #974); on the bill as the DISCOUNT credit "Gemini 4 Argon Price Promotion - 50% off".',
      read: '2026-10-14',
      billChecked: '2026-10-14',
      onTheBill: true,
    },
  ],
};

// Null for a model with no price, never an invented one; costOf's costUsd is then null, never 0.
export const listPrice = (model, rates = GEMINI_RATES) => rates.models?.[model] ?? null;

// 'flat': one price. 'base': no request above the long card's `over`, proven. 'long': the largest is above, the whole run
// priced long (an upper bound). 'assumed': the total is above and no request's size is known: base, as the bill charges.
export function priceTier(tokens, model, rates = GEMINI_RATES) {
  const p = listPrice(model, rates);
  if (!p) return null;
  if (!p.long) return 'flat';
  if (Number.isFinite(tokens.largestPrompt)) return tokens.largestPrompt > p.long.over ? 'long' : 'base';
  return (tokens.input ?? 0) + (tokens.cached ?? 0) <= p.long.over ? 'base' : 'assumed';
}

export function zoneDay(at, zone = reviewerSetting('RT_TIME_ZONE')) {
  const t = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(t.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
}

// Of two overlapping discounts, the lower factor applies, once.
export function discountOn(model, at, rates = GEMINI_RATES) {
  const day = zoneDay(at);
  if (!day) return null;
  const inForce = (rates.discounts ?? []).filter((d) => d.model === model && d.from && d.until && d.from <= day && day <= d.until && Number.isFinite(d.factor));
  return inForce.sort((x, y) => x.factor - y.factor)[0] ?? null;
}

export function costOf(tokens, model, at, rates = GEMINI_RATES) {
  const base = listPrice(model, rates);
  if (!base) return { costUsd: null, costEffectiveUsd: null, discount: null, tier: null };
  const tier = priceTier(tokens, model, rates);
  const p = tier === 'long' ? base.long : base;
  const round = (v) => Math.round(v * 1000) / 1000;
  const list = usdOf({ input: tokens.input ?? 0, cache_read: tokens.cached ?? 0, output: tokens.output ?? 0 }, p);
  const d = discountOn(model, at, rates);
  return { costUsd: round(list), costEffectiveUsd: round(list * (d ? d.factor : 1)), discount: d ? { name: d.name, factor: d.factor, until: d.until } : null, tier };
}
