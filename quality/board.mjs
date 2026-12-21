import { ghText } from './gh.mjs';
import { config } from '../lib/config.mjs';
import { addItem, fieldList, itemValuesOf, projectView, writeValues } from '../lib/code-host/github/board.mjs';
import { loadSettings, NONE } from '../lib/settings.mjs';

export const BOARD = Object.freeze({
  get owner() {
    return config().repoOwner;
  },
  get number() {
    return config().boardNumber;
  },
});

export { ghText };

/** RT_BOARD_NUMBER unset or none is no board, never the first deployment's (#209). */
export function boardOn({ settings = loadSettings() } = {}) {
  const number = settings.get('boardNumber');
  return number != null && number !== NONE;
}

export class BoardOff extends Error {
  constructor() {
    super('no board: RT_BOARD_NUMBER is none or unset');
    this.name = 'BoardOff';
  }
}

// By id, as the columns get renamed for reading; a field not listed is found by its name.
export const FIELD_IDS = {
  Version: 'PVTF_lAHODiDm884BjIEozhkuciI',
  'PR to live (min)': 'PVTF_lAHODiDm884BjIEozhkucjk',
  Rounds: 'PVTF_lAHODiDm884BjIEozhkuckE',
  'Test runs': 'PVTF_lAHODiDm884BjIEozhkucmU',
  'Passed (%)': 'PVTF_lAHODiDm884BjIEozhkucpA',
  'Findings real': 'PVTF_lAHODiDm884BjIEozhkucpE',
  'Findings false': 'PVTF_lAHODiDm884BjIEozhkucqA',
  'Cost (USD)': 'PVTF_lAHODiDm884BjIEozhkucss',
  'To Pay (USD)': 'PVTF_lAHODiDm884BjIEozhkvVQU',
  'API price (USD)': 'PVTF_lAHODiDm884BjIEozhkviyc',
  'Human equivalent (h)': 'PVTF_lAHODiDm884BjIEozhkvizY',
  Live: 'PVTF_lAHODiDm884BjIEozhkucto',
  Train: 'PVTSSF_lAHODiDm884BjIEozhku5XA',
  'Car #': 'PVTF_lAHODiDm884BjIEozhkv62g',
  'Tests passed (%)': 'PVTF_lAHODiDm884BjIEozhk59iA',
  'Flaky runs': 'PVTF_lAHODiDm884BjIEozhk59j8',
  'Dev Time (min)': 'PVTF_lAHODiDm884BjIEozhk6PbE',
  'Release Time (min)': 'PVTF_lAHODiDm884BjIEozhk6PcA',
  Status: 'PVTSSF_lAHODiDm884BjIEozhh9l14',
};
const KEY_OF_ID = Object.fromEntries(Object.entries(FIELD_IDS).map(([key, id]) => [id, key]));

export const fieldOf = (fields, key) => (fields ?? []).find((f) => f.id === FIELD_IDS[key]) ?? (fields ?? []).find((f) => f.name === key);

export function boardFields({ gh = ghText, on = boardOn() } = {}) {
  if (!on) throw new BoardOff();
  const projectId = projectView({ key: 'id' }, { gh });
  const fields = fieldList({}, { gh });
  const fieldIds = Object.fromEntries(fields.map((f) => [f.name, f.id]));
  for (const key of Object.keys(FIELD_IDS)) {
    const f = fieldOf(fields, key);
    if (f) fieldIds[key] = f.id;
  }
  return { projectId, fields, fieldIds };
}

export function valuesOf(node) {
  const out = {};
  for (const v of node?.fieldValues?.nodes ?? []) {
    const name = KEY_OF_ID[v?.field?.id] ?? v?.field?.name;
    if (!name) continue;
    out[name] = v.optionId ?? v.text ?? v.date ?? v.number ?? null;
  }
  return out;
}

export function same(type, current, next) {
  if (next == null) return current == null;
  if (current == null) return false;
  return type === 'number' ? Number(current) === Number(next) : String(current) === String(next);
}

// Read so a write sends only what changed: field writes count against ~500/hour. Adds the issue to the board when it is not on it yet.
export function itemState(issue, { gh = ghText, on = boardOn() } = {}) {
  if (!on) throw new BoardOff();
  const node = itemValuesOf(issue, { gh });
  const found = node.projectItems?.nodes?.find((n) => n?.project?.number === BOARD.number);
  if (found) return { id: found.id, values: valuesOf(found) };
  return { id: addItem(node.url, { gh }), values: {} };
}

/** Puts an issue on the board with a Status the board already has as an option. */
export function setStatusOf(issue, status, { gh = ghText } = {}) {
  const { projectId, fields } = boardFields({ gh });
  const field = fieldOf(fields, 'Status');
  const option = field?.options?.find((o) => o.name === status)?.id;
  const { id: itemId } = itemState(issue, { gh });
  if (option) writeValues({ projectId, itemId, writes: [{ fieldId: field.id, type: 'select', value: option }] }, { gh });
}

export const itemOf = (issue, opts) => itemState(issue, opts).id;
