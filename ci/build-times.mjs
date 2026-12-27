#!/usr/bin/env node
// node rational-trains/ci/build-times.mjs < "createTime startTime finishTime": "<build_seconds> [<provision_seconds>]".
// node rational-trains/ci/build-times.mjs --per-minute <machine> <region>: a build minute's price, or nothing.
// Cloud Build bills from createTime: the bill tracks create->finish within 2-4 %, so never price build_seconds alone.
import fs from 'node:fs';

import { isMain } from '../lib/main.mjs';

const seconds = (from, to) => {
  const n = (Date.parse(to) - Date.parse(from)) / 1000;
  return Number.isFinite(n) ? Math.round(n) : null;
};

/** The describe line's three timestamps as { buildSeconds, provisionSeconds }; null where a figure is not known. */
export function buildTimes(text) {
  const [create, start, finish] = String(text ?? '').trim().split(/\s+/);
  const run = start && finish ? seconds(start, finish) : null;
  const buildSeconds = run > 0 ? run : null;
  const wait = create && start ? seconds(create, start) : null;
  // A provision time is never negative; zero is a real (if unlikely) reading.
  const provisionSeconds = buildSeconds && wait != null && wait >= 0 ? wait : null;
  return { buildSeconds, provisionSeconds };
}

const int = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));

/** Cloud Build's E2 prices a minute, per vCPU and per GiB (Cloud Billing catalog, 2026-10-05); a region not here prices no build. */
const E2_RATES = Object.freeze({ 'europe-central2': Object.freeze({ vcpu: 0.002064, gib: 0.0004515 }) });

/** E2_HIGHCPU_<n> has n vCPUs and n GiB. @param {string} machine @param {string} region @returns {number | null} */
export function perMinute(machine, region) {
  const n = Number(/^E2_HIGHCPU_([1-9][0-9]*)$/.exec(String(machine))?.[1]);
  const rate = Object.hasOwn(E2_RATES, region) ? E2_RATES[region] : null;
  return n && rate ? n * rate.vcpu + n * rate.gib : null;
}

/** What Cloud Build billed, run time plus provisioning at `perMinute`; null when any part is unknown, never guessed. */
export function billedCost(buildSeconds, provisionSeconds, perMinute) {
  const run = int(buildSeconds);
  const wait = int(provisionSeconds);
  if (!run || run <= 0 || wait == null || wait < 0 || perMinute == null) return null;
  return Math.round(((run + wait) / 60) * perMinute * 1000) / 1000;
}

if (isMain(import.meta.url) && process.argv[2] === '--per-minute') {
  const rate = perMinute(process.argv[3], process.argv[4]);
  if (rate != null) process.stdout.write(String(rate));
} else if (isMain(import.meta.url)) {
  let text = '';
  try {
    text = fs.readFileSync(0, 'utf8');
  } catch {
    // Nothing on stdin: nothing is known.
  }
  const { buildSeconds, provisionSeconds } = buildTimes(text);
  if (buildSeconds) process.stdout.write(provisionSeconds == null ? String(buildSeconds) : `${buildSeconds} ${provisionSeconds}`);
}
