import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readGrill, readVerification } from '../../train/grill.mjs';

// protects: [2742-3348d5] quoted replacement text hiding findings or controlling verification and the verdict (unit)
for (const fence of ['```', '~~~~']) {
  for (const heading of ['Smoke', 'Known issues', 'Verdict']) {
    test(`[2742-3348d5] a fenced ${heading} heading does not hide the next real finding (${fence})`, () => {
      const answer = [
        '## Findings', '### G1 [P1] #601: first', 'Replacement:', `${fence}markdown`,
        `## ${heading}`, 'NO GO', fence, '### G2 [P2] #602: second',
        '## Known issues', 'None.', '## Verdict', 'GO WITH CHANGES',
      ].join('\n');
      const parsed = readGrill(answer);
      assert.deepEqual(parsed, { ids: ['G1', 'G2'], word: 'GO WITH CHANGES' });
      const verification = readVerification(JSON.stringify([{ id: 'G1', verdict: 'REJECTED', severity: 'P1' }]), parsed.ids);
      assert.ok(verification.problems.some((p) => /^G2:.*no row/.test(p)), 'verification must require G2');
    });
  }
}

test('[2742-3348d5] quoted findings and an unnamed P2 require no rows, and a quoted verdict has no authority', () => {
  const answer = [
    '```markdown', '## Findings', '### G88 [P1] #601: quoted preamble', '## Verdict', 'NO GO', '```',
    '## Findings', '### G1 [P1] #601: first', '```markdown',
    '### G99 [P1] #601: fake finding', '### [P2] #602: unnamed quoted heading',
    '## Verdict', 'NO GO', '```', '### G2 [P2] #602: second',
    '## Verdict', 'GO WITH CHANGES',
  ].join('\n');
  const parsed = readGrill(answer);
  assert.deepEqual(parsed, { ids: ['G1', 'G2'], word: 'GO WITH CHANGES' });
  const rows = parsed.ids.map((id) => ({ id, verdict: 'REJECTED', severity: 'P2' }));
  assert.deepEqual(readVerification(JSON.stringify(rows), parsed.ids).problems, []);
});

