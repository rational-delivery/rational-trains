// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SECRET_FILE_TEXT, SECRET_SHAPES, SECRET_TEXT, hasServiceRoleKey, scrub } from '../lib/scrub.mjs';
import { scrub as scrubFromCodex } from '../codex-train.mjs';
import { CALL_LIMIT_MS, KILL_SIGNAL, RETRY_WAITS_MS, limitOf, liveSh, retrySafe } from '../../train/release-queue.mjs';
import { recordDoneOnce } from '../../quality/prod-verify.mjs';
import { query } from '../../quality/journal.mjs';

// Built at run time, piece by piece: written out whole, each is what the upload scan refuses.
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.${'s'.repeat(24)}`;
const SAMPLES = [
  ['gh', 'p_'].join('') + 'A'.repeat(36),
  ['github', '_pat_'].join('') + 'B'.repeat(40),
  ['sk', '-'].join('') + 'c'.repeat(40),
  ['npm', '_'].join('') + 'D'.repeat(36),
  ['sb', '_secret_'].join('') + 'e'.repeat(20),
  ['_auth', 'Token'].join('') + '=abc123',
  ['SUPABASE_SERVICE', '_ROLE_KEY'].join('') + '=xyz789',
  ['sb', 'p_'].join('') + 'f'.repeat(40),
  ['ph', 'x_'].join('') + 'G'.repeat(43),
  ['CLOUDFLARE_API', '_TOKEN'].join('') + '=' + 'h'.repeat(40),
];

test('#1258: one list of secret shapes, for the scrub and the scan alike', () => {
  assert.equal(SAMPLES.length, SECRET_SHAPES.length, 'a sample for every shape');
  for (const s of SAMPLES) {
    assert.ok(SECRET_FILE_TEXT.test(`x ${s} y`), `the scan refuses ${s.slice(0, 6)}…`);
    assert.equal(scrub(`x ${s} y`), 'x [redacted] y', `the scrub redacts ${s.slice(0, 6)}…`);
  }
  for (const shape of SECRET_SHAPES) {
    assert.ok(SECRET_TEXT.source.includes(shape));
    assert.ok(SECRET_FILE_TEXT.source.includes(shape));
  }
  assert.equal(scrubFromCodex, scrub, 'codex-train.mjs re-exports the same scrub');
  const begin = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');
  const end = ['-----END', 'PRIVATE', 'KEY-----'].join(' ');
  assert.equal(scrub(`a ${begin}\nMIIE\n${end} b`), 'a [redacted] b');
  assert.equal(scrub(`a ${begin}\nMIIE cut off`), 'a [redacted]');
  assert.ok(SECRET_FILE_TEXT.test(`${begin}\n`));
  assert.equal(scrub(`k ${jwt({ role: 'anon' })}`), 'k [redacted]');
  assert.equal(hasServiceRoleKey(`k=${jwt({ role: 'service_role' })}`), true);
  assert.equal(hasServiceRoleKey(`k=${jwt({ role: 'anon' })}`), false);
  assert.equal(SECRET_FILE_TEXT.test(jwt({ role: 'anon' })), false);
  const marker = ['"type"', '"service_account"'].join(': ');
  assert.ok(SECRET_FILE_TEXT.test(`{${marker}}`));
  assert.equal(scrub(`{${marker}}`), `{${marker}}`);
  assert.equal(scrub('plain words and rational-trains/cloud-reviewer/lib/scrub.mjs:12'), 'plain words and rational-trains/cloud-reviewer/lib/scrub.mjs:12');
});

function execOf(script) {
  const calls = [];
  const exec = (cmd, args, opts) => {
    calls.push({ cmd, args, timeout: opts.timeout });
    const next = script.shift();
    if (next instanceof Error) throw next;
    return next ?? '';
  };
  return { exec, calls };
}
const timeoutError = () => Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT' });

test('#1258: the release lock cannot hang: a limit on every call, a retry for the safe ones', () => {
  for (const [cmd, args, safe] of [
    ['gh', ['pr', 'view', '9', '--json', 'state'], true],
    ['gh', ['pr', 'list', '--state', 'open'], true],
    ['gh', ['issue', 'view', '1249', '--json', 'body'], true],
    ['gh', ['api', 'repos/{owner}/{repo}/issues/1/sub_issues'], true],
    ['gh', ['api', 'graphql', '-f', 'query=query($n: Int!) { x }'], true],
    ['gh', ['api', 'graphql', '-f', 'query=mutation { y }'], false],
    ['gh', ['api', 'repos/{owner}/{repo}/issues/1/comments', '-f', 'body=x'], false],
    ['gh', ['pr', 'merge', '9', '--merge'], false],
    ['gh', ['pr', 'edit', '9', '--title', 't'], false],
    ['gh', ['issue', 'comment', '1249', '--body', 'b'], false],
    ['git', ['fetch', 'origin', 'main'], true],
    ['git', ['push', 'origin', 'HEAD'], true],
    ['git', ['merge', '--no-edit', 'origin/main'], false],
    ['git', ['commit', '--no-edit'], false],
    ['node', ['apps/web/scripts/generate-changelog.mjs'], false],
  ]) assert.equal(retrySafe(cmd, args), safe, `${cmd} ${args.join(' ')}`);
  assert.equal(limitOf('gh', ['pr', 'view']), CALL_LIMIT_MS.gh);
  assert.equal(limitOf('gh', ['pr', 'merge', '9']), CALL_LIMIT_MS.merge);
  assert.equal(limitOf('git', ['fetch', 'origin']), CALL_LIMIT_MS.gitNetwork);
  assert.equal(limitOf('git', ['merge']), CALL_LIMIT_MS.git);
  assert.equal(limitOf('rational-trains/ci/cloud-test.sh', ['release-queue'], { inherit: true }), CALL_LIMIT_MS.inherit);
  for (const ms of Object.values(CALL_LIMIT_MS)) assert.ok(Number.isFinite(ms) && ms > 0);

  const slept = [];
  const logged = [];
  const flaky = execOf([new Error('HTTP 502'), timeoutError(), 'MERGED\n']);
  const sh = liveSh({ exec: flaky.exec, sleep: (ms) => slept.push(ms), log: (l) => logged.push(l) });
  // A command with no REST twin: one with a twin turns to it on a timeout before the queue's retry (#2289).
  assert.equal(sh('gh', ['pr', 'view', '9', '--json', 'reviewDecision']), 'MERGED', 'gh through the wrapper, which trims');
  assert.equal(flaky.calls.length, 3);
  assert.deepEqual(slept, RETRY_WAITS_MS);
  assert.ok(flaky.calls.every((c) => c.timeout === CALL_LIMIT_MS.gh), 'each try with its limit');
  assert.equal(logged.length, 2);
  const down = execOf([new Error('HTTP 502'), new Error('HTTP 502'), new Error('HTTP 503')]);
  assert.throws(() => liveSh({ exec: down.exec, sleep: () => {}, log: () => {} })('git', ['fetch', 'origin', 'main']), /HTTP 503/);
  assert.equal(down.calls[0].timeout, CALL_LIMIT_MS.gitNetwork);
  const stalled = execOf([timeoutError(), 'never asked']);
  const sleptOnMerge = [];
  const err = (() => {
    try {
      liveSh({ exec: stalled.exec, sleep: (ms) => sleptOnMerge.push(ms), log: () => {} })('gh', ['pr', 'merge', '9', '--merge']);
    } catch (e) {
      return e;
    }
    return null;
  })();
  assert.equal(err?.timedOut, true);
  assert.match(err.message, /gh pr merge did not finish within 180 s and was stopped/);
  assert.equal(stalled.calls.length, 1);
  assert.deepEqual(sleptOnMerge, []);
  const spawned = [];
  const spawn = (cmd, args, opts) => (spawned.push(opts), { status: null, signal: 'SIGTERM', error: Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' }) });
  assert.throws(() => liveSh({ spawn, sleep: () => {}, log: () => {} })('rational-trains/ci/cloud-test.sh', ['release-queue'], { inherit: true }), (e) => e.timedOut === true && /within 5400 s/.test(e.message));
  assert.equal(spawned.length, 1, 'never repeated');
  assert.equal(spawned[0].timeout, CALL_LIMIT_MS.inherit);
  assert.equal(spawned[0].stdio, 'inherit');
  assert.throws(() => liveSh({ spawn: () => ({ status: 1 }) })('node', ['x'], { inherit: true }), /node exited 1/);
});

test('#1289: a call that ignores SIGTERM is still stopped at its limit', () => {
  // Each child would run 15 s; stopped at 300 ms, the call must be back long before that.
  const RUN_S = 15;
  const ignoresTerm = ['-e', `process.on('SIGTERM', () => {}); setTimeout(() => {}, ${RUN_S * 1000})`];
  const sh = liveSh({ limit: () => 300, sleep: () => {}, log: () => {} });
  const stopped = (fn) => {
    const started = process.hrtime.bigint();
    let error = null;
    try {
      fn();
    } catch (e) {
      error = e;
    }
    return { error, seconds: Number(process.hrtime.bigint() - started) / 1e9 };
  };
  for (const [name, call] of [
    ['output read', () => sh(process.execPath, ignoresTerm)],
    ['output shown', () => sh(process.execPath, ignoresTerm, { inherit: true })],
    // A shell that ignores SIGTERM, waiting on a grandchild that holds the call's pipes open.
    ['a grandchild', () => sh('sh', ['-c', `trap '' TERM; sleep ${RUN_S}; :`])],
  ]) {
    const { error, seconds } = stopped(call);
    assert.equal(error?.timedOut, true, `${name}: stopped as a timeout`);
    assert.match(error.message, /did not finish within 0 s and was stopped/);
    assert.ok(seconds < RUN_S / 2, `${name}: back in ${seconds.toFixed(1)} s, not after the child's ${RUN_S} s`);
  }
  const seen = [];
  liveSh({ exec: (c, a, o) => (seen.push(o.killSignal), ''), spawn: (c, a, o) => (seen.push(o.killSignal), { status: 0 }) })('node', ['x']);
  liveSh({ exec: (c, a, o) => (seen.push(o.killSignal), ''), spawn: (c, a, o) => (seen.push(o.killSignal), { status: 0 }) })('node', ['x'], { inherit: true });
  assert.deepEqual(seen, ['SIGKILL', 'SIGKILL']);
  assert.equal(KILL_SIGNAL, 'SIGKILL');
});

