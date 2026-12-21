import { ghText } from '../quality/gh.mjs';
import { BoardOff } from '../quality/board.mjs';
import { FIELD_IDS } from '../quality/project-fields.mjs';
import { boardId } from './board-id.mjs';
import { addItemById, newField, selectFields, writeValues } from '../lib/code-host/github/board.mjs';

/** By id, which a rename keeps; each is still found by its name. */
export const FIELDS = {
  'Train state': 'PVTSSF_lAHODiDm884BjIEozhlANPc',
  Signal: 'PVTSSF_lAHODiDm884BjIEozhlAyDY',
  Status: FIELD_IDS.Status,
  Version: FIELD_IDS.Version,
  Train: FIELD_IDS.Train,
};
export const LIGHTS = { green: '🟢', red: '🔴', ambulance: '🚑' };

/** GitHub answers with the existing item, so a second call adds nothing. */
export function addToBoard(issue, { gh = ghText, board = boardId({ gh }) } = {}) {
  if (!issue?.id) throw new Error(`#${issue?.number} is not on the board, and its node id was not read to put it there`);
  const made = addItemById(board, issue, { gh });
  if (!made) throw new Error(`#${issue.number} was not put on the board`);
  return made;
}

export const readFields = ({ gh = ghText, board = boardId({ gh }) } = {}) => selectFields(board, { gh });

const fieldNamed = (fields, key) => fields.find((f) => FIELDS[key] && f.id === FIELDS[key]) ?? fields.find((f) => f.name === key) ?? null;

/** Never adds or edits an option. */
export function setOption(itemId, key, option, { gh = ghText, board = boardId({ gh }), fields = readFields({ gh, board }) } = {}) {
  const field = fieldNamed(fields, key);
  if (!field) throw new Error(`the board has no field "${key}"`);
  const choice = field.options?.find((o) => o.name === option);
  if (!choice) throw new Error(`the board's "${field.name}" has no option "${option}"`);
  writeValues({ projectId: board, itemId, writes: [{ fieldId: field.id, type: 'select', value: choice.id }] }, { gh });
}

const SIGNAL_OPTIONS = [
  { name: LIGHTS.green, color: 'GREEN', description: 'green: the next ready train may start (signal.mjs, #705)' },
  { name: LIGHTS.red, color: 'RED', description: 'red: it waits; the reasons are in its signal comment' },
  { name: LIGHTS.ambulance, color: 'ORANGE', description: 'ambulance: an Ambulance train may start, past a red' },
];

/** An existing field's options are never touched. */
export function ensureSignalField({ gh = ghText, board = boardId({ gh }) } = {}) {
  if (board == null) throw new BoardOff();
  const existing = fieldNamed(readFields({ gh, board }), 'Signal');
  if (existing) return { created: false, field: existing };
  const made = newField({ projectId: board, name: 'Signal', type: 'SINGLE_SELECT', options: SIGNAL_OPTIONS }, { gh });
  if (!made?.id) throw new Error('the field "Signal" was not made');
  return { created: true, field: made };
}
