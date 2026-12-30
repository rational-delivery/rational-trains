import { loadSettings } from './settings.mjs';

/** The label a pointer's description opens with, which a source's description leaves room for: #2159 */
export const POINTER_LABEL = '(pointer) ';
/** @param {NodeJS.ProcessEnv} [env] */
export const descriptionBudget = (env = process.env) => Number(loadSettings({ env }).get('skillDescriptionBytes'));
/** A description's UTF-8 bytes as its pointer lists it. @param {string} description */
export const listedBytes = (description) => Buffer.byteLength(`${POINTER_LABEL}${description}`, 'utf8');

const HEAD = /^---\n([\s\S]*?)\n---(?:\n|$)/;

/** A SKILL.md's front matter, or null. @param {string} text @returns {{ name: string, description: string } | null} */
export function frontMatter(text) {
  const m = HEAD.exec(String(text));
  if (!m) return null;
  const lines = m[1].split('\n');
  const field = (/** @type {string} */ key) => lines.find((l) => l.startsWith(`${key}:`))?.slice(key.length + 1).trim() ?? '';
  return { name: field('name'), description: field('description') };
}

/** A SKILL.md's text without its front matter. @param {string} text */
export const textUnder = (text) => text.replace(HEAD, '');
