#!/usr/bin/env node
// node rational-trains/train/preview-verify.mjs --branch train/0.5.1 --sha <merge commit> [--pr N] [--timeout 1200]
// The car's end on a train branch: its Cloudflare preview at the merge serves; exit 0 served, 1 the wait ran out.
// The bundle must load as JavaScript: under the single-page fallback a missing bundle answers 200.
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

import { isScript, missingAsset } from '../quality/deploy-smoke.mjs';
import { buildCheck, bundleOf, carEnd } from '../quality/prod-verify.mjs';
import { NO_PREVIEW, previewProject, production } from '../lib/product.mjs';
import { ConfigError, loadSettings } from '../lib/settings.mjs';
import { carEndLeases } from './lease.mjs';
import { isMain } from '../lib/main.mjs';

export const noPreviewDetail = (sha) => `${String(sha).slice(0, 12)}: ${NO_PREVIEW}`;

export function deploymentOf(list, { branch, sha }) {
  const short = String(sha).slice(0, 7);
  return (Array.isArray(list) ? list : []).find((d) => d?.Branch === branch && String(d?.Source ?? '').startsWith(short) && /^https:\/\//.test(String(d?.Deployment ?? ''))) ?? null;
}

export const WRANGLER_SETTINGS = Object.freeze({ CLOUDFLARE_ACCOUNT_ID: 'cloudflareAccountId', CLOUDFLARE_API_TOKEN: 'cloudflareApiToken' });

/**
 * Invariant: the values go into the child's environment only, never an argument, a message or the output.
 * @param {{ env?: Record<string, string | undefined>, setting?: (key: string) => string | null }} [options]
 */
export function wranglerEnv({ env = process.env, setting = (key) => loadSettings().get(key) } = {}) {
  const out = { ...env };
  for (const [variable, key] of Object.entries(WRANGLER_SETTINGS)) {
    if (out[variable]?.trim()) continue;
    const value = setting(key);
    if (value) out[variable] = value;
  }
  return out;
}

export function listPreviews({ run = execFileSync, project = previewProject(), env = () => wranglerEnv() } = {}) {
  if (project == null) throw new Error('the product has no Pages project (RT_PREVIEW_PROJECT=none): there is no preview to list');
  const out = run('npx', ['wrangler', 'pages', 'deployment', 'list', '--project-name', project, '--environment', 'preview', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 120_000, env: env() });
  return JSON.parse(out);
}

/**
 * A wrong answer to the smoke is `final`: the deployment is up, so waiting changes nothing.
 * @param {string} url
 * @param {{ fetchImpl?: typeof fetch, proof?: 'bundle' | 'page' }} [options]
 */
export async function serves(url, { fetchImpl = fetch, proof = production()?.proof ?? 'bundle' } = {}) {
  const base = url.endsWith('/') ? url : `${url}/`;
  const page = await fetchImpl(base, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
  if (!page.ok) return { ok: false, why: `the page answered ${page.status}` };
  if (proof === 'page') {
    const smoke = await missingAsset(base, { fetchImpl });
    if (!smoke.ok) return { ok: false, final: true, why: `a missing asset: ${smoke.why}` };
    return { ok: true, bundle: 'page', smoke: smoke.why };
  }
  const bundle = bundleOf(await page.text());
  if (!bundle) return { ok: false, why: 'the page names no main bundle' };
  const js = await fetchImpl(`${base}${bundle}`, { signal: AbortSignal.timeout(30_000) });
  if (!js.ok) return { ok: false, why: `the bundle answered ${js.status}` };
  const type = js.headers.get('content-type') ?? '';
  if (!isScript({ type, body: await js.text() })) return { ok: false, why: `the bundle answered ${js.status} ${type || 'with no type'}, and it is not JavaScript` };
  const smoke = await missingAsset(base, { fetchImpl });
  if (!smoke.ok) return { ok: false, final: true, why: `a missing asset: ${smoke.why}` };
  return { ok: true, bundle, smoke: smoke.why };
}

/** Only a ConfigError or a failed build ends the wait; wrangler's own failure is retried. */
export async function verifyPreview({ branch, sha, timeoutMs = 1_200_000, listImpl = listPreviews, servesImpl = serves, buildImpl = () => null, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() }) {
  // `now() > NaN` is never true: a timeout that is not a number would poll forever.
  if (!(typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0)) throw new RangeError(`the timeout must be a number of milliseconds above 0, not ${typeof timeoutMs === 'string' ? JSON.stringify(timeoutMs) : String(timeoutMs)}`);
  const deadline = now() + timeoutMs;
  let why = 'no preview deployment of that commit yet';
  for (;;) {
    let found = null;
    try {
      found = deploymentOf(listImpl(), { branch, sha });
    } catch (error) {
      if (error instanceof ConfigError) return { ok: false, final: true, config: true, deployment: null, why: String(error.message) };
      why = `wrangler: ${String(error?.message ?? error).split('\n')[0]}`;
    }
    if (found) {
      try {
        const seen = await servesImpl(found.Deployment);
        if (seen.ok) return { ok: true, deployment: found, bundle: seen.bundle, smoke: seen.smoke };
        why = seen.why;
        // The deployment is up and answers the smoke wrongly: no wait changes that.
        if (seen.final) return { ok: false, final: true, deployment: found, why };
      } catch (error) {
        why = String(error?.message ?? error).split('\n')[0];
      }
    }
    const build = buildImpl(sha);
    if (build) return { ok: false, final: true, deployment: found, build, why: `Cloudflare's build of ${String(sha).slice(0, 8)} ended ${build.conclusion} (${build.link ?? 'no link'})` };
    if (now() > deadline) return { ok: false, why };
    await sleep(20_000);
  }
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { branch: { type: 'string' }, sha: { type: 'string' }, pr: { type: 'string' }, timeout: { type: 'string', default: '1200' } } });
  if (!a.branch || !/^[0-9a-f]{7,40}$/.test(a.sha ?? '') || !/^\d+$/.test(a.timeout) || !(Number.isFinite(Number(a.timeout)) && Number(a.timeout) > 0) || (a.pr != null && !/^[1-9]\d*$/.test(a.pr))) {
    process.stderr.write('usage: preview-verify.mjs --branch train/0.5.x --sha <merge commit> [--pr N] [--timeout S]\n');
    process.exit(2);
  }
  const end = async (detail, link) => {
    if (!a.pr) return;
    const ended = await carEnd({ pr: Number(a.pr), stage: 'preview_verified', detail, link, source: 'preview-verify', key: `preview:${a.sha}` });
    if (ended?.earlier) console.log(`== lease: car #${ended.issue}'s lease kept: this merge's Done was on record already, so it ends no pass running now (#2107)`);
    else for (const line of await carEndLeases({ train: ended?.train ?? null, car: ended?.issue ?? null })) console.log(`== lease: ${line}`);
  };
  if (previewProject() == null) {
    console.log(`NO PREVIEW ${a.branch} at ${a.sha.slice(0, 8)}: the product has no Pages project (RT_PREVIEW_PROJECT=none), so the car ends at its merge`);
    await end(noPreviewDetail(a.sha), null);
    process.exit(0);
  }
  const r = await verifyPreview({ branch: a.branch, sha: a.sha, timeoutMs: Number(a.timeout) * 1000, buildImpl: buildCheck });
  if (!r.ok) {
    if (r.config) console.log(`NOT CONFIGURED: ${a.branch} at ${a.sha.slice(0, 8)}: ${r.why}`);
    else if (r.build) console.log(`BUILD FAILED ON PREVIEW: ${a.branch} at ${a.sha.slice(0, 8)}: ${r.why}. Read its log, retry the deployment on Cloudflare, then run this again`);
    else console.log(r.final ? `NOT SAFE ON PREVIEW: ${a.branch} at ${a.sha.slice(0, 8)}, ${r.deployment.Deployment}: ${r.why}` : `NOT ON PREVIEW: ${a.branch} at ${a.sha.slice(0, 8)} after ${a.timeout} s (${r.why})`);
    process.exit(1);
  }
  console.log(`ON PREVIEW ${a.branch} at ${a.sha.slice(0, 8)}: ${r.deployment.Deployment} (${r.bundle}; a missing asset: ${r.smoke})`);
  await end(a.sha.slice(0, 12), r.deployment.Build ?? null);
}
