//   node open-doors-gates.mjs <an installed copy>
// The go, Authority and the tripwire as that copy's own modules read made-up journal rows, its RT_OWNERS the product's
// (#1979, #1981, #1980): one JSON line.
const copy = process.argv[2];
const { AUTHORITY_GRANT, CARS, coveredOf, digestOf, GO_EDIT, goVerdict, GRANT, ownersNow, PLAN } = await import(`${copy}/train/plan-digest.mjs`);
const { AUTHORITY_EDIT, authorityOf } = await import(`${copy}/train/authority.mjs`);
const { checkTripwire } = await import(`${copy}/train/tripwire.mjs`);

const owners = ownersNow();
const AT = '2026-12-04T09:00:00Z';
const plan = new Map([[CARS, '7'], ['lanes', '1']]);
const go = (/** @type {string} */ by) =>
  goVerdict(new Map([...plan, [GO_EDIT, 'e1'], [`${GRANT}e1`, `digest ${digestOf(coveredOf(plan))} at ${AT} by ${by}`], [`${PLAN}e1`, JSON.stringify(Object.fromEntries(coveredOf(plan)))]]), { train: 9, owners }).ok;
const authority = (/** @type {string} */ edit, /** @type {string} */ by) => authorityOf(new Map([[AUTHORITY_EDIT, edit], [`${AUTHORITY_GRANT}a1`, `at ${AT} by ${by}`]]), { owners }).ok;

/** @type {Record<string, any>[]} */
const written = [];
/** A car whose diff changes a CI workflow, against the train's steps `steps`. @param {Record<string, any>[]} steps */
async function trip(steps) {
  try {
    /** @type {string[]} */
    const said = [];
    await checkTripwire({ car: 7, train: 9, pr: 3, base: 'b', head: 'h', files: ['.github/workflows/ci.yml'], sh: () => '', log: (l) => said.push(l), env: {}, owners, steps: async () => steps, inputs: async () => new Map(), write: async (rows) => (written.push(...rows), { ok: true }), now: AT, autopilot: 'soft' });
    return `passed: ${said.join(' ')}`;
  } catch (error) {
    return `held: ${/** @type {Error} */ (error).message}`;
  }
}
const held = await trip([]);
const cleared = await trip(written.map((r) => ({ stepId: r.step_id, title: r.title, status: 'done', why: "the owner's word" })));
console.log(JSON.stringify({ owners, go: [go('example-owner'), go('someone-else')], authority: [authority('a1', 'example-owner'), authority('a1', 'someone-else'), authority('none', 'example-owner')], tripwire: [held, cleared] }));
