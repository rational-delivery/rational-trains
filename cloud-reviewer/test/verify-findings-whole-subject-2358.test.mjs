import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

import { commentsSaid } from '../../ci/test/fixtures/issue-gh.mjs';

// Reach the private reader without changing its implementation or writing a copy of the module.
// An alias also works if the fix makes subjectOf a public export.
const verifierUrl = new URL('../verify-findings.mjs?locked-test-2358', import.meta.url).href;
register(`data:text/javascript,${encodeURIComponent(`
  export async function load(url, context, next) {
    const loaded = await next(url, context);
    if (url !== ${JSON.stringify(verifierUrl)}) return loaded;
    const source = typeof loaded.source === 'string' ? loaded.source : new TextDecoder().decode(loaded.source);
    return { ...loaded, source: source + '\\nexport { subjectOf as readSubjectForTest };\\n' };
  }
`)}`, import.meta.url);
const verifier = await import(verifierUrl);
const { readSubjectForTest: subjectOf, kindsPart, answerOf } = verifier;

const VIEW = { headRefName: 'fix/2358-verifier-other', baseRefName: 'train/0.8.4', title: 'Verifier evidence (#2358)' };
const COMMENTS_OF = '/issues/2358/comments';
const ITEMS = [{ id: 'S1', severity: 'P2', where: 'src/caller.js:3' }];
const OWN_KINDS = ['regression', 'in-subject'];
const CHANGED_FUNCTION = 'diff --git a/src/callee.js b/src/callee.js\n@@ -1 +1 @@\n-export const enabled = true;\n+export const enabled = false;';

function reader({ full = CHANGED_FUNCTION, perFile = '', failure = null } = {}) {
  const gitCalls = [];
  const ghCalls = [];
  const git = (...args) => {
    gitCalls.push(args);
    assert.equal(args[0], 'diff');
    assert.equal(args[1], 'origin/train/0.8.4...HEAD');
    return args.slice(2).filter((arg) => arg !== '--').length ? perFile : full;
  };
  const gh = (args) => {
    ghCalls.push(args);
    const endpoint = args.find((arg) => arg.startsWith('repos/'));
    if (args[1] === 'view' && args[2] === '2358') {
      if (failure === 'issue') throw new Error('fixture issue unavailable');
      return JSON.stringify({ author: { login: 'fixture-owner' }, title: 'Verifier evidence', body: 'The subject includes the caller behaviour.', url: 'https://github.com/o/r/issues/2358' });
    }
    if (endpoint?.includes(COMMENTS_OF)) {
      if (failure === 'comments') throw new Error('fixture comments unavailable');
      return commentsSaid([{ id: 1, login: 'fixture-owner', body: 'Keep the changed callee in view.' }]);
    }
    if (endpoint?.endsWith('/collaborators')) return 'fixture-owner';
    assert.fail(`unexpected forge read: ${JSON.stringify(args)}`);
  };
  return { read: (files) => subjectOf(VIEW, files, git, gh), gitCalls, ghCalls };
}

function staysHeld(part) {
  assert.deepEqual(part.kinds, OWN_KINDS, 'incomplete evidence cannot authorize other');
  assert.match(part.text, /no kind is "other" in this run/);
  const answer = JSON.stringify([{ id: 'S1', verdict: 'real', kind: 'other', evidence: 'outside the shown files', note: 'confirmed' }]);
  assert.deepEqual(answerOf(answer, ['S1'], [], { p2s: ['S1'], kinds: part.kinds }), ['S1=real:confirmed'], 'an unsolicited other verdict cannot release the P2');
}

test('[2358-25d867] an unchanged caller finding still receives the changed callee in the whole car diff', () => {
  const fixture = reader();
  const got = fixture.read(['src/caller.js']);
  assert.equal(got.diff, CHANGED_FUNCTION, 'the per-file diff of the unchanged caller is empty and hides the regression');
  assert.equal(got.issueRead, true);
  assert.equal(got.read, true);
  assert.match(got.subject, /The subject includes the caller behaviour/);
  assert.match(got.subject, /Keep the changed callee in view/);
  const part = kindsPart(ITEMS, () => got);
  assert.match(part.text, /export const enabled = false/);
  assert.ok(part.kinds.includes('other'), 'complete evidence still permits other');
});

test('[2358-25d867] an oversized whole diff falls back to the asked files and is marked incomplete', () => {
  const perFile = 'diff --git a/src/caller.js b/src/caller.js\n@@ -1 +1 @@\n-old();\n+newCall();';
  const fixture = reader({ full: `${CHANGED_FUNCTION}\n+${'x'.repeat(80_001)}`, perFile });
  const got = fixture.read(['src/caller.js']);
  assert.equal(got.diff, perFile, 'retain useful per-file evidence when the full diff is too large');
  assert.equal(got.read, false, 'a successful per-file read is not a whole-car read');
  assert.equal(got.issueRead, true);
  assert.equal(fixture.gitCalls.length, 2, 'try the full diff before falling back');
  assert.ok(fixture.gitCalls[1].includes('src/caller.js'));
  staysHeld(kindsPart(ITEMS, () => got));
});

for (const failure of ['issue', 'comments']) {
  test(`[2358-fb59ff] a failed ${failure} read with a successful diff cannot classify a P2 as other`, () => {
    const fixture = reader({ failure });
    let got;
    const part = kindsPart(ITEMS, (files) => (got = fixture.read(files)));
    assert.ok(fixture.ghCalls.some((args) => (failure === 'issue' ? args[1] === 'view' && args[2] === '2358' : args.some((arg) => arg.includes(COMMENTS_OF)))), 'the intended forge read was attempted');
    assert.ok(fixture.gitCalls.length > 0, 'the diff read succeeded independently');
    assert.match(got.subject, /could not be read/);
    staysHeld(part);
    assert.equal(got.issueRead, false, 'the reader reports that the car issue was not fully read');
  });
}

test('[2358-fb59ff] kindsPart rejects other when an otherwise successful reader explicitly reports issueRead false', () => {
  staysHeld(kindsPart(ITEMS, () => ({ subject: '(issue unavailable)', base: 'origin/train/0.8.4', diff: CHANGED_FUNCTION, read: true, issueRead: false })));
});

test('[2358-fb59ff] a per-file fallback remains incomplete even when its diff is short and its issue was read', () => {
  const fixture = reader({ full: 'x'.repeat(80_001), perFile: '' });
  const part = kindsPart(ITEMS, fixture.read);
  staysHeld(part);
});
