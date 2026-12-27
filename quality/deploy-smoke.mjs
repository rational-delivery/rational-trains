#!/usr/bin/env node
// What a deployment answers for an asset it does not have, read from the body and the type, never the status alone.
//   node rational-trains/quality/deploy-smoke.mjs <deployment URL>   exit 0 for a 404, 1 anything else, 2 a bad argument
// A single-page fallback answers 200 with index.html, which a browser keeps under the .js name.
import crypto from 'node:crypto';

import { isMain } from '../lib/main.mjs';

/** Under /assets/, where the app's chunks are and where the 404 must hold. */
export const MISSING_PREFIX = '/assets/does-not-exist-';

const looksHtml = (body) => /^\s*<(!doctype html|html)\b/i.test(String(body ?? ''));

/** Whether an answer is JavaScript: by its type AND its body (a script that starts like a page is the fallback). */
export const isScript = ({ type, body }) => /javascript|ecmascript/i.test(String(type ?? '')) && !looksHtml(body);

export function judgeMissing({ status, type, body }) {
  if (status === 404) return { ok: true, why: `404 ${type || 'no type'}` };
  if (status >= 200 && status < 300 && (looksHtml(body) || /text\/html/i.test(String(type ?? '')))) {
    return { ok: false, why: `${status} ${type || 'no type'}: the app's page for an asset it does not have (the single-page fallback), which a browser keeps under the .js name (#982)` };
  }
  return { ok: false, why: `${status} ${type || 'no type'}: an asset a deployment does not have must be a 404` };
}

export async function missingAsset(base, { fetchImpl = fetch, token = crypto.randomBytes(6).toString('hex') } = {}) {
  const url = `${new URL(base).origin}${MISSING_PREFIX}${token}.js`;
  const res = await fetchImpl(url, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  const type = res.headers.get('content-type') ?? '';
  const body = await res.text();
  return { ...judgeMissing({ status: res.status, type, body }), url, status: res.status, type, head: body.slice(0, 60).replace(/\s+/g, ' ') };
}

// A 404 from a deployment not there or not built yet (Cloudflare's "Deployment Not Found") is no pass, so the page is checked first.
/** @param {string} base @param {{ fetchImpl?: typeof fetch, token?: string }} [opts] */
export async function smoke(base, { fetchImpl = fetch, token } = {}) {
  const page = `${new URL(base).origin}/`;
  const res = await fetchImpl(page, { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
  const html = await res.text();
  if (res.status !== 200 || !/assets\/index-[^"']*\.js/.test(html)) {
    const type = res.headers.get('content-type') ?? '';
    return { ok: false, why: `the deployment does not serve the app (${res.status} ${type || 'no type'}), so a missing asset says nothing yet`, url: page, status: res.status, type, head: html.slice(0, 60).replace(/\s+/g, ' ') };
  }
  return missingAsset(base, { fetchImpl, ...(token ? { token } : {}) });
}

if (isMain(import.meta.url)) {
  const base = process.argv[2] ?? '';
  if (!/^https?:\/\//.test(base)) {
    process.stderr.write('usage: deploy-smoke.mjs <deployment URL>\n');
    process.exit(2);
  }
  const r = await smoke(base);
  console.log(`${r.ok ? 'OK' : 'NOT SAFE'}: ${r.url} -> ${r.why}${r.ok ? '' : ` ("${r.head}")`}`);
  process.exit(r.ok ? 0 : 1);
}
