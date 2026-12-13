// @ts-check
// A car merges into its train only when each Done-when ID is cited by a test or says "no test" (#1510), read from the
// journal and the repository at its head, never from GitHub text (#47).
import { systemPrefix } from '../lib/system-root.mjs';
import { ghText } from '../quality/gh.mjs';
import { gcloudToken, query, trainInputsSql } from '../quality/journal.mjs';
import { qualityOff } from '../quality/record.mjs';
import { refreshCommand } from './plan-digest.mjs';

/** @typedef {Record<string, any>} Row */
/** @typedef {(cmd: string, args: string[]) => string} Sh */
/** @typedef {(car: number) => string} Edited the car issue's `updatedAt`, the revision ingest.mjs records */
/** @typedef {(train: number) => unknown} Ingest */

/** @type {Edited} */
const lastEdit = (car) => ghText(['issue', 'view', String(car), '--json', 'updatedAt', '--jq', '.updatedAt']);

const TEST_DIR = /(?:^|\/)(?:tests?|spec|__tests__|e2e)\//;
const TEST_NAME = /(?:^|\/)(?:[^/]+\.(?:test|spec)\.[^/]+|[^/]+_test\.[^/]+|test_[^/]*\.[^/]+)$/;
const PROSE = /\.(?:md|markdown|mdx)$/i;
const BRACKET = /\[(\d+-[^[\]\n]*)\]/g;
// A citation opens a test's quoted name or follows a comment's leading protects:; an ID inside a fixture string holds nothing (PR #1659 R1C1, #1838).
const NAMED = /['"`]\[(\d+-[^[\]\n]*)\]/g;
const PROTECTS = /(?:\/\/+|\/\*+|#+|--|^\s*\*)\s*protects:/i;
// Comments, kept, before strings, blanked: a quote in a comment opens nothing, and a template literal or a triple-quoted string spans lines (PR #1892 C1).
export const TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|`(?:\\[\s\S]|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g;
const FIX = 'cite each ID in the test that holds its item, or add "· no test: <reason>" to an item no test holds, then let a tick ingest the list';
const AGAIN = 'nothing was released; run the queue again';

const why = (/** @type {unknown} */ error) => String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 160);
const tokenOr = (/** @type {() => string} */ token) => {
  try {
    return token();
  } catch {
    return undefined;
  }
};

/** A test by its path alone, in any language: a test folder or a test's file name; prose never. @param {string} file */
export const isTestPath = (file) => !PROSE.test(file) && (TEST_DIR.test(file) || TEST_NAME.test(file));

const FIXTURE_DIR = /(?:^|\/)(?:fixtures?|__fixtures__|testdata|__snapshots__)\//;
// Data by its extension, never code: a test in any language runs, whatever its runner reads (PR #2413 S1, C1).
const DATA = /\.(?:jsonc?|json5|jsonl|ndjson|ya?ml|toml|ini|cfg|conf|env|csv|tsv|txt|log|xml|html?|css|svg|png|jpe?g|gif|webp|ico|pdf|snap|lock|bin|dat|gz|br|zst|zip|tar|base64|b64|golden)$/i;

/** A test path a runner takes alone: a test folder's or a test name's file that is not data, never anything under a fixtures folder (rt#2412). @param {string} file */
export const isRunnableTest = (file) => isTestPath(file) && !FIXTURE_DIR.test(file) && !DATA.test(file);

/** The tick's own ingestion of one train, as a person runs it. @param {number} train */
export const ingestLine = (train) => `node ${systemPrefix()}train/ingest.mjs --refresh --train ${train}`;

/** The queue's: one ingestion of the train under the tick lock, through its own `sh` (#1861). @param {Sh} sh @returns {Ingest} */
export const ingestWith = (sh) => (train) => sh(...refreshCommand(train));

/** Null once the train is ingested; else why it could not be. @param {number} train @param {Ingest} ingest */
export function ingestFailure(train, ingest) {
  try {
    ingest(train);
    return null;
  } catch (error) {
    return `train #${train} could not be ingested (\`${ingestLine(train)}\`: ${why(error)})`;
  }
}

/** The train's newest inputs, the read the station's readers make. @param {number} train @returns {Promise<Row[]>} */
export async function journalRows(train, { queryImpl = query, token = gcloudToken } = {}) {
  const rows = await queryImpl(trainInputsSql([Number(train)]), { token: tokenOr(token), from: 'write' });
  if (!Array.isArray(rows)) throw new Error('the journal gave no rows');
  return rows;
}

