import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { ingestInputs, readRoad } from '../../train/ingest.mjs';
import { build } from '../../train/snapshot.mjs';
import { indexOf, trainSummary } from '../../train/ops/core/base.mjs';
import { validateSnapshot } from '../../lib/status-schema.mjs';
import { restTrains } from './fixtures/rest-trains.mjs';
import { carsAsked, carsSaid } from './fixtures/issue-gh.mjs';

const READY_AT = '2026-12-02T19:12:46.000Z';
const OBSERVED_AT = '2026-12-02T19:26:00.000Z';
const NOW = '2026-12-02T19:28:19.000Z';
const BOARD = 'PVT_state_1990';

async function observe(state, at = OBSERVED_AT) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'observed-state-1990-'));
  const body = `**Short name:** Fresh train\n**Version:** 0.8.0\n**State:** ${state}\n`;
  const issue = { number: 1942, title: 'Autopilot train: Fresh train', state: 'OPEN', body, updatedAt: at,
    projectItems: { nodes: [] }, subIssues: { nodes: [] } };
  const gh = (args) => {
    const q = args.find((s) => s.startsWith('query=')) ?? '';
    if (carsAsked(q)) return carsSaid([]);
    // #2216: readAll over REST.
    return restTrains({ board: [issue] })(args) ?? '{}';
  };
  const rows = [];
  try {
    const result = await ingestInputs({ file: path.join(dir, 'train-inputs.json'), now: () => new Date(at), latest: async () => [],
      write: async (written) => rows.push(...written),
      read: () => readRoad({ gh, board: BOARD, token: () => 'fixture', trainImpl: () => ({ ...issue, subIssues: [], roster: [] }),
        closeOutsImpl: () => new Map(), commentsImpl: () => [], mainImpl: () => '', prsImpl: () => new Map(),
        inheritedImpl: () => ({}), go: { nowMs: Date.parse(at), saveRun: false, editsImpl: () => null, bodiesImpl: () => new Map() } }),
    });
    assert.equal(result.unsaved, null);
    assert.ok(rows.length, 'the ingestion ran and produced journal facts');
    return rows;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function snapshot(inputs, state = 'ready', at = READY_AT) {
  const trains = [{ train_issue: 1942, state, state_at: at, arrived_at: null, kind: 'standard', short_name: 'Fresh train', version: '0.8.0' }];
  return build({ trains }, { by: 'dispatcher', at: NOW, repo: REPO, deployment: null, rowsAt: NOW, journalError: null,
    dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, inputs: null, inputsAt: null,
    inputsReadAt: OBSERVED_AT, previous: null,
    status: { error: null, rows: { trains, inputs, cars: [], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], roles: [], events: [] } },
  });
}

function summary(snap) {
  const raw = { fetched_at: NOW, calls: { status: { ok: true, data: { status: snap.status, snapshot: snap } } } };
  const ix = indexOf(raw);
  return trainSummary(ix, ix.trainOf.get(1942));
}

async function renderedCard(t) {
  const page = fs.readFileSync(new URL('../../train/ops/index.html', import.meta.url), 'utf8');
  const helpers = page.slice(page.indexOf('const esc ='), page.indexOf('// ---------- this browser\'s own state'));
  const cards = page.slice(page.indexOf('const stateTag ='), page.indexOf('const until ='));
  const bindings = {};
  for (const [, names, specifier] of page.matchAll(/^import \{([^}]+)\} from '([^']+)';$/gm)) {
    const module = await import(new URL(specifier, new URL('../../train/ops/index.html', import.meta.url)));
    for (const name of names.split(',')) {
      const [exported, local = exported] = name.trim().split(/\s+as\s+/);
      bindings[local] = module[exported];
    }
  }
  const context = vm.createContext({ ...bindings, t, store: { open: { 1942: false }, moved: {} }, V: { details: {} },
    saidHtml: () => '' });
  return vm.runInContext(`${helpers}\n${cards}\ntrainCard(t, 'running')`, context);
}

test('[1990-c77dfb] ingestion journals the observed control-issue state with its observation time', async () => {
  const rows = await observe('running');
  assert.ok(rows.some((r) => /running/.test(r.value) && r.said_at === OBSERVED_AT),
    `the running observation must survive ingestion: ${JSON.stringify(rows)}`);
  assert.ok(rows.every((r) => !/github|graphql|projectv2/i.test(r.input)), 'the facts are host-neutral');
});

test('[1990-c77dfb] a fresh running observation overrides a ready transition in the status the Factory Center reads', async () => {
  const snap = snapshot(await observe('running'));
  assert.equal(snap.status.trains[0].state, 'running', 'the journal transition lags the observed State line');
  assert.deepEqual(validateSnapshot(snap), [], 'the disagreement is part of the snapshot contract');
  const evidence = JSON.stringify(snap.status.trains[0]);
  assert.match(evidence, /ready/);
  assert.match(evidence, /running/);
  assert.match(evidence, /(?:observ|State line|control.issue)/i);
  assert.match(evidence, /(?:journal|transition)/i);
});

test('[1990-c77dfb] trainSummary carries the selected state, disagreement and reason to the Factory Center model', async () => {
  const t = summary(snapshot(await observe('running')));
  assert.equal(t.state, 'running');
  const evidence = JSON.stringify(t);
  assert.match(evidence, /ready/, 'the summary retains the disagreeing journal state');
  assert.match(evidence, /(?:observ|State line|control.issue)/i, 'the selected source is named');
  assert.match(evidence, /(?:newer|fresh|ahead|lag|prefer|select|believ|us(?:e|ing)|authoritative)/i, 'the reason for selecting it reaches the model');
});

test('[1990-c77dfb] the rendered train card shows running and explains the disagreeing ready journal state beside it', async () => {
  const t = summary(snapshot(await observe('running')));
  const html = await renderedCard(t);
  const visible = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(visible, /running/);
  assert.match(visible, /ready/, 'the conflicting state is visible, not only hidden in JSON');
  assert.match(visible, /(?:journal|transition)/i);
  assert.match(visible, /(?:observ|State line|control.issue)/i);
  assert.match(visible, /(?:newer|fresh|ahead|lag|prefer|select|believ|us(?:e|ing)|authoritative)/i);
});

test('[1990-c77dfb] a missing observation uses the recorded state and does not invent a running observation', () => {
  const snap = snapshot([]);
  assert.equal(snap.status.trains[0].state, 'ready');
  assert.deepEqual(validateSnapshot(snap), []);
  assert.doesNotMatch(JSON.stringify(snap.status.trains[0]), /"(?:observed_state|control_state)":"running"/);
});

test('[1990-c77dfb] an older running observation cannot undo a newer ready transition', async () => {
  const snap = snapshot(await observe('running', '2026-12-02T19:00:00.000Z'), 'ready', OBSERVED_AT);
  assert.equal(snap.status.trains[0].state, 'ready', 'the transition happened after the observation');
  assert.deepEqual(validateSnapshot(snap), []);
});

test('[1990-c77dfb] an older ready observation cannot undo a newer running transition', async () => {
  const snap = snapshot(await observe('ready', READY_AT), 'running', OBSERVED_AT);
  assert.equal(snap.status.trains[0].state, 'running');
  assert.deepEqual(validateSnapshot(snap), []);
});
