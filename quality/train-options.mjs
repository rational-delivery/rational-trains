import { boardFields, fieldOf } from './board.mjs';
import { hostText } from './host.mjs';
import { boards } from '../lib/code-host/hosts.mjs';
import { parse, versionToken } from '../train/version-words.mjs';

const { fieldOptions, newField, writeOptions } = boards;

export const TRAIN_MARK = '🚅';
export const KIND_MARKS = { standard: TRAIN_MARK, ambulance: '🚑💉', cart: '🛒' };

// The option is found by this description: the label carries no number.
export const trainDescription = (train) => `train #${Number(train)}`;

// U+1FAF5 U+26CF U+FE0F; the label's last part, after the flags.
export const MANUAL_MARK = '🫵⛏️';
const MARK_TAIL = ` · ${MANUAL_MARK} ·`;
// GitHub may store the name without the U+FE0F.
const MARK_END = / · \u{1FAF5}\u{26CF}\u{FE0F}? ·$/u;

// Same but for U+FE0F, so a name GitHub stored without it is not rewritten on every run.
export const sameName = (a, b) => String(a ?? '').replace(/\u{FE0F}/gu, '') === String(b ?? '').replace(/\u{FE0F}/gu, '');

const SHORT_NAME_MAX = 20;

// GitHub refuses a single select's list past this.
const OPTIONS_MAX = 100;

export const cutName = (s) => (s.length > SHORT_NAME_MAX ? `${s.slice(0, SHORT_NAME_MAX - 1).trimEnd()}…` : s);

// A journal row's label parts (#1112: the writer and the status MCP's board tool): its version as the release reads it.
export const recordedFacts = (row) => ({
  version: row.version && parse(versionToken(row.version) ?? '') ? versionToken(row.version) : null,
  kind: row.kind && Object.hasOwn(KIND_MARKS, row.kind) ? row.kind : 'standard',
  shortName: row.shortName == null ? null : cutName(String(row.shortName)),
});