/** A file's lines with every string literal blanked to spaces, its line breaks and comments as they are. @param {string} text */
const blankedLines = (text) => text.replace(TOKEN, (t) => (/^[`'"]/.test(t) ? t.replace(/[^\n]/g, ' ') : t)).split('\n');

/** What a line cites: read loosely from its comment's `protects:` on, found in its blanked twin; before it, quoted names alone. @param {string} said @param {string} blank */
function citedIn(said, blank) {
  const at = PROTECTS.exec(blank)?.index ?? said.length;
  return [...said.slice(0, at).matchAll(NAMED), ...said.slice(at).matchAll(BRACKET)].map((m) => m[1]);
}

/** Every `[<car>-…]` a test at `head` holds, keyed by what is in the brackets. @param {number} car @param {string} head @param {Sh} sh */
function citationsOf(car, head, sh) {
  let out = '';
  try {
    out = sh('git', ['-c', 'core.quotePath=false', 'grep', '-z', '-n', '-I', '-F', '-e', `[${car}-`, head, '--']);
  } catch (error) {
    // git grep's exit 1 is "no line matched"; anything else is an unread repository.
    if (/** @type {any} */ (error)?.status !== 1) throw error;
  }
  /** @type {Map<string, string[]>} */
  const cited = new Map();
  /** @type {Map<string, string[]>} */
  const blanked = new Map();
  for (const record of out.split('\n').filter(Boolean)) {
    const [where, line, ...text] = record.split('\0');
    const file = where.slice(head.length + 1);
    if (!isTestPath(file)) continue;
    if (!blanked.has(file)) blanked.set(file, blankedLines(sh('git', ['show', `${head}:${file}`])));
    for (const id of citedIn(text.join('\0'), blanked.get(file)?.[Number(line) - 1] ?? '')) if (id.startsWith(`${car}-`)) cited.set(id, [...(cited.get(id) ?? []), `${file}:${line}`]);
  }
  return cited;
}

/** @param {Map<string, string>} car the car's own inputs, `car:<n>:` cut off */
function declaredOf(car) {
  /** @type {Map<string, 'test' | 'no test'>} */
  const ids = new Map();
  for (const [input, value] of car) {
    if (!input.startsWith('done:') || value === 'none') continue;
    ids.set(input.slice('done:'.length), value.startsWith('no test') ? 'no test' : 'test');
  }
  return ids;
}

/** @param {Map<string, 'test' | 'no test'>} declared @param {Map<string, string[]>} cited */
function problemsOf(declared, cited) {
  const at = (/** @type {string} */ id) => (cited.get(id) ?? []).slice(0, 2).join(', ');
  return [
    ...[...declared].filter(([id, kind]) => kind === 'test' && !cited.has(id)).map(([id]) => `[${id}] is marked test and no test cites it`),
    ...[...declared].filter(([id, kind]) => kind === 'no test' && cited.has(id)).map(([id]) => `[${id}] says "no test:" and a test cites it (${at(id)}): drop its "no test:"`),
    ...[...cited.keys()].filter((id) => !declared.has(id)).map((id) => `[${id.slice(0, 40)}] is cited by a test and the car declares no such ID (${at(id)})`),
  ];
}

/** @typedef {(said: string, plain: string) => Promise<string | null>} Owed rows the station's next tick writes: `plain` with no ingestion */

/**
 * As plan-lint reads it (#1838): rows read before the issue's last edit may lack an item added since. Null when fresh, a
 * hold no ingestion mends, or the rows the next tick writes.
 * @param {number} car @param {string | undefined} revision @param {Edited} read @returns {string | { said: string, plain: string } | null}
 */
function staleRefusal(car, revision, read) {
  let edited;
  try {
    edited = String(read(car) ?? '').trim();
  } catch (error) {
    return `#${car}'s last edit could not be read (${why(error)}): ${AGAIN}`;
  }
  if (edited && revision === edited) return null;
  const said = `#${car}'s Done-when list is not ingested since its last edit (${edited || 'none read'}; the journal's rows are of ${revision ?? 'no revision'})`;
  const plain = `${said}: the station's next tick reads it; ${AGAIN}`;
  return edited ? { said, plain } : plain;
}

/**
 * Null when the car may merge; else why it is refused or held. Every unread journal or repository is a hold, never a pass.
 * Rows the station has not written yet are read again after one `ingest` of the train, where one is given (#1861).
 * @param {{ car: number, train: number, head: string, sh: Sh, rows?: (train: number) => Promise<Row[]>, edited?: Edited, env?: NodeJS.ProcessEnv, log?: (line: string) => void, ingest?: Ingest | null, ingested?: boolean }} o
 * @returns {Promise<string | null>}
 */
export async function doneIdsRefusal({ car, train, head, sh, rows = journalRows, edited = lastEdit, env = process.env, log = (l) => process.stdout.write(`${l}\n`), ingest, ingested }) {
  if (qualityOff(env)) {
    log("== the Done-when IDs check is off: RT_QUALITY_OFF=1 writes no row, so none is read (#1510)");
    return null;
  }
  /** @type {Owed} */
  const owed = async (said, plain) => {
    if (ingested) return `${said}, even after \`${ingestLine(train)}\`: ${AGAIN}`;
    if (!ingest) return plain;
    log(`== done-when IDs: ${said}: ingesting train #${train} once, then reading again`);
    const failed = ingestFailure(train, ingest);
    return failed ? `${said}, and ${failed}: ${AGAIN}` : doneIdsRefusal({ car, train, head, sh, rows, edited, env, log, ingested: true });
  };
  /** @type {Map<string, string>} */
  let own;
  try {
    const prefix = `car:${car}:`;
    own = new Map((await rows(train)).filter((r) => String(r.input).startsWith(prefix)).map((r) => [String(r.input).slice(prefix.length), String(r.value)]));
  } catch (error) {
    return `the car's Done-when IDs could not be read (${why(error)}): ${AGAIN}`;
  }
  const none = `train #${train}'s journal holds no row for #${car}`;
  if (!own.size) return owed(none, `the car's Done-when IDs could not be read (${none} yet; the station's next tick writes them): ${AGAIN}`);
  // A station older than #1509 writes a car's lines and no Done-when row: the car is read as one filed before the IDs.
  if (![...own.keys()].some((k) => k.startsWith('done'))) {
    log(`== done-when IDs: #${car} has no Done-when row (the station that read it predates #1509): not held`);
    return null;
  }
  // ingest.mjs never writes a first `none`: a car read with no IDs has its revision row alone (#1509).
  const count = own.get('done_ids') ?? (own.has('done_revision') ? 'none' : null);
  if (count == null) return `the car's Done-when IDs could not be read (its Done-when rows have no car:${car}:done_ids beside them): ${AGAIN}`;
  const stale = staleRefusal(car, own.get('done_revision'), edited);
  if (typeof stale === 'string') return stale;
  // The read after the ingestion is the verdict, a pass included: these rows are the old ones (PR #1899 C2).
  if (stale) return owed(stale.said, stale.plain);
  if (count.startsWith('refused: ')) return `#${car}'s Done-when list is refused (${count.slice('refused: '.length)}): fix the list on the issue and let a tick ingest it`;
  if (count === 'none' || count === 'no section') {
    log(`== done-when IDs: #${car} has none (${count}): a car filed before the IDs is not held`);
    return null;
  }
  if (!/^\d+$/.test(count)) return `the car's Done-when IDs could not be read (car:${car}:done_ids is "${count.slice(0, 40)}"): ${AGAIN}`;
  let cited;
  try {
    cited = citationsOf(car, head, sh);
  } catch (error) {
    return `the car's tests at ${head.slice(0, 7)} could not be searched (${why(error)}): ${AGAIN}`;
  }
  const declared = declaredOf(own);
  const problems = problemsOf(declared, cited);
  if (problems.length) return `#${car}'s Done-when IDs are not held: ${problems.join('; ')}: ${FIX}`;
  const byTests = [...declared.values()].filter((k) => k === 'test').length;
  log(`== done-when IDs: ${declared.size} of ${declared.size} held (${byTests} by tests, ${declared.size - byTests} no test)`);
  return null;
}

/** The queue's start step, which ingests the train itself (#1861): a refusal throws, step `start`, and the next run takes the car again. @param {Parameters<typeof doneIdsRefusal>[0]} o */
export async function checkDoneIds(o) {
  const refused = await doneIdsRefusal({ ingest: ingestWith(o.sh), ...o });
  if (refused) throw Object.assign(new Error(refused), { step: 'start' });
}
