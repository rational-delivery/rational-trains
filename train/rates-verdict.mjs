// @ts-check
// The model of each role and its rate's state (#2594), as setup, the deployment check and a train's make-up say them.
import fs from 'node:fs';
import path from 'node:path';

import { CODEX_MODEL } from '../cloud-reviewer/lib/served-models.mjs';
import { stateDir } from '../lib/files.mjs';
import { CODEX_RATES_FILE, coverageOf, localRates } from '../quality/rates/index.mjs';
import { chosenModels, CONDUCTOR, DEVELOPER, reviewersOf } from '../quality/rates/models.mjs';
import { carLines, CODEX_DEFAULT, DEFAULT_EXECUTOR, executorModel, trainLines } from './settings.mjs';
import { ok, warn } from './verdict.mjs';

/** @typedef {import('../quality/rates/index.mjs').Covered} Covered */
/** @typedef {{ home?: string, catalog?: import('../quality/rates/index.mjs').Catalog, now?: Date }} Read  catalog and now: a test's */

/** @param {string | null | undefined} model */
const codexNamed = (model) => (model === CODEX_DEFAULT ? CODEX_MODEL : model);

/** The developers' model of each train not yet arrived, as its last start asked for it: a Codex train's is in no setting. @param {string} dir the deployment's state folder */
function trainDevelopers(dir) {
  let trains;
  try {
    trains = JSON.parse(fs.readFileSync(path.join(dir, 'snapshot.json'), 'utf8')).status?.trains;
  } catch {
    // No dispatcher has written one yet.
  }
  return (Array.isArray(trains) ? trains : []).filter((t) => !['arrived', 'closed'].includes(t.state) && t.roles?.developers?.model).map((t) => ({ model: String(codexNamed(t.roles.developers.model)), role: `developer of train #${t.train}` }));
}

/** @param {Covered} r */
const stateSaid = (r) => (r.state === 'local' ? `local (${r.source})` : ['unknown', 'alias'].includes(r.state) ? `${r.state} (${r.why})` : `${r.state} (${r.source}, checked ${r.checked})`);

/**
 * @param {Read & { settings: import('../lib/settings.mjs').Settings, home: string, deployment: string | null, reviewers?: string[] }} o reviewers: the lists setup is about to write
 * @returns {import('./verdict.mjs').Verdict}
 */
export function ratesVerdict({ settings, home, deployment, reviewers, catalog, now }) {
  const locals = localRates({ get: (key) => settings.get(key), home });
  const rows = chosenModels(settings, { reviewers, more: trainDevelopers(stateDir(home, deployment)) }).map((m) => coverageOf(m, { locals, catalog, now }));
  const lacking = rows.filter((r) => r.state === 'unknown' || r.state === 'stale');
  /** @type {Map<string, string[]>} */
  const said = new Map();
  for (const r of [...lacking, ...rows.filter((x) => !lacking.includes(x))]) said.set(stateSaid(r), [...(said.get(stateSaid(r)) ?? []), `${r.roles.join(' and ')} ${r.model}`]);
  const note = [...said].map(([state, who]) => `${who.join(', ')}: ${state}`).join('; ');
  if (!rows.some((r) => r.state === 'unknown')) return (lacking.length ? warn : ok)(note);
  return warn(`${note}. A run on a model with no rate keeps its tokens and no cost: an update of Rational Trains may price it, or your own rates file (${CODEX_RATES_FILE} for a Codex model)`);
}

/**
 * The rates of a train being formed: its own model lines and its cars' reviewers over the settings.
 * @param {{ train: number, body?: string, cars?: Record<string, { body?: string }> }} f plan-lint's facts @param {Read & { settings: import('../lib/settings.mjs').Settings }} o
 * @returns {Covered[]}
 */
export function trainRates(f, { settings, home, catalog, now }) {
  const { set } = trainLines(f.body ?? '', f.train);
  const { model } = executorModel(set.developerExecutor ?? DEFAULT_EXECUTOR, set.developerModel, f.train);
  const listed = reviewersOf(settings);
  const perCar = listed.filter((r) => !r.startsWith('close-out '));
  const cars = Object.entries(f.cars ?? {}).flatMap(([n, c]) => carLines(c?.body ?? '', Number(n)).set.reviewers ?? perCar);
  const reviewers = [...listed.filter((r) => !perCar.includes(r)), ...cars];
  const locals = localRates({ get: (key) => settings.get(key), home });
  return chosenModels(settings, { reviewers, named: { [DEVELOPER]: codexNamed(model), [CONDUCTOR]: set.conductorModel } }).map((m) => coverageOf(m, { locals, catalog, now }));
}