const versionKey = (v) => String(v).split('.').map(Number);
const byVersion = (a, b) => {
  const [x, y] = [versionKey(a), versionKey(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

export function versionRange(versions = []) {
  const all = [...new Set((versions ?? []).filter((v) => /^\d+(\.\d+)+$/.test(String(v))))].sort(byVersion); // nosemgrep: javascript.lang.security.audit.detect-redos -- each repetition starts with a dot that \d cannot match, so nothing backtracks: linear
  if (!all.length) return null;
  return all.length === 1 ? all[0] : `${all[0]}–${all.at(-1)}`;
}

// "🚅 · 2026-10-07 · Valuables Post-Launch · v0.5.3 · 🚩🚩 · 🫵⛏️ ·": the closing dot keeps GitHub's own figures apart.
export function trainLabel({ kind = 'standard', started, shortName, version = null, flags = 0, manual = false }) {
  const parts = [KIND_MARKS[kind] ?? TRAIN_MARK, started, shortName, ...(version ? [`v${version}`] : []), ...(flags > 0 ? ['🚩'.repeat(flags)] : []), ...(manual === true ? [MANUAL_MARK] : [])];
  return `${parts.join(' · ')} ·`;
}

// Keeps the option's 🚩s: the flag registry is today's, and a flag removed later would take one off.
export function withFlagsOf(label, oldName) {
  const had = (String(oldName ?? '').match(/🚩/gu) ?? []).length;
  const has = (String(label).match(/🚩/gu) ?? []).length;
  if (had <= has) return label;
  const flags = '🚩'.repeat(had);
  if (has) return String(label).replace(/🚩+/u, flags);
  const text = String(label);
  return text.endsWith(MARK_TAIL) ? `${text.slice(0, -MARK_TAIL.length)} · ${flags}${MARK_TAIL}` : text.replace(/ ·$/, ` · ${flags} ·`);
}

export const hasMark = (name) => MARK_END.test(String(name ?? ''));

export function withMark(name, on) {
  const text = String(name ?? '');
  const bare = text.replace(MARK_END, ' ·');
  if (on && hasMark(text)) return text;
  if (!on) return bare;
  return bare.endsWith(' ·') ? `${bare.slice(0, -2)}${MARK_TAIL}` : `${bare}${MARK_TAIL}`;
}

// manual null keeps the option's mark: a failed read never adds or removes it.
export function optionName({ old, label, relabel = true, manual = null }) {
  const base = relabel ? withFlagsOf(label, old) : withVersionOf(String(old), label);
  return withMark(base, manual == null ? hasMark(old) : manual === true);
}

const VERSION_PART = / · v\d[^·]* ·/u;

// A kept name still takes the label's version: it never comes from the store, and a renumbered train read the old one.
export function withVersionOf(name, label) {
  const version = String(label ?? '').match(VERSION_PART)?.[0];
  return version && VERSION_PART.test(name) ? name.replace(VERSION_PART, version) : name;
}

export const numberOf = (option) => Number(String(option?.description ?? '').match(/\btrain #(\d+)\b/)?.[1] ?? String(option?.name ?? '').match(/· #(\d+) ·/)?.[1] ?? NaN);
export const isTrain = (option, train) => numberOf(option) === Number(train);

const sortKey = (option) => {
  const date = String(option?.name ?? '').match(/(\d{4}-\d{2}-\d{2})/)?.[1];
  const n = numberOf(option);
  return date ? `${date} ${String(Number.isFinite(n) ? n : 0).padStart(8, '0')}` : '';
};

/**
 * The label's version as numbers, a range by its upper end (`v0.1.239–0.5.0.0` reads 0.5.0.0), or null with none.
 * @param {{ name?: string } | null | undefined} option @returns {number[] | null}
 */
export const versionOf = (option) => {
  // Anchored to the version's own slot, as VERSION_PART is: a short name such as "Parser v2.0" is not a version.
  const m = String(option?.name ?? '').match(/ · v(\d+(?:\.\d+)+)(?:[–-](\d+(?:\.\d+)+))? ·/u);
  return m ? (m[2] ?? m[1]).split('.').map(Number) : null;
};

/**
 * Newest first, by version (#315: the label's date is the forming or start date, so a train formed early sat below
 * later ones); a missing segment is lower, so the cart 0.5.17.1 sorts above its train 0.5.17. Below every versioned
 * option, the old key: the date, then the issue number; an option with neither sorts last.
 * @param {{ name?: string, description?: string }} a @param {{ name?: string, description?: string }} b @returns {number}
 */
function compareOptions(a, b) {
  const va = versionOf(a);
  const vb = versionOf(b);
  if (va && vb) {
    for (let i = 0; i < Math.max(va.length, vb.length); i += 1) if ((va[i] ?? -1) !== (vb[i] ?? -1)) return (vb[i] ?? -1) - (va[i] ?? -1);
    return 0;
  }
  if (va || vb) return va ? -1 : 1;
  const ka = sortKey(a);
  const kb = sortKey(b);
  return ka === kb ? 0 : ka < kb ? 1 : -1;
}

// The whole list sorted, not one option inserted (#315): the first write after a release orders the options already there.
// A stable sort, so options that compare equal keep their places; each keeps its id, which the write needs.
export function placeOption(options, option) {
  const added = typeof option === 'string' ? { name: option } : option;
  return [...options, added].sort(compareOptions);
}

// Throws when an option the field list shows is missing from the read: the write would delete it with its cars' values.
export function readTrainOptions(field, { gh = hostText } = {}) {
  const options = fieldOptions(field.id, { gh });
  const lost = (field.options ?? []).filter((o) => !options.some((x) => x.id === o.id));
  if (lost.length) throw new Error(`the Train options read by id miss ${lost.length} the field list shows: nothing written`);
  const described = options.map((o) => (Number.isFinite(numberOf(o)) && !/\btrain #\d+\b/.test(o.description ?? '') ? { ...o, description: trainDescription(numberOf(o)) } : o));
  return { described, filled: described.some((o, i) => o.description !== options[i].description) };
}

// Every option is re-sent with its id (without it, it is recreated and its cars' values lost) and its description.
export function ensureTrainOption(args) {
  return ensureTrainOptionNamed(args)?.id ?? null;
}

const labelKey = (name) => {
  // The closing dot off first: with nothing after the short name, it ends `Name ·`.
  const parts = String(name ?? '').replace(/ ·$/, '').split(' · ');
  return parts.length >= 3 && parts[2] ? `${parts[0]} · ${parts[2]}` : null;
};

// An option whose description was cleared by hand is taken back by kind and short name; more than one throws.
export function orphanOption(options, train, label) {
  const key = labelKey(label);
  if (!key) return null;
  const orphans = (options ?? []).filter((o) => !Number.isFinite(numberOf(o)) && labelKey(o.name) === key);
  if (orphans.length > 1) throw new Error(`${orphans.length} Train options with no description read as #${Number(train)}'s (${orphans.map((o) => `"${o.name}"`).join(', ')}): give the right one the description "${trainDescription(train)}" on the board`);
  return orphans[0] ?? null;
}

/** Null, with nothing written, where the field is full and has no option of this train's (#2574). */
export function ensureTrainOptionNamed({ projectId, fields, train, label, relabel = true, manual = null, gh = hostText }) {
  const field = fieldOf(fields, 'Train');
  const added = { name: label, description: trainDescription(train) };
  if (!field) {
    const option = newField({ projectId, name: 'Train', type: 'SINGLE_SELECT', options: [added] }, { gh }).options.find((o) => isTrain(o, train));
    return { id: option.id, name: option.name };
  }
  let { described, filled } = readTrainOptions(field, { gh });
  const write = (list) => writeOptions(field.id, list, { gh });
  let found = described.find((o) => isTrain(o, train));
  if (!found) {
    const orphan = orphanOption(described, train, label);
    if (orphan) {
      found = { ...orphan, description: trainDescription(train) };
      described = described.map((o) => (o.id === orphan.id ? found : o));
      filled = true;
      process.stderr.write(`== train option: "${orphan.name}" had no description; read as #${Number(train)}'s and described again\n`);
    }
  }
  if (found) {
    const computed = optionName({ old: found.name, label, relabel, manual });
    const name = sameName(computed, found.name) ? found.name : computed;
    if (name === found.name && !filled) return { id: found.id, name };
    // A new label can carry a new start date: placed again by it.
    const rest = described.filter((o) => o.id !== found.id);
    write(name === found.name ? described : placeOption(rest, { ...found, name }));
    return { id: found.id, name };
  }
  if (described.length >= OPTIONS_MAX) {
    process.stderr.write(`== train option: the Train field is full (${OPTIONS_MAX} options): #${Number(train)}'s label is not written; free options on the board, the oldest released trains' first\n`);
    return null;
  }
  const option = write(placeOption(described, added)).find((o) => isTrain(o, train));
  return { id: option.id, name: option.name };
}

// Names from a fresh read right before the one write: a list read before a slow loop undid changes made meanwhile.
export function renameTrainOptions(rename, { gh = hostText } = {}) {
  const field = fieldOf(boardFields({ gh }).fields, 'Train');
  if (!field) throw new Error('the board has no Train field');
  const { described } = readTrainOptions(field, { gh });
  const renamed = new Map();
  for (const o of described) {
    const name = rename(o);
    if (name != null && !sameName(name, o.name)) renamed.set(o.id, name);
  }
  if (renamed.size) writeOptions(field.id, described.map((o) => ({ ...o, name: renamed.get(o.id) ?? o.name })), { gh });
  return renamed;
}
