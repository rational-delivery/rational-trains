// @ts-check
// The billing export the cost views read (#1986): RT_BILLING_EXPORT's table, read or not, one contract for the
// installer, the deployment check and the setup wizard.
import { billingNoteOf, billingSourceOf, NO_BILLING_ROWS } from '../lib/config.mjs';

/** The views that read the billing export, by name: never found by their text. */
export const BILLING_VIEWS = Object.freeze(['v_costs', 'v_gemini_reconcile']);

/** @param {string} view */
export const isBillingView = (view) => BILLING_VIEWS.includes(view);

/** @typedef {{ project: string, dataset: string, table: string }} ExportTable */
/** @typedef {{ state: 'none' | 'read' | 'unread', table: string | null, why: string | null, detail?: string | null }} BillState */

/** <project>.<dataset>.<table> in its parts; null for anything else. @param {string | null | undefined} id @returns {ExportTable | null} */
export function exportTable(id) {
  const m = /^([a-z][a-z0-9-]{4,28}[a-z0-9])\.(\w{1,1024})\.(\w{1,1024})$/.exec(String(id ?? ''));
  return m ? { project: m[1], dataset: m[2], table: m[3] } : null;
}

/** RT_BILLING_EXPORT's raw value read as the config reads it: unset and none are no table. @param {string | null | undefined} raw */
export const billSetting = (raw) => ({ billingExport: raw == null || raw === 'none' ? null : raw, billingUnread: raw == null ? 'RT_BILLING_EXPORT is unset' : raw === 'none' ? 'RT_BILLING_EXPORT is none' : null });

/** @typedef {{ billingExport: string | null, billingUnread: string | null }} BillSetting */

/**
 * The state from the probe's answer, which is null for a table read, or why it was not. @param {BillSetting} cfg
 * @param {(t: ExportTable) => string | null} answer @returns {BillState}
 */
export function billNow(cfg, answer) {
  const table = cfg.billingExport;
  if (table == null) return { state: 'none', table: null, why: cfg.billingUnread };
  const parts = exportTable(table);
  const detail = parts ? answer(parts) : 'not <project>.<dataset>.<table>';
  return detail == null ? { state: 'read', table, why: null } : { state: 'unread', table, why: `RT_BILLING_EXPORT names ${table}, which is not read: ${detail}`, detail };
}

/** A probe's error that says the table is not there or not this account's to read: anything else is no answer. */
const REFUSED = /\b(?:403|404)\b|Not found|Access Denied|permission/i;

/**
 * The export's state for the views: none (the setting's), read (its table answers), or unread (it does not; why says so).
 * `probe` answers true for a table there, false for none, and throws for one it may not read. Any other error of the
 * probe (a 5xx, a timeout, a token gone) is thrown on: it says nothing of the table, so the views stay as they are.
 * @param {BillSetting} cfg @param {(t: ExportTable) => Promise<boolean>} probe @returns {Promise<BillState>}
 */
export async function billState(cfg, probe) {
  const parts = exportTable(cfg.billingExport);
  /** @type {string | null} */
  let detail = null;
  if (cfg.billingExport != null && parts) {
    try {
      if (!(await probe(parts))) detail = 'no such table';
    } catch (error) {
      const said = String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 200);
      if (!REFUSED.test(said)) throw new Error(`RT_BILLING_EXPORT's table could not be checked: ${said}`);
      detail = said;
    }
  }
  return billNow(cfg, () => detail);
}

/** The config the billing views render from, as `bill` says: an export not read is rendered as not read. @template {object} C @param {C} cfg @param {BillState} bill @returns {C} */
export const billConfig = (cfg, bill) => {
  const table = bill.state === 'read' ? bill.table : null;
  const values = { billingExport: table, billingUnread: bill.why, billingSource: billingSourceOf(table, bill.why), billingNote: billingNoteOf(bill.why) };
  return /** @type {C} */ (Object.create(/** @type {object} */ (cfg), Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }]))));
};

/**
 * #1986: RT_BILLING_EXPORT's table read where it says it is, and the installed cost views reading it, or saying the cost
 * is not read where it is none: the deployment check's verdict on them, and its words. With `owners`, whose the views are
 * and its step, they only have to be there: they read that deployment's bill, never `raw` (#2681).
 * @param {{ project: string, dataset: string, raw: string | null, query: (sql: string) => Promise<Array<Record<string, unknown>>>, setup: string, owners?: string | null }} o
 * @returns {Promise<['ok' | 'bad' | 'notMine', string]>}
 */
export async function installedBill({ project, dataset, raw, query, setup, owners = null }) {
  const exists = async (/** @type {ExportTable} */ t) => (await query(`SELECT table_name FROM \`${t.project}.${t.dataset}.INFORMATION_SCHEMA.TABLES\` WHERE table_name = '${t.table}'`)).length > 0;
  /** @type {BillState | null} */
  let bill = null;
  try {
    if (!owners) bill = await billState(billSetting(raw), exists);
  } catch (error) {
    return ['bad', `${String(/** @type {Error} */ (error)?.message ?? error)}: run the check again`];
  }
  if (bill?.state === 'unread') return ['bad', `RT_BILLING_EXPORT's table is not read (${bill.detail}): give it a table this account reads, or none, then ${setup}`];
  let views;
  try {
    views = await query(`SELECT table_name, view_definition FROM \`${project}.${dataset}.INFORMATION_SCHEMA.VIEWS\` WHERE table_name IN (${BILLING_VIEWS.map((v) => `'${v}'`).join(', ')})`);
  } catch (error) {
    return ['bad', `the installed views could not be read: ${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0].slice(0, 200)}`];
  }
  if (!bill) {
    const missing = BILLING_VIEWS.filter((v) => !views.some((r) => String(r.table_name) === v));
    return missing.length ? ['bad', `${missing.join(', ')} not made: ${setup}`] : ['notMine', `kept as they are, ${owners}; they read that deployment's RT_BILLING_EXPORT, not this one's`];
  }
  const off = BILLING_VIEWS.filter((v) => !views.some((r) => String(r.table_name) === v && readsAsSaid(String(r.view_definition ?? ''), bill)));
  if (off.length) return ['bad', `${off.join(', ')} not made as RT_BILLING_EXPORT says (${bill.state === 'read' ? 'reading its table' : 'the cost not read'}): ${setup}`];
  return bill.state === 'read' ? ['ok', "the cost views read RT_BILLING_EXPORT's table"] : ['notMine', billLine(bill)];
}

/** @param {BillState} bill @param {string} [views] */
export const billLine = (bill, views = 'the cost views') => (bill.state === 'read' ? `${views} read ${bill.table}` : `${views} say the cost is not read: ${bill.why}`);

/**
 * Whether an installed billing view reads what `bill` says: the table where it is read, no table and the not-read row
 * where it is not; `definition` is INFORMATION_SCHEMA.VIEWS's view_definition. @param {string} definition @param {BillState} bill
 */
export function readsAsSaid(definition, bill) {
  const text = String(definition);
  return bill.state === 'read' ? text.includes(`\`${bill.table}\``) : text.includes(NO_BILLING_ROWS);
}
