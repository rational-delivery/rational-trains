// @ts-check
// A locked bug-fix car merges into its train only with its test as its author left it (#1741, locked-tests.md §3), read
// from the journal and the repository at its head, never from GitHub text (#47).
import { authorsOf } from '../lib/execution-identity.mjs';
import { ofRepo } from '../quality/journal.mjs';
import { qualityOff } from '../quality/record.mjs';
import { lockAt, rowsOf, short, text, why } from './locked-reports.mjs';
import { armOf } from './settings.mjs';

/** @typedef {import('./locked-reports.mjs').Sh} Sh */
/** @typedef {import('./locked-reports.mjs').Read} Read */

const AGAIN = 'nothing was released; run the queue again';
const FIX = "a locked file is its author's alone: put it back as the author's commit has it (git checkout <commit> -- <path>), and flag a test you think wrong (locked-tests.mjs flag, locked-tests.md §4); never edit, move or delete it";

/** The car's first GO in its train, read whole: a gate_runs older than its marks (#1739) is a GO that marked nothing. @param {number} car @param {number} train @param {Read} o */
async function goOf(car, train, o) {
  const sql = `SELECT * FROM \`{{project}}.{{dataset}}.gate_runs\` WHERE car_issue = ${Math.trunc(car)} AND train_issue = ${Math.trunc(train)} AND verdict = 'GO' AND ${ofRepo(null, { raw: true })} ORDER BY recorded_at LIMIT 1`;
  const [row] = await rowsOf(sql, o);
  return row ? { bugFix: String(row.bug_fix) === 'true', lockedTest: text(row.locked_test), marked: 'bug_fix' in row } : null;
}

/** @param {{ bugFix: boolean, marked: boolean } | null} go @param {string | null} arm @param {number} train */
const armSaid = (go, arm, train) => (!go ? `has no GO row in train #${train}` : !go.marked ? 'has a GO row from before the marks (gate_runs has no bug_fix column yet; setup.sh --tables adds it)' : arm ? `is not locked (${arm})` : 'was no bug fix at its GO');

/**
 * An unread journal or repository is a hold, never a pass.
 * @param {{ car: number, train: number, head: string, sh: Sh, env?: NodeJS.ProcessEnv, log?: (line: string) => void, authors?: typeof authorsOf } & Read} o
 * @returns {Promise<string | null>}
 */
export async function lockedTestRefusal({ car, train, head, sh, env = process.env, log = (l) => process.stdout.write(`${l}\n`), authors = authorsOf, ...read }) {
  if (qualityOff(env)) {
    log('== the locked-test check is off: RT_QUALITY_OFF=1 writes no row, so none is read (#1741)');
    return null;
  }
  let go;
  try {
    go = await goOf(car, train, read);
  } catch (error) {
    return `#${car}'s GO could not be read for its locked test (${why(error)}): ${AGAIN}`;
  }
  const arm = go?.bugFix ? armOf(car, go) : null;
  if (arm !== 'locked') {
    log(`== locked test: #${car} ${armSaid(go, arm, train)}: no lock to hold`);
    return null;
  }
  let at;
  try {
    at = await lockAt({ car, head, sh, authors: authors(car), ...read });
  } catch (error) {
    return `#${car}'s locked test could not be read at ${short(head)} (${why(error)}): ${AGAIN}`;
  }
  if (!at.lock) return `#${car} is a bug fix of the locked arm by its GO, and the journal holds no locked test and no none answer for it: its test is written before the developer's first commit (locked-tests.mjs write), and a write stopped after its commit, before its record (#1775), leaves it here too. It stays held: a block for the conductor, never a pass`;
  if (at.lock.state === 'none') log(`== locked test: #${car} has none (${at.lock.reason ?? 'no reason recorded'}): it goes on unlocked`);
  else if (at.problems.length) return `#${car}'s locked test is not held at ${short(head)}: ${at.problems.join('; ')}: ${FIX}`;
  else log(`== locked test: ${at.lock.files.length} file(s) by ${at.lock.author}, revision ${at.lock.revision}, held at ${short(head)}`);
  return null;
}

/** @param {Parameters<typeof lockedTestRefusal>[0]} o */
export async function checkLockedTests(o) {
  const held = await lockedTestRefusal(o);
  if (held) throw Object.assign(new Error(held), { step: 'start' });
}
