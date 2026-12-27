// @ts-check
// Every model the factory can select, read from the place that selects it, never typed here (#2594): the model settings,
// the train templates' lines, the reviewers' own constants and telemetry's list.
import fs from 'node:fs';
import path from 'node:path';

import { CODEX_MODEL, DEEPSEEK_SERVED, servedBy } from '../../cloud-reviewer/lib/served-models.mjs';
import { carReviewers } from '../../lib/reviewers.mjs';
import { closeoutReviewerList, loadSettings, REGISTRY } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { TEXTS } from '../../train/setup/templates.mjs';
import { TEMPLATES } from '../../lib/issue-templates.mjs';

/** @typedef {Pick<import('../../lib/settings.mjs').Settings, 'get' | 'resolve'>} Settings */
/** @typedef {{ model: string, roles: string[] }} Selected */

export const CONDUCTOR = 'DISPATCH_CONDUCTOR_MODEL';
export const DEVELOPER = 'DISPATCH_SUBAGENT_MODEL';
/** A model setting's role; `on`: the reviewers whose list turns it on. A setting with no line here is its own name, always on. @type {Record<string, { role: string, on?: string[] }>} */
const ROLES = {
  [CONDUCTOR]: { role: 'conductor' },
  [DEVELOPER]: { role: 'developer' },
  RT_SONNET_MODEL: { role: 'Sonnet review' },
  RT_AGY_MODEL: { role: 'Gemini review', on: ['gemini'] },
  REVIEW_MODEL: { role: 'Gemini review in one request', on: ['gemini_toolless'] },
  RT_DEEPSEEK_MODEL: { role: 'DeepSeek review', on: ['deepseek_agentic', 'close-out deepseek'] },
  RT_KIMI_MODEL: { role: 'Kimi review', on: ['kimi_agentic'] },
  RT_CLAUDE_TRAIN_MODEL: { role: 'Claude close-out review', on: ['close-out claude'] },
  RT_TEST_AUTHOR_MODELS: { role: 'test author' },
  RT_TEST_AUTHOR_CODEX_MODEL: { role: 'Codex test author', on: ['codex', 'close-out codex'] },
  // The panel records its tokens and no cost, so no train's figure waits for these two rates.
  RT_MARKET_PANEL_MODEL: { role: 'market panel', on: [] },
  RT_MARKET_SYNTHESIS_MODEL: { role: 'market synthesis', on: [] },
};
const CODEX_REVIEW = { role: 'Codex review', on: ['codex', 'close-out codex'] };

/** What a setting's value runs: DeepSeek's names the served id, and Codex's author with none runs Codex's own model. @param {string} variable @param {string | null | undefined} value */
function modelsOf(variable, value) {
  if (variable === 'RT_TEST_AUTHOR_CODEX_MODEL') return [value ?? CODEX_MODEL];
  const names = String(value ?? '').split(',').map((n) => n.trim()).filter(Boolean);
  return variable === 'RT_DEEPSEEK_MODEL' ? names.map(servedBy) : names;
}

/** @param {[string, string][]} pairs @returns {Selected[]} one a model, in the order first named */
function byModel(pairs) {
  /** @type {Map<string, Set<string>>} */
  const found = new Map();
  for (const [model, role] of pairs) found.set(model, (found.get(model) ?? new Set()).add(role));
  return [...found].map(([model, roles]) => ({ model, roles: [...roles].filter(Boolean) }));
}

/** @param {Settings} settings @returns {{ role: string, on?: string[], variable: string, models: string[] }[]} */
const selections = (settings) => [
  ...REGISTRY.filter((e) => /_MODELS?$/.test(e.variable)).map((e) => ({ ...(ROLES[e.variable] ?? { role: e.variable }), variable: e.variable, models: modelsOf(e.variable, settings.get(e.key)) })),
  { ...CODEX_REVIEW, variable: 'CODEX_MODEL', models: [CODEX_MODEL] },
];

/** @param {Settings} settings */
const closeoutOf = (settings) => (closeoutReviewerList(settings.get('closeoutReviewers')) ?? []).map((name) => `close-out ${name}`);
/** The reviewers a deployment's two lists start. @param {Settings} settings @returns {string[]} */
export const reviewersOf = (settings) => [...carReviewers(() => /** @type {import('../../lib/settings.mjs').Settings} */ (settings)).keys, ...closeoutOf(settings)];

/**
 * The model each role of a deployment's trains runs on. `named`: a train's own lines over the settings, by variable;
 * `more`: roles the settings do not hold, each running train's developer.
 * @param {Settings} settings @param {{ reviewers?: string[], named?: Record<string, string | null | undefined>, more?: { model: string, role: string }[] }} [o]
 */
export function chosenModels(settings, { reviewers = reviewersOf(settings), named = {}, more = [] } = {}) {
  // With no list naming Codex its author has a role of its own only on a model the settings name, never on Codex's default.
  const codexAuthor = settings.get('testAuthorCodexModel') == null ? null : 'RT_TEST_AUTHOR_CODEX_MODEL';
  const on = selections(settings).filter((s) => !s.on || s.variable === codexAuthor || s.on.some((r) => reviewers.includes(r)));
  const own = (/** @type {{ variable: string, models: string[] }} */ s) => (named[s.variable] ? [String(named[s.variable])] : s.models);
  return byModel([...on.flatMap((s) => own(s).map((m) => /** @type {[string, string]} */ ([m, s.role]))), ...more.map((m) => /** @type {[string, string]} */ ([m.model, m.role]))]);
}

/** The settings of the checkout this runs in. */
export const settingsHere = () => loadSettings();
/** The defaults a release ships, whatever this machine or product sets. */
const shipped = () => loadSettings({ env: {}, root: null, localDir: null });

const MODEL_LINE = /^\*\*(Developer|Conductor) model:\*\* (\S+)$/gm;
/** @param {string} root @returns {[string, string][]} */
const templateModels = (root) => TEMPLATES.flatMap((t) => [...fs.readFileSync(path.join(root, TEXTS, t), 'utf8').matchAll(MODEL_LINE)].map(([, who, model]) => /** @type {[string, string]} */ ([model, who.toLowerCase()])));
/** @param {string} root @returns {string[]} */
const telemetryModels = (root) => JSON.parse(fs.readFileSync(path.join(root, 'quality/telemetry/fields.json'), 'utf8')).lists.model;

/**
 * The supported set: every model a default, a template, a constant or telemetry's list names, and what `settings` sets
 * over the defaults; `more` are ids listed with no role.
 * @param {{ settings?: Settings, root?: string, more?: string[] }} [o]
 */
export function everyModel({ settings = shipped(), root = systemRoot(), more = [] } = {}) {
  const from = (/** @type {Settings} */ s) => selections(s).flatMap((x) => x.models.map((m) => /** @type {[string, string]} */ ([m, x.role])));
  const served = Object.values(DEEPSEEK_SERVED).map((m) => /** @type {[string, string]} */ ([m, 'DeepSeek review']));
  return byModel([...from(settings), ...from(shipped()), ...templateModels(root), ...served, ...[...telemetryModels(root), ...more].map((m) => /** @type {[string, string]} */ ([m, '']))]);
}
