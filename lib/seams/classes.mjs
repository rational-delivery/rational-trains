// The analysis classes' words (#2589), for every reader of a class row: the states a class reads, and the reason a row
// carries, its tools and what each says. Pure: the plugin's hooks module loads the Factory Center's core, which reads them.
// The catalogue is ANALYSIS_CLASSES of validate.mjs, the matrix ci/static/classes.mjs.

/**
 * A class's state, the most to do first. `mapped` is no reading: a tool with a baseline serves it, and none was due, since
 * the files alone were read or its tool waits for a coverage build (AFTER_TESTS) this run is not.
 * @type {Readonly<Record<'unmapped' | 'failed' | 'outOfBudget' | 'awaiting' | 'mapped' | 'measured' | 'inapplicable', string>>}
 */
export const CLASS_STATE = Object.freeze({ unmapped: 'unmapped', failed: 'failed to run', outOfBudget: 'out of budget', awaiting: 'awaiting first reading', mapped: 'mapped', measured: 'measured', inapplicable: 'inapplicable' });

/** A class's tools and what each says, as one reason; saidOf() reads it back. @param {{ tool: string, said: string }[]} servers */
export const reasonOf = (servers) => servers.map((s) => `${s.tool}: ${s.said.replaceAll('; ', ', ')}`).join('; ');

/** The tools a reason names and their words; none where it names no tool. @param {string | null | undefined} reason @returns {{ tool: string, said: string }[]} */
export const saidOf = (reason) => String(reason ?? '').split('; ').flatMap((part) => ((m) => (m ? [{ tool: m[1], said: m[2] }] : []))(/^([a-z][a-z0-9-]*): (.+)$/s.exec(part)));