test("#1258: prod-verify's Done row once, read with a parameter, closed when unreadable", async () => {
  const row = { event_id: "#9:status_done:release:0.5.1' OR '1'='1", detail: '#9' };
  const asked = [];
  const written = [];
  const recordImpl = async (rows) => (written.push(rows), { ok: true, written: { car_events: 1 } });
  const token = () => 'tk';
  const fresh = await recordDoneOnce(row, { queryImpl: async (sql, opts) => (asked.push({ sql, opts }), []), recordImpl, token });
  assert.deepEqual(fresh, { written: true, warning: null });
  assert.deepEqual(written, [{ car_events: [row] }]);
  assert.match(asked[0].sql, /WHERE event_id = @id AND repo = '\{\{repo\}\}'$/);
  assert.ok(!asked[0].sql.includes(row.event_id), 'the id is not in the statement');
  assert.deepEqual(asked[0].opts.params, { id: row.event_id });
  assert.deepEqual(await recordDoneOnce(row, { queryImpl: async () => [{ event_id: row.event_id }], recordImpl, token }), { written: false, warning: null });
  assert.equal(written.length, 1);
  for (const impl of [{ queryImpl: async () => { throw new Error('query: 503 backend error\nmore'); }, token }, { queryImpl: async () => [], token: () => { throw new Error('gcloud: not signed in'); } }]) {
    const closed = await recordDoneOnce(row, { ...impl, recordImpl });
    assert.equal(closed.written, false);
    assert.match(closed.warning, /^#9: whether this release's Done is on record could not be read \((query: 503 backend error|gcloud: not signed in)\), so none was written: run the verify again/);
  }
  assert.equal(written.length, 1, 'still the one row');
  assert.deepEqual(await recordDoneOnce(null, { recordImpl }), { written: false, warning: null });
});

test("#1355: prod-verify's Done row is written only when the write says so", async () => {
  const row = { event_id: '#9:status_done:release:0.5.1', detail: '#9' };
  const queryImpl = async () => [];
  const token = () => 'tk';
  const refused = await recordDoneOnce(row, { queryImpl, token, recordImpl: async () => ({ ok: false, error: 'append car_events: 403 denied\nmore', written: {} }) });
  assert.equal(refused.written, false);
  assert.equal(refused.warning, "#9: this release's Done was not written (append car_events: 403 denied): run the verify again (prod-verify or preview-verify)");
  const silent = await recordDoneOnce(row, { queryImpl, token, recordImpl: async () => undefined });
  assert.equal(silent.written, false);
  assert.match(silent.warning, /^#9: this release's Done was not written \(the journal gave no answer\)/);
  assert.deepEqual(await recordDoneOnce(row, { queryImpl, token, recordImpl: async () => ({ ok: true, skipped: true, written: {} }) }), { written: true, warning: null });
});

test('#1258: query binds named parameters', async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ jobComplete: true, schema: { fields: [{ name: 'event_id' }] }, rows: [{ f: [{ v: 'x' }] }] }), { status: 200 });
  };
  const rows = await query('SELECT event_id FROM t WHERE event_id = @id', { token: 'tk', fetchImpl, params: { id: "a'b" } });
  assert.deepEqual(rows, [{ event_id: 'x' }]);
  assert.equal(bodies[0].parameterMode, 'NAMED');
  assert.deepEqual(bodies[0].queryParameters, [{ name: 'id', parameterType: { type: 'STRING' }, parameterValue: { value: "a'b" } }]);
  await query('SELECT 1', { token: 'tk', fetchImpl });
  assert.equal('parameterMode' in bodies[1], false);
  assert.equal('queryParameters' in bodies[1], false);
});
