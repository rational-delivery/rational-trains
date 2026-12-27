#!/usr/bin/env node
// @ts-check
//   node rational-trains/train/setup/templates.mjs --show <template> --label <side label>
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '../../lib/main.mjs';

import { SHIPPED, TEMPLATE_DIR, TEMPLATES, unlabelled } from '../../lib/issue-templates.mjs';
import { OLD_PRODUCT_LABEL } from '../../lib/product.mjs';
import { FACTORY_REPO, systemRoot } from '../../lib/system-root.mjs';

/** The copy leaves `.github` out (#437): the templates travel inside it, with every released version's fingerprint. */
export const MANIFEST = 'train/setup/templates.json';
/** The shipped texts, beside the manifest: markdown, as `.github` holds them. */
export const TEXTS = 'train/setup/templates';

/**
 * @typedef {Record<string, { text: string, released: Record<string, string> }>} Manifest `released`: sha256 of the shipped text → the version, or `copy era` for a text the system wrote inside its first product, before its own releases (#606)
 * @typedef {{ add: string[], stale: { rel: string, from: string }[], kept: string[], unknown: string[] }} Templates
 */

const SYSTEM_RELEASE_CHECK = /^<!-- rt:system-release-check\b[^\n]*-->\n[\s\S]*?^<!-- \/rt:system-release-check -->\n/gm;
const PRODUCT_RELEASE_CHECK = `- [ ] **2c. The update and rollback rehearsal:** not needed: a product release. The system here is the product's copy, released and rehearsed in its own repository, and the release check refuses to run here (${FACTORY_REPO}#1100).\n`;

/** #1100: a product's text of a template, without the system's own release check. @param {string} text */
export const forProduct = (text) => text.replace(SYSTEM_RELEASE_CHECK, PRODUCT_RELEASE_CHECK);

/** A product's template; its front matter cannot read a setting. @param {string} text @param {string} label */
export const labelled = (text, label) => forProduct(text).replace(SHIPPED, `$1${label}`);

/** @param {string} text */
export const fingerprint = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** @param {string} sysRoot @returns {Manifest | null} */
export function readManifest(sysRoot) {
  /** @type {Manifest} */
  let m;
  try {
    m = JSON.parse(fs.readFileSync(path.join(sysRoot, MANIFEST), 'utf8'));
  } catch {
    return null;
  }
  for (const [name, entry] of Object.entries(m)) {
    const file = path.join(sysRoot, TEXTS, name);
    if (fs.existsSync(file)) entry.text = fs.readFileSync(file, 'utf8');
  }
  return m;
}

/** The system's text of a template: the manifest's, else the running checkout's. @param {string} name @param {Manifest | null} manifest */
export function systemText(name, manifest) {
  if (manifest?.[name]) return manifest[name].text;
  const file = path.join(systemRoot(), TEMPLATE_DIR, name);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

/** @param {string} root @param {string} label @param {Manifest | null} manifest @returns {Templates} */
export function classify(root, label, manifest) {
  /** @type {Templates} */
  const out = { add: [], stale: [], kept: [], unknown: [] };
  for (const name of TEMPLATES) {
    const rel = `${TEMPLATE_DIR}/${name}`;
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) {
      out.add.push(rel);
      continue;
    }
    const text = fs.readFileSync(file, 'utf8');
    const sys = systemText(name, manifest);
    if (sys !== null && text === labelled(sys, label)) continue;
    const released = manifest?.[name]?.released;
    if (!released) out.unknown.push(rel);
    else {
      const from = [text, unlabelled(text, label), unlabelled(text, label, OLD_PRODUCT_LABEL)].map((t) => released[fingerprint(t)]).find(Boolean);
      if (from) out.stale.push({ rel, from });
      else out.kept.push(rel);
    }
  }
  return out;
}

/** The templates `root` holds as a release wrote them; a copy-era text is no release's and holds the product's own lines (#641). @param {string} root @param {string} label */
export function releasedTemplates(root, label) {
  const t = classify(root, label, readManifest(systemRoot()));
  const keep = [...t.add, ...t.kept, ...t.unknown, ...t.stale.filter((s) => !/^\d/.test(s.from)).map((s) => s.rel)];
  return TEMPLATES.map((name) => `${TEMPLATE_DIR}/${name}`).filter((rel) => !keep.includes(rel));
}

/** @param {string} rel @param {string} label */
export const keptLine = (rel, label) => `  ! ${rel}: the product's own (no release has it): kept, never overwritten; its diff: node rational-trains/train/setup/templates.mjs --show ${path.basename(rel)} --label ${label} | diff -u - ${rel}`;
/** @param {string} rel */
export const unknownLine = (rel) => `  ❌ ${rel}: kept, the release's template history (${MANIFEST}) cannot be read, so it is not known whether a release laid it: compare it by hand, or update to a release that carries ${MANIFEST}`;
/** @param {string} from */
export const fromName = (from) => (/^\d/.test(from) ? `v${from}` : from);
/** @param {{ rel: string, from: string }} s */
export const staleLine = (s) => `  + ${s.rel}: ${fromName(s.from)}'s template, replaced by the system's`;

/** At the system's release: each template's fingerprint under the version, a product's rendering's too (#1100; its text goes to TEXTS). @param {string | null} before @param {Record<string, string>} texts @param {string} version */
export function withTemplates(before, texts, version) {
  /** @type {Record<string, { released: Record<string, string> }>} */
  const m = before ? JSON.parse(before) : {};
  for (const [name, text] of Object.entries(texts)) {
    const released = { ...m[name]?.released };
    for (const f of [fingerprint(text), fingerprint(forProduct(text))]) released[f] ??= version;
    m[name] = { released };
  }
  return `${JSON.stringify(m, null, 2)}\n`;
}

if (isMain(import.meta.url)) {
  const { values: a } = parseArgs({ options: { show: { type: 'string' }, label: { type: 'string', default: OLD_PRODUCT_LABEL } } });
  const text = a.show ? systemText(a.show, readManifest(systemRoot())) : null;
  if (text === null) {
    console.error('node rational-trains/train/setup/templates.mjs --show <template> --label <side label>');
    process.exitCode = 2;
  } else process.stdout.write(labelled(text, /** @type {string} */ (a.label)));
}
